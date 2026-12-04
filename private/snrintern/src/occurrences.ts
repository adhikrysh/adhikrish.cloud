// A calendar file, already cut down (src/meetings.ts), as single meetings: ical.js reads the repeats, the exceptions and the zones.
import ICAL from "ical.js";
import type { Meeting } from "./day/model.ts";

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Where to start stepping through a repeat: its own start, or, every so many days or weeks without end, the last step of that size
 * before `day`. Years of mornings would otherwise be gone through one by one, each time. */
function near(e: ICAL.Event, day: string): ICAL.Time {
  const start = e.startDate.clone(), rule = e.component.getFirstPropertyValue("rrule") as ICAL.Recur | null, step = rule?.freq === "DAILY" ? rule.interval : rule?.freq === "WEEKLY" ? rule.interval * 7 : 0;
  const days = (Date.parse(day) - Date.UTC(start.year, start.month - 1, start.day)) / DAY;
  if (step && !rule!.count && days > step) start.adjust(Math.floor(days / step) * step, 0, 0, 0);
  return start;
}

/** Every meeting that touches those days, one per occurrence. A time with no zone is his own clock, `offset` minutes east of utc. */
export function expand(file: string, first: string, last: string, offset: number): Required<Meeting>[] {
  const from = Date.parse(first), to = Date.parse(last) + DAY, out: Required<Meeting>[] = [];
  const at = (t: ICAL.Time) => t.toUnixTime() * 1000 - (!t.isDate && t.zone === ICAL.Timezone.localTimezone ? offset * 60_000 : 0);
  const events = new ICAL.Component(ICAL.parse(file)).getAllSubcomponents("vevent").map((c) => new ICAL.Event(c, { exceptions: [] }));
  const put = (e: ICAL.Event, start: ICAL.Time, length: number) => {
    const s = at(start), end = s + length;
    if (s >= to || Math.max(end, s + 1) <= from || e.component.getFirstPropertyValue("status") === "CANCELLED") return;
    const write = (t: number) => (start.isDate ? isoDay(t) : `${new Date(t).toISOString().slice(0, 16)}Z`);
    out.push({ title: e.summary?.trim() || "busy", start: write(s), end: write(start.isDate ? Math.max(end, s + DAY) : end), place: e.location?.trim() ?? "" });
  };
  const moved = new Map<string, Set<number>>(); // occurrences that were changed on their own: they are events of their own, so skipped in the repeat
  for (const e of events) if (e.isRecurrenceException()) moved.set(e.uid, (moved.get(e.uid) ?? new Set()).add(at(e.recurrenceId)));
  for (const e of events) {
    const length = at(e.endDate) - at(e.startDate);
    if (e.isRecurrenceException() || !e.isRecurring()) { put(e, e.startDate, length); continue; }
    const each = e.iterator(near(e, isoDay(from - length - 2 * DAY)));
    for (let t = each.next(); t && at(t) < to; t = each.next()) if (!moved.get(e.uid)?.has(at(t))) put(e, t, length);
  }
  return out;
}
