// uptime.adhikrish.cloud: the public service dashboard. A timer probes every service every 5 minutes and stores
// the results in d1; a page load only reads them, so visitors never cause probes. It runs on cloudflare, not on the thinkpad,
// so it can still say the thinkpad is down. It emails the owner when a service goes down or comes
// back (src/alerts.ts); cloudflare's own "tunnel health alert" email is a second, independent alarm for the box.
import { bindings, defineConfig, triggers } from "cf/config";

import { FROM, TO } from "./src/alerts.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  accountId: "463c6f3b7afadacdf235877e8e36a028",
  worker: {
    name: "admin",
    entrypoint,
    compatibilityDate: "2026-11-01",
    // Public: a bypass access app lets everyone in. The prober token is a worker secret and never reaches a browser.
    // workers.dev and preview urls stay off so the hostname is the only way in.
    domains: ["uptime.adhikrish.cloud"],
    workersDev: false,
    previewUrls: false,
    // Logs (one event per request or cron run, plus any console output) and traces (a timed tree of each run's
    // fetches and d1 queries) in the dashboard. Free plan: a shared 0.5 GB/day; past it cloudflare stops ingesting
    // until 00:00 utc, it never bills.
    observability: { enabled: true, logs: { enabled: true, invocationLogs: true }, traces: { enabled: true } },
    // Probe the self-hosted apps from near the thinkpad, which is in singapore. Placement only moves the fetch handler,
    // so the timer hands that part of its work to this worker's own fetch handler through SELF (see src/index.ts).
    placement: { region: "aws:ap-southeast-1" },
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    env: {
      // This worker, bound to itself, so the timer can hand its run to the placed fetch handler (see src/index.ts).
      SELF: bindings.worker({ worker: "admin" }),
      DB: bindings.d1({ name: "admin-uptime", id: "4ec47cb9-170e-4c74-a5f0-ddece6429df7" }),
      // Email sending, which can only write from the alerts address to the owner's.
      EMAIL: bindings.sendEmail({ destinationAddress: TO, allowedSenderAddresses: [FROM] }),
      // An access service token, so probes get through access to each service.
      ACCESS_CLIENT_ID: bindings.secret(),
      ACCESS_CLIENT_SECRET: bindings.secret(),
      // What a job on the thinkpad sends to POST /_heartbeat/<name> (1password: uptime-heartbeat).
      HEARTBEAT_KEY: bindings.secret(),
    },
  },
});
