// Originals travel separately. This table holds the item and its editable page marks.
const maxBytes = 1_800_000;
const headers = { "content-type": "application/json", "cache-control": "private, no-store" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const fail = (status: number, error: string) => json({ error }, status);
const large = () => fail(413, "This item is too large to sync. Your local copy is still on this device.");

export function libraryId(id: string) {
  return /^[a-f0-9]{32}$/.test(id) || (/^saved-[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id.slice(6))));
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function snapshotValid(id: string, item: unknown, marks: unknown) {
  if (!object(item) || item.id !== id || !Array.isArray(marks)) return false;
  if (item.kind !== "book" && item.kind !== "note") return false;
  if (typeof item.pdf !== "boolean" || (item.kind === "book" && !item.pdf) || "stream" in item) return false;
  if (item.recommendation !== undefined &&
      (!Number.isSafeInteger(item.recommendation) || id !== "saved-" + item.recommendation)) return false;
  if (typeof item.title !== "string" || !Number.isFinite(item.modified)) return false;
  const pages = item.pages;
  if (typeof pages !== "number" || !Number.isSafeInteger(pages) || pages < 1) return false;
  const page = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= pages;
  const view = item.view;
  if (!object(view) || !page(view.page) || !Number.isFinite(view.x) || !Number.isFinite(view.y) ||
      typeof view.zoom !== "number" || !Number.isFinite(view.zoom) || view.zoom <= 0) return false;
  if (!Array.isArray(item.bookmarks) || !item.bookmarks.every(page)) return false;
  const seen = new Set<string>();
  for (const mark of marks) {
    if (!object(mark) || typeof mark.id !== "string" || !mark.id || seen.has(mark.id) || !page(mark.page)) return false;
    seen.add(mark.id);
    // Coordinates outside the PDF are intentional. A single dot is one x/y pair.
    if (mark.kind === "ink") {
      if (!Array.isArray(mark.points) || !mark.points.length || mark.points.length % 2 || !mark.points.every(Number.isFinite)) return false;
    } else if (mark.kind !== "text" || typeof mark.text !== "string" || !Number.isFinite(mark.x) || !Number.isFinite(mark.y)) return false;
  }
  return true;
}

async function body(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxBytes) return large();
  if (!request.body) return null;
  // Chunked transfers can arrive without a length.
  let size = 0, text = "";
  const decoder = new TextDecoder();
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxBytes) return large();
    text += decoder.decode(chunk, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); } catch { return null; }
}

export async function librarySync(request: Request, db: D1Database, id?: string) {
  if (!id) {
    if (request.method !== "GET") return fail(405, "use GET");
    const list = await db.prepare("SELECT id,revision,deleted FROM library_items ORDER BY id")
      .all<{ id: string; revision: number; deleted: number }>();
    return json({ items: list.results.map(row => ({ ...row, deleted: !!row.deleted })) });
  }
  if (!libraryId(id)) return fail(400, "invalid library id");
  if (request.method === "GET") {
    // Store the wire format once. Reading a large notebook need not parse and re-encode every point.
    const snapshot = await db.prepare("SELECT snapshot FROM library_items WHERE id=? AND deleted=0")
      .bind(id).first<string>("snapshot");
    return snapshot ? new Response(snapshot, { headers }) : fail(404, "item not found");
  }
  if (request.method !== "PUT" && request.method !== "DELETE") return fail(405, "use GET, PUT or DELETE");
  const input = await body(request);
  if (input instanceof Response) return input;
  if (!object(input) || typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision < 0)
    return fail(400, "send the revision you read");
  const revision = input.revision, deleted = request.method === "DELETE" ? 1 : 0;
  let snapshot: string | null = null;
  if (!deleted) {
    if (!snapshotValid(id, input.item, input.marks)) return fail(400, "invalid library item or marks");
    snapshot = JSON.stringify({ item: input.item, marks: input.marks, revision: revision + 1 });
    if (new TextEncoder().encode(snapshot).length > maxBytes) return large();
  }
  // A single conditional statement decides the winner across devices.
  const write = revision === 0
    ? db.prepare("INSERT INTO library_items(id,revision,deleted,snapshot) VALUES(?,1,?,?) ON CONFLICT(id) DO NOTHING RETURNING revision")
        .bind(id, deleted, snapshot)
    : db.prepare("UPDATE library_items SET revision=revision+1,deleted=?,snapshot=? WHERE id=? AND revision=? AND deleted=0 RETURNING revision")
        .bind(deleted, snapshot, id, revision);
  const saved = await write.first();
  if (saved) return json(saved);
  // A response can be lost after commit. Only acknowledge an identical retry.
  const retry = await db.prepare("SELECT revision FROM library_items WHERE id=? AND revision=? AND deleted=? AND snapshot IS ?")
    .bind(id, revision + 1, deleted, snapshot).first();
  return retry ? json(retry) : fail(409, "this item changed on another device");
}
