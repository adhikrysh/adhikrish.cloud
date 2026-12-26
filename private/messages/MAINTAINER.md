# messages

```text
WhatsApp <---- WhatsApp protocol over TLS ----> mautrix-whatsapp
                                                   | SQLite
                                                   +--> bridge.db
                                                   |
                                      Matrix HTTP  | both ways
                                                   v
                                               Synapse
                                                   | SQLite + files
                                                   +--> events, media
                                                   |
                                         Matrix HTTP /sync, /send
                                                   |
browser -- HTTPS --> Cloudflare Access              |
                        |                          |
                        +-- static GET --> Worker  |
                        |                          |
                        +-- tunnel --> nginx       |
                                        | HTTP     |
                                        v          v
                                      our Node gateway
                                        | Unix socket
                                        v
                                      contacts helper
                                        | read-only SQLite
                                        v
                                      bridge.db
```

[whatsmeow](https://github.com/tulir/whatsmeow) handles the linked device.
[mautrix](https://github.com/mautrix/whatsapp/tree/5175488) translates chats.
[Synapse](https://github.com/element-hq/synapse) stores Matrix events.
we wrote the [browser](client.ts), [gateway](server.ts) and [contact lookup](../infra/scripts/messages-contacts.ts).

## API

the gateway checks the signed Access token. the browser never gets Matrix credentials.

| browser request | gateway action |
|---|---|
| `POST /chats`, `/messages` | list joined chats, then page through one room |
| `POST /search`, `/context` | keyword search in Synapse, then load surrounding events |
| `POST /send` | write a Matrix event. [bridge status](operations.ts) confirms send and delivery separately |
| `GET /events` | server-sent events tell tabs to refresh |
| `POST /upload`, `GET /media` | upload up to 16 MiB or stream an attachment |
| `GET /health` | checks Matrix sync and WhatsApp connection. says nothing about history coverage |

[call cards](client.ts) use only structured voice and video events from the
[gateway](matrix.ts). a call start gives no outcome or duration. plain text
stays text. the inbox reuses unchanged rows in the current tab.
when `/chats` returns `serverReadMarkers: true`, the gateway handles
confirmed replies and the browser skips the duplicate read update.

priority keeps pinned groups and groups with unread personal mentions or
replies to the owner. archive wins. the adapter supplies `directed` from
unread history so later messages cannot bury a mention. room-wide tags
and plain text do not count. see [the filter](ui.ts).

background inbox updates can reuse [contact names and pins](sync.ts) for
30 seconds. opening, resuming, searching and manual refresh check immediately.
[session timings](connection.ts) split inbox time into gateway processing,
waiting for headers outside the gateway, and transfer plus decoding. these
cannot isolate the tunnel from the rest of the network.

pull down at the top of the inbox for a fresh request. [the client](client.ts)
waits for scrolling to stop and anchors the visible row during updates.
after reconnect it waits for the inbox and current conversation to catch up.
for a keyboard gap, focus the composer for two seconds, dismiss the keyboard,
then open connection details → session details → copy keyboard measurements.
only layout numbers and display mode stay in the tab.

## data model

```text
bridge.db                         homeserver.db
portal.id       WhatsApp chat
portal.mxid --------------------> rooms.room_id
message.room_id = portal.id           |
message.mxid -------------------> events.event_id
                                      +--> event_json    body
                                      +--> event_search  index
```

match the bridge and receiver too. media bytes live in `media_store/`.
the [upstream schema](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/database/upgrades/00-latest.sql) owns these mappings.

## read state

search is the only toolbar action. tap the name for manual read and archive
controls. [the sending tab](connection.ts) advances the read marker through
the reply when WhatsApp confirms it. opening, scrolling and local acceptance
leave unread alone. closing the tab before confirmation can miss that update.

## when the inbox looks wrong

- **duplicate chats**. [sync](sync.ts) keys chats by Matrix room. compare
  `whatsapp_history_sync_conversation.history_chat_jid`, the current
  `whatsmeow_lid_map` and original message IDs. two rooms can share a phone
  history. the unnamed one may hold most of it. keep both until verified.
- **missing history**. check staged rows in `whatsapp_history_sync_message`,
  then message mappings, then room membership. [late batches](https://github.com/mautrix/whatsapp/blob/5175488/pkg/connector/wadb/conversation.go#L101)
  can miss the initial import. forced catch-up can [clear staged rows](https://github.com/mautrix/whatsapp/blob/5175488/pkg/connector/backfill.go#L784).
  preserve them before experimenting. faster joins only expose existing events.
- **wrong sender**. after pairing, verify owner aliases (`../infra/scripts/messages-self.ts`) and rerun the gateway script (`../infra/scripts/messages-gateway.sh`) if stale.

## deployment

[GitHub Actions](../../.github/workflows/messages.yml) tests and deploys the browser files on a push to main or a manual run on main. It loads the Cloudflare token from the CI vault after tests and build. Use GitHub Actions for releases. Never use a personal 1Password session for deployment.

The ThinkPad runs the gateway separately. Roll out any required gateway changes before shipping a browser that depends on them. The local operations files below stay on the host or in the infrastructure checkout.

## operations

- fresh launches open priority. [inbox tests](test/inbox.ts) check the initial filter and switching to all.
- [mobile checks](test/mobile.ts) simulate keyboard movement in WebKit.
  verify on iPhone that opening the keyboard keeps your place, older
  messages load without a jump and tapping a cropped photo shows it in full.

initialize (`../infra/scripts/messages-init.sh`) only on a fresh install.
preserve both databases and registrations. pair privately (`../infra/scripts/messages-link.sh`).
WhatsApp encryption ends on the node. local files are readable and Cloudflare
can see browser traffic. snapshots (`../infra/config/messages/backup.ts`) include credentials.

run `npm run check && npm test && npm run build` here and the
[isolated Synapse test](../infra/scripts/messages-test.sh) on Docker.
update the gateway (`../infra/compose/messages-gateway.yml`) before the
[static routes](cloudflare.config.ts). keep API and media on the proxy (`../infra/config/nginx/messages.conf`).
