-- Private state for the scheduled Wispr client. No HTTP routes expose these tables.
CREATE TABLE wispr_sync (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  session TEXT NOT NULL,
  due INTEGER NOT NULL DEFAULT 0,
  cursor TEXT,
  completed INTEGER,
  failure TEXT
);
CREATE TABLE wispr_notes (
  meeting TEXT PRIMARY KEY,
  modified TEXT NOT NULL,
  note INTEGER NOT NULL UNIQUE REFERENCES brain(id),
  revision INTEGER NOT NULL
);
