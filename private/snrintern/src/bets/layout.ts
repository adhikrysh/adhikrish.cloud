// Where everything on the timeline goes: a view is the stretch of time in sight, and placing is fitting bets into its width.
import { at, DAY, MONTHS, TODAY } from "../shared/dates.ts";
import type { Dated } from "./bet.ts";

export type View = { from: number; to: number };
export const CARD = { width: 230, height: 124, stem: 46 };
export const CLOSEST = 30 * DAY;
const NOW = at(TODAY), APART = 20, TOUCHING = 36, TICK = 74, EDGE = 24;

type Card = { b: Dated; x: number; left: number; side: 1 | -1; level: number };
type Placed = { cards: Card[]; groups: { x: number; bets: Dated[] }[] };

/** Who gets written out: the next due first, then the latest settled. The rest are dots, and dots that touch are one group. */
export function place(bets: Dated[], view: View, width: number, levels: number): Placed {
  const x = (b: Dated) => ((at(b.due) - view.from) / (view.to - view.from)) * width;
  const rank = (b: Dated) => (b.over ? 1e15 - at(b.due) : at(b.due));
  const seen = bets.filter((b) => x(b) >= 0 && x(b) <= width);

  const cards: Card[] = [];
  for (const b of [...seen].sort((p, q) => rank(p) - rank(q))) {
    const left = Math.max(EDGE, Math.min(width - CARD.width - EDGE, x(b) - 12));
    const above = cards.filter((c) => c.side > 0).length;
    const sides = above > cards.length / 2 ? ([-1, 1] as const) : ([1, -1] as const);
    const spots = Array.from({ length: levels }, (_, level) => sides.map((side): Card => ({ b, x: x(b), left, side, level }))).flat();
    const free = spots.find((spot) => cards.every((c) => c.side !== spot.side || clear(c, spot)));
    if (free) cards.push(free);
  }

  const groups: Placed["groups"] = [];
  for (const b of seen.filter((s) => !cards.some((c) => c.b === s)).sort((p, q) => x(p) - x(q))) {
    const last = groups.at(-1);
    if (last && x(b) - last.x < TOUCHING) last.bets.push(b);
    else groups.push({ x: x(b), bets: [b] });
  }
  const crowded = groups.filter((g) => g.bets.length > 1).length > 2; // then one row of cards is enough
  return crowded && levels > 1 ? place(bets, view, width, 1) : { cards, groups };
}

/** Two cards on one side don't cover each other, and the nearer one doesn't cover the other's stem. */
function clear(a: Card, b: Card) {
  if (a.level === b.level) return Math.abs(a.left - b.left) >= CARD.width + APART;
  const [near, far] = a.level < b.level ? [a, b] : [b, a];
  return far.x < near.left - APART / 2 || far.x > near.left + CARD.width + APART / 2;
}

/** The whole life of the bets. */
export function whole(bets: Dated[]): View {
  const times = [NOW, ...bets.map((b) => at(b.due))];
  const from = Math.min(...times), to = Math.max(...times), room = Math.max(60 * DAY, (to - from) * 0.08);
  return { from: from - room, to: to + room };
}

/** What to open on: the widest look where every bet is written out, or failing that, where they can be told apart. */
export function opening(bets: Dated[], width: number, levels: number): View {
  const all = whole(bets), views = [all];
  for (let span = all.to - NOW; span > 3 * CLOSEST; span *= 0.93) views.push({ from: NOW - span * 0.1, to: NOW + span * 0.9 });
  const tried = views.map((view) => ({ view, ...place(bets, view, width, levels) })).filter((v) => v.cards.length);
  const found = tried.find((v) => !v.groups.length) ?? tried.slice(1).find((v) => v.groups.every((g) => g.bets.length === 1));
  return found?.view ?? { from: NOW - CLOSEST / 3, to: NOW + 3 * CLOSEST };
}

export function ticks(view: View, width: number) {
  const month = (30.4 * DAY * width) / (view.to - view.from);
  const step = [1, 3, 6, 12, 24, 60, 120].find((months) => months * month > TICK) ?? 240;
  const first = new Date(view.from), out: { time: number; text: string; year: boolean }[] = [];
  let n = Math.ceil((first.getUTCFullYear() * 12 + first.getUTCMonth() + 1) / step) * step;
  for (let time; (time = Date.UTC(Math.floor(n / 12), n % 12)) <= view.to; n += step)
    out.push({ time, text: n % 12 ? MONTHS[n % 12] : String(Math.floor(n / 12)), year: n % 12 === 0 });
  return out;
}
