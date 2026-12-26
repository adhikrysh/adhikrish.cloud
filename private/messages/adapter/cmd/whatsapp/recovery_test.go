package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"google.golang.org/protobuf/proto"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
)

// Recover a historical image, reject corrupt data, avoid retry storms and
// leave deleted messages alone. No network, phone or real account involved.
func TestMediaRecovery(t *testing.T) {
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	s, err := adapter.Open(dir, "test.invalid", "@bot:test.invalid")
	check(err)
	defer s.Close()
	db, err := sql.Open("sqlite3", filepath.Join(dir, "bridge.db"))
	check(err)
	defer db.Close()
	exec := func(query string, args ...any) { t.Helper(); _, err := db.Exec(query, args...); check(err) }
	exec(`CREATE TABLE message(bridge_id,id,part_id,mxid,room_id,room_receiver,metadata);
 CREATE TABLE whatsapp_history_sync_message(bridge_id,user_login_id,chat_jid,message_id,data);
 CREATE TABLE whatsapp_media_backfill_request(bridge_id,user_login_id,message_id,status);`)
	key := bytes.Repeat([]byte{17}, 32)
	for _, name := range []string{"photo", "stale", "wrong", "deleted"} {
		sum := sha256.Sum256([]byte(name))
		keys := &msgconv.FailedMediaKeys{DirectPath: "/" + name, Key: key, Type: whatsmeow.MediaImage, Length: uint64(len(name)), SHA256: sum[:], EncSHA256: sum[:], MimeType: "image/jpeg"}
		media := &waE2E.ImageMessage{DirectPath: proto.String(keys.DirectPath), MediaKey: key, FileSHA256: sum[:], FileEncSHA256: sum[:], FileLength: &keys.Length, Mimetype: &keys.MimeType}
		// Legacy rows only carry the direct path in the saved protobuf.
		if name == "photo" {
			keys.DirectPath = ""
		}
		payload := &waE2E.Message{ImageMessage: media}
		if name == "photo" {
			payload = &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{Type: waE2E.ProtocolMessage_MESSAGE_EDIT.Enum(), Key: &waCommon.MessageKey{ID: &name}, EditedMessage: payload}}

		}
		wire, err := proto.Marshal(&waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{Key: &waCommon.MessageKey{ID: &name}, Message: payload}})
		check(err)
		exec("INSERT INTO whatsapp_history_sync_message VALUES('','1','22@lid',?,?)", name, wire)
		pm, err := json.Marshal(msgconv.PreparedMedia{Type: event.EventMessage, TypeDescription: "image", MessageEventContent: &event.MessageEventContent{MsgType: event.MsgImage, Body: "caption", Info: &event.FileInfo{MimeType: keys.MimeType}}, FailedKeys: keys})
		check(err)
		meta, err := json.Marshal(waid.MessageMetadata{Error: waid.MsgErrMediaNotFound, FailedMediaMeta: pm})
		check(err)
		exec("INSERT INTO message VALUES('',?,'',?,'22@lid','1',?)", "22@lid:22@lid:"+name, "$"+name, string(meta))
		check(s.Import(ctx, &event.Event{RoomID: "!chat", Sender: "@peer:test.invalid", ID: id.EventID("$" + name), Type: event.EventMessage, Content: event.Content{Parsed: &event.MessageEventContent{MsgType: event.MsgNotice, Body: "unavailable"}}}))
		if name == "photo" {
			_, err = s.DB.Exec("INSERT INTO media_recovery VALUES('$photo','protected',1,unixepoch())")
			check(err)
		}
	}
	check(s.Import(ctx, &event.Event{RoomID: "!chat", Sender: "@peer:test.invalid", ID: "$remove", Type: event.EventRedaction, Redacts: "$deleted"}))
	downloads := map[string]int{}
	requests := 0
	r := recovery{store: s, db: db, login: "1", pace: time.Millisecond,
		download: func(_ context.Context, k *msgconv.FailedMediaKeys, f *os.File) error {
			downloads[k.DirectPath]++
			switch k.DirectPath {
			case "/photo":
				_, err := f.WriteString("photo")
				return err
			case "/wrong":
				_, err := f.WriteString("other")
				return err // correct length, wrong hash
			case "/stale":
				return whatsmeow.ErrMediaDownloadFailedWith410
			default:
				t.Fatalf("unexpected download %q", k.DirectPath)
				return nil
			}
		},
		request: func(_ context.Context, mid networkid.MessageID, k []byte) error {
			if mid != "22@lid:22@lid:stale" || !bytes.Equal(k, key) {
				t.Fatalf("unexpected retry %q", mid)
			}
			requests++
			return nil
		}}
	check(r.runOnce(ctx))
	check(r.runOnce(ctx))
	if requests != 1 || downloads["/photo"] != 1 || downloads["/wrong"] < 1 || downloads["/deleted"] != 0 {
		t.Fatalf("requests=%d downloads=%v", requests, downloads)
	}
	var count int
	check(s.DB.QueryRow("SELECT count(*) FROM edits").Scan(&count))
	if count != 1 {
		t.Fatalf("expected a single edit, got %d", count)
	}
	check(s.DB.QueryRow("SELECT count(*) FROM media").Scan(&count))
	if count != 1 {
		t.Fatal("invalid or duplicate media reached storage")
	}
	check(s.DB.QueryRow("SELECT count(*) FROM events WHERE instr(raw,?)>0", base64.StdEncoding.EncodeToString(key)).Scan(&count))
	if count != 0 {
		t.Fatal("network media key leaked into timeline")
	}
	var uri id.ContentURIString
	check(s.DB.QueryRow(`SELECT json_extract(content,'$.url') FROM edits WHERE target='$photo' AND json_extract(content,'$.body')='caption' AND json_extract(content,'$.msgtype')='m.image'`).Scan(&uri))
	data, err := s.BotIntent().DownloadMedia(ctx, uri, nil)
	check(err)
	if string(data) != "photo" {
		t.Fatal("restored bytes differ")
	}
	check(s.DB.QueryRow(`SELECT count(*) FROM media_recovery WHERE (event_id='$photo' AND status='restored') OR (event_id='$stale' AND status='requested')`).Scan(&count))
	if count != 2 {
		t.Fatal("missing durable recovery state")
	}

	// Only a failed transfer after a phone response warrants one more try.
	for i, body := range []string{"Failed to bridge image, please view it on the WhatsApp app", "media no longer available on phone"} {
		check(s.Import(ctx, &event.Event{RoomID: "!chat", Sender: "@peer:test.invalid", ID: id.EventID("$failure" + string(rune('a'+i))), Timestamp: int64(i + 1), Type: event.EventMessage, Content: event.Content{Raw: map[string]any{"msgtype": "m.notice", "body": "retry", "m.relates_to": map[string]any{"rel_type": "m.replace", "event_id": "$stale"}, "m.new_content": map[string]any{"msgtype": "m.notice", "body": body}}}}))
		check(r.runOnce(ctx))
		check(r.runOnce(ctx))
		if i == 0 {
			t.Setenv("MEDIA_RETRY_ONCE", fmt.Sprintf("%x", sha256.Sum256([]byte("$unrelated:2"))))
			check(r.runOnce(ctx))
			if requests != 2 {
				t.Fatal("unselected transfer retried")
			}
			t.Setenv("MEDIA_RETRY_ONCE", fmt.Sprintf("%x", sha256.Sum256([]byte("$stale:2"))))
			check(r.runOnce(ctx))
			check(r.runOnce(ctx))
			t.Setenv("MEDIA_RETRY_ONCE", fmt.Sprintf("%x", sha256.Sum256([]byte("$stale:3"))))
		}
		if requests != 3 {
			t.Fatalf("expected one extra transfer, got %d total requests", requests)
		}
	}

	// Another chat can deliver the missing file later. Reconcile locally
	// even after the request, preserving the original ID and caption.
	check(s.PutMedia("mxc://test.invalid/later", "image/jpeg", bytes.NewBufferString("stale")))
	check(r.runOnce(ctx))
	check(r.runOnce(ctx))
	check(s.DB.QueryRow("SELECT count(*) FROM edits WHERE target='$stale' AND json_extract(content,'$.url')='mxc://test.invalid/later'").Scan(&count))
	if count != 1 || requests != 3 || downloads["/stale"] != 3 {
		t.Fatal("failed to relink later copy without repeating a network request")
	}
}
