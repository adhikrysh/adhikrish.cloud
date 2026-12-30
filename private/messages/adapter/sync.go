package adapter

import (
	"context"
	"database/sql"
	"encoding/json"
	"maunium.net/go/mautrix/id"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

func (s *Store) selfAliases() string {
	self := []string{}
	if s.TelegramSelf != "" {
		self = []string{string(s.TelegramSelf)}
	} else if aliases := os.Getenv("WHATSAPP_SELF"); aliases != "" {
		self = strings.Split(aliases, ",")
	}
	aliases, _ := json.Marshal(self)
	return string(aliases)
}

// The revision covers room changes, including preferences and typing.
// The event sequence delivers new confirmations once despite those changes.
func (s *Store) syncRooms(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	rev, seq, _ := strings.Cut(q.Get("since"), ":")
	seq, readCursor, _ := strings.Cut(seq, ":")
	sinceRead, _ := strconv.ParseInt(readCursor, 10, 64)
	since, _ := strconv.ParseInt(rev, 10, 64)
	after, _ := strconv.ParseInt(seq, 10, 64)
	timeout, _ := strconv.Atoi(q.Get("timeout"))
	timer := time.NewTimer(time.Duration(min(max(timeout, 0), 25000)) * time.Millisecond)
	defer timer.Stop()
	var high, top, readTop int64
	for {
		s.mu.Lock()
		wake := s.wake
		s.mu.Unlock()
		if err := s.DB.QueryRowContext(ctx, "SELECT coalesce(max(rev),0),(SELECT coalesce(max(seq),0) FROM events),(SELECT coalesce(max(rev),0) FROM remote_reads) FROM changes").Scan(&high, &top, &readTop); err != nil {
			respond(w, nil, err)
			return
		}
		if since > high || after > top {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(400)
			_ = json.NewEncoder(w).Encode(object{"errcode": "M_UNKNOWN_POS"})
			return
		}
		if high > since || readTop > sinceRead || timeout == 0 {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-wake:
			continue
		case <-timer.C:
		}
		break
	}
	rows, err := s.DB.QueryContext(ctx, "SELECT changes.room,deleted FROM changes JOIN conversations USING(room) WHERE changes.rev>? AND changes.rev<=?", since, high)
	if err != nil {
		respond(w, nil, err)
		return
	}
	rooms := map[string]bool{}
	for rows.Next() {
		var room string
		var deleted bool
		if err = rows.Scan(&room, &deleted); err != nil {
			break
		}
		rooms[room] = deleted
	}
	rows.Close()
	if err == nil {
		err = rows.Err()
	}
	// A room can change twice while we read it, replacing the revision
	// in changes. Include new confirmations independently in that case.
	updates := make(map[string][]json.RawMessage)
	if err == nil && rev != "" && top > after {
		rows, err = s.DB.QueryContext(ctx, `SELECT e.room,e.raw FROM events e JOIN conversations c USING(room)
    WHERE e.seq>? AND e.seq<=? AND e.kind='com.beeper.message_send_status'
    AND e.redacted=0 AND c.deleted=0 ORDER BY e.seq`, after, top)
		if err != nil {
			respond(w, nil, err)
			return
		}
		for rows.Next() {
			var room, raw string
			if err = rows.Scan(&room, &raw); err != nil {
				break
			}
			rooms[room] = false
			updates[room] = append(updates[room], json.RawMessage(raw))
		}
		rows.Close()
		if err == nil {
			err = rows.Err()
		}
	}
	aliases := s.selfAliases()
	join, leave := object{}, object{}
	for room, deleted := range rooms {
		if err != nil {
			break
		}
		if deleted {
			leave[room] = object{}
			continue
		}
		var snapshot object
		snapshot, err = s.roomView(ctx, room, aliases, updates[room])
		if err == nil && s.IsBroadcast != nil {
			snapshot["broadcast"], err = s.IsBroadcast(ctx, id.RoomID(room))
		}
		join[room] = snapshot
	}
	var readUpdates []object
	if err == nil && rev != "" && readTop > sinceRead {
		readUpdates, err = s.readUpdates(ctx, sinceRead, readTop)
	}
	response := object{"read_updates": readUpdates, "next_batch": strconv.FormatInt(high, 10) + ":" + strconv.FormatInt(top, 10) + ":" + strconv.FormatInt(readTop, 10), "rooms": object{"join": join, "leave": leave}}
	if s.TelegramSelf != "" {
		response["self"] = s.TelegramSelf
	}
	respond(w, response, err)
}
func (s *Store) roomView(ctx context.Context, room, aliases string, updates []json.RawMessage) (object, error) {
	var state, account []byte
	var unread int
	var directedSeq, taggedSeq int64
	// Test every unread message, not just the preview. A linked phone's
	// own message counts as a reply. Web sends only advance the receipt on
	// confirmation, so a failed send cannot clear a mention.
	//
	// 1 = directed, 2 = explicitly tagged. bridgev2 adds a reply's parent
	// sender to m.mentions automatically. Require the formatted
	// mention link on replies, including those with missing parents.
	// Owner, phone and LID identifiers use unescaped Matrix.to paths.
	err := s.DB.QueryRowContext(ctx, `WITH
 self(sender) AS (SELECT ?2 UNION SELECT value FROM json_each(?3)),
 read_to AS (SELECT ts,seq FROM events WHERE room=?1 AND id=(SELECT event_id FROM receipts WHERE room=?1 AND user=?2)),
 phone AS (SELECT e.ts,e.seq FROM events e WHERE e.room=?1 AND `+visibleMessage+`
   AND e.ts>=(SELECT coalesce(max(ts),0) FROM read_to)
   AND e.sender IN (SELECT value FROM json_each(?3)) ORDER BY e.ts DESC,e.seq DESC LIMIT 1),
 unread AS MATERIALIZED (SELECT e.seq,e.ts, CASE WHEN (e.ts,e.seq)>(SELECT coalesce(max(ts),0),coalesce(max(seq),0) FROM phone) THEN
   coalesce((SELECT max(CASE WHEN e.reply_to IS NULL
        OR instr(json_extract(tag.json,'$.formatted_body'),'<a href="https://matrix.to/#/'||tag.value||'">')
        THEN 2 ELSE 1 END)
     FROM json_each(coalesce(
       (SELECT json_extract(raw,'$.content."m.new_content"') FROM events WHERE seq=(`+latestEdit+`)),
       CASE WHEN instr(e.raw,'"m.mentions"') THEN json_extract(e.raw,'$.content') END), '$."m.mentions".user_ids') tag
     WHERE tag.value IN self AND json_extract(e.raw,'$.unsigned.sender_deleted') IS NOT 1),
     EXISTS (
       SELECT 1 FROM events parent WHERE parent.id=e.reply_to AND parent.room=e.room
       AND parent.kind IN ('m.room.message','m.sticker') AND parent.sender IN self AND parent.redacted=0))
 END AS directed
 FROM events e WHERE e.room=?1 AND `+visibleMessage+`
 AND e.sender NOT IN self
 AND (e.ts,e.seq)>(SELECT coalesce(max(ts),0),coalesce(max(seq),0) FROM read_to))
 SELECT
 (SELECT json_group_array(json(raw)) FROM state JOIN events USING(seq) WHERE state.room=?1 AND state.kind IN ('m.room.name','m.room.create','m.room.avatar','m.room.power_levels','m.bridge','uk.half-shot.bridge','m.room.encryption')),
 (SELECT json_group_array(json_object('type',kind,'content',json(raw))) FROM account WHERE room=?1),
 (SELECT count(*) FROM unread),
 coalesce((SELECT seq FROM unread WHERE directed ORDER BY ts DESC,seq DESC LIMIT 1),0),
 coalesce((SELECT seq FROM unread WHERE directed=2 ORDER BY ts DESC,seq DESC LIMIT 1),0)`, room, s.Owner, aliases).Scan(&state, &account, &unread, &directedSeq, &taggedSeq)
	if err != nil {
		return nil, err
	}
	lookup := func(seq int64) (json.RawMessage, error) {
		if seq == 0 {
			return nil, nil
		}
		_, raw, err := scanMessage(s.DB.QueryRowContext(ctx, `SELECT `+messageFields+` FROM events e WHERE e.room=? AND e.seq=? AND `+visibleMessage, room, seq))
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return raw, err
	}
	directedMessage, err := lookup(directedSeq)
	if err != nil {
		return nil, err
	}
	taggedMessage := directedMessage
	if taggedSeq != directedSeq {
		taggedMessage, err = lookup(taggedSeq)
		if err != nil {
			return nil, err
		}
	}
	preview, _, err := s.messagePage(ctx, room, "", false, 1)
	if err != nil {
		return nil, err
	}
	events := append(preview, updates...)
	users := []id.UserID{}
	s.mu.Lock()
	for u, t := range s.typing[id.RoomID(room)] {
		if t.After(time.Now()) {
			users = append(users, u)
		}
	}
	s.mu.Unlock()
	return object{"snapshot": true, "state": object{"events": json.RawMessage(state)}, "account_data": object{"events": json.RawMessage(account)}, "timeline": object{"events": events}, "ephemeral": object{"events": []object{{"type": "m.typing", "content": object{"user_ids": users}}}}, "unread_notifications": object{"notification_count": unread, "directed": len(directedMessage) > 0, "directed_message": directedMessage, "tagged_message": taggedMessage}}, nil
}
