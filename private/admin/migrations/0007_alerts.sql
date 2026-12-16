-- The services the owner has been emailed about and that haven't recovered since. The timer compares it with the newest
-- probes, so a service gets one email when it goes down and one when it's back, however many probes it fails in between.
CREATE TABLE alerts (
  service TEXT PRIMARY KEY,  -- the service's name in services.json
  since INTEGER NOT NULL     -- unix ms of the first failed probe
);
