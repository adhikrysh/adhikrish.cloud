-- A deletion keeps its revision so an offline device cannot recreate stale notes.
CREATE TABLE library_items (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision > 0),
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  snapshot TEXT,
  CHECK ((snapshot IS NULL) = deleted)
);
