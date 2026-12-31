package adapter

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"strconv"
	"time"

	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	n "maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/id"
)

//go:embed telegram.sql
var telegramSchema string

// Only Telegram ghosts support stream-order receipts. Exposing this on the
// owner's intent would also change bridgev2's handling of missing inbox targets.
type telegramPeer struct{ *intent }

var _ b.StreamOrderReadingMatrixAPI = (*telegramPeer)(nil)

func (i telegramPeer) MarkStreamOrderRead(ctx context.Context, room id.RoomID, maxID int64, _ time.Time) error {
	return i.advance(ctx, room, "", maxID)
}
func (i telegramPeer) MarkRead(ctx context.Context, room id.RoomID, target id.EventID, _ time.Time) error {
	return i.advance(ctx, room, target, 0)
}

// Telegram's private-chat message ID is the stream order. Groups, channels,
// Saved Messages and another user's receipt cannot establish a peer read.
func (i telegramPeer) advance(ctx context.Context, room id.RoomID, target id.EventID, maxID int64) error {
	peer, ok := i.ParseGhostMXID(i.user)
	if !ok || i.user == i.TelegramSelf || i.TelegramSelf == "" {
		return nil
	}
	portal, err := i.br.DB.Portal.GetByMXID(ctx, room)
	if err != nil || portal == nil || portal.RoomType != database.RoomTypeDM ||
		portal.ID != n.PortalID("user:"+string(peer)) || i.FormatGhostMXID(n.UserID(portal.Receiver)) != i.TelegramSelf {
		return err
	}
	if target != "" {
		m, err := i.br.DB.Message.GetPartByMXID(ctx, target)
		if err != nil || m == nil || m.Room != portal.PortalKey {
			return err
		}
		maxID, err = strconv.ParseInt(string(m.ID), 10, 32)
		if err != nil {
			return nil
		}
	}
	if maxID <= 0 || maxID > 1<<31-1 {
		return nil
	}
	return i.write(ctx, func(tx *sql.Tx) error {
		var previous int64
		err := tx.QueryRow("SELECT max_id FROM telegram_positions WHERE room=?", room).Scan(&previous)
		if errors.Is(err, sql.ErrNoRows) {
			// Index older messages once, when the first verified receipt arrives.
			rows, err := i.br.DB.RawDB.QueryContext(ctx, `SELECT mxid,id FROM message WHERE bridge_id='' AND room_id=? AND room_receiver=? AND sender_id=?`, portal.ID, portal.Receiver, portal.Receiver)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var key id.EventID
				var native string
				if err = rows.Scan(&key, &native); err != nil {
					return err
				}
				if order, err := strconv.ParseInt(native, 10, 32); err == nil && order > 0 {
					if err = i.telegramOutgoing(tx, room, key, order); err != nil {
						return err
					}
				}
			}
			if err = rows.Err(); err != nil {
				return err
			}
		} else if err != nil || previous >= maxID {
			return err
		}
		if _, err = tx.Exec("INSERT OR REPLACE INTO telegram_positions(room,reader,max_id) VALUES(?,?,?)", room, i.user, maxID); err != nil {
			return err
		}
		// Zero means Telegram supplied no per-message read time.
		_, err = tx.Exec(`INSERT OR IGNORE INTO remote_reads(event_id,reader,ts)
    SELECT event_id,?,0 FROM telegram_outgoing WHERE room=? AND native_id>? AND native_id<=?`, i.user, room, previous, maxID)
		return err
	})
}

// A receipt can arrive before a local confirmation or a history batch.
func (s *Store) telegramOutgoing(tx *sql.Tx, room id.RoomID, key id.EventID, order int64) error {
	if s.TelegramSelf == "" || order <= 0 {
		return nil
	}
	_, err := tx.Exec(`INSERT OR IGNORE INTO telegram_outgoing(room,event_id,native_id)
 SELECT e.room,e.id,? FROM events e JOIN conversations c USING(room)
 WHERE e.room=? AND e.id=? AND c.deleted=0 AND e.sender IN (?,?) AND `+visibleMessage, order, room, key, s.Owner, s.TelegramSelf)
	return err
}

// Older versions retained mapped ghost receipts only. Recheck their room,
// peer and native mapping through the same path as a live receipt.
func (s *Store) RecoverTelegramReads(ctx context.Context) error {
	if s.TelegramSelf == "" {
		return nil
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT r.room,r.user,r.event_id FROM receipts r JOIN conversations c USING(room)
 JOIN events e ON e.id=r.event_id AND e.room=r.room
 WHERE c.deleted=0 AND r.user NOT IN (?,?) AND NOT EXISTS(SELECT 1 FROM telegram_positions p WHERE p.room=r.room)`, s.Owner, s.TelegramSelf)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var room id.RoomID
		var reader id.UserID
		var target id.EventID
		if err = rows.Scan(&room, &reader, &target); err != nil {
			return err
		}
		if err = (telegramPeer{&intent{s, reader}}).advance(ctx, room, target, 0); err != nil {
			return err
		}
	}
	return rows.Err()
}
