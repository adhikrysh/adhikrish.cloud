package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
	"messages/adapter/migration"
)

// Use the connector's authenticated client. Never open another device.
func recoverMedia(ctx context.Context, br *b.Bridge, s *adapter.Store) {
	for ctx.Err() == nil {
		delay := 10 * time.Second
		for _, login := range br.GetAllCachedUserLogins() {
			wa, ok := login.Client.(*connector.WhatsAppClient)
			if !ok || !wa.IsLoggedIn() || !wa.Client.IsConnected() {
				continue
			}
			client := wa.Client
			r := recovery{store: s, db: br.DB.RawDB, login: string(login.ID), pace: 200 * time.Millisecond,
				download: func(ctx context.Context, k *msgconv.FailedMediaKeys, f *os.File) error {
					return client.DownloadToFile(ctx, k, f)
				},
				request: func(ctx context.Context, mid networkid.MessageID, key []byte) error {
					m, err := waid.ParseMessageID(mid)
					if err != nil {
						return err
					}
					server := m.Chat.Server
					group := server != types.DefaultUserServer && server != types.HiddenUserServer && server != types.BotServer
					return client.SendMediaRetryReceipt(ctx, &types.MessageInfo{ID: m.ID, MessageSource: types.MessageSource{Chat: m.Chat, Sender: m.Sender, IsFromMe: wa.IsOwnJID(m.Sender), IsGroup: group}}, key)
				}}
			if err := r.runOnce(ctx); err != nil && ctx.Err() == nil {
				fmt.Fprintln(os.Stderr, "media recovery deferred")
			}
			delay = 5 * time.Minute
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}

type recovery struct {
	store    *adapter.Store
	db       *sql.DB
	login    string
	download func(context.Context, *msgconv.FailedMediaKeys, *os.File) error
	request  func(context.Context, networkid.MessageID, []byte) error
	pace     time.Duration
}
type candidate struct {
	remote networkid.MessageID
	local  id.EventID
	chat   string
	meta   []byte
}

func (r *recovery) runOnce(ctx context.Context) error {
	// Release the bridge connection before waiting for any network response.
	rows, err := r.db.QueryContext(ctx, `SELECT m.id,m.mxid,m.room_id,m.metadata
 FROM message m LEFT JOIN whatsapp_media_backfill_request q
 ON q.bridge_id=m.bridge_id AND q.user_login_id=? AND q.message_id=m.id
 WHERE m.bridge_id='' AND m.room_receiver IN ('',?) AND m.part_id='' AND (q.status IS NULL OR q.status=2)
 AND json_extract(CAST(m.metadata AS TEXT),'$.error')='media_not_found' ORDER BY m.rowid DESC`, r.login, r.login)
	if err != nil {
		return err
	}
	defer rows.Close()
	var items []candidate
	for rows.Next() {
		var c candidate
		if err = rows.Scan(&c.remote, &c.local, &c.chat, &c.meta); err != nil {
			return err
		}
		items = append(items, c)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for _, c := range items {
		tried, err := r.restore(ctx, c)
		if err != nil {
			return err
		}
		if tried {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(r.pace):
			}
		}
	}
	return nil
}

func (r *recovery) record(ctx context.Context, e id.EventID, state string) error {
	_, err := r.store.DB.ExecContext(ctx, `INSERT INTO media_recovery VALUES(?,?,1,unixepoch())
 ON CONFLICT(event_id) DO UPDATE SET status=excluded.status,updated=excluded.updated,attempts=attempts+1`, e, state)
	return err
}

func (r *recovery) restore(ctx context.Context, c candidate) (bool, error) {
	var room id.RoomID
	var sender id.UserID
	var prior string
	var attempts, updated int64
	var already, transferFailed bool
	err := r.store.DB.QueryRowContext(ctx, `SELECT e.room,e.sender,coalesce(j.status,''),coalesce(j.attempts,0),coalesce(j.updated,0),
 EXISTS(SELECT 1 FROM edits x JOIN media m ON m.uri=json_extract(x.content,'$.url')
 WHERE x.room=e.room AND x.sender=e.sender AND x.target=e.id),
 COALESCE((SELECT json_extract(x.content,'$.msgtype')='m.notice'
 AND json_extract(x.content,'$.body') LIKE 'Failed to bridge %, please view it on the WhatsApp app%'
 FROM edits x WHERE x.room=e.room AND x.sender=e.sender AND x.target=e.id
 ORDER BY x.ts DESC LIMIT 1),0)
 FROM events e LEFT JOIN media_recovery j ON j.event_id=e.id JOIN conversations c ON c.room=e.room
 WHERE e.id=? AND e.kind='m.room.message' AND e.redacted=0 AND c.deleted=0 AND json_extract(e.raw,'$.content.url') IS NULL`, c.local).Scan(&room, &sender, &prior, &attempts, &updated, &already, &transferFailed)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if already {
		if prior != "" && prior != "restored" {
			return false, r.record(ctx, c.local, "restored")
		}
		return false, nil
	}
	// WhatsApp can report a missing file before another message supplies
	// identical bytes. Keep looking locally, without sending repeated requests.
	// Allow one more transfer if the phone supplied a path and the bridge
	// failed to fetch it. Never repeat an unanswered or NOT_FOUND request.
	retryTransfer := transferFailed && attempts == 1
	// A manual retry is scoped to one failed event and its current attempt.
	// Recording the request consumes the token even across restarts.
	if targets := os.Getenv("MEDIA_RETRY_ONCE"); transferFailed && prior == "requested" && targets != "" {
		token := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s:%d", c.local, attempts))))
		retryTransfer = retryTransfer || strings.Contains(","+targets+",", ","+token+",")
	}
	localOnly := (prior == "requested" && !retryTransfer) || (prior == "retry" && (attempts >= 4 || time.Now().Unix()-updated < 300))
	if prior == "restored" || prior == "restricted" || prior == "invalid" {
		return false, nil
	}
	var meta waid.MessageMetadata
	var pm msgconv.PreparedMedia
	if json.Unmarshal(c.meta, &meta) != nil || json.Unmarshal(meta.FailedMediaMeta, &pm) != nil || pm.FailedKeys == nil || pm.MessageEventContent == nil {
		return false, r.record(ctx, c.local, "invalid")
	}
	k := pm.FailedKeys
	mid, err := waid.ParseMessageID(c.remote)
	if err != nil || len(c.local) < 2 || mid.Chat.String() != c.chat || len(k.Key) != 32 || len(k.SHA256) != 32 {
		return false, r.record(ctx, c.local, "invalid")
	}
	uri, err := r.existing(ctx, k)
	if err != nil {
		return false, err
	}
	if localOnly && uri == "" {
		return false, nil
	}
	if k.DirectPath == "" {
		var raw []byte
		err = r.db.QueryRowContext(ctx, `SELECT data FROM whatsapp_history_sync_message WHERE bridge_id='' AND user_login_id=? AND chat_jid=? AND message_id=?`, r.login, c.chat, mid.ID).Scan(&raw)
		if err == nil {
			src, err := migration.HistoricalMedia(raw)
			if err != nil || src == nil || src.FailedKeys == nil {
				return false, r.record(ctx, c.local, "restricted")
			}
			if !bytes.Equal(src.FailedKeys.Key, k.Key) || !bytes.Equal(src.FailedKeys.SHA256, k.SHA256) {
				return false, r.record(ctx, c.local, "invalid")
			}
			k = src.FailedKeys
			if src.MessageEventContent != nil {
				pm.FailedKeys = k
				pm.Info = src.Info
				if src.FileName != "" {
					pm.FileName = src.FileName
				}
				pm.MSC3245Voice = src.MSC3245Voice
				pm.MSC1767Audio = src.MSC1767Audio
			}
		} else if prior == "protected" {
			return false, nil
		} else if !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
	}
	if uri == "" && k.DirectPath != "" {
		dl, cancel := context.WithTimeout(ctx, 2*time.Minute)
		var downloadErr error
		uri, _, downloadErr = r.store.BotIntent().UploadMediaStream(dl, room, -1, true, func(writer io.Writer) (*b.FileStreamResult, error) {
			f := writer.(*os.File)
			if err := r.download(dl, k, f); err != nil {
				return nil, err
			}
			if _, err := f.Seek(0, io.SeekStart); err != nil {
				return nil, err
			}
			if !matches(k, f) {
				return nil, whatsmeow.ErrInvalidMediaSHA256
			}
			return &b.FileStreamResult{MimeType: k.MimeType, FileName: pm.FileName}, nil
		})
		cancel()
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		if errors.Is(downloadErr, whatsmeow.ErrInvalidMediaSHA256) || errors.Is(downloadErr, whatsmeow.ErrInvalidMediaEncSHA256) {
			return true, r.record(ctx, c.local, "invalid")
		} else if downloadErr != nil && !errors.Is(downloadErr, whatsmeow.ErrMediaDownloadFailedWith403) && !errors.Is(downloadErr, whatsmeow.ErrMediaDownloadFailedWith404) && !errors.Is(downloadErr, whatsmeow.ErrMediaDownloadFailedWith410) {
			return true, r.record(ctx, c.local, "retry")
		}
	}
	if uri != "" {
		// Only public content goes into the event. Keys stay in bridge.db.
		pm.URL = uri
		evt := &event.Event{RoomID: room, Sender: sender, ID: id.EventID("$restored_" + string(c.local)[1:]), Type: event.EventMessage, Content: event.Content{Raw: map[string]any{"msgtype": "m.notice", "body": "Attachment restored", "m.relates_to": map[string]any{"rel_type": "m.replace", "event_id": c.local}, "m.new_content": pm.MessageEventContent}}}
		if err = r.store.Import(ctx, evt); err != nil {
			return true, err
		}
		return true, r.record(ctx, c.local, "restored")
	}
	// Space out re-upload requests to the phone independently of CDN reads.
	select {
	case <-ctx.Done():
		return false, ctx.Err()
	case <-time.After(4 * r.pace):
	}
	if err = r.record(ctx, c.local, "requested"); err != nil {
		return false, err
	}
	call, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err = r.request(call, c.remote, k.Key); err != nil {
		return true, r.record(ctx, c.local, "retry")
	}
	return true, nil
}

func matches(k *msgconv.FailedMediaKeys, data io.Reader) bool {
	h := sha256.New()
	n, err := io.Copy(h, data)
	return err == nil && (k.Length == 0 || k.Length == uint64(n)) && bytes.Equal(h.Sum(nil), k.SHA256)
}

func (r *recovery) existing(ctx context.Context, k *msgconv.FailedMediaKeys) (id.ContentURIString, error) {
	rows, err := r.store.DB.QueryContext(ctx, "SELECT uri FROM media WHERE size=?", k.Length)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var uri id.ContentURIString
		if err = rows.Scan(&uri); err != nil {
			return "", err
		}
		found := false
		err := r.store.ReadMedia(ctx, uri, func(src io.Reader) error { found = matches(k, src); return nil })
		if err == nil && found {
			return uri, nil
		}
	}
	return "", rows.Err()
}
