-- Telegram outbox positions cover a range of native IDs, not timestamps.
CREATE TABLE IF NOT EXISTS telegram_positions(
 room TEXT PRIMARY KEY REFERENCES conversations(room), reader TEXT NOT NULL, max_id INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS telegram_outgoing(
 room TEXT NOT NULL REFERENCES conversations(room), event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, native_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS telegram_order ON telegram_outgoing(room,native_id);
CREATE TRIGGER IF NOT EXISTS telegram_late_read AFTER INSERT ON telegram_outgoing BEGIN
 INSERT OR IGNORE INTO remote_reads(event_id,reader,ts)
 SELECT NEW.event_id,reader,0 FROM telegram_positions WHERE room=NEW.room AND max_id>=NEW.native_id;
END;
CREATE TRIGGER IF NOT EXISTS clear_telegram_outgoing AFTER UPDATE OF redacted ON events
WHEN NEW.redacted=1 BEGIN DELETE FROM telegram_outgoing WHERE event_id=NEW.id; END;
