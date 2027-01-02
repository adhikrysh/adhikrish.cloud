// Originals are immutable. Replacing a file under saved ink would move the ink to another document.
import { get, type Row } from "./db.ts";
import { libraryId } from "./library-sync.ts";

export type LibraryPdfEnv = {
  DB: D1Database;
  LIBRARY_PDFS?: R2Bucket;
  LIBRARY_PDF_TEST_ORIGIN?: string;
};

const maxBytes = 64 * 1024 * 1024;
const prefix = "originals/";
const key = (id: string) => prefix + id + ".pdf";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

async function deleted(db: D1Database, id: string) {
  return !!await db.prepare("SELECT 1 FROM library_items WHERE id = ? AND deleted = 1").bind(id).first();
}

async function list(env: LibraryPdfEnv) {
  const bucket = env.LIBRARY_PDFS;
  const ready: string[] = [];
  if (bucket) {
    const tombstones = await env.DB.prepare("SELECT id FROM library_items WHERE deleted = 1").all<{ id: string }>();
    const hidden = new Set(tombstones.results.map(({ id }) => id));
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, cursor });
      for (const file of page.objects) {
        const id = file.key.slice(prefix.length, -4);
        if (file.key === key(id) && libraryId(id) && !hidden.has(id)) ready.push(id);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  return Response.json({ enabled: !!bucket, ready }, { headers });
}

// Only a repeated upload needs a byte comparison. Hash both streams without buffering a book.
async function checksum(body: ReadableStream) {
  const hash = new crypto.DigestStream("SHA-256");
  const [digest] = await Promise.all([hash.digest, body.pipeTo(hash)]);
  return new Uint8Array(digest);
}

async function store(bucket: R2Bucket, id: string, input: Request | Response) {
  const media = input.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (media !== "application/pdf" && media !== "application/octet-stream") return fail(415, "expected a PDF");
  const size = Number(input.headers.get("content-length"));
  if (!Number.isSafeInteger(size) || size <= 0) return fail(411, "a known file size is required");
  if (size > maxBytes) return fail(413, "PDF exceeds 64 MiB");
  const body = input.body;
  if (!body || size < 8 || !/^(identity)?$/i.test(input.headers.get("content-encoding") ?? ""))
    return fail(415, "expected an uncompressed PDF file");

  const path = key(id);
  const existing = await bucket.get(path);
  if (existing) {
    if (existing.size === size) {
      const [a, b] = await Promise.all([checksum(body), checksum(existing.body)]);
      if (a.every((byte, i) => byte === b[i])) return Response.json({ id, size }, { headers });
    } else await existing.body.cancel();
    return fail(409, "the original PDF is different");
  }

  // Peek at the header, then let workerd pipe the rest directly into a size-limited R2 write.
  const reader = body.getReader({ mode: "byob" });
  const { value } = await reader.readAtLeast(8, new Uint8Array(8));
  reader.releaseLock();
  if (!value || !/^%PDF-[12]\.\d/.test(new TextDecoder().decode(value))) return fail(415, "invalid PDF signature");

  const { readable, writable } = new FixedLengthStream(size);
  const upload = bucket.put(path, readable, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: "application/pdf" },
  });
  const pump = async () => {
    const writer = writable.getWriter();
    await writer.write(value);
    writer.releaseLock();
    await body.pipeTo(writable);
  };
  const [stored] = await Promise.all([upload, pump()]);
  if (!stored) return fail(409, "the original PDF was already stored");
  return Response.json({ id, size }, { status: 201, headers });
}

// Called only after Access and the owner-only API guard have both passed.
export async function libraryPdf(request: Request, env: LibraryPdfEnv): Promise<Response> {
  const path = new URL(request.url).pathname;
  try {
    if (path === "/api/_library/pdfs") return request.method === "GET" ? await list(env) : fail(405, "use GET");
    const id = /^\/api\/_library\/([^/]+)\/pdf$/.exec(path)?.[1];
    if (!id || !libraryId(id)) return fail(400, "invalid document id");
    const bucket = env.LIBRARY_PDFS;
    if (!bucket) return fail(503, "PDF storage unavailable");
    if (await deleted(env.DB, id)) return fail(410, "document deleted");
    if (request.method === "PUT") return await store(bucket, id, request);
    if (request.method !== "GET") return fail(405, "use GET or PUT");
    const file = await bucket.get(key(id));
    if (!file) return fail(404, "no saved PDF");
    return new Response(file.body, { headers: {
      ...headers,
      "Content-Type": "application/pdf",
      "Content-Disposition": "attachment",
      "Content-Length": String(file.size),
      "Content-Security-Policy": "sandbox",
    } });
  } catch {
    return fail(503, "could not access PDF storage");
  }
}

// Accept only direct HTTPS links. No supplied headers, private-network bindings, proxies or redirects.
function direct(link: string, testOrigin?: string): URL | undefined {
  let url: URL;
  try { url = new URL(link); } catch { return; }
  const host = url.hostname;
  if (url.protocol !== "https:" || url.username || url.password || url.port || !/\.pdf$/i.test(url.pathname)) return;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host) ||
      /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|corp|home|private|lan|onion|arpa|alt|test|invalid|adhikrish\.cloud)$/i.test(host)) return;
  if (testOrigin !== undefined) {
    if (host !== "library.example.org" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(testOrigin)) return;
    return new URL(testOrigin + url.pathname + url.search);
  }
  return url;
}

// Run in waitUntil on an authenticated agent's recommendation write, never on a shelf click.
export function acquirePdf(env: LibraryPdfEnv, ctx: ExecutionContext, row: Row) {
  const bucket = env.LIBRARY_PDFS;
  if (!bucket || row.kind !== "book" || typeof row.link !== "string") return;
  const url = direct(row.link, env.LIBRARY_PDF_TEST_ORIGIN);
  if (!url) return;
  const id = "saved-" + row.id;
  async function download(target: URL, storage: R2Bucket) {
    if (await deleted(env.DB, id) || await storage.head(key(id))) return;
    const result = await fetch(target.href, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    try {
      if (result.status !== 200) return;
      const current = await get(env.DB, "recommendations", row.id);
      if (current?.kind !== "book" || current.link !== row.link) return;
      const response = await store(storage, id, result);
      if (!response.ok) console.warn("library PDF rejected", row.id, response.status);
    } finally {
      if (result.body && !result.bodyUsed) await result.body.cancel();
    }
  }
  ctx.waitUntil(download(url, bucket).catch(() => console.warn("library PDF unavailable", row.id)));
}
