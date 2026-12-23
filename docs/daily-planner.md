# daily planner: how a day connects to a life, and who decides what

how does senior intern hold adhi's life goals, weeks and days, and who does the planning?

**the short answer.** one tab, `daily`, holds every plan as the same item at three levels: `life`, `week`, `day`. each item names the one it serves, one level up. senior intern stores and shows them, and adhi edits all three on the page; it never plans. the planning is a skill any agent follows, `GET /api/_skills/daily-planner` from the private ai-configs repository, the same split as the [fitness coach](fitness-coach.md).

## one item, three levels

a life goal, a week's target and a block on tuesday differ in how long they span, not in what they are. so they share one shape (title, start, end, block, status, what it serves, description, done when, links, why, result), and a `level` says where each sits. one backlog rule then covers every level: an item still `open` or `in progress` after its end is carried.

```text
level: life    the goal                      whole years, or none yet
   ▲ serves
level: week    the bottleneck, or what       the week's span
   ▲ serves    attacks it
level: day     a block                       a start and end time
```

`serves` is plain text naming a title, not a `ref`: titles repeat at the day level, and the planner decides what serves what. a link the system enforced would be one more thing to keep true. the honest case, an item that serves nothing, is just an empty field. two rules keep titles good enough: a name that came back in a later week means the latest one that had started by then (`feeds` in `src/day/model.ts`), and renaming a goal or vision rewrites `serves` on what fed that one (`renamedGoal` in `src/daily.ts`), whoever renames it.

the field rules agents follow: [`private/snrintern/docs/daily.md`](../private/snrintern/docs/daily.md).

## the pages

three pages sit behind one switch, through the `horizons` view: daily (`/daily`, `/daily/<date>`), weekly (`/daily/week`, `/daily/week/<date>`) and visions (`/daily/visions`).

- **on top** is how much of his life is left, as he'll feel it, counting down (`felt` in `src/live.ts`). under it the switch, then what the page is about: the bottleneck on the day, the weeks shown on weekly, the weeks left on visions.
- **daily** is a board beside three days by the hour. the columns are backlog, to do, in progress and done, with what was partly done or dropped under a fold. a card is its title; pressing it opens the rest beside it. the arrows move the three days and leave the board, so today's task can go on any of them. a day's name opens that day's own board.
  - **the backlog** is what waits for a day: a task still open after its day, or one that never had a day (no `start`). one missed on several days under the same title waits once, as the latest. a day that's over has no backlog, since nothing can be planned into it.
  - **moving one out** gives it the board's day, or the day and time you let it go on. moving one in takes its day away. one that had a day that's over leaves its record there (below); one that never had a day has none to leave.
  - **a phone** has the columns under each other, still beside one day, so a finger can carry a task onto an hour. the page scrolls the board; the day stays in sight, opens an hour before now and scrolls on its own.
  - **the calendar** (`?calendar=week` or `month`) is the same tasks filling the window.
- **weekly** is four weeks, this one first, each a list of its goals (the bottleneck, what attacks it, the rest, then what was carried). under each goal is the vision it feeds, or "feeds no vision", and the tasks that feed it; the week's tasks that feed no goal come last. a goal opens to change its status, words, what it feeds, and whether it's the bottleneck; one left open from an earlier week can be taken into this one, which works like moving a task out of a day that's over. a task opens to change the goal it feeds. on the day's board, a task card names its goal under its title.
- **visions** is his life in weeks: a line per year of his age, a pill per week, lived ones white, the rest grey, and the years he plans for an open vision green. beside it each vision with its years; pointing at one, or opening it, leaves only its weeks green. a vision waits under "no time yet" until it's opened and given ages; opened, it also shows the goals that fed it lately. the lines end at 28,000 days, the same life `src/live.ts` counts down. the grid needs his birth date, so the page carries it; the weeks left beside the switch already gave it away to the day.
- **meetings** are drawn on the hours in white and can't be moved; pressing one says where it is. what lasts all day is above the hours, with the other days' tasks that have no time. they come from his own calendars (below).
- **weeks have no fixed start.** a week starts with its first goal and runs seven days, or until the next one starts. where nothing is planned they keep the weekday of the week before, so four weeks always line up without overlapping (`weekAround` in `src/daily.ts`). before there are any goals, a week is monday to sunday.
- **nothing is computed into storage.** the chain, the backlog, the bottleneck and the week's span are worked out per request from the rows, the same as `_views` elsewhere.

## how the page loads fast

the database answers in about 1 ms, but each trip to it is about 20 ms, and one person's site almost always starts on a fresh copy of the worker. so the time goes to waiting in line, and the fix is less of it.

```text
before: start ─► fetch the signing keys ─► read the tab ─► read the tasks
after:  start ─┬► check the signature, keys from the cache ─┬─► the page
               └► tab, where you are and tasks in one trip ─┘
```

- **the worker carries only what the worker runs.** the chart library, the day page's react and the people map are files beside it (`vite.config.ts` writes them, cloudflare serves them from the nearest data center, browsers keep them forever). inside it they were over three quarters of its 1.6 MB, read on every fresh start. they're public code, so they skip the worker's own signature check; access still guards them.
- **one trip.** every page reads its frame (the tabs in the bar, the coaches for the skills page) and a daily page its rows in one batch (`frame` in `src/db.ts`) while the signature is being checked (`src/index.ts`). nothing is answered from it until the check passes.
- **the signing keys are kept for a day** in the data center's cache (`src/auth.ts`). a signature by a key it doesn't know fetches them again.
- **the next page is fetched when you point at its link** (chrome; other browsers skip it). any write from the site makes the browser drop those copies, so a click after an edit never shows the day before it.
- **not done: drawing the day on the worker**, so it shows before any script runs. react took about 18 ms of cpu for the first drawing on a fresh copy, against the free plan's 10 ms a request, to save about 20 ms in the browser.

## how his meetings get here

each calendar has a private link that answers with the whole calendar as a file. the links are one worker secret, `CALENDARS` (`{"<name>": "<link>"}`), with an intended backup in 1password as `calendar links` (vault `Personal`). that item was missing at the last check, so verify the backup before replacing the worker secret. whoever has a link can read that calendar, so treat one like a password: if it leaks, make a new one at the provider and set the secret again. another calendar is another name in the secret, with no code. with none (`{}`), the page shows no meetings and the agents are told to read his calendars through their own access.

a meeting moved in his calendar while the page was closed:

```text
the page opens with the meetings stored last time
   │
   ▼
it asks GET /api/_meetings
   ├─► links asked in the last 50 seconds: the stored meetings
   └─► the rest: each file is read and worked out, and what changed is stored
   │
   ▼
the meeting moves on screen. again each minute, and on coming back
```

- **why links and not signing in:** a link can't change anything. icloud's only sign-in for programs is an app password, which opens far more than one calendar, and a university can refuse outside apps.
- **working a file out** (`src/meetings.ts`, `src/occurrences.ts`): `ical.js` turns repeats, days taken out or moved, and time zones into single meetings. cpu is what's scarce, so a file is first cut to the events and lines that matter, repeats start just before the days wanted, and a file that says the same as last time stops there.
- **what's kept:** a month back to half a year on is worked out each time; older meetings stay as they were last read. the same invite on two calendars is drawn once.
- **a link that fails** leaves its meetings as they were. after a quarter of an hour the day page says which calendar is quiet and since when, and the api says it at once.
- **the planner's own blocks** go in a calendar named `planner`, which isn't among the links. they show on his phone, and the site draws the tasks themselves, so nothing is there twice.

## how a change on these pages is saved

the three pages are react (`src/day`), the only ones on the site that are, because dragging and saving mean keeping what you see and what's stored in step. `vite.config.ts` bundles it into one script, a file named after its contents.

one drag, from the board to two in the afternoon:

```text
the worker sends the page with its items as json (model, src/daily.ts)
   │
   ▼
you let go over 14:00      src/day/main.tsx works out the time
   │
   ▼
move()                     src/day/moves.ts decides what that means:
   ├─► its day is over, and it's still open: plan it again (two rows)
   └─► otherwise: change start, end and block on the task itself
   │
   ▼
the store draws it at once, then saves     src/day/store.ts
PATCH /api/daily/<id>, only the fields that changed
   ├─► saved: the server's row replaces the drawn one
   └─► failed: the task goes back, and the page says why
```

- **wrong:** saving a task sends the whole task. **why it fails:** the planner may have changed another field since the page loaded, and the old value would overwrite it. **instead:** a save sends only its own fields, and the database merges them into the row as it is then (`update` in `src/db.ts`), in one statement. two writers on different fields both keep theirs; on the same field, the later one wins.
- **wrong:** moving a task always edits it. **why it fails:** tuesday's record would lose a task that tuesday planned and missed. **instead:** once a day is over, moving its task writes a new one first, then marks the old one dropped with where it went.
- **who may write.** you're signed in by a cookie, so a page on another site could try to write as you. a browser names the site a write came from, and the worker refuses any but its own (`src/index.ts`). agents aren't browsers and send no such name.
- **wrong:** storing a vision as "from 40 to 45", or from one birthday to another. **why it fails:** either one gives away a birthday, which is never kept in the database. **instead:** whole calendar years. the worker turns them into ages when it draws the page, from the secret, and sends the browser the birth year and how much felt time is left. those could be worked back into a birthday, so they go only into this page, which only he can open.
- **staying fresh.** the page reads itself again when you come back to it and every minute while it's in view, never in the middle of a save.

## the planner's logic

the skill carries two ideas that are easy to get wrong.

**the bottleneck** (goldratt, *the goal*): the one limit currently capping progress toward the week's goal. improving it moves the goal; effort anywhere else piles up waiting on it.

- **wrong:** it's the most important task. **why it fails:** a task is something to do; the bottleneck is what's missing, and tasks are how you attack it. **instead:** it's stated as a limit, and the week's tasks serve it.
- **wrong:** a trait like discipline can be the bottleneck. **why it fails:** it explains every miss and can't be acted on. **instead:** name the mechanism behind the misses: what was missing when things slipped (fogg's behaviour model). habits and rules can be limits; a judgement of the person can't.

**slack**: near full utilisation, the wait for anything new grows without bound (queueing theory). days are planned to about four fifths of capacity, so an opportunity has room to land. weeks are the opposite: ambitious on purpose. a stretching week, a sustainable day.

## invariants

- the worker never calls an ai and never decides anything about a plan.
- a day that's over isn't rewritten: what moves out of it is dropped there, with its result, and added where it went.
- adhi's own edit wins; the planner plans around it (`docs/daily.md`). nothing done on the page touches his real calendars, and their links can only be read.
- the daily planner owns the morning and night check-ins; the fitness coach owns the training plan and the planner places its sessions.
- skill text states rules and reasons, never a narrow example of an answer; the one story it tells (the scout hike) explains how to reason, not what to conclude.

## open questions

- **how fast each calendar's link follows a change** is the provider's doing. google's, icloud's and outlook's haven't been timed yet; if one lags, that calendar needs its provider's api instead.
- **the check-ins' schedule** lives in the agent's harness, not here. whether it runs reliably isn't verified.
- **whether one item shape holds up** with months of rows: fine for now, revisit if the day pages get slow or the tab gets noisy.
