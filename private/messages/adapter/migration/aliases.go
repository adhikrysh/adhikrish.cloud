package migration

import (
	"database/sql"
	"errors"

	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"maunium.net/go/mautrix/bridgev2/networkid"
)

// Require both the device's current phone mapping and an overlapping
// WhatsApp message ID. A reused phone number alone proves nothing.
func (s *session) pair(raw map[string]portal) error {
	byChat := map[string]map[string]string{}
	if err := s.each(s.bridge, `SELECT room_id,id,mxid FROM message WHERE bridge_id='' AND room_receiver IN ('',?) AND part_id='' AND mxid NOT LIKE '~fake:%'`, func(row *sql.Rows) error {
		var jid, mid, eid string
		if err := row.Scan(&jid, &mid, &eid); err != nil {
			return err
		}
		parsed, err := waid.ParseMessageID(networkid.MessageID(mid))
		if err != nil {
			return nil
		}
		if byChat[jid] == nil {
			byChat[jid] = map[string]string{}
		}
		sender := s.canonical(parsed.Sender.String())
		if sender == s.canonical(jid) {
			sender = "peer"
		}
		k := sender + "\x00" + parsed.ID
		if _, exists := byChat[jid][k]; exists {
			return errors.New("multiple event mappings in one chat")
		}
		byChat[jid][k] = eid
		return nil
	}, s.login); err != nil {
		return err
	}
	return s.each(s.bridge, `SELECT chat_jid,history_chat_jid FROM whatsapp_history_sync_conversation WHERE bridge_id='' AND user_login_id=? AND history_chat_jid LIKE '%@s.whatsapp.net'`, func(row *sql.Rows) error {
		var old, phone string
		if err := row.Scan(&old, &phone); err != nil {
			return err
		}
		current := s.lids[phone]
		if current == "" || old == current || raw[old].room == "" || raw[current].room == "" {
			return nil
		}
		if associated := s.lids[old]; associated != "" && associated != current {
			return errors.New("conflicting device mapping")
		}
		for k, alias := range byChat[old] {
			if canonical := byChat[current][k]; canonical != "" {
				s.lids[old] = current
				s.duplicates[alias] = canonical
				if _, err := s.store.DB.Exec("INSERT INTO event_aliases(alias,event_id) VALUES(?,?)", alias, canonical); err != nil {
					return err
				}
				s.Duplicates++
			}
		}
		if s.lids[old] != current {
			return errors.New("unverified chat alias")
		}
		return nil
	}, s.login)
}

func (s *session) verify() error {
	if s.Orphans != 0 || s.Staged != s.Recovered+s.AlreadyMapped {
		return errors.New("staged coverage gap")
	}
	if err := check(s.bridge); err != nil {
		return err
	}
	if err := check(s.store.DB); err != nil {
		return err
	}
	var count int
	if err := s.store.DB.QueryRow("SELECT count(*) FROM media").Scan(&count); err != nil {
		return err
	}
	if count != s.Media {
		return errors.New("media coverage gap")
	}
	if err := s.bridge.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return errors.New("invalid foreign keys")
	}
	return s.each(s.bridge, `SELECT room_id,mxid FROM message WHERE bridge_id='' AND room_receiver IN ('',?) AND mxid NOT LIKE '~fake:%'`, func(row *sql.Rows) error {
		var chat, mxid string
		if err := row.Scan(&chat, &mxid); err != nil {
			return err
		}
		if alias := s.duplicates[mxid]; alias != "" {
			mxid = alias
		}
		var room string
		if err := s.store.DB.QueryRowContext(s.Context, "SELECT room FROM events WHERE id=?", mxid).Scan(&room); err != nil {
			return err
		}
		if s.portals[chat].room != room {
			return errors.New("event in incorrect room")
		}
		s.Verified++
		return nil
	}, s.login)
}
