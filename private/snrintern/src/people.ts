// A tab whose view is a graph (people): every row and what it's linked to, as a map drawn in the browser (src/people).
import { drawnBy } from "./browser.ts";
import { isoDay } from "./measure.ts";
import type { Data, Graph } from "./people/graph.ts";
import css from "./people/people.css?raw";
import type { Tab } from "./schema.ts";
import { path } from "virtual:people";

export const PEOPLE_CSS = css;
export const people = (tab: Tab, graph: Graph, today: number) => drawnBy(path, "people", JSON.stringify({ today: isoDay(today), hint: tab.search ?? "search", graph } satisfies Data));
