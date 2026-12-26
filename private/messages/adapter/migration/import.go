// Package migration imports a closed snapshot into a new, isolated directory.
// No live login or remote calls. The original databases are never upgraded.
package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	_ "github.com/mattn/go-sqlite3"

	"maunium.net/go/mautrix/event"
	"messages/adapter"
)

type Config struct{ Synapse, Bridge, Out, Server, Bot, Owner string }
type Report struct {
	OwnerReceipts, InferredReceipts                                                                   int
	UnsupportedFields                                                                                 map[string]int `json:",omitempty"`
	Step                                                                                              string
	Verified, Duplicates, Portals, Aliases, Events, Redacted, Media, MissingMedia                     int
	Staged, AlreadyMapped, Recovered, RemoteMedia, Unsupported, UnresolvedReplies, Protected, Orphans int
}
type session struct {
	Config
	*Report
	context.Context
	syn, bridge *sql.DB
	store       *adapter.Store
	login       string
	portals     map[string]portal
	rooms       map[string]string
	lids        map[string]string
	duplicates  map[string]string
	blobs       map[string]string
	ids         map[key]target
	pending     []*event.Event
}
type portal struct{ jid, room, receiver string }
type key struct{ room, sender, msg string }
type target struct{ mxid, id string }

func openSnapshot(path string) (*sql.DB, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	for _, ext := range []string{"-wal", "-journal"} {
		if info, e := os.Stat(abs + ext); e == nil && info.Size() != 0 {
			return nil, errors.New("expected consolidated snapshot")
		} else if e != nil && !os.IsNotExist(e) {
			return nil, e
		}
	}
	u := url.URL{Scheme: "file", Path: abs, RawQuery: "mode=ro&immutable=1"}
	db, err := sql.Open("sqlite3", u.String())
	if err != nil {
		return nil, err
	}
	if err = check(db); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
func check(db *sql.DB) error {
	var result string
	if err := db.QueryRow("PRAGMA quick_check").Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return errors.New("failed quick_check")
	}
	return nil
}

func Run(ctx context.Context, c Config) (r Report, err error) {
	r.Step = "validation"
	if c.Server == "" || c.Owner == c.Bot || !strings.HasSuffix(c.Owner, ":"+c.Server) || !strings.HasSuffix(c.Bot, ":"+c.Server) || c.Bridge == "" || c.Synapse == "" || c.Out == "" {
		return r, errors.New("missing settings")
	}
	s := session{duplicates: map[string]string{}, blobs: map[string]string{}, Config: c, Report: &r, Context: ctx, rooms: map[string]string{}, portals: map[string]portal{}, lids: map[string]string{}, ids: map[key]target{}}
	s.syn, err = openSnapshot(filepath.Join(c.Synapse, "homeserver.db"))
	if err != nil {
		return r, err
	}
	defer s.syn.Close()
	src, err := openSnapshot(c.Bridge)
	if err != nil {
		return r, err
	}
	defer src.Close()
	out, err := filepath.Abs(c.Out)
	if err != nil {
		return r, err
	}
	// mkdir is exclusive. Keep failures in a clearly separate scratch directory.
	tmp, err := os.MkdirTemp(filepath.Dir(out), ".import-")
	if err != nil {
		return r, err
	}
	defer os.RemoveAll(tmp)
	if _, err = os.Lstat(out); !os.IsNotExist(err) {
		return r, errors.New("destination exists")
	}
	r.Step = "copy"
	copyDB := filepath.Join(tmp, "bridge.db")
	if _, err = src.ExecContext(ctx, "VACUUM INTO ?", copyDB); err != nil {
		return r, err
	}
	if err = os.Chmod(copyDB, 0600); err != nil {
		return r, err
	}
	u := url.URL{Scheme: "file", Path: copyDB, RawQuery: "mode=rw&_foreign_keys=1"}
	s.bridge, err = sql.Open("sqlite3", u.String())
	if err != nil {
		return r, err
	}
	defer s.bridge.Close()
	s.store, err = adapter.Open(tmp, c.Server, c.Bot)
	if err != nil {
		return r, err
	}
	defer func() {
		if s.store != nil {
			s.store.Close()
		}
	}()
	for _, step := range []struct {
		name string
		fn   func() error
	}{
		{"identities", s.identities}, {"events", s.events}, {"account", s.account}, {"media", s.media}, {"history", s.history}, {"read boundaries", s.readBoundaries}, {"verification", s.verify},
	} {
		r.Step = step.name
		if err = step.fn(); err == nil {
			err = s.flush()
		}
		if err != nil {
			return r, fmt.Errorf("%s: %w", r.Step, err)
		}
	}
	r.Step = "close"
	if err = s.store.Close(); err != nil {
		return r, err
	}
	s.store = nil
	if err = s.bridge.Close(); err != nil {
		return r, err
	}
	if err = ctx.Err(); err != nil {
		return r, err
	}
	if err = os.Rename(tmp, out); err != nil {
		return r, err
	}
	r.Step = "complete"
	return r, nil
}

func (s *session) each(db *sql.DB, query string, fn func(*sql.Rows) error, args ...any) error {
	rows, err := db.QueryContext(s.Context, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err = fn(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

// Batch through the same write path as bridgev2. A batch preserves each
// event’s original room and never marks imported history read.
func (s *session) enqueue(e *event.Event) error {
	if len(s.pending) >= 256 {
		if err := s.flush(); err != nil {
			return err
		}
	}
	s.pending = append(s.pending, e)
	return nil
}

func (s *session) flush() error {
	if len(s.pending) == 0 {
		return nil
	}
	err := s.store.ImportBatch(s.Context, s.pending)
	s.pending = nil
	return err
}
