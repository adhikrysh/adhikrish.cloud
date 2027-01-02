import { libraryAssets } from "./library-build.ts";
import { releaseFiles } from "../release.mts";
import { cloudflare } from "@cloudflare/vite-plugin";
import { createHash } from "node:crypto";
import { cpSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin, type Rolldown } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// The worker imports ../../services.json and ../../design/*, so the dev server may read the repo root.
const repoRoot = here("../..");

// What only browsers run (the day page's react, the people map, the bets, the graphs) is written here and served by cloudflare as files,
// from the data center nearest you. Inside the worker they were three quarters of it, and every fresh start had to read them all.
const files = here(".cloudflare/static");
function headers() {
  mkdirSync(files, { recursive: true });
  // every name changes with what's in the file (a hash), so a browser may keep it forever
  writeFileSync(join(files, "_headers"), "/_*\n  Cache-Control: public, max-age=31536000, immutable\n");
  writeFileSync(join(files, "manifest.webmanifest"), JSON.stringify({
    id: "/", name: "senior intern", start_url: "/daily", scope: "/", display: "standalone",
    icons: [{ src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }]
  }));
  copyFileSync(here("favicon.svg"), join(files, "favicon.svg"));
  copyFileSync(here("apple-touch-icon.png"), join(files, "apple-touch-icon.png")); // the home screen icon, at the path ios asks for
}

/** The browser code in src, one file each: `import { path } from "virtual:day"` is where it's served, the same in dev. */
const BUNDLES = { library: "src/library/main.ts", brain: "src/brain/main.tsx", day: "src/day/main.tsx", people: "src/people/main.tsx", bets: "src/bets/main.tsx", trends: "src/trends/main.tsx" };
type Bundle = keyof typeof BUNDLES;
/** Bundles one into a file named after its contents: its path, and the sources it came from. */
async function bundle(name: Bundle) {
  const out = await build({ configFile: false, logLevel: "warn", publicDir: false, define: { "process.env.NODE_ENV": '"production"' }, oxc: { jsx: { runtime: "automatic", development: false } },
    build: { write: false, target: "es2022", lib: { entry: here(BUNDLES[name]), formats: ["iife"], name: "Page" } } }) as Rolldown.RolldownOutput[];
  const chunk = out[0].output[0], path = `/_${name}-${createHash("sha256").update(chunk.code).digest("hex").slice(0, 12)}.js`;
  writeFileSync(join(files, path), chunk.code);
  if (name === "library") libraryAssets(files, path);
  return { path, sources: chunk.moduleIds.filter((file) => !file.includes("node_modules") && !file.startsWith("\0")) };
}
const bundles = (): Plugin => ({
  name: "bundles",
  resolveId: (id) => (id.startsWith("virtual:") && id.slice(8) in BUNDLES ? `\0${id}` : undefined),
  async load(id) {
    if (!id.startsWith("\0virtual:") || !(id.slice(9) in BUNDLES)) return;
    const { path, sources } = await bundle(id.slice(9) as Bundle);
    for (const file of sources) this.addWatchFile(file);
    return `export const path = ${JSON.stringify(path)};`;
  },
});

// The e2e test points local d1 state at a fresh directory with SNRINTERN_STATE.
export default defineConfig(async ({ command }) => {
  if (command === "build") rmSync(files, { recursive: true, force: true }); // only what this version uses is deployed
  headers();
  const pdf = here("node_modules/pdfjs-dist");
  const dest = join(files, "_pdf-6.5.438");
  mkdirSync(dest, { recursive: true });
  for (const asset of ["cmaps", "standard_fonts", "wasm", "iccs", "LICENSE"]) cpSync(join(pdf, asset), join(dest, asset), { recursive: true });
  for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"]) copyFileSync(join(pdf, "legacy/build", file), join(dest, file));
  await Promise.all((Object.keys(BUNDLES) as Bundle[]).map(bundle)); // vite lists the files it can serve as it starts, so these must be there by then
  return {
    publicDir: files,
    define: { "import.meta.env.RESUME_SCRIPT": JSON.stringify(releaseFiles(files)) },
    plugins: [bundles(), cloudflare(process.env.SNRINTERN_STATE ? { persistState: { path: process.env.SNRINTERN_STATE } } : {})],
    server: { fs: { allow: [repoRoot] } },
  };
});
