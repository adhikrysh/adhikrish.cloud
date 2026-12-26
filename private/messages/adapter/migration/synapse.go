package migration

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

func (s *session) canonical(jid string) string {
	if alias := s.lids[jid]; alias != "" {
		return alias
	}
	return jid
}

func (s *session) identities() error {
	var count int
	if err := s.bridge.QueryRow("SELECT count(*),coalesce(min(id),'') FROM user_login WHERE bridge_id='' AND user_mxid=?", s.Owner).Scan(&count, &s.login); err != nil {
		return err
	}
	if count != 1 {
		return errors.New("expected one linked account")
	}
	if err := s.each(s.bridge, "SELECT pn,lid FROM whatsmeow_lid_map", func(row *sql.Rows) error {
		var pn, lid string
		if err := row.Scan(&pn, &lid); err != nil {
			return err
		}
		s.lids[pn+"@s.whatsapp.net"] = lid + "@lid"
		return nil
	}); err != nil {
		return err
	}
	raw := map[string]portal{}
	if err := s.each(s.bridge, "SELECT id,mxid,receiver FROM portal WHERE bridge_id='' AND receiver IN ('',?) AND coalesce(mxid,'')<>''", func(row *sql.Rows) error {
		var p portal
		if err := row.Scan(&p.jid, &p.room, &p.receiver); err != nil {
			return err
		}
		if _, ok := raw[p.jid]; ok {
			return errors.New("ambiguous portal")
		}
		raw[p.jid] = p
		return nil
	}, s.login); err != nil {
		return err
	}
	if len(raw) == 0 {
		return errors.New("no portals")
	}
	// A history JID is weaker evidence than the current device mapping.
	// Never use an old number by itself to merge two linked IDs.
	if err := s.pair(raw); err != nil {
		return err
	}
	for jid, p := range raw {
		active, ok := raw[s.canonical(jid)]
		if !ok {
			active = p
		}
		if p.room != active.room {
			if _, err := s.store.DB.Exec("INSERT INTO aliases(alias,room) VALUES(?,?)", p.room, active.room); err != nil {
				return err
			}
			s.Aliases++
		}
		s.rooms[p.room] = active.room
		s.portals[jid] = active
		s.portals[s.canonical(jid)] = active
		s.Portals++
	}
	return nil
}

func (s *session) events() error {
	// SQLite event_json contains the server event. Modern room versions omit
	// event_id from the signed payload, so always restore it from events.
	return s.each(s.syn, `SELECT e.room_id,e.event_id,j.json,
 EXISTS(SELECT 1 FROM redactions r WHERE r.redacts=e.event_id),
 EXISTS(SELECT 1 FROM current_state_events c WHERE c.room_id=e.room_id AND c.event_id=e.event_id)
 FROM events e JOIN event_json j ON j.event_id=e.event_id
 WHERE e.outlier=0 AND e.rejection_reason IS NULL ORDER BY e.room_id,e.stream_ordering`, func(row *sql.Rows) error {
		var room, mid string
		var raw []byte
		var removed, current bool
		if err := row.Scan(&room, &mid, &raw, &removed, &current); err != nil {
			return err
		}
		canonical, ok := s.rooms[room]
		if !ok {
			return nil
		}
		if s.duplicates[mid] != "" {
			return nil
		}
		var evt event.Event
		if err := json.Unmarshal(raw, &evt); err != nil {
			return err
		}
		if evt.StateKey != nil && (!current || room != canonical) {
			return nil
		}
		if evt.Type.Type == "m.room.encrypted" {
			return errors.New("encrypted event requires decryption")
		}
		evt.RoomID = id.RoomID(canonical)
		evt.ID = id.EventID(mid)
		if rel, ok := evt.Content.Raw["m.relates_to"].(map[string]any); ok {
			patch := func(m map[string]any) {
				if ref, ok := m["event_id"].(string); ok && s.duplicates[ref] != "" {
					m["event_id"] = s.duplicates[ref]
				}
			}
			patch(rel)
			if reply, ok := rel["m.in_reply_to"].(map[string]any); ok {
				patch(reply)
			}
		}
		if removed {
			evt.Content = event.Content{Raw: map[string]any{}}
			evt.Unsigned = event.Unsigned{}
			s.Redacted++
		}
		if err := s.enqueue(&evt); err != nil {
			return err
		}
		s.Events++
		return nil
	})
}

func (s *session) account() error {
	if err := s.each(s.syn, "SELECT room_id,account_data_type,content FROM room_account_data WHERE user_id=?", func(row *sql.Rows) error {
		var room, kind, raw string
		if err := row.Scan(&room, &kind, &raw); err != nil {
			return err
		}
		if room != s.rooms[room] {
			return nil
		}
		_, err := s.store.DB.Exec("INSERT OR REPLACE INTO account(room,kind,raw) VALUES(?,?,?)", room, kind, raw)
		return err
	}, s.Owner); err != nil {
		return err
	}
	tags := map[string]map[string]json.RawMessage{}
	if err := s.each(s.syn, "SELECT room_id,tag,content FROM room_tags WHERE user_id=?", func(row *sql.Rows) error {
		var room, tag string
		var raw []byte
		if err := row.Scan(&room, &tag, &raw); err != nil {
			return err
		}
		if s.rooms[room] != room {
			return nil
		}
		if tags[room] == nil {
			tags[room] = map[string]json.RawMessage{}
		}
		tags[room][tag] = raw
		return nil
	}, s.Owner); err != nil {
		return err
	}
	for room, v := range tags {
		b, err := json.Marshal(map[string]any{"tags": v})
		if err != nil {
			return err
		}
		if _, err = s.store.DB.Exec("INSERT OR REPLACE INTO account(room,kind,raw) VALUES(?,?,?)", room, "m.tag", string(b)); err != nil {
			return err
		}
	}
	return s.each(s.syn, `SELECT r.room_id,r.user_id,r.event_id,e.origin_server_ts FROM receipts_linearized r JOIN events e ON e.event_id=r.event_id AND e.room_id=r.room_id WHERE r.receipt_type IN ('m.read','m.read.private') AND r.thread_id IS NULL`, func(row *sql.Rows) error {
		var room, user, eid string
		var ts int64
		if err := row.Scan(&room, &user, &eid, &ts); err != nil {
			return err
		}
		room = s.rooms[room]
		if room == "" {
			return nil
		}
		if alias := s.duplicates[eid]; alias != "" {
			eid = alias
		}
		_, err := s.store.DB.Exec(`INSERT INTO receipts(room,user,event_id,ts) VALUES(?,?,?,?) ON CONFLICT(room,user) DO UPDATE SET event_id=excluded.event_id,ts=excluded.ts WHERE excluded.ts>ts`, room, user, eid, ts)
		return err
	})
}

var safeID = regexp.MustCompile("^[a-zA-Z0-9_-]{5,255}$")

func (s *session) media() error {
	return s.each(s.syn, `SELECT media_id,coalesce(media_type,'application/octet-stream'),media_length FROM local_media_repository WHERE quarantined_by IS NULL AND media_length IS NOT NULL`, func(row *sql.Rows) error {
		var mid, mime string
		var size int64
		if err := row.Scan(&mid, &mime, &size); err != nil {
			return err
		}
		if !safeID.MatchString(mid) {
			return errors.New("invalid media ID")
		}
		path := filepath.Join(s.Synapse, "media_store", "local_content", mid[:2], mid[2:4], mid[4:])
		f, err := os.Open(path)
		if os.IsNotExist(err) {
			s.MissingMedia++
			return nil
		}
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		if info.Size() != size || !info.Mode().IsRegular() {
			return errors.New("invalid media file")
		}
		hash := sha256.New()
		if err = s.store.PutMedia("mxc://"+s.Server+"/"+mid, strings.TrimSpace(mime), io.TeeReader(f, hash)); err != nil {
			return err
		}
		s.blobs[string(hash.Sum(nil))] = "mxc://" + s.Server + "/" + mid
		s.Media++
		return nil
	})
}
