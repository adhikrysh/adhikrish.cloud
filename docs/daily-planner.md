# daily planner: how a day connects to a life, and who decides what

how does senior intern hold adhi's life goals, weeks and days, and who does the planning?

**the short answer.** one tab, `daily`, holds every plan as the same item at three levels: `life`, `week`, `day`. each item names the one it serves, one level up. senior intern stores and shows them; it never plans. the planning is a skill any agent follows, [`private/snrintern/skills/daily-planner.md`](../private/snrintern/skills/daily-planner.md), the same split as the [fitness coach](fitness-coach.md).

## one item, three levels

a life goal, a week's target and a block on tuesday differ in how long they span, not in what they are. so they share one shape (title, start, end, block, status, what it serves, description, done when, links, why, result), and a `level` says where each sits. one backlog rule then covers every level: an item still `open` after its end is carried.

```text
level: life    the goal                      no dates
   ▲ serves
level: week    the bottleneck, or what       the week's span
   ▲ serves    attacks it
level: day     a block                       a start and end time
```

`serves` is plain text naming a title, not a `ref`: titles repeat at the day level, and the planner decides what serves what. a link the system enforced would be one more thing to keep true. the honest case, an item that serves nothing, is just an empty field.

the field rules agents follow: [`private/snrintern/docs/daily.md`](../private/snrintern/docs/daily.md).

## the pages

`src/daily.ts` draws three pages from the rows, behind the `horizons` view: daily (`/daily`, `/daily/<date>`), weekly (`/daily/week`, `/daily/week/<date>`) and visions (`/daily/visions`). every item is a full ticket, nothing to open: a small first line with its block on the left and its chain top right, faint, as `[weekly goal] › [vision]`, then its title, and its body like an issue tracker's: the description (its `[ ]` lines a checklist showing what's done), when it counts as done, its links, why where given, and the result.

- **the top line** has the arrows at both ends, where you are between them, and the bottleneck written plainly under it.
- **daily** shows the backlog first (open tasks from earlier days), then today's tasks by block. **weekly** shows the week's goals, the bottleneck first, then what attacks it, each with the days that worked on it. **visions** is the list as written.
- **blocks, not clock times.** days are planned in morning, afternoon, evening and night. a time is optional, for the calendar, and shows small under the block. meetings are stored (`source: calendar`) but not drawn: the calendar shows them.
- **weeks have no fixed start.** the week items covering a date set its span, so the planner starts a week whenever it makes sense. with none, a week is monday to sunday.
- **nothing is computed into storage.** the chain, the backlog, the bottleneck and the week's span are worked out per request from the rows, the same as `_views` elsewhere.

## the planner's logic

the skill carries two ideas that are easy to get wrong.

**the bottleneck** (goldratt, *the goal*): the one limit currently capping progress toward the week's goal. improving it moves the goal; effort anywhere else piles up waiting on it.

- **wrong:** it's the most important task. **why it fails:** a task is something to do; the bottleneck is what's missing, and tasks are how you attack it. **instead:** it's stated as a limit, and the week's tasks serve it.
- **wrong:** a trait like discipline can be the bottleneck. **why it fails:** it explains every miss and can't be acted on. **instead:** name the mechanism behind the misses: what was missing when things slipped (fogg's behaviour model). habits and rules can be limits; a judgement of the person can't.

**slack**: near full utilisation, the wait for anything new grows without bound (queueing theory). days are planned to about four fifths of capacity, so an opportunity has room to land. weeks are the opposite: ambitious on purpose. a stretching week, a sustainable day.

## invariants

- the worker never calls an ai and never decides anything about a plan.
- the past isn't rewritten: a changed plan drops the old item, with its result, and adds a new one.
- the daily planner owns the morning and night check-ins; the fitness coach owns the training plan and the planner places its sessions.
- skill text states rules and reasons, never a narrow example of an answer; the one story it tells (the scout hike) explains how to reason, not what to conclude.

## open questions

- **the check-ins' schedule** lives in the agent's harness, not here. whether it runs reliably isn't verified.
- **whether one item shape holds up** with months of rows: fine for now, revisit if the day pages get slow or the tab gets noisy.
