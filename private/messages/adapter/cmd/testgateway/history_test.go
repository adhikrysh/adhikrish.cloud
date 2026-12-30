package testgateway

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"messages/adapter"
)

// Benchmark the actual adapter endpoint without a connector or a live account.
// Keep this runnable against the schema before remote_reads was introduced.
func BenchmarkHistory(b *testing.B) {
	dir, err := os.MkdirTemp("/tmp", "history-")
	if err != nil {
		b.Fatal(err)
	}
	defer os.RemoveAll(dir)
	s, err := adapter.Open(dir, "messages.invalid", "@bot:messages.invalid")
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	_, err = s.DB.Exec(`INSERT INTO conversations(room) VALUES('r');
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000)
 INSERT INTO events(id,room,sender,ts,kind,raw)
 SELECT '$'||i,'r','owner',i,'m.room.message',json_object('event_id','$'||i,'room_id','r','sender','owner','origin_server_ts',i,'type','m.room.message','content',json_object('body','synthetic message','msgtype','m.text')) FROM n`)
	if err != nil {
		b.Fatal(err)
	}
	ctx, cancel := context.WithCancel(b.Context())
	sock := filepath.Join(dir, "s")
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, sock) }()
	for {
		if _, err = os.Stat(sock); err == nil {
			break
		}
		select {
		case err = <-done:
			b.Fatal(err)
		case <-time.After(time.Millisecond):
		}
	}
	defer func() { cancel(); <-done }()
	client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "unix", sock)
	}}}
	defer client.CloseIdleConnections()
	page := func(b *testing.B) {
		times := make([]time.Duration, 0, b.N)
		for i := 0; i < b.N; i++ {
			start := time.Now()
			resp, err := client.Get("http://adapter/rooms/r/messages?limit=50")
			if err != nil {
				b.Fatal(err)
			}
			var result struct{ Chunk []json.RawMessage }
			err = json.NewDecoder(resp.Body).Decode(&result)
			resp.Body.Close()
			if err != nil || len(result.Chunk) != 50 {
				b.Fatalf("history: %v, got %d rows", err, len(result.Chunk))
			}
			times = append(times, time.Since(start))
		}
		b.StopTimer()
		slices.Sort(times)
		b.ReportMetric(float64(times[len(times)/2].Microseconds()), "us/p50")
		b.ReportMetric(float64(times[len(times)*95/100].Microseconds()), "us/p95")
	}
	b.Run("no_reads", page)
	var available bool
	if err = s.DB.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='remote_reads')").Scan(&available); err != nil {
		b.Fatal(err)
	}
	if available {
		if _, err = s.DB.Exec("INSERT INTO remote_reads(event_id,reader,ts) SELECT id,'peer',ts FROM events"); err != nil {
			b.Fatal(err)
		}
		b.Run("one_read_each", page)
	}
}
