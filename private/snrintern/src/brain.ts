// Wikilinks retain their spelling in Markdown. The name table resolves old names and forward references.
const json = (value: unknown, status = 200) => Response.json(value, { status });
const fail = (error: string, status = 400) => json({ error }, status);
export function references(body: string) {
  const prose = body.replace(/^```[^\n]*\n[\s\S]*?^```.*$|`[^`\n]*`/gm, "");
  return JSON.stringify([...new Set([...prose.matchAll(/\[\[([^\]\n|#]+)(?:[^\]\n]*)\]\]/g)]
    .map(m => m[1].trim().split("/").pop()!.replace(/\.md$/i, "")).filter(Boolean))]);
}

export async function brain(request: Request, db: D1Database, path?: string) {
  const params = new URL(request.url).searchParams;
  const query = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
  const archived = Number(params.get("archive") === "1");
  // Include archived sources so retrying an import cannot resurrect a note.
  if (request.method === "GET" && path === "sources") {
    return json((await query("SELECT id,source FROM brain WHERE source IS NOT NULL").all()).results);
  }
  if (request.method === "GET" && path === "graph") {
    const [nodes, edges] = await db.batch([
      query("SELECT id,title,topic FROM brain WHERE archived=? ORDER BY topic,title", archived),
      query(`SELECT DISTINCT l.note AS a,n.note AS b FROM brain_links l JOIN brain_names n ON n.name=l.name
        JOIN brain a ON a.id=l.note JOIN brain b ON b.id=n.note WHERE a.archived=? AND b.archived=? AND a.id!=b.id`, archived, archived),
    ]);
    return json({ nodes: nodes.results, edges: edges.results });
  }
  if (path && !/^[1-9]\d*$/.test(path)) return fail("unknown note", 404);
  const id = Number(path);
  if (request.method === "GET" && !path) {
    const q = params.get("q")?.trim() ?? "";
    const terms = q.match(/[\p{L}\p{N}]+/gu)?.slice(0, 24).map(t => `"${t}"*`).join(" AND ");
    if (q && !terms) return json({ notes: [], next_offset: null });
    const offset = Math.max(0, parseInt(params.get("offset") ?? "0") || 0);
    const topic = params.get("topic");
    const filter = topic ? " AND b.topic=?" : "";
    const list = await query(`SELECT b.id,b.title,b.topic,b.revision,b.changed,
      ${terms ? "snippet(brain_search,1,'','','…',24)" : "substr(b.body,1,160)"} AS excerpt
      FROM brain b ${terms ? "JOIN brain_search ON brain_search.rowid=b.id WHERE brain_search MATCH ? AND" : "WHERE"}
      b.archived=?${filter} ORDER BY ${terms ? "bm25(brain_search,10,1)," : ""} b.changed DESC,b.id DESC LIMIT 41 OFFSET ?`,
      ...terms ? [terms] : [], archived, ...topic ? [topic] : [], offset).all();
    return json({ notes: list.results.slice(0,40), next_offset: list.results.length > 40 ? offset+40 : null });
  }
  if (request.method === "GET") {
    const [row, links, backlinks] = await db.batch([
      query("SELECT id,title,topic,body,source,revision,changed,archived FROM brain WHERE id=?", id),
      query(`SELECT l.name,b.id,b.title FROM brain_links l JOIN brain_names n ON n.name=l.name
        JOIN brain b ON b.id=n.note WHERE l.note=? AND b.archived=0`, id),
      query(`SELECT DISTINCT b.id,b.title FROM brain_names n JOIN brain_links l ON l.name=n.name
        JOIN brain b ON b.id=l.note WHERE n.note=? AND b.archived=0 AND b.id!=? ORDER BY b.title`, id,id)
    ]);
    return row.results.length ? json({ ...row.results[0] as object, links: links.results, backlinks: backlinks.results }) : fail("note missing",404);
  }
  if (request.method !== (path ? "PUT" : "POST")) return fail("use POST to create or PUT to edit",405);
  const input = await request.json<Record<string,unknown>>().catch(() => null);
  if (!input || typeof input.title !== "string" || !input.title.trim() || input.title.length > 500 ||
    typeof input.body !== "string" || typeof input.topic !== "string" || !input.topic.trim() || input.topic.length > 200 ||
    (input.archived !== undefined && ![0,1].includes(Number(input.archived)))) return fail("provide title, topic and Markdown body");
  if (new TextEncoder().encode(input.body).length > 500000) return fail("note too large",413);
  if (path && !Number.isInteger(input.revision)) return fail("provide the revision you read");
  const source = input.source ?? null;
  if (source !== null && (typeof source !== "string" || !/^[\w-]{10,100}$/.test(source))) return fail("invalid Drive ID");
  const fields = [input.title.trim(), input.topic.trim(), input.body, references(input.body)];
  try {
    const result = await (path
      ? query(`UPDATE brain SET title=?,topic=?,body=?,refs=?,archived=coalesce(?,archived),revision=revision+1,
          changed=CURRENT_TIMESTAMP WHERE id=? AND revision=? RETURNING id,revision`, ...fields, input.archived == null ? null : Number(input.archived),id,input.revision)
      : query(`INSERT INTO brain(title,topic,body,refs,archived,source) VALUES(?,?,?,?,?,?) RETURNING id,revision`,
          ...fields, Number(input.archived ?? 0),source)).first();
    return result ? json(result,path ? 200 : 201) : fail("note changed or missing, reload before saving",409);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return fail("title, alias or source already used",409);
    throw e;
  }
}
