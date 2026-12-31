package adapter

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"slices"

	"maunium.net/go/mautrix/id"
)

type draft struct {
	Text  string `json:"text"`
	Reply string `json:"reply,omitempty"`
}

func (s *Store) personal(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		state, err := s.personalState(r)
		respond(w, state, err)
		return
	}
	var input struct {
		Chat           id.RoomID
		Field, Message string
		Value          json.RawMessage
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var d draft
	var enabled bool
	clear := string(input.Value) == "null"
	switch input.Field {
	case "draft":
		if !clear && json.Unmarshal(input.Value, &d) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	case "pin", "saved", "messagePin":
		if clear || json.Unmarshal(input.Value, &enabled) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	messagePins := []string{}
	err := s.write(r.Context(), func(tx *sql.Tx) error {
		var ok int
		room := input.Chat
		if err := tx.QueryRow("SELECT 1 FROM conversations WHERE room=? AND deleted=0", room).Scan(&ok); err != nil {
			return err
		}
		target := d.Reply
		requiresTarget := enabled && (input.Field == "saved" || input.Field == "messagePin")
		if requiresTarget {
			target = input.Message
		}
		if target != "" || requiresTarget {
			query := "SELECT 1 FROM events e WHERE e.room=? AND e.id=? AND " + visibleMessage
			if input.Field == "messagePin" {
				query += " AND json_extract(e.raw,'$.unsigned.sender_deleted') IS NOT 1"
			}
			if err := tx.QueryRow(query, room, target).Scan(&ok); err != nil {
				return err
			}
		}
		var err error
		switch input.Field {
		case "messagePin":
			// Store only ordered IDs in the owner's local room data. Serialize
			// individual pin changes with redactions and writes from other devices.
			const kind = "com.adhikrish.message_pins"
			var raw string
			if err := tx.QueryRow("SELECT json_extract(raw,'$.ids') FROM account WHERE room=? AND kind=?", room, kind).Scan(&raw); err == nil {
				if err = json.Unmarshal([]byte(raw), &messagePins); err != nil {
					return err
				}
			} else if err != sql.ErrNoRows {
				return err
			}
			idx := slices.Index(messagePins, input.Message)
			if enabled && idx < 0 {
				messagePins = append([]string{input.Message}, messagePins...)
			} else if !enabled && idx >= 0 {
				messagePins = slices.Delete(messagePins, idx, idx+1)
			} else {
				return nil
			}
			return putAccount(tx, room, kind, object{"ids": messagePins})
		case "pin":
			return putAccount(tx, room, "com.adhikrish.pin", object{"pinned": enabled})
		case "draft":
			if clear {
				_, err = tx.Exec("DELETE FROM drafts WHERE room=?", room)
			} else {
				_, err = tx.Exec("INSERT OR REPLACE INTO drafts(room,text,reply) VALUES(?,?,nullif(?,''))", room, d.Text, d.Reply)
			}
		case "saved":
			if enabled {
				_, err = tx.Exec("INSERT OR IGNORE INTO saved(room,message) VALUES(?,?)", room, input.Message)
			} else {
				_, err = tx.Exec("DELETE FROM saved WHERE room=? AND message=?", room, input.Message)
			}
		}
		return err
	})
	if input.Field == "messagePin" {
		respond(w, object{"messagePins": messagePins}, err)
		return
	}
	respond(w, object{"ok": true}, err)
}

func (s *Store) personalState(r *http.Request) (object, error) {
	rows, err := s.DB.QueryContext(r.Context(), `
 SELECT 'draft',room,text,coalesce(reply,'') FROM drafts
 UNION ALL SELECT 'pin',room,json_extract(raw,'$.pinned'),'' FROM account WHERE kind='com.adhikrish.pin'
 UNION ALL SELECT 'saved',room,message,'' FROM saved`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	drafts := map[string]draft{}
	pins := map[string]bool{}
	saved := []object{}
	for rows.Next() {
		var kind, room, value, reply string
		if err := rows.Scan(&kind, &room, &value, &reply); err != nil {
			return nil, err
		}
		switch kind {
		case "draft":
			drafts[room] = draft{Text: value, Reply: reply}
		case "pin":
			pins[room] = value == "1"
		case "saved":
			saved = append(saved, object{"chat": room, "message": value})
		}
	}
	return object{"drafts": drafts, "pins": pins, "saved": saved}, rows.Err()
}
