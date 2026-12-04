// The people page's map, in the browser: cytoscape draws what the worker wrote into the page, standing where lay.ts puts it.
//   names    keep their size while you zoom, and one that would land on another waits until there is room: groups first, then
//            people, events, companies
//   hover    lights what a node is linked to and fades the rest
//   tap      a group flies there; anyone else stays lit, and under the map is what their row holds and who they're linked to
//   search   the page's own box lights whoever matches, by anything in their row
// Each tab has a shape (people circles, companies squares, events diamonds). Colours are base.css's variables, read at runtime.
import cytoscape from "cytoscape";
import type { Graph, Node } from "./graph.ts";
import { groupId, lay } from "./lay.ts";

const SHAPES = ["ellipse", "round-rectangle", "diamond", "triangle", "hexagon"], NAME = [13, 11, 11, 11, 11], DOT = [8, 5, 7, 7, 7], GROUP = -1;
const css = getComputedStyle(document.documentElement), color = (n: string) => css.getPropertyValue(n).trim(), font = getComputedStyle(document.body).fontFamily;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, pen = document.createElement("canvas").getContext("2d")!;
const measure = (text: string, size: number) => { pen.font = `380 ${size}px ${font}`; return pen.measureText(text).width; };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...inside: (globalThis.Node | string)[]) => { const e = Object.assign(document.createElement(tag), props); e.append(...inside); return e; };

function draw(box: HTMLElement) {
  const g = JSON.parse(box.dataset.graph!) as Graph, info = document.querySelector<HTMLElement>(".map-info")!, input = document.querySelector<HTMLInputElement>(".search input")!, results = document.querySelector(".results")!;
  const W = box.clientWidth, H = box.clientHeight, big = W < 560 ? 16 : 20;
  const { spots, home, groups, scale } = lay(W, H, g, (name, group) => measure(name, group ? big : NAME[0]));
  const byId = new Map(g.nodes.map((n) => [n.id, n])), kind = new Map(g.tabs.map((t, i) => [t.slug, Math.min(i, SHAPES.length - 1)])), kindOf = (n: cytoscape.NodeSingular) => n.data("kind") as number;
  const everything = (n: Node) => [n.label, ...Object.values(n.data).flat()].join(" ").toLowerCase();

  const cy = cytoscape({
    container: box, boxSelectionEnabled: false, minZoom: 0.7 / scale, maxZoom: 6, zoom: 1 / scale, pan: { x: 0, y: 0 }, layout: { name: "preset", fit: false },
    elements: [
      ...g.nodes.map((n) => ({ data: { id: n.id, label: n.label, kind: kind.get(n.tab)!, home: home.get(n.id), all: everything(n) }, position: { ...spots.get(n.id)! } })),
      ...groups.map((name) => ({ data: { id: groupId(name), label: name, kind: GROUP, home: name, all: name.toLowerCase() }, position: { ...spots.get(groupId(name))! }, grabbable: false })),
      ...g.edges.map((e, i) => ({ data: { id: `edge:${i}`, source: e.from, target: e.to }, classes: home.get(e.from) === home.get(e.to) ? "" : "across" })),
    ],
  });
  const size = (n: cytoscape.NodeSingular) => (kindOf(n) === GROUP ? big : NAME[kindOf(n)]), dot = (n: cytoscape.NodeSingular) => (kindOf(n) === GROUP ? 1 : DOT[kindOf(n)]) / cy.zoom();
  cy.style([
    { selector: "node", style: { label: "data(label)", "font-family": font, "font-size": (n: cytoscape.NodeSingular) => size(n) / cy.zoom(), width: dot, height: dot, "text-valign": "bottom", "text-margin-y": () => 4 / cy.zoom(),
      "background-color": color("--faint"), color: color("--muted"), "overlay-opacity": 0, "z-index": 1 } },
    ...SHAPES.map((shape, i) => ({ selector: `[kind = ${i}]`, style: { shape } })),
    { selector: "[kind = 0]", style: { "background-color": color("--text"), color: color("--text"), "z-index": 2, "text-background-color": color("--bg"), "text-background-opacity": 1, "text-background-padding": "0px" } },
    { selector: `[kind = ${GROUP}]`, style: { "background-opacity": 0, "text-valign": "center", "text-margin-y": 0, "text-events": "yes", "z-index": 5 } },
    { selector: "edge", style: { width: () => 1 / cy.zoom(), "line-color": color("--ghost"), "curve-style": "straight" } },
    { selector: "edge.across", style: { opacity: 0.35 } },
    { selector: ".quiet", style: { "text-opacity": 0 } },
    { selector: ".faded", style: { opacity: 0.12 } },
    { selector: "edge.near", style: { "line-color": color("--text"), opacity: 1 } },
    { selector: "node.near", style: { "text-opacity": 1, color: color("--bright") } },
  ] as unknown as cytoscape.StylesheetJson);

  /** Which names there is room for, the way a map does it. A person's dot needs its room too, a name cut by the edge waits,
   *  and a company's or an event's waits for its people's, or it would read as theirs. */
  const turn = [GROUP, 0, 2, 1, 3, 4], inTurn = cy.nodes().toArray().map((n) => n as cytoscape.NodeSingular).sort((a, b) => turn.indexOf(kindOf(a)) - turn.indexOf(kindOf(b)) || b.degree(false) - a.degree(false));
  const widths = new Map(inTurn.map((n) => [n.id(), measure(n.data("label"), size(n)) + 8]));
  const names = () => {
    cy.style().update();
    const taken = inTurn.filter((n) => kindOf(n) === 0).map((n) => { const p = n.renderedPosition(); return [p.x - 3, p.y - 4, p.x + 3, p.y + 2]; });
    cy.batch(() => { for (const n of inTurn) {
      const group = kindOf(n) === GROUP, p = n.renderedPosition(), w = widths.get(n.id())!, h = size(n) * 1.25, y = group ? p.y - h / 2 : p.y + 4, r = [p.x - w / 2, y, p.x + w / 2, y + h];
      const room = !taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]) && (kindOf(n) === 0 || (r[0] > -4 && r[2] < cy.width() + 4 && (group || !n.neighborhood("[kind = 0].quiet").length)));
      n.toggleClass("quiet", !group && !room);
      if (group || room) taken.push(r);
    } });
  };
  let frame = 0;
  cy.on("zoom resize", () => { frame ||= requestAnimationFrame(() => { frame = 0; names(); }); });
  cy.on("dragfree", names);
  names();

  // what is lit: whoever was tapped, else whoever the pointer is on, else what the search matches
  let held = "";
  const search = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean), hit = cy.nodes().filter((n) => words.every((w) => (n.data("all") as string).includes(w)));
    cy.elements().removeClass("faded near"); results.replaceChildren();
    if (!words.length) return;
    cy.elements().not(hit.union(hit.edgesWith(hit))).addClass("faded"); hit.addClass("near");
    if (hit.empty()) results.append(el("p", { className: "empty", textContent: `nothing matches "${input.value.trim()}".` }));
  };
  const light = (id: string) => {
    if (!id) return search();
    const keep = cy.getElementById(id).closedNeighborhood();
    cy.elements().removeClass("faded near").not(keep).addClass("faded"); keep.addClass("near");
  };
  const value = (v: Node["data"][string]) => { const s = Array.isArray(v) ? v.join(", ") : String(v); return /^https?:\/\//.test(s) ? el("a", { href: s, target: "_blank", rel: "noopener noreferrer", textContent: s.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") }) : s; };
  const pick = (id: string) => {
    held = id; light(id); info.replaceChildren();
    const n = byId.get(id);
    if (!n) return;
    const fields = Object.entries(n.data), linked = cy.getElementById(id).neighborhood("node").map((m) => m as cytoscape.NodeSingular);
    info.append(el("h2", {}, el("a", { href: `/${n.tab}/${n.row}`, textContent: n.label })));
    if (fields.length) info.append(el("dl", { className: "pairs" }, ...fields.flatMap(([k, v]) => [el("dt", { textContent: k.replaceAll("_", " ") }), el("dd", {}, value(v))])));
    if (linked.length) info.append(el("p", { className: "linked" }, ...linked.map((m) => el("button", { type: "button", textContent: m.data("label"), onclick: () => { pick(m.id()); cy.animate({ center: { eles: m } }, { duration: calm ? 0 : 200 }); } }))));
  };
  const fly = (name: string) => {
    const b = cy.nodes().filter((n) => n.data("home") === name).boundingBox({ includeLabels: false }), side = Math.min(60, W * 0.14);
    const zoom = Math.min((cy.width() - side * 2) / b.w, (cy.height() - 84) / b.h, 4);
    cy.animate({ zoom, pan: { x: cy.width() / 2 - ((b.x1 + b.x2) / 2) * zoom, y: 12 + cy.height() / 2 - ((b.y1 + b.y2) / 2) * zoom } }, { duration: calm ? 0 : 250 });
  };
  cy.on("tap", (e) => { if (e.target === cy) pick(""); });
  cy.on("tap", "node", (e) => { if (kindOf(e.target) === GROUP) fly(e.target.data("home")); else pick(e.target.id()); });
  cy.on("mouseover", "node", (e) => { box.style.cursor = "pointer"; if (!held && !input.value && kindOf(e.target) !== GROUP) light(e.target.id()); });
  cy.on("mouseout", "node", () => { box.style.cursor = ""; if (!held && !input.value) light(""); });
  const typed = () => pick(""), zooms = document.querySelectorAll<HTMLButtonElement>("[data-zoom]");
  input.addEventListener("input", typed);
  for (const b of zooms) b.onclick = () => {
    const by = Number(b.dataset.zoom), zoom = by ? cy.zoom() * by : 1 / scale, mid = { x: cy.width() / 2, y: cy.height() / 2 };
    cy.animate(by ? { zoom: { level: zoom, renderedPosition: mid } } : { zoom, pan: { x: 0, y: 0 } }, { duration: calm ? 0 : 200 });
  };
  search();
  return () => { input.removeEventListener("input", typed); info.replaceChildren(); cancelAnimationFrame(frame); cy.destroy(); };
}

const box = document.querySelector<HTMLElement>("[data-graph]");
if (box) document.fonts.ready.then(() => { // names are measured, so the font comes first
  // a phone turned on its side has another shape of box, so everyone stands somewhere else
  let clear = draw(box), width = box.clientWidth;
  new ResizeObserver(() => { if (box.clientWidth !== width) { width = box.clientWidth; clear(); clear = draw(box); } }).observe(box);
});
