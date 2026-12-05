# daily

what adhi lives for, what this stretch must move, and what he does each day: one item shape at three levels. he changes all three himself too, on the page: adding, moving, rewording, finishing and dropping tasks, goals and visions. the daily planner skill (`GET /api/_skills/daily-planner`) is how to plan with it.

- `title`, `level`: `life` (what he lives for), `week` (what a stretch must move), `day` (a task).
- `start`, `end`: a day task's `date`, or both as a `datetime` with his offset to place it at a time. always write the `end` with a time: his page draws the task that long, and 30 minutes when it's missing. a day task with neither waits in his backlog until a day is picked for it. a week item has its first and last `date`. a week starts with its first item, whatever the weekday, and runs seven days, or until the next one starts, so give every item of one week the same `start`. a life item has the years he gave it, always whole ones: `start` on january 1, `end` on december 31, never a birthday or an age. without them it waits under "no time yet" until he puts it somewhere.
- `block`: when in the day a task happens: `morning`, `afternoon`, `evening`, `night`. days are planned in blocks, not to the minute; a task with no time waits in his to do list.
- `serves`: the exact title of the item it feeds (when a week or life item is renamed, what serves it follows by itself): a day task feeds a week item; a week item feeds a vision, or the week's bottleneck when it attacks it. link only when doing it plainly moves that item, a connection seen from the two titles alone; never force a fit. with no plain connection, leave it empty: it feeds nothing.
- `status`: `open`, `in progress` (he's on it now), `done`, `partly`, `dropped`. `result`: what actually happened, in his words or from the data.
- `description`: what to do, in plain words. a line written `[ ] ...` is a checklist item and `[x] ...` a done one; tick them as the work goes.
- `done_when`: what makes it done, checkable by anyone: the acceptance criterion.
- `links`: where the work lives, one url per line.
- `why`: the reason, where it isn't obvious; on a bottleneck, the evidence for it.
- `bottleneck: yes`: the one week item that is the current limit, stated as what's missing. it serves the vision it limits; the week items that attack it serve it, so their work reaches that vision through it.

his meetings aren't items. `GET /api/_meetings?from=<date>&to=<date>` (today and a week on without them) reads them from his own calendars when you ask, and his page draws the same ones. never copy one here. under `calendars`, one with a `problem` didn't answer: its meetings are as of `read_at`, so say so. when `calendars` is empty, none are linked yet and no meetings there doesn't mean he has none: read his calendars through your own access, and still don't copy them here.

rules:

- **his own change wins.** `updated_by` says who wrote a row last. what he moved, reworded, linked, finished or dropped stays as he left it, at every level: a task, a goal, the bottleneck, a vision's years. plan the rest around it, and ask before changing it.
- change only the fields you mean to: a patch leaves the rest, so his edit and yours both survive.
- a plan for today or later can be edited in place. a day that's over keeps its record: when something from it moves, mark the old item `dropped` with a `result` saying where it went, and write the new one.
- close every day task by the end of its day: `done`, `partly` or `dropped`, with a `result`.
- an item still `open` or `in progress` after its day, or its week's end, is carried: bring it up at the next plan until it's done or he drops it.
- life items change only when he says so, their years too.
