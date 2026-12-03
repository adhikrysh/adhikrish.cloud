import { cloudflare } from "@cloudflare/vite-plugin";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin, type Rolldown } from "vite";

// The worker imports ../../services.json and ../../design/*, so the dev server may read the repo root.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/** The daily page's browser code (src/day, react) as one script inside the worker: `import { code, path } from "virtual:day"`.
 * The path carries a hash of the code, so a browser may keep it forever and still gets every new version. The same in dev. */
const day = (): Plugin => ({
  name: "day",
  resolveId: (id) => (id === "virtual:day" ? "\0virtual:day" : undefined),
  async load(id) {
    if (id !== "\0virtual:day") return;
    const entry = fileURLToPath(new URL("src/day/main.tsx", import.meta.url));
    const out = await build({ configFile: false, logLevel: "warn", publicDir: false, define: { "process.env.NODE_ENV": '"production"' }, oxc: { jsx: { runtime: "automatic", development: false } },
      build: { write: false, target: "es2022", lib: { entry, formats: ["iife"], name: "Day" } } }) as Rolldown.RolldownOutput[];
    const chunk = out[0].output[0];
    for (const file of chunk.moduleIds) if (!file.includes("node_modules") && !file.startsWith("\0")) this.addWatchFile(file);
    const path = `/_day-${createHash("sha256").update(chunk.code).digest("hex").slice(0, 12)}.js`;
    return `export const path = ${JSON.stringify(path)};\nexport const code = ${JSON.stringify(chunk.code)};`;
  },
});

// The e2e test points local d1 state at a fresh directory with SNRINTERN_STATE.
export default defineConfig({
  plugins: [day(), cloudflare(process.env.SNRINTERN_STATE ? { persistState: { path: process.env.SNRINTERN_STATE } } : {})],
  server: { fs: { allow: [repoRoot] } },
});
