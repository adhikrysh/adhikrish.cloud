package adapter

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"time"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

func respond(w http.ResponseWriter, v any, err error) {
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, sql.ErrNoRows) {
			code = http.StatusNotFound
		}
		w.WriteHeader(code)
		v = object{"error": "request failed"}
	}
	_ = json.NewEncoder(w).Encode(v)
}

// The socket is accessible only to the gateway. It authenticates the owner.
func (s *Store) Serve(ctx context.Context, socket string) error {
	mux := http.NewServeMux()
	s.registerQueries(mux)
	s.registerMedia(mux)
	s.registerSignals(mux)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		respond(w, object{"connected": s.connected.Load()}, s.DB.PingContext(r.Context()))
	})
	mux.HandleFunc("GET /sync", s.syncRooms)
	s.registerNewChat(mux)
	mux.HandleFunc("PUT /rooms/{room}/send/{type}/{txn}", s.outbound)
	mux.HandleFunc("PUT /rooms/{room}/redact/{event}/{txn}", s.outbound)
	mux.HandleFunc("POST /rooms/{room}/read_markers", s.preferences)
	mux.HandleFunc("PUT /user/{owner}/rooms/{room}/account_data/m.marked_unread", s.preferences)
	mux.HandleFunc("PUT /user/{owner}/rooms/{room}/tags/{tag}", s.preferences)
	mux.HandleFunc("DELETE /user/{owner}/rooms/{room}/tags/{tag}", s.preferences)
	if st, err := os.Lstat(socket); err == nil {
		if st.Mode()&os.ModeSocket == 0 {
			return errors.New("socket path occupied")
		}
		if c, err := net.DialTimeout("unix", socket, time.Second); err == nil {
			c.Close()
			return errors.New("socket in use")
		}
		if err = os.Remove(socket); err != nil {
			return err
		}
	}
	ln, err := net.Listen("unix", socket)
	if err != nil {
		return err
	}
	defer ln.Close()
	if err = os.Chmod(socket, 0600); err != nil {
		return err
	}
	srv := http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 60 * time.Second, WriteTimeout: 90 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	stop := context.AfterFunc(ctx, func() { _ = srv.Close() })
	defer stop()
	err = srv.Serve(ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (s *Store) preferences(w http.ResponseWriter, r *http.Request) {
	room := id.RoomID(r.PathValue("room"))
	ctx := r.Context()
	if owner := r.PathValue("owner"); owner != "" && id.UserID(owner) != s.Owner {
		w.WriteHeader(403)
		return
	}
	i := intent{s, s.Owner}
	var err error
	if tag := r.PathValue("tag"); tag != "" {
		err = i.TagRoom(ctx, room, event.RoomTag(tag), r.Method == "PUT")
	} else {
		var body struct {
			Read   id.EventID `json:"m.fully_read"`
			Unread bool       `json:"unread"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body) != nil {
			w.WriteHeader(400)
			return
		}
		if r.Method == "POST" {
			if _, err = i.GetEvent(ctx, room, body.Read); err == nil {
				err = i.MarkRead(ctx, room, body.Read, time.Now())
			}
		} else {
			err = i.MarkUnread(ctx, room, body.Unread)
		}
	}
	respond(w, object{}, err)
}

func (s *Store) outbound(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if s.br == nil || !s.connected.Load() {
		w.WriteHeader(503)
		return
	}
	room := id.RoomID(r.PathValue("room"))
	txn := r.PathValue("txn")
	t := event.NewEventType(r.PathValue("type"))
	target := id.EventID(r.PathValue("event"))
	if target != "" {
		t = event.EventRedaction
	} else if t != event.EventMessage && t != event.EventReaction && t != event.EventSticker {
		w.WriteHeader(400)
		return
	}
	e := &event.Event{RoomID: room, ID: id.EventID("$" + hash(s.bot, room, txn)), Sender: s.Owner, Type: t, Timestamp: time.Now().UnixMilli(), Redacts: target}
	e.Unsigned.TransactionID = txn
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&e.Content) != nil {
		w.WriteHeader(400)
		return
	}
	if err := e.Content.ParseRaw(t); err != nil {
		w.WriteHeader(400)
		return
	}
	if target != "" {
		original, err := (&intent{s, s.Owner}).GetEvent(ctx, room, target)
		if err != nil {
			respond(w, nil, err)
			return
		}
		if original.Sender != s.Owner {
			powers, err := s.GetPowerLevels(ctx, room)
			if err != nil || powers.GetUserLevel(s.Owner) < powers.Redact() {
				w.WriteHeader(403)
				return
			}
		}
	}
	portal, err := s.br.GetPortalByMXID(ctx, room)
	if err != nil || portal == nil {
		w.WriteHeader(404)
		return
	}
	duplicate := false
	err = s.write(ctx, func(tx *sql.Tx) error {
		// A sender revoke removes the WhatsApp mapping. A stale browser may
		// still offer a reply or reaction. Never send it without its target.
		if target == "" {
			var related id.EventID
			if t == event.EventReaction {
				related = e.Content.AsReaction().RelatesTo.EventID
			} else {
				related = e.Content.AsMessage().GetReplyTo()
			}
			if related != "" {
				var revoked bool
				if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM events WHERE room=? AND id=?
				 AND json_extract(raw,'$.unsigned.sender_deleted')=1)
				 AND NOT EXISTS(SELECT 1 FROM sends WHERE event_id=?)`, room, related, e.ID).Scan(&revoked); err != nil {
					return err
				}
				if revoked {
					return sql.ErrNoRows
				}
			}
		}
		// Delay changes to existing messages until the network confirms.
		var pending any
		if (t != event.EventMessage && t != event.EventSticker) || e.Content.AsMessage().RelatesTo.GetReplaceID() != "" {
			raw, err := json.Marshal(e)
			if err != nil {
				return err
			}
			pending = string(raw)
		}
		res, err := tx.Exec("INSERT OR IGNORE INTO sends VALUES(?,?,?,'pending',?)", hash(room, txn), room, e.ID, pending)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			duplicate = true
			return nil
		}
		if pending != nil {
			return nil
		}
		return insert(tx, e)
	})
	if err != nil {
		respond(w, nil, err)
		return
	}
	if !duplicate {
		result := s.br.QueueMatrixEvent(context.WithoutCancel(ctx), e)
		if !result.Success && !result.Queued {
			err = s.write(context.WithoutCancel(ctx), func(tx *sql.Tx) error {
				_, err := tx.Exec("UPDATE sends SET status='failed',pending=NULL WHERE event_id=? AND status='pending'", e.ID)
				return err
			})
			if err != nil {
				respond(w, nil, err)
				return
			}
		}
	}
	switch s.awaitSend(ctx, e.ID) {
	case "SUCCESS":
		respond(w, object{"event_id": e.ID}, nil)
	case "failed", "FAIL_PERMANENT", "FAIL_RETRIABLE":
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		respond(w, object{"errcode": "SEND_FAILED"}, nil)
	default:
		w.WriteHeader(http.StatusGatewayTimeout)
	}
}

// A retry joins the original transaction. A timeout leaves its outcome unknown.
func (s *Store) awaitSend(ctx context.Context, key id.EventID) string {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	for {
		s.mu.Lock()
		wake := s.wake
		s.mu.Unlock()
		var state string
		if err := s.DB.QueryRowContext(ctx, "SELECT status FROM sends WHERE event_id=?", key).Scan(&state); err != nil {
			return ""
		}
		if state != "pending" {
			return state
		}
		select {
		case <-ctx.Done():
			return ""
		case <-wake:
		}
	}
}
