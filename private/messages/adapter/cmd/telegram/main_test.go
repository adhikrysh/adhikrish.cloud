package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.mau.fi/mautrix-telegram/pkg/connector"
	mx "maunium.net/go/mautrix"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	n "maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/simplevent"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
	"messages/adapter/runner"
)

// The connector, both SQLite databases and socket are real. Only the remote
// Telegram account is simulated, so this never creates an actual session.
type fixture struct {
	reads chan *b.MatrixReadReceipt
}

func (*fixture) Connect(context.Context)                          {}
func (*fixture) Disconnect()                                      {}
func (*fixture) LogoutRemote(context.Context)                     {}
func (*fixture) IsLoggedIn() bool                                 { return true }
func (*fixture) IsThisUser(_ context.Context, user n.UserID) bool { return user == "100" }
func (*fixture) GetUserInfo(_ context.Context, g *b.Ghost) (*b.UserInfo, error) {
	name := string(g.ID)
	return &b.UserInfo{Name: &name}, nil
}
func (*fixture) GetCapabilities(context.Context, *b.Portal) *event.RoomFeatures {
	return &event.RoomFeatures{Reply: event.CapLevelFullySupported}
}
func (*fixture) GetChatInfo(_ context.Context, p *b.Portal) (*b.ChatInfo, error) {
	kind := database.RoomTypeDefault
	if p.ID == "user:200" {
		kind = database.RoomTypeDM
	}
	p.Metadata.(*connector.PortalMetadata).IsSuperGroup = p.ID == "channel:300"
	name := string(p.ID)
	return &b.ChatInfo{Name: &name, Type: &kind, Members: &b.ChatMemberList{IsFull: true, MemberMap: b.ChatMemberMap{
		"100": {EventSender: b.EventSender{Sender: "100", IsFromMe: true, SenderLogin: "100"}, Membership: event.MembershipJoin},
		"200": {EventSender: b.EventSender{Sender: "200"}, Membership: event.MembershipJoin},
	}}}, nil
}
func (*fixture) HandleMatrixMessage(_ context.Context, m *b.MatrixMessage) (*b.MatrixMessageResponse, error) {
	if m.Content.Body == "failed" {
		return nil, errors.New("fixture")
	}
	return &b.MatrixMessageResponse{DB: &database.Message{ID: "42", SenderID: "100", Timestamp: time.Now()}, StreamOrder: 42}, nil
}
func (f *fixture) HandleMatrixReadReceipt(_ context.Context, m *b.MatrixReadReceipt) error {
	f.reads <- m
	return nil
}

func TestTelegram(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "tg-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	cmd := exec.CommandContext(t.Context(), "node", "../../../../infra/scripts/messages-telegram.ts", "configure", filepath.Join(dir, "config.yaml"))
	cmd.Stdin = strings.NewReader("12345\n" + strings.Repeat("a", 32) + "\n")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generate config: %s %v", out, err)
	}
	t.Chdir(dir)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	br, s, err := runner.Open("config.yaml", "store", "@owner:messages.invalid", &connector.TelegramConnector{})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err = br.StartConnectors(ctx); err != nil {
		t.Fatal(err)
	}
	defer br.Stop()
	user, err := br.GetUserByMXID(ctx, s.Owner)
	if err != nil {
		t.Fatal(err)
	}
	remote := &fixture{reads: make(chan *b.MatrixReadReceipt, 8)}
	login, err := user.NewLogin(ctx, &database.UserLogin{ID: "100", RemoteName: "fixture"}, &b.NewLoginParams{LoadUserLogin: func(_ context.Context, l *b.UserLogin) error { l.Client = remote; return nil }})
	if err != nil {
		t.Fatal(err)
	}
	observeLogin(ctx, login, s)
	if err = link(ctx, br, s.Owner); err == nil || err.Error() != "account already exists" {
		t.Fatalf("must reject a second session before requesting a QR, got %v", err)
	}
	login.BridgeState.Send(status.BridgeState{StateEvent: status.StateConnected})
	socket := filepath.Join(dir, "gateway.sock")
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, socket) }()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	defer tr.CloseIdleConnections()
	client := http.Client{Transport: tr, Timeout: 5 * time.Second}
	request := func(method, path, body string, status int, obj any) {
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
		if res.StatusCode != status {
			t.Fatalf("%s: %d", path, res.StatusCode)
		}
		if obj != nil {
			if err = json.NewDecoder(res.Body).Decode(obj); err != nil {
				t.Fatal(err)
			}
		}
	}
	for room, msg := range map[n.PortalID]n.MessageID{"user:200": "41", "channel:300": "300.1", "channel:400": "400.1"} {
		result := login.QueueRemoteEvent(&simplevent.PreConvertedMessage{
			EventMeta: simplevent.EventMeta{Type: b.RemoteEventMessage, PortalKey: n.PortalKey{ID: room, Receiver: "100"}, Sender: b.EventSender{Sender: "200"}, CreatePortal: true},
			ID:        msg, Data: &b.ConvertedMessage{Parts: []*b.ConvertedMessagePart{{Type: event.EventMessage, Content: &event.MessageEventContent{MsgType: event.MsgText, Body: string(room), Mentions: &event.Mentions{UserIDs: []id.UserID{"@telegram_100:messages.invalid"}}}}}},
		})
		if !result.Queued && !result.Success {
			t.Fatal("failed to queue Telegram message")
		}
	}
	deadline := time.Now().Add(6 * time.Second)
	for {
		var count int
		if err = br.DB.RawDB.QueryRow("SELECT count(*) FROM message").Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count == 3 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("only %d mapped messages", count)
		}
		time.Sleep(20 * time.Millisecond)
	}
	var snapshot struct {
		Self  string
		Rooms struct {
			Join map[string]struct {
				Broadcast bool
				State     struct{ Events []event.Event }
				Unread    struct {
					Tag *event.Event `json:"tagged_message"`
				} `json:"unread_notifications"`
			}
		}
	}
	request("GET", "/sync", "", 200, &snapshot)
	if snapshot.Self != "@telegram_100:messages.invalid" || len(snapshot.Rooms.Join) != 3 {
		t.Fatalf("unexpected sync: %+v", snapshot)
	}
	var dm string
	for room, view := range snapshot.Rooms.Join {
		if view.Unread.Tag == nil || view.Unread.Tag.Sender != "@telegram_200:messages.invalid" {
			t.Fatal("missing personal Telegram mention")
		}
		var info event.BridgeEventContent
		for _, e := range view.State.Events {
			if e.Type.Type == "m.bridge" {
				if err = json.Unmarshal(e.Content.VeryRaw, &info); err != nil {
					t.Fatal(err)
				}
			}
		}
		if info.Protocol.ID != "telegram" || info.BridgeBot != "@telegrambot:messages.invalid" || (info.Channel.ID == "channel:400") != view.Broadcast {
			t.Fatalf("wrong broadcast or network identity: %+v %v", info, view.Broadcast)
		}
		if info.BeeperRoomTypeV2 == "dm" && info.Channel.ID == "user:200" {
			dm = room
		}
	}
	if dm == "" {
		t.Fatal("no Telegram DM")
	}
	// Incoming files must rewind after conversion. Telegram's outbound
	// PNG/JPEG sticker path then truncates its input, even with writable=false.
	uri, _, err := br.Bot.UploadMediaStream(ctx, id.RoomID(dm), 3, true, func(w io.Writer) (*b.FileStreamResult, error) {
		if _, err := io.WriteString(w, "png"); err != nil {
			return nil, err
		}
		return &b.FileStreamResult{MimeType: "image/png"}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = br.Bot.DownloadMediaToFile(ctx, uri, nil, false, func(f *os.File) error {
		got, err := io.ReadAll(f)
		if err != nil || string(got) != "png" {
			return errors.New("sticker stream not rewound")
		}
		return f.Truncate(0)
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := br.Bot.DownloadMedia(ctx, uri, nil); err != nil || string(got) != "png" {
		t.Fatal("conversion changed stored media")
	}
	base := "/rooms/" + dm
	request("GET", base+"/messages", "", 200, nil)
	request("PUT", base+"/send/m.room.message/failure", `{"msgtype":"m.text","body":"failed"}`, 409, nil)
	if len(remote.reads) != 0 {
		t.Fatal("open or failed send marked read")
	}
	request("PUT", base+"/send/m.room.message/sent", `{"msgtype":"m.text","body":"ok"}`, 200, nil)
	select {
	case r := <-remote.reads:
		if r.Implicit || r.ExactMessage == nil || r.ExactMessage.ID != "41" {
			t.Fatal("wrong Telegram read boundary")
		}
	case <-time.After(4 * time.Second):
		t.Fatal("missing Telegram receipt")
	}
	var cursor struct {
		Next string `json:"next_batch"`
	}
	request("GET", "/sync", "", 200, &cursor)
	receipt := func(peer n.UserID, target n.MessageID, maxID int64) {
		t.Helper()
		r := login.QueueRemoteEvent(&simplevent.Receipt{
			EventMeta:  simplevent.EventMeta{Type: b.RemoteEventReadReceipt, PortalKey: n.PortalKey{ID: "user:200", Receiver: "100"}, Sender: b.EventSender{Sender: peer, SenderLogin: n.UserLoginID(peer)}},
			LastTarget: target, ReadUpToStreamOrder: maxID,
		})
		if !r.Queued && !r.Success {
			t.Fatal("queue Telegram read")
		}
	}
	var sent string
	if err = br.DB.RawDB.QueryRow("SELECT mxid FROM message WHERE id='42'").Scan(&sent); err != nil {
		t.Fatal(err)
	}
	expectRead := func(want string) {
		t.Helper()
		var update struct {
			Next  string `json:"next_batch"`
			Reads []struct {
				Room, ID string
				Count    int `json:"read_count"`
			} `json:"read_updates"`
		}
		request("GET", "/sync?timeout=1500&since="+cursor.Next, "", 200, &update)
		if len(update.Reads) != 1 || update.Reads[0].ID != want || update.Reads[0].Room != dm || update.Reads[0].Count != 1 {
			t.Fatalf("want only %s read live, got %+v", want, update)
		}
		cursor.Next = update.Next
	}
	receipt("200", "42", 42)
	expectRead(sent)
	// Recreate the old store shape. Recovery must reject another peer and
	// use only the original connector mapping for this DM and login.
	if _, err = s.DB.Exec("DELETE FROM remote_reads; DELETE FROM telegram_outgoing; DELETE FROM telegram_positions"); err != nil {
		t.Fatal(err)
	}
	recoverPeer := func(peer string) {
		t.Helper()
		if _, err = s.DB.Exec("INSERT INTO receipts VALUES(?,?,?,1)", dm, peer, sent); err != nil {
			t.Fatal(err)
		}
		if err = s.RecoverTelegramReads(ctx); err != nil {
			t.Fatal(err)
		}
	}
	recoverPeer("@telegram_999:messages.invalid")
	var count int
	if err = s.DB.QueryRow("SELECT count(*) FROM remote_reads").Scan(&count); err != nil || count != 0 {
		t.Fatalf("another peer recovered a read: %d %v", count, err)
	}
	recoverPeer("@telegram_200:messages.invalid")
	expectRead(sent)
	// Same timestamp for a late history item and two newer messages. Only
	// native order distinguishes them. The next target (44) is absent.
	history := func(name id.EventID, order int64) {
		t.Helper()
		_, err := s.BatchSend(ctx, id.RoomID(dm), &mx.ReqBeeperBatchSend{Events: []*event.Event{{
			ID: name, Sender: s.TelegramSelf, Type: event.EventMessage, Timestamp: 1234567,
			Content: event.Content{Parsed: &event.MessageEventContent{MsgType: event.MsgText, Body: string(name)}},
		}}}, []*b.MatrixSendExtra{{StreamOrder: order}})
		if err != nil {
			t.Fatal(err)
		}
	}
	history("$before", 43)
	history("$after", 45)
	request("GET", "/sync", "", 200, &cursor)
	receipt("999", "50", 50)
	receipt("200", "41", 41)
	receipt("200", "44", 44)
	expectRead("$before")
	history("$late", 40)
	expectRead("$late")
	var page struct {
		Chunk []struct {
			ID    string `json:"event_id"`
			Count int    `json:"read_count"`
		}
	}
	request("GET", base+"/messages", "", 200, &page)
	read := map[string]int{}
	for _, e := range page.Chunk {
		if e.Count != 0 {
			read[e.ID] = e.Count
		}
	}
	if len(page.Chunk) != 6 || len(read) != 3 || read[sent] != 1 || read["$before"] != 1 || read["$late"] != 1 {
		t.Fatalf("unexpected Telegram history %+v", page)
	}
	var details struct {
		Readers []struct {
			ID string
			TS *int64
		}
	}
	request("GET", base+"/event/"+sent+"/readers", "", 200, &details)
	if len(details.Readers) != 1 || details.Readers[0].ID != "@telegram_200:messages.invalid" || details.Readers[0].TS != nil {
		t.Fatalf("invented read time or wrong peer %+v", details)
	}
	if len(remote.reads) != 0 {
		t.Fatal("peer receipt sent an owner read")
	}
	t.Log("verified mapped and missing Telegram targets, recovery, wrong peer, late history and read updates")
	t.Log("verified self, DM, mention, supergroup, broadcast, failed and confirmed replies")
}
