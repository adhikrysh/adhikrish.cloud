// The people page's map, in the browser: cytoscape draws the dots and lines the worker wrote into the page, standing where lay.ts puts
// them, and the names are the page's own text laid over it. (cytoscape draws a name that keeps its size as tiny text blown up, and its
// letters run together.)
//   names    keep their size while the map is zoomed out, and grow slowly as you zoom in; one that would land on another waits for room
//   under    a name is whatever only that person has, a company or an event, once the map is at its own size
//   hover    lights what a node is linked to and fades the rest
//   tap      a dot or its name: a group flies there; anyone else stays lit, and under the map is what their row holds and who they're linked to
//   search   the page's own box lights whoever matches, by anything in their row or under their name
// Each tab has a shape (people circles, companies squares, events diamonds). Colours are base.css's variables, read at runtime.
import cytoscape from "cytoscape";
import type { Graph, Node } from "./graph.ts";
import { groupId, lay, owned, type Room } from "./lay.ts";

const SHAPES = ["ellipse", "round-rectangle", "diamond", "triangle", "hexagon"], SIGN = 12, DOT = [8, 8, 10, 10, 10], GROUP = -1;
const NAME = 13, NOTE = 11, TALL = 1.3, BELOW = 6, WIDE = 150; // a person's name, anything else's; a line's height; from a dot's middle to its name; a longer name takes two lines; SIGN, a tab's shape before what is written under a name
const css = getComputedStyle(document.documentElement), color = (n: string) => css.getPropertyValue(n).trim(), font = getComputedStyle(document.body).fontFamily;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, pen = document.createElement("canvas").getContext("2d")!;
const measure = (text: string, size: number) => { pen.font = `380 ${size}px ${font}`; return pen.measureText(text).width; };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...inside: (globalThis.Node | string)[]) => { const e = Object.assign(document.createElement(tag), props); e.append(...inside); return e; };

/** A name in lines no wider than WIDE; the first has `less` of it. */
const wrap = (text: string, size: number, less = 0) => text.split(/\s+/).reduce<string[]>((lines, word) => { const last = lines.at(-1); if (last !== undefined && measure(`${last} ${word}`, size) <= WIDE - (lines.length === 1 ? less : 0)) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word); return lines; }, []);

function draw(box: HTMLElement, picked = "") {
  const g = JSON.parse(box.dataset.graph!) as Graph, info = document.querySelector<HTMLElement>(".map-info")!, input = document.querySelector<HTMLInputElement>(".search input")!, results = document.querySelector(".results")!;
  const W = box.clientWidth, H = box.clientHeight, big = W < 560 ? 16 : 20;
  const byId = new Map(g.nodes.map((n) => [n.id, n])), kind = new Map(g.tabs.map((t, i) => [t.slug, Math.min(i, SHAPES.length - 1)])), kindOf = (n: cytoscape.NodeSingular) => n.data("kind") as number;
  const under = owned(g), has = (id: string) => g.nodes.filter((n) => under.get(n.id) === id), everything = (n: Node) => [n.label, ...Object.values(n.data).flat()].join(" ").toLowerCase();
  const sizeOf = (n: Node) => (kind.get(n.tab) === 0 ? NAME : NOTE), words = new Map(g.nodes.filter((n) => !under.has(n.id)).map((n) => [n.id, { name: wrap(n.label, sizeOf(n)), notes: has(n.id).flatMap((x) => wrap(x.label, NOTE, SIGN).map((text, i) => ({ text, sign: i ? -1 : kind.get(x.tab)! }))) }]));
  const room = (id: string): Room => {
    const t = words.get(id)!, size = sizeOf(byId.get(id)!), name = { w: Math.max(...t.name.map((l) => measure(l, size))), h: BELOW + t.name.length * size * TALL };
    return { name, full: { w: Math.max(name.w, ...t.notes.map((l) => measure(l.text, NOTE) + (l.sign < 0 ? 0 : SIGN))), h: name.h + t.notes.length * NOTE * TALL } };
  };
  const { spots, home, groups, scale } = lay(W, H, g, room), rest = 1 / scale;

  const cy = cytoscape({
    container: box, boxSelectionEnabled: false, minZoom: 0.7 * rest, maxZoom: 3, zoom: rest, pan: { x: 0, y: 0 }, layout: { name: "preset", fit: false },
    elements: [
      ...[...words.keys()].map((id) => byId.get(id)!).map((n) => ({ data: { id: n.id, label: n.label, kind: kind.get(n.tab)!, home: home.get(n.id), all: [n, ...has(n.id)].map(everything).join(" ") }, position: { ...spots.get(n.id)! } })),
      ...groups.map((name) => ({ data: { id: groupId(name), label: name, kind: GROUP, home: name, all: name.toLowerCase() }, position: { ...spots.get(groupId(name))! }, grabbable: false })),
      ...g.edges.filter((e) => !under.has(e.from) && !under.has(e.to)).map((e, i) => ({ data: { id: `edge:${i}`, source: e.from, target: e.to } })),
    ],
  });
  const grown = () => Math.sqrt(Math.max(1, cy.zoom())), dot = (n: cytoscape.NodeSingular) => (kindOf(n) === GROUP ? 1 : DOT[kindOf(n)] * grown()) / cy.zoom();
  cy.style([
    { selector: "node", style: { width: dot, height: dot, "background-color": color("--muted"), "overlay-opacity": 0 } },
    ...SHAPES.map((shape, i) => ({ selector: `[kind = ${i}]`, style: { shape } })),
    { selector: "[kind = 0]", style: { "background-color": color("--text") } },
    { selector: `[kind = ${GROUP}]`, style: { "background-opacity": 0, events: "no" } },
    { selector: "edge", style: { width: () => 1 / cy.zoom(), "line-color": color("--ghost"), "curve-style": "straight" } },
    { selector: ".faded", style: { opacity: 0.12 } },
    { selector: "edge.near", style: { "line-color": color("--text") } },
  ] as unknown as cytoscape.StylesheetJson);

  // the names: one block of text each, moved to its dot every time the map is drawn
  const over = box.appendChild(el("div", { className: "names", ariaHidden: "true" }));
  const tags = cy.nodes().map((n) => n as cytoscape.NodeSingular).sort((a, b) => kindOf(a) - kindOf(b) || b.degree(false) - a.degree(false)).map((node) => {
    const group = kindOf(node) === GROUP, t = words.get(node.id()), size = group ? big : kindOf(node) === 0 ? NAME : NOTE, line = (text: string, sign = -1) => el("span", {}, ...(sign < 0 ? [] : [el("i", { className: `sign s${sign}` })]), text), notes = el("small", {}, ...(t?.notes ?? []).map((l) => line(l.text, l.sign)));
    const tag = over.appendChild(el("div", { className: group ? "group" : kindOf(node) === 0 ? "person" : "" }, ...(t?.name ?? [node.data("label") as string]).map((text) => line(text)), notes));
    tag.style.lineHeight = String(TALL); notes.style.fontSize = `${NOTE / size}em`;
    const alone = t ? room(node.id()) : undefined, plain = { w: measure(node.data("label"), size), h: size * TALL };
    return { node, group, tag, notes, size, name: alone?.name ?? plain, full: alone?.full ?? plain, at: [0, 0, 0, 0], shown: true };
  });
  const names = () => {
    const k = grown(), noted = cy.zoom() > 0.97, taken = tags.filter((t) => kindOf(t.node) === 0).map((t) => { const p = t.node.renderedPosition(); return { of: t, r: [p.x - 3, p.y - 3, p.x + 3, p.y + 2] }; });
    for (const t of tags) {
      const p = t.node.renderedPosition(), near = t.node.hasClass("near"), full = noted || near, s = full ? t.full : t.name, w = s.w * k, y = t.group ? p.y - t.name.h / 2 : p.y + BELOW * k, h = (s.h - (t.group ? 0 : BELOW)) * k;
      t.at = [p.x - w / 2, y, p.x + w / 2, y + h];
      const [x1, y1, x2, y2] = t.at;
      t.shown = t.group || near || !taken.some((o) => o.of !== t && x1 + 1 < o.r[2] && x2 - 1 > o.r[0] && y1 + 1 < o.r[3] && y2 - 1 > o.r[1]);
      if (t.shown) taken.push({ of: t, r: t.at });
      t.tag.style.cssText += `;font-size:${t.size * (t.group ? 1 : k)}px;transform:translate(${p.x.toFixed(1)}px,${y.toFixed(1)}px) translateX(-50%)`;
      t.tag.hidden = !t.shown; t.notes.hidden = !full; t.tag.classList.toggle("near", near); t.tag.classList.toggle("faded", t.node.hasClass("faded"));
    }
  };
  cy.on("zoom", () => { cy.style().update(); });
  cy.on("render", names);
  names();
  /** What is at a place on the map: a dot, or the name it goes by. */
  const at = (e: cytoscape.EventObject): string => {
    if (e.target !== cy && e.target.isNode()) return e.target.id();
    const { x, y } = e.renderedPosition;
    return tags.find((t) => t.shown && x >= t.at[0] - 4 && x <= t.at[2] + 4 && y >= t.at[1] - 4 && y <= t.at[3] + 2)?.node.id() ?? "";
  };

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
    const keep = cy.getElementById(under.get(id) ?? id).closedNeighborhood();
    cy.elements().removeClass("faded near").not(keep).addClass("faded"); keep.addClass("near");
  };
  const value = (v: Node["data"][string]) => { const s = Array.isArray(v) ? v.join(", ") : String(v); return /^https?:\/\//.test(s) ? el("a", { href: s, target: "_blank", rel: "noopener noreferrer", textContent: s.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") }) : s; };
  const pick = (id: string) => {
    held = id; light(id); info.replaceChildren();
    const n = byId.get(id);
    if (!n) return;
    const fields = Object.entries(n.data), linked = [...new Set(g.edges.flatMap((e) => (e.from === id ? [e.to] : e.to === id ? [e.from] : [])))].map((x) => byId.get(x)!);
    info.append(el("h2", {}, el("a", { href: `/${n.tab}/${n.row}`, textContent: n.label })));
    if (fields.length) info.append(el("dl", { className: "pairs" }, ...fields.flatMap(([k, v]) => [el("dt", { textContent: k.replaceAll("_", " ") }), el("dd", {}, value(v))])));
    if (linked.length) info.append(el("p", { className: "linked" }, ...linked.map((m) => el("button", { type: "button", textContent: m.label, onclick: () => { pick(m.id); cy.animate({ center: { eles: cy.getElementById(under.get(m.id) ?? m.id) } }, { duration: calm ? 0 : 200 }); } }))));
  };
  const fly = (name: string) => {
    // everyone in the group with their names, never so far in that it's one person and the dark
    const all = tags.filter((t) => t.node.data("home") === name).map((t) => { const p = t.node.position(); return { x1: p.x - t.full.w / 2, x2: p.x + t.full.w / 2, y1: p.y - 14, y2: p.y + t.full.h }; });
    const x1 = Math.min(...all.map((b) => b.x1)), x2 = Math.max(...all.map((b) => b.x2)), y1 = Math.min(...all.map((b) => b.y1)), y2 = Math.max(...all.map((b) => b.y2));
    const zoom = Math.max(Math.min((cy.width() - 16) / (x2 - x1), (cy.height() - 24) / (y2 - y1), 1.8), 1), tall = (y2 - y1) * zoom > cy.height() - 24; // what is under a name shows from 1
    cy.animate({ zoom, pan: { x: cy.width() / 2 - ((x1 + x2) / 2) * zoom, y: tall ? 44 - y1 * zoom : cy.height() / 2 - ((y1 + y2) / 2) * zoom } }, { duration: calm ? 0 : 250 });
  };
  cy.on("tap", (e) => { const id = at(e), group = groups.find((name) => groupId(name) === id); if (group) fly(group); else pick(id); });
  let on = "";
  cy.on("mousemove", (e) => { const id = at(e); if (id === on) return; on = id; box.style.cursor = id ? "pointer" : ""; if (!held && !input.value) light(byId.has(id) ? id : ""); });
  cy.on("mouseout", (e) => { if (e.target === cy && on) { on = ""; box.style.cursor = ""; if (!held && !input.value) light(""); } });
  const typed = () => pick(""), zooms = document.querySelectorAll<HTMLButtonElement>("[data-zoom]");
  input.addEventListener("input", typed);
  for (const b of zooms) b.onclick = () => {
    const by = Number(b.dataset.zoom), zoom = Math.min(by ? cy.zoom() * by : rest, cy.maxZoom()), mid = { x: cy.width() / 2, y: cy.height() / 2 };
    // closer is closer to someone: the middle of the map is often the gap between two groups
    const far = (n: cytoscape.NodeSingular) => Math.hypot(n.renderedPosition().x - mid.x, n.renderedPosition().y - mid.y), who = tags.filter((t) => !t.group).map((t) => t.node).sort((a, b) => far(a) - far(b))[0]?.position();
    cy.animate(by > 1 && who ? { zoom, pan: { x: mid.x - who.x * zoom, y: mid.y - who.y * zoom } } : by ? { zoom: { level: zoom, renderedPosition: mid } } : { zoom, pan: { x: 0, y: 0 } }, { duration: calm ? 0 : 200 });
  };
  if (picked) pick(picked); else search();
  return () => { input.removeEventListener("input", typed); over.remove(); cy.destroy(); return held; }; // whoever is picked, for the map drawn next
}

const box = document.querySelector<HTMLElement>("[data-graph]");
if (box) document.fonts.ready.then(() => { // names are measured, so the font comes first
  // a phone turned on its side has another shape of box, so everyone stands somewhere else; a box with no width has nowhere to stand
  let clear = draw(box), width = box.clientWidth;
  const fit = () => { if (box.clientWidth && box.clientWidth !== width) { width = box.clientWidth; clear = draw(box, clear()); } };
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(box); // on the next frame: cytoscape watches the box too, and can't start to while it is being told of a change
});
