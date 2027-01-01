import { realpathSync, statSync } from "node:fs";
import { extname, join, sep } from "node:path";

const files = realpathSync(new URL("../.cloudflare/static", import.meta.url));
const pdfAsset =
  /^\/_pdf-6\.5\.438\/(?:pdf(?:\.worker)?\.min\.mjs|(?:cmaps|standard_fonts|iccs|wasm)\/[\w.-]+\.(?:bcmap|pfb|ttf|icc|wasm|js))$/;
const types: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".html": "text/html; charset=utf-8",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 4175),
  fetch(request) {
    const url = new URL(request.url);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return new Response(null, { status: 403 });
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    let path = url.pathname;
    if (path === "/library" || path === "/library/") path = "/library-offline.html";
    if (
      path !== "/library-offline.html" &&
      path !== "/library-worker.js" &&
      !/^\/_library-[a-f0-9]+\.js$/.test(path) &&
      !pdfAsset.test(path)
    )
      return new Response(null, { status: 404 });
    try {
      const file = realpathSync(join(files, path));
      if (!file.startsWith(files + sep) || !statSync(file).isFile()) return new Response(null, { status: 404 });
      return new Response(request.method === "HEAD" ? null : Bun.file(file), {
        headers: {
          "Content-Type": types[extname(file)] ?? "application/octet-stream",
          "Cache-Control": path.startsWith("/_") ? "public, max-age=31536000, immutable" : "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  },
});
console.log(`library preview at ${server.url.origin}/library`);
