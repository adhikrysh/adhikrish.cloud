import type { Item } from "./store.ts";

export type Entry = {
  id: number;
  kind: "book" | "movie";
  title: string;
  creator?: string;
  status: "next" | "on it" | "finished" | "dropped";
  link?: string;
  ready?: boolean;
};

export async function catalog(signal: AbortSignal) {
  const rows: Entry[] = [];
  const originals = fetch("/api/_library/pdfs", { signal, redirect: "error" })
    .then(async (response) => new Set<string>(response.ok ? (await response.json()).ready : []))
    .catch(() => new Set<string>());
  let offset: number | null = 0;
  do {
    const response = await fetch("/api/recommendations?limit=100&offset=" + offset, { signal, redirect: "error" });
    if (!response.ok) throw Error("Couldn't read the library.");
    const data = (await response.json()) as { rows: Entry[]; next_offset: number | null };
    rows.push(...data.rows.filter((r) => (r.kind === "book" || r.kind === "movie") && r.status !== "dropped"));
    offset = data.next_offset;
  } while (offset !== null);
  const files = await originals;
  for (const row of rows) row.ready = files.has("saved-" + row.id);
  return rows;
}

// A link may be a review, storefront or trailer. Only open direct media sources.
export function source(row: Entry) {
  if (row.kind === "book") return row.ready ? "/api/_library/saved-" + row.id + "/pdf" : undefined;
  if (!row.link) return;
  try {
    const url = new URL(row.link);
    if (url.protocol !== "https:" || url.username || url.password) return;
    const supported = /\.(mp4|m4v|mov|webm|ogv)$/i;
    if (supported.test(url.pathname)) return url.href;
  } catch {
    /* allow attaching a file instead */
  }
}

export async function hide(row: Pick<Entry, "id">) {
  const r = await fetch("/api/recommendations/" + row.id, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "dropped" }),
    redirect: "error",
  });
  if (!r.ok || (await r.json()).row?.status !== "dropped") throw Error("Couldn't remove this title. Try again.");
}

export type Card = { item?: Item; row?: Entry };
export function cards(items: Item[], catalog: Entry[]) {
  const remaining = new Map(catalog.map((r) => [r.id, r]));
  const result: Card[] = items.map((item) => {
    const row = item.recommendation ? remaining.get(item.recommendation) : undefined;
    if (row) remaining.delete(row.id);
    return { item, row };
  });
  for (const row of remaining.values()) result.push({ row });
  return result;
}

export function status({ item, row }: Card) {
  if (row?.status === "finished" || (item?.duration && item.seconds === item.duration)) return "finished";
  return item ? "on it" : row?.status;
}

export function detail({ item, row }: Card) {
  if (!item && row) {
    const action = source(row) ? "" : row.kind === "book" ? "needs PDF" : "attach video";
    return [row.creator, action].filter(Boolean).join("  /  ");
  }
  if (item?.kind === "movie") {
    const seconds = Math.floor(item.seconds ?? 0);
    if (!seconds || item.seconds === item.duration) return "movie";
    return "resume at " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }
  return item?.pdf ? "page " + item.view.page + " of " + item.pages : "note";
}
