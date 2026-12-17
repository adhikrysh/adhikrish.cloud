# people: links between rows, and the graph they draw

how does "ada works at acme, i met her at space week, ben introduced us" become a graph on `seniorintern.adhikrish.cloud/people` that any agent can read and write, without anyone handling ids?

**the short answer.** a field of type `ref` holds the title of a row in another tab: a person's `company` is "Acme", the name of a row in companies. the api matches the name to its row (ignoring case), creates the row if there is none, and stores the row's own spelling. the graph view walks every ref from people into companies, events and people, and returns the rows as nodes and the refs as edges. the page draws that json, and `GET /api/people/_views` returns the same json to agents. code: [`src/refs.ts`](../private/snrintern/src/refs.ts) (the rules and the graph), [`src/people`](../private/snrintern/src/people/) (the drawing).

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

people has no list. the page is a map, and beside it the search and whoever you looked at. the worker sends the same graph an agent reads, and [`src/people`](../private/snrintern/src/people/) draws it in the browser (what stands where: [`network.ts`](../private/snrintern/src/people/network.ts); the map: [`map.tsx`](../private/snrintern/src/people/map.tsx)).

a **group** is the text in a person's `group` field, and on the map it is a place: its name in a pill with its people under it. nobody keeps a list of groups. an agent writes a new word in the field, and the next load has a new place.

1. a company or an event that only one person is linked to gets no place of its own. it's written under their name. once a second person is linked to it, it becomes a point between them.
2. the groups stand in rows above and below the middle, the largest first, and the shared companies and events stand in the middle, where every line has to go.
3. inside a group, whoever has a line stands nearest the middle, so a line rarely crosses a name.
4. whoever has no group stands last, under no name.

css places the names, and the lines are drawn between them afterwards. there is no chance in it, so the same rows always give the same map. (before this it was a drawing on a canvas, first pushed apart by a simulation with random starts, then by our own placing code. ordinary rows of text needed neither, and read better.)

it opens as large as fits, but never so small that a name can't be read: past that the map is taller than its box, and you drag it. the wheel and a pinch zoom, dragging moves, a double click goes back. on a phone the groups are under each other and the page scrolls like any other.

pointing at or pressing anyone lights whoever they're linked to. pressing also opens them beside the map: everything their row holds, who links to them, and a link to the row. a linked name there goes to that one. whoever you opened stays in the list, folded, until the browser tab closes. the search lights whoever matches by anything in their row, and `/people?q=<name>` opens someone.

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
- **a new kind of node:** a new tab (hidden or not) with a title, and a ref pointing into it. the map needs nothing: it stands there like a company does.
- **turning a text field into a ref:** change its type, then patch each row with its own value, so the api creates the targets and folds case.

## open questions

- 160 made-up people haven't been tried on this map. a few dozen real ones fit a laptop without zooming; past a few hundred, expect to live in the search.
- a pinch on the map on a real phone is untested. there the map has no zoom of its own, so it should zoom the page.
