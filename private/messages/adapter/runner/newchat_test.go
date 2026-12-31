package runner_test

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tg "go.mau.fi/mautrix-telegram/pkg/connector"
	wa "go.mau.fi/mautrix-whatsapp/pkg/connector"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	n "maunium.net/go/mautrix/bridgev2/networkid"
	"messages/adapter/runner"
)

type directory struct{ account }

func (*directory) ResolveIdentifier(_ context.Context, identifier string, _ bool) (*b.ResolveIdentifierResponse, error) {
	if identifier != "+15555550111" && identifier != "@tester" {
		return nil, nil
	}
	name := "Recipient"
	return &b.ResolveIdentifierResponse{UserID: "peer", UserInfo: &b.UserInfo{Name: &name}, Chat: &b.CreateChatResponse{PortalKey: n.PortalKey{ID: "peer", Receiver: "self"}}}, nil
}

func TestStartChat(t *testing.T) {
	for _, tc := range []struct {
		name, config, identifier string
		connector                b.NetworkConnector
	}{
		{"whatsapp", wa.ExampleConfig, "+15555550111", &wa.WhatsAppConnector{}},
		{"telegram", strings.Replace(tg.ExampleConfig, "tjyd5yge35lbodk1xwzw2jstp90k55qz", "offline_fixture", 1), "@tester", &tg.TelegramConnector{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, err := os.MkdirTemp("/tmp", "start-")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			writeConfig(t, dir, tc.config)
			t.Chdir(dir)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			br, s, err := runner.Open("config.yaml", "store", "@owner:messages.invalid", tc.connector)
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
			remote := &directory{}
			remote.reads = make(chan b.MatrixReadReceipt, 1)
			_, err = user.NewLogin(ctx, &database.UserLogin{ID: "self", RemoteName: "fixture"}, &b.NewLoginParams{LoadUserLogin: func(ctx context.Context, l *b.UserLogin) error { l.Client = remote; return nil }})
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
			post := func(path, body string, want int) map[string]any {
				t.Helper()
				res, err := client.Post("http://local"+path, "application/json", strings.NewReader(body))
				if err != nil {
					t.Fatal(err)
				}
				defer res.Body.Close()
				if res.StatusCode != want {
					t.Fatalf("%s: %d", path, res.StatusCode)
				}
				var data map[string]any
				if want == 200 {
					if err = json.NewDecoder(res.Body).Decode(&data); err != nil {
						t.Fatal(err)
					}
				}
				return data
			}
			post("/resolve", `{"identifier":"123456789"}`, 400)
			if post("/start", `{"token":"fake"}`, 200)["expired"] != true {
				t.Fatal("invalid token")
			}
			if post("/resolve", `{"identifier":"+15555550999"}`, 200)["unresolved"] != true {
				t.Fatal("unknown recipient")
			}
			preview := post("/resolve", `{"identifier":"`+tc.identifier+`"}`, 200)
			var count int
			if err = s.DB.QueryRow("SELECT count(*) FROM conversations").Scan(&count); err != nil || count != 0 || preview["name"] != "Recipient" {
				t.Fatal("preview changed rooms", err, count, preview)
			}
			body := `{"token":"` + preview["token"].(string) + `"}`
			room := post("/start", body, 200)["room"]
			if room == nil || room == "" || post("/start", body, 200)["room"] != room || remote.calls.Load() != 0 || len(remote.reads) != 0 {
				t.Fatal("did not quietly reuse DM", room)
			}
		})
	}
}
