// Package adapter implements bridgev2's local side. The connector owns its
// session and remote ID mappings. This store owns the application timeline.
package adapter

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "github.com/mattn/go-sqlite3"
	mx "maunium.net/go/mautrix"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"
	n "maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/bridgev2/status"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

//go:embed schema.sql
var schema string

type object = map[string]any
type Store struct {
	Signals       NetworkSignals
	TelegramSelf  id.UserID
	IsBroadcast   func(context.Context, id.RoomID) (bool, error)
	DB            *sql.DB
	Owner         id.UserID
	GhostTemplate string
	dir, server   string
	bot           id.UserID
	br            *b.Bridge
	connected     atomic.Bool
	mu            sync.Mutex
	wake          chan struct{}
	typing        map[id.RoomID]map[id.UserID]time.Time
}
type intent struct {
	*Store
	user id.UserID
}

var _ b.MatrixConnector = (*Store)(nil)
var _ b.MatrixAPI = (*intent)(nil)

func Open(dir, server, bot string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "media"), 0700); err != nil {
		return nil, err
	}
	p := filepath.Join(dir, "store.db")
	f, err := os.OpenFile(p, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	f.Close()
	db, err := sql.Open("sqlite3", p+"?_journal_mode=WAL&_foreign_keys=on&_busy_timeout=10000&_txlock=immediate&_synchronous=FULL")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(6)
	if _, err = db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{DB: db, Owner: id.NewUserID("owner", server), bot: id.UserID(bot), dir: dir, server: server, GhostTemplate: "whatsapp_{{.}}", wake: make(chan struct{}), typing: make(map[id.RoomID]map[id.UserID]time.Time)}, nil
}
func (s *Store) Close() error      { return s.DB.Close() }
func (s *Store) Init(br *b.Bridge) { s.br = br }
func (s *Store) Start(ctx context.Context) error {
	if !strings.Contains(s.GhostTemplate, "{{.}}") {
		return errors.New("unsupported ghost username template")
	}
	// Older versions stored duplicate acknowledgements as new reactions.
	// Repair only local sends with repeated success and no connector mapping.
	if s.br == nil {
		return s.DB.PingContext(ctx)
	}
	if s.br.Network.GetName().NetworkID == "telegram" {
		if _, err := s.DB.ExecContext(ctx, telegramSchema); err != nil {
			return err
		}
	}
	return s.write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT e.room,e.id FROM sends s JOIN events e ON e.id=s.event_id
 WHERE s.status='SUCCESS' AND e.kind='m.reaction' AND e.sender=? AND e.redacted=0
 AND (SELECT count(*) FROM events a WHERE a.room=e.room AND a.target=e.id
 AND a.kind='com.beeper.message_send_status' AND json_extract(a.raw,'$.content.status')='SUCCESS')>1`, s.Owner)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var room id.RoomID
			var key id.EventID
			if err = rows.Scan(&room, &key); err != nil {
				return err
			}
			mapped, err := s.br.DB.Reaction.GetByMXID(ctx, key)
			if err != nil {
				return err
			}
			if mapped != nil {
				continue
			}
			if _, err = tx.Exec("UPDATE events SET redacted=1 WHERE id=?", key); err != nil {
				return err
			}
			if err = changed(tx, room); err != nil {
				return err
			}
		}
		return rows.Err()
	})
}
func (s *Store) PreStop()           { s.connected.Store(false) }
func (s *Store) Stop()              { s.PreStop() }
func (s *Store) ServerName() string { return s.server }
func (s *Store) GetCapabilities() *b.MatrixCapabilities {
	return &b.MatrixCapabilities{AutoJoinInvites: true, BatchSending: true, ArbitraryMemberChange: true, ExtraProfileMeta: true, ReplaceEntireProfile: true}
}
func (s *Store) FormatGhostMXID(u n.UserID) id.UserID {
	return id.NewUserID(strings.ReplaceAll(s.GhostTemplate, "{{.}}", id.EncodeUserLocalpart(string(u))), s.server)
}
func (s *Store) ParseGhostMXID(u id.UserID) (n.UserID, bool) {
	pre, post, ok := strings.Cut(s.GhostTemplate, "{{.}}")
	name, domain, err := u.Parse()
	if err != nil || !ok || u == s.bot || u == s.Owner || domain != s.server || !strings.HasPrefix(name, pre) || !strings.HasSuffix(name, post) {
		return "", false
	}
	raw, err := id.DecodeUserLocalpart(strings.TrimSuffix(strings.TrimPrefix(name, pre), post))
	return n.UserID(raw), err == nil && raw != ""
}
func (s *Store) BotIntent() b.MatrixAPI { return &intent{s, s.bot} }
func (s *Store) GhostIntent(u n.UserID) b.MatrixAPI {
	i := &intent{s, s.FormatGhostMXID(u)}
	if s.br != nil && s.br.Network.GetName().NetworkID == "telegram" {
		return telegramPeer{i}
	}
	return i
}
func (s *Store) NewUserIntent(_ context.Context, u id.UserID, token string) (b.MatrixAPI, string, error) {
	if u != s.Owner {
		return nil, "", errors.New("unknown local account")
	}
	return &intent{s, u}, token, nil
}
func (i *intent) GetMXID() id.UserID   { return i.user }
func (i *intent) IsDoublePuppet() bool { return i.user == i.Owner }
func (s *Store) SendBridgeStatus(_ context.Context, state *status.BridgeState) error {
	switch state.StateEvent {
	case status.StateConnected:
		s.connected.Store(true)
	case status.StateRunning, status.StateBackfilling: // Global startup notices carry no account status.
	default:
		s.connected.Store(false)
	}
	return nil
}
func (s *Store) SendMessageStatus(ctx context.Context, st *b.MessageStatus, info *b.MessageStatusEventInfo) {
	content := st.ToMSSEvent(info)
	// Do not forward private connector error details to the browser.
	content.InternalError = ""
	if st.ErrorAsMessage {
		content.Message = ""
	}
	evt := &event.Event{RoomID: info.RoomID, Sender: s.bot, Type: event.BeeperMessageStatus, Content: event.Content{Parsed: content}}
	var confirmed bool
	err := s.write(context.WithoutCancel(ctx), func(tx *sql.Tx) error {
		if err := insert(tx, evt); err != nil {
			return err
		}
		if st.Status == event.MessageStatusPending {
			return nil
		}
		var pending sql.NullString
		err := tx.QueryRow("SELECT pending FROM sends WHERE room=? AND event_id=? AND status='pending'", info.RoomID, info.SourceEventID).Scan(&pending)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec("UPDATE sends SET status=?,pending=NULL WHERE event_id=?", st.Status, info.SourceEventID); err != nil {
			return err
		}
		if st.Status != event.MessageStatusSuccess {
			return nil
		}
		if pending.Valid {
			var e event.Event
			if err = json.Unmarshal([]byte(pending.String), &e); err != nil {
				return err
			}
			// bridgev2 also reports success for a duplicate. Only the
			// mapped event can be removed by a subsequent redaction.
			if e.Type.Type == event.EventReaction.Type {
				mapped, err := s.br.DB.Reaction.GetByMXID(context.WithoutCancel(ctx), e.ID)
				if err != nil || mapped == nil {
					return err
				}
			}
			return insert(tx, &e)
		}
		// Only an acknowledged new message advances the local read position.
		if err = s.telegramOutgoing(tx, info.RoomID, info.SourceEventID, info.StreamOrder); err != nil {
			return err
		}
		confirmed = true
		return (&intent{s, s.Owner}).markRead(tx, info.RoomID, info.SourceEventID, time.Now())
	})
	if err != nil {
		s.connected.Store(false)
	} else if confirmed && (s.Signals != nil || s.TelegramSelf != "") && s.br != nil {
		go s.confirmedRead(context.WithoutCancel(ctx), info.RoomID, info.SourceEventID)
	}
}
func hash(values ...any) string {
	data, _ := json.Marshal(values)
	sum := sha256.Sum256(data)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
func (s *Store) GenerateDeterministicRoomID(k n.PortalKey) id.RoomID {
	return id.RoomID("!" + hash(s.bot, k) + ":" + s.server)
}
func (s *Store) GenerateDeterministicEventID(r id.RoomID, k n.PortalKey, m n.MessageID, p n.PartID) id.EventID {
	return id.EventID("$" + hash(r, k, m, p))
}
func (s *Store) GenerateReactionEventID(r id.RoomID, m *database.Message, u n.UserID, e n.EmojiID) id.EventID {
	return id.EventID("$" + hash(r, m.ID, m.PartID, u, e))
}
func (s *Store) FindExistingDeterministicRoomID(ctx context.Context, keys []n.PortalKey) (id.RoomID, error) {
	for _, k := range keys {
		r := s.GenerateDeterministicRoomID(k)
		var found id.RoomID
		err := s.DB.QueryRowContext(ctx, "SELECT room FROM conversations WHERE room=? AND deleted=0", r).Scan(&found)
		if err == nil {
			return found, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
	}
	return "", nil
}
func (s *Store) notify() { s.mu.Lock(); close(s.wake); s.wake = make(chan struct{}); s.mu.Unlock() }
func (s *Store) write(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = fn(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err == nil {
		s.notify()
	}
	return err
}
func changed(tx *sql.Tx, r id.RoomID) error {
	_, err := tx.Exec("INSERT OR REPLACE INTO changes(room) VALUES(?)", r)
	return err
}
func (s *Store) Import(ctx context.Context, e *event.Event) error {
	return s.write(ctx, func(tx *sql.Tx) error { return insert(tx, e) })
}
func (s *Store) ImportBatch(ctx context.Context, events []*event.Event) error {
	return s.write(ctx, func(tx *sql.Tx) error {
		for _, e := range events {
			if err := insert(tx, e); err != nil {
				return err
			}
		}
		return nil
	})
}
func insert(tx *sql.Tx, e *event.Event) error {
	return insertEvent(tx, e, false)
}
func insertEvent(tx *sql.Tx, e *event.Event, senderRevoke bool) error {
	if e.RoomID == "" || e.Type.Type == "" {
		return errors.New("missing room or event type")
	}
	var alias id.RoomID
	err := tx.QueryRow("SELECT room FROM aliases WHERE alias=?", e.RoomID).Scan(&alias)
	if err == nil {
		e.RoomID = alias
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if e.ID == "" {
		e.ID = id.EventID("$" + rand.Text())
	}
	if e.Timestamp == 0 {
		e.Timestamp = time.Now().UnixMilli()
	}
	raw, err := json.Marshal(e)
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT OR IGNORE INTO conversations(room) VALUES(?)", e.RoomID); err != nil {
		return err
	}
	result, err := tx.Exec("INSERT INTO events(id,room,sender,ts,kind,state_key,raw) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING", e.ID, e.RoomID, e.Sender, e.Timestamp, e.Type.Type, e.StateKey, string(raw))
	if err != nil {
		return err
	}
	if count, _ := result.RowsAffected(); count == 0 {
		var same bool
		err = tx.QueryRow("SELECT room=? AND sender=? AND kind=? FROM events WHERE id=?", e.RoomID, e.Sender, e.Type.Type, e.ID).Scan(&same)
		if err != nil {
			return err
		}
		if !same {
			return fmt.Errorf("event ID conflict")
		}
		return nil
	}
	seq, _ := result.LastInsertId()
	if e.StateKey != nil {
		_, err = tx.Exec("INSERT INTO state VALUES(?,?,?,?) ON CONFLICT(room,kind,key) DO UPDATE SET seq=excluded.seq WHERE (SELECT ts FROM events WHERE seq=state.seq)<=?", e.RoomID, e.Type.Type, *e.StateKey, seq, e.Timestamp)
		if err != nil {
			return err
		}
	}
	// Redactions can arrive before the original during history import.
	if e.Type == event.EventRedaction {
		if senderRevoke {
			// Keep the original and its authenticated edits. Never restore a
			// previously removed event or retain media and timed messages.
			marked, err := tx.Exec(`UPDATE events AS e SET raw=json_set(raw,'$.unsigned.sender_deleted',json('true'))
			 WHERE room=? AND sender=? AND id=(SELECT target FROM events WHERE seq=?)
			 AND `+visibleMessage+` AND kind='m.room.message'
			 AND json_extract(raw,'$.content.msgtype')='m.text'
			 AND json_type(raw,'$.content.body')='text'
			 AND json_extract(raw,'$.content.url') IS NULL AND json_extract(raw,'$.content.file') IS NULL
			 AND coalesce(json_extract(raw,'$.content."com.beeper.disappearing_timer"'),'{}')='{}'`, e.RoomID, e.Sender, seq)
			if err != nil {
				return err
			}
			if n, err := marked.RowsAffected(); err != nil {
				return err
			} else if n == 1 {
				return changed(tx, e.RoomID)
			}
		}
		_, err = tx.Exec(`UPDATE events SET redacted=1, raw=json_set(raw,'$.content',json('{}')) WHERE room=? AND id=(SELECT target FROM events WHERE seq=?)`, e.RoomID, seq)
	} else {
		_, err = tx.Exec(`UPDATE events SET redacted=1, raw=json_set(raw,'$.content',json('{}')) WHERE seq=? AND EXISTS(SELECT 1 FROM events WHERE room=? AND target=? AND kind='m.room.redaction')`, seq, e.RoomID, e.ID)
	}
	if err != nil {
		return err
	}
	return changed(tx, e.RoomID)
}
func (s *Store) BatchSend(ctx context.Context, r id.RoomID, req *mx.ReqBeeperBatchSend, extras []*b.MatrixSendExtra) (*mx.RespBeeperBatchSend, error) {
	result := &mx.RespBeeperBatchSend{}
	err := s.write(ctx, func(tx *sql.Tx) error {
		var newest *event.Event
		for idx, e := range req.Events {
			if e == nil || e.ID == "" {
				return errors.New("missing batch event ID")
			}
			e.RoomID = r
			if err := insert(tx, e); err != nil {
				return err
			}
			if idx < len(extras) && extras[idx] != nil {
				if err := s.telegramOutgoing(tx, r, e.ID, extras[idx].StreamOrder); err != nil {
					return err
				}
			}
			result.EventIDs = append(result.EventIDs, e.ID)
			if newest == nil || e.Timestamp > newest.Timestamp {
				newest = e
			}
		}
		if req.MarkReadBy != "" && newest != nil {
			return receipt(tx, newest.RoomID, req.MarkReadBy, newest.ID, newest.Timestamp)
		}
		return nil
	})
	return result, err
}
