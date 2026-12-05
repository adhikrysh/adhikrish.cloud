// How a bet reads.
import { ago, at, DAY, full, short, TODAY } from "../shared/dates.ts";
import type { Bet } from "./model.ts";

/** A bet with the day it's settled: what a timeline can show. */
export type Dated = Bet & { due: string };
export const soonest = (a: Dated, b: Dated) => a.due.localeCompare(b.due);

/** "12 days", "5 months", "2.5 years" */
const span = (days: number) => {
  const [n, unit] = days < 60 ? [days, "day"] : days < 700 ? [Math.round(days / 30.4), "month"] : [Math.round(days / 36.525) / 10, "year"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};
export const isLate = (b: Bet) => !b.over && b.due !== undefined && ago(b.due) > 0;
/** How it went, or how near it is to being settled. */
export const standing = (b: Bet) => {
  if (b.verdict) return b.verdict;
  if (!b.due) return b.over ? "over" : "no date";
  if (b.over) return `over, ${short(b.due)}`;
  const days = -ago(b.due);
  return days === 0 ? "due today" : days < 0 ? `overdue ${span(-days)}` : `in ${span(days)}`;
};
export const tone = (b: Bet) => (b.verdict ? b.tone ?? "" : isLate(b) ? "bad" : "");
/** How much of its time has passed, 0 to 1. */
export const gone = (b: Dated) => { const from = at(b.made ?? b.due); return Math.max(0, Math.min(1, (at(TODAY) - from) / Math.max(DAY, at(b.due) - from))); };

// how his bets are written: "(sam) it will rain" is whose it is and the bet, "by 2029-06-26, this; that" is a date and everything that must be true
export const whose = (text: string) => { const m = /^\(([^)]+)\)\s*(.+)$/s.exec(text); return { who: m?.[1], what: m?.[2] ?? text }; };
export const must = (text: string) => {
  const m = /^by (\d{4}-\d\d-\d\d)[,:]?\s*/i.exec(text);
  return { by: m?.[1], all: text.slice(m?.[0].length ?? 0).split(/;\s+/).filter(Boolean) };
};
export const dated = (text: string) => text.replace(/\b\d{4}-\d\d-\d\d\b/g, full);
