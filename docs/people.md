# people: links between rows, and the graph they draw

how does "ada works at acme, i met her at space week, ben introduced us" become a graph on `seniorintern.adhikrish.cloud/people` that any agent can read and write, without anyone handling ids?

**the short answer.** a field of type `ref` holds the title of a row in another tab: a person's `company` is "Acme", the name of a row in companies. the api matches the name to its row (ignoring case), creates the row if there is none, and stores the row's own spelling. the graph view walks every ref from people into companies, events and people, and returns the rows as nodes and the refs as edges. the page draws that json, and `GET /api/people/_views` returns the same json to agents. code: [`src/refs.ts`](../private/snrintern/src/refs.ts) (the rules and the graph), [`src/map`](../private/snrintern/src/map/) (the drawing).

## the objects

- **a ref field.** a field with `type: "ref"` and `to: "<tab>"`. its value is a title in that tab. `many: true` makes it a list. people has four: `company` (to companies), `met_where` (to events), `referred_by` (to people) and `knows` (to people, many).
- **a title.** the field a tab names as `title` (`name` for people, companies and events). it's what a ref holds.
- **a target tab.** a tab some ref points into. companies, events and people are all targets (people of itself).
- **a node.** one row of a tab the graph reaches: `{ id: "people/12", tab, row, label, data }`. `data` is the row's shown fields.
- **an edge.** one name in one ref field that matches a row: `{ from: "people/12", to: "companies/3", field: "company" }`.

## one write, traced

```text
the agent: POST /api/people
  { name: "Gil", company: "acme", met_where: "Space Week",
    knows: ["Ada", "Hal", "gil"] }
  │
  ├─► checkRow: types are right (a string, a list of strings)
  │
  ├─► resolve (src/refs.ts)
  │     people is a target, so "Gil" must be a free title ✓
  │     "acme"       matches companies' "Acme"  → "Acme"
  │     "Space Week" matches events' "space week" → "space week"
  │     "Ada"        matches people's "Ada"
  │     "Hal"        no row: insert people { name: "Hal" }
  │     "gil"        is this row itself: dropped
  │
  └─► insert { company: "Acme", met_where: "space week",
               knows: ["Ada", "Hal"] }    → 201

later: GET /people (or GET /api/people/_views)
  graph: people → companies, events (and people)
  nodes: every row of the three tabs
  edges: Gil→Acme, Gil→space week, Gil→Ada, Gil→Hal, ...
```

every check runs before anything is created, so a refused write (a name matching two rows, a new target that needs more than its title) leaves no stray rows.

## renames and deletes

- **a rename** (`PATCH /api/companies/3 { name: "Acme Space" }`) rewrites every ref holding "Acme", in single fields and inside lists, in one batch.
- **a delete** of a row something links to is refused with what links to it (`people.company (2 rows)`). unlink those rows, then delete.

## the page

people has no list. the page is the search and a map, drawn by [`src/map`](../private/snrintern/src/map/) with cytoscape.js, a file beside the worker like the chart library.

a **group** is the text in a person's `group` field, and on the map it is a place: its name is written large and its people stand around it. nobody keeps a list of groups. an agent writes a new word in the field, and the next load has a new place.

where everyone stands is worked out in the browser ([`lay.ts`](../private/snrintern/src/map/lay.ts)), in this order:

1. a company or an event that only one person is linked to gets no place of its own. it's written under their name with its tab's shape. once a second person is linked to it, it becomes a point.
2. the groups get patches of the map, two to a row, the largest first, each as tall as its names need. when they don't all fit, the map becomes larger than its box and opens zoomed out.
3. inside a patch, everyone pushes apart until their names fit, and the linked pull close. a shared company or event stands in the group most of its people are in.
4. whoever has no group stands along the bottom.

there is no chance in it, so the same rows always give the same map. (the graph used to be laid out by a force simulation with random starts: groups weren't visible, and every load looked different.)

names never shrink as you zoom out, and grow slowly as you zoom in. one that would land on another waits until there is room, the way street names do: groups go first, then people, then the rest. what is written under a name shows once the map is at its own size: at once on a desktop, after a tap on a group or a zoom on a phone with many people.

the names are the page's own text laid over the drawing, not cytoscape's. cytoscape draws a name that keeps its size as tiny text blown up, and a browser spaces 3px letters so badly that they run together.

tapping a group flies to it. tapping anyone else, the dot or the name, lights up what they're linked to and shows, under the map, what their row holds, a link to it and the linked names. the search lights whoever matches by anything in their row. the wheel, a pinch and the buttons zoom; dragging the background pans. where you drag a person isn't saved.

## misconceptions we hit

**wrong:** company and event are just text on a person, so the graph can group people by matching strings. **why it fails:** "Acme", "acme" and "Acme Inc" are three companies to a string match, and a company has nowhere to keep its own notes. **instead:** a company is a row, and a ref names it; the api folds case and stores one spelling.

**wrong:** links should store ids, like a database foreign key. **why it fails:** every agent would have to look up an id before each write and turn ids back into names to read a row, and agents get that wrong. **instead:** links store titles, kept honest by unique titles, renames that follow, and deletes that wait for links to go (the way a wiki links by page name).

**wrong:** the graph is a separate store the agents must keep in sync. **why it fails:** two copies drift. **instead:** the graph is computed from the rows whenever it's asked for; writing a person is writing the graph.

## predict what happens

1. **the agent writes `company: "ACME"` for a new person.** the person links to the existing "Acme"; no new company.
2. **the agent creates a company "acme" directly.** `409`: companies already has "Acme", patch that row instead.
3. **two rows share a title (written before titles had to be unique), and the agent links to it.** `409`: rename one first. nothing is created.
4. **you rename ada to "ada lovelace".** gil's `knows` now reads "ada lovelace"; the graph's edge stays.
5. **a typo, `company: "Acmee"`.** a new company "Acmee" and a second node. the api can't tell a typo from a new company; merge by fixing the person and deleting "Acmee".

## invariants

- in a target tab, no two rows share a title, ignoring case (enforced on every write through the api).
- a ref holds the exact title of an existing row, except a row that was deleted outside the api.
- the graph has one edge per name per ref field that matches a row, and never an edge from a row to itself.

## changing it safely

- **a new link:** add a `ref` field to the definition (`PUT /api/_tabs/people`, and `test/fixtures/tabs.json`); the graph picks it up. its `to` tab must exist first.
- **a new kind of node:** a new tab (hidden or not) with a title, and a ref pointing into it. it gets the next shape (`SHAPES` in `src/map/main.ts`, and its sign in `src/graph.ts`).
- **turning a text field into a ref:** change its type, then patch each row with its own value, so the api creates the targets and folds case.

## open questions

- one finger on the map pans the map, not the page, so on a phone you scroll past it from beside or above it. untested on a real phone.
- 160 made-up people in 9 groups lay out in under a fifth of a second and stay readable zoomed in. past a few hundred it hasn't been tried: the pushing apart compares every pair in a group.
