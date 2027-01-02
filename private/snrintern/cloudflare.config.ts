// seniorintern.adhikrish.cloud: daily, training, health, people, predictions, recommendations, for me and my personal agents.
// A worker with a d1 database: it keeps working when the thinkpad is off, and stays on the free plan.
import { bindings, defineConfig, triggers } from "cf/config";

import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// --mode test (only the e2e test uses it) reads access signing keys from a local fake key server.
export default defineConfig(({ mode }) => ({
  accountId: "463c6f3b7afadacdf235877e8e36a028",
  worker: {
    name: "snrintern",
    entrypoint,
    compatibilityDate: "2026-11-01",
    // Only reachable through seniorintern.adhikrish.cloud, behind the seniorintern_app access application.
    domains: ["seniorintern.adhikrish.cloud"],
    // Hourly: garmin into the health tab (src/garmin.ts): recent days every 3rd hour, history while any is owed, under 50 requests a run.
    // Then one run's track at a time, three times an hour while any is missing. src/index.ts tells the two apart by these words.
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" }), triggers.scheduled({ schedule: "17 * * * *" }), triggers.scheduled({ schedule: "24,39,54 * * * *" })],
    // Run next to the d1 database, whose primary is in SJC (san jose; region WNAM), so each request's queries are short
    // trips. aws:us-west-1 is northern california. Placement only moves the default fetch handler, where every request lands.
    placement: { region: "aws:us-west-1" },
    workersDev: false,
    previewUrls: false,
    // Logs and traces in the dashboard (see private/admin/cloudflare.config.ts). Query strings are redacted:
    // ?q= carries search terms, which can be people's names.
    observability: { enabled: true, redactQueryString: true, logs: { enabled: true, invocationLogs: true }, traces: { enabled: true } },
    env: {
      DB: bindings.d1({ name: "snrintern", id: "7d86a3be-7d4b-45c6-97b1-d9990ae1d484" }),
      // Keep sync available without an R2 account. Tests use a local bucket and a loopback PDF source only.
      LIBRARY_PDFS: mode === "test" ? bindings.r2({ name: "library-pdfs-test" })
        : !!process.env.LIBRARY_PDF_BUCKET && bindings.r2({ name: process.env.LIBRARY_PDF_BUCKET }),
      LIBRARY_PDF_TEST_ORIGIN: mode === "test" && bindings.text(process.env.LIBRARY_PDF_TEST_ORIGIN ?? ""),
      ACCESS_TEAM: bindings.text("adhikrish"),
      // The seniorintern_app access application's audience tag (not a secret).
      ACCESS_AUD: bindings.text("e58f31f732ff5d00f7561ff36e3a9a23161176cdb806319370d50e6e2c0f387c"),
      // Service tokens allowed past /_health, by client id (comma-separated). Access also lets the admin prober in,
      // but only for /_health: it must never read the data. Production: dots, instinct, codex (each agent has its own token).
      AGENT_CLIENT_IDS: bindings.text(mode === "test" ? "dots-client-id,instinct-client-id,codex-client-id" : "2fab0ff8670b9316e75907563e16eb75.access,008a5031cf05595c9ad91e5b42a10ffb.access,6dafb0935987826b8f782d46000001d4.access"),
      ACCESS_CERTS_URL: mode === "test" && bindings.text(process.env.ACCESS_CERTS_URL ?? ""),
      // Read and write Contents access to ai-configs. Only tests can override the GitHub API origin.
      AI_CONFIGS_TOKEN: mode === "test" ? bindings.text("test-ai-configs") : bindings.secret(),
      AI_CONFIGS_URL: mode === "test" && bindings.text(process.env.AI_CONFIGS_URL ?? ""),
      // Garmin Personal API key (garmin connect web > settings > personal api key, 1 year; 1password: Personal > garmin personal api key).
      // The test talks to a fake garmin instead.
      WISPR_KEY: mode === "test" ? bindings.text("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=") : bindings.secret(),
      WISPR_HEARTBEAT: mode === "test" ? bindings.text("test-heartbeat") : bindings.secret(),
      WISPR_TEST_URL: mode === "test" && bindings.text(process.env.WISPR_TEST_URL ?? ""),
      GARMIN_API_KEY: mode === "test" ? bindings.text("test-garmin-key") : bindings.secret(),
      GARMIN_URL: mode === "test" && bindings.text(process.env.GARMIN_URL ?? ""),
      // His calendars' private links, {"<name>": "<link>"} (src/meetings.ts); intended backup: Personal > calendar links (unverified). Whoever has a
      // link can read that calendar. The test reads a fake one.
      CALENDARS: mode === "test" ? bindings.text(process.env.CALENDARS ?? "{}") : bindings.secret(),
      // Your birthday (yyyy-mm-dd) for the live tab labels (src/live.ts); 1password: Personal > snrintern birthday. Never in git:
      // the repo is public. The test uses a made-up one.
      BIRTHDAY: mode === "test" ? bindings.text("1990-01-01") : bindings.secret(),
    },
  },
}));
