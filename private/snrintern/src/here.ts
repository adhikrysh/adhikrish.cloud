// Your today: the date where you are, not in utc. Every "today", "yesterday", "2 days ago", window and live label counts from it.
// In california utc is already tomorrow from 4pm, so counting days in utc called last night's session "2 days ago".
// Where you are comes from the newest training row: the watch writes every activity's start with its offset
// (2026-11-25T18:30-08:00), so the offset follows you when you travel. With no timed row yet, utc.
import { TRAINING } from "./activities.ts";

const OFFSET = /([+-])(\d{2}):(\d{2})$/;

/** The query behind offsetHere, for a batch with others; offsetOf reads its answer. */
export const offsetStatement = (database: D1Database) =>
  // newest by the instant, not the text: sqlite's julianday reads the offset, so 00:30-12:00 sorts after 07:00-08:00 the same date.
  // only the last two days of text can hold it (offsets differ by at most 26 hours), so the date index (migrations/0004) finds
  // the newest text and the instants are compared among those few rows, not every session ever logged
  database.prepare(`SELECT json_extract(data, '$.at') AS at FROM rows WHERE tab = ?1 AND json_extract(data, '$.at') LIKE '%T%'
    AND json_extract(data, '$.at') >= date((SELECT max(json_extract(data, '$.at')) FROM rows WHERE tab = ?1 AND json_extract(data, '$.at') LIKE '%T%'), '-2 days')
    ORDER BY julianday(json_extract(data, '$.at')) DESC LIMIT 1`).bind(TRAINING);
export function offsetOf(r: { at: string } | null | undefined): number {
  const m = r && OFFSET.exec(r.at);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
/** Minutes east of utc where you last trained (-480 in california in winter), or 0. */
export const offsetHere = async (database: D1Database) => offsetOf(await offsetStatement(database).first<{ at: string }>());

/** Today's date where you are, as the utc midnight of that date (the form every day count here uses). */
export function dayAt(offset: number, now = Date.now()): number {
  const local = new Date(now + offset * 60_000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
}

export const todayHere = async (database: D1Database) => dayAt(await offsetHere(database));
