# training

one row per session, from adhi and from his watch.

## logging a session

- write `at` (the start, with time and offset: `2026-11-18T18:00-08:00`; a date alone is refused), `type` (the sport in one lowercase word: strength, run, hike, football), `title`, `focus`, `lifts`, `rpe` (1-10), `notes`. ask him the start time if you don't know it.
- reuse a sport's and an exercise's existing name (look at recent rows) so its history stays one line. a new sport needs nothing special: it gets its own place on the page.
- an exercise he hasn't done before also gets a row in `exercises`: its name as it is in `lifts`, and the `part` of the body it's mostly for. without one it's listed under "other lifts".
- in `lifts`, `bw` is his own weight and `+25` is 25 on top of it. write a bodyweight set as `bw`, never as his weight.
- the hourly garmin sync brings in every activity the watch records and merges it with yours: same day, starts within 2 hours, one session. so log a session the way he tells it even if the watch has it. when it does, the answer says `"merged": "garmin"`; don't post it again.
- garmin owns what the watch measures (`at`, `duration_min`, `distance_km`, `avg_hr`, `training_load`, zones, splits, `garmin_id`...). you own `focus`, `lifts`, `rpe`, `notes`; `type` and `title` too, though garmin fills them when you haven't. never write garmin's fields.
- a run through time: `GET /api/training/<id>/series`. `track` is a point every 10 seconds, `[second, heart rate, metres, height, latitude, longitude]`; the clock stops when the watch is paused. it says where he runs, so don't pass the places on.
- a weigh-in goes in `body` (`at`, `bodyweight_kg`, `bodyfat_percentage`), never in a session. garmin's scale merges with yours by day; its numbers win.

## coaching

before you suggest a workout, follow the fitness-coach skill (`GET /api/_skills/fitness-coach`).
