// Live descriptions: a tab whose one-line description is a number about your life, worked out from your birthday on every
// request. The title never changes; only the line under it does.
// The birthday is the worker secret BIRTHDAY (yyyy-mm-dd), never in git or d1: it never changes, and the repo is public.
// A tab opts in with `"live": "<kind>"` in its definition; without the secret it keeps its written `about`.
//   weeks_left       4,000 weeks (28,000 days) minus the weeks you've lived: "2780.29 weeks"
//   felt_time_left   how much of your life is left as it feels. by the proportional theory of felt time, a year at age t feels
//                    like 1/t of one, so felt time from age a to b is ln(b/a). counting from age 7 (before it, childhood amnesia
//                    keeps almost nothing), the share left is 1 - ln(age/7) / ln(end/7), with end = 28,000 days: "49.62% of
//                    perceptive time". its felt midpoint is about age 23.
import type { Tab } from "./schema.ts";

export const LIVE = ["weeks_left", "felt_time_left"] as const;
export type Live = (typeof LIVE)[number];

const DAY = 86_400_000, LIFE = 28_000, YEAR = 365.25, FROM = 7;

export const isBirthday = (b: string | undefined): b is string => !!b && /^\d{4}-\d{2}-\d{2}$/.test(b);
/** Whole days from the birthday to today, where you are (src/here.ts: a utc midnight of your date). */
const daysLived = (birthday: string, today: number) => Math.round((today - Date.parse(`${birthday}T00:00:00Z`)) / DAY);

export function liveLabel(live: Live, birthday: string, today: number): string {
  const days = daysLived(birthday, today);
  if (live === "weeks_left") return `${(Math.max(0, LIFE - days) / 7).toFixed(2)} weeks`;
  return `${felt(birthday, today).left.toFixed(2)}% of perceptive time`;
}
/** The felt time left as today starts, in percent, and how much of it today takes: what the daily page counts down with. */
export function felt(birthday: string, today: number): { left: number; day: number } {
  const days = daysLived(birthday, today), at = (d: number) => (d / YEAR <= FROM ? 1 : Math.max(0, 1 - Math.log(d / YEAR / FROM) / Math.log(LIFE / YEAR / FROM))) * 100;
  return { left: at(days), day: at(days) - at(days + 1) };
}

/** Weeks lived, of the 4,000: the line at the top of the page of a tab that counts them. */
export const weeksLived = (birthday: string, today: number) => ({ lived: Math.floor(daysLived(birthday, today) / 7), of: LIFE / 7 });

/** The first and last calendar year of a life: what the visions page counts in. */
export const lifeYears = (birthday: string) => ({ born: Number(birthday.slice(0, 4)), last: new Date(Date.parse(`${birthday}T00:00:00Z`) + LIFE * DAY).getUTCFullYear() });

/** The tab as people and agents see it: its live description in place of its written one, when it has one and the birthday is set. */
export const described = (tab: Tab, birthday: string | undefined, today: number): Tab =>
  tab.live && isBirthday(birthday) ? { ...tab, about: liveLabel(tab.live, birthday, today) } : tab;
