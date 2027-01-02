// The fake source runs outside workerd. It receives no credentials or user data.
import assert from "node:assert/strict";

function blankPdf() {
  let file = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const object of [
    "/Type /Catalog /Pages 2 0 R",
    "/Type /Pages /Kids [3 0 R] /Count 1",
    "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]",
  ]) {
    offsets.push(file.length);
    file += `${offsets.length} 0 obj\n<< ${object} >>\nendobj\n`;
  }
  const xref = file.length;
  file += "xref\n0 4\n0000000000 65535 f \n";
  for (const offset of offsets) file += String(offset).padStart(10, "0") + " 00000 n \n";
  return file + `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

export function startLibraryPdfSource() {
  const paths: string[] = [];
  const pdf = blankPdf();
  let leaked = false;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    const { pathname } = new URL(request.url);
    paths.push(pathname);
    for (const header of ["authorization", "cookie", "cf-access-jwt-assertion", "cf-access-client-secret", "referer"]) {
      if (request.headers.has(header)) leaked = true;
    }
    if (pathname === "/redirect.pdf") return Response.redirect(new URL("/unexpected.pdf", request.url), 302);
    if (pathname === "/page.pdf") return new Response("<p>wrong format</p>", { headers: { "content-type": "text/html" } });
    return new Response(pathname === "/invalid.pdf" ? "not a PDF at all" : pdf, { headers: { "content-type": "application/pdf" } });
  } });
  return { origin: server.url.origin, pdf, paths, leaked: () => leaked, stop: () => server.stop(true) };
}

export async function checkLibraryPdfs(origin: string, owner: string, agent: string, source: ReturnType<typeof startLibraryPdfSource>) {
  const request = (path: string, method = "GET", body?: string, token = owner, type = "application/json") =>
    fetch(origin + "/api/" + path, { method, headers: { "cf-access-jwt-assertion": token, "content-type": type }, body });
  const link = (path: string) => "https://library.example.org/" + path;
  const ids: number[] = [];
  async function add(path: string, token = agent) {
    const data = { title: "sample " + path, kind: "book", status: "next", link: link(path) };
    const result = await request("recommendations", "POST", JSON.stringify(data), token);
    assert.equal(result.status, 201);
    const id = (await result.json()).row.id;
    ids.push(id);
    return id;
  }
  const file = (id: number) => "_library/saved-" + id + "/pdf";
  const list = async () => {
    const r = await request("_library/pdfs");
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.enabled, true);
    return data.ready as string[];
  };
  async function waitForFile(id: number) {
    for (let n = 0; n < 60; n++) {
      const read = await request(file(id));
      if (read.status === 404) { await Bun.sleep(50); continue; }
      assert.equal(read.status, 200);
      assert.equal(read.headers.get("content-type"), "application/pdf");
      assert.match(read.headers.get("cache-control") ?? "", /no-store/);
      assert.equal(await read.text(), source.pdf);
      return;
    }
    assert.fail("no saved PDF for " + id + ", source requests: " + source.paths.join(", "));
  }
  try {
    const id = await add("book.pdf");
    await waitForFile(id);
    assert.ok((await list()).includes("saved-" + id));
    assert.equal((await request(file(id), "GET", undefined, agent)).status, 403);
    assert.equal((await request("_library/pdfs", "GET", undefined, agent)).status, 403);

    const standalone = "_library/" + "cafe".repeat(8);
    const put = (body: string) => request(standalone + "/pdf", "PUT", body, owner, "application/pdf");
    assert.equal((await put("invalid bytes")).status, 415);
    assert.equal((await put(source.pdf)).status, 201);
    assert.equal((await put(source.pdf)).status, 200);
    assert.equal((await put(source.pdf.replace("612", "641"))).status, 409);
    assert.equal(await (await request(standalone + "/pdf")).text(), source.pdf);
    assert.equal((await request(standalone, "DELETE", JSON.stringify({ revision: 0 }))).status, 200);
    assert.equal((await request(standalone + "/pdf")).status, 410);
    assert.ok(!(await list()).includes("cafe".repeat(8)));

    const skipped = [];
    for (const path of ["page.pdf", "invalid.pdf", "redirect.pdf", "shop"]) skipped.push(await add(path));
    skipped.push(await add("not-an-agent.pdf", owner));
    const update = await add("catalog");
    const patch = await request("recommendations/" + update, "PATCH", JSON.stringify({ link: link("second.pdf") }), agent);
    assert.equal(patch.status, 200);
    await waitForFile(update);
    for (const missing of skipped) assert.equal((await request(file(missing))).status, 404);
    assert.equal(source.leaked(), false);
    assert.deepEqual([...source.paths].sort(), ["/book.pdf", "/invalid.pdf", "/page.pdf", "/redirect.pdf", "/second.pdf"]);
  } finally {
    for (const id of ids) await request("recommendations/" + id, "DELETE", undefined, agent);
  }
}
