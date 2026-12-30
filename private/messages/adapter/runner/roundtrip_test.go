package runner_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	wa "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/whatsmeow"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	n "maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
	"messages/adapter/runner"
)

// Only the remote account is simulated. The upstream bridge, its mapping
// database, room creation, message queue, store and Unix HTTP server are real.
type account struct {
	reads   chan b.MatrixReadReceipt
	privacy chan string
	reject  atomic.Bool
	calls   atomic.Int32
	reply   chan string
	release chan struct{}
}

func (a *account) Privacy(ctx context.Context) string {
	select {
	case v := <-a.privacy:
		return v
	case <-ctx.Done():
		return ""
	}
}
func (*account) Presence(context.Context, id.RoomID) adapter.Presence { return adapter.Presence{} }
func (a *account) HandleMatrixReadReceipt(_ context.Context, r *b.MatrixReadReceipt) error {
	a.reads <- *r
	return nil
}

func (*account) Connect(context.Context)                       {}
func (*account) Disconnect()                                   {}
func (*account) LogoutRemote(context.Context)                  {}
func (*account) IsLoggedIn() bool                              { return true }
func (*account) IsThisUser(_ context.Context, u n.UserID) bool { return u == "self" }
func (*account) GetUserInfo(_ context.Context, g *b.Ghost) (*b.UserInfo, error) {
	name := string(g.ID)
	return &b.UserInfo{Name: &name}, nil
}
func (*account) GetChatInfo(context.Context, *b.Portal) (*b.ChatInfo, error) {
	name := "Chat"
	kind := database.RoomTypeDM
	return &b.ChatInfo{Name: &name, Type: &kind, Members: &b.ChatMemberList{IsFull: true, OtherUserID: "peer", MemberMap: b.ChatMemberMap{
		"self": {EventSender: b.EventSender{Sender: "self", IsFromMe: true, SenderLogin: "self"}, Membership: event.MembershipJoin},
		"peer": {EventSender: b.EventSender{Sender: "peer"}, Membership: event.MembershipJoin},
	}}}, nil
}
func (*account) GetCapabilities(context.Context, *b.Portal) *event.RoomFeatures {
	return &event.RoomFeatures{Reply: event.CapLevelFullySupported, Edit: event.CapLevelFullySupported, Delete: event.CapLevelFullySupported}
}
func (a *account) HandleMatrixMessage(ctx context.Context, msg *b.MatrixMessage) (*b.MatrixMessageResponse, error) {
	a.calls.Add(1)
	if msg.Content.Body == "refuse" {
		return nil, errors.New("fixture refused send")
	}
	target := ""
	if msg.ReplyTo != nil {
		target = string(msg.ReplyTo.ID)
	}
	a.reply <- target
	select {
	case <-a.release:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return &b.MatrixMessageResponse{DB: &database.Message{ID: "outbound", SenderID: "self", Timestamp: time.Now()}}, nil
}

func (a *account) HandleMatrixEdit(context.Context, *b.MatrixEdit) error {
	if a.reject.Load() {
		return errors.New("fixture refused edit")
	}
	return nil
}
func (a *account) HandleMatrixMessageRemove(context.Context, *b.MatrixMessageRemove) error {
	if a.reject.Load() {
		return errors.New("fixture refused deletion")
	}
	return nil
}

func (*account) PreHandleMatrixReaction(_ context.Context, m *b.MatrixReaction) (b.MatrixReactionPreResponse, error) {
	return b.MatrixReactionPreResponse{SenderID: "self", Emoji: m.Content.RelatesTo.Key, MaxReactions: 1}, nil
}
func (*account) HandleMatrixReaction(context.Context, *b.MatrixReaction) (*database.Reaction, error) {
	return &database.Reaction{}, nil
}
func (*account) HandleMatrixReactionRemove(context.Context, *b.MatrixReactionRemove) error {
	return nil
}

func waitFor(t *testing.T, label string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatal(label)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func TestRoundTrip(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "loop-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	writeConfig(t, dir, wa.ExampleConfig)
	t.Chdir(dir)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	t.Setenv("TMPDIR", dir)
	br, s, err := runner.Open("config.yaml", "store", "@owner:messages.invalid", &wa.WhatsAppConnector{})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	log := br.Log.With().Str("sender", "secret-contact").Logger()
	log.Info().Msg("private chat")
	log.Debug().Err(errors.New("failed to download media: download failed with status code 410")).Str("url", "secret-path").Msg("Failed to reupload WhatsApp attachment")
	log.Error().Err(errors.New("failed to reupload media: secret-file")).Msg("Failed to reupload WhatsApp attachment")
	for _, failure := range []error{whatsmeow.ErrInvalidMediaEncSHA256, whatsmeow.ErrInvalidUnencryptedMediaSHA256} {
		log.Debug().Err(fmt.Errorf("%w: %w", b.ErrMediaDownloadFailed, failure)).Msg("Failed to reupload WhatsApp attachment")
	}
	log.Error().Err(errors.New("secret-error")).Msg("Failed to reupload WhatsApp attachment")
	paths, err := filepath.Glob(filepath.Join(dir, "media-diagnostics-*", "status"))
	if err != nil || len(paths) != 1 {
		t.Fatal("diagnostic file missing")
	}
	got, err := os.ReadFile(paths[0])
	if err != nil || string(got) != "media download http_410\nmedia storage unknown\nmedia download ciphertext_hash\nmedia download unencrypted_hash\nmedia transfer unknown\n" {
		t.Fatal("unexpected diagnostic output or privacy leak")
	}
	if err = br.StartConnectors(ctx); err != nil {
		t.Fatal(err)
	}
	defer br.Stop()
	user, err := br.GetUserByMXID(ctx, s.Owner)
	if err != nil {
		t.Fatal(err)
	}
	remote := &account{reply: make(chan string, 4), release: make(chan struct{}, 1)}
	remote.reads = make(chan b.MatrixReadReceipt, 32)
	remote.privacy = make(chan string, 1)
	s.Signals = remote
	defer close(remote.release)
	login, err := user.NewLogin(ctx, &database.UserLogin{ID: "self", RemoteName: "fixture"}, &b.NewLoginParams{LoadUserLogin: func(ctx context.Context, l *b.UserLogin) error { l.Client = remote; return nil }})
	if err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(dir, "bridge.sock")
	stop := make(chan error, 1)
	go func() { stop <- s.Serve(ctx, socket) }()
	defer func() {
		cancel()
		if err := <-stop; err != nil {
			t.Error(err)
		}
	}()
	waitFor(t, "socket", func() bool { _, err := os.Stat(socket); return err == nil })
	tr := &http.Transport{DialContext: func(c context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(c, "unix", socket)
	}}
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, Timeout: 5 * time.Second}
	request := func(method, path, body string, want int) string {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, method, "http://local"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != want {
			t.Fatalf("%s %s: %d %v %s", method, path, res.StatusCode, err, data)
		}
		return string(data)
	}
	recv := func(id n.MessageID, timers ...database.DisappearingSetting) (room, eventID string) {
		t.Helper()
		var timer database.DisappearingSetting
		if len(timers) > 0 {
			timer = timers[0]
		}
		result := login.QueueRemoteEvent(&simplevent.PreConvertedMessage{
			EventMeta: simplevent.EventMeta{Type: b.RemoteEventMessage, PortalKey: n.PortalKey{ID: "peer", Receiver: "self"}, Sender: b.EventSender{Sender: "peer"}, CreatePortal: true},
			ID:        id, Data: &b.ConvertedMessage{Disappear: timer, Parts: []*b.ConvertedMessagePart{{Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: string(id)}}}},
		})
		if !result.Queued && !result.Success {
			t.Fatalf("receive: %+v", result)
		}
		waitFor(t, "inbound persistence", func() bool {
			return s.DB.QueryRow("SELECT room,id FROM events WHERE kind='m.room.message' AND json_extract(raw,'$.content.body')=?", id).Scan(&room, &eventID) == nil
		})
		waitFor(t, "upstream mapping", func() bool {
			var mapped string
			return br.DB.RawDB.QueryRow("SELECT mxid FROM message WHERE id=?", id).Scan(&mapped) == nil && mapped == eventID
		})
		return
	}
	room, inbound := recv("inbound")
	base := "/rooms/" + room
	send := func(body, txn string, want int) string {
		t.Helper()
		raw := request("PUT", base+"/send/m.room.message/"+txn, fmt.Sprintf(`{"msgtype":"m.text","body":%q,"m.relates_to":{"m.in_reply_to":{"event_id":%q}}}`, body, inbound), want)
		if want != 200 {
			return ""
		}
		var data struct {
			ID string `json:"event_id"`
		}
		if err := json.Unmarshal([]byte(raw), &data); err != nil || data.ID == "" {
			t.Fatalf("send response: %s", raw)
		}
		return data.ID
	}
	marker := func() string {
		var m string
		_ = s.DB.QueryRow("SELECT event_id FROM receipts WHERE room=? AND user=?", room, s.Owner).Scan(&m)
		return m
	}
	statusOf := func(id string) string {
		var state string
		_ = s.DB.QueryRow("SELECT json_extract(raw,'$.content.status') FROM events WHERE kind='com.beeper.message_send_status' AND target=? ORDER BY seq DESC LIMIT 1", id).Scan(&state)
		return state
	}
	checkSend := func(id, state string) {
		t.Helper()
		var stored string
		if err := s.DB.QueryRow("SELECT status FROM sends WHERE event_id=?", id).Scan(&stored); err != nil || stored != state {
			t.Fatalf("delivery state: got %q, expected %q: %v", stored, state, err)
		}
	}
	send("offline", "offline", 503)
	login.BridgeState.Send(status.BridgeState{StateEvent: status.StateConnected})
	waitFor(t, "connected", func() bool { return strings.Contains(request("GET", "/health", "", 200), `"connected":true`) })
	request("GET", base+"/messages", "", 200)
	if marker() != "" {
		t.Fatal("opening marked read")
	}
	send("refuse", "txn-fail", 409)
	var failed string
	if err := s.DB.QueryRow("SELECT event_id FROM sends WHERE status LIKE 'FAIL%'").Scan(&failed); err != nil {
		t.Fatal(err)
	}
	if marker() != "" || !strings.HasPrefix(statusOf(failed), "FAIL") {
		t.Fatal("failure was not persisted before response")
	}
	checkSend(failed, statusOf(failed))
	send("refuse", "txn-fail", 409)
	// Hold a reply in the connector while its HTTP request is running.
	result := make(chan *http.Response, 2)
	submit := func() {
		req, err := http.NewRequestWithContext(ctx, "PUT", "http://local"+base+"/send/m.room.message/txn-send", strings.NewReader(fmt.Sprintf(`{"msgtype":"m.text","body":"!bridge logout","m.relates_to":{"m.in_reply_to":{"event_id":%q}}}`, inbound)))
		if err != nil {
			t.Fatal(err)
		}
		go func() { res, _ := client.Do(req); result <- res }()
	}
	submit()
	select {
	case target := <-remote.reply:
		if target != "inbound" {
			t.Fatal("incorrect reply target")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("reply not delivered to connector")
	}
	var sent string
	if err := s.DB.QueryRow("SELECT event_id FROM sends WHERE status='pending'").Scan(&sent); err != nil {
		t.Fatal(err)
	}
	checkSend(sent, "pending")
	submit()
	select {
	case <-result:
		t.Fatal("reported success before connector confirmation")
	case <-time.After(100 * time.Millisecond):
	}
	if marker() != "" || len(remote.reads) != 0 {
		t.Fatal("opening, failure or pending reply marked read")
	}
	remote.release <- struct{}{}
	for range 2 {
		res := <-result
		if res == nil || res.StatusCode != 200 {
			t.Fatal("confirmed reply failed")
		}
		var body map[string]string
		err := json.NewDecoder(res.Body).Decode(&body)
		res.Body.Close()
		if err != nil || body["event_id"] != sent {
			t.Fatal("retry changed reply ID")
		}
	}
	waitFor(t, "missing confirmation", func() bool { return statusOf(sent) == "SUCCESS" })
	checkSend(sent, "SUCCESS")
	_, newer := recv("newer")
	remote.privacy <- "all"
	select {
	case r := <-remote.reads:
		var submitted int64
		if err := s.DB.QueryRow("SELECT ts FROM events WHERE id=?", sent).Scan(&submitted); err != nil {
			t.Fatal(err)
		}
		if r.Implicit || string(r.EventID) != inbound || r.Receipt.Timestamp.UnixMilli() != submitted || r.ReadUpTo.UnixMilli() > submitted {
			t.Fatal("read extended beyond submitted reply")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("missing confirmed network read")
	}
	if marker() != sent || marker() == newer {
		t.Fatalf("wrong read marker %s", marker())
	}
	if send("!bridge logout", "txn-send", 200) != sent || remote.calls.Load() != 2 {
		t.Fatal("duplicate network attempt")
	}
	// Status events are attached when reading history. Keep the original send identity too.
	history := request("GET", base+"/messages", "", 200)
	if !strings.Contains(history, `"transaction_id":"txn-send"`) {
		t.Fatal("history dropped the local send transaction ID")
	}
	react := func(txn string) string {
		raw := request("PUT", base+"/send/m.reaction/"+txn, fmt.Sprintf(`{"m.relates_to":{"rel_type":"m.annotation","event_id":%q,"key":"😂"}}`, inbound), 200)
		var result map[string]string
		if err := json.Unmarshal([]byte(raw), &result); err != nil {
			t.Fatal(err)
		}
		id := result["event_id"]
		waitFor(t, "reaction success", func() bool { return statusOf(id) == "SUCCESS" })
		return id
	}
	first := react("first")
	duplicate := react("duplicate")
	active := func() string {
		var id string
		if err := s.DB.QueryRow("SELECT coalesce(group_concat(id),'') FROM events WHERE kind='m.reaction' AND target=? AND redacted=0", inbound).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	if active() != first {
		t.Fatal("duplicate acknowledgement changed the removable reaction")
	}
	// Replay the local row left behind by an older adapter, then restart the store.
	waitFor(t, "duplicate confirmations", func() bool {
		var n int
		return s.DB.QueryRow("SELECT count(*) FROM events WHERE target=? AND kind='com.beeper.message_send_status'", duplicate).Scan(&n) == nil && n >= 2
	})
	if _, err := s.DB.Exec(`INSERT INTO events(id,room,sender,ts,kind,raw)
 SELECT ?,room,sender,ts+1,kind,json_set(raw,'$.event_id',?) FROM events WHERE id=?`, duplicate, duplicate, first); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	if active() != first {
		t.Fatal("stale duplicate survived restart")
	}
	request("PUT", base+"/redact/"+duplicate+"/stale", "{}", 409)
	if active() != first {
		t.Fatal("rejected removal hid original")
	}
	request("PUT", base+"/redact/"+first+"/undo", "{}", 200)
	if active() != "" {
		t.Fatal("undo returned before removing reaction")
	}
	edit := fmt.Sprintf(`{"msgtype":"m.text","body":"* changed","m.new_content":{"msgtype":"m.text","body":"changed"},"m.relates_to":{"rel_type":"m.replace","event_id":%q}}`, sent)
	remote.reject.Store(true)
	request("PUT", base+"/send/m.room.message/edit-fail", edit, 409)
	request("PUT", base+"/redact/"+sent+"/delete-fail", "{}", 409)
	checkMutation := func(edits, hidden int) {
		var count, redacted int
		if err := s.DB.QueryRow("SELECT redacted,(SELECT count(*) FROM events WHERE target=? AND relation='m.replace') FROM events WHERE id=?", sent, sent).Scan(&redacted, &count); err != nil || count != edits || redacted != hidden {
			t.Fatalf("edits %d redacted %d err %v", count, redacted, err)
		}
	}
	checkMutation(0, 0)
	remote.reject.Store(false)
	request("PUT", base+"/send/m.room.message/edit-ok", edit, 200)
	checkMutation(1, 0)
	request("PUT", base+"/redact/"+sent+"/delete-ok", "{}", 200)
	checkMutation(1, 1)
	// Exercise the real bridge removal path, including removal of the upstream mapping.
	for _, tc := range []struct {
		name                  string
		mine, expires, retain bool
	}{
		{"sender-revoke", false, false, true},
		{"owner-delete", true, false, false},
		{"disappearing", false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var timer database.DisappearingSetting
			if tc.expires {
				timer = database.DisappearingSetting{Type: event.DisappearingTypeAfterSend, Timer: time.Hour}
			}
			mid := n.MessageID(tc.name)
			_, target := recv(mid, timer)
			var sender id.UserID
			if err := s.DB.QueryRow("select sender from events where id=?", target).Scan(&sender); err != nil {
				t.Fatal(err)
			}
			if tc.retain {
				edit := &event.Event{ID: "$revision", RoomID: id.RoomID(room), Sender: sender, Type: event.EventMessage, Content: event.Content{Raw: map[string]any{"msgtype": "m.text", "body": "* corrected", "m.new_content": map[string]string{"msgtype": "m.text", "body": "corrected"}, "m.relates_to": map[string]string{"rel_type": "m.replace", "event_id": target}}}}
				if err := s.Import(ctx, edit); err != nil {
					t.Fatal(err)
				}
			}
			actor := b.EventSender{Sender: "peer"}
			if tc.mine {
				actor = b.EventSender{}
			}
			login.QueueRemoteEvent(&simplevent.MessageRemove{EventMeta: simplevent.EventMeta{Type: b.RemoteEventMessageRemove, PortalKey: n.PortalKey{ID: "peer", Receiver: "self"}, Sender: actor}, TargetMessage: mid, OnlyForMe: tc.mine})
			waitFor(t, "mapping removal", func() bool {
				var count int
				return br.DB.RawDB.QueryRow("select count(*) from message where id=?", mid).Scan(&count) == nil && count == 0
			})
			raw := request("GET", base+"/messages?limit=50", "", 200)
			if tc.retain {
				if !strings.Contains(raw, `"sender_deleted":true`) || !strings.Contains(raw, `"body":"corrected"`) {
					t.Fatal("missing marked edited text after revoke")
				}
				request("PUT", base+"/send/m.room.message/stale-reply", fmt.Sprintf(`{"msgtype":"m.text","body":"test","m.relates_to":{"m.in_reply_to":{"event_id":%q}}}`, target), 404)
				request("PUT", base+"/send/m.reaction/stale-reaction", fmt.Sprintf(`{"m.relates_to":{"rel_type":"m.annotation","key":"x","event_id":%q}}`, target), 404)
			} else if strings.Contains(raw, `"body":"`+tc.name+`"`) {
				t.Fatal("protected or locally deleted text still visible")
			}
		})
	}
	if len(remote.reads) != 0 {
		t.Fatal("duplicate send, edit, reaction or deletion emitted another read")
	}
	t.Logf("confirmed %s, refused %s, newer message unread, %d network sends", sent, failed, remote.calls.Load())
}
