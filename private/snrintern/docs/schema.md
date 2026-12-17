# changing the schema

only when adhi asks to track something new. adding a tab or a column is one `PUT`, with no migration and no deploy, and every change lands in `GET /api/_log`.

- add a column: `GET /api/_tabs/<slug>`, append to `fields`, `PUT` the whole definition back (without `slug` and `position`). existing rows just lack it. removing a field hides it; values stay.
- a new tab: `PUT /api/_tabs/<slug>` with a definition; add `"after": "<slug>"` to place it in the bar after that tab. then tell adhi the repo needs `docs/<slug>.md` (its rules, served at `GET /api/_docs/<slug>`) and the tab named in `docs/core.md`; a test fails until both exist.
- the bar's order is adhi's: he drags the tabs. `PUT /api/_order` with `{"tabs": [...]}` sets it, but only when he asks.
- `DELETE /api/_tabs/<slug>` only works on an empty tab, and only when he asks.

## a definition

```json
{
  "label": "<title>", "about": "<one line>",
  "title": "<field>", "aside": ["<field>"], "line": ["<field>"], "sort": "<field or id>", "snippet": "<text field>", "group": "<field>",
  "views": [{ "kind": "<view kind>", "...": "its keys" }],
  "fields": [
    { "name": "<snake_case>", "type": "<type>", "required": true },
    { "name": "<snake_case>", "type": "number", "min": 0, "max": 100, "unit": "<unit>" }
  ]
}
```

- `title`, `aside`, `line`: how a row reads in the list. `snippet`: a text field previewed under it. `sort`: `"id"` (newest first) or a field (largest first). `group`: a date field groups by day, a text or enum field by value, and on a tab with a `graph` each value is a place on the map.
- field types: `text`, `int` and `number` (`min`, `max`, `unit`), `date`, `datetime` (`time: true` requires the time), `url`, `enum` (`options`; `colors` gives a value an outlined pill: `"outline"`, `"good"` green, `"bad"` red), `ref` (`to`: a tab; `many: true` for a list), `lifts`.
- on a field: `required`, `hidden: true` (off the pages, still in the api), `section` (a heading on the row's page). on a tab: `hidden: true` (off the bar), `list: false` (the page is its search and its views, with no list of rows), `search` (what the empty search box suggests typing), `parts` (number fields drawn as one bar), `live` (`"weeks_left"` or `"felt_time_left"`: the description becomes a number worked out from his birthday).
- slugs: lowercase letters, digits, hyphens. fields: snake_case. `id`, `created_at`, `updated_at`, `updated_by` are reserved.
- never put in a target or threshold nobody gave you. a verdict comes from garmin's own labels, bands and goals, a clinical bound, or the number's own history.

## views

what a tab's page opens on, and what `GET /api/<tab>/_views` returns. `"page": false` keeps a view off the page (numbers for agents only). green is good, red is bad.

| kind | shows | keys |
|---|---|---|
| `year` | the days of the last year, lit when he trained, with a button for each value of `by`; a day opens its rows, each with its `also` fields and its minutes in each of `zones` | `field` (date), `by`, `amount`, `also`, `zones` |
| `sports` | every value of `by` with its numbers (`names` words its heading), and every exercise in `lifts` under the part of the body it's for, each as a graph with the last time next to his usual. to you: the latest next to the best, for the last year. a new sport or exercise appears by itself; a new number is one more entry in `numbers` (`over` divides by another field, `only` keeps it to some sports) | `by`, `time`, `lifts`, `names`, `numbers: [{ field, over, label, better, only }]`, `parts: { tab, by }` (a tab with a row per exercise, and its enum), `weight: { tab, field }` (what he weighs, for lifts with his own weight) |
| `overall` | for you, never on the page: health as one score out of 100 over 90 days, and the points each of its six numbers has. the tab needs garmin's `vo2max`, `bedtime`, `wake_time`, `intensity_min`, `steps`, `sleep_min` and `resting_hr` | |
| `form` | one line on top of the page: how far this week is from his usual, where 50 is usual and 10 points is how far a number normally swings. half of it is one group of the page's numbers, half another | `of: [{ name, fields }, { name, fields }]`, fields that a `metrics` view has with `better` |
| `upcoming` | the next rows by a date, overdue in red, a bar for how near; `lead` before the title | `field`, `where`, `limit`, `lead` |
| `list` | rows matching `where` under a heading | `label`, `where`, `sort`, `aside` |
| `metrics` | numbers under a heading, all of each as a graph with how far it is from its usual. to you: its newest day with one verdict from the closest source of truth (garmin's `label`, its `scale` bands, its `goal`, a slow `change`, else his own 28-day history) | `label`, `metrics: [{ field, name, better, finished, change, limit, per, goal, label, scale, parts, times, tab }]`, or `tab` to show that tab's metrics. `goal` is a field holding that day's goal or need, `parts` the numbers it's made of, `times` the two datetime fields it ran between, and a metric's own `tab` the tab its field is in |
| `load` | 7 days' total against his usual weeks; never a ratio | `field`, `label` |
| `limit` | the longest session in `days` (30) and the next one's limit, `over` (10) % past it (Frandsen et al., BJSM 2025) | `field`, `where`, `days`, `over`, `label` |
| `weeks` | per sport: time per week, zones over 28 days | `by`, `fields`, `zones`, `weeks`, `label` |
| `records` | each record's best recently against its best ever | `records: [{ label, field, best, where }]`, `days`, `label` |
| `graph` | rows and the rows their refs reach, as a map he zooms and searches, each `group` a place on it | `label` |
| `cards` | every row as a card, under a heading per value of `field`: those in `first`, then any others, then those in `last`, which go quiet. a new value gets its heading by itself. `names` words a heading, `now` outlines a value's cards, `strike` crosses them out; `sort` (a date) puts the soonest first. on a card: `lead` (a number, big), `sub` under the title, `foot` at the bottom with `say` before it, `icon` and `mark` (enums) as a picture and a pill | `field`, `first`, `last`, `names`, `now`, `strike`, `sort`, `lead`, `sub`, `foot`, `say`, `icon`, `mark` |
| `bets` | his whole page: every row as a bet on a timeline, at the day it's settled (`due`), with how many came true and how sure he was. you read the same from the rows and from `calibration` | `due`, `made`, `sure`, `must`, `why`, `outcome`, `verdict` (an enum), `right` (the value that came true), `over` (rows finished without a verdict) |
| `calibration` | for you: how many came true next to how sure he said, and once `min` (10) are settled, for each confidence level | `confidence`, `verdict`, `right`, `min` |
