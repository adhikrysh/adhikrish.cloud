package adapter

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

func (s *Store) registerQueries(mux *http.ServeMux) {
	mux.HandleFunc("GET /rooms/{room}/messages", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		items, next, err := s.messagePage(r.Context(), r.PathValue("room"), q.Get("from"), q.Get("dir") == "f", queryLimit(r))
		respond(w, object{"chunk": items, "end": next}, err)
	})
	mux.HandleFunc("GET /rooms/{room}/context/{event}", s.messageContext)
	mux.HandleFunc("GET /rooms/{room}/event/{event}", func(w http.ResponseWriter, r *http.Request) {
		query := "SELECT raw FROM events WHERE room=? AND id=? AND redacted=0"
		if r.URL.Query().Get("playback") == "1" {
			// Use the same winning edit as history. Replace the entire content
			// so an edit that removed a file cannot expose the original URL.
			query = `SELECT json_set(e.raw,'$.content',json(coalesce(
               (SELECT json_extract(raw,'$.content."m.new_content"') FROM events WHERE seq=(` + latestEdit + `)),
               json_extract(e.raw,'$.content'))))
               FROM events e WHERE e.room=? AND e.id=? AND ` + visibleMessage
		}
		var raw string
		err := s.DB.QueryRowContext(r.Context(), query, r.PathValue("room"), r.PathValue("event")).Scan(&raw)
		respond(w, json.RawMessage(raw), err)
	})
	mux.HandleFunc("GET /rooms/{room}/event/{event}/avatar", func(w http.ResponseWriter, r *http.Request) {
		// Never look up a caller-supplied sender or media ID.
		var avatar sql.NullString
		var sender string
		err := s.DB.QueryRowContext(r.Context(), `SELECT e.sender,`+senderAvatar+`
 FROM events e JOIN conversations c ON c.room=e.room
 WHERE c.deleted=0 AND e.room=? AND e.id=? AND `+visibleMessage, r.PathValue("room"), r.PathValue("event")).Scan(&sender, &avatar)
		if errors.Is(err, sql.ErrNoRows) || err == nil && !avatar.Valid {
			http.NotFound(w, r)
			return
		}
		respond(w, object{"sender": sender, "avatar": avatar.String}, err)
	})
	mux.HandleFunc("GET /rooms/{room}/joined_members", func(w http.ResponseWriter, r *http.Request) {
		members, err := s.joinedMembers(r.Context(), r.PathValue("room"))
		respond(w, object{"joined": members}, err)
	})
	mux.HandleFunc("POST /search", s.searchMessages)
	mux.HandleFunc("GET /personal", s.personal)
	mux.HandleFunc("POST /personal", s.personal)
}

func queryLimit(r *http.Request) int {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit < 2 || limit > 100 {
		return 50
	}
	return limit
}

func (s *Store) joinedMembers(ctx context.Context, room string) (object, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT st.key,coalesce(json_extract(e.raw,'$.content.displayname'),json_extract(p.raw,'$.displayname'),'')
 FROM state st JOIN events e ON st.seq=e.seq LEFT JOIN profiles p ON p.user=st.key
 WHERE st.room=? AND st.kind='m.room.member' AND e.redacted=0 AND json_extract(e.raw,'$.content.membership')='join'`, room)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	members := object{}
	for rows.Next() {
		var key, name string
		if err = rows.Scan(&key, &name); err != nil {
			return nil, err
		}
		members[key] = object{"display_name": name}
	}
	return members, rows.Err()
}

// A page contains messages. Reactions and confirmations travel with their
// target even when they arrived weeks later. Only the author can edit.
const visibleMessage = `e.state_key IS NULL AND e.kind IN ('m.room.message','m.sticker') AND e.redacted=0 AND e.relation IS NOT 'm.replace'`
const latestEdit = `SELECT edit.seq FROM events edit INDEXED BY relations
 WHERE e.kind='m.room.message' AND edit.state_key IS NULL AND edit.room=e.room AND edit.target=e.id AND edit.relation='m.replace'
 AND edit.kind='m.room.message' AND edit.sender=e.sender AND edit.redacted=0
 AND json_type(edit.raw,'$.content."m.new_content"')='object'
 ORDER BY edit.ts DESC,edit.seq DESC LIMIT 1`

// A membership event is a snapshot. An authoritative profile without an
// avatar means it was removed, even when an earlier membership had a photo.
const memberProfile = `(SELECT json_extract(member.raw,'$.content') FROM state st
 JOIN events member ON member.seq=st.seq
 WHERE st.room=e.room AND st.kind='m.room.member' AND st.key=e.sender
 AND member.redacted=0 AND json_extract(member.raw,'$.content.membership')='join')`
const senderName = `substr(coalesce(
 (SELECT nullif(trim(json_extract(raw,'$.displayname')),'') FROM profiles WHERE user=e.sender),
 json_extract(` + memberProfile + `,'$.displayname')),1,160)`
const senderAvatar = `(SELECT uri FROM media WHERE mime IN ('image/jpeg','image/png','image/webp')
 AND uri=json_extract(coalesce((SELECT raw FROM profiles WHERE user=e.sender),` + memberProfile + `),'$.avatar_url'))`

// Rebind e to the same-room parent so the very same visibility and edit
// rules apply. Project a single level, without URLs, waveforms or raw events.
const replyPreview = `(SELECT (
 SELECT json_object('id',id,'room',room,'sender',sender,'name',name,'ts',ts,
 'text',substr(json_extract(content,'$.body'),1,240),
 'type',CASE WHEN kind='m.sticker' THEN 'm.sticker' ELSE substr(json_extract(content,'$.msgtype'),1,32) END,
 'file',substr(json_extract(content,'$.filename'),1,120),
 'voice',json_type(content,'$."org.matrix.msc3245.voice"')='object',
 'reply',reply_to IS NOT NULL)
 FROM (SELECT e.id,e.room,e.sender,e.ts,e.kind,e.reply_to,` + senderName + ` AS name,
 coalesce((SELECT json_extract(raw,'$.content."m.new_content"') FROM events WHERE seq=(` + latestEdit + `)),
 json_extract(e.raw,'$.content')) AS content
 FROM events e WHERE e.seq=parent.seq AND ` + visibleMessage + `))
 FROM events parent WHERE parent.id=e.reply_to AND parent.room=e.room)`

const messageFields = `e.seq,e.raw,(SELECT count(*) FROM remote_reads rr WHERE rr.event_id=e.id),
 (SELECT raw FROM events WHERE seq=(` + latestEdit + `)),
 (SELECT json_group_array(json(x.raw) ORDER BY x.ts,x.seq) FROM events x
 WHERE x.room=e.room AND x.target=e.id AND x.redacted=0
 AND x.kind IN ('m.reaction','com.beeper.message_send_status')),
 ` + senderName + `,` + senderAvatar + `,` + replyPreview

func scanMessage(row interface{ Scan(...any) error }) (int64, json.RawMessage, error) {
	var seq int64
	var raw, relations string
	var reads int
	var edit, name, avatar, reply sql.NullString
	if err := row.Scan(&seq, &raw, &reads, &edit, &relations, &name, &avatar, &reply); err != nil {
		return 0, nil, err
	}
	if reads == 0 && !edit.Valid && relations == "[]" && !name.Valid && !avatar.Valid && !reply.Valid && !strings.Contains(raw, `"unsigned"`) {
		return seq, json.RawMessage(raw), nil
	}
	var e map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &e); err != nil {
		return 0, nil, err
	}
	// Adding related events must not turn a local send into imported history.
	var original struct {
		TransactionID string `json:"transaction_id"`
		SenderDeleted bool   `json:"sender_deleted"`
	}
	if raw := e["unsigned"]; raw != nil {
		if err := json.Unmarshal(raw, &original); err != nil {
			return 0, nil, err
		}
	}
	unsigned := object{"related": json.RawMessage(relations)}
	if name.Valid {
		unsigned["sender_name"] = name.String
	}
	if avatar.Valid {
		unsigned["sender_avatar"] = avatar.String
	}
	if reply.Valid {
		unsigned["reply_preview"] = json.RawMessage(reply.String)
	}
	if original.SenderDeleted {
		unsigned["sender_deleted"] = true
	}
	if original.TransactionID != "" {
		unsigned["transaction_id"] = original.TransactionID
	}
	if edit.Valid {
		unsigned["m.relations"] = object{"m.replace": json.RawMessage(edit.String)}
	}
	b, err := json.Marshal(unsigned)
	if err != nil {
		return 0, nil, err
	}
	if reads > 0 {
		e["read_count"] = json.RawMessage(strconv.Itoa(reads))
	}
	e["unsigned"] = b
	b, err = json.Marshal(e)
	return seq, b, err
}

// A row's stable sequence breaks ties when timestamps are equal.
// A late import never shifts offsets on a page already delivered.
func (s *Store) messagePage(ctx context.Context, room, cursor string, forward bool, limit int) ([]json.RawMessage, string, error) {
	direction, op := "DESC", "<"
	if forward {
		direction, op = "ASC", ">"
	}
	query := `SELECT ` + messageFields + ` FROM events e WHERE e.room=? AND ` + visibleMessage
	args := []any{room}
	if cursor != "" {
		query += ` AND (e.ts,e.seq) ` + op + ` (SELECT ts,seq FROM events WHERE room=? AND seq=?)`
		args = append(args, room, cursor)
	}
	query += " ORDER BY e.ts " + direction + ",e.seq " + direction + " LIMIT ?"
	return s.queryPage(ctx, query, append(args, limit+1), limit)
}

func (s *Store) queryPage(ctx context.Context, query string, args []any, limit int) ([]json.RawMessage, string, error) {
	rows, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	items := make([]json.RawMessage, 0, limit)
	var last int64
	for rows.Next() {
		if len(items) == limit {
			return items, strconv.FormatInt(last, 10), nil
		}
		seq, raw, err := scanMessage(rows)
		if err != nil {
			return nil, "", err
		}
		items = append(items, raw)
		last = seq
	}
	return items, "", rows.Err()
}

func (s *Store) messageContext(w http.ResponseWriter, r *http.Request) {
	ctx, room := r.Context(), r.PathValue("room")
	seq, item, err := scanMessage(s.DB.QueryRowContext(ctx, `SELECT `+messageFields+` FROM events e WHERE e.room=? AND e.id=? AND `+visibleMessage, room, r.PathValue("event")))
	if err != nil {
		respond(w, nil, err)
		return
	}
	cursor := strconv.FormatInt(seq, 10)
	limit := queryLimit(r) / 2
	before, start, err := s.messagePage(ctx, room, cursor, false, limit)
	if err != nil {
		respond(w, nil, err)
		return
	}
	after, end, err := s.messagePage(ctx, room, cursor, true, limit)
	respond(w, object{"event": item, "events_before": before, "start": start, "events_after": after, "end": end}, err)
}

func (s *Store) searchMessages(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Categories struct {
			Events struct {
				Query  string `json:"search_term"`
				Filter struct {
					Rooms         []string
					Senders       []string
					Kind          string
					After, Before *int64
					Forward       bool
					Limit         int
				}
			} `json:"room_events"`
		} `json:"search_categories"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body); err != nil {
		respond(w, nil, err)
		return
	}
	search := body.Categories.Events
	if len(search.Filter.Rooms) == 0 {
		respond(w, nil, errors.New("empty search"))
		return
	}
	limit := search.Filter.Limit
	if limit < 1 || limit > 100 {
		limit = 40
	}
	// Quote each term so punctuation and FTS operators remain user text.
	terms := strings.Fields(search.Query)
	for i, t := range terms {
		terms[i] = `"` + strings.ReplaceAll(t, `"`, `""`) + `"`
	}
	filter := search.Filter
	query := `SELECT ` + messageFields + ` FROM events e`
	args := []any{}
	if len(terms) > 0 {
		query += ` JOIN events hit ON e.id=CASE WHEN hit.relation='m.replace' THEN hit.target ELSE hit.id END
 JOIN search ON hit.seq=search.rowid
 WHERE search MATCH ? AND e.room=hit.room AND hit.seq=coalesce((` + latestEdit + `),e.seq) AND `
		args = append(args, strings.Join(terms, " "))
	} else {
		// A room-first scan would sort all of history to find one global page.
		if len(filter.Rooms) > 1 && filter.Kind != "saved" {
			query += " INDEXED BY history_time"
		}
		query += " WHERE "
	}
	query += visibleMessage + ` AND EXISTS(SELECT 1 FROM conversations c WHERE c.room=e.room AND c.deleted=0)`
	if len(filter.Rooms) == 1 {
		query += " AND e.room=?"
		args = append(args, filter.Rooms[0])
	} else {
		rooms, _ := json.Marshal(filter.Rooms)
		query += " AND e.room IN (SELECT value FROM json_each(?))"
		args = append(args, string(rooms))
	}
	if len(filter.Senders) > 0 {
		senders, _ := json.Marshal(filter.Senders)
		query += " AND e.sender IN (SELECT value FROM json_each(?))"
		args = append(args, string(senders))
	}
	if filter.After != nil {
		query += " AND e.ts>=?"
		args = append(args, *filter.After)
	}
	if filter.Before != nil {
		query += " AND e.ts<?"
		args = append(args, *filter.Before)
	}
	switch filter.Kind {
	case "":
	case "saved":
		query += " AND e.id IN (SELECT message FROM saved)"
	default:
		// Evaluate the winning edit, including when it removes an attachment.
		condition := map[string]string{
			"link":  `(lower(json_extract(content,'$.body')) LIKE '%http://%' OR lower(json_extract(content,'$.body')) LIKE '%https://%')`,
			"media": `json_extract(content,'$.msgtype') IN ('m.image','m.video')`,
			"image": `json_extract(content,'$.msgtype')='m.image'`,
			"video": `json_extract(content,'$.msgtype')='m.video'`,
			"voice": `json_extract(content,'$.msgtype')='m.audio' AND json_type(content,'$."org.matrix.msc3245.voice"')='object'`,
			"audio": `json_extract(content,'$.msgtype')='m.audio'`,
			"file":  `json_extract(content,'$.msgtype')='m.file'`,
		}[filter.Kind]
		if condition == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if filter.Kind != "link" {
			condition += ` AND json_extract(content,'$.url') GLOB 'mxc://messages.invalid/*'`
		}
		if filter.Kind == "image" || filter.Kind == "media" {
			condition += ` AND lower(coalesce(json_extract(content,'$.info.mimetype'),'')) NOT LIKE 'image/svg%'
 AND lower(coalesce(json_extract(content,'$.filename'),json_extract(content,'$.body'),'')) NOT LIKE '%.svg'`
		}
		query += ` AND EXISTS (SELECT 1 FROM (SELECT coalesce(
 (SELECT json_extract(raw,'$.content."m.new_content"') FROM events WHERE seq=(` + latestEdit + `)),
 json_extract(e.raw,'$.content')) AS content) WHERE ` + condition + ")"
	}
	direction, op := "DESC", "<"
	if filter.Forward {
		direction, op = "ASC", ">"
	}
	if cursor := r.URL.Query().Get("next_batch"); cursor != "" {
		// A merged search page may stop before this store's page ends.
		// Resume from its last emitted event rather than skipping the rest.
		column := "seq"
		if strings.HasPrefix(cursor, "$") {
			column = "id"
		}
		query += " AND (e.ts,e.seq)" + op + "(SELECT ts,seq FROM events WHERE " + column + "=?)"
		args = append(args, cursor)
	}
	items, next, err := s.queryPage(r.Context(), query+" ORDER BY e.ts "+direction+",e.seq "+direction+" LIMIT ?", append(args, limit+1), limit)
	results := make([]object, len(items))
	for i, item := range items {
		results[i] = object{"result": item}
	}
	respond(w, object{"search_categories": object{"room_events": object{"results": results, "next_batch": next}}}, err)
}
