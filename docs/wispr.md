# how do meetings reach Brain?

the [scheduled worker](../private/snrintern/src/wispr.ts) copies finalized,
readable Wispr meetings into D1. no laptop, Drive mount or public sync URL
is involved. calendar events in the meetings table are separate.

```text
Cloudflare timer every five minutes
  └─► D1 lease when the daily scan is due
       └─► Wispr over HTTPS with OAuth
            └─► Brain note and source mapping in one D1 batch
                 └─► read back the saved text
                      └─► authenticated uptime heartbeat
```

the [migration](../private/snrintern/migrations/0007_wispr.sql) keeps a
source ID, modification time, Brain note ID and last written revision.
the scanner looks back 31 days. it skips locked or unfinished meetings
and identical revisions. a new meeting becomes a work note. a changed
record updates its previous copy unless someone edited or archived it.
in that case a separate note keeps the manual version intact.
nothing is deleted when Wispr stops returning a meeting.

one changed meeting per invocation keeps requests bounded. the worker
continues through pages before reporting completion. a failed check
holds the lease for 15 minutes. the next successful scan is due in a day.
the [monitor](uptime-probes.md) emails the owner after 36 hours of silence.

## operations

the rotating OAuth session is sealed with AES-GCM. only the Worker has
the runtime key. the heartbeat secret comes from 1Password through CI.
never paste tokens into a command line, log, chat or commit. protect
backups of D1 like the original records.

inspect only completed, due and failure in wispr_sync. timestamps are
milliseconds since epoch. a missing singleton disables the job. for
authorization failures, verify the Worker key and renew the Wispr grant
if needed. seed a new session using a fresh 32-byte Worker key, a random
12-byte nonce and the OAuth client ID, refresh token, access token and
expiry in milliseconds as JSON. store base64 nonce, a period and base64
ciphertext with its tag. replace the session only while the job is idle.
never reuse a nonce. preserve wispr_notes during recovery.

for copy failures check the source, size and revision before retrying.
a missing page, an oversized note or a failed verification must not
produce a success report. for heartbeat failures check the matching
secret on both Workers. verify the next completed timestamp and alert
recovery. never backdate a report to clear an alert.
