package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"sync"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	b "maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
)

type observer struct {
	db       *sql.DB
	store    *adapter.Store
	login    networkid.UserLoginID
	client   *whatsmeow.Client
	owners   []types.JID
	mu       sync.Mutex
	watching map[types.JID]*watch
}

func observeLogin(ctx context.Context, login *b.UserLogin, s *adapter.Store) {
	wa, ok := login.Client.(*connector.WhatsAppClient)
	if !ok || wa.Client == nil {
		return
	}
	meta := login.Metadata.(*waid.UserLoginMetadata)
	owners := []types.JID{wa.JID.ToNonAD(), wa.GetLID().ToNonAD()}
	o := &observer{db: wa.Main.Bridge.DB.RawDB, store: s, login: login.ID, client: wa.Client, owners: append(owners, meta.PreviousOwnLIDs...), watching: make(map[types.JID]*watch)}
	s.Signals = o
	o.client.AddEventHandler(func(e any) { o.handle(ctx, e) })
}

func (o *observer) handle(ctx context.Context, event any) {
	switch v := event.(type) {
	case *events.Receipt:
		// bridgev2 intentionally collapses a receipt list to the newest target
		// for MarkRead. Only the original read event names the exact messages.
		if v.Type != types.ReceiptTypeRead || v.IsFromMe || v.Timestamp.UnixMilli() <= 0 || len(v.MessageIDs) == 0 {
			return
		}
		r := *v
		r.MessageIDs = append([]string(nil), v.MessageIDs...)
		if !o.saveRead(ctx, r) {
			// A remote read may beat the local send confirmation and its mapping.
			// Don't sleep in the network dispatch loop or infer an adjacent target.
			go func() {
				for _, d := range []time.Duration{time.Second, 4 * time.Second, 10 * time.Second} {
					select {
					case <-ctx.Done():
						return
					case <-time.After(d):
					}
					if o.saveRead(ctx, r) {
						return
					}
				}
			}()
		}
	case *events.Presence:
		o.updatePresence(v)
	case *events.Disconnected, *events.Connected, *events.LoggedOut, *events.Blocklist, *events.PrivacySettings:
		o.mu.Lock()
		clear(o.watching)
		o.mu.Unlock()
	}
}

func (o *observer) self(j types.JID) bool {
	for _, owner := range o.owners {
		if !owner.IsEmpty() && j.ToNonAD() == owner {
			return true
		}
	}
	return false
}

func person(j types.JID) bool {
	return j.User != "" && (j.Server == types.HiddenUserServer || j.Server == types.DefaultUserServer)
}

// A DM may have been migrated from a phone number to a linked identity.
// Only the account's address book can establish that they are the same.
func (o *observer) aliases(ctx context.Context, j types.JID) []types.JID {
	all := []types.JID{j.ToNonAD()}
	if person(j) {
		if alt, err := o.client.Store.GetAltJID(ctx, j.ToNonAD()); err == nil && person(alt) {
			if alt.Server == types.HiddenUserServer {
				return []types.JID{alt.ToNonAD(), all[0]}
			}
			all = append(all, alt.ToNonAD())
		}
	}
	return all
}

func (o *observer) saveRead(ctx context.Context, r events.Receipt) bool {
	if !person(r.Sender) || o.self(r.Sender) || (!r.MessageSender.IsEmpty() && !o.self(r.MessageSender)) {
		return true
	}
	group := r.Chat.Server == types.GroupServer
	if !group && !person(r.Chat) {
		return true
	}
	chats := o.aliases(ctx, r.Chat)
	readers := o.aliases(ctx, r.Sender)
	reader := readers[0]
	if o.self(reader) || (!group && chats[0] != reader) {
		return true
	}
	var keys []networkid.MessageID
	seen := map[string]bool{}
	for _, raw := range r.MessageIDs {
		if raw == "" || seen[raw] {
			continue
		}
		seen[raw] = true
		// Outgoing sends can be keyed by either owner identifier, independently
		// of the portal's chat identifier. Keep each lookup fully qualified.
		for _, chat := range chats {
			for _, owner := range o.owners {
				if person(owner) {
					keys = append(keys, waid.MakeMessageID(chat, owner, raw))
				}
			}
		}
	}
	if len(keys) == 0 {
		return true
	}
	encoded, _ := json.Marshal(keys)
	rooms, err := o.db.QueryContext(ctx, `SELECT DISTINCT p.mxid,m.mxid FROM json_each(?) j
 CROSS JOIN message m ON m.bridge_id='' AND m.id=j.value AND m.part_id='' AND m.room_receiver IN ('',?)
 JOIN portal p ON p.bridge_id=m.bridge_id AND p.id=m.room_id AND p.receiver=m.room_receiver
 WHERE p.mxid IS NOT NULL AND m.mxid NOT LIKE '~fake:%'`, string(encoded), o.login)
	if err != nil {
		return false
	}
	defer rooms.Close()
	found := map[id.RoomID][]id.EventID{}
	n := 0
	for rooms.Next() {
		var room id.RoomID
		var event id.EventID
		if rooms.Scan(&room, &event) != nil {
			return false
		}
		found[room] = append(found[room], event)
		n++
	}
	if rooms.Err() != nil {
		return false
	}
	for room, ids := range found {
		if o.store.RecordReads(ctx, room, ids, o.store.FormatGhostMXID(waid.MakeUserID(reader)), r.Timestamp) != nil {
			return false
		}
	}
	return n >= len(seen)
}
