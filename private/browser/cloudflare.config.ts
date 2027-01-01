import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./worker.ts" with { type: "cf-worker" };
export default defineConfig({
  worker: {
    name: "browser-sessions",
    entrypoint,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    previewUrls: false,
    triggers: [
      triggers.fetch({
        pattern: "seniorintern.adhikrish.cloud/api/browser/*",
        zone: "adhikrish.cloud",
      }),
      triggers.scheduled({ schedule: "23 * * * *" }),
    ],
    env: {
      DB: bindings.d1({
        name: "browser-sessions",
        id: process.env.BROWSER_DB_ID || "00000000-0000-0000-0000-000000000000",
      }),
      BROWSER: bindings.browser(),
      SESSION_KEY: bindings.secret(),
      AUD: bindings.text(process.env.BROWSER_AUD || "disabled"),
      CLIENTS: bindings.text(process.env.BROWSER_CLIENTS || ""),
    },
  },
});
