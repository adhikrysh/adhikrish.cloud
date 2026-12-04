-- His meetings, read from his own calendars through their private links (src/meetings.ts). Only that file writes here.
-- Every occurrence is a row, from a month back to half a year on; older ones stay as they were last read.
CREATE TABLE meetings (
  calendar TEXT NOT NULL,         -- which link it came from: a name in the CALENDARS secret
  start TEXT NOT NULL,            -- an instant, 2026-11-18T17:30Z, or a date when it's all day
  end TEXT NOT NULL,              -- the same; all day, the day after its last
  title TEXT NOT NULL,
  place TEXT NOT NULL,            -- '' when it has none
  PRIMARY KEY (calendar, start, end, title, place)
) WITHOUT ROWID;
CREATE INDEX meetings_start ON meetings (start);

CREATE TABLE calendars (
  name TEXT PRIMARY KEY,
  tried_at TEXT NOT NULL,         -- when its link was last asked
  read_at TEXT,                   -- when it last answered with a calendar
  problem TEXT,                   -- why the last try failed, or null
  mark TEXT                       -- a hash of what it said then: the same again means nothing to work out
);
