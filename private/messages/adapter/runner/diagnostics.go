package runner

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Never forward an upstream record. It can contain contacts, URLs and keys.
// mautrix-whatsapp emits expired-link failures at debug level.
type mediaDiagnostics struct {
	mu     sync.Mutex
	path   string
	recent []string
}

// The container has no Docker logs. /tmp is private tmpfs, cleared on stop.
func newMediaDiagnostics() (*mediaDiagnostics, error) {
	dir, err := os.MkdirTemp("", "media-diagnostics-")
	if err != nil {
		return nil, err
	}
	d := &mediaDiagnostics{path: filepath.Join(dir, "status")}
	return d, os.WriteFile(d.path, nil, 0600)
}

func (d *mediaDiagnostics) Write(p []byte) (int, error) {
	const failure = "Failed to reupload WhatsApp attachment"
	if !bytes.Contains(p, []byte(failure)) {
		return len(p), nil
	}
	var entry struct{ Message, Error string }
	if json.Unmarshal(p, &entry) != nil || entry.Message != failure {
		return len(p), nil
	}
	stage, code := "transfer", "unknown"
	reason := strings.ToLower(entry.Error)
	switch {
	case strings.Contains(reason, "failed to reupload media"):
		stage = "storage"
	case strings.Contains(reason, "failed to download media"):
		stage = "download"
	}
	// Only constants may reach the diagnostic stream.
	for _, item := range []struct{ match, category string }{
		{"download failed with status code 403", "http_403"},
		{"download failed with status code 404", "http_404"},
		{"download failed with status code 410", "http_410"},
		{"download failed with status code 429", "http_429"},
		{"download failed with status code 5", "http_5xx"},
		{"hash of media ciphertext", "ciphertext_hash"},
		{"hash of unencrypted media", "unencrypted_hash"},
		{"invalid checksum length", "checksum_length"},
		{"file too short", "truncated"},
		{"media download path does not start", "invalid_path"},
		{"download failed with status code 4", "http_4xx"},
		{"failed to refresh media connections", "connection_refresh"},
		{"hash of media plaintext", "plaintext_hash"},
		{"invalid media hmac", "authentication"},
		{"file length does not match", "length"},
		{"no url", "missing_path"},
		{"no direct path", "missing_path"},
		{"no space left", "disk_full"},
		{"permission denied", "permission"},
		{"database is locked", "db_locked"},
		{"timeout", "timeout"},
		{"deadline exceeded", "timeout"},
		{"connection reset", "connection_reset"},
		{"proxyconnect", "proxy"},
		{"no such host", "dns"},
		{"unexpected eof", "truncated"},
		{"decrypt", "decryption"},
	} {
		if strings.Contains(reason, item.match) {
			code = item.category
			break
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.recent = append(d.recent, fmt.Sprintln("media", stage, code))
	if len(d.recent) > 16 {
		d.recent = d.recent[1:]
	}
	if err := os.WriteFile(d.path, []byte(strings.Join(d.recent, "")), 0600); err != nil {
		return 0, err
	}
	return len(p), nil
}
