// Where everyone stands. A company or an event only one person has is written under their name, so it needs no place of its own; one
// that several share stands among them, in the group most of them are in. Each group gets a patch of the map as big as its names
// need, two patches to a row. Inside a patch everyone pushes apart until their names fit, and the linked pull close. People with no
// group stand along the bottom. There is no chance in it, so the same people always stand in the same places.
import type { Graph, Node } from "./graph.ts";

type Spot = { x: number; y: number };
type Size = { w: number; h: number };
/** The room a node's words take below its dot, on the screen: its name alone, and with what is written under it. */
export type Room = { name: Size; full: Size };
export type Plan = {
  spots: Map<string, Spot>; // every node with a place of its own, and every group under "group:<name>"
  home: Map<string, string>; // the group each of them belongs to; none: it has no group
  groups: string[]; // largest first
  scale: number; // how many times larger than the box the map is: 1 until there are more names than it has room for
};
export const groupId = (name: string) => `group:${name}`;

const HEAD = 52, TAIL = 14, GAP = 12, OVER = 6; // a group's own name; the room under its last name; between two names; a dot's top half
const FULLEST = 1.75; // past this many names there is no size of map that shows them all at once, so some wait for a zoom
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

const neighbours = (g: Graph) => {
  const near = new Map<string, string[]>(g.nodes.map((n) => [n.id, []]));
  for (const e of g.edges) { near.get(e.from)!.push(e.to); near.get(e.to)!.push(e.from); }
  return near;
};
/** What is written under a person instead of standing on its own: everything that only they are linked to. */
export function owned(g: Graph): Map<string, string> {
  const near = neighbours(g), people = new Set(g.nodes.filter((n) => n.tab === g.tabs[0].slug).map((n) => n.id)), out = new Map<string, string>();
  for (const n of g.nodes) { const by = new Set(near.get(n.id)!); if (!people.has(n.id) && by.size === 1 && people.has([...by][0])) out.set(n.id, [...by][0]); }
  return out;
}

/** Rows of names, left to right, as many to a row as fit: the least height they need. */
function shelves(sizes: Size[], width: number): { at: Spot[]; height: number } {
  const rows: { items: number[]; w: number; h: number }[] = [];
  sizes.forEach((s, i) => {
    const last = rows.at(-1);
    if (last && last.w + GAP + s.w <= width) { last.items.push(i); last.w += GAP + s.w; last.h = Math.max(last.h, s.h); } else rows.push({ items: [i], w: s.w, h: s.h });
  });
  const at: Spot[] = []; let y = 0;
  for (const r of rows) { const space = (width - r.w) / (r.items.length + 1); let x = space; for (const i of r.items) { at[i] = { x: x + sizes[i].w / 2, y: y + sizes[i].h / 2 }; x += sizes[i].w + GAP + space; } y += r.h + GAP; }
  return { at, height: y };
}

export function lay(boxW: number, boxH: number, g: Graph, roomOf: (id: string) => Room): Plan {
  const under = owned(g), near = neighbours(g), home = new Map<string, string>(), spots = new Map<string, Spot>();
  const people = g.nodes.filter((n) => n.tab === g.tabs[0].slug), things = g.nodes.filter((n) => n.tab !== g.tabs[0].slug && !under.has(n.id));
  const named = people.some((p) => g.group && p.data[g.group]);
  for (const p of people) { const name = named ? String(p.data[g.group!] ?? "") : "everyone"; if (name) home.set(p.id, name); }
  for (let found = true; found; ) { // a company known only through an event finds its group once the event has
    found = false;
    for (const t of things.filter((x) => !home.has(x.id))) {
      const votes = new Map<string, number>();
      for (const id of near.get(t.id)!) { const h = home.get(id); if (h) votes.set(h, (votes.get(h) ?? 0) + 1); }
      const most = [...votes].sort((a, b) => b[1] - a[1])[0];
      if (most) { home.set(t.id, most[0]); found = true; }
    }
  }
  const inGroup = new Map<string, Node[]>(), loose = [...people, ...things].filter((n) => !home.has(n.id));
  for (const n of [...people, ...things]) { const name = home.get(n.id); if (name) inGroup.set(name, [...(inGroup.get(name) ?? []), n]); }
  const groups = [...inGroup.keys()].sort((a, b) => inGroup.get(b)!.length - inGroup.get(a)!.length || a.localeCompare(b));
  const across = Math.min(2, groups.length) || 1, rows = Array.from({ length: Math.ceil(groups.length / across) }, (_, i) => groups.slice(i * across, i * across + across));

  // names keep their size on the screen while the map is zoomed out to fit, so on the map they are `scale` times as large; what is
  // written under them shows once the map is at its own size. the scale is the least that has room for both
  let scale = 1;
  const needs = (n: Node, scale: number): Size => { const r = roomOf(n.id), s = Math.min(scale, FULLEST); return { w: Math.max(r.name.w * s, r.full.w), h: Math.max((OVER + r.name.h) * s, OVER + r.full.h) }; };
  const dotAt = (y: number, h: number) => y - h / 2 + OVER * Math.min(scale, FULLEST); // a name hangs from its dot
  const inside = (row: string[], scale: number) => (boxW * scale) / row.length - 2 * GAP;
  const plan = (scale: number) => {
    const floors = rows.map((row) => HEAD + TAIL + Math.max(...row.map((name) => { const s = inGroup.get(name)!.map((n) => needs(n, scale)), w = inside(row, scale), tight = shelves(s, w); return tight.height * (tight.height > Math.max(...s.map((x) => x.h)) + GAP ? 1.08 : 1); })));
    const foot = loose.length ? shelves(loose.map((n) => needs(n, scale)), boxW * scale - 2 * GAP).height + 2 * GAP : 0;
    return { floors, foot, all: floors.reduce((a, b) => a + b, 0) + foot };
  };
  let p = plan(scale);
  for (let i = 0; i < 40 && p.all > boxH * scale + 0.5; i++) { scale = Math.max(scale + 0.02, Math.min(p.all / boxH, scale * 1.06)); p = plan(scale); }
  const W = boxW * scale, H = Math.max(boxH * scale, p.all), stretch = (H - p.foot) / (p.all - p.foot || 1);

  let top = 0;
  rows.forEach((row, i) => {
    const h = p.floors[i] * stretch, w = W / row.length;
    row.forEach((name, c) => {
      const ns = inGroup.get(name)!, size = ns.map((n) => needs(n, scale)), at = new Map(ns.map((n, k) => [n.id, k]));
      const box = { x1: w * c + GAP, y1: top + HEAD, x2: w * (c + 1) - GAP, y2: top + h - TAIL }, mid = { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 };
      // few people stand close together in the middle of a wide patch
      const reach = Math.min((box.x2 - box.x1) / 2, Math.max(...size.map((s) => s.w / 2), Math.sqrt(size.reduce((a, s) => a + (s.w + GAP) * (s.h + GAP), 0)) * 0.95));
      const keep = (q: Spot, s: Size) => { q.x = clamp(q.x, Math.min(mid.x, mid.x - reach + s.w / 2), Math.max(mid.x, mid.x + reach - s.w / 2)); q.y = clamp(q.y, Math.min(mid.y, box.y1 + s.h / 2), Math.max(mid.y, box.y2 - s.h / 2)); };
      let xy = ns.map((_, n) => { const turn = n * 2.4, d = Math.sqrt((n + 0.5) / ns.length); return { x: mid.x + Math.cos(turn) * d * reach, y: mid.y + (Math.sin(turn) * d * (box.y2 - box.y1)) / 2 }; });
      const pairs = g.edges.flatMap((e) => { const a = at.get(e.from), b = at.get(e.to); return a === undefined || b === undefined ? [] : [[a, b]]; });
      const over = (n: number, m: number) => ({ x: (size[n].w + size[m].w) / 2 + GAP - Math.abs(xy[n].x - xy[m].x), y: (size[n].h + size[m].h) / 2 + 4 - Math.abs(xy[n].y - xy[m].y) });
      for (let t = 0; t < (ns.length > 60 ? 150 : 800); t++) {
        if (t < 500) for (const [a, b] of pairs) {
          const dx = xy[b].x - xy[a].x, dy = xy[b].y - xy[a].y, d = Math.hypot(dx, dy) || 1, pull = ((d - 80) / d) * 0.01;
          xy[a].x += dx * pull; xy[a].y += dy * pull; xy[b].x -= dx * pull; xy[b].y -= dy * pull;
        }
        for (let n = 0; n < ns.length; n++) for (let m = 0; m < n; m++) {
          const o = over(n, m);
          if (o.x <= 0 || o.y <= 0) continue;
          if (o.x < o.y) { const s = (xy[n].x < xy[m].x ? -1 : 1) * o.x * 0.25; xy[n].x += s; xy[m].x -= s; } else { const s = (xy[n].y < xy[m].y ? -1 : 1) * o.y * 0.25; xy[n].y += s; xy[m].y -= s; }
        }
        xy.forEach((q, n) => keep(q, size[n]));
      }
      // pushed into a corner and still on top of each other: plain rows, which are known to fit
      if (ns.some((_, n) => ns.some((_, m) => { if (m >= n) return false; const o = over(n, m); return o.x > GAP && o.y > 4; }))) {
        const s = shelves(size, box.x2 - box.x1), spare = Math.max(0, box.y2 - box.y1 - s.height) / 2;
        xy = s.at.map((q) => ({ x: box.x1 + q.x, y: box.y1 + spare + q.y }));
      }
      ns.forEach((n, k) => spots.set(n.id, { x: xy[k].x, y: dotAt(xy[k].y, size[k].h) }));
      spots.set(groupId(name), { x: mid.x, y: Math.max(top + 24, Math.min(...xy.map((q, k) => q.y - size[k].h / 2)) - 24) });
    });
    top += h;
  });
  const last = shelves(loose.map((n) => needs(n, scale)), W - 2 * GAP);
  loose.forEach((n, k) => spots.set(n.id, { x: GAP + last.at[k].x, y: dotAt(H - p.foot + 2 * GAP + last.at[k].y, needs(n, scale).h) }));
  return { spots, home, groups: named ? groups : [], scale: H / boxH };
}
