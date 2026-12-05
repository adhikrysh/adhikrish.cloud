# health: garmin into senior intern

how does a day on the watch end up as a line on `seniorintern.adhikrish.cloud/health`, and how does that page decide what to say about it?

**the short answer.** the watch uploads to garmin through the phone. every hour a cron trigger wakes the senior intern worker, which asks garmin's official personal api for the days it doesn't have yet and writes one row per day (the day's numbers) plus that day's streams (heart rate every 2 minutes, overnight hrv, body battery) into d1. nothing runs on the thinkpad. the page reads d1 and draws it: one line on top, **form**, which says how this week is going against his usual, then every number with how far it is from its usual, and the one he picks as a graph. the agents read two things the page doesn't draw: a score out of 100 against what studies say, and garmin's verdict on each number's newest day.

## the objects

- **the personal api.** garmin's official api for one person's own data (`personal.connectapi.garmin.com`). you make a **key** in garmin connect web (settings > personal api key), valid for up to a year. the key buys a **bearer token** that lasts 24 hours; there are no refresh tokens, a new token is one call. the key lives in 1password (`Personal` > `garmin personal api key`) and on the worker as the secret `GARMIN_API_KEY`.
- **a health row.** one row per local calendar day in the `health` tab: about 55 numbers and words (resting hr, hrv, sleep and its stages, steps, body battery, garmin's own verdicts as words...). the tab's definition is data in d1 like every tab; its copy in git is `private/snrintern/test/fixtures/tabs.json`.
- **a series.** a day's streams, in their own table (`series`, one row per health row), as `[minute from local midnight, value]` pairs, and for the body battery what moved it: `[minute, length, change, "sleep"]`. a run's track lives there too ([`training.md`](training.md)). kept out of `rows` so lists and views never parse them; only that day's page reads them.
- **meta.** `garmin_backfill` says how far back the days have reached; `garmin_activities` how far the activities have (see [`training.md`](training.md)).
- **the cron trigger.** cloudflare calls the worker's `scheduled` handler at minute 17 of every hour (`private/snrintern/cloudflare.config.ts`). code: [`src/garmin.ts`](../private/snrintern/src/garmin.ts).

## one hour, traced

```text
:17 cron fires, scheduled(time)
  └─► sync (src/garmin.ts)
        ├─► no health tab or no key? stop: nothing to do
        ├─► an hour that isn't every 3rd, history all in, nothing owed? stop: no calls
        ├─► POST key → 24h token                                  1 call
        ├─► every 3rd hour: the last few days
        │     5 range calls (daily summaries, sleep, hrv,         5
        │     vo2max, weight), fitness age for the newest day     1
        │     and the two newest days' detail                     8
        │     the 20 newest activities (training.md)          1 + 1 each new
        ├─► history not all in: the 30 days before the oldest     5
        │   row (sleep refuses longer ranges); three empty
        │   months in a row means the watch's history is in
        ├─► activities not all in: the next page of them      1 + 1 each new
        └─► owed detail, newest first, while the budget lasts:
              inside garmin's ~4 month window: heart rate,
              hrv readings, body battery, the day summary          4 a day
              older: the day summary only                         1 a day
        stops spending at 48 calls (the free plan allows 50)
  writes merge into each day's row (json_patch), series upsert
```

a recent day keeps changing (the phone syncs whenever it syncs), so recent days are fetched again every third hour; an older day is final. steady state is about 16 calls every third hour, about 130 a day. the weight range call's weigh-ins go to the body tab, not health. a full backfill of years of daily numbers takes a few days of hourly runs.

## the page

code: [`src/trends.ts`](../private/snrintern/src/trends.ts) puts every value of every number on the page in it, as columns of json that sqlite writes, and [`src/trends/`](../private/snrintern/src/trends) does the rest in the browser. the worker has 10 ms of cpu a request, and averaging years of days is the browser's work. which numbers there are, their names and their order are the definition's `metrics` views, so a new one needs no code ([`docs/schema.md`](../private/snrintern/docs/schema.md)).

```text
form 58  up 8, usually 50 (every number here is made up)
┌──────────────────────────────────────────────┐
│ one line, 3 months; scroll to zoom           │
└──────────────────────────────────────────────┘
( sleep )                time asleep 8h  up 4%
time asleep  8h     ↑4%  ┌──────────────────────┐
sleep score  80     ↑3%  │ the one he picked     │
( recovery )             └──────────────────────┘
hrv          50 ms  ↓5%  deep      rem      light
```

**how a number is judged.** now is the average of the 7 days to the last one (it needs 4 of them). usual is the average of the same weekly line over the 3 months before that week. the week is never part of its own usual, or it would be compared with itself. the percentage is now over usual.

- **colour means it moved more than it normally does**: green or red only when now is further from usual than one **standard deviation** (how far that number typically sits from its own average over those 3 months), and only when there are at least 10 readings to know that from. otherwise it's white. either way it's an outlined pill.
- **a number that isn't measured every day** (vo2max, weight, heart rate recovery) has its last reading as now and its readings as they are, not averaged.
- **a week or more without a daily number is a gap**, not a line across: nobody measured what was in between.
- **a number still being counted** (steps, hard minutes) leaves today out.
- nothing is written under the graph. garmin's word for a day, and for sleep when he slept, are on that day's card. the agents still get the newest day judged against garmin's goals (`/api/health/_views`).

**form** is the line on top. code: [`src/trends/form.ts`](../private/snrintern/src/trends/form.ts). each number in it becomes a score where 50 is usual and 10 points is one standard deviation, turned over where lower is better. half of form is the heart (hrv and resting heart rate, averaged first, because they mostly say the same thing and apart would count twice) and half is sleep (garmin's sleep score).

```text
a made-up week. usual and swing are of the 3 months before it

  hrv 45, usually 50, swings 10           50 - 5  = 45
  resting hr 75, usually 60, swings 10    50 - 15 = 35
                        the heart: (45 + 35) / 2  = 40
  sleep score 92, usually 80, swings 10   50 + 12 = 62
                             form: (40 + 62) / 2  = 51
```

- a day without all three has no point.
- vo2max and heart rate recovery stay out. they say how fit he is, over months; form is about the week.
- **form is not a measure of health.** it compares him with himself, so a bad 3 months make a bad week look ordinary. it answers "how am i doing lately", and nothing more. the score below answers "is that good".

**heart rate recovery** is how many beats the heart rate falls in the two minutes after a session ends. garmin gives it for sessions where the watch measured it, and the sync keeps it on the training row (`hr_recovery`). the health page draws it because a faster fall goes with a fitter heart.

**a single day** opens from any point of a graph or from the search: first a card with that day's own numbers, then its page, with heart rate, overnight hrv and the body battery as graphs, what moved the battery shaded on its line, and every number under them.

## the score, for the agents

the question is "how healthy am i, and where is the most to gain?", as one number out of 100 over the last 90 days. it isn't on the page: the agents read it at `/api/health/_views`. code: [`src/overall.ts`](../private/snrintern/src/overall.ts).

**where it comes from.** "coachable health age" (google research, november 2026, [arxiv 2611.08568](https://arxiv.org/abs/2611.08568)) turns a few watch numbers into years older or younger than you are. for each number it takes a published **hazard ratio** (how much more often people at that number fall ill or die than people at a reference number), takes its logarithm so that ratios can be added, and multiplies it by a weight below 1 where numbers overlap (people who walk more also sleep better), so nothing is counted twice. we use its curves and weights as they are, on the six numbers the watch has.

**the step that is ours: from risk to points.** each number gets 0 points at one end, all its points at the other, and in between as many as its risk has come down.

| number | 0 points | full points | worth |
|---|---|---|---|
| vo2max (garmin's last reading) | 25 | 70 | 46 |
| sleep timing (spread of the middle of the night) | 120 min | 30 min or less | 21 |
| steps a day | 700 | 9,000 | 14 |
| sleep a night | 4h | 6h to 9h | 9 |
| exercise a week (garmin's intensity minutes: a hard minute counts twice) | 0 | 500 min | 8 |
| resting heart rate | 70 | 60 or less | 2 |

- **0 points** is two standard deviations below average: for steps, sleep and resting heart rate, of the people in the paper; for vo2max, of men of 20 to 29 in the friend registry (47.6 ± 11.3). sleep timing stops at the paper's own cap, and exercise at none.
- **full points** is where the paper's curve stops improving. vo2max's never stops, so it is two standard deviations above that same average. this is the one line that depends on age: revisit it at 30.
- **worth** isn't chosen. it is how far each number can move the risk between those two ends, so the number to work on is the one with the most points missing.
- **age, sex and weight aren't needed.** the paper corrects vo2max for them, and that shifts 0 and 100 by the same amount.

```text
a made-up 90 days: 44 vo2max, middle of the night moves 60 min,
7,000 steps, 7h sleep, 245 exercise min a week, resting hr 58

  vo2max 19.5 + timing 16.8 + steps 10.8 + sleep 9.2
  + exercise 5.4 + resting hr 1.5                   = 63 of 100
```

- **a day is scored** when the 90 days to it have at least 5 weeks with 2 days of steps, sleep and resting heart rate (the paper's rule), and garmin has measured vo2max at least once. the newest day that can be scored is the score.
- **vo2max is the last one garmin gave**, however old, because it only measures it on a run. its date is said with it.
- **today isn't finished**, so steps and exercise count up to yesterday.
- **the change** compares today's score with the one 30 days ago. it moves slowly on purpose: 90 days can't jump because of one good week.

**what it can't tell you.**

- the paper is a preprint. on about 18,400 people without disease, each year "older" went with 2% more new heart and metabolic disease, and adding it to age and the usual facts improved the prediction only slightly (0.6485 to 0.6541, where 0.5 is a coin toss). that test used steps, exercise, sleep length and resting heart rate; vo2max and sleep timing, two thirds of our points, are its optional extras, from other studies.
- those studies are of groups. they say what goes with living longer, not what will happen to one person.
- it only sees the watch: nothing about blood pressure, blood tests, food or mood.
- sleep is full from 6 hours, because that is where the risk curve flattens. garmin's own need for the night is stricter and is judged below.
- the spread of sleep times is moved a lot by one night at the wrong end of the day.

## the verdicts, for the agents

`/api/health/_views` also judges each number's newest day, so an agent never makes up its own scale. code: `metrics` in [`src/views.ts`](../private/snrintern/src/views.ts).

**how a day is judged, closest to the source of truth first.** each metric uses the first rule it has:

| rule | metric | what it says | source |
|---|---|---|---|
| garmin's word | sleep score | garmin's label for the night: excellent and good (green), fair, poor (red) | the sleep score's own qualifier |
| garmin's word | hrv | garmin's status: balanced (green), unbalanced, low or poor (red) | garmin's hrv status |
| garmin's bands | body battery at wake | 76 to 100 high (green), 51 to 75 medium, 26 to 50 low and 5 to 25 very low (red) | forerunner 955 owner's manual |
| garmin's bands | stress | 0 to 25 rest (green), 26 to 50 low, 51 to 75 medium and 76 to 100 high (red) | garmin's stress scale |
| garmin's need | time asleep | need met (green), or how far short | garmin's sleep need for that night, stored on the row |
| garmin's goal | steps | goal met (green), or how far short | garmin's daily step goal, stored on the row |
| garmin's goal | intensity | the week's minutes against garmin's weekly goal | garmin's weekly goal, stored on the row |
| your history | resting hr | higher or lower than 80% of your previous 28 days (red / green), and red above 100 bpm for resting hr | garmin gives no verdict; 100 is the clinical upper bound (american heart association) |

garmin's labels are taken as garmin returns them for each day, never re-derived from numbers we believe garmin uses.

- **steps and intensity** judge yesterday: today isn't finished, so it's shown as "so far" and never judged.
- **"today" means today where you are** (garmin's dates are local, so today or yesterday in utc). if the newest synced day is older than that, nothing reads as today, yesterday or "so far": days show their dates, so stale data can't pass for current.
- **a number that comes with a run** (vo2max, marked `change`) is judged over all its readings.

all of this is arithmetic: no model, so no cost, and the same numbers always read the same.

## what garmin has that we don't keep

every endpoint of the personal api was read on 4 december 2026 and compared with what the sync stores. this is the rest, so that nothing is missing by accident:

| what | why it isn't kept |
|---|---|
| second-by-second detail of anything but a run, and more than a point every 10 seconds of a run | only runs open on a chart ([`training.md`](training.md)) |
| hill-adjusted pace, running form (ground contact, stride, bounce), power zones | nothing would be done differently because of them. form and power are in the run's file, for when there's a race to train for |
| garmin's count of sets and reps | the watch calls every exercise "unknown". the agent logs the real lifts |
| vigorous minutes and days from fitness age, with garmin's targets | the day's vigorous minutes are kept, so these can be worked out |
| heart rate zone limits, last night's breathing, the night's best 5 minutes of hrv | close copies of numbers that are kept |
| blood oxygen | empty: the watch isn't measuring it |
| food, water | empty: not logged in garmin |
| bmi, muscle, bone, body water | empty or worked out from weight: they need a garmin scale |

**why a field can't go missing in silence again.** the replies are typed from real ones ([`src/garmin-replies.ts`](../private/snrintern/src/garmin-replies.ts)), so reading a field from the wrong place doesn't compile. and `bun test` fails if any field of the health tab never gets a value from the sync.

## misconceptions we hit

**wrong:** a field with no values means the watch doesn't measure it. **why it fails:** a missing field and a field looked for in the wrong place look the same. vo2max's date sits one level deeper than the sync looked, so every reading was dropped, and the test's fake garmin always failed that call, so the test agreed. **instead:** ask garmin itself before saying it doesn't have something.

**wrong:** you need the unofficial `garminconnect` python library and a home ip (the thinkpad) to get garmin data. **why it fails:** that library exists because garmin had no personal api; it logs in like the phone app and fights garmin's bot protection. garmin now has an official one for exactly this. **instead:** a key you make yourself, a 24 hour token, plain https from the worker. no login, no python, no thinkpad.

**wrong:** the worker checks garmin when you open the page. **why it fails:** the worker only answers requests; nothing ties a page view to garmin. **instead:** the cron pushes data into d1 on its own schedule; pages only read d1.

**wrong:** the daily numbers are averages we computed from the streams, so the streams make them redundant (or the other way round). **why it fails:** the daily numbers are garmin's own daily metrics (resting hr is the lowest stretch of the day, steps a total), and for stress, steps and sleep there is no finer data at all from this api. **instead:** daily numbers answer "how am I trending", streams answer "what happened that day". both are kept.

**wrong:** garmin keeps the raw data, so it can always be fetched again. **why it fails:** the personal api returns intraday data for only about the last 4 months. **instead:** the `series` table is the only long-term copy. never delete it; at about 4 MB a year it never needs to be.

**wrong:** being at your usual means being fine. **why it fails:** your history can be a bad baseline: six hours of sleep every night reads "usual". **instead:** two questions, kept apart. the page answers "how is this week, for me?" against his own past, because that is what changes from week to week and what he can act on. "is that good?" is answered by garmin's labels, bands and goals, said under each graph, and by the score from studies, which the agents read. the page never turns the first into the second.

**wrong:** a health score can be the average of how much of each goal was met. **why it fails:** the equal weights were ours, not a study's, the goals are settings on the watch, and fitness, the number tied most strongly to living longer, wasn't in it at all. **instead:** weights and curves from one published model, with the one step we added named.

**wrong:** a tab can be called anything. **why it fails:** the worker's readiness check lived at `/health`, so a `health` tab could never show its page. **instead:** system paths are underscored (`/_health`, `/api/_tabs`), and tab slugs must start with a letter, so they can't collide.

## predict what happens

1. **a normal hour.** recent days refresh every third hour; other hours fill owed detail, then make no calls once nothing is owed.
2. **the key expires** (garmin emails a week before). the token call fails, the worker logs `garmin token: <status>`, no rows change, the pages keep showing what's stored. fix: make a new key, update 1password, `cf workers secrets update GARMIN_API_KEY --worker snrintern`.
3. **garmin is down or one endpoint fails.** a failed call reads as nothing; that field is just missing for that day and the next run fills it. one broken endpoint (vo2max failing for the recent days in the test) never stops the rest.
4. **you don't wear the watch for a week.** those days have no row. the graphs have a gap, and usual is the average of the weeks that exist. form starts again once there are 4 days to average.
5. **the worker is deployed with a new field in the definition.** existing rows lack it until the next fetch of that day merges it in; for old days that means never, unless the backfill state is reset.

6. **garmin reports a rest that moved the battery by 0.** it isn't kept: it explains nothing on the graph.

## invariants

- the cron never spends more than 48 outside requests in one run.
- writes merge: a field once fetched is never wiped by a later call that doesn't carry it.
- one row per date: the sync looks rows up by `date` before inserting.
- only the sync writes the health tab; agents read it.
- pages never call garmin.

## changing it safely

- **a new number on the page:** add it to a `metrics` view in the definition (`PUT /api/_tabs/health`). it changes neither form, whose halves are the `form` view, nor the score, whose six numbers are fixed in `src/overall.ts`. keep `test/fixtures/tabs.json` in step, run `bun test`.
- **a new garmin field:** write its place in the reply in `src/garmin-replies.ts`, map it in `daily()` or `summary()` in `src/garmin.ts`, add the field to the definition, and extend the fake in `test/fake-garmin.ts` (real response shapes, made-up numbers).
- **refetching history** (after adding a field): delete the `garmin_backfill` key from `meta`; the next runs walk back again and merge the new field in.

## open questions

- garmin's rate limits for the personal api aren't published. about 120 calls a day in steady state has been fine so far.
- the personal api lacks training readiness, training status, endurance score and race predictions. if garmin adds them, they're one mapping each.
