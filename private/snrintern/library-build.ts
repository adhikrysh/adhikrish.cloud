import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex").slice(0, 16);

export function libraryAssets(files: string, script: string): void {
  if (!/^\/_library-[a-f0-9]+\.js$/.test(script)) throw Error("Expected a versioned library bundle");
  const base = source("../../design/base.css").replace(/@font-face\s*\{[^}]*\}/g, "");
  const css = base + source("src/base.css") + "\n:root { --bg: black; }\n" + source("src/library/library.css");
  const shell = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>library | senior intern</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#000"><style>${css}</style>
<script defer src="${script}"></script></head><body><div id="library"></div></body></html>`;
  writeFileSync(join(files, "library-offline.html"), shell);

  const pdf = "/_pdf-6.5.438/";
  const resources = [];
  for (const folder of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
    for (const name of readdirSync(join(files, pdf, folder)).sort()) {
      if (/\.(bcmap|pfb|ttf|icc|wasm|js)$/.test(name)) resources.push(pdf + folder + "/" + name);
    }
  }
  const config = { script, shell, pdf, resources };
  const worker = stripTypeScriptTypes(source("src/library/offline-worker.ts"));
  const settings = JSON.stringify(config);
  writeFileSync(
    join(files, "library-worker.js"),
    `const config = ${settings};\nconst revision = "${hash(settings + worker)}";\n${worker}`,
  );
}
