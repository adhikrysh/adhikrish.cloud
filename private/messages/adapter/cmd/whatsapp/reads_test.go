package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"go.mau.fi/util/dbutil"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
)

// Exercise real LID lookups, bridge mappings, durable reads, /sync and
// history on the Unix socket. No server or WhatsApp device is contacted.
func TestReadReceipts(t *testing.T) {
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir, err := os.MkdirTemp("/tmp", "reader-")
	check(err)
	defer os.RemoveAll(dir)
	db, err := sql.Open("sqlite3", filepath.Join(dir, "bridge.db"))
	check(err)
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE whatsmeow_lid_map(lid TEXT PRIMARY KEY,pn TEXT UNIQUE);
 INSERT INTO whatsmeow_lid_map VALUES('10','100'),('20','200'),('30','300');
 CREATE TABLE portal(bridge_id,id,receiver,mxid);
 INSERT INTO portal VALUES('','20@lid','100','!dm'),('','123@g.us','','!group');
 CREATE TABLE message(bridge_id,id,part_id,mxid,room_id,room_receiver);
 INSERT INTO message VALUES('','200@s.whatsapp.net:100@s.whatsapp.net:abc','','$dm','20@lid','100'),
 ('','123@g.us:10@lid:abc','','$group','123@g.us',''),('','123@g.us:100@s.whatsapp.net:def','','$second','123@g.us',''),
 ('','123@g.us:10@lid:ghi','','$unread','123@g.us','');`)
	check(err)
	wrapped, err := dbutil.NewWithDB(db, "sqlite3")
	check(err)
	device := &store.Device{LIDs: sqlstore.NewCachedLIDMap(wrapped)}
	o := &observer{db: db, login: "100", client: whatsmeow.NewClient(device, nil), owners: []types.JID{types.NewJID("10", "lid"), types.NewJID("100", types.DefaultUserServer)}, watching: make(map[types.JID]*watch)}
	open := func() *adapter.Store {
		s, err := adapter.Open(dir, "test.invalid", "@bot:test.invalid")
		check(err)
		o.store = s
		s.Signals = o
		return s
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	s := open()
	for _, target := range []id.EventID{"$dm", "$group", "$second", "$unread"} {
		room := id.RoomID("!group")
		if target == "$dm" {
			room = "!dm"
		}
		check(s.Import(ctx, &event.Event{ID: target, RoomID: room, Sender: s.Owner, Timestamp: 1, Type: event.EventMessage, Content: event.Content{Raw: map[string]any{"msgtype": "m.text", "body": "example"}}}))
	}
	_, err = s.DB.Exec(`INSERT INTO profiles(user,raw) VALUES('@whatsapp_lid-20:test.invalid','{"displayname":"Pat"}')`)
	check(err)
	sock := filepath.Join(dir, "test.sock")
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", sock)
	}}}
	defer client.CloseIdleConnections()
	serve := func(s *adapter.Store) func() {
		ctx, stop := context.WithCancel(ctx)
		done := make(chan error, 1)
		go func() { done <- s.Serve(ctx, sock) }()
		until := time.Now().Add(2 * time.Second)
		for {
			if _, err := os.Stat(sock); err == nil {
				break
			}
			if time.Now().After(until) {
				t.Fatal("socket timed out")
			}
			time.Sleep(10 * time.Millisecond)
		}
		return func() { stop(); check(<-done); check(s.Close()) }
	}
	get := func(path string, v any) {
		t.Helper()
		res, err := client.Get("http://adapter" + path)
		check(err)
		defer res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("%s: %d", path, res.StatusCode)
		}
		check(json.NewDecoder(res.Body).Decode(v))
	}
	stop := serve(s)
	type batch struct {
		Next    string `json:"next_batch"`
		Updates []struct {
			ID    string
			Count int `json:"read_count"`
		} `json:"read_updates"`
		Rooms struct{ Join map[string]any }
	}
	var first batch
	get("/sync", &first)
	group := types.NewJID("123", types.GroupServer)
	peer := types.NewJID("200", types.DefaultUserServer)
	other := types.NewJID("300", types.DefaultUserServer)
	send := func(chat, reader types.JID, kind types.ReceiptType, ts int64, ids ...string) {
		o.handle(ctx, &events.Receipt{Type: kind, MessageIDs: ids, Timestamp: time.Unix(ts, 0), MessageSource: types.MessageSource{Chat: chat, Sender: reader, IsGroup: chat == group}})
	}
	send(group, peer, types.ReceiptTypeDelivered, 9, "abc")
	send(group, peer, types.ReceiptTypeReadSelf, 9, "abc")
	send(group, peer, types.ReceiptTypePlayed, 9, "abc")
	send(group, o.owners[0], types.ReceiptTypeRead, 9, "abc")
	send(peer, other, types.ReceiptTypeRead, 9, "abc")
	check(s.GhostIntent("lid-20").MarkRead(ctx, "!group", "$group", time.Unix(8, 0)))
	var unchanged batch
	get("/sync?since="+first.Next, &unchanged)
	if len(unchanged.Updates) != 0 || unchanged.Next != first.Next {
		t.Fatal("false positive read")
	}
	send(group, peer, types.ReceiptTypeRead, 15, "abc", "def", "abc")
	send(group, types.NewJID("20", "lid"), types.ReceiptTypeRead, 10, "abc")
	send(group, peer, types.ReceiptTypeRead, 20, "abc")
	send(group, other, types.ReceiptTypeRead, 12, "abc")
	send(peer, peer, types.ReceiptTypeRead, 11, "abc")
	var changes batch
	get("/sync?since="+first.Next, &changes)
	if len(changes.Updates) != 3 || len(changes.Rooms.Join) != 0 {
		t.Fatalf("receipt-only sync %+v", changes)
	}
	stop()
	s = open()
	defer serve(s)()
	type readers struct {
		List []struct {
			ID, Name string
			Ts       int64
		} `json:"readers"`
	}
	var groupReaders readers
	get("/rooms/!group/event/$group/readers", &groupReaders)
	if len(groupReaders.List) != 2 || groupReaders.List[1].Ts != 10000 || groupReaders.List[1].Name != "Pat" {
		t.Fatalf("reader mismatch %+v", groupReaders)
	}
	var wrongRoom readers
	get("/rooms/!dm/event/$group/readers", &wrongRoom)
	if len(wrongRoom.List) != 0 {
		t.Fatal("cross-room leak")
	}
	var page struct {
		Chunk []struct {
			Event string `json:"event_id"`
			Count int    `json:"read_count"`
		}
	}
	get("/rooms/!group/messages", &page)
	if len(page.Chunk) != 3 || page.Chunk[0].Count != 0 || page.Chunk[1].Count != 1 || page.Chunk[2].Count != 2 {
		t.Fatalf("unexpected history %+v", page)
	}
	// A read arrives before the outbound mapping has committed. The retry
	// should wake a long poll for exactly this target.
	_, err = db.Exec("DELETE FROM message WHERE mxid='$unread'")
	check(err)
	send(group, peer, types.ReceiptTypeRead, 21, "ghi")
	_, err = db.Exec("INSERT INTO message VALUES('','123@g.us:10@lid:ghi','','$unread','123@g.us','')")
	check(err)
	var delayed batch
	get("/sync?since="+changes.Next+"&timeout=3000", &delayed)
	if len(delayed.Updates) != 1 || delayed.Updates[0].ID != "$unread" || delayed.Updates[0].Count != 1 || len(delayed.Rooms.Join) != 0 {
		t.Fatalf("missing delayed read %+v", delayed)
	}
	// A blocked or hidden contact must never inherit a previous online state.
	watch := &watch{subscribed: time.Now(), ready: make(chan struct{})}
	o.watching[peer] = watch
	o.handle(ctx, &events.Presence{From: peer})
	if !watch.current.Online || watch.current.ExpiresAt <= time.Now().UnixMilli() {
		t.Fatal("missing presence expiry")
	}
	o.handle(ctx, &events.Presence{From: peer, Unavailable: true, LastSeen: time.Unix(1234, 0)})
	if watch.current.LastSeen != 1234000 || watch.current.Online {
		t.Fatal("invalid last seen")
	}
	o.handle(ctx, &events.Presence{From: peer, Unavailable: true})
	if watch.current.LastSeen != 0 || watch.current.Online {
		t.Fatal("hidden last seen leaked")
	}
	o.handle(ctx, &events.Blocklist{})
	if len(o.watching) != 0 {
		t.Fatal("block did not clear presence")
	}
	var privacy map[string]any
	get("/privacy", &privacy)
	if len(privacy) > 0 {
		t.Fatal("guessed privacy while offline")
	}
	t.Log("verified 3 explicit read updates, 2 group readers, no adjacent inference and no room rebuild")
}
