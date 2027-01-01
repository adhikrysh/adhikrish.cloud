CREATE TABLE sessions (
  site TEXT NOT NULL,
  profile TEXT NOT NULL,
  revision TEXT NOT NULL,
  state BLOB,
  updated INTEGER NOT NULL,
  expires INTEGER,
  PRIMARY KEY(site,profile)
) WITHOUT ROWID;
CREATE INDEX cleanup ON sessions(expires);
CREATE TABLE approvals (
  site TEXT NOT NULL,
  profile TEXT NOT NULL,
  PRIMARY KEY(site,profile)
) WITHOUT ROWID;
