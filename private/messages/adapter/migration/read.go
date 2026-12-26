package migration

import (
	"database/sql"
	"errors"
	"strings"
)

// WhatsApp's unread count describes the original history snapshot. Newer
// incoming messages must stay unread. Like mautrix, treat a missing count
// on an existing conversation as zero and skip our own messages when counting.
// This only writes the offline store and sends no network receipts.
func (s *session) readBoundaries() error {
	selfPhone := "@whatsapp_" + s.login + ":" + s.Server
	selfLID := "@whatsapp_lid-" + strings.TrimSuffix(s.lids[s.login+"@s.whatsapp.net"], "@lid") + ":" + s.Server
	err := s.each(s.bridge, `SELECT p.mxid,c.last_message_timestamp,coalesce(c.unread_count,0),coalesce(c.marked_as_unread,0)
 FROM portal p JOIN whatsapp_history_sync_conversation c ON c.chat_jid=p.id AND c.bridge_id=p.bridge_id
 WHERE p.bridge_id='' AND c.user_login_id=? AND p.receiver IN ('',?) AND p.mxid IS NOT NULL AND c.last_message_timestamp>0`, func(row *sql.Rows) error {
		var room, eid string
		var last, unread, ts int64
		var marked bool
		if err := row.Scan(&room, &last, &unread, &marked); err != nil {
			return err
		}
		if s.rooms[room] != room {
			return nil
		}
		if marked {
			_, err := s.store.DB.Exec(`INSERT OR IGNORE INTO account(room,kind,raw) VALUES(?,'m.marked_unread','{"unread":true}')`, room)
			if err != nil {
				return err
			}
		}
		err := s.store.DB.QueryRowContext(s.Context, `SELECT id,ts FROM events WHERE room=? AND ts<? AND state_key IS NULL
    AND kind IN ('m.room.message','m.sticker') AND redacted=0 AND relation IS NOT 'm.replace'
    AND sender NOT IN (?,?,?) ORDER BY ts DESC,seq DESC LIMIT 1 OFFSET ?`,
			room, (last+1)*1000, s.Owner, selfPhone, selfLID, unread).Scan(&eid, &ts)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		res, err := s.store.DB.Exec(`INSERT INTO receipts(room,user,event_id,ts) VALUES(?,?,?,?)
    ON CONFLICT(room,user) DO UPDATE SET event_id=excluded.event_id,ts=excluded.ts WHERE excluded.ts>ts`, room, s.Owner, eid, ts)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			s.InferredReceipts++
		}
		return nil
	}, s.login, s.login)
	if err != nil {
		return err
	}
	return s.store.DB.QueryRow("SELECT count(*) FROM receipts WHERE user=?", s.Owner).Scan(&s.OwnerReceipts)
}
