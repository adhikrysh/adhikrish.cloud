// Days are "2026-12-04" strings everywhere; these turn them into each other and into words. Today is where he is, as the server says.
import { PAGE } from "./page.ts";

export const DAY = 864e5;
export const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const WEEKDAYS = "sun mon tue wed thu fri sat".split(" ");

export const TODAY = PAGE.today;
export const at = (day: string) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
export const add = (day: string, days: number) => iso(at(day) + days * DAY);
export const ago = (day: string) => Math.round((at(TODAY) - at(day)) / DAY);

export const weekday = (day: string) => WEEKDAYS[new Date(at(day)).getUTCDay()];
export const full = (day: string) => `${MONTHS[+day.slice(5, 7) - 1]} ${+day.slice(8, 10)} ${day.slice(0, 4)}`;
/** "dec 4", with the year only when it isn't this one. */
export const short = (day: string) => (day.slice(0, 4) === TODAY.slice(0, 4) ? full(day).slice(0, -5) : full(day));
export const when = (day: string) => ["today", "yesterday"][ago(day)] ?? short(day);
