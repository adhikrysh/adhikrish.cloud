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
	return &b.MatrixMessageResponse{DB: &database.Message{ID: "42", SenderID: "100", Timestamp: time.Now()}}, nil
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
	t.Log("verified self, DM, mention, supergroup, broadcast, failed and confirmed replies")
}
