package migration

import (
	"encoding/json"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
	"strings"

	"go.mau.fi/mautrix-whatsapp/pkg/msgconv"
	"go.mau.fi/util/exmime"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"maunium.net/go/mautrix/event"
)

// Only called after rejecting expiring and view-once content. The full
// PreparedMedia belongs in bridge.db. Only the embedded event content may
// reach the timeline, even when an identical file already exists locally.
func prepareMedia(media msgconv.MediaMessage, kind, caption string, ptv bool) *msgconv.PreparedMedia {
	label := strings.TrimPrefix(kind, "m.")
	info := &event.FileInfo{MimeType: media.GetMimetype(), Size: int(media.GetFileLength())}
	data := &msgconv.PreparedMedia{
		Type: event.EventMessage, TypeDescription: label,
		MessageEventContent: &event.MessageEventContent{MsgType: event.MessageType(kind), Body: caption, Info: info},
		MentionedJID:        media.GetContextInfo().GetMentionedJID(),
		FailedKeys: &msgconv.FailedMediaKeys{
			Key: media.GetMediaKey(), Length: media.GetFileLength(), Type: whatsmeow.GetMediaType(media),
			SHA256: media.GetFileSHA256(), EncSHA256: media.GetFileEncSHA256(),
			MimeType: media.GetMimetype(), DirectPath: media.GetDirectPath(),
		},
	}
	if m, ok := media.(msgconv.MediaMessageWithDuration); ok {
		info.Duration = int(m.GetSeconds()) * 1000
	}
	if m, ok := media.(msgconv.MediaMessageWithDimensions); ok {
		info.Width = int(m.GetWidth())
		info.Height = int(m.GetHeight())
	}
	switch m := media.(type) {
	case *waE2E.DocumentMessage:
		data.FileName = m.GetFileName()
	case *waE2E.StickerMessage:
		data.Type = event.EventSticker
		data.TypeDescription = "sticker"
	case *waE2E.VideoMessage:
		info.MauGIF = m.GetGifPlayback()
		if ptv {
			data.TypeDescription = "video message"
		}
	case *waE2E.AudioMessage:
		audio := &event.MSC1767Audio{Duration: info.Duration}
		for _, sample := range m.GetWaveform() {
			audio.Waveform = append(audio.Waveform, int(sample))
		}
		data.MSC1767Audio = audio
		if m.GetPTT() {
			data.MSC3245Voice = &event.MSC3245Voice{}
			data.FileName = "Voice message" + exmime.ExtensionFromMimetype(info.MimeType)
		}
	}
	data.FillFileName()
	if data.Body == "" {
		data.Body = data.FileName
	}
	if data.Body == "" {
		data.Body = data.TypeDescription
	}
	return data
}

// HistoricalMedia reuses the migration's privacy checks and caption/voice
// conversion for older snapshots whose private metadata omitted DirectPath.
func HistoricalMedia(raw []byte) (*msgconv.PreparedMedia, error) {
	var wire waHistorySync.HistorySyncMsg
	if err := proto.Unmarshal(raw, &wire); err != nil {
		return nil, err
	}
	web := wire.GetMessage()
	e := (&events.Message{RawMessage: web.GetMessage()}).UnwrapRaw()
	// Match whatsmeow.ParseWebMessage, which unwraps protocol edits
	// after UnwrapRaw. Preserve any restrictions on the outer message.
	if edit := e.Message.GetProtocolMessage(); edit.GetType() == waE2E.ProtocolMessage_MESSAGE_EDIT {
		e.Message = edit.GetEditedMessage()
	}
	s := session{Report: &Report{}}
	var meta waid.MessageMetadata
	_, _, err := s.content(e, &meta, web.GetEphemeralStartTimestamp() > 0 || web.GetEphemeralDuration() > 0 || web.GetEphemeralExpirationTimestamp() != 0)
	if err != nil || len(meta.FailedMediaMeta) == 0 {
		return nil, err
	}
	var pm msgconv.PreparedMedia
	err = json.Unmarshal(meta.FailedMediaMeta, &pm)
	return &pm, err
}
