CREATE TABLE IF NOT EXISTS aliases(alias TEXT PRIMARY KEY,room TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversations(room TEXT PRIMARY KEY,deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS changes(rev INTEGER PRIMARY KEY AUTOINCREMENT,room TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS events(
 seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, room TEXT NOT NULL REFERENCES conversations(room),
 sender TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, state_key TEXT,
 raw TEXT NOT NULL CHECK(json_valid(raw)), redacted INTEGER NOT NULL DEFAULT 0,
 target TEXT GENERATED ALWAYS AS (coalesce(json_extract(raw,'$.redacts'),json_extract(raw,'$.content.redacts'),json_extract(raw,'$.content."m.relates_to".event_id'))) VIRTUAL,
 relation TEXT GENERATED ALWAYS AS (json_extract(raw,'$.content."m.relates_to".rel_type')) VIRTUAL,
 reply_to TEXT GENERATED ALWAYS AS (json_extract(raw,'$.content."m.relates_to"."m.in_reply_to".event_id')) VIRTUAL
);
CREATE INDEX IF NOT EXISTS timeline ON events(room,ts,seq) WHERE state_key IS NULL;
CREATE INDEX IF NOT EXISTS history_time ON events(ts,seq)
 WHERE state_key IS NULL AND kind IN ('m.room.message','m.sticker') AND redacted=0 AND relation IS NOT 'm.replace';
CREATE INDEX IF NOT EXISTS relations ON events(room,target,kind);
CREATE TABLE IF NOT EXISTS state(room TEXT,kind TEXT,key TEXT,seq INTEGER REFERENCES events(seq),PRIMARY KEY(room,kind,key));
CREATE TABLE IF NOT EXISTS profiles(user TEXT PRIMARY KEY,raw TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS account(room TEXT,kind TEXT,raw TEXT NOT NULL,PRIMARY KEY(room,kind));
CREATE TABLE IF NOT EXISTS receipts(room TEXT,user TEXT,event_id TEXT,ts INTEGER,PRIMARY KEY(room,user));
CREATE TABLE IF NOT EXISTS media(uri TEXT PRIMARY KEY,mime TEXT,size INTEGER);
CREATE TABLE IF NOT EXISTS sends(txn TEXT PRIMARY KEY,room TEXT NOT NULL,event_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL, pending TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(body,tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS index_message AFTER INSERT ON events
WHEN NEW.kind='m.room.message' AND NEW.redacted=0 AND json_type(NEW.raw,'$.content.body')='text'
BEGIN
 INSERT INTO search(rowid,body) VALUES(NEW.seq,json_extract(NEW.raw,'$.content.body'));
END;
CREATE TRIGGER IF NOT EXISTS redact_message AFTER UPDATE OF redacted ON events WHEN NEW.redacted=1
BEGIN
 DELETE FROM search WHERE rowid=NEW.seq;
END;
CREATE VIEW IF NOT EXISTS messages AS
 SELECT seq,id,room,sender,ts,reply_to,CASE WHEN relation='m.thread' THEN target END AS thread,
 json_extract(raw,'$.content.body') AS body,json_extract(raw,'$.content.msgtype') AS type,
 json_extract(raw,'$.content.url') AS attachment
 FROM events WHERE kind='m.room.message' AND relation IS NOT 'm.replace' AND redacted=0;
CREATE VIEW IF NOT EXISTS participants AS
 SELECT state.room,state.key AS user,json_extract(events.raw,'$.content.membership') AS membership
 FROM state JOIN events USING(seq) WHERE state.kind='m.room.member';
CREATE VIEW IF NOT EXISTS reactions AS SELECT room,target,sender,id,json_extract(raw,'$.content."m.relates_to".key') AS emoji
 FROM events WHERE kind='m.reaction' AND redacted=0;
CREATE VIEW IF NOT EXISTS edits AS SELECT room,target,sender,id,ts,json_extract(raw,'$.content."m.new_content"') AS content
 FROM events WHERE relation='m.replace' AND redacted=0;
CREATE TABLE IF NOT EXISTS event_aliases(alias TEXT PRIMARY KEY,event_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_recovery(
 event_id TEXT PRIMARY KEY REFERENCES events(id), status TEXT NOT NULL,
 attempts INTEGER NOT NULL, updated INTEGER NOT NULL
);

-- One owner and one connector login per store. Keep unsent text out of /sync.
CREATE TABLE IF NOT EXISTS drafts(room TEXT PRIMARY KEY REFERENCES conversations(room), text TEXT NOT NULL, reply TEXT REFERENCES events(id));
CREATE TABLE IF NOT EXISTS saved(room TEXT NOT NULL REFERENCES conversations(room), message TEXT PRIMARY KEY REFERENCES events(id));
CREATE INDEX IF NOT EXISTS saved_room ON saved(room);
CREATE TRIGGER IF NOT EXISTS clear_personal_message AFTER UPDATE OF redacted ON events WHEN NEW.redacted=1
BEGIN
 DELETE FROM saved WHERE message=NEW.id;
 UPDATE drafts SET reply=NULL WHERE reply=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS clear_personal_room AFTER UPDATE OF deleted ON conversations WHEN NEW.deleted=1
BEGIN
 DELETE FROM saved WHERE room=NEW.room;
 DELETE FROM drafts WHERE room=NEW.room;
 DELETE FROM account WHERE room=NEW.room AND kind='com.adhikrish.pin';
END;

-- These IDs never become network pin events. Existing databases already
-- have clear_personal_* triggers, so add the new cleanup independently.
CREATE TRIGGER IF NOT EXISTS clear_message_pin AFTER UPDATE OF redacted,raw ON events
WHEN NEW.redacted=1 OR json_extract(NEW.raw,'$.unsigned.sender_deleted')=1
BEGIN
 UPDATE account SET raw=json_set(raw,'$.ids',
   json((SELECT json_group_array(value) FROM json_each(account.raw,'$.ids') WHERE value<>NEW.id)))
 WHERE room=NEW.room AND kind='com.adhikrish.message_pins';
END;
CREATE TRIGGER IF NOT EXISTS clear_room_message_pins AFTER UPDATE OF deleted ON conversations WHEN NEW.deleted=1
BEGIN
 DELETE FROM account WHERE room=NEW.room AND kind='com.adhikrish.message_pins';
END;

-- Explicit remote reads are per message and participant. "receipts" above
-- only tracks a user's position in a room and cannot answer who read what.
CREATE TABLE IF NOT EXISTS remote_reads(
 rev INTEGER PRIMARY KEY AUTOINCREMENT,
 event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
 reader TEXT NOT NULL, ts INTEGER NOT NULL,
 UNIQUE(event_id,reader)
);
CREATE TRIGGER IF NOT EXISTS clear_remote_reads AFTER UPDATE OF redacted ON events
WHEN NEW.redacted=1 BEGIN DELETE FROM remote_reads WHERE event_id=NEW.id; END;
