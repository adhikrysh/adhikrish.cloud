// A tab of bets (predictions): every row as a bet on a timeline, drawn in the browser (src/bets).
import type { Bet, Data } from "./bets/model.ts";
import css from "./bets/bets.css?raw";
import { drawnBy } from "./browser.ts";
import type * as db from "./db.ts";
import { isoDay } from "./measure.ts";
import type { Tab, View } from "./schema.ts";
import { matches } from "./views.ts";
import { path } from "virtual:bets";

export const BETS_CSS = css;
type BetsView = Extract<View, { kind: "bets" }>;
export const betsOf = (tab: Tab) => tab.views?.find((v): v is BetsView & { page?: boolean } => v.kind === "bets" && v.page !== false);

export function bets(tab: Tab, v: BetsView, rows: db.Row[], today: number): string {
  const text = (row: db.Row, field?: string) => { const x = field ? row[field] : undefined; return x === undefined || x === null || x === "" ? undefined : String(x); };
  const colors = tab.fields.find((f) => f.name === v.verdict)!.colors ?? {};
  const all = rows.map((row): Bet => {
    const sure = text(row, v.sure), verdict = text(row, v.verdict);
    return { id: row.id, what: text(row, tab.title) ?? "untitled", sure: sure === undefined ? undefined : Number(sure), made: text(row, v.made), due: text(row, v.due), must: text(row, v.must), why: text(row, v.why), outcome: text(row, v.outcome),
      verdict, right: verdict === v.right, tone: colors[verdict ?? ""], over: verdict !== undefined || (!!v.over && matches(v.over, row)) };
  });
  return drawnBy(path, "bets", JSON.stringify({ today: isoDay(today), hint: tab.search ?? "search", bets: all } satisfies Data));
}
