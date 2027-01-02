// Exercises the authenticated Worker and real local D1 migrations from e2e.test.ts.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function checkLibrarySync(origin: string, owner: string, agent: string, artifacts: string) {
  const base = origin + "/api/_library";
  const id = crypto.randomUUID().replaceAll("-", "");
  const log: { method: string; path: string; status: number }[] = [];
  async function send(path: string, method = "GET", body?: unknown, token = owner, from = origin) {
    const response = await fetch(base + path, {
      method, redirect: "manual",
      headers: { "content-type": "application/json", origin: from, "cf-access-jwt-assertion": token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const status = response.status;
    log.push({ method, path, status });
    if (response.ok) assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    return { status, data: await response.json() as any };
  }
  const path = "/" + id;
  const item = {
    id, kind: "note", title: "lecture", pdf: true, pages: 4, modified: 42, bookmarks: [2, 4],
    view: { page: 2, x: -5.25, y: 220, zoom: 2.5 },
  };
  const marks = [
    { kind: "ink", id: "a", page: 2, points: [-52.25, 3, -24, 19, 55, 75] },
    { kind: "text", id: "b", page: 4, x: 788, y: 212, text: "two lines\n角度" },
  ];
  const initial = { revision: 0, item, marks };
  assert.equal((await send(path)).status, 404);
  assert.equal((await send(path, "PUT", initial, owner, "https://example.invalid")).status, 403);
  for (const route of ["", path, path + "/pdf", "/pdfs"]) assert.equal((await send(route, "GET", undefined, agent)).status, 403);
  assert.equal((await send(path, "PUT", initial, agent)).status, 403);
  assert.equal((await send(path + "/pdf/nested")).status, 404);
  assert.equal((await send("/bad-id", "PUT", initial)).status, 400);
  assert.equal((await send(path, "PUT", { ...initial, item: { ...item, kind: "movie" } })).status, 400);
  assert.equal((await send(path, "PUT", { ...initial, marks: [marks[0], marks[0]] })).status, 400);
  assert.equal((await send(path, "PUT", { ...initial, marks: [{ ...marks[0], points: [4] }] })).status, 400);
  for (let i = 0; i < 2; i++) assert.deepEqual((await send(path, "PUT", initial)).data, { revision: 1 });
  assert.deepEqual((await send(path)).data, { ...initial, revision: 1 });
  const indexEntry = async () => (await send("")).data.items.find((entry: { id: string }) => entry.id === id);
  assert.deepEqual(await indexEntry(), { id, revision: 1, deleted: false });

  // Two devices race with the same base revision. No stale update can overwrite the winner.
  const edits = ["first", "second"].map(title => ({ item: { ...item, title }, marks: [marks[0]], revision: 1 }));
  const results = await Promise.all(edits.map(edit => send(path, "PUT", edit)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const winner = edits[results.findIndex(r => r.status === 200)];
  assert.deepEqual((await send(path, "PUT", winner)).data, { revision: 2 });
  assert.equal((await send(path, "DELETE", { revision: 1 })).status, 409);
  const large = { ...initial, revision: 2, marks: [{ ...marks[1], text: "文".repeat(610_000) }] };
  assert.equal((await send(path, "PUT", large)).status, 413);
  assert.deepEqual((await send(path)).data, { ...winner, revision: 2 });
  for (let i = 0; i < 2; i++) assert.deepEqual((await send(path, "DELETE", { revision: 2 })).data, { revision: 3 });
  assert.equal((await send(path)).status, 404);
  assert.deepEqual(await indexEntry(), { id, revision: 3, deleted: true });
  assert.equal((await send(path, "PUT", initial)).status, 409);
  assert.equal((await send(path, "PUT", { ...initial, revision: 3 })).status, 409);

  // Catalog IDs also work, without requiring the original PDF to arrive first.
  const book = { ...item, kind: "book", recommendation: 8340082, id: "saved-8340082" };
  const bookPath = "/" + book.id;
  assert.deepEqual((await send(bookPath, "PUT", { ...initial, item: book })).data, { revision: 1 });
  assert.deepEqual((await send(bookPath)).data.item, book);
  assert.deepEqual((await send(bookPath, "DELETE", { revision: 1 })).data, { revision: 2 });
  writeFileSync(join(artifacts, "library-sync.json"), JSON.stringify(log, null, 2));
}
