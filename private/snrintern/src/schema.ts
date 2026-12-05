import { HORIZON_FIELDS } from "./daily.ts";
import { formatLifts, parseLifts } from "./lifts.ts";
import { LIVE, type Live } from "./live.ts";
import { FIELDS as OVERALL_FIELDS } from "./overall.ts";

// The schema is data. A tab definition says what fields a tab's rows may hold and how its list reads.
// Definitions live in d1 (`tabs`) and change through PUT /api/_tabs/<slug>; this file only checks them.

type FieldType = "text" | "int" | "number" | "date" | "datetime" | "url" | "enum" | "lifts" | "ref";
export type Field = { name: string; type: FieldType; required?: boolean; min?: number; max?: number; unit?: string; options?: string[]; colors?: Record<string, Tone>;
  section?: string; // section: the heading it sits under on a row's page
  hidden?: boolean; // left off the pages (garmin_id): still in the api
  time?: boolean; // a datetime that must carry a time of day (a session's start), not just a date
  to?: string; // ref: the tab it links to; the value is the title of a row there (a company's name), as a wiki links by page name
  many?: boolean }; // ref: a list of titles (everyone a person knows)
/** How an enum value's pill looks: white (no tone), "outline" (black with a white border), "good" (green border), "bad" (red border). */
export type Tone = "outline" | "good" | "bad";
export type TabDefinition = {
  label: string; // its name in the bar on every page
  about: string; // one line on what it's for, for the agents
  title: string; // the field shown as each row's title
  aside: string[]; // fields shown at the right of a row
  line: string[]; // fields shown in the muted line under a row
  sort: string; // "id" (newest first) or a field name (descending)
  snippet?: string; // a text field previewed under each row in the list
  group?: string; // a date/datetime field groups the list by day ("wed, sep 17"); a text or enum field groups it by value, and the graph view puts each value's rows in one place
  views?: View[]; // what the tab opens on, under the search (see View)
  list?: boolean; // false: the page is its search and its views (else every row is listed under them)
  hidden?: boolean; // left out of the bar (its data still feeds other tabs' views)
  parts?: Part[]; // on a row's page: one bar per part, each field a share of it (sleep: deep, light, rem, awake)
  search?: string; // what the empty search box suggests typing: "a name, a company, a group"
  live?: Live; // the description (about) becomes a number about your life, from the BIRTHDAY secret (src/live.ts); the label never changes
  fields: Field[];
};

export type Part = { label: string; fields: string[] };

// A view answers one question at the top of a tab, computed from its rows.
// Every view is served at /api/<tab>/_views; `page: false` keeps it off the tab's page (numbers for the agents only).
export type View = ViewKind & { page?: boolean };
type ViewKind =
  | { kind: "year"; field: string; by: string; amount: string; also?: string[]; zones?: string[] } // the days of the last year, lit when trained, with a button for each value of `by` (a sport); a day opens its rows, each with its `also` fields and its minutes in each of `zones`
  | { kind: "sports"; by: string; time: string; lifts?: string; numbers: SportNumber[]; names?: Record<string, string>; parts?: { tab: string; by: string }; weight?: { tab: string; field: string } } // each value of `by` under its own heading (or what `names` calls it) with its numbers; one with none shows `time`. `lifts`: every exercise in that field, under the part of the body that `parts` says: a tab with a row per exercise, and its enum. `weight`: where he weighs himself, which a lift with his own weight counts
  | { kind: "upcoming"; field: string; where?: Record<string, string>; limit?: number; lead?: string } // the next rows by a date, overdue first, each with a bar for how near it is; `lead` (a number field, like confidence) before the title
  | { kind: "list"; label: string; where: Record<string, string>; sort?: string; aside?: string } // the rows matching `where`, by `sort` or in the tab's order
  | { kind: "calibration"; confidence: string; verdict: string; right: string; min?: number } // for the agents: how many came true next to how sure you said you were; and once `min` (10) are settled, for each confidence level
  // the whole page: every row a bet on a timeline, at `due`, the day it's settled. `made` is the day it was placed, `sure` how sure, `must` what has to be true, `why` and `outcome` in words, the
  // enum `verdict` how it went (`right` is the value that came true), and `over` the rows that are finished even without one
  | { kind: "bets"; due: string; made?: string; sure?: string; must?: string; why?: string; outcome?: string; verdict: string; right: string; over?: Record<string, string> }
  | { kind: "metrics"; label: string; metrics?: Metric[]; tab?: string } // numbers under a heading, each with how it stands against its usual and all of it as a graph; with `tab`, that tab's own metrics instead (weight, from body)
  | { kind: "form"; of: [Half, Half] } // one line on top: how far this week is from his usual, half one group of the page's numbers and half another (src/trends/form.ts)
  | { kind: "overall" } // for the agents only: health as one score out of 100, from six of garmin's numbers over 90 days, and where the missing points are (src/overall.ts)
  // sessions (training). every window ends today where you are and counts whole local days.
  | { kind: "load"; field: string; label?: string } // the last 7 days' total next to the 28 days' weekly average; "higher" or "lower than usual" against your own past weeks
  | { kind: "limit"; field: string; where?: Record<string, string>; days?: number; over?: number; label?: string } // the longest in `days` (30) and the next one's limit, `over` (10) % past it; sessions that went past it
  | { kind: "weeks"; by: string; fields: string[]; zones?: string[]; weeks?: number; label?: string } // per value of `by` (a sport), `fields` summed over 7-day weeks; `zones` as shares of the last 28 days
  | { kind: "records"; records: Record_[]; days?: number; label?: string } // each record's best ever and its best in the last `days` (90)
  | { kind: "graph"; label?: string } // the rows and the tabs their refs reach (people, companies, events) as a map you zoom: each value of the tab's `group` is a place, its rows around its name
  | { kind: "horizons" } // the tab becomes three pages, day, week and visions, over items that name what they serve (src/daily.ts); needs its fields
  // a card per row, every one of them, under a heading per value of `field` (a status), whatever values the rows have: the ones in `first`, then any
  // others, then the ones in `last`, which are over and go quiet. `names` words a heading, `now` outlines a value's cards, `strike` crosses its titles out.
  // `sort`, a date: soonest first, and newest first once over; without it, the tab's order. on a card: `lead` (a number, big) over the title, `sub` under
  // it, `foot` bottom left with `say` before it (a date as how near it is, red once past), the enum `icon` as a picture, the enum `mark` as a pill
  | { kind: "cards"; field: string; first?: string[]; last?: string[]; names?: Record<string, string>; now?: string; strike?: string; sort?: string; lead?: string; sub?: string; foot?: string; say?: string; icon?: string; mark?: string };
/** Half of a form: its name ("heart") and the fields averaged into it. */
export type Half = { name: string; fields: string[] };
/** One record: the largest (or smallest, `best: "min"`, for times) value of `field`, among rows matching `where`. */
export type Record_ = { label: string; field: string; best: "max" | "min"; where?: Record<string, string> };
/** One number a sport is measured by: a field, or with `over` the field divided by another (moving_min over distance_km is the pace).
 * `label` names it, `better` says which end is the best, `only` keeps it to some sports. */
export type SportNumber = { field: string; over?: string; label?: string; better?: "higher" | "lower"; only?: string[] };
/** One number on a metrics view. The page draws all of it; the agents get a verdict on its newest day, judged, in order of trust (the
 * closer to garmin, the better), by:
 *   label   garmin's own word for the day, from a text field (sleep score's "poor"); `good` / `bad` list which words colour
 *   scale   garmin's published bands for the number (body battery: 25 / 50 / 75), each with its word and an optional tone
 *   goal    a field holding garmin's goal or need for the day (steps, sleep), or for the week with `per: "week"` (intensity minutes)
 *   change  a slow number (vo2max, weight): how it moved over the months. the page draws its readings as they are, not a 7 day average
 *   else    your own history: higher or lower than 80% of the 28 days before (10th / 90th percentile), coloured by `better`;
 *           `limit`: a clinical bound above which a day is always bad (resting hr over 100)
 * finished: judge the newest finished day (today's tally isn't done). better: which way is up.
 * On the page: `name` is what it's called there, `parts` what it's made of (deep sleep), `times` the two fields that say when it
 * began and ended, and `tab` the tab whose number it is, when it isn't this one's (that tab's rows are where the agents read it). */
export type Scale = { upTo: number; word: string; tone?: "good" | "bad" };
export type Metric = {
  field: string; name?: string; better?: "higher" | "lower"; finished?: boolean; change?: boolean; limit?: number; per?: "week"; goal?: string;
  label?: { field: string; good?: string[]; bad?: string[] }; scale?: Scale[]; parts?: { field: string; name?: string; better?: "higher" | "lower" }[]; times?: [string, string]; tab?: string;
};
export type Tab = TabDefinition & { slug: string; position: number };
export type Value = string | number | string[]; // string[]: a ref with many
export type Data = Record<string, Value>;

export const SLUG = /^[a-z][a-z0-9-]{0,39}$/;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const RESERVED = ["id", "created_at", "updated_at", "updated_by"];
const TYPES: FieldType[] = ["text", "int", "number", "date", "datetime", "url", "enum", "lifts", "ref"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// a date, optionally with a time and an offset: 2026-07-18, 2026-07-07T17:25, 2026-07-18T01:34-07:00
const DATETIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const validDate = (s: string) => !Number.isNaN(Date.parse(s.slice(0, 10)));

/** Checks a tab definition. Returns the cleaned definition or an error message that says what to fix. */
export function checkDefinition(input: unknown): TabDefinition | string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return "definition must be a json object";
  const d = input as Record<string, unknown>;
  const known = new Set(["label", "about", "title", "aside", "line", "sort", "snippet", "group", "views", "list", "hidden", "parts", "live", "search", "fields"]);
  for (const key of Object.keys(d)) if (!known.has(key)) return `unknown key "${key}". keys: ${[...known].join(", ")}`;
  if (typeof d.label !== "string" || !d.label.trim()) return '"label" must be a non-empty string';
  if (typeof d.about !== "string") return '"about" must be a string';
  if (!Array.isArray(d.fields) || d.fields.length === 0) return '"fields" must be a non-empty list';
  const fields: Field[] = [];
  const names = new Set<string>();
  for (const [i, raw] of d.fields.entries()) {
    if (typeof raw !== "object" || raw === null) return `fields[${i}] must be an object`;
    const f = raw as Record<string, unknown>;
    if (typeof f.name !== "string" || !FIELD_NAME.test(f.name)) return `fields[${i}].name must be lowercase snake_case, starting with a letter`;
    if (RESERVED.includes(f.name)) return `field name "${f.name}" is reserved (every row already has ${RESERVED.join(", ")})`;
    if (names.has(f.name)) return `field "${f.name}" appears twice`;
    if (!TYPES.includes(f.type as FieldType)) return `field "${f.name}": type must be one of ${TYPES.join(", ")}`;
    for (const key of Object.keys(f)) if (!["name", "type", "required", "min", "max", "unit", "options", "colors", "section", "time", "hidden", "to", "many"].includes(key)) return `field "${f.name}": unknown key "${key}"`;
    const field: Field = { name: f.name, type: f.type as FieldType };
    if (f.required !== undefined) {
      if (typeof f.required !== "boolean") return `field "${f.name}": required must be true or false`;
      if (f.required) field.required = true;
    }
    if (f.min !== undefined || f.max !== undefined) {
      if (field.type !== "int" && field.type !== "number") return `field "${f.name}": min and max only apply to int and number fields`;
      if (f.min !== undefined) { if (typeof f.min !== "number") return `field "${f.name}": min must be a number`; field.min = f.min as number; }
      if (f.max !== undefined) { if (typeof f.max !== "number") return `field "${f.name}": max must be a number`; field.max = f.max as number; }
    }
    if (f.unit !== undefined) {
      if (!["int", "number", "lifts"].includes(field.type)) return `field "${f.name}": unit only applies to int, number and lifts fields`;
      if (typeof f.unit !== "string" || !f.unit.trim() || f.unit.length > 12) return `field "${f.name}": unit must be a short string like "%" or "min"`;
      field.unit = f.unit;
    }
    if (field.type === "enum") {
      if (!Array.isArray(f.options) || f.options.length === 0 || !f.options.every((o) => typeof o === "string" && o.trim()))
        return `field "${f.name}": enum fields need "options", a list of strings`;
      field.options = f.options as string[];
      if (f.colors !== undefined) {
        const c = f.colors as Record<string, unknown>;
        if (typeof c !== "object" || c === null || !Object.entries(c).every(([k, v]) => field.options!.includes(k) && (v === "outline" || v === "good" || v === "bad")))
          return `field "${f.name}": colors maps options to "outline", "good" or "bad", e.g. { "closed": "outline", "right": "good" }`;
        field.colors = c as Record<string, Tone>;
      }
    } else if (f.options !== undefined || f.colors !== undefined) return `field "${f.name}": options and colors only apply to enum fields`;
    if (f.hidden !== undefined) {
      if (typeof f.hidden !== "boolean") return `field "${f.name}": hidden must be true or false`;
      if (f.hidden) field.hidden = true;
    }
    if (f.time !== undefined) {
      if (field.type !== "datetime" || typeof f.time !== "boolean") return `field "${f.name}": time is true or false, on datetime fields only`;
      if (f.time) field.time = true;
    }
    if (field.type === "ref") {
      if (typeof f.to !== "string" || !SLUG.test(f.to)) return `field "${f.name}": a ref needs "to", the slug of the tab it links to`;
      field.to = f.to;
      if (f.many !== undefined) {
        if (typeof f.many !== "boolean") return `field "${f.name}": many must be true or false`;
        if (f.many) field.many = true;
      }
    } else if (f.to !== undefined || f.many !== undefined) return `field "${f.name}": to and many only apply to ref fields`;
    if (f.section !== undefined) {
      if (typeof f.section !== "string" || !f.section.trim()) return `field "${f.name}": section must be a heading like "sleep"`;
      field.section = f.section;
    }
    names.add(field.name);
    fields.push(field);
  }
  const title = d.title ?? fields[0].name;
  if (typeof title !== "string" || !names.has(title)) return `"title" must name one of the fields`;
  const list = (key: string, value: unknown): string[] | string => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && names.has(v))) return `"${key}" must be a list of field names`;
    return value as string[];
  };
  const aside = list("aside", d.aside);
  if (typeof aside === "string") return aside;
  const line = list("line", d.line);
  if (typeof line === "string") return line;
  const sort = d.sort ?? "id";
  if (typeof sort !== "string" || (sort !== "id" && !names.has(sort))) return `"sort" must be "id" or a field name`;
  const types = new Map(fields.map((f) => [f.name, f.type]));
  let snippet: string | undefined;
  if (d.snippet !== undefined) {
    if (typeof d.snippet !== "string" || types.get(d.snippet) !== "text") return `"snippet" must name a text field`;
    snippet = d.snippet;
  }
  let group: string | undefined;
  if (d.group !== undefined) {
    if (typeof d.group !== "string" || !["date", "datetime", "enum", "text"].includes(types.get(d.group) ?? "")) return `"group" must name a date, datetime, text or enum field`;
    group = d.group;
  }
  if (d.search !== undefined && (typeof d.search !== "string" || !d.search.trim() || d.search.length > 40)) return `"search" must be a few words, like "a name, a company"`;
  const parts: Part[] = [];
  if (d.parts !== undefined) {
    if (!Array.isArray(d.parts)) return '"parts" must be a list';
    for (const [i, raw] of d.parts.entries()) {
      const p = raw as Record<string, unknown>;
      if (typeof p !== "object" || p === null || typeof p.label !== "string" || !p.label.trim() || !Array.isArray(p.fields) || p.fields.length < 2
        || !p.fields.every((n) => typeof n === "string" && ["int", "number"].includes(types.get(n) ?? ""))) return `parts[${i}]: needs a "label" and two or more number "fields"`;
      parts.push({ label: p.label, fields: p.fields as string[] });
    }
  }
  const views = checkViews(d.views, types, fields);
  if (typeof views === "string") return views;
  if (d.hidden !== undefined && typeof d.hidden !== "boolean") return `"hidden" must be true or false`;
  if (d.list !== undefined && typeof d.list !== "boolean") return `"list" must be true or false`;
  if (d.list === false && !views.length) return `"list" can only be false on a tab with views: there would be nothing on its page`;
  if (d.live !== undefined && !LIVE.includes(d.live as Live)) return `"live" must be one of ${LIVE.join(", ")}`;
  return { label: d.label.trim(), about: d.about, title, aside, line, sort, ...(snippet ? { snippet } : {}),
    ...(group ? { group } : {}), ...(views.length ? { views } : {}), ...(d.list === false ? { list: false } : {}), ...(d.hidden ? { hidden: true } : {}), ...(parts.length ? { parts } : {}), ...(d.live ? { live: d.live as Live } : {}), ...(d.search ? { search: d.search as string } : {}), fields };
}

/** Checks one row body against a tab's fields. `partial` is for PATCH: only the given fields are checked. */
export function checkRow(tab: Tab, body: unknown, { partial }: { partial: boolean }): { set: Data; unset: string[] } | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "body must be a json object";
  const fields = new Map(tab.fields.map((f) => [f.name, f]));
  const set: Data = {};
  const unset: string[] = [];
  for (const [name, value] of Object.entries(body)) {
    const field = fields.get(name);
    if (!field) return `unknown field "${name}". fields: ${tab.fields.map((f) => f.name).join(", ")}`;
    if (value === null || value === "" || (Array.isArray(value) && !value.length)) {
      if (field.required) return `"${name}" is required`;
      unset.push(name);
      continue;
    }
    const checked = checkValue(field, value);
    if (typeof checked === "object" && !Array.isArray(checked)) return checked.error;
    set[name] = checked;
  }
  if (!partial) for (const f of tab.fields) if (f.required && set[f.name] === undefined) return `"${f.name}" is required`;
  if (Object.keys(set).length + unset.length === 0) return "no fields given";
  return { set, unset };
}

function checkViews(input: unknown, types: Map<string, FieldType>, fields: Field[]): View[] | string {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return '"views" must be a list';
  const views: View[] = [];
  for (const [i, raw] of input.entries()) {
    if (typeof raw !== "object" || raw === null) return `views[${i}] must be an object`;
    const v = raw as Record<string, any>;
    const where = `views[${i}] (${v.kind})`;
    const isField = (name: unknown, allowed: FieldType[]) => typeof name === "string" && allowed.includes(types.get(name)!);
    const whereOk = (w: unknown) => typeof w === "object" && w !== null && !Array.isArray(w) && Object.keys(w).length > 0
      && Object.entries(w).every(([k, val]) => types.has(k) && typeof val === "string");
    if (v.page !== undefined && typeof v.page !== "boolean") return `${where}: "page" must be true or false`;
    if (["load", "limit", "weeks", "records"].includes(v.kind) && v.label !== undefined && (typeof v.label !== "string" || !v.label.trim())) return `${where}: "label" must be a heading like "load"`;
    switch (v.kind) {
      case "year":
        if (!isField(v.field, ["date", "datetime"])) return `${where}: "field" must name a date field`;
        if (!isField(v.by, ["enum", "text"])) return `${where}: "by" must name an enum or text field, like "type"`;
        if (!isField(v.amount, ["int", "number"])) return `${where}: "amount" must name a number field, like "duration_min"`;
        if (v.also !== undefined && (!Array.isArray(v.also) || !v.also.every((n: unknown) => typeof n === "string" && types.has(n)))) return `${where}: "also" must list fields`;
        if (v.zones !== undefined && (!Array.isArray(v.zones) || !v.zones.length || !v.zones.every((n: unknown) => isField(n, ["int", "number"])))) return `${where}: "zones" must list number fields`;
        break;
      case "sports":
        if (!isField(v.by, ["enum", "text"])) return `${where}: "by" must name an enum or text field, like "type"`;
        if (!isField(v.time, ["int", "number"])) return `${where}: "time" must name a number field, like "duration_min"`;
        if (v.lifts !== undefined && !isField(v.lifts, ["lifts"])) return `${where}: "lifts" must name a lifts field`;
        if (v.names !== undefined && !(typeof v.names === "object" && v.names !== null && !Array.isArray(v.names) && Object.values(v.names).every((n) => typeof n === "string" && n.trim()))) return `${where}: "names" says what to call a sport, like { "run": "running" }`;
        for (const [key, name, like] of [["parts", "by", '{ "tab": "exercises", "by": "part" }'], ["weight", "field", '{ "tab": "body", "field": "bodyweight_kg" }']])
          if (v[key] !== undefined && !(typeof v[key] === "object" && v[key] !== null && typeof v[key].tab === "string" && SLUG.test(v[key].tab) && typeof v[key][name] === "string" && FIELD_NAME.test(v[key][name]))) return `${where}: "${key}" names another tab and its field, like ${like}`;
        if (!Array.isArray(v.numbers)) return `${where}: "numbers" must be a list of { "field": <a number field>, ... }`;
        for (const n of v.numbers as any[]) {
          if (typeof n !== "object" || n === null || !isField(n.field, ["int", "number"]) || (n.over !== undefined && !isField(n.over, ["int", "number"])) || (n.label !== undefined && (typeof n.label !== "string" || !n.label.trim()))
            || (n.better !== undefined && n.better !== "higher" && n.better !== "lower") || (n.only !== undefined && (!Array.isArray(n.only) || !n.only.length || !n.only.every((x: unknown) => typeof x === "string"))))
            return `${where}: each number is { "field": <a number field>, "over": <another, to divide by>, "label": "pace", "better": "higher" or "lower", "only": ["run"] }, all but "field" optional`;
          if (n.over !== undefined && n.label === undefined) return `${where}: a number with "over" needs a "label", like "pace"`;
        }
        break;
      case "overall": {
        const missing = OVERALL_FIELDS.filter((name) => !types.has(name));
        if (missing.length) return `${where}: the score is made from garmin's numbers, and this tab has no ${missing.join(", ")}`;
        break;
      }
      case "upcoming":
        if (!isField(v.field, ["date", "datetime"])) return `${where}: "field" must name a date field`;
        if (v.limit !== undefined && (!Number.isInteger(v.limit) || v.limit < 1 || v.limit > 20)) return `${where}: "limit" must be a whole number from 1 to 20`;
        if (v.lead !== undefined && !isField(v.lead, ["int", "number"])) return `${where}: "lead" must name a number field, like "confidence"`;
        break;
      case "calibration": if (!isField(v.confidence, ["int", "number"]) || !isField(v.verdict, ["enum"]) || typeof v.right !== "string") return `${where}: needs a number "confidence", an enum "verdict" and the "right" value`; break;
      case "bets": {
        for (const k of ["due", "made"]) if ((k === "due" || v[k] !== undefined) && !isField(v[k], ["date", "datetime"])) return `${where}: "${k}" must name a date field`;
        if (v.sure !== undefined && !isField(v.sure, ["int", "number"])) return `${where}: "sure" must name a number field, like "confidence"`;
        for (const k of ["must", "why", "outcome"]) if (v[k] !== undefined && !isField(v[k], ["text"])) return `${where}: "${k}" must name a text field`;
        if (!isField(v.verdict, ["enum"]) || !fields.find((f) => f.name === v.verdict)!.options!.includes(v.right)) return `${where}: needs an enum "verdict" and the "right" value of it`;
        if (v.over !== undefined && !whereOk(v.over)) return `${where}: "over" must map fields to values, like { "status": "closed" }`;
        const bad = Object.keys(v).find((k) => !["kind", "page", "due", "made", "sure", "must", "why", "outcome", "verdict", "right", "over"].includes(k));
        if (bad) return `${where}: unknown key "${bad}"`;
        break;
      }
      case "list":
        if (typeof v.label !== "string" || !v.label.trim()) return `${where}: "label" must be a heading like "reading"`;
        if (typeof v.where !== "object" || v.where === null || Array.isArray(v.where) || !Object.keys(v.where).length
          || Object.entries(v.where).some(([k, val]) => !types.has(k) || typeof val !== "string")) return `${where}: "where" must map fields to values, like { "status": "reading" }`;
        if (v.sort !== undefined && !types.has(v.sort)) return `${where}: "sort" must name a field`;
        if (v.aside !== undefined && !types.has(v.aside)) return `${where}: "aside" must name a field`;
        break;
      case "metrics":
        if (typeof v.label !== "string" || !v.label.trim()) return `${where}: "label" must be a heading like "sleep"`;
        if (v.tab !== undefined) {
          if (typeof v.tab !== "string" || !SLUG.test(v.tab) || v.metrics !== undefined) return `${where}: "tab" is the slug of a tab whose own metrics to show, and takes no "metrics" here`;
          break;
        }
        if (!Array.isArray(v.metrics) || !v.metrics.length) return `${where}: "metrics" must list { "field": <a number field>, ... }`;
        for (const m of v.metrics as any[]) {
          if (typeof m !== "object" || m === null || (m.tab === undefined ? !isField(m.field, ["int", "number"]) : typeof m.field !== "string" || !FIELD_NAME.test(m.field))) return `${where}: each metric needs "field", a number field`;
          if (m.tab !== undefined && (typeof m.tab !== "string" || !SLUG.test(m.tab))) return `${where}: a metric's "tab" is the slug of the tab whose number it is`;
          const keys = ["field", "name", "better", "finished", "change", "limit", "per", "goal", "label", "scale", "parts", "times", "tab"];
          const bad = Object.keys(m).find((k) => !keys.includes(k));
          if (bad) return `${where}: unknown metric key "${bad}" (keys: ${keys.join(", ")})`;
          if (m.name !== undefined && (typeof m.name !== "string" || !m.name.trim())) return `${where}: "name" must be what to call it, like "time asleep"`;
          if (m.parts !== undefined && (!Array.isArray(m.parts) || !m.parts.every((p: any) => typeof p === "object" && p !== null && isField(p.field, ["int", "number"]) && (p.name === undefined || (typeof p.name === "string" && p.name.trim()))
            && (p.better === undefined || p.better === "higher" || p.better === "lower") && Object.keys(p).every((k) => ["field", "name", "better"].includes(k))))) return `${where}: "parts" lists { "field": <a number field>, "name": "deep", "better": "higher" or "lower" }, the last two optional`;
          if (m.times !== undefined && (!Array.isArray(m.times) || m.times.length !== 2 || !m.times.every((n: unknown) => isField(n, ["datetime"])))) return `${where}: "times" must be two datetime fields, like ["bedtime", "wake_time"]`;
          if (m.better !== undefined && m.better !== "higher" && m.better !== "lower") return `${where}: "better" must be "higher" or "lower"`;
          for (const k of ["finished", "change"]) if (m[k] !== undefined && typeof m[k] !== "boolean") return `${where}: "${k}" must be true or false`;
          if (m.limit !== undefined && typeof m.limit !== "number") return `${where}: "limit" must be a number`;
          if (m.per !== undefined && m.per !== "week") return `${where}: "per" can only be "week"`;
          if (m.goal !== undefined && !isField(m.goal, ["int", "number"])) return `${where}: "goal" must name a number field`;
          const words = (x: unknown) => x === undefined || (Array.isArray(x) && x.every((w) => typeof w === "string"));
          if (m.label !== undefined && (typeof m.label !== "object" || !isField(m.label.field, ["text"]) || !words(m.label.good) || !words(m.label.bad)))
            return `${where}: "label" is { "field": <a text field>, "good": [words], "bad": [words] }`;
          if (m.scale !== undefined && (!Array.isArray(m.scale) || !m.scale.length || !m.scale.every((b: any, i: number, all: any[]) => typeof b === "object" && b !== null
            && typeof b.upTo === "number" && (i === 0 || b.upTo > all[i - 1].upTo) && typeof b.word === "string" && b.word.trim() && (b.tone === undefined || b.tone === "good" || b.tone === "bad"))))
            return `${where}: "scale" is a list of { "upTo": n, "word": "...", "tone": "good" or "bad" (optional) }, upTo rising`;
        }
        break;
      case "form": {
        const drawn = new Set((input as any[]).flatMap((w) => (w?.kind === "metrics" && Array.isArray(w.metrics) ? w.metrics : [])).filter((m) => m?.better && !m.tab).map((m) => m.field));
        if (!Array.isArray(v.of) || v.of.length !== 2 || !v.of.every((h: any) => typeof h === "object" && h !== null && typeof h.name === "string" && h.name.trim() && Array.isArray(h.fields) && h.fields.length && h.fields.every((f: unknown) => drawn.has(f as string))))
          return `${where}: "of" is two of { "name": "heart", "fields": [fields that a metrics view of this tab has, with "better"] }`;
        break;
      }
      case "load":
        if (!isField(v.field, ["int", "number"])) return `${where}: "field" must name a number field, like "training_load"`;
        break;
      case "limit":
        if (!isField(v.field, ["int", "number"])) return `${where}: "field" must name a number field, like "distance_km"`;
        if (v.where !== undefined && !whereOk(v.where)) return `${where}: "where" must map fields to values, like { "type": "run" }`;
        if (v.days !== undefined && (!Number.isInteger(v.days) || v.days < 7 || v.days > 366)) return `${where}: "days" must be a whole number from 7 to 366`;
        if (v.over !== undefined && (typeof v.over !== "number" || v.over <= 0 || v.over > 100)) return `${where}: "over" must be a percentage above 0, like 10`;
        break;
      case "weeks":
        if (!isField(v.by, ["enum", "text"])) return `${where}: "by" must name an enum or text field, like "type"`;
        if (!Array.isArray(v.fields) || !v.fields.length || !v.fields.every((n: unknown) => isField(n, ["int", "number"]))) return `${where}: "fields" must list number fields, like ["duration_min", "distance_km"]`;
        if (v.zones !== undefined && (!Array.isArray(v.zones) || v.zones.length < 2 || !v.zones.every((n: unknown) => isField(n, ["int", "number"])))) return `${where}: "zones" must list two or more number fields`;
        if (v.weeks !== undefined && (!Number.isInteger(v.weeks) || v.weeks < 2 || v.weeks > 52)) return `${where}: "weeks" must be a whole number from 2 to 52`;
        break;
      case "records":
        if (!Array.isArray(v.records) || !v.records.length) return `${where}: "records" must list { "label", "field", "best": "max" or "min", "where" (optional) }`;
        for (const r of v.records as any[]) {
          if (typeof r !== "object" || r === null || typeof r.label !== "string" || !r.label.trim() || !isField(r.field, ["int", "number"]) || (r.best !== "max" && r.best !== "min")
            || (r.where !== undefined && !whereOk(r.where))) return `${where}: each record is { "label": "longest run", "field": <a number field>, "best": "max" or "min", "where": { "type": "run" } (optional) }`;
        }
        if (v.days !== undefined && (!Number.isInteger(v.days) || v.days < 7 || v.days > 366)) return `${where}: "days" must be a whole number from 7 to 366`;
        break;
      case "graph":
        if (![...types.values()].includes("ref")) return `${where}: the tab needs a ref field to draw its links`;
        if (v.label !== undefined && (typeof v.label !== "string" || !v.label.trim())) return `${where}: "label" must be a heading like "connections"`;
        break;
      case "cards": {
        if (!isField(v.field, ["enum", "text"])) return `${where}: "field" must name an enum or text field, like "status"`;
        const options = fields.find((f) => f.name === v.field)!.options, value = (o: unknown) => typeof o === "string" && (!options || options.includes(o));
        for (const k of ["first", "last"]) if (v[k] !== undefined && (!Array.isArray(v[k]) || !v[k].every(value))) return `${where}: "${k}" must list values of "${v.field}", like ["on it", "next"]`;
        for (const k of ["now", "strike"]) if (v[k] !== undefined && !value(v[k])) return `${where}: "${k}" must be a value of "${v.field}"`;
        if (v.names !== undefined && (typeof v.names !== "object" || v.names === null || Array.isArray(v.names) || !Object.entries(v.names).every(([k, n]) => value(k) && typeof n === "string" && n.trim()))) return `${where}: "names" must map values of "${v.field}" to headings, like { "open": "due next" }`;
        if (v.sort !== undefined && !isField(v.sort, ["date", "datetime"])) return `${where}: "sort" must name a date field`;
        if (v.lead !== undefined && !isField(v.lead, ["int", "number"])) return `${where}: "lead" must name a number field, like "confidence"`;
        for (const k of ["sub", "foot"]) if (v[k] !== undefined && !types.has(v[k])) return `${where}: "${k}" must name a field`;
        if (v.say !== undefined && (typeof v.say !== "string" || !v.say.trim())) return `${where}: "say" must be a word to put before "foot", like "from"`;
        for (const k of ["icon", "mark"]) if (v[k] !== undefined && !isField(v[k], ["enum"])) return `${where}: "${k}" must name an enum field, like "kind"`;
        const bad = Object.keys(v).find((k) => !["kind", "page", "field", "first", "last", "names", "now", "strike", "sort", "lead", "sub", "foot", "say", "icon", "mark"].includes(k));
        if (bad) return `${where}: unknown key "${bad}"`;
        break;
      }
      case "horizons": {
        const missing = HORIZON_FIELDS.filter((n) => !types.has(n));
        if (missing.length) return `${where}: needs the fields ${HORIZON_FIELDS.join(", ")} (missing ${missing.join(", ")})`;
        const levels = fields.find((f) => f.name === "level" && f.type === "enum")?.options ?? [];
        if (!["life", "week", "day"].every((l) => levels.includes(l))) return `${where}: "level" must be an enum with life, week and day`;
        break;
      }
      default: return `views[${i}]: kind must be one of year, sports, overall, upcoming, calibration, list, metrics, form, load, limit, weeks, records, graph, cards, bets, horizons`;
    }
    views.push(v as View);
  }
  return views;
}

function checkValue(field: Field, value: unknown): Value | { error: string } {
  const fail = (what: string) => ({ error: `"${field.name}" ${what}` });
  if (field.type === "int" || field.type === "number") {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
    if (field.type === "int" && !Number.isInteger(n)) return fail("must be a whole number");
    if (!Number.isFinite(n)) return fail("must be a number");
    if (field.min !== undefined && n < field.min) return fail(`must be at least ${field.min}`);
    if (field.max !== undefined && n > field.max) return fail(`must be at most ${field.max}`);
    return n;
  }
  if (field.type === "ref") {
    // a title, or for many a list of them (one title alone is taken as a list of one); the api resolves them (src/refs.ts)
    const list = field.many && !Array.isArray(value) ? [value] : value;
    const ok = (x: unknown) => typeof x === "string" && x.trim() !== "" && x.length <= 200;
    if (!field.many) return ok(list) ? (list as string).trim() : fail(`must be the title of a row in ${field.to}, like "Acme"`);
    if (!Array.isArray(list) || !list.every(ok)) return fail(`must be a list of titles of rows in ${field.to}, like ["Ada", "Ben"]`);
    return [...new Set((list as string[]).map((x) => x.trim()))];
  }
  if (typeof value !== "string" && typeof value !== "number") return fail("must be text");
  const s = String(value).trim();
  switch (field.type) {
    case "date": return DATE.test(s) && validDate(s) ? s : fail("must be a date like 2026-11-18");
    case "datetime":
      if (field.time) return DATETIME.test(s) && /T.*(Z|[+-]\d{2}:\d{2})$/.test(s) && validDate(s) ? s : fail("needs a date and time with its offset, like 2026-11-18T09:30-08:00");
      return DATETIME.test(s) && validDate(s) ? s : fail("must be a date or iso date-time like 2026-11-18 or 2026-11-18T09:30-08:00");
    case "url": return /^https?:\/\/\S+$/.test(s) ? s : fail("must be a url starting with http:// or https://");
    case "enum": return field.options!.includes(s) ? s : fail(`must be one of: ${field.options!.join(", ")}`);
    case "lifts": { const lifts = parseLifts(s); return typeof lifts === "string" ? fail(`is not valid: ${lifts}`) : formatLifts(lifts); }
    default: return s;
  }
}
