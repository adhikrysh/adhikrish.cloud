// His meetings, straight from his calendars. Each calendar has a private link that answers with the whole calendar as a file (.ics);
// the links are one worker secret, CALENDARS: {"<name>": "<link>", ...}. They can only be read: nothing here changes a calendar.
//   read      GET /api/_meetings asks every link that wasn't asked in the last 50 seconds. The daily page calls it when it opens, when
//             you come back to it, and each minute it stays open; an agent gets the same answer
//   work out  ical.js (src/occurrences.ts) turns repeats, exceptions and time zones into single meetings. Cpu is what's scarce (10 ms on the free plan), so
//             each file is first cut to the events and lines that matter, and one that says the same as before is left there
//   keep      only what changed is written. A link that fails leaves its meetings as they were and says so
import { shift, type CalendarState, type Meeting } from "./day/model.ts";
import { dayAt, offsetHere } from "./here.ts";

const BACK = 31, ON = 183; // days worked out around today
const FRESH = 50_000; // the page asks every minute
const WANTED = /^(BEGIN|END|UID|DTSTART|DTEND|DURATION|RRULE|RDATE|EXDATE|RECURRENCE-ID|SUMMARY|LOCATION|STATUS|TZID|TZOFFSETFROM|TZOFFSETTO)[;:]/;

type Stored = Required<Meeting>;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The file cut down: the zones, and the events that repeat or touch the days from `first` to `last`, with only the lines used here. */
export function cut(file: string, first: string, last: string): string {
  const [lo, hi] = [shift(first, -1), shift(last, 1)].map((d) => d.replaceAll("-", ""));
  const text = file.replace(/\r?\n[ \t]/g, "").replace(/BEGIN:VALARM[\s\S]*?END:VALARM\r?\n/g, ""); // long lines are folded
  const lines = (block: string) => block.split(/\r?\n/).filter((l) => WANTED.test(l)).join("\r\n");
  const on = (block: string, name: string) => new RegExp(`^${name}[^:\\r\\n]*:(\\d{8})`, "m").exec(block)?.[1];
  const events = (text.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? []).filter((e) => {
    const start = on(e, "DTSTART"), rule = /^RRULE:(.*)$/m.exec(e)?.[1];
    if (!start || /^STATUS:CANCELLED/m.test(e) && !/^RECURRENCE-ID/m.test(e)) return false;
    if (rule || /^R(DATE|ECURRENCE-ID)/m.test(e)) return start <= hi && !(rule && (/UNTIL=(\d{8})/.exec(rule)?.[1] ?? hi) < lo) || /^RECURRENCE-ID/m.test(e);
    return start <= hi && (on(e, "DTEND") ?? (/^DURATION/m.test(e) ? hi : start)) >= lo;
  });
  // a zone's yearly clock changes are written from 1970 on; the ones before last year decide nothing here and take ical.js 10 ms
  const zones = (text.match(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/g) ?? []).map((z) => z.replace(/BEGIN:(STANDARD|DAYLIGHT)[\s\S]*?END:\1/g, (rule) =>
    /^RRULE:(?!.*(UNTIL|COUNT|INTERVAL)).*FREQ=YEARLY/m.test(rule) ? rule.replace(/^DTSTART:(\d{4})/m, (all, year) => `DTSTART:${Math.max(Number(year), Number(lo.slice(0, 4)) - 1)}`) : rule));
  return ["BEGIN:VCALENDAR", ...zones, ...events].map(lines).join("\r\n") + "\r\nEND:VCALENDAR";
}

const key = (m: Stored) => JSON.stringify([m.start, m.end, m.title, m.place]);
async function hash(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function fetched(link: string): Promise<string> {
  const r = await fetch(link.replace(/^webcals?:/, "https:"), { signal: AbortSignal.timeout(10_000) }).catch(() => { throw new Error("no answer"); });
  if (!r.ok) throw new Error(`it answered ${r.status}`);
  const text = await r.text();
  if (!text.trimStart().startsWith("BEGIN:VCALENDAR")) throw new Error("it didn't answer with a calendar");
  return text;
}

/** Asks the links that are due and stores what changed. */
async function refresh(db: D1Database, links: Record<string, string>, offset: number, now: number): Promise<void> {
  const known = new Map((await db.prepare("SELECT name, tried_at, mark FROM calendars").all<{ name: string; tried_at: string; mark: string | null }>()).results.map((c) => [c.name, c]));
  const gone = [...known.keys()].filter((name) => !Object.hasOwn(links, name)), today = isoDay(dayAt(offset, now)), first = shift(today, -BACK), last = shift(today, ON), time = new Date(now).toISOString();
  const due = Object.entries(links).filter(([name]) => now - Date.parse(known.get(name)?.tried_at ?? "1970-01-01") > FRESH);
  if (!due.length && !gone.length) return;
  // said before asking, so a second page opened now doesn't ask again
  await db.batch([...gone.flatMap((name) => [db.prepare("DELETE FROM meetings WHERE calendar = ?").bind(name), db.prepare("DELETE FROM calendars WHERE name = ?").bind(name)]),
    ...due.map(([name]) => db.prepare("INSERT INTO calendars (name, tried_at) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET tried_at = ?2").bind(name, time))]);
  await Promise.all(due.map(async ([name, link]) => {
    try {
      const file = cut(await fetched(link), first, last), mark = await hash(`${today} ${offset} ${file}`), writes: D1PreparedStatement[] = [];
      if (mark !== known.get(name)?.mark) {
        // what ended before the first day worked out is past: it stays as it was
        const before = (await db.prepare("SELECT start, end, title, place FROM meetings WHERE calendar = ? AND end > ?").bind(name, `${first}T00:00Z`).all<Stored>()).results;
        const { expand } = await import("./occurrences.ts"); // its library is as big as the rest of the worker, so only a change loads it
        const is = new Map(expand(file, first, last, offset).map((m) => [key(m), m])), was = new Set(before.map(key));
        for (const m of before) if (!is.has(key(m))) writes.push(db.prepare("DELETE FROM meetings WHERE calendar = ? AND start = ? AND end = ? AND title = ? AND place = ?").bind(name, m.start, m.end, m.title, m.place));
        for (const [k, m] of is) if (!was.has(k)) writes.push(db.prepare("INSERT OR IGNORE INTO meetings (calendar, start, end, title, place) VALUES (?, ?, ?, ?, ?)").bind(name, m.start, m.end, m.title, m.place));
      }
      await db.batch([...writes, db.prepare("UPDATE calendars SET read_at = ?, problem = NULL, mark = ? WHERE name = ?").bind(time, mark, name)]);
    } catch (e) {
      console.error(`calendar ${name}: ${(e as Error).message}`); // never the link: it is a password
      await db.prepare("UPDATE calendars SET problem = ? WHERE name = ?").bind((e as Error).message, name).run();
    }
  }));
}

/** The stored meetings that touch the days around [first, last], the same one on two calendars once. Dates are compared as text, so a day is left on each side. */
export const meetingsStatement = (db: D1Database, first: string, last: string) =>
  db.prepare("SELECT DISTINCT title, start, end, place FROM meetings WHERE start < ? AND end >= ? ORDER BY start, end, title").bind(shift(last, 2), shift(first, -1));
/** As they're sent: an instant in his clock, with its offset, so it reads right and still is the same instant. */
export function written(rows: Stored[], offset: number): Meeting[] {
  const sign = offset < 0 ? "-" : "+", two = (n: number) => String(n).padStart(2, "0"), zone = `${sign}${two(Math.floor(Math.abs(offset) / 60))}:${two(Math.abs(offset) % 60)}`;
  const at = (v: string) => (v.includes("T") ? `${new Date(Date.parse(v) + offset * 60_000).toISOString().slice(0, 16)}${zone}` : v);
  return rows.map(({ title, start, end, place }) => ({ title, start: at(start), end: at(end), ...(place ? { place } : {}) }));
}

/** GET /api/_meetings?from=&to= (dates, today and a week on without them) */
export async function meetings(db: D1Database, secret: string | undefined, query: URLSearchParams, now = Date.now()): Promise<{ from: string; to: string; meetings: Meeting[]; calendars: CalendarState[] } | string> {
  const offset = await offsetHere(db), today = isoDay(dayAt(offset, now)), DATE = /^\d{4}-\d{2}-\d{2}$/, isDate = (d: string) => DATE.test(d) && !Number.isNaN(Date.parse(d));
  const from = query.get("from") ?? today, to = query.get("to") ?? (isDate(from) ? shift(from, 7) : "");
  if (!isDate(from) || !isDate(to) || to < from) return '"from" and "to" must be dates like 2026-11-18, "to" not before "from"';
  await refresh(db, JSON.parse(secret || "{}"), offset, now);
  const [rows, calendars] = await db.batch<any>([meetingsStatement(db, from, to), db.prepare("SELECT name, read_at, problem FROM calendars ORDER BY name")]);
  const inside = written(rows.results, offset).filter((m) => m.start.slice(0, 10) <= to && (m.end.includes("T") ? m.end.slice(0, 10) >= from : m.end > from));
  return { from, to, meetings: inside, calendars: calendars.results };
}
