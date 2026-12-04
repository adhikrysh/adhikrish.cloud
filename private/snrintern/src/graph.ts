// The graph view's place in the page: the box the map is drawn in, with the graph (src/refs.ts) as json for the drawing code
// (src/map, a file beside the worker), a key to the shapes, the zoom buttons, and where a picked row's details go.
import { escape } from "../../../design/html.ts";
import type { Graph } from "./map/graph.ts";
import { path } from "virtual:map"; // the map's browser code, a file named after its contents

export const mapBox = (g: Graph) => `<section class="view map"><div class="graph" data-graph="${escape(JSON.stringify(g))}"></div>
<p class="map-key">${g.tabs.map((t, i) => `<span><i class="sign s${Math.min(i, 4)}"></i>${escape(t.label)}</span>`).join("")}<span class="zooms"><button type="button" data-zoom="0.67" aria-label="zoom out">−</button><button type="button" data-zoom="1.5" aria-label="zoom in">+</button><button type="button" data-zoom="0">all</button></span></p>
<div class="map-info"></div></section>`;

export const MAP_CSS = `
  .graph { position: relative; height: min(760px, 84svh); overflow: hidden; cursor: grab; }
  .names { position: absolute; inset: 0; pointer-events: none; color: var(--muted); user-select: none; -webkit-user-select: none; }
  .names div { position: absolute; left: 0; top: 0; width: max-content; text-align: center; transition: opacity .1s; } .names [hidden] { display: none; }
  .names span { display: table; margin: 0 auto; background: var(--bg); white-space: pre; } .names small { display: block; color: var(--muted); }
  .names div:not(.group) { color: var(--text); } .names div.near { color: var(--bright); z-index: 1; } .names .faded { opacity: .12; } .names .group span { background: none; }
  .graph canvas { touch-action: none; }
  .map-key { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin-top: 8px; font-size: var(--fs-tiny); color: var(--faint); }
  .map-key .zooms { display: flex; gap: 14px; margin-left: auto; }
  .map button { font: inherit; letter-spacing: inherit; color: var(--muted); background: none; border: 0; padding: 0; cursor: pointer; }
  .map button:hover, .map button:focus-visible { color: var(--hover); }
  .zooms button { font-size: var(--fs-small); } .zooms button:last-child, .linked button { text-decoration: underline; text-underline-offset: 2px; }
  /* a tab's shape, in the order of SHAPES (src/map/main.ts) */
  .sign { display: inline-block; width: 7px; height: 7px; margin-right: 5px; background: currentColor; border-radius: 1px; } .sign.s0 { border-radius: 50%; } .sign.s2 { transform: rotate(45deg) scale(.9); }
  .sign.s3 { clip-path: polygon(50% 0, 100% 100%, 0 100%); } .sign.s4 { clip-path: polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%); }
  .map-info { margin-top: 20px; }
  .map-info h2 { font-size: var(--fs-body); font-weight: 450; line-height: 1.4; margin: 0; }
  .map-info dl { margin-top: 12px; }
  .linked { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 12px; font-size: var(--fs-small); }
`;

/** The page's body plus the map's drawing code, when it has one. */
export const withMap = (body: string) => (body.includes("data-graph=") ? `${body}\n<script src="${path}"></script>` : body);
