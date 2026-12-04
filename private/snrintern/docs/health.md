# health

one row per day, written by the hourly garmin sync. read it; never write it.

- `GET /api/health/_views` judges each metric's newest day with garmin's own verdict where garmin has one (sleep score label, hrv status, its body battery and stress bands, his sleep need, its step and intensity goals) and his own history otherwise. use those words when you talk about it; don't make up your own scale.
- the `overall` view there is how much of what he needs he got in the last 7 days (`percent_of_need`: sleep, steps and intensity, each against garmin's need or goal, 100 at most). `work_on` is what's short of the need or bad by garmin, the furthest from met first; `going_well` is what met it or is good by garmin. never call a number fine because it's normal for him: his normal can be too little.
- fields ending in `_feedback`, `_insight` or `_qualifier` are garmin's verdicts as words.
- a day's heart rate every 2 minutes, overnight hrv and body battery: `GET /api/health/<id>/series` (garmin keeps these about 4 months).
- weight is in `body`, not here; the health page only shows it.
- before suggesting training, follow the fitness-coach skill (`GET /api/_skills/fitness-coach`).
