# messages

```text
WhatsApp                       Telegram cloud chats
  ↕ CONNECT proxy                ↕ MTProto
whatsmeow                      gotd
  ↕ Go                           ↕ Go
mautrix-whatsapp               mautrix-telegram
  └─────────── Go ───────────────┘
bridgev2                       one process per network
  ├─► bridge.db                separate sessions and ID mappings
  ↕ MatrixConnector + MatrixAPI (Go interfaces)
our adapter
  ├─► store.db + media/        local timeline, search, files
  ↕ HTTP over a private Unix socket
Node gateway                   checks Cloudflare Access signatures
  ├─► subscriptions.db         SQLite device and delivery records
  ├─► browser push service     encrypted HTTPS Web Push → /sw.js
  ↕ HTTPS via nginx and Cloudflare Tunnel
browser                        static files from Cloudflare
```

## API

| browser | gateway behavior |
|---|---|
| `/chats`, `/events` | one `/sync` cursor per account, one browser event stream |
| `/messages`, `/context`, `/search` | chronological pages, neighbors, SQLite full-text matches |
| `/browse` | [filtered history](adapter/queries.go) by chat, sender, date, words and type |
| `/personal` | [drafts, private chat and message pins, bookmarks](adapter/personal.go) |
| `/resolve`, `/start` | [look up a recipient on one account](adapter/newchat.go), then open a DM with its two-minute preview token |
| `/send`, `/edit`, `/react`, `/delete` | an operation with a unique transaction ID |
| `/upload`, `/media` | local bytes, including range requests for playback |
| `/privacy`, `/presence` | read-only WhatsApp settings and short-lived direct chat presence |
| `/readers` | participants and first confirmed read times for one group message |
| `/push/{key,subscribe,unsubscribe,view,test,resolve}` | owner-only POSTs for device setup, foreground state and notification taps |
| `/health` | connector status and database access |

[call cards](client.ts) use only structured voice and video events from the
[gateway](matrix.ts). a call start gives no outcome or duration. plain text
stays text. the inbox reuses unchanged rows in the current tab.

[priority](ui.ts) includes every unarchived direct chat and groups with
an unread personal tag. exclude broadcast channels. pins only sort. [the adapter](adapter/sync.go) checks
the latest edit and the owner's aliases. bridgev2 adds a reply's author to
the mentions list, so replies also need an explicit mention link. tapping
a priority group jumps to its newest unread tag without marking it read.

the [desktop overview](client.ts) shows up to three unread chats per section.
all and unread also surface replies and filter recent DMs for automated alerts.
the [history viewport](inbox.css) starts at the header divider on desktop
and mobile. keep spacing inside the scrolling area.
a double-click on an inbox row opens read, pin and archive actions. on phones
swipe left to pin or unpin and right to archive or restore. tap undo to reverse an archive change.

the [gateway](matrix.ts) distinguishes media recovery from user edits.
only explicit sticker metadata restores a sticker from a failed download.
an image alone cannot identify one.

background inbox updates can reuse [contact names and pins](sync.ts) for
30 seconds. opening, resuming, searching and manual refresh check immediately.
[session timings](connection.ts) split inbox time into gateway processing,
waiting for headers outside the gateway, and transfer plus decoding. these
cannot isolate the tunnel from the rest of the network.

## data

[bridge.db](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/database/upgrades/00-latest.sql)
belongs to upstream. A portal maps a network chat and account to a room.
A message maps the remote ID and part to a local event ID.

[store.db](adapter/schema.sql) belongs to us. Each connector process has its
own directory. Events keep the original payload and index the room, sender,
time and relationships. Messages, edits, reactions and participants are SQL
views. Read positions, tags, pending sends and media have separate tables.
History sorts by timestamp then local sequence. A late import changes the
timeline without pretending an old message just arrived.

[remote_reads](adapter/reads.go) stores the earliest explicit WhatsApp read
per outbound event and participant. [match](adapter/cmd/whatsapp/reads.go)
by account, chat, sender and message ID. the third sync cursor carries read
changes without rebuilding rooms. [presence](adapter/cmd/whatsapp/presence.go)
expires in memory. an empty result means unknown.

[Telegram DMs](adapter/telegram.go) track how far the other person has read
by native message ID. [the index](adapter/telegram.sql) applies that position
to outgoing messages, including late history. startup recovers only receipts
that match the peer, room and account. no read time is inferred. the same
read updates drive both networks’ ticks independently of our own unread state.

[sender revokes](adapter/intent.go) flag previously received incoming text.
show its latest valid edit in dark red. keep normal redaction for media,
expiring messages, owner deletions and unverified actors. this cannot recover
text already erased.

the [gateway](matrix.ts) shows a waiting clock only for a local send with a
transaction ID. WhatsApp history and linked device messages start as sent.
the [adapter](adapter/queries.go) preserves that ID when attaching reactions,
edits and status reports. explicit failure and delivery reports take priority.

[personal state](adapter/schema.sql) lives in the connector’s store and its
backups. draft text and reply IDs survive a restart. unsent files and the
[send queue](composer.ts) live in the tab. deleting a message removes its
bookmark and any draft reference. local pin choices override imported pins.
match the outgoing bubble to its owner transaction ID when history arrives
first, or the confirmed message ID when the send returns first. a stale
page must not turn delivery checks back into a clock.
after ten seconds the user can dismiss the placeholder without resending.
show the inbox text or load its sticker or small photo alongside history.
rapid reopens share a pending page until the chat, target or sync changes.
skip this preview on jumps to a specific message or unread marker.
history replaces the preview. [the browser](client.ts) keeps up to eight recent
timelines in memory. it mounts a moving window of 160 messages plus album
edges and restores the visible row before fetching another page.
“pin for me” stores message IDs per room across devices. it never changes
the network’s pins. tap the banner to jump and cycle through pins.

on phones tap the clip for photos and videos. hold for the [attachment menu](composer.ts).
[the symbol picker](symbols.ts) uses emoji and media already loaded in the
current chat. it sends static stickers and GIFs without third-party searches.
selection formatting keeps a plain-text fallback. formatting on unsent drafts
stays in memory. pending files stay with the original draft. hold a bubble for actions including copy.

in-app alerts default to priority. the authenticated [event stream](sync.ts)
includes the chat ID, priority and preview. later chatter does not inherit
a tag’s priority. visible tabs skip priority banners when push is active.
refresh the inbox on changes. reload the open timeline only for its own
changes or catch-up. reconnect after three seconds.

the header shows account and live stream status. tap it for latency and request errors.
filter loaded chat names immediately while server results arrive.
[search](browse.ts) highlights message text only. it uses local dates, including the first midnight and excluding
midnight after the last date. pass the returned cursor with the same filters
and direction. [the viewer](viewer.ts) and [voice player](audio.ts) can seek
outside the loaded page. reuse nearby photo listings while viewing. look
up the next voice note during playback and fetch audio when it starts. [photo groups](albums.ts) are visual only. the bridge
supplies no album ID, so each photo retains its own actions and timestamp.

[reactions](operations.ts) count the owner and peer once each in direct
chats. groups keep separate sender IDs. the [adapter](adapter/http.go) waits
up to 15 seconds for the bridge to confirm each operation. the bridge acknowledges
duplicates without assigning a new ID. the [store](adapter/store.go) keeps
only mapped reactions and hides older unmapped local duplicates with two
success reports at startup. this sends nothing to WhatsApp.

[video notes](media.ts) use a round
player when a square frame has a dark circular mask and visible content
inside the edge. the bridge omits the original flag. ambiguous clips retain
standard controls.

### photos and contacts

[photo drafts](composer.ts) use tab-local object URLs. The selected image stays
visible during upload and while its sent copy loads. The message ID links the
two. Closing the chat releases previews. A failed [photo download](media.ts)
keeps its frame and offers retry or download without resending the message.

[add to contacts](actions.ts) opens from a conversation header or a group
participant. A phone-number WhatsApp ID can prefill the number. A linked ID
cannot. The browser hands a vCard to the device through sharing or download.
The user confirms the import in Contacts. This does not write to the bridge
or change the gateway's read-only contact source.

### group identity

[the timeline](client.ts) groups incoming bubbles by sender ID, splitting
at day and unread boundaries and after ten minutes. [portraits](speakers.ts)
stay beside the visible part of a run. the number after a shared name
distinguishes people in the loaded history. tap a name or photo to filter
the chat by that sender.

[history queries](adapter/queries.go) include current local profile metadata
and a single level of same-room reply context. reply text is capped at 240
characters. the [gateway](matrix.ts) checks the original visible group
message and photo version before serving local image bytes. removed or
unavailable photos fall back to initials. the adapter serves the original
profile file at display size. it does not fetch external photos.

### gestures and navigation

[mobile.css](mobile.css) styles desktop and phone and adapts the bubble paths and spacing from
[Telegram Web A](https://github.com/Ajaxy/telegram-tt/tree/5ccf8da8192c3013ef64609d4624dc94b33a3c6a/src/components/middle/message).
[audio.ts](audio.ts) adapts its [waveform smoothing](https://github.com/Ajaxy/telegram-tt/blob/5ccf8da8192c3013ef64609d4624dc94b33a3c6a/src/util/waveform.ts)
for decoded samples. see [GPLv3](LICENSE-Web-A). both networks keep the same
gateway, send queue and read rules. [connection.ts](connection.ts) keeps
reconnects muted. offline and inbox failures still show in red.

Web A adaptations at the revision above include the scrolling window and
pane motion in [client.ts](client.ts) clipped to the window by [inbox.css](inbox.css), pin indicator, menu positioning and
swipe handling in [actions.ts](actions.ts), thumbnail geometry in
[viewer.ts](viewer.ts), and grid corners and dropped files in [symbols.ts](symbols.ts).

tap a quoted reply in the conversation or composer to jump to its original.
[return](client.ts) keeps ten reading positions. swipe left on a writable
message to reply. on an inbox row swipe right to archive or restore, left
to pin or unpin. [release](actions.ts) past the highlighted threshold
to commit. archive and restore offer undo for six seconds after confirmation.

[drag a photo](viewer.ts) sideways to browse or vertically to dismiss.
[hold the microphone](composer.ts) and release for a preview, slide left to
discard or up to lock. tap also starts hands-free recording. pause and resume
depend on browser support. sending always takes a separate action.

## trace one reply

1. Matthew sends “hello”. [whatsmeow](https://github.com/tulir/whatsmeow)
   decrypts it. [mautrix-whatsapp](https://github.com/mautrix/whatsapp/blob/5175488/pkg/connector/handlewhatsapp.go#L450)
   calls `QueueRemoteEvent`. [bridgev2](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/portal.go#L3142)
   finds Matthew's room and calls our [SendMessage](adapter/intent.go).
2. Our [store](adapter/store.go) saves event $A with content
   `{"msgtype":"m.text","body":"hello"}`. The bridge saves the mapping
   between $A and WhatsApp's ID. The gateway sees the changed room.
3. You reply “hey”. The browser references $A. Our [socket handler](adapter/http.go)
   records $B as pending and calls `QueueMatrixEvent`. The bridge uses $A
   to find the WhatsApp ID to quote. [The connector sends it](https://github.com/mautrix/whatsapp/blob/5175488/pkg/connector/handlematrix.go#L139).
4. Success advances the local read marker through $B, even after closing the
   tab. A later message stays unread. Opening a chat and failed sends leave
   the marker alone. [implicit reads](adapter/runner/run.go) are disabled.
   after confirmation, [request a WhatsApp read](adapter/reads.go) through
   the last incoming message at submission. skip unknown privacy or ambiguous
   targets. phone sync is best effort. other clients control their own reads.
   never replay an uncertain send automatically.
   Telegram receives the exact incoming ID after confirmation. its connector
   also clears the chat or topic’s mention and reaction badges.

the adapter returns success only after storing the bridge confirmation.
on timeout or lost response, manual retry reuses the transaction ID and
waits for that same send. a recorded failure returns `409 SEND_FAILED`.
manual retry then uses a new ID. check the original app before retrying.
[send diagnostics](connection.ts) match live failures by message ID even
when they arrive before the send response. failed edits keep the editor open and failed deletions leave the original
visible. batch delete and forwarding skip previously confirmed items.

[forwarding](actions.ts) sends new copies after recipient review. a separate
transaction ID per message and recipient lets a manual retry skip confirmed
copies. check the destination before retrying after a lost acknowledgement.
closing the sheet stops remaining copies. a send already in flight may finish.

## priority notifications

on iPhone use Safari → Share → Add to Home Screen. launch the installed app,
sign in and tap Allow priority notifications → Allow if prompted. under
Accounts → Priority notifications, tap Test notification and lock the phone. the gateway queues one probe for 12 seconds
later. check notification permissions and Focus if it stays silent.

[the gateway](server.ts) starts sync at boot. [push](push.ts) selects the
latest eligible DM or personal tag per sync. skip muted, archived, stale and
currently viewed chats. the foreground signal expires after 65 seconds.
priority is the default. [the client](notifications.ts) enrolls permitted devices
unless explicitly disabled. [the worker](service-worker.ts) displays the sender,
group and preview from encrypted push. the provider sees timing. the lock
screen may show content. only an opaque reference goes into the tap URL.
tapping resolves the reference after Access login without marking read.

keep the signing pair in the private gateway environment. the backed-up
`inbox/push/subscriptions.db` holds device endpoints, keys and deduplicated
tap targets for up to a day. disable removes the subscription and its targets.
[delivery tests](test/push.ts) and [closed-page tests](test/push-browser.ts)
use synthetic providers. verify a real device separately.

## operate

- on resume the [browser](../resume.ts) checks `/version.txt` for a newer
  workflow run. drafts, uploads, recording and pending sends defer reload.
  the check stores no content. a fresh launch loads the current build.

- update the adapter and gateway before the browser. the first start creates
  the history index. check [gateway tests](test/adapter.ts) for restart,
  redaction and room isolation. [browser modules](modules.ts) determine both
  the built assets and the worker routes.
- [viewer tests](test/viewer.ts) check touch, mouse, keyboard and continuous
  audio. [search tests](test/browse.ts) cover daylight saving and returning to
  a reading position. [send tests](test/sending.ts) interrupt a batch and retry.

- fresh launches open priority. [inbox tests](test/inbox.ts) check the initial filter and switching to all.
- [mobile checks](test/mobile.ts) simulate keyboard movement in WebKit and Chromium.
  verify on iPhone that the composer stays just above the keyboard toolbar, older
  messages load without a jump and single photos show their full frame.

- one login per connector. [the gateway](matrix.ts) routes by verified
  room ID, including the upload’s `X-Chat` header. never run two copies
  of one session. [Telegram](adapter/cmd/telegram/login.go) uses separate
  SQLite files and media under `inbox/telegram` in the existing backup.
- after a full release, use `configure-telegram` then `link-telegram`
  with the same arguments below. the first reads `api_id` and `api_hash`
  from `Messages Telegram` in the codex vault. the second needs a private
  terminal for the QR and optional password. never log either. rerunning
  after login reuses the session if gateway activation failed.
- [Telegram settings](../infra/scripts/messages-telegram.ts) request 50
  messages initially per chat and 500 on catch-up. scrollback searches
  local history. secret chats stay on their original device. presence
  and per-reader details are WhatsApp only.
- from the repo root, run `bash private/infra/scripts/messages-release.sh stage <user@node> <relative-dir> <sha>`
  over Tailscale. use `stage-gateway` for gateway-only changes. it verifies
  unchanged adapter and contacts sources, prepares the private push mount and
  signing keys, then tests the schema offline. use the same arguments with `activate`, then `check`.
  gateway-only activation backs up before and after, recreating only Node.
  full [stage](../infra/scripts/messages-release.sh) tests a private database copy,
  builds the image and installs the gateway. activation briefly stops the
  active logins, verifies a local snapshot, then switches and probes. keep
  `.releases/<sha>/previous` private. activation failure reverts code.
- verify connectivity, history, media and one login per connector before merging to main
  for [browser deployment](../../.github/workflows/messages.yml). if needed,
  revert the browser commit and use `rollback` with the activated sha.
  it preserves newer data. use only for backward-compatible schema changes.
- benchmark 50 rows from 50,000 synthetic messages over the private socket
  in `adapter/` with `go test -tags 'fts5 goolm' -run '^$' -bench BenchmarkHistory -benchtime=200x ./cmd/testgateway`.
- Run `npm run check && npm test && npm run build` here. In `adapter/` run
  `go test -tags 'fts5 goolm' ./...`. [The round trip](adapter/runner/roundtrip_test.go)
  substitutes the network so tests cannot message real contacts.
- [Offline import](adapter/migration/import.go) reads snapshots into a new
  directory, reconciles verified aliases and checks every bridge mapping.
  Preserve originals. Files absent from the snapshot may remain unavailable.
- [Attachment recovery](adapter/cmd/whatsapp/recovery.go) checks at login
  and every five minutes. It tries identical local bytes, then WhatsApp,
  then a phone re-upload through the same login. A missing phone copy
  stays eligible for local matching. Keys stay in the bridge database.
  `media_recovery` tracks attempts. Verify playback through `/attachment`.
  Read the last 16 transfer errors with
  `docker compose exec whatsapp sh -c 'cat /tmp/media-diagnostics-*/status'`.
  Only stage and category survive, in memory until restart. For a confirmed
  transfer failure, `MEDIA_RETRY_ONCE` takes comma-separated SHA-256 hex
  digests of `event_id:attempts` without a newline. A request consumes its
  token. Phone refusals and unanswered requests remain excluded.
- Backups include linked-device keys.
  Test with messages-backup-test.sh.
  Restore both databases and media together with the service stopped.
  Local disk is readable. Cloudflare handles browser traffic. No Beeper
  Cloud account or Matrix homeserver is required for this path.
