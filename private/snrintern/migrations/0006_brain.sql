-- One durable id per note. Keep previous titles so a rename never breaks a wikilink.
CREATE TABLE brain (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL COLLATE NOCASE UNIQUE,
  topic TEXT NOT NULL,
  body TEXT NOT NULL,
  refs TEXT NOT NULL,
  source TEXT UNIQUE,
  archived INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  changed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX brain_recent ON brain(archived, changed DESC, id DESC);
CREATE TABLE brain_names (name TEXT PRIMARY KEY COLLATE NOCASE, note INTEGER NOT NULL REFERENCES brain(id));
CREATE INDEX brain_alias ON brain_names(note);
CREATE TABLE brain_links (note INTEGER NOT NULL REFERENCES brain(id), name TEXT COLLATE NOCASE, PRIMARY KEY(note,name));
CREATE INDEX brain_target ON brain_links(name);
CREATE TABLE brain_history (note INTEGER, revision INTEGER, title TEXT, topic TEXT, body TEXT, archived INTEGER, changed TEXT, PRIMARY KEY(note,revision));
CREATE VIRTUAL TABLE brain_search USING fts5(title,body,tokenize='unicode61 remove_diacritics 2');

CREATE TRIGGER brain_insert AFTER INSERT ON brain BEGIN
  INSERT INTO brain_names VALUES(new.title,new.id);
  INSERT INTO brain_search(rowid,title,body) VALUES(new.id,new.title,new.body);
  INSERT INTO brain_links SELECT DISTINCT new.id,value COLLATE NOCASE FROM json_each(new.refs);
END;
CREATE TRIGGER brain_update AFTER UPDATE ON brain BEGIN
  INSERT INTO brain_history VALUES(old.id,old.revision,old.title,old.topic,old.body,old.archived,old.changed);
  INSERT INTO brain_names SELECT new.title,new.id WHERE NOT EXISTS
    (SELECT 1 FROM brain_names WHERE name=new.title AND note=new.id);
  UPDATE brain_search SET title=new.title,body=new.body WHERE rowid=new.id;
  DELETE FROM brain_links WHERE note=new.id;
  INSERT INTO brain_links SELECT DISTINCT new.id,value COLLATE NOCASE FROM json_each(new.refs);
END;
