package adapter

import (
	"database/sql"
	"encoding/json"
	"net/http"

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
	case "pin", "saved":
		if clear || json.Unmarshal(input.Value, &enabled) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	err := s.write(r.Context(), func(tx *sql.Tx) error {
		var ok int
		room := input.Chat
		if err := tx.QueryRow("SELECT 1 FROM conversations WHERE room=? AND deleted=0", room).Scan(&ok); err != nil {
			return err
		}
		target := d.Reply
		if input.Field == "saved" && enabled {
			target = input.Message
		}
		if target != "" || (input.Field == "saved" && enabled) {
			if err := tx.QueryRow("SELECT 1 FROM events e WHERE e.room=? AND e.id=? AND "+visibleMessage, room, target).Scan(&ok); err != nil {
				return err
			}
		}
		var err error
		switch input.Field {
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
