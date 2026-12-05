// What the map draws, worked out from the rows and the links between them.
import { DATA } from "../shared/page.ts";
import { matches } from "../shared/search.tsx";
import type { Data, Graph, Node } from "./graph.ts";

export const { graph, hint } = DATA as Data;
export const byId = new Map(graph.nodes.map((n) => [n.id, n]));
const isPerson = (n: Node) => n.tab === graph.tabs[0].slug;
export const labelOf = (n: Node) => graph.tabs.find((t) => t.slug === n.tab)!.label;

/** Everyone and everything each one is linked to, whichever of them says so. */
export const near = new Map<string, Set<string>>(graph.nodes.map((n) => [n.id, new Set()]));
for (const { from, to } of graph.edges) { near.get(from)!.add(to); near.get(to)!.add(from); }

const people = graph.nodes.filter(isPerson);
/** A company or an event that only one person has is told about them; one that several share stands on the map, between them. */
export const shared = graph.nodes.filter((n) => !isPerson(n) && near.get(n.id)!.size !== 1);
const standing = new Set([...people, ...shared].map((n) => n.id));

/** What is written under a name: the first company or event they have, in the tabs' order. */
export const under = (n: Node) => graph.tabs.slice(1).flatMap((t) => graph.edges.filter((e) => e.from === n.id && byId.get(e.to)!.tab === t.slug).map((e) => byId.get(e.to)!.label))[0];

/** Who stands together: each value of the tab's group, the largest first, then whoever has none. The linked are first, as they stand nearest the middle. */
const groupOf = (n: Node) => String((graph.group && n.data[graph.group]) ?? "");
export const groups = [...new Set(people.map(groupOf))]
  .map((name) => ({ name, people: people.filter((p) => groupOf(p) === name).sort((a, b) => Number(linked(b)) - Number(linked(a))) }))
  .sort((a, b) => Number(!a.name) - Number(!b.name) || b.people.length - a.people.length || a.name.localeCompare(b.name));
function linked(n: Node) { return [...near.get(n.id)!].some((id) => standing.has(id)); }

/** The lines, each once. */
export const lines = [...new Set(graph.edges.map((e) => [e.from, e.to].sort().join(" ")))].map((pair) => pair.split(" ")).filter((ends) => ends.every((id) => standing.has(id)));

/** Someone and whoever they're linked to; on the map, what only one person has is that person. */
export const around = (id: string) => new Set([id, ...near.get(id)!].filter((x) => standing.has(x)));

const said = new Map(graph.nodes.map((n) => [n.id, [n.label, ...Object.values(n.data).flat()].join(" ")]));
/** Everyone and everything with every word typed somewhere in their row: names that have it first. */
export const search = (typed: string) => graph.nodes.filter((n) => matches(said.get(n.id)!, typed)).sort((a, b) => Number(matches(b.label, typed)) - Number(matches(a.label, typed)));
