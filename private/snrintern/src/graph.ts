// The graph view's place in the page: the box the map is drawn in, with the graph (src/refs.ts) as json for the drawing code
// (src/map, a file beside the worker), a key to the shapes, the zoom buttons, and where a picked row's details go.
import { escape } from "../../../design/html.ts";
import type { Graph } from "./map/graph.ts";
import { path } from "virtual:map"; // the map's browser code, a file named after its contents

const GLYPHS = ["●", "■", "◆", "▲", "⬢"]; // in the order of SHAPES (src/map/main.ts)

export const mapBox = (g: Graph) => `<section class="view map"><div class="graph" data-graph="${escape(JSON.stringify(g))}"></div>
<p class="map-key">${g.tabs.map((t, i) => `<span>${GLYPHS[Math.min(i, GLYPHS.length - 1)]} ${escape(t.label)}</span>`).join("")}<span class="zooms"><button type="button" data-zoom="0.67" aria-label="zoom out">−</button><button type="button" data-zoom="1.5" aria-label="zoom in">+</button><button type="button" data-zoom="0">all</button></span></p>
<div class="map-info"></div></section>`;

export const MAP_CSS = `
  .graph { height: min(600px, 84svh); overflow: hidden; cursor: grab; }
  .graph canvas { touch-action: none; }
  .map-key { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin-top: 8px; font-size: var(--fs-tiny); color: var(--faint); }
  .map-key .zooms { display: flex; gap: 14px; margin-left: auto; }
  .map button { font: inherit; letter-spacing: inherit; color: var(--muted); background: none; border: 0; padding: 0; cursor: pointer; }
  .map button:hover, .map button:focus-visible { color: var(--hover); }
  .zooms button { font-size: var(--fs-small); } .zooms button:last-child, .linked button { text-decoration: underline; text-underline-offset: 2px; }
  .map-info { margin-top: 20px; }
  .map-info h2 { font-size: var(--fs-body); font-weight: 450; line-height: 1.4; margin: 0; }
  .map-info dl { margin-top: 12px; }
  .linked { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 12px; font-size: var(--fs-small); }
`;

/** The page's body plus the map's drawing code, when it has one. */
export const withMap = (body: string) => (body.includes("data-graph=") ? `${body}\n<script src="${path}"></script>` : body);
