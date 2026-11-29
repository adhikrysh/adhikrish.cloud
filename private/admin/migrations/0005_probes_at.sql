-- An index on when each probe ran. The page's 24-hour strips filter by time across every service, and the only index led
-- with service, so each visit read the whole 30-day table (about 24,000 rows) to keep one day of it; the nightly cleanup of
-- rows past 30 days scanned it too. With this, both read only the rows they keep or drop.
CREATE INDEX probes_at ON probes (at);
