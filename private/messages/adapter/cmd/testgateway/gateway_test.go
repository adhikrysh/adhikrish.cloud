// Exercise the real SQLite store and Node gateway over their private socket.
// Check that late history cannot replace the latest preview, duplicate imports
// stay unique, scoped search works, and media and account state survive reads.
package testgateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
)

type fixtureSignals struct{}

func (fixtureSignals) Privacy(context.Context) string { return "none" }

func (fixtureSignals) Presence(context.Context, id.RoomID) adapter.Presence {
	return adapter.Presence{LastSeen: 3000, ExpiresAt: time.Now().Add(time.Minute).UnixMilli()}
}

func TestGateway(t *testing.T) {
	const host = "messages.invalid"
	const bot = "@whatsappbot:" + host
	const chat = "!fixture:" + host
	const phone = "@whatsapp_lid-123:" + host
	const pn = "@whatsapp_123:" + host
	t.Setenv("WHATSAPP_SELF", phone+","+pn)
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	dir, err := os.MkdirTemp("/tmp", "gateway-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	db, err := adapter.Open(dir, host, bot)
	if err != nil {
		t.Fatal(err)
	}
	db.Owner = "@owner:" + host
	putIn := func(room, id, kind, sender string, ts int64, content map[string]any) {
		t.Helper()
		row := map[string]any{"type": kind, "event_id": "$" + id, "room_id": room, "origin_server_ts": ts, "sender": sender, "content": content}
		if kind == "m.bridge" {
			row["state_key"] = "whatsapp"
		}
		b, err := json.Marshal(row)
		if err != nil {
			t.Fatal(err)
		}
		var e event.Event
		if err = json.Unmarshal(b, &e); err != nil {
			t.Fatal(err)
		}
		if err = db.Import(ctx, &e); err != nil {
			t.Fatal(err)
		}
	}
	put := func(id, kind, sender string, ts int64, content map[string]any) {
		t.Helper()
		putIn(chat, id, kind, sender, ts, content)
	}
	put("bridge", "m.bridge", bot, 1000, map[string]any{
		"bridgebot": bot, "protocol": map[string]string{"id": "whatsapp"},
		"com.beeper.room_type.v2": "dm", "channel": map[string]string{"id": "example", "displayname": "Test portal (WA)"}})
	audio, err := os.Open("../../../test/fixtures/note.ogg")
	if err != nil {
		t.Fatal(err)
	}
	defer audio.Close()
	if err = db.PutMedia("mxc://messages.invalid/note", "audio/ogg", audio); err != nil {
		t.Fatal(err)
	}
	if err = db.PutMedia("mxc://messages.invalid/old", "audio/ogg", strings.NewReader("old recording")); err != nil {
		t.Fatal(err)
	}
	original := map[string]any{"msgtype": "m.audio", "body": "old recording", "url": "mxc://messages.invalid/old",
		"m.relates_to": map[string]any{"m.in_reply_to": map[string]string{"event_id": "$before"}}}
	put("reply", "m.room.message", phone, 3000, original)
	edit := func(key, target, sender string, ts int64, replacement map[string]any) {
		put(key, "m.room.message", sender, ts, map[string]any{
			"body": "* updated", "msgtype": "m.audio", "url": "mxc://messages.invalid/old",
			"m.new_content": replacement,
			"m.relates_to":  map[string]string{"event_id": "$" + target, "rel_type": "m.replace"}})
	}
	edit("previous", "reply", phone, 3100, original)
	edit("replacement", "reply", phone, 3200, map[string]any{
		"msgtype": "m.audio", "body": "caption", "filename": "voice.ogg", "url": "mxc://messages.invalid/note",
		"info":                     map[string]any{"mimetype": "audio/ogg", "duration": 400},
		"org.matrix.msc3245.voice": map[string]any{},
		"org.matrix.msc1767.audio": map[string]any{"waveform": []int{0, 512, 1024}}})
	edit("malicious", "reply", "@whatsapp_456:"+host, 3300, original)
	edit("retracted", "reply", phone, 3400, original)
	put("redactEdit", "m.room.redaction", phone, 3500, map[string]any{"redacts": "$retracted"})
	// An edit that removes the file must disable the original URL.
	put("archive0", "m.room.message", phone, 1500, original)
	edit("noFile", "archive0", phone, 3400, map[string]any{"msgtype": "m.text", "body": "no file"})
	for range 2 {
		put("before", "m.room.message", "@whatsapp_456:"+host, 2000, map[string]any{"body": "train tickets", "msgtype": "m.text"})
	}
	for i := 1; i < 54; i++ {
		put(fmt.Sprintf("archive%d", i), "m.room.message", phone, 1500, map[string]any{"body": "archive", "msgtype": "m.text"})
	}
	put("change", "m.room.message", "@whatsapp_456:"+host, 2100, map[string]any{
		"body": "* evening tickets", "msgtype": "m.text",
		"m.new_content": map[string]string{"body": "evening tickets", "msgtype": "m.text"},
		"m.relates_to":  map[string]string{"event_id": "$before", "rel_type": "m.replace"}})
	put("reaction", "m.reaction", phone, 2200, map[string]any{
		"m.relates_to": map[string]string{"event_id": "$before", "rel_type": "m.annotation", "key": "👍"}})
	for i, sender := range []string{"@whatsapp_456:" + host, "@whatsapp_lid-789:" + host} {
		put(fmt.Sprintf("peerReaction%d", i), "m.reaction", sender, 2201, map[string]any{
			"m.relates_to": map[string]string{"event_id": "$before", "rel_type": "m.annotation", "key": "👍"}})
	}
	// An out-of-order redaction must prevent indexing the original.
	put("redact", "m.room.redaction", phone, 1700, map[string]any{"redacts": "$deleted"})
	put("deleted", "m.room.message", phone, 1650, map[string]any{"body": "removed", "msgtype": "m.audio", "url": "mxc://messages.invalid/old"})
	edit("deletedEdit", "deleted", phone, 3400, original)
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = adapter.Open(dir, host, bot)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.Owner = "@owner:" + host
	sock := filepath.Join(dir, "adapter.sock")
	done := make(chan error, 1)
	db.Signals = fixtureSignals{}
	go func() { done <- db.Serve(ctx, sock) }()
	for {
		if _, err := os.Stat(sock); err == nil {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("server stopped: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(10 * time.Millisecond):
		}
	}
	// Simulate consecutive syncs over the same socket as the Node gateway.
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return new(net.Dialer).DialContext(ctx, "unix", sock)
	}}
	defer transport.CloseIdleConnections()
	client := http.Client{Transport: transport}
	cursor := ""
	var tagged string
	poll := func(wantUnread, wantEvents int, directed ...bool) string {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, "GET", "http://adapter/sync?since="+url.QueryEscape(cursor), nil)
		if err != nil {
			t.Fatal(err)
		}
		response, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var page struct {
			Next  string `json:"next_batch"`
			Rooms struct {
				Join map[string]struct {
					Timeline struct{ Events []event.Event }
					Unread   struct {
						Count           int  `json:"notification_count"`
						Directed        bool `json:"directed"`
						DirectedMessage *struct {
							ID string `json:"event_id"`
						} `json:"directed_message"`
						TaggedMessage *struct {
							ID string `json:"event_id"`
						} `json:"tagged_message"`
					} `json:"unread_notifications"`
				}
			}
		}
		if err = json.NewDecoder(response.Body).Decode(&page); err != nil {
			t.Fatal(err)
		}
		view := page.Rooms.Join[chat]
		if response.StatusCode != 200 || page.Next == "" || view.Unread.Count != wantUnread || len(view.Timeline.Events) != wantEvents || len(directed) == 0 && view.Timeline.Events[0].ID != "$reply" {
			t.Fatalf("preview, alias or status mismatch: status=%d unread=%d events=%d", response.StatusCode, view.Unread.Count, len(view.Timeline.Events))
		}
		if len(directed) > 0 && view.Unread.Directed != directed[0] {
			t.Fatalf("directed=%v, want %v", view.Unread.Directed, directed[0])
		}
		cursor = page.Next
		tagged = ""
		if view.Unread.TaggedMessage != nil {
			tagged = view.Unread.TaggedMessage.ID
		}
		if view.Unread.Directed != (view.Unread.DirectedMessage != nil) {
			t.Fatal("inconsistent directed message")
		}
		if view.Unread.Directed {
			return view.Unread.DirectedMessage.ID
		}
		return ""
	}
	poll(1, 1)
	for i := range 10 {
		put(fmt.Sprintf("status%d", i), "com.beeper.message_send_status", bot, int64(4000+i), map[string]any{
			"status": "SUCCESS", "m.relates_to": map[string]string{"event_id": "$reply", "rel_type": "m.reference"}})
	}
	poll(1, 11)
	owner, _, err := db.NewUserIntent(ctx, db.Owner, "")
	if err != nil {
		t.Fatal(err)
	}
	if err = owner.MarkRead(ctx, chat, "$before", time.Now()); err != nil {
		t.Fatal(err)
	}
	poll(0, 1)
	t.Log("confirmed no status replay or incoming unread from phone aliases")
	cmd := exec.CommandContext(ctx, "node", "test/adapter.ts", sock)
	cmd.Dir = "../../.."
	out, err := cmd.CombinedOutput()
	t.Log(string(out))
	if err != nil {
		t.Fatal(err)
	}
	peer := "@whatsapp_456:" + host
	incoming := func(key string, ts int64, extra map[string]any) {
		extra["msgtype"] = "m.text"
		extra["body"] = "hello"
		put(key, "m.room.message", peer, ts, extra)
	}
	mention := func(user string) map[string]any {
		return map[string]any{"m.mentions": map[string]any{"user_ids": []string{user}}}
	}
	reply := func(eventID string) map[string]any {
		return map[string]any{"m.relates_to": map[string]any{"m.in_reply_to": map[string]string{"event_id": eventID}}}
	}
	incoming("everyone", 4100, map[string]any{"m.mentions": map[string]any{"room": true}})
	incoming("other", 4200, mention(peer))
	incoming("otherReply", 4300, reply("$other"))
	poll(3, 1, false)
	incoming("direct", 4400, mention(phone))
	incoming("later", 4500, map[string]any{})
	if got := poll(5, 1, true); got != "$direct" || tagged != "$direct" {
		t.Fatal(got)
	}
	if err = owner.MarkRead(ctx, chat, "$direct", time.Now()); err != nil {
		t.Fatal(err)
	}
	poll(1, 1, false)
	ordinary := reply("$reply")
	ordinary["m.mentions"] = mention(phone)["m.mentions"] // bridgev2 adds the parent automatically.
	incoming("replyPhone", 4600, ordinary)
	if got := poll(2, 1, true); got != "$replyPhone" || tagged != "" {
		t.Fatal(got)
	}
	// The tab has closed. Exercise the actual bridgev2 callback against
	// durable sends and interleave a newer incoming message before the ack.
	for i, status := range []event.MessageStatus{event.MessageStatusFail, event.MessageStatusSuccess} {
		key := fmt.Sprintf("send%d", i)
		put(key, "m.room.message", string(db.Owner), int64(5000+i), map[string]any{"msgtype": "m.text", "body": "reply"})
		if _, err = db.DB.Exec("INSERT INTO sends(txn,room,event_id,status) VALUES(?,?,?,'pending')", key, chat, "$"+key); err != nil {
			t.Fatal(err)
		}
		if i == 1 {
			incoming("new", 6000, mention(string(db.Owner)))
		}
		db.SendMessageStatus(ctx, &bridgev2.MessageStatus{Status: status}, &bridgev2.MessageStatusEventInfo{RoomID: chat, SourceEventID: id.EventID("$" + key)})
		if i == 0 {
			poll(2, 2, true)
		} else {
			poll(1, 2, true)
		}
		var read string
		if err = db.DB.QueryRow("SELECT event_id FROM receipts WHERE user=? AND room=?", db.Owner, chat).Scan(&read); err != nil {
			t.Fatal(err)
		}
		if read != []string{"$direct", "$send1"}[i] {
			t.Fatalf("wrong marker after %s: %s", status, read)
		}
	}
	if err = owner.MarkRead(ctx, chat, "$new", time.Now()); err != nil {
		t.Fatal(err)
	}
	poll(0, 1, false)
	incoming("webReply", 6100, reply("$send1"))
	poll(1, 1, true)
	put("removed", "m.room.redaction", peer, 6200, map[string]any{"redacts": "$webReply"})
	poll(0, 1, false)
	put("group", "m.bridge", bot, 6300, map[string]any{
		"bridgebot": bot, "protocol": map[string]string{"id": "whatsapp"},
		"channel": map[string]string{"id": "group", "displayname": "Test group"}})
	incoming("groupMention", 6400, mention(phone))
	incoming("olderReply", 6350, reply("$send1"))
	incoming("newer", 6500, map[string]any{})
	cmd = exec.CommandContext(ctx, "node", "test/adapter.ts", sock, "priority")
	cmd.Dir = "../../.."
	if out, err = cmd.CombinedOutput(); err != nil {
		t.Fatalf("group priority: %v: %s", err, out)
	}
	t.Log(string(out))
	incoming("afterRead", 6600, mention(string(db.Owner)))
	put("fromPhone", "m.room.message", phone, 6700, map[string]any{"msgtype": "m.text", "body": "answered"})
	incoming("unrelated", 6800, map[string]any{})
	poll(2, 1, false)
	put("photo", "m.room.message", peer, 7100, map[string]any{"msgtype": "m.image", "url": "mxc://messages.invalid/photo", "body": "lake sunset"})
	put("svg", "m.room.message", peer, 7100, map[string]any{"msgtype": "m.image", "url": "mxc://messages.invalid/vector", "body": "lake.svg"})
	put("video", "m.room.message", peer, 7200, map[string]any{"msgtype": "m.video", "url": "mxc://messages.invalid/video", "body": "lake video"})
	put("link", "m.room.message", peer, 7300, map[string]any{"msgtype": "m.text", "body": "visit https://example.org"})
	put("file", "m.room.message", peer, 7400, map[string]any{"msgtype": "m.file", "body": "guide.pdf", "url": "mxc://messages.invalid/file"})
	verify := func(mode string) {
		t.Helper()
		cmd := exec.CommandContext(ctx, "node", "test/adapter.ts", sock, mode)
		cmd.Dir = "../../.."
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v: %s", mode, err, out)
		} else {
			t.Log(string(out))
		}
	}
	putIn("!other:"+host, "otherBridge", "m.bridge", bot, 7500, map[string]any{"bridgebot": bot, "protocol": map[string]string{"id": "whatsapp"}, "channel": map[string]string{"displayname": "Another room"}})
	for _, name := range []string{"other", "internal"} {
		putIn("!"+name+":"+host, name+"Event", "m.room.message", peer, 7600, map[string]any{"msgtype": "m.text", "body": "another room"})
	}
	verify("browse")
	put("removePhoto", "m.room.redaction", peer, 7500, map[string]any{"redacts": "$photo"})
	verify("personal")

	picture, err := os.Open("../../../test/fixtures/contact0.png")
	if err != nil {
		t.Fatal(err)
	}
	defer picture.Close()
	const avatar = "mxc://messages.invalid/speaker"
	if err = db.PutMedia(avatar, "image/png", picture); err != nil {
		t.Fatal(err)
	}
	ghost := db.GhostIntent("456")
	if err = ghost.SetDisplayName(ctx, "Taylor (WA)"); err != nil {
		t.Fatal(err)
	}
	if err = ghost.SetAvatarURL(ctx, avatar); err != nil {
		t.Fatal(err)
	}
	if err = ghost.EnsureJoined(ctx, chat); err != nil {
		t.Fatal(err)
	}
	// Place the original outside both the current history and context page.
	for i := range 55 {
		incoming(fmt.Sprintf("filler%d", i), int64(8000+i), map[string]any{})
	}
	incoming("quote", 8100, reply("$before"))
	incoming("quoteVoice", 8101, reply("$reply"))
	incoming("quoteHidden", 8102, reply("$otherEvent"))
	incoming("quoteDeleted", 8103, reply("$photo"))
	put("long", "m.room.message", peer, 8104, map[string]any{"msgtype": "m.text", "body": strings.Repeat("🌳", 5000)})
	incoming("quoteLong", 8105, reply("$long"))
	verify("speakers")
	// The old membership still carries the avatar. Removal must win.
	if err = ghost.SetAvatarURL(ctx, ""); err != nil {
		t.Fatal(err)
	}
	put("removeOriginal", "m.room.redaction", peer, 8200, map[string]any{"redacts": "$before"})
	verify("removed")
	put("post", "m.room.message", string(db.Owner), 8300, map[string]any{"msgtype": "m.text", "body": "Meet by the lake"})
	for _, ts := range []int64{8500, 8400, 8600} {
		if err = db.RecordReads(ctx, chat, []id.EventID{"$post"}, id.UserID(peer), time.UnixMilli(ts)); err != nil {
			t.Fatal(err)
		}
	}
	verify("receipts")
	if err = owner.MarkRead(ctx, chat, "$post", time.Now()); err != nil {
		t.Fatal(err)
	}
	// Match the exact markup generated by WhatsApp msgconv.addMentions.
	tagReply := func(parent, user string) map[string]any {
		body := reply(parent)
		body["m.mentions"] = mention(user)["m.mentions"]
		body["format"] = "org.matrix.custom.html"
		body["formatted_body"] = `<a href="` + id.UserID(user).URI().MatrixToURL() + `">name</a>`
		return body
	}
	incoming("explicit", 8700, tagReply("$post", pn))
	incoming("ordinary", 8800, ordinary)
	otherTag := tagReply("$missing", peer)
	otherTag["m.mentions"] = map[string]any{"user_ids": []string{phone, peer}}
	incoming("noParent", 8900, otherTag)
	if got := poll(3, 1, true); got != "$noParent" || tagged != "$explicit" {
		t.Fatalf("directed %q tagged %q", got, tagged)
	}
	edit("removeTag", "explicit", peer, 9000, map[string]any{"msgtype": "m.text", "body": "edited"})
	poll(3, 1, true)
	if tagged != "" {
		t.Fatal("edit removing tag left priority")
	}
	added := tagReply("$reply", phone)
	added["msgtype"] = "m.text"
	added["body"] = "tagged"
	edit("addTag", "ordinary", peer, 9100, added)
	poll(3, 1, true)
	if tagged != "$ordinary" {
		t.Fatal("missing edited explicit LID tag")
	}
	put("withdraw", "m.room.redaction", peer, 9200, map[string]any{"redacts": "$ordinary"})
	poll(2, 1, true)
	if tagged != "" {
		t.Fatal("withdrawn tag left priority")
	}

	incoming("retained", 9300, mention(string(db.Owner)))
	poll(3, 1, true)
	if tagged != "$retained" {
		t.Fatal("missing owner tag")
	}
	// Retained sender revokes are still visible with this marker.
	if _, err = db.DB.Exec(`UPDATE events SET raw=json_set(raw,'$.unsigned.sender_deleted',json('true')) WHERE id='$retained'`); err != nil {
		t.Fatal(err)
	}
	incoming("refresh", 9400, map[string]any{})
	poll(4, 1, true)
	if tagged != "" {
		t.Fatal("retained sender revoke left priority")
	}

	t.Log("a failed send left the marker untouched, a confirmed reply advanced it through the reply only with the tab closed")
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("socket did not shut down")
	}
}
