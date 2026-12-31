package adapter

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"time"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

type Presence struct {
	Online    bool  `json:"online,omitempty"`
	LastSeen  int64 `json:"last_seen,omitempty"`
	ExpiresAt int64 `json:"expires_at,omitempty"`
}

// NetworkSignals allows connectors without these capabilities to report
// unknown. No presence is persisted or inferred from room activity.
type NetworkSignals interface {
	Privacy(context.Context) string
	Presence(context.Context, id.RoomID) Presence
}

func (s *Store) registerSignals(mux *http.ServeMux) {
	mux.HandleFunc("GET /privacy", func(w http.ResponseWriter, r *http.Request) {
		data := object{}
		if s.Signals != nil {
			if v := s.Signals.Privacy(r.Context()); v == "all" || v == "none" {
				data["read_receipts"] = v
			}
		}
		respond(w, data, nil)
	})
	mux.HandleFunc("GET /rooms/{room}/presence", func(w http.ResponseWriter, r *http.Request) {
		room := id.RoomID(r.PathValue("room"))
		var info Presence
		if s.Signals != nil {
			var active bool
			if s.DB.QueryRowContext(r.Context(), "SELECT deleted=0 FROM conversations WHERE room=?", room).Scan(&active) == nil && active {
				info = s.Signals.Presence(r.Context(), room)
			}
		}
		respond(w, info, nil)
	})
	mux.HandleFunc("GET /rooms/{room}/event/{event}/readers", s.readers)
}

func (s *Store) readers(w http.ResponseWriter, r *http.Request) {
	// Resolve profiles lazily. A busy group must not join every reader on
	// every history page or retain multiple copies of personal names.
	rows, err := s.DB.QueryContext(r.Context(), `SELECT rr.reader,substr(coalesce(
 (SELECT nullif(trim(json_extract(raw,'$.displayname')),'') FROM profiles WHERE user=rr.reader),
 (SELECT json_extract(member.raw,'$.content.displayname') FROM state st JOIN events member ON member.seq=st.seq
 WHERE st.room=e.room AND st.kind='m.room.member' AND st.key=rr.reader AND member.redacted=0),''
 ),1,160),rr.ts FROM events e JOIN conversations c ON c.room=e.room
 JOIN remote_reads rr ON rr.event_id=e.id WHERE e.room=? AND e.id=? AND c.deleted=0 AND `+visibleMessage+`
 ORDER BY rr.ts DESC,rr.reader`, r.PathValue("room"), r.PathValue("event"))
	if err != nil {
		respond(w, nil, err)
		return
	}
	defer rows.Close()
	list := []object{}
	for rows.Next() {
		var reader, name string
		var ts int64
		if err = rows.Scan(&reader, &name, &ts); err != nil {
			respond(w, nil, err)
			return
		}
		entry := object{"id": reader, "name": name}
		if ts > 0 {
			entry["ts"] = ts
		}
		list = append(list, entry)
	}
	respond(w, object{"readers": list}, rows.Err())
}

// The connector resolves exact outbound message mappings first. Never
// extrapolate a read to adjacent messages, and preserve the earliest timestamp.
func (s *Store) RecordReads(ctx context.Context, room id.RoomID, events []id.EventID, reader id.UserID, timestamp time.Time) error {
	if len(events) == 0 || reader == "" || reader == s.Owner || timestamp.UnixMilli() <= 0 {
		return nil
	}
	ids, err := json.Marshal(events)
	if err != nil {
		return err
	}
	return s.write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO remote_reads(event_id,reader,ts)
 SELECT e.id,?,? FROM json_each(?) j CROSS JOIN events e ON e.id=j.value
 JOIN conversations c ON c.room=e.room WHERE c.deleted=0 AND e.room=? AND `+visibleMessage+`
 ON CONFLICT(event_id,reader) DO UPDATE SET ts=excluded.ts,rev=excluded.rev
 WHERE excluded.ts<remote_reads.ts`, reader, timestamp.UnixMilli(), string(ids), room)
		return err
	})
}

// Changed reads travel separately from room snapshots. This avoids another
// unread-history scan, inbox sort and timeline fetch for every participant.
func (s *Store) readUpdates(ctx context.Context, after, top int64) ([]object, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT e.room,e.id,(SELECT count(*) FROM remote_reads rr WHERE rr.event_id=e.id)
 FROM (SELECT DISTINCT event_id FROM remote_reads WHERE rev>? AND rev<=?) u
 JOIN events e ON e.id=u.event_id JOIN conversations c ON c.room=e.room WHERE c.deleted=0 AND `+visibleMessage, after, top)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []object{}
	for rows.Next() {
		var room, msg string
		var count int
		if err = rows.Scan(&room, &msg, &count); err != nil {
			return nil, err
		}
		out = append(out, object{"room": room, "id": msg, "read_count": count})
	}
	return out, rows.Err()
}

// Queue a real receipt for the last incoming message present at submission.
// The connector's timestamp for the outbound send can be later than local
// submission. Using it could include messages received during confirmation.
func (s *Store) confirmedRead(ctx context.Context, room id.RoomID, reply id.EventID) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var target id.EventID
	var submitted int64
	err := s.DB.QueryRowContext(ctx, `SELECT e.id,out.ts FROM events out
 JOIN events e ON e.room=out.room AND e.ts<=out.ts AND e.seq<out.seq
 WHERE out.id=? AND out.room=? AND out.sender=? AND out.kind='m.room.message'
 AND e.sender<>out.sender AND e.sender NOT IN (SELECT value FROM json_each(?))
 AND `+visibleMessage+` ORDER BY e.ts DESC,e.seq DESC LIMIT 1`, reply, room, s.Owner, s.selfAliases()).Scan(&target, &submitted)
	if err != nil {
		return
	}
	// whatsmeow changes read to read-self when privacy is "none". It would
	// default to public on a failed settings lookup, so fail closed here.
	if s.TelegramSelf == "" {
		switch s.Signals.Privacy(ctx) {
		case "all", "none":
		default:
			return
		}
	}
	msg, err := s.br.DB.Message.GetPartByMXID(ctx, target)
	if err != nil || msg == nil || msg.Timestamp.UnixMilli() > submitted || msg.Timestamp.IsZero() {
		return
	}
	// WhatsApp time resolution can be one second. The upstream handler
	// selects by time, so skip an ambiguous boundary instead of including a
	// later incoming message that arrived while waiting for confirmation.
	var ambiguous bool
	err = s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM events e WHERE e.room=? AND e.ts<=?
 AND e.seq>(SELECT seq FROM events WHERE id=?) AND `+visibleMessage+`)`, room, msg.Timestamp.UnixMilli(), reply).Scan(&ambiguous)
	if err != nil || ambiguous {
		return
	}
	ts := time.UnixMilli(submitted)
	content := event.ReceiptEventContent{target: {event.ReceiptTypeRead: {s.Owner: {Timestamp: ts}}}}
	receipt := &event.Event{Type: event.EphemeralEventReceipt, RoomID: room, Timestamp: submitted, Content: event.Content{Parsed: &content}}
	receipt.Mautrix.EventSource = event.SourceEphemeral
	s.br.QueueMatrixEvent(context.WithoutCancel(ctx), receipt)
}
