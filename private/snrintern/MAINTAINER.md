# senior intern

```text
browser ── HTTPS /library ──► worker ── D1 ──► recommendations
   ├─► file picker ── Blob ranges ──► PDF.js parser worker
   ├─► pointer events ── canvas ──► ink in page coordinates
   └─► IndexedDB ──► originals, marks, last view and bookmarks
```

## daily tasks

[the board](src/day/board.tsx) shows only completed tasks in done.
rescheduling still retains the old day's record with status `dropped`.
the [task sheet](src/day/sheet.tsx) asks before permanently removing
a daily task and its notes. [the store](src/day/store.ts) queues
`DELETE /api/daily/<id>` behind edits and restores the card on failure.
check the linked goal and cancellation cases in [the planner test](test/day.ts).

## library

[the tab](src/page.ts) occupies the saved position of recommendations.
the existing API and record URLs stay intact. [the shelf](src/library/main.ts)
reads book and movie recommendations when those filters open. the standalone
preview has no connection to the personal API.

[the local store](src/library/store.ts) keeps each original as a blob,
each document's position and bookmarks as one item, and each editable
stroke or text entry separately. access is per browser profile and origin.
clearing website data can destroy the only copy. the local library does
not upload anything to brain or sync between devices.

[the renderer](src/library/pages.ts) limits bitmaps to visible sheets and
their neighbors. each page is 720 logical units wide. the input and paint
paths use the same camera transform. PDFs load the parser on demand.
[the service worker](src/library/offline-worker.ts) caches the generic
shell, versioned scripts and PDF resources as used. it falls back to that
shell on network failure. it never caches signed-in HTML or API results.

## checks and recovery

- run `npm ci`, then `npm run library` for the loopback preview at
  `http://127.0.0.1:4175/library`. keep the origin and browser profile stable.
- use a regular browser window. if a write fails, keep the tab open and
  check free space. keep original files outside the app. an offline page
  may need a font or decoder that has not yet been cached.
- run `npm run check` and `bun test`. [the reader test](test/library.ts)
  writes screenshots and local timings under `test/artifacts/library`.
  compare on real hardware before relying on Pencil latency or palm rejection.
- after a PDF.js upgrade, keep the static asset directory and worker URLs
  in step with the package version. verify a reload with the network off.
- for other services see the [repository map](../../AGENTS.md) and
  [access guide](../../docs/access.md).
