// D1 access. Tabs are rows in `tabs` holding a json definition; data rows are json documents in `rows`.
// Every value, including json paths, goes through a bound parameter.
import { NOTES } from "./memory.ts";
import type { Data, Tab, TabDefinition } from "./schema.ts";
import type { Track } from "./track.ts";

export type Row = { id: number; created_at: string; updated_at: string; updated_by: string } & Data;

type TabRecord = { slug: string; position: number; definition: string };
type RowRecord = { id: number; data: string; created_at: string; updated_at: string; updated_by: string };

const toTab = (r: TabRecord): Tab => ({ slug: r.slug, position: r.position, ...JSON.parse(r.definition) });
const toRow = (r: RowRecord): Row => ({ id: r.id, created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by, ...JSON.parse(r.data) });

export async function tabs(db: D1Database): Promise<Tab[]> {
  return (await db.prepare("SELECT slug, position, definition FROM tabs ORDER BY position, slug").all<TabRecord>()).results.map(toTab);
}

/** What every page needs, in one trip: the tabs (the bar on top), who has written notes (the links at its right) and whatever `also`
 * asks, each question's rows in turn. `slug` is the tab being opened, or "" for the first one: when it has the horizons view its rows come along, in the order
 * `list` gives, because its page draws from them. */
export async function frame<T extends unknown[][]>(db: D1Database, slug: string | null, also: D1PreparedStatement[]): Promise<{ tabs: Tab[]; writers: string[]; rows: Row[]; also: T }> {
  const [t, writers, rows, ...others] = await db.batch<any>([
    db.prepare("SELECT slug, position, definition FROM tabs ORDER BY position, slug"),
    db.prepare("SELECT DISTINCT json_extract(data, '$.coach') AS coach FROM rows WHERE tab = ? AND coach IS NOT NULL").bind(NOTES),
    db.prepare(`SELECT rows.id, rows.data, rows.created_at, rows.updated_at, rows.updated_by FROM tabs JOIN rows ON rows.tab = tabs.slug
      WHERE tabs.slug = CASE ?1 WHEN '' THEN (SELECT slug FROM tabs WHERE json_extract(definition, '$.hidden') IS NOT 1 ORDER BY position, slug LIMIT 1) ELSE ?1 END
      AND EXISTS (SELECT 1 FROM json_each(tabs.definition, '$.views') WHERE json_extract(value, '$.kind') = 'horizons')
      ORDER BY json_extract(rows.data, '$.' || json_extract(tabs.definition, '$.sort')) DESC, rows.id DESC`).bind(slug),
    ...also,
  ]);
  return { tabs: t.results.map(toTab), writers: writers.results.map((r: { coach: string }) => r.coach), rows: rows.results.map(toRow), also: others.map((o) => o.results) as T };
}

export async function tab(db: D1Database, slug: string): Promise<Tab | null> {
  const r = await db.prepare("SELECT slug, position, definition FROM tabs WHERE slug = ?").bind(slug).first<TabRecord>();
  return r ? toTab(r) : null;
}

/** Creates or replaces a tab definition, and logs the change. */
export async function putTab(db: D1Database, slug: string, definition: TabDefinition, by: string): Promise<{ tab: Tab; created: boolean }> {
  const before = await tab(db, slug);
  const at = new Date().toISOString();
  const json = JSON.stringify(definition);
  const write = before
    ? db.prepare("UPDATE tabs SET definition = ?, updated_at = ?, updated_by = ? WHERE slug = ?").bind(json, at, by, slug)
    : db.prepare("INSERT INTO tabs (slug, position, definition, updated_at, updated_by) VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM tabs), ?, ?, ?)").bind(slug, json, at, by);
  const { slug: _s, position: _p, ...beforeDefinition } = before ?? ({} as Tab);
  await db.batch([
    write,
    db.prepare("INSERT INTO schema_log (at, by, tab, before, after) VALUES (?, ?, ?, ?, ?)").bind(at, by, slug, before ? JSON.stringify(beforeDefinition) : null, json),
  ]);
  return { tab: (await tab(db, slug))!, created: !before };
}

/** Moves a tab to sit right after another in the top bar's order, renumbering every tab 1, 2, 3... in one batch. */
export async function placeAfter(db: D1Database, slug: string, after: string): Promise<void> {
  const order = (await tabs(db)).map((t) => t.slug).filter((s) => s !== slug);
  order.splice(order.indexOf(after) + 1, 0, slug);
  await db.batch(order.map((s, i) => db.prepare("UPDATE tabs SET position = ? WHERE slug = ?").bind(i + 1, s)));
}

/** Puts the bar in this order: the tabs named, then any left out (hidden ones) in the order they had, renumbered 1, 2, 3... in one batch. */
export async function setOrder(db: D1Database, slugs: string[]): Promise<void> {
  const order = [...slugs, ...(await tabs(db)).map((t) => t.slug).filter((s) => !slugs.includes(s))];
  await db.batch(order.map((s, i) => db.prepare("UPDATE tabs SET position = ? WHERE slug = ?").bind(i + 1, s)));
}

/** Deletes a tab that has no rows, and logs it. Returns false if it still has rows. */
export async function deleteTab(db: D1Database, current: Tab, by: string): Promise<boolean> {
  if ((await count(db, current.slug)) > 0) return false;
  const { slug, position: _p, ...definition } = current;
  await db.batch([
    db.prepare("DELETE FROM tabs WHERE slug = ?").bind(slug),
    db.prepare("INSERT INTO schema_log (at, by, tab, before, after) VALUES (?, ?, ?, ?, NULL)").bind(new Date().toISOString(), by, slug, JSON.stringify(definition)),
  ]);
  return true;
}

export async function schemaLog(db: D1Database, limit: number) {
  return (await db.prepare("SELECT id, at, by, tab, before, after FROM schema_log ORDER BY id DESC LIMIT ?").bind(limit).all()).results
    .map((r: any) => ({ ...r, before: r.before && JSON.parse(r.before), after: r.after && JSON.parse(r.after) }));
}

export async function count(db: D1Database, slug: string): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM rows WHERE tab = ?").bind(slug).first<{ n: number }>())!.n;
}

export async function counts(db: D1Database): Promise<Map<string, number>> {
  const r = await db.prepare("SELECT tab, COUNT(*) AS n FROM rows GROUP BY tab").all<{ tab: string; n: number }>();
  return new Map(r.results.map((x) => [x.tab, x.n]));
}

/** A field's value in sql, its path written literally so sqlite can use an index on it (migrations/0004: `date` and `at`; a
 * bound path is never matched to an index). Field names are checked here as well as in the schema, since they're written in. */
const field = (name: string, column = "data") => {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) throw new Error(`not a field name: ${name}`);
  return `json_extract(${column}, '$.${name}')`;
};

/** Rows of a tab, sorted by the tab's sort field (newest or largest first, empty last). q matches any value.
 * No limit means every row: views and charts must see all of them, however many years of rows there are. */
export async function list(db: D1Database, t: Tab, { q, limit, offset = 0 }: { q?: string; limit?: number; offset?: number } = {}): Promise<Row[]> {
  // empty last: sqlite sorts null below every value, so a descending sort already puts rows without the field at the end,
  // and the index can then hand rows over in order and stop at the page's last one
  const order = t.sort === "id" ? "id DESC" : `${field(t.sort)} DESC, id DESC`;
  const where = q ? "AND EXISTS (SELECT 1 FROM json_each(rows.data) WHERE CAST(json_each.value AS TEXT) LIKE ?)" : "";
  const binds = [t.slug, ...(q ? [`%${q}%`] : []), limit ?? -1, offset]; // LIMIT -1: no limit in sqlite
  const sql = `SELECT id, data, created_at, updated_at, updated_by FROM rows WHERE tab = ? ${where} ORDER BY ${order} LIMIT ? OFFSET ?`;
  return (await db.prepare(sql).bind(...binds).all<RowRecord>()).results.map(toRow);
}

/** How many rows of a tab match q (all of them without it): how many pages a list has. */
export async function countMatching(db: D1Database, t: Tab, q?: string): Promise<number> {
  const where = q ? "AND EXISTS (SELECT 1 FROM json_each(rows.data) WHERE CAST(json_each.value AS TEXT) LIKE ?)" : "";
  return (await db.prepare(`SELECT COUNT(*) AS n FROM rows WHERE tab = ? ${where}`).bind(t.slug, ...(q ? [`%${q}%`] : [])).first<{ n: number }>())!.n;
}

export async function get(db: D1Database, slug: string, id: number): Promise<Row | null> {
  const r = await db.prepare("SELECT id, data, created_at, updated_at, updated_by FROM rows WHERE tab = ? AND id = ?").bind(slug, id).first<RowRecord>();
  return r ? toRow(r) : null;
}

export async function insert(db: D1Database, slug: string, data: Data, by: string): Promise<Row> {
  const at = new Date().toISOString();
  const r = await db.prepare("INSERT INTO rows (tab, data, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) RETURNING id, data, created_at, updated_at, updated_by")
    .bind(slug, JSON.stringify(data), at, at, by).first<RowRecord>();
  return toRow(r!);
}

/** Sets and removes fields on one row. Returns null if the row doesn't exist. One statement: sqlite merges only the given
 * fields into the row as it is then, so two writers changing different fields at once both keep theirs. */
export async function update(db: D1Database, slug: string, id: number, change: { set: Data; unset: string[] }, by: string): Promise<Row | null> {
  const patch = { ...change.set, ...Object.fromEntries(change.unset.map((name) => [name, null])) }; // json_patch removes a null
  const r = await db.prepare("UPDATE rows SET data = json_patch(data, ?), updated_at = ?, updated_by = ? WHERE tab = ? AND id = ? RETURNING id, data, created_at, updated_at, updated_by")
    .bind(JSON.stringify(patch), new Date().toISOString(), by, slug, id).first<RowRecord>();
  return r && toRow(r);
}

export async function remove(db: D1Database, slug: string, id: number): Promise<boolean> {
  return (await db.prepare("DELETE FROM rows WHERE tab = ? AND id = ?").bind(slug, id).run()).meta.changes > 0;
}


// ---- series: a row's intraday detail, read only by that row's page ----

/** `events`: what moved the line, and by how much (body battery: a sleep, a stressful hour, a run). */
export type Series = Record<string, { unit?: string; points: [number, number][]; events?: [minute: number, length: number, change: number, what: string][] }>;

/** A day's streams, or a run's track. */
export async function getSeries(db: D1Database, rowId: number): Promise<Series | Track | null> {
  const r = await db.prepare("SELECT data FROM series WHERE row_id = ?").bind(rowId).first<{ data: string }>();
  return r ? JSON.parse(r.data) : null;
}

export const putSeries = (db: D1Database, rowId: number, series: Series | Track) =>
  db.prepare("INSERT INTO series (row_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (row_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at")
    .bind(rowId, JSON.stringify(series), new Date().toISOString());

// ---- meta: small state kept between requests (how far back the garmin backfill has reached; the agent's instructions) ----

export async function getMeta(db: D1Database, key: string): Promise<string | null> {
  return (await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? null;
}

export const setMeta = (db: D1Database, key: string, value: string) =>
  db.prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(key, value, new Date().toISOString());

// ---- rows keyed by one field (a day): what a sync writes and what the metrics view reads ----

/** Row ids by the value of `field`, for the given values (each day a sync touched). */
export async function idsBy(db: D1Database, slug: string, field: string, values: string[]): Promise<Map<string, number>> {
  if (!values.length) return new Map();
  const marks = values.map(() => "?").join(", ");
  const r = await db.prepare(`SELECT id, json_extract(data, ?) AS k FROM rows WHERE tab = ? AND json_extract(data, ?) IN (${marks})`)
    .bind(`$.${field}`, slug, `$.${field}`, ...values).all<{ id: number; k: string }>();
  return new Map(r.results.map((x) => [x.k, x.id]));
}

/** Inserts rows keyed by `field`, or merges each into the row that already has its key (json_patch: given fields replace,
 * others stay), in one batch; returns each key's row id. A sync merges, so what one call knows never wipes what another fetched. */
export async function mergeBy(db: D1Database, slug: string, field: string, rows: Data[], by: string): Promise<Map<string, number>> {
  const keys = rows.map((r) => String(r[field]));
  const existing = await idsBy(db, slug, field, keys);
  const at = new Date().toISOString();
  await db.batch(rows.map((data, i) => existing.has(keys[i])
    ? mergeInto(db, existing.get(keys[i])!, data, by, at)
    : db.prepare("INSERT INTO rows (tab, data, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)").bind(slug, JSON.stringify(data), at, at, by)));
  return idsBy(db, slug, field, keys);
}

/** Merges fields into one row's data. */
export const mergeInto = (db: D1Database, id: number, data: Data, by: string, at = new Date().toISOString()) =>
  db.prepare("UPDATE rows SET data = json_patch(data, ?), updated_at = ?, updated_by = ? WHERE id = ?").bind(JSON.stringify(data), at, by, id);

/** Rows whose date field is on or after `since` (yyyy-mm-dd), oldest first. */
export async function since(db: D1Database, t: Tab, dateField: string, from: string): Promise<Row[]> {
  return (await db.prepare(`SELECT id, data, created_at, updated_at, updated_by FROM rows WHERE tab = ? AND ${field(dateField)} >= ? ORDER BY ${field(dateField)}`)
    .bind(t.slug, from).all<RowRecord>()).results.map(toRow);
}

/** Several fields of every dated row, oldest first: sqlite picks the values out, so years of rows cost no json parsing here.
 * values[i] is fields[i] (null where the row lacks it). */
export async function columns(db: D1Database, t: Tab, dateField: string, fields: string[]): Promise<{ id: number; date: string; values: (number | string | null)[] }[]> {
  const cols = fields.map((_, i) => `json_extract(data, ?${i + 2}) AS v${i}`).join(", ");
  const r = await db.prepare(`SELECT id, ${field(dateField)} AS date, ${cols} FROM rows WHERE tab = ?1 AND date IS NOT NULL ORDER BY date`)
    .bind(t.slug, ...fields.map((f) => `$.${f}`)).all<Record<string, number | string | null>>();
  return r.results.map((x) => ({ id: Number(x.id), date: String(x.date), values: fields.map((_, i) => x[`v${i}`]) }));
}
/** Fields of every dated row of several tabs, oldest first, each as `{"id":[..],"day":[..],"columns":{"<field>":[..]}}`: sqlite writes the json. */
export async function columnsAsJson(db: D1Database, of: { slug: string; date: string; fields: string[] }[]): Promise<{ slug: string; json: string }[]> {
  const read = await db.batch<Record<string, string>>(of.map(({ slug, date, fields }) => db.prepare(
    `SELECT json_group_array(id) AS ids, json_group_array(day) AS days${fields.map((_, i) => `, json_group_array(v${i}) AS c${i}`).join("")}
     FROM (SELECT id, substr(${field(date)}, 1, 10) AS day${fields.map((f, i) => `, ${field(f)} AS v${i}`).join("")} FROM rows WHERE tab = ? AND ${field(date)} IS NOT NULL ORDER BY ${field(date)}, id)`).bind(slug)));
  return read.map(({ results: [r] }, i) => ({ slug: of[i].slug, json: `{"id":${r.ids},"day":${r.days},"columns":{${of[i].fields.map((f, j) => `"${f}":${r[`c${j}`]}`).join(",")}}}` }));
}
/** Several numbers' whole history: one entry per row that has any of them. */
export async function history(db: D1Database, t: Tab, dateField: string, fields: string[]): Promise<{ id: number; date: string; values: (number | null)[] }[]> {
  return (await columns(db, t, dateField, fields)).map((x) => ({ ...x, values: x.values.map((v) => (v === null ? null : Number(v))) })).filter((x) => x.values.some((v) => v !== null));
}

/** Rows of a tab that have no series yet, dated on or after `from`, newest first (the days a sync still owes their detail). */
export async function missingSeries(db: D1Database, slug: string, dateField: string, from: string, limit: number): Promise<{ id: number; date: string }[]> {
  const date = field(dateField, "rows.data");
  return (await db.prepare(`SELECT rows.id AS id, ${date} AS date FROM rows LEFT JOIN series ON series.row_id = rows.id
    WHERE rows.tab = ? AND series.row_id IS NULL AND ${date} >= ? ORDER BY ${date} DESC LIMIT ?`)
    .bind(slug, from, limit).all<{ id: number; date: string }>()).results;
}

/** The newest run garmin recorded whose track isn't here yet. */
export const missingTrack = (db: D1Database, slug: string) =>
  db.prepare(`SELECT rows.id AS id, ${field("garmin_id", "rows.data")} AS garmin_id FROM rows LEFT JOIN series ON series.row_id = rows.id
    WHERE rows.tab = ? AND series.row_id IS NULL AND garmin_id IS NOT NULL AND ${field("type", "rows.data")} = 'run' ORDER BY ${field("at", "rows.data")} DESC LIMIT 1`)
    .bind(slug).first<{ id: number; garmin_id: number }>();

// ---- statements a sync batches ----

export const insertStatement = (db: D1Database, slug: string, data: Data, by: string, at = new Date().toISOString()) =>
  db.prepare("INSERT INTO rows (tab, data, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)").bind(slug, JSON.stringify(data), at, at, by);

export const unsetStatement = (db: D1Database, id: number, field: string, by: string) =>
  db.prepare("UPDATE rows SET data = json_remove(data, ?), updated_at = ?, updated_by = ? WHERE id = ?").bind(`$.${field}`, new Date().toISOString(), by, id);

export const deleteStatement = (db: D1Database, id: number) => db.prepare("DELETE FROM rows WHERE id = ?").bind(id);

/** Rows whose date or datetime field falls on `date` (its first ten characters, the local day it was written in). */
export async function sameDay(db: D1Database, slug: string, field: string, date: string): Promise<Row[]> {
  return (await db.prepare("SELECT id, data, created_at, updated_at, updated_by FROM rows WHERE tab = ? AND substr(json_extract(data, ?), 1, 10) = ?")
    .bind(slug, `$.${field}`, date).all<RowRecord>()).results.map(toRow);
}
