# recommendations

recommendations of any kind: one row per thing, for its whole life.

- a new one: `title`, `kind` (book, movie, show, podcast, article), `creator` (author, director, host), `status: next`, `recommended_by` (who or where it came from).
- starting, finishing or dropping it is a PATCH of `status` (on it, finished, dropped) on the same row.
- search first (`GET /api/recommendations?q=<title>`) so nothing is added twice.
- no dates and no notes: his thoughts on it go in his second brain.

## library

books and movies appear in Library. when adding a book, set `link` to an
authorized direct HTTPS URL ending in `.pdf` if available. the worker
tries to save it to private storage on the agent write, including a later
PATCH of the link. use the original title even if no link is available.
a missing or unsupported file shows as “needs PDF”. a successful row
write does not guarantee a completed download. movies can use a direct
HTTPS video link. keep credentials and private access tokens out of links.
