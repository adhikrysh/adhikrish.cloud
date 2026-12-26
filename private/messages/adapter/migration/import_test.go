package migration_test

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"google.golang.org/protobuf/proto"
	"maunium.net/go/mautrix/event"
	"messages/adapter/migration"
	"os"
	"path/filepath"
	"testing"
)

// Exercise actual SQLite files, FTS5, wire payloads, overlapping historical
// rooms, redactions and late replies. A second run must refuse to overwrite.
func TestOfflineMigration(t *testing.T) {
	dir := t.TempDir()
	cfg := migration.Config{Synapse: dir, Bridge: filepath.Join(dir, "original.db"), Out: filepath.Join(dir, "out"), Server: "test.invalid", Bot: "@bot:test.invalid", Owner: "@owner:test.invalid"}
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	open := func(path string) *sql.DB { db, err := sql.Open("sqlite3", path); check(err); return db }
	exec := func(db *sql.DB, q string, args ...any) { t.Helper(); _, err := db.Exec(q, args...); check(err) }
	b := open(cfg.Bridge)
	exec(b, `
 CREATE TABLE user_login(bridge_id,user_mxid,id);
 INSERT INTO user_login VALUES('','@owner:test.invalid','1');
 CREATE TABLE whatsmeow_lid_map(pn,lid);
 INSERT INTO whatsmeow_lid_map VALUES ('2','22'),('1','11');
 CREATE TABLE portal(bridge_id,id,mxid,receiver);
 INSERT INTO portal VALUES('','22@lid','!current','1'),('','32@lid','!old','1'),('','3@g.us','!group','1');
 CREATE TABLE whatsapp_history_sync_conversation(bridge_id,user_login_id,chat_jid,history_chat_jid,last_message_timestamp,unread_count,marked_as_unread);
 INSERT INTO whatsapp_history_sync_conversation VALUES('','1','22@lid','2@s.whatsapp.net',42,0,0),('','1','32@lid','2@s.whatsapp.net',42,0,0),('','1','3@g.us','3@g.us',60,0,1);
 CREATE TABLE reaction(bridge_id,message_id,message_part_id,sender_id,sender_mxid,emoji_id,room_id,room_receiver,mxid,timestamp,emoji,metadata);
 CREATE TABLE message(bridge_id,id,part_id,mxid,room_id,room_receiver,sender_id,sender_mxid,timestamp,edit_count,double_puppeted,reply_to_id,metadata);
 INSERT INTO message(bridge_id,id,part_id,mxid,room_id,room_receiver) VALUES('','32@lid:32@lid:ref','','$old','32@lid','1'),('','22@lid:22@lid:ref','','$ref','22@lid','1');
 CREATE TABLE whatsapp_history_sync_message(bridge_id,user_login_id,chat_jid,sender_jid,message_id,timestamp,data);`)
	hash := sha256.Sum256([]byte("abc"))
	for key, m := range map[string]*waE2E.Message{
		"ref":        {Conversation: proto.String("duplicate")},
		"reply":      {ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: proto.String("historical"), ContextInfo: &waE2E.ContextInfo{StanzaID: proto.String("ref"), Participant: proto.String("2@s.whatsapp.net")}}},
		"voice":      {AudioMessage: &waE2E.AudioMessage{PTT: proto.Bool(true), Seconds: proto.Uint32(5), Waveform: []byte{4, 9}, DirectPath: proto.String("/private-path/audio"), Mimetype: proto.String("audio/ogg")}},
		"clip":       {PtvMessage: &waE2E.VideoMessage{Seconds: proto.Uint32(8), Width: proto.Uint32(420), Height: proto.Uint32(420), Caption: proto.String("round video"), DirectPath: proto.String("/private-path/clip"), Mimetype: proto.String("video/mp4")}},
		"doc":        {DocumentMessage: &waE2E.DocumentMessage{FileName: proto.String("sample.pdf"), Caption: proto.String("caption"), Mimetype: proto.String("application/pdf"), DirectPath: proto.String("/private-path/doc")}},
		"restricted": {ImageMessage: &waE2E.ImageMessage{FileSHA256: hash[:], ViewOnce: proto.Bool(true), DirectPath: proto.String("/private-path/view"), Caption: proto.String("restricted")}},
		"expiring":   {VideoMessage: &waE2E.VideoMessage{ContextInfo: &waE2E.ContextInfo{Expiration: proto.Uint32(10)}, DirectPath: proto.String("/private-path/temp"), Caption: proto.String("restricted")}},
		"photo":      {ImageMessage: &waE2E.ImageMessage{FileSHA256: hash[:], Mimetype: proto.String("image/jpeg")}},
	} {
		web := &waWeb.WebMessageInfo{Key: &waCommon.MessageKey{ID: proto.String(key)}, MessageTimestamp: proto.Uint64(42), Message: m}
		if key == "reply" {
			// The outer edit ID differs from the original ID stored by the bridge.
			web.Key.ID = proto.String("edit")
			web.Message = &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{Type: waE2E.ProtocolMessage_MESSAGE_EDIT.Enum(), Key: &waCommon.MessageKey{ID: proto.String(key)}, EditedMessage: m}}
			web.Reactions = []*waWeb.Reaction{{Key: &waCommon.MessageKey{FromMe: proto.Bool(true)}, Text: proto.String("👍")}}
		}
		payload, err := proto.Marshal(&waHistorySync.HistorySyncMsg{Message: web})
		check(err)
		exec(b, "INSERT INTO whatsapp_history_sync_message VALUES('','1','22@lid','22@lid',?,42,?)", key, payload)
	}
	check(b.Close())
	syn := open(filepath.Join(dir, "homeserver.db"))
	exec(syn, `
 CREATE TABLE events(room_id,event_id,stream_ordering,outlier,rejection_reason,origin_server_ts);
 INSERT INTO events VALUES('!current','$ref',1,0,NULL,50000),('!old','$old',2,0,NULL,50000),('!old','$gone',3,0,NULL,55000),('!group','$separate',4,0,NULL,60000);
 CREATE TABLE event_json(event_id,json);
 INSERT INTO event_json SELECT event_id,'{"sender":"@sender:test.invalid","origin_server_ts":50000,"type":"m.room.message","content":{"msgtype":"m.text","body":"existing"}}' FROM events;
 UPDATE event_json SET json=replace(json,'existing','separate') WHERE event_id='$separate';
 CREATE TABLE redactions(redacts);
 INSERT INTO redactions VALUES('$gone');
 CREATE TABLE current_state_events(room_id,event_id);
 CREATE TABLE room_account_data(user_id,room_id,account_data_type,content);
 CREATE TABLE room_tags(user_id,room_id,tag,content);
 INSERT INTO room_tags VALUES('@owner:test.invalid','!current','m.favourite','{}');
 CREATE TABLE receipts_linearized(room_id,event_id,user_id,receipt_type,thread_id);
 INSERT INTO receipts_linearized VALUES('!current','$ref','@owner:test.invalid','m.read',NULL);
 CREATE TABLE local_media_repository(media_id,media_type,media_length,quarantined_by);
 INSERT INTO local_media_repository VALUES('abcdefgh','image/jpeg',3,NULL);`)
	check(syn.Close())
	media := filepath.Join(dir, "media_store", "local_content", "ab", "cd")
	check(os.MkdirAll(media, 0700))
	check(os.WriteFile(filepath.Join(media, "efgh"), []byte("abc"), 0600))
	r, err := migration.Run(t.Context(), cfg)
	check(err)
	t.Logf("coverage: %+v", r)
	if r.Staged != 8 || r.Protected != 2 || r.RemoteMedia != 3 || r.AlreadyMapped != 1 || r.Recovered != 7 || r.Media != 1 || r.Aliases != 1 || r.Redacted != 1 || r.Duplicates != 1 || r.Verified != 9 || r.InferredReceipts != 1 || r.OwnerReceipts != 2 {
		t.Fatal("unexpected coverage")
	}
	if _, err = migration.Run(t.Context(), cfg); err == nil {
		t.Fatal("overwrote destination")
	}
	db := open(filepath.Join(cfg.Out, "store.db"))
	defer db.Close()
	for _, query := range []string{
		"SELECT count(*) FROM events WHERE room='!group' AND id='$separate'",
		"SELECT count(*) FROM events WHERE room='!current' AND reply_to='$ref'",
		"SELECT count(*) FROM search WHERE search MATCH 'historical'",
		"SELECT count(*) FROM search WHERE search MATCH 'existing'",
		"SELECT count(*) FROM events WHERE sender='@owner:test.invalid' AND kind='m.reaction'",
		"SELECT count(*) FROM account WHERE kind='m.tag'",
		"SELECT count(*) FROM receipts WHERE event_id='$separate'",
		"SELECT count(*) FROM account WHERE room='!group' AND kind='m.marked_unread'",
		"SELECT count(*) FROM receipts WHERE event_id='$ref'",
		"SELECT count(*) FROM events WHERE json_extract(raw,'$.content.url')='mxc://test.invalid/abcdefgh'",
	} {
		var count int
		check(db.QueryRow(query).Scan(&count))
		if count != 1 {
			t.Fatalf("%s returned %d", query, count)
		}
	}
	var leaked int
	check(db.QueryRow("SELECT count(*) FROM events WHERE raw LIKE '%private-path%' OR raw LIKE '%restricted%'").Scan(&leaked))
	if leaked != 0 {
		t.Fatal("leaked private media")
	}
	mapping := open(filepath.Join(cfg.Out, "bridge.db"))
	defer mapping.Close()
	for _, key := range []string{"audio", "clip", "doc"} {
		var payload []byte
		check(mapping.QueryRow("SELECT json_extract(metadata,'$.media_meta') FROM message WHERE json_extract(metadata,'$.media_meta.whatsapp_media.direct_path')=?", "/private-path/"+key).Scan(&payload))
		var pm msgconv.PreparedMedia
		check(json.Unmarshal(payload, &pm))
		switch key {
		case "audio":
			if pm.FailedKeys.Type != whatsmeow.MediaAudio || pm.MsgType != event.MsgAudio || pm.MSC3245Voice == nil || pm.MSC1767Audio.Duration != 5000 || pm.MSC1767Audio.Waveform[1] != 9 {
				t.Fatal("missing voice metadata")
			}
		case "clip":
			if pm.FailedKeys.Type != whatsmeow.MediaVideo || pm.MsgType != event.MsgVideo || pm.Body != "round video" || pm.TypeDescription != "video message" || pm.Info.Duration != 8000 || pm.Info.Width != 420 {
				t.Fatal("missing PTV metadata")
			}
		case "doc":
			if pm.FailedKeys.Type != whatsmeow.MediaDocument || pm.FileName != "sample.pdf" || pm.Body != "caption" {
				t.Fatal("missing document metadata")
			}
		}
	}
	check(mapping.QueryRow("SELECT count(*) FROM message WHERE id IN ('22@lid:22@lid:restricted','22@lid:22@lid:expiring') AND metadata!='{}'").Scan(&leaked))
	if leaked != 0 {
		t.Fatal("retained protected retry metadata")
	}
	original := open(cfg.Bridge)
	var count int
	check(original.QueryRow("SELECT count(*) FROM message").Scan(&count))
	if count != 2 {
		t.Fatal("source changed")
	}
	exec(original, "UPDATE whatsapp_history_sync_message SET data=x'FF' WHERE message_id='reply'")
	check(original.Close())
	cfg.Out = filepath.Join(dir, "bad")
	if _, err = migration.Run(t.Context(), cfg); err == nil {
		t.Fatal("accepted corrupt history")
	}
	if _, err = os.Stat(cfg.Out); !os.IsNotExist(err) {
		t.Fatal("published partial import")
	}
}
