-- A job that can't be probed (it runs now and then, on a box with no open ports) reports here when it finishes instead.
-- One row per job: when it last reported. The timer turns that into a probe row, up while the report is recent.
CREATE TABLE heartbeats (
  service TEXT PRIMARY KEY,  -- the service's name in services.json
  at INTEGER NOT NULL        -- unix ms
);
