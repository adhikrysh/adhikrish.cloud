# senior intern

```text
agent ── HTTPS recommendations ──► worker ── HTTPS ──► PDF host
                                    └─► R2 binding ──► private originals
browser ── HTTPS /api/_library ──► worker ── D1 ──► document revisions
   ├─► file picker ── Blob ranges ──► PDF.js parser worker
   ├─► local video or HTTPS stream ──► native video player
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
reads book and movie recommendations on search or when those filters open.
[the catalog](src/library/catalog.ts) pairs each title with its local copy by
record ID. movies use a [native player](src/library/movie.ts) with a
local file or direct HTTPS video URL. playback progress stays in the browser.

[the local store](src/library/store.ts) queues existing notes and books on
first open in each original browser. open that browser before clearing data.
[the sync client](src/library/sync.ts) sends signed-in users’ editable text,
ink, bookmarks and position to [the worker](src/library-sync.ts). each
revision covers one document. stale writes get a conflict and a deletion
keeps its revision. the request limit is 1,800,000 bytes. larger documents
stay local. the standalone preview stays local too. sync is separate from
brain indexing.

[PDF storage](src/library-pdf.ts) needs a private R2 bucket. after account
activation, set the repository variable `LIBRARY_PDF_BUCKET` to its name
and run the snrintern workflow. until then notes sync and PDF files stay
local. the worker saves a supported direct PDF when an agent adds a book
or sets its link. this requires a direct HTTPS response with a known length,
up to 64 MiB. redirects, HTML and mismatched files are rejected.
the signed-in browser fetches the original on first open. check
`GET /api/_library/pdfs` for enabled storage and ready IDs. a title that
needs a PDF accepts a local file. originals are immutable so new editions
need separate IDs.

removing a synced copy from a device clears local storage for that item.
deleting everywhere also removes synced edits and progress. stored PDF
originals remain private. removing a catalog entry marks it dropped.
in edit mode, the [input handler](src/library/input.ts) supports pencils
reported as touch until a pen is detected. two fingers pan and zoom.
read mode keeps single-finger navigation.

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
