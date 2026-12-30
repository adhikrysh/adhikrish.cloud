package main

import (
	"context"
	"encoding/json"
	"time"

	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"maunium.net/go/mautrix/id"
	"messages/adapter"
)

func (o *observer) Privacy(ctx context.Context) string {
	if !o.client.IsLoggedIn() || !o.client.IsConnected() {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	settings, err := o.client.TryFetchPrivacySettings(ctx, true)
	if err != nil || settings == nil {
		return ""
	}
	return string(settings.ReadReceipts)
}

type watch struct {
	subscribed time.Time
	current    adapter.Presence
	ready      chan struct{}
}

// Only subscribe to a known direct portal requested by the active client.
// Never mark the account available or change its privacy settings. Some
// servers withhold presence while offline. In that case show nothing.
func (o *observer) Presence(ctx context.Context, room id.RoomID) adapter.Presence {
	empty := adapter.Presence{}
	if !o.client.IsConnected() || !o.client.IsLoggedIn() {
		return empty
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var raw, blocked string
	err := o.db.QueryRowContext(ctx, `SELECT p.id,coalesce(json_extract(CAST(u.metadata AS TEXT),'$.blocklist'),'null')
 FROM portal p JOIN user_login u ON u.bridge_id=p.bridge_id AND u.id=p.receiver
 WHERE p.bridge_id='' AND p.mxid=? AND p.receiver=? AND p.room_type='dm' AND NOT p.user_blocked`, room, o.login).Scan(&raw, &blocked)
	if err != nil {
		return empty
	}
	jid, err := types.ParseJID(raw)
	if err != nil || !person(jid) || o.self(jid) {
		return empty
	}
	var list *types.Blocklist
	if json.Unmarshal([]byte(blocked), &list) != nil {
		return empty
	}
	if list == nil {
		list, err = o.client.GetBlocklist(ctx, "")
		if err != nil || list == nil {
			return empty
		}
	}
	aliases := o.aliases(ctx, jid)
	for _, j := range aliases {
		if list.IsBlocked(j) || o.self(j) {
			return empty
		}
	}
	o.mu.Lock()
	now := time.Now()
	for k, w := range o.watching {
		if now.Sub(w.subscribed) > time.Minute {
			delete(o.watching, k)
		}
	}
	sub := o.watching[jid]
	refresh := sub == nil || now.Sub(sub.subscribed) >= 25*time.Second
	if refresh {
		next := &watch{subscribed: now, ready: make(chan struct{})}
		if sub != nil {
			next.current = sub.current
		}
		sub = next
		for _, k := range aliases {
			o.watching[k] = sub
		}
	}
	o.mu.Unlock()
	if refresh {
		if err = o.client.SubscribePresence(ctx, jid); err != nil {
			o.mu.Lock()
			if o.watching[jid] == sub {
				sub.current = empty
			}
			o.mu.Unlock()
			return empty
		}
		select {
		case <-ctx.Done():
			return empty
		case <-sub.ready:
		case <-time.After(1200 * time.Millisecond):
		}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.watching[jid] != sub || sub.current.ExpiresAt <= time.Now().UnixMilli() {
		return empty
	}
	return sub.current
}

func (o *observer) updatePresence(evt *events.Presence) {
	o.mu.Lock()
	defer o.mu.Unlock()
	w := o.watching[evt.From.ToNonAD()]
	if w == nil || time.Since(w.subscribed) > time.Minute {
		return
	}
	status := adapter.Presence{Online: !evt.Unavailable, ExpiresAt: time.Now().Add(45 * time.Second).UnixMilli()}
	if evt.Unavailable {
		if evt.LastSeen.UnixMilli() > 0 && !evt.LastSeen.After(time.Now()) {
			status.LastSeen = evt.LastSeen.UnixMilli()
		} else {
			status = adapter.Presence{}
		}
	}
	w.current = status
	select {
	case <-w.ready:
	default:
		close(w.ready)
	}
}
