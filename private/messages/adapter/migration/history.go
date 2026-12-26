package migration

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"maunium.net/go/mautrix/bridgev2/database"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

type staged struct {
	portal
	key
	target
	originalSender string
	ts             int64
}

func (s *session) index() error {
	return s.each(s.bridge, `SELECT room_id,id,mxid FROM message WHERE bridge_id='' AND room_receiver IN ('',?) AND part_id='' AND mxid NOT LIKE '~fake:%' ORDER BY timestamp`, func(row *sql.Rows) error {
		var chat, remote, mxid string
		if err := row.Scan(&chat, &remote, &mxid); err != nil {
			return err
		}
		p := s.portals[chat]
		parsed, err := waid.ParseMessageID(networkid.MessageID(remote))
		if err != nil {
			return nil
		}
		k := key{p.room, s.canonical(parsed.Sender.String()), parsed.ID}
		if _, ok := s.ids[k]; !ok || chat == p.jid {
			s.ids[k] = target{mxid, remote}
		}
		return nil
	}, s.login)
}

// Build the complete lookup first. Reply targets may occur later in the
// snapshot or already exist in Synapse with a non-deterministic event ID.
func (s *session) history() error {
	if err := s.index(); err != nil {
		return err
	}
	var pending []staged
	err := s.each(s.bridge, `SELECT chat_jid,sender_jid,message_id,timestamp FROM whatsapp_history_sync_message WHERE bridge_id='' AND user_login_id=? ORDER BY chat_jid,timestamp,message_id`, func(row *sql.Rows) error {
		var chat, sender, msg string
		var ts int64
		if err := row.Scan(&chat, &sender, &msg, &ts); err != nil {
			return err
		}
		s.Staged++
		p, ok := s.portals[chat]
		if !ok {
			s.Orphans++
			return nil
		}
		k := key{p.room, s.canonical(sender), msg}
		if _, ok = s.ids[k]; ok {
			s.AlreadyMapped++
			return nil
		}
		if p.jid != chat {
			return errors.New("staged history in inactive portal")
		}
		src, err := types.ParseJID(sender)
		if err != nil {
			return err
		}
		dest, err := types.ParseJID(chat)
		if err != nil {
			return err
		}
		alt, err := types.ParseJID(k.sender)
		if err != nil {
			return err
		}
		mid := waid.MakeMessageIDWithAltSender(dest, src, alt, msg)
		pk := networkid.PortalKey{ID: networkid.PortalID(chat), Receiver: networkid.UserLoginID(p.receiver)}
		mxid := s.store.GenerateDeterministicEventID(id.RoomID(p.room), pk, mid, "")
		t := target{string(mxid), string(mid)}
		s.ids[k] = t
		pending = append(pending, staged{p, k, t, sender, ts})
		return nil
	}, s.login)
	if err != nil {
		return err
	}
	tx, err := s.bridge.BeginTx(s.Context, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, m := range pending {
		var data []byte
		if err = tx.QueryRowContext(s.Context, `SELECT data FROM whatsapp_history_sync_message WHERE bridge_id='' AND user_login_id=? AND chat_jid=? AND sender_jid=? AND message_id=?`, s.login, m.jid, m.originalSender, m.msg).Scan(&data); err != nil {
			return err
		}
		if err = s.restore(tx, m, data); err != nil {
			return err
		}
		s.Recovered++
	}
	return tx.Commit()
}

func (s *session) sender(jid string) (string, string, error) {
	parsed, err := types.ParseJID(s.canonical(jid))
	if err != nil {
		return "", "", err
	}
	uid := string(waid.MakeUserID(parsed))
	if uid == "" {
		return "", "", errors.New("invalid sender")
	}
	if s.canonical(jid) == s.canonical(s.login+"@s.whatsapp.net") {
		return uid, s.Owner, nil
	}
	return uid, "@whatsapp_" + uid + ":" + s.Server, nil
}

func (s *session) restore(tx *sql.Tx, m staged, data []byte) error {
	s.Step = "history decode"
	var wire waHistorySync.HistorySyncMsg
	if err := proto.Unmarshal(data, &wire); err != nil {
		return err
	}
	web := wire.GetMessage()
	s.Step = "history key"
	// Only synthetic identity metadata is needed for the upstream decoder.
	// No device keys, login, network transport or completion callback.
	self := types.NewJID(s.login, types.DefaultUserServer)
	lid, err := types.ParseJID(s.canonical(self.String()))
	if err != nil {
		return err
	}
	cli := &whatsmeow.Client{Store: &store.Device{ID: &self, LID: lid}}
	chat, err := types.ParseJID(m.jid)
	if err != nil {
		return err
	}
	unwrapped, err := cli.ParseWebMessage(chat, web)
	if err != nil {
		return err
	}
	if unwrapped.Info.ID != m.msg {
		return errors.New("history key mismatch")
	}
	s.Step = "history timestamp"
	if web.GetMessageTimestamp() != uint64(m.ts) || m.ts < 1 {
		return errors.New("history key mismatch")
	}
	s.Step = "history sender"
	uid, mx, err := s.sender(m.sender)
	if err != nil {
		return err
	}
	if web.GetKey().GetFromMe() {
		mx = s.Owner
	} else if mx == s.Owner {
		return errors.New("unexpected account identity")
	}
	evt := &event.Event{RoomID: id.RoomID(m.portal.room), ID: id.EventID(m.mxid), Sender: id.UserID(mx), Timestamp: m.ts * 1000, Type: event.EventMessage}

	s.Step = "history content"
	var meta waid.MessageMetadata
	content, info, err := s.content(unwrapped, &meta, web.GetEphemeralStartTimestamp() > 0 || web.GetEphemeralDuration() > 0 || web.GetEphemeralExpirationTimestamp() != 0)
	if err != nil {
		return err
	}
	metadata, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	var reply any
	if msg := info.GetStanzaID(); msg != "" {
		target, ok := s.ids[key{m.portal.room, s.canonical(info.GetParticipant()), msg}]
		if !ok && info.GetParticipant() == "" {
			// Older one-to-one replies sometimes omit the sender.
			// Only accept a unique exact ID in this room.
			for k, candidate := range s.ids {
				if k.room != m.portal.room || k.msg != msg {
					continue
				}
				if ok {
					ok = false
					break
				}
				target, ok = candidate, true
			}
		}
		if !ok {
			s.UnresolvedReplies++
		} else {
			content["m.relates_to"] = map[string]any{"m.in_reply_to": map[string]string{"event_id": target.mxid}}
			reply = target.id
		}
	}
	if unwrapped.Message.GetStickerMessage() != nil && content["url"] != nil {
		evt.Type = event.EventSticker
	}
	evt.Content.Raw = content
	s.Step = "history event"
	if err = s.enqueue(evt); err != nil {
		return err
	}
	s.Step = "history mapping"
	_, err = tx.ExecContext(s.Context, `INSERT INTO message(bridge_id,id,part_id,mxid,room_id,room_receiver,sender_id,sender_mxid,timestamp,edit_count,double_puppeted,reply_to_id,metadata) VALUES('',?,'',?,?,?,?,?,?,0,?,?,?)`, m.id, m.mxid, m.jid, m.receiver, uid, mx, time.Unix(m.ts, 0).UnixNano(), mx == s.Owner, reply, string(metadata))
	if err != nil {
		return err
	}
	s.Step = "history reactions"
	for _, r := range web.GetReactions() {
		if r.GetText() == "" {
			continue
		}
		actor := r.GetKey().GetParticipant()
		if r.GetKey().GetFromMe() {
			actor = s.login + "@s.whatsapp.net"
		} else if actor == "" {
			actor = m.jid
		}
		actorID, actorMX, err := s.sender(actor)
		if err != nil {
			return err
		}
		rid := s.store.GenerateReactionEventID(evt.RoomID, &database.Message{ID: networkid.MessageID(m.id)}, networkid.UserID(actorID), "")
		stamp := r.GetSenderTimestampMS()
		if stamp == 0 {
			stamp = evt.Timestamp + 10
		}
		rel := map[string]string{"event_id": m.mxid, "rel_type": "m.annotation", "key": r.GetText()}
		re := event.Event{RoomID: evt.RoomID, ID: id.EventID(rid), Sender: id.UserID(actorMX), Timestamp: stamp, Type: event.EventReaction, Content: event.Content{Raw: map[string]any{"m.relates_to": rel}}}
		s.Step = "history reaction-mapping"
		if _, err = tx.ExecContext(s.Context, `INSERT INTO reaction(bridge_id,message_id,message_part_id,sender_id,sender_mxid,emoji_id,room_id,room_receiver,mxid,timestamp,emoji,metadata) VALUES('',?,'',?,?,'',?,?,?,?,?,'{}')`, m.id, actorID, actorMX, m.jid, m.receiver, rid, time.UnixMilli(stamp).UnixNano(), r.GetText()); err != nil {
			return err
		}
		if err = s.enqueue(&re); err != nil {
			return err
		}
	}
	return nil
}

func (s *session) content(e *events.Message, meta *waid.MessageMetadata, protected bool) (map[string]any, *waE2E.ContextInfo, error) {
	m := e.Message
	kind, body := "m.text", m.GetConversation()
	var info *waE2E.ContextInfo
	var media msgconv.MediaMessage
	switch {
	case m.GetExtendedTextMessage() != nil:
		x := m.GetExtendedTextMessage()
		body, info = x.GetText(), x.GetContextInfo()
		protected = protected || x.GetViewOnce()
	case m.GetLocationMessage() != nil:
		x := m.GetLocationMessage()
		body, info = strings.TrimSpace(fmt.Sprintf("%s %s %.6f, %.6f", x.GetName(), x.GetAddress(), x.GetDegreesLatitude(), x.GetDegreesLongitude())), x.GetContextInfo()
	case m.GetContactMessage() != nil:
		x := m.GetContactMessage()
		body, info = strings.TrimSpace(x.GetDisplayName()+"\n"+x.GetVcard()), x.GetContextInfo()
	case m.GetImageMessage() != nil:
		x := m.GetImageMessage()
		kind, body, media = "m.image", x.GetCaption(), x
		protected = protected || x.GetViewOnce()
	case m.GetInteractiveMessage() != nil:
		x := m.GetInteractiveMessage()
		body, info = strings.TrimSpace(strings.Join([]string{x.GetHeader().GetTitle(), x.GetHeader().GetSubtitle(), x.GetBody().GetText(), x.GetFooter().GetText()}, "\n")), x.GetContextInfo()
	case m.GetPtvMessage() != nil:
		x := m.GetPtvMessage()
		kind, body, media = "m.video", x.GetCaption(), x
		protected = protected || x.GetViewOnce()
	case m.GetVideoMessage() != nil:
		x := m.GetVideoMessage()
		kind, body, media = "m.video", x.GetCaption(), x
		protected = protected || x.GetViewOnce()
	case m.GetAudioMessage() != nil:
		x := m.GetAudioMessage()
		kind, media = "m.audio", x
		protected = protected || x.GetViewOnce()
	case m.GetDocumentMessage() != nil:
		x := m.GetDocumentMessage()
		kind, body, media = "m.file", x.GetCaption(), x
	case m.GetStickerMessage() != nil:
		kind, media = "m.image", m.GetStickerMessage()
	}
	if media != nil {
		info = media.GetContextInfo()
	}
	if protected || e.IsViewOnce || e.IsEphemeral || info.GetExpiration() > 0 {
		s.Protected++
		return map[string]any{"msgtype": "m.notice", "body": "Disappearing or view-once message"}, nil, nil
	}
	raw := map[string]any{}
	if media != nil {
		pm := prepareMedia(media, kind, body, m.GetPtvMessage() != nil)
		if uri := s.blobs[string(media.GetFileSHA256())]; uri != "" {
			pm.URL = id.ContentURIString(uri)
			encoded, err := json.Marshal(pm.MessageEventContent)
			if err != nil {
				return nil, nil, err
			}
			if err = json.Unmarshal(encoded, &raw); err != nil {
				return nil, nil, err
			}
			return raw, info, nil
		} else {
			failed, err := json.Marshal(pm)
			if err != nil {
				return nil, nil, err
			}
			meta.Error = waid.MsgErrMediaNotFound
			meta.FailedMediaMeta = failed
			s.RemoteMedia++
			kind = "m.notice"
			if m.GetDocumentMessage() != nil {
				body = strings.TrimSpace(pm.FileName + "\n" + body)
			}
			body = strings.TrimSpace(body + " [" + pm.TypeDescription + " unavailable offline]")
		}
	} else if body == "" {
		s.Unsupported++
		if s.UnsupportedFields == nil {
			s.UnsupportedFields = map[string]int{}
		}
		m.ProtoReflect().Range(func(fd protoreflect.FieldDescriptor, _ protoreflect.Value) bool {
			s.UnsupportedFields[string(fd.Name())]++
			return true
		})
		kind = "m.notice"
		body = "WhatsApp message unavailable offline"
	}
	raw["msgtype"] = kind
	raw["body"] = body
	return raw, info, nil
}
