package adapter

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	mx "maunium.net/go/mautrix"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

func (i *intent) SendMessage(ctx context.Context, r id.RoomID, t event.Type, c *event.Content, x *b.MatrixSendExtra) (*mx.RespSendEvent, error) {
	e := &event.Event{RoomID: r, Sender: i.user, Type: t, Content: *c}
	if x != nil {
		if !x.Timestamp.IsZero() {
			e.Timestamp = x.Timestamp.UnixMilli()
		}
		if x.TransactionID != "" {
			e.ID = id.EventID("$" + hash(r, i.user, x.TransactionID))
		} else if m := x.MessageMeta; m != nil && m.ID != "" && t == event.EventMessage && m.EditCount == 0 && c.AsMessage().RelatesTo.GetReplaceID() == "" {
			e.ID = i.GenerateDeterministicEventID(r, m.Room, m.ID, m.PartID)
		}
	}
	retain := t == event.EventRedaction && i.senderRevoke(ctx, c, x)
	if err := i.write(ctx, func(tx *sql.Tx) error {
		if err := insertEvent(tx, e, retain); err != nil || x == nil {
			return err
		}
		return i.telegramOutgoing(tx, r, e.ID, x.StreamOrder)
	}); err != nil {
		return nil, err
	}
	return &mx.RespSendEvent{EventID: e.ID}, nil
}

// A fallback bot intent can impersonate the original sender. Require the
// remote actor as well as the local intent to match the mapped message.
func (i *intent) senderRevoke(ctx context.Context, c *event.Content, x *b.MatrixSendExtra) bool {
	if i.br == nil || i.br.Network.GetName().NetworkID != "whatsapp" || x == nil || x.MessageMeta == nil || i.user == i.Owner || i.user == i.bot {
		return false
	}
	remote := b.GetRemoteEventFromContext(ctx)
	if remote == nil || remote.GetType() != b.RemoteEventMessageRemove {
		return false
	}
	if del, ok := remote.(b.RemoteDeleteOnlyForMe); ok && del.DeleteOnlyForMe() {
		return false
	}
	actor := remote.GetSender()
	m := x.MessageMeta
	return !actor.IsFromMe && actor.Sender != "" && actor.Sender == m.SenderID && !m.IsDoublePuppeted && m.SenderMXID == i.user && m.MXID == c.AsRedaction().Redacts
}

func (i *intent) SendState(ctx context.Context, r id.RoomID, t event.Type, k string, c *event.Content, ts time.Time) (*mx.RespSendEvent, error) {
	e := &event.Event{RoomID: r, Sender: i.user, Type: t, StateKey: &k, Content: *c}
	if !ts.IsZero() {
		e.Timestamp = ts.UnixMilli()
	}
	if err := i.Import(ctx, e); err != nil {
		return nil, err
	}
	return &mx.RespSendEvent{EventID: e.ID}, nil
}
func readEvent(row *sql.Row) (*event.Event, error) {
	var raw []byte
	if err := row.Scan(&raw); err != nil {
		return nil, err
	}
	var e event.Event
	if err := json.Unmarshal(raw, &e); err != nil {
		return nil, err
	}
	if e.StateKey != nil {
		e.Type.Class = event.StateEventType
	}
	// Unknown network-specific events remain accessible through Content.Raw.
	_ = e.Content.ParseRaw(e.Type)
	return &e, nil
}
func (i *intent) GetEvent(ctx context.Context, r id.RoomID, key id.EventID) (*event.Event, error) {
	return readEvent(i.DB.QueryRowContext(ctx, `SELECT raw FROM events WHERE room=? AND id=coalesce((SELECT event_id FROM event_aliases WHERE alias=?),?)`, r, key, key))
}
func (s *Store) GetStateEvent(ctx context.Context, r id.RoomID, t event.Type, k string) (*event.Event, error) {
	e, err := readEvent(s.DB.QueryRowContext(ctx, `SELECT raw FROM state JOIN events USING(seq) WHERE state.room=? AND state.kind=? AND key=?`, r, t.Type, k))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return e, err
}
func (s *Store) GetPowerLevels(ctx context.Context, r id.RoomID) (*event.PowerLevelsEventContent, error) {
	e, err := s.GetStateEvent(ctx, r, event.StatePowerLevels, "")
	if err != nil {
		return nil, err
	}
	if e == nil {
		return &event.PowerLevelsEventContent{}, nil
	}
	return e.Content.AsPowerLevels(), nil
}
func (s *Store) GetMembers(ctx context.Context, r id.RoomID) (map[id.UserID]*event.MemberEventContent, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT key,json_extract(raw,'$.content') FROM state JOIN events USING(seq) WHERE state.room=? AND state.kind='m.room.member'`, r)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[id.UserID]*event.MemberEventContent)
	for rows.Next() {
		var key id.UserID
		var raw []byte
		var m event.MemberEventContent
		if err = rows.Scan(&key, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &m); err != nil {
			return nil, err
		}
		out[key] = &m
	}
	return out, rows.Err()
}
func (s *Store) GetMemberInfo(ctx context.Context, r id.RoomID, u id.UserID) (*event.MemberEventContent, error) {
	e, err := s.GetStateEvent(ctx, r, event.StateMember, string(u))
	if err != nil {
		return nil, err
	}
	if e == nil {
		return &event.MemberEventContent{Membership: event.MembershipLeave}, nil
	}
	return e.Content.AsMember(), nil
}
func (i *intent) profile(ctx context.Context, v any, merge bool) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	q := "INSERT INTO profiles VALUES(?,?) ON CONFLICT(user) DO UPDATE SET raw=excluded.raw"
	if merge {
		q = "INSERT INTO profiles VALUES(?,?) ON CONFLICT(user) DO UPDATE SET raw=json_patch(profiles.raw,excluded.raw)"
	}
	_, err = i.DB.ExecContext(ctx, q, i.user, string(data))
	return err
}
func (i *intent) SetDisplayName(ctx context.Context, name string) error {
	return i.profile(ctx, object{"displayname": name}, true)
}
func (i *intent) SetAvatarURL(ctx context.Context, url id.ContentURIString) error {
	return i.profile(ctx, object{"avatar_url": url}, true)
}
func (i *intent) SetExtraProfileMeta(ctx context.Context, data any) error {
	return i.profile(ctx, data, true)
}
func (i *intent) SetProfile(ctx context.Context, data any) error { return i.profile(ctx, data, false) }
func membership(tx *sql.Tx, r id.RoomID, u id.UserID, mode string) error {
	var current string
	err := tx.QueryRow("SELECT membership FROM participants WHERE room=? AND user=?", r, u).Scan(&current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if current == "join" || current == mode {
		return nil
	}
	var data []byte
	profile := object{}
	err = tx.QueryRow("SELECT raw FROM profiles WHERE user=?", u).Scan(&data)
	if err == nil {
		if err = json.Unmarshal(data, &profile); err != nil {
			return err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	key := string(u)
	profile["membership"] = mode
	return insert(tx, &event.Event{RoomID: r, Type: event.StateMember, Sender: u, StateKey: &key, Content: event.Content{Raw: profile}})
}
func (i *intent) EnsureJoined(ctx context.Context, r id.RoomID, _ ...b.EnsureJoinedParams) error {
	return i.write(ctx, func(tx *sql.Tx) error { return membership(tx, r, i.user, "join") })
}
func (i *intent) EnsureInvited(ctx context.Context, r id.RoomID, u id.UserID) error {
	return i.write(ctx, func(tx *sql.Tx) error { return membership(tx, r, u, "join") })
}
func (i *intent) CreateRoom(ctx context.Context, req *mx.ReqCreateRoom) (id.RoomID, error) {
	r := req.MeowRoomID
	if r == "" {
		r = req.BeeperLocalRoomID
	}
	if r == "" {
		r = id.RoomID("!" + rand.Text() + ":" + i.server)
	}
	err := i.write(ctx, func(tx *sql.Tx) error {
		key := ""
		state := func(t event.Type, v any) error {
			return insert(tx, &event.Event{RoomID: r, Sender: i.user, StateKey: &key, Type: t, Content: event.Content{Parsed: v}, Timestamp: req.MeowCreateTS})
		}
		creation := req.CreationContent
		if creation == nil {
			creation = object{}
		}
		if err := state(event.StateCreate, creation); err != nil {
			return err
		}
		if req.Name != "" {
			if err := state(event.StateRoomName, object{"name": req.Name}); err != nil {
				return err
			}
		}
		if req.Topic != "" {
			if err := state(event.StateTopic, object{"topic": req.Topic}); err != nil {
				return err
			}
		}
		if req.PowerLevelOverride != nil {
			if err := state(event.StatePowerLevels, req.PowerLevelOverride); err != nil {
				return err
			}
		}
		for _, e := range req.InitialState {
			e.RoomID = r
			if e.Sender == "" {
				e.Sender = i.user
			}
			if e.StateKey == nil {
				e.StateKey = &key
			}
			if err := insert(tx, e); err != nil {
				return err
			}
		}
		for _, group := range [][]id.UserID{{i.user}, req.Invite, req.BeeperInitialMembers} {
			for _, u := range group {
				if err := membership(tx, r, u, "join"); err != nil {
					return err
				}
			}
		}
		_, err := tx.Exec("UPDATE conversations SET deleted=0 WHERE room=?", r)
		return err
	})
	return r, err
}
func (i *intent) DeleteRoom(ctx context.Context, r id.RoomID, puppetsOnly bool) error {
	return i.write(ctx, func(tx *sql.Tx) error {
		if puppetsOnly {
			var joined bool
			if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM participants WHERE room=? AND user=? AND membership='join')", r, i.Owner).Scan(&joined); err != nil {
				return err
			}
			if joined {
				return nil
			}
		}
		if _, err := tx.Exec("UPDATE conversations SET deleted=1 WHERE room=?", r); err != nil {
			return err
		}
		return changed(tx, r)
	})
}
func putAccount(tx *sql.Tx, r id.RoomID, k string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT OR REPLACE INTO account VALUES(?,?,?)", r, k, string(data)); err != nil {
		return err
	}
	return changed(tx, r)
}
func receipt(tx *sql.Tx, r id.RoomID, user id.UserID, key id.EventID, ts int64) error {
	_, err := tx.Exec(`INSERT INTO receipts VALUES(?,?,?,?) ON CONFLICT(room,user) DO UPDATE SET event_id=excluded.event_id,ts=excluded.ts
 WHERE (SELECT (ts,seq)>=(SELECT ts,seq FROM events WHERE id=receipts.event_id) FROM events WHERE id=excluded.event_id)`, r, user, key, ts)
	// Owner reads already change account data and batches change the
	// timeline. Ghost positions don't affect our inbox or prove who
	// read an individual message. Exact reads have their own sync cursor.
	return err
}
func (i *intent) MarkRead(ctx context.Context, r id.RoomID, key id.EventID, ts time.Time) error {
	return i.write(ctx, func(tx *sql.Tx) error { return i.markRead(tx, r, key, ts) })
}
func (i *intent) markRead(tx *sql.Tx, r id.RoomID, key id.EventID, ts time.Time) error {
	if err := receipt(tx, r, i.user, key, ts.UnixMilli()); err != nil {
		return err
	}
	if i.user != i.Owner {
		return nil
	}
	var latest id.EventID
	if err := tx.QueryRow("SELECT event_id FROM receipts WHERE room=? AND user=?", r, i.user).Scan(&latest); err != nil {
		return err
	}
	if err := putAccount(tx, r, "m.fully_read", object{"event_id": latest}); err != nil {
		return err
	}
	return putAccount(tx, r, "m.marked_unread", object{"unread": false})

}
func (i *intent) MarkUnread(ctx context.Context, r id.RoomID, v bool) error {
	return i.write(ctx, func(tx *sql.Tx) error { return putAccount(tx, r, "m.marked_unread", object{"unread": v}) })
}
func (i *intent) MuteRoom(ctx context.Context, r id.RoomID, t time.Time) error {
	return i.write(ctx, func(tx *sql.Tx) error { return putAccount(tx, r, "m.mute", object{"until": t.UnixMilli()}) })
}
func (i *intent) TagRoom(ctx context.Context, r id.RoomID, tag event.RoomTag, on bool) error {
	return i.write(ctx, func(tx *sql.Tx) error {
		v := struct {
			Tags map[string]any `json:"tags"`
		}{map[string]any{}}
		var raw []byte
		err := tx.QueryRow("SELECT raw FROM account WHERE room=? AND kind='m.tag'", r).Scan(&raw)
		if err == nil {
			if err = json.Unmarshal(raw, &v); err != nil {
				return err
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if on {
			v.Tags[string(tag)] = object{}
		} else {
			delete(v.Tags, string(tag))
		}
		return putAccount(tx, r, "m.tag", v)
	})
}
func (i *intent) MarkTyping(ctx context.Context, r id.RoomID, _ b.TypingType, d time.Duration) error {
	i.mu.Lock()
	if i.typing[r] == nil {
		i.typing[r] = make(map[id.UserID]time.Time)
	}
	until := time.Now().Add(d)
	i.typing[r][i.user] = until
	i.mu.Unlock()
	if d > 0 {
		time.AfterFunc(d, func() {
			i.mu.Lock()
			same := i.typing[r][i.user] == until
			i.mu.Unlock()
			if same {
				_ = i.MarkTyping(context.Background(), r, 0, 0)
			}
		})
	}
	return i.write(ctx, func(tx *sql.Tx) error { return changed(tx, r) })
}
