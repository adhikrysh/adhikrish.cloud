// Where everyone stands. Each group gets a patch of the map as big as its people need, two patches to a row. Inside a patch, people
// push apart until their names fit, and the ones who are linked pull close. A company or an event stands beside its person, or
// between its people, and belongs to the group most of them are in. People with no group stand along the bottom.
// There is no chance in it, so the same people always stand in the same places.
import type { Graph, Node } from "./graph.ts";

type Spot = { x: number; y: number };
export type Plan = {
  spots: Map<string, Spot>; // every node, and every group under "group:<name>"
  home: Map<string, string>; // the group each node belongs to; none: it has no group
  groups: string[]; // largest first
  scale: number; // how many times larger than the box the map is: 1 until there are more people than it has room for
};
export const groupId = (name: string) => `group:${name}`;

const LINE = 32, HEAD = 58, TAIL = 26, FOOT = 34; // a name under its dot; a group's own name; the room under its last row; a row of people without a group
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// names keep their size on the screen while the map is zoomed out to fit, so on the map they are `scale` times as wide
export function lay(boxW: number, boxH: number, g: Graph, widthOf: (name: string, group: boolean) => number): Plan {
  const people = g.nodes.filter((n) => n.tab === g.tabs[0].slug), others = g.nodes.filter((n) => n.tab !== g.tabs[0].slug);
  const near = new Map<string, string[]>(g.nodes.map((n) => [n.id, []]));
  for (const e of g.edges) { near.get(e.from)!.push(e.to); near.get(e.to)!.push(e.from); }
  const home = new Map<string, string>(), named = people.some((p) => g.group && p.data[g.group]);
  for (const p of people) { const name = named ? String(p.data[g.group!] ?? "") : "everyone"; if (name) home.set(p.id, name); }

  const inGroup = new Map<string, Node[]>();
  for (const p of people) { const name = home.get(p.id); if (name) inGroup.set(name, [...(inGroup.get(name) ?? []), p]); }
  const groups = [...inGroup.keys()].sort((a, b) => inGroup.get(b)!.length - inGroup.get(a)!.length || a.localeCompare(b));
  const loose = people.filter((p) => !home.has(p.id)), spots = new Map<string, Spot>();

  // rows of two groups, each as tall as its larger one needs; when the box is too small for them all, the map is larger than the box
  const across = Math.min(2, groups.length), rows = Array.from({ length: Math.ceil(groups.length / (across || 1)) }, (_, i) => groups.slice(i * across, i * across + across));
  const most = rows.map((r) => Math.max(...r.map((name) => inGroup.get(name)!.length)));
  const floors = most.map((n, i) => { const abreast = Math.floor(boxW / rows[i].length / 110); return HEAD + TAIL + LINE * Math.ceil(abreast > 1 ? n / abreast / 1.6 : n); }); // a narrow patch has one name to a line
  const perFoot = Math.max(1, Math.floor(boxW / 100)), foot = loose.length ? Math.ceil(loose.length / perFoot) * FOOT + 30 : 0;
  const scale = Math.max(1, (floors.reduce((a, b) => a + b, 0) + foot) / boxH), W = boxW * scale, H = boxH * scale;
  const unit = (H - foot) / (most.reduce((a, b) => a + b + 2, 0) || 1);

  let top = 0;
  rows.forEach((row, i) => {
    const h = Math.max(unit * (most[i] + 2), HEAD + TAIL + 1), w = W / row.length;
    row.forEach((name, c) => {
      const ps = inGroup.get(name)!, left = w * c, side = Math.max(Math.min(52, w * 0.25), w / 2 - ps.length * 60), box = { x1: left + side, y1: top + HEAD, x2: left + w - side, y2: top + h - TAIL };
      const mid = { x: left + w / 2, y: (box.y1 + box.y2) / 2 }, names = ps.map((p) => (widthOf(p.label, false) + 10) * scale), at = new Map(ps.map((p, n) => [p.id, n]));
      const xy = ps.map((_, n) => { const turn = n * 2.4, d = Math.sqrt((n + 0.5) / ps.length); return { x: mid.x + (Math.cos(turn) * d * (box.x2 - box.x1)) / 2, y: mid.y + (Math.sin(turn) * d * (box.y2 - box.y1)) / 2 }; });
      const pairs = g.edges.flatMap((e) => { const a = at.get(e.from), b = at.get(e.to); return a === undefined || b === undefined ? [] : [[a, b]]; });
      for (let t = 0; t < (ps.length > 60 ? 120 : 600); t++) {
        for (const [a, b] of pairs) {
          const dx = xy[b].x - xy[a].x, dy = xy[b].y - xy[a].y, d = Math.hypot(dx, dy) || 1, pull = ((d - 70) / d) * 0.01;
          xy[a].x += dx * pull; xy[a].y += dy * pull; xy[b].x -= dx * pull; xy[b].y -= dy * pull;
        }
        for (let n = 0; n < ps.length; n++) for (let m = 0; m < n; m++) {
          const dx = xy[n].x - xy[m].x, dy = xy[n].y - xy[m].y, overX = (names[n] + names[m]) / 2 + 6 - Math.abs(dx), overY = LINE - Math.abs(dy);
          if (overX <= 0 || overY <= 0) continue;
          if (overX < overY * 1.6) { const s = (dx < 0 ? -1 : 1) * overX * 0.25; xy[n].x += s; xy[m].x -= s; }
          else { const s = (dy < 0 ? -1 : 1) * overY * 0.25; xy[n].y += s; xy[m].y -= s; }
        }
        xy.forEach((p, n) => { const half = Math.min(names[n], w) / 2; p.x = clamp(clamp(p.x, box.x1, box.x2), left + half, left + w - half); p.y = clamp(p.y, box.y1, box.y2); });
      }
      ps.forEach((p, n) => spots.set(p.id, xy[n]));
      const half = (widthOf(name, true) / 2 + 4) * scale;
      spots.set(groupId(name), { x: clamp(mid.x, half, Math.max(half, W - half)), y: Math.max(14 * scale, Math.min(...xy.map((p) => p.y)) - 32) });
    });
    top += h;
  });
  const alongTheBottom = (id: string, i: number, n: number, y: number) => spots.set(id, { x: (((i % perFoot) + 0.5) * W) / Math.min(perFoot, n), y: y + Math.floor(i / perFoot) * FOOT });
  loose.forEach((p, i) => alongTheBottom(p.id, i, loose.length, H - foot + 20));

  // a company, an event, and whatever only they are linked to: placed once something beside them is
  const beside = new Map<string, number>();
  for (let left = others, placed = true; left.length && placed; ) {
    const ready = left.map((o) => ({ o, by: near.get(o.id)!.filter((id) => spots.has(id)) })).filter((x) => x.by.length);
    for (const { o, by } of ready) {
      const votes = new Map<string, number>();
      for (const id of by) { const h = home.get(id); if (h) votes.set(h, (votes.get(h) ?? 0) + 1); }
      const h = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0], mine = by.filter((id) => home.get(id) === h), around = (h && mine.length ? mine : by).map((id) => spots.get(id)!);
      if (h) home.set(o.id, h);
      const first = (h && mine.length ? mine : by)[0], n = beside.get(first) ?? 0, x = mean(around.map((p) => p.x)), y = mean(around.map((p) => p.y));
      beside.set(first, n + 1);
      spots.set(o.id, around.length > 1 ? { x: x + n * 12, y } : { x: x + (n % 2 ? -16 : 16) * (1 + Math.floor(n / 2) * 0.7), y });
    }
    placed = ready.length > 0;
    left = left.filter((o) => !spots.has(o.id));
  }
  const alone = others.filter((o) => !spots.has(o.id));
  alone.forEach((o, i) => alongTheBottom(o.id, i, alone.length, H - 8));
  return { spots, home, groups: named ? groups : [], scale };
}
