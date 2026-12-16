// Emails the owner when a service goes down and again when it's back. Only changes are sent: the `alerts` table holds who
// has been reported down, so a service that stays red is mentioned once.
// Imported by cloudflare.config.ts too, which locks the email binding to these two addresses.
import type { Service } from "./probe.ts";

// Sending is set up for the uptime subdomain alone (cloudflare email sending), so the apex keeps its icloud mail records.
export const FROM = "alerts@uptime.adhikrish.cloud";
// A verified destination address: the free plan sends to nothing else.
export const TO = "contact@adhikrish.cloud";

type Probe = { service: string; at: number; up: number; error: string | null };

const names = (changes: { service: string }[]) => changes.map((c) => c.service).join(", ");

/** Compare the run at `at` with what was last emailed, and send one email with every change. Down takes two failed probes
 * in a row, because a single one is usually a blip; back up takes one good probe. */
export async function alert(env: { DB: D1Database; EMAIL: SendEmail }, services: Service[], at: number): Promise<void> {
  const lastTwo = env.DB.prepare("SELECT service, at, up, error FROM probes WHERE service = ? ORDER BY at DESC LIMIT 2");
  const [open, ...found] = await env.DB.batch<Probe & { since: number }>(
    [env.DB.prepare("SELECT service, since FROM alerts"), ...services.map((s) => lastTwo.bind(s.name))]);
  const reported = new Map(open.results.map((r) => [r.service, r.since]));

  const down: { service: string; since: number; error: string | null }[] = [];
  const back: { service: string; since: number }[] = [];
  for (const { results: [now, before] } of found) {
    if (now?.at !== at) continue; // this run stored nothing for it, so nothing is known to have changed
    const since = reported.get(now.service);
    if (now.up && since !== undefined) back.push({ service: now.service, since });
    if (!now.up && since === undefined && before && !before.up) down.push({ service: now.service, since: before.at, error: now.error });
  }
  if (!down.length && !back.length) return;

  // Send first, remember second: if the send throws, nothing is remembered and the next run tries again.
  await env.EMAIL.send({
    from: { email: FROM, name: "uptime" },
    to: TO,
    subject: [down.length && `down: ${names(down)}`, back.length && `recovered: ${names(back)}`].filter(Boolean).join("; "),
    text: [
      ...down.map((d) => `${d.service} is down: ${d.error}`),
      ...back.map((b) => `${b.service} is back, after ${Math.round((at - b.since) / 60_000)} min`),
      "",
      "https://uptime.adhikrish.cloud/",
    ].join("\n"),
  });
  await env.DB.batch([
    ...down.map((d) => env.DB.prepare("INSERT INTO alerts (service, since) VALUES (?, ?)").bind(d.service, d.since)),
    ...back.map((b) => env.DB.prepare("DELETE FROM alerts WHERE service = ?").bind(b.service)),
  ]);
}
