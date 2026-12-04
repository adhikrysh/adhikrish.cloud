// Three calendars behind private links, written the way google, icloud and outlook write theirs: zones with daylight saving, windows'
// own zone names, folded lines, repeats with a day taken out and a day moved, the same invite on two calendars, years of old events.
// `events` are what a test changes; `down` makes a link fail.
const flat = (d: string) => d.replaceAll("-", "");
const utc = (t: string) => `${new Date(Date.parse(t)).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
const fold = (line: string) => line.replace(/(.{60})(?=.)/g, "$1\r\n ");
const event = (...lines: string[]) => ["BEGIN:VEVENT", `DTSTAMP:${utc(new Date().toISOString())}`, ...lines, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT10M", "DESCRIPTION:soon", "END:VALARM", "END:VEVENT"].map(fold).join("\r\n"); // dtstamp is the time of the download, as google writes it
const file = (...parts: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//fake//EN", ...parts, "END:VCALENDAR", ""].join("\r\n");
const LA = `BEGIN:VTIMEZONE
TZID:America/Los_Angeles
BEGIN:DAYLIGHT
TZOFFSETFROM:-0800
TZOFFSETTO:-0700
TZNAME:PDT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:-0700
TZOFFSETTO:-0800
TZNAME:PST
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
END:STANDARD
END:VTIMEZONE`.replaceAll("\n", "\r\n");
const SG = `BEGIN:VTIMEZONE
TZID:Singapore Standard Time
BEGIN:STANDARD
DTSTART:16010101T000000
TZOFFSETFROM:+0800
TZOFFSETTO:+0800
END:STANDARD
END:VTIMEZONE`.replaceAll("\n", "\r\n");

/** `day(n)` is the date n days from today, where he is. */
export function startFakeCalendars(day: (n: number) => string) {
  const down = new Set<string>(), asked: string[] = [], at = { standup: "09:30" };
  const files: Record<string, () => string> = {
    google: () => file(LA,
      event("UID:standup", `DTSTART:${utc(`${day(0)}T${at.standup}-08:00`)}`, `DTEND:${utc(`${day(0)}T10:00-08:00`)}`, "SUMMARY:standup", "LOCATION:the long table by the window\\, second floor\\, past the kitchen and the stairs"),
      // every day at 7 in los angeles since two years ago, but not tomorrow, and in two days at 16 instead
      event("UID:daily", `DTSTART;TZID=America/Los_Angeles:${flat(day(-730))}T070000`, `DTEND;TZID=America/Los_Angeles:${flat(day(-730))}T071500`, "RRULE:FREQ=DAILY", `EXDATE;TZID=America/Los_Angeles:${flat(day(1))}T070000`, "SUMMARY:stretch call"),
      event("UID:daily", `RECURRENCE-ID;TZID=America/Los_Angeles:${flat(day(2))}T070000`, `DTSTART;TZID=America/Los_Angeles:${flat(day(2))}T160000`, `DTEND;TZID=America/Los_Angeles:${flat(day(2))}T161500`, "SUMMARY:stretch call\\, moved"),
      event("UID:off", `DTSTART:${utc(`${day(0)}T12:00-08:00`)}`, `DTEND:${utc(`${day(0)}T13:00-08:00`)}`, "STATUS:CANCELLED", "SUMMARY:called off"),
      event("UID:ended", `DTSTART:${utc(`${day(-400)}T12:00-08:00`)}`, `DTEND:${utc(`${day(-400)}T13:00-08:00`)}`, `RRULE:FREQ=WEEKLY;UNTIL=${flat(day(-200))}T000000Z`, "SUMMARY:ended long ago"),
      ...Array.from({ length: 3000 }, (_, i) => event(`UID:old${i}`, `DTSTART:${utc(`${day(-100 - i)}T12:00-08:00`)}`, `DTEND:${utc(`${day(-100 - i)}T13:00-08:00`)}`, `SUMMARY:old ${i}`, `DESCRIPTION:${"notes nobody reads here ".repeat(12)}`))),
    icloud: () => file(
      event("UID:trip", `DTSTART;VALUE=DATE:${flat(day(0))}`, `DTEND;VALUE=DATE:${flat(day(2))}`, "SUMMARY:trip"), // today and tomorrow
      event("UID:late", `DTSTART:${utc(`${day(1)}T23:00-08:00`)}`, "DURATION:PT2H", "SUMMARY:late film"), // past midnight
      event("UID:dentist", `DTSTART:${flat(day(3))}T150000`, `DTEND:${flat(day(3))}T153000`, "SUMMARY:dentist"), // no zone: his own clock
      event("UID:shared-a", `DTSTART:${utc(`${day(4)}T10:00-08:00`)}`, `DTEND:${utc(`${day(4)}T11:00-08:00`)}`, "SUMMARY:on both")),
    nus: () => file(SG,
      event("UID:lecture", `DTSTART;TZID=Singapore Standard Time:${flat(day(4))}T100000`, `DTEND;TZID=Singapore Standard Time:${flat(day(4))}T120000`, "SUMMARY:lecture"),
      event("UID:shared-b", `DTSTART:${utc(`${day(4)}T10:00-08:00`)}`, `DTEND:${utc(`${day(4)}T11:00-08:00`)}`, "SUMMARY:on both")),
  };
  const server = Bun.serve({ port: 0, fetch(r) {
    const name = new URL(r.url).pathname.slice(1).replace(".ics", "");
    asked.push(name);
    if (down.has(name)) return new Response("<html>sign in</html>", { headers: { "content-type": "text/html" } });
    return Object.hasOwn(files, name) ? new Response(files[name](), { headers: { "content-type": "text/calendar; charset=utf-8" } }) : new Response("gone", { status: 404 });
  } });
  return { server, down, asked, at, links: JSON.stringify(Object.fromEntries(Object.keys(files).map((n) => [n, `http://127.0.0.1:${server.port}/${n}.ics`]))) };
}
