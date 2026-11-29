# daily

what adhi lives for, what this stretch must move, and what he does each day: one item shape at three levels. the daily planner skill (`GET /api/_skills/daily-planner`) is how to plan with it.

- `title`, `level`: `life` (what he lives for), `week` (what a stretch must move), `day` (a task).
- `start`, `end`: a day task's `date` (or, to place it on his calendar, a `datetime` with its time); a week item's first and last `date`; a life item may have none. the week items covering a date set that week's span, so a week starts whenever one is started.
- `block`: when in the day a task happens: `morning`, `afternoon`, `evening`, `night`. days are planned in blocks, not to the minute.
- `serves`: the exact title of the item it feeds: a day task feeds a week item; a week item feeds a vision, or the week's bottleneck when it attacks it. a link needs a chain of steps from this item to that one moving, written in `why`; with no chain, leave it empty: it feeds nothing.
- `status`: `open`, `done`, `partly`, `dropped`. `result`: what actually happened, in his words or from the data.
- `description`: what to do, in plain words. a line written `[ ] ...` is a checklist item and `[x] ...` a done one; tick them as the work goes.
- `done_when`: what makes it done, checkable by anyone: the acceptance criterion.
- `links`: where the work lives, one url per line.
- `why`: on a linked item, the chain from it to what it serves, one step per domino; on a bottleneck, the evidence for it; otherwise the reason, where it isn't obvious.
- `bottleneck: yes`: the one week item that is the current limit, stated as what's missing. it serves the vision it limits; the week items that attack it serve it, so their work reaches that vision through it.
- `source: calendar`: a meeting copied from his calendar, kept so the day's record is whole.

rules:

- never rewrite what happened. when a plan changes, mark the old item `dropped` with a `result` saying where it went, and write the new one.
- close every day task by the end of its day: `done`, `partly` or `dropped`, with a `result`.
- an item still `open` after its day, or its week's end, is carried: bring it up at the next plan until it's done or he drops it.
- life items change only when he says so.
