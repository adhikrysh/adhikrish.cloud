# health

one row per day. the hourly garmin sync normally writes it. through the senior intern connector, add or correct a day only when the owner explicitly requests it. use the supplied values, never estimates. check the date first. patch only the requested fields on an existing day, or create a row if the date is missing. read back the result. garmin can replace synced values on a later run. time series are read-only.

- `GET /api/health/_views` judges each metric's newest day with garmin's own verdict where garmin has one (sleep score label, hrv status, its body battery and stress bands, his sleep need, its step and intensity goals) and his own history otherwise. use those words when you talk about it; don't make up your own scale.
- the `overall` view there is his health as one `score` out of 100 over the last 90 days, from a published model of how six of the watch's numbers go with disease and death. `parts` says how many points each number has of what it can, the most missing first: that is where there is most to gain. `change_in_a_month` is against 30 days ago. it's a guide from studies of groups, not a diagnosis, and it sees nothing the watch doesn't measure. it's yours alone: he doesn't see it. never call a number fine because it's normal for him: his normal can be too little.
- his page opens on **form**: this week's hrv, resting heart rate and sleep score against his last 3 months, where 50 is his usual. it says how the week is going for him, not whether that's healthy, and it isn't in the api.
- fields ending in `_feedback`, `_insight` or `_qualifier` are garmin's verdicts as words.
- a day's heart rate every 2 minutes, overnight hrv and body battery: `GET /api/health/<id>/series` (garmin keeps these about 4 months). `events` on the body battery is what moved it: `[minute from midnight, minutes long, change, "stress"]`.
- weight is in `body`, not here; and how far his heart rate falls in the two minutes after a session is `hr_recovery` in `training`; the health page only shows them.
- before suggesting training, follow the fitness-coach skill (`GET /api/_skills/fitness-coach`).
