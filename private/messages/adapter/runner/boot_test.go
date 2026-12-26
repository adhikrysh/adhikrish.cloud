package runner_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	tg "go.mau.fi/mautrix-telegram/pkg/connector"
	wa "go.mau.fi/mautrix-whatsapp/pkg/connector"
)

// Boot both real executables twice on isolated, empty databases. A config
// parsing error, failed DB upgrade, stale socket or hung shutdown must fail.
// No account credentials, saved logins or connections to a homeserver.
func TestConnectorRestart(t *testing.T) {
	for _, tc := range []struct{ name, network string }{
		{"whatsapp", wa.ExampleConfig},
		{"telegram", strings.Replace(tg.ExampleConfig, "tjyd5yge35lbodk1xwzw2jstp90k55qz", "offline_fixture", 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, err := os.MkdirTemp("/tmp", "boot-")
			if err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(dir)
			var mediaURL string
			bin := filepath.Join(dir, tc.name)
			build := exec.CommandContext(t.Context(), "go", "build", "-tags", "fts5 goolm", "-o", bin, "../cmd/"+tc.name)
			if output, err := build.CombinedOutput(); err != nil {
				t.Fatalf("build: %v %s", err, output)
			}
			if tc.name == "whatsapp" {
				// No config exists at this point. Refuse a noninteractive caller
				// before opening databases, asking for a QR, or touching the network.
				link := exec.CommandContext(t.Context(), bin, "-link")
				link.Dir = dir
				if output, err := link.CombinedOutput(); err == nil || !strings.Contains(string(output), "private interactive terminal") {
					t.Fatalf("unexpected noninteractive link result: %v %s", err, output)
				}
			}
			writeConfig(t, dir, tc.network)
			for boot := 1; boot <= 2; boot++ {
				runUntilReady(t, bin, dir, &mediaURL)
				db, err := sql.Open("sqlite3", "file:"+filepath.Join(dir, "bridge.db")+"?mode=ro")
				if err != nil {
					t.Fatal(err)
				}
				var owner string
				var logins int
				if err = db.QueryRow("SELECT owner,(SELECT count(*) FROM user_login) FROM database_owner WHERE key=0").Scan(&owner, &logins); err != nil {
					t.Fatal(err)
				}
				if err = db.Close(); err != nil {
					t.Fatal(err)
				}
				if owner != "megabridge/mautrix-"+tc.name || logins != 0 {
					t.Fatalf("owner=%s logins=%d", owner, logins)
				}
				t.Logf("boot %d: socket ready, clean stop, owner=%s, logins=%d", boot, owner, logins)
			}
		})
	}
}

func runUntilReady(t *testing.T, bin, dir string, mediaURL *string) {
	t.Helper()
	// Unix socket paths on macOS are limited to 103 bytes.
	sock := filepath.Join(dir, "boot.sock")
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "-socket", sock, "-data", "store")
	cmd.Dir = dir
	var output bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &output
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	stopped := make(chan error, 1)
	go func() { stopped <- cmd.Wait() }()
	for {
		select {
		case err := <-stopped:
			t.Fatalf("exited before socket ready: %v %s", err, output.String())
		case <-time.After(30 * time.Millisecond):
			c, err := net.DialTimeout("unix", sock, 200*time.Millisecond)
			if err != nil {
				continue
			}
			c.Close()
			tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", sock)
			}}
			defer tr.CloseIdleConnections()
			client := &http.Client{Transport: tr, Timeout: 3 * time.Second}
			check := func(method, path, body, byteRange string, want int) []byte {
				t.Helper()
				req, err := http.NewRequestWithContext(ctx, method, "http://local"+path, strings.NewReader(body))
				if err != nil {
					t.Fatal(err)
				}
				if byteRange != "" {
					req.Header.Set("Range", byteRange)
				}
				req.Header.Set("Content-Type", "audio/ogg")
				res, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer res.Body.Close()
				data, err := io.ReadAll(res.Body)
				if err != nil || res.StatusCode != want {
					t.Fatalf("%s %s status %d, %v: %s", method, path, res.StatusCode, err, data)
				}
				return data
			}
			var health map[string]bool
			if err := json.Unmarshal(check("GET", "/health", "", "", 200), &health); err != nil || len(health) == 0 || health["connected"] {
				t.Fatalf("unexpected disconnected health: %v", health)
			}
			check("GET", "/sync", "", "", 200)
			if *mediaURL == "" {
				var reply struct {
					URI string `json:"content_uri"`
				}
				data := check("POST", "/upload?filename=test.ogg", "0123456789", "", 200)
				if err := json.Unmarshal(data, &reply); err != nil || !strings.HasPrefix(reply.URI, "mxc://messages.invalid/") {
					t.Fatalf("upload response: %s", data)
				}
				*mediaURL = "/media/" + strings.TrimPrefix(reply.URI, "mxc://")
			}
			if got := string(check("GET", *mediaURL, "", "bytes=3-5", 206)); got != "345" {
				t.Fatalf("media range %q", got)
			}
			check("GET", *mediaURL, "", "bytes=20-", 416)

			if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
				t.Fatal(err)
			}
			if err := <-stopped; err != nil {
				t.Fatalf("shutdown: %v %s", err, output.String())
			}
			return
		}
	}
}

func writeConfig(t *testing.T, dir, network string) {
	config := fmt.Sprintf(`homeserver:
  domain: messages.invalid
appservice:
  bot:
    username: testbot
  username_template: "network_{{.}}"
bridge:
  command_prefix: "!bridge"
  portal_event_buffer: 64
  permissions:
    "@owner:messages.invalid": admin
database:
  type: sqlite3-fk-wal
  uri: "file:bridge.db?_txlock=immediate"
  max_open_conns: 1
  max_idle_conns: 1
network:
  %s
`, strings.ReplaceAll(network, "\n", "\n  "))
	if err := os.WriteFile(filepath.Join(dir, "config.yaml"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
}
