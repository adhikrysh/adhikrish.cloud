-- Indexes on the dates tabs sort and window by: `date` (health, predictions, events) and `at` (training, body, notes).
-- Without them, every list sorted a tab by evaluating json_extract on all its rows: health's list read 2,453 rows and took
-- 11 ms in d1 on each page view. With them, sqlite walks the index in order and stops at the page's last row.
-- sqlite only uses an expression index when the query writes the same expression, so src/db.ts writes these paths into
-- the sql literally (field names are checked, `^[a-z][a-z0-9_]*$`) instead of binding them. A tab sorted by another field
-- still works, unindexed.
CREATE INDEX rows_tab_date ON rows (tab, json_extract(data, '$.date'));
CREATE INDEX rows_tab_at ON rows (tab, json_extract(data, '$.at'));
