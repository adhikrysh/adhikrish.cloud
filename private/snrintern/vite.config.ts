import { cloudflare } from "@cloudflare/vite-plugin";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, defineConfig, minifySync, type Plugin, type Rolldown } from "vite";
import { CHARTS_PATH } from "./src/charts.ts";
import { GRAPH_PATH } from "./src/graph.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// The worker imports ../../services.json and ../../design/*, so the dev server may read the repo root.
const repoRoot = here("../..");

// What only browsers run (the chart and graph libraries, the day page's react) is written here and served by cloudflare as files,
// from the data center nearest you. Inside the worker they were three quarters of it, and every fresh start had to read them all.
const files = here(".cloudflare/static");
const lib = (path: string) => readFileSync(here(`node_modules/${path}`), "utf8");
function libraries() {
  mkdirSync(files, { recursive: true });
  // every name changes with what's in the file (a version or a hash), so a browser may keep it forever
  writeFileSync(join(files, "_headers"), "/_*\n  Cache-Control: public, max-age=31536000, immutable\n");
  // the browser build (a global LightweightCharts), read by path: the package's exports field only lists its module builds
  writeFileSync(join(files, CHARTS_PATH), lib("lightweight-charts/dist/lightweight-charts.standalone.production.js"));
  // fcose needs cose-base, which needs layout-base: their browser builds, in that order, as one file. the first two carry their licences, so they stay as they came
  writeFileSync(join(files, GRAPH_PATH), [lib("cytoscape/dist/cytoscape.min.js"), lib("layout-base/layout-base.js"), ...["cose-base/cose-base.js", "cytoscape-fcose/cytoscape-fcose.js"].map((p) => minifySync(p, lib(p)).code)].join(";\n"));
}

/** Bundles the daily page's browser code (src/day, react) into one file: its path, and the sources it came from. */
async function bundleDay() {
  const out = await build({ configFile: false, logLevel: "warn", publicDir: false, define: { "process.env.NODE_ENV": '"production"' }, oxc: { jsx: { runtime: "automatic", development: false } },
    build: { write: false, target: "es2022", lib: { entry: here("src/day/main.tsx"), formats: ["iife"], name: "Day" } } }) as Rolldown.RolldownOutput[];
  const chunk = out[0].output[0], path = `/_day-${createHash("sha256").update(chunk.code).digest("hex").slice(0, 12)}.js`;
  writeFileSync(join(files, path), chunk.code);
  return { path, sources: chunk.moduleIds.filter((file) => !file.includes("node_modules") && !file.startsWith("\0")) };
}
/** `import { path } from "virtual:day"`, the same in dev. */
const day = (): Plugin => ({
  name: "day",
  resolveId: (id) => (id === "virtual:day" ? "\0virtual:day" : undefined),
  async load(id) {
    if (id !== "\0virtual:day") return;
    const { path, sources } = await bundleDay();
    for (const file of sources) this.addWatchFile(file);
    return `export const path = ${JSON.stringify(path)};`;
  },
});

// The e2e test points local d1 state at a fresh directory with SNRINTERN_STATE.
export default defineConfig(async ({ command }) => {
  if (command === "build") rmSync(files, { recursive: true, force: true }); // only what this version uses is deployed
  libraries();
  await bundleDay(); // vite lists the files it can serve as it starts, so this one must be there by then
  return {
    publicDir: files,
    plugins: [day(), cloudflare(process.env.SNRINTERN_STATE ? { persistState: { path: process.env.SNRINTERN_STATE } } : {})],
    server: { fs: { allow: [repoRoot] } },
  };
});
