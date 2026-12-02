// Copies wispr flow meetings into the obsidian vault, one note per meeting: wispr's summary, anything typed during it,
// and the full verbatim transcript. Wispr keeps only 30 days of history on the current plan, so the vault is where
// meetings live for good. Runs daily on the thinkpad (config/systemd-user/wispr-meetings.timer).
//
//   node wispr-meetings.ts login   once, over an ssh tunnel: sign in to wispr in a browser; keeps a refresh token
//   node wispr-meetings.ts         writes every readable meeting that is new or changed, then tells uptime it ran
//
// No packages: node 22 runs this file as is. It speaks wispr's mcp server (json-rpc over http) directly.
// State: tokens in ~/.local/state/wispr-meetings/ (never in git). Uptime: HEARTBEAT_URL and HEARTBEAT_KEY from the
// environment (the timer loads ~/.config/wispr-meetings.env); without them it skips the report.
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const MCP = "https://api.wisprflow.ai/connect/mcp";
const AUTH = "https://mcp-auth.wisprflow.com/oauth2";
const NOTES = process.env.MEETINGS_DIR ?? join(homedir(), "google-drive/obsidian/meeting-notes");
const STATE = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "wispr-meetings");
const INDEX = "Wispr Flow Index";
const ZONE = "America/Los_Angeles"; // where the meetings happen; file names and dates use it
const PAGE = 40_000; // wispr's largest page of transcript or notes, in characters

// ---- sign-in: oauth in a browser once, then refresh tokens -------------------------------------------------------------

type Tokens = { client_id: string; access_token: string; refresh_token: string; expires_at: number };
const tokensFile = join(STATE, "tokens.json");
const saveTokens = (t: Tokens) => {
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  writeFileSync(tokensFile, JSON.stringify(t), { mode: 0o600 });
};

async function post(url: string, body: Record<string, string>): Promise<{ status: number; json: Record<string, any> }> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(30_000) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
}

const granted = (client_id: string, j: Record<string, any>, old?: Tokens): Tokens => ({
  client_id,
  access_token: j.access_token,
  refresh_token: j.refresh_token ?? old?.refresh_token, // a server that doesn't rotate keeps the old one valid
  expires_at: Date.now() + (j.expires_in ?? 3600) * 1000,
});

// wispr's device-code page is broken (its login drops the code and fails with "Missing external_auth_id"), so this
// is the browser flow every mcp client uses: authorize with pkce, and wispr sends the browser back to a localhost
// callback. The box has no browser, so the callback port is carried over ssh:
//   ssh -L 8976:127.0.0.1:8976 drc@drc-t480 node wispr-meetings.ts login    then open the printed link on the laptop
const CALLBACK = "http://127.0.0.1:8976/callback";

async function login(): Promise<void> {
  const reg = await fetch(`${AUTH}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "adhikrish.cloud meeting backup",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      redirect_uris: [CALLBACK],
    }),
  });
  const client = (await reg.json().catch(() => ({}))) as Record<string, any>;
  if (!client.client_id) throw new Error(`registering with wispr failed: ${reg.status} ${JSON.stringify(client)}`);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const link = `${AUTH}/authorize?${new URLSearchParams({
    response_type: "code", client_id: client.client_id, redirect_uri: CALLBACK, scope: "openid offline_access", state, resource: MCP,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })}`;
  const code = await new Promise<string>((done, fail) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", CALLBACK);
      if (url.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const ok = url.searchParams.get("state") === state && url.searchParams.get("code");
      res.writeHead(ok ? 200 : 400, { "content-type": "text/plain" }).end(ok ? "signed in. you can close this tab." : `sign-in failed: ${url.searchParams.get("error") ?? "bad state"}`);
      server.close();
      ok ? done(url.searchParams.get("code")!) : fail(new Error(`sign-in failed: ${url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "state mismatch"}`));
    }).listen(8976, "127.0.0.1", () => console.log(`open this on a machine running the ssh tunnel:\n${link}`));
    setTimeout(() => { server.close(); fail(new Error("no sign-in within an hour; run login again")); }, 60 * 60_000).unref();
  });
  const t = await post(`${AUTH}/token`, { grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: client.client_id, code_verifier: verifier, resource: MCP });
  if (!t.json.access_token) throw new Error(`wispr refused the code: ${t.status} ${JSON.stringify(t.json)}`);
  if (!t.json.refresh_token) throw new Error("wispr gave no refresh token, so the daily run could not sign in on its own");
  saveTokens(granted(client.client_id, t.json));
  console.log(`signed in; tokens saved in ${tokensFile}`);
}

let tokens: Tokens;
async function refresh(): Promise<void> {
  const t = await post(`${AUTH}/token`, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: tokens.client_id, resource: MCP });
  if (!t.json.access_token) throw new Error(`wispr refused the refresh token (${t.status} ${t.json.error ?? ""}); sign in again: node wispr-meetings.ts login`);
  tokens = granted(tokens.client_id, t.json, tokens);
  saveTokens(tokens);
}

// ---- mcp: json-rpc over http, answers as json or as a server-sent event stream -------------------------------------

let session: string | undefined;
let protocol = "2025-06-18";
let nextId = 0;

async function rpc(method: string, params: unknown, notify = false, retried = false, waited = 0): Promise<any> {
  const id = ++nextId;
  const r = await fetch(MCP, {
    method: "POST",
    headers: {
      authorization: `Bearer ${tokens.access_token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": protocol,
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify(notify ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(60_000),
  });
  if (r.status === 401 && !retried) { await refresh(); return rpc(method, params, notify, true, waited); }
  if (r.status === 429 && waited < 5) { // rate limited: wait as long as wispr asks (or 15s, 30s, ...) and try again
    const seconds = Number(r.headers.get("retry-after")) || 15 * (waited + 1);
    await new Promise((done) => setTimeout(done, seconds * 1000));
    return rpc(method, params, notify, retried, waited + 1);
  }
  session = r.headers.get("mcp-session-id") ?? session;
  const text = await r.text();
  if (!r.ok) throw new Error(`${method}: http ${r.status} ${text.slice(0, 300)}`);
  if (notify) return;
  const messages = (r.headers.get("content-type") ?? "").includes("event-stream")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)))
    : [JSON.parse(text)];
  const reply = messages.find((m) => m.id === id);
  if (!reply) throw new Error(`${method}: no reply in ${text.slice(0, 300)}`);
  if (reply.error) throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
  return reply.result;
}

async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const result = await rpc("tools/call", { name, arguments: args });
  const text = (result.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
  if (result.isError) throw new Error(`${name}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// ---- meetings ------------------------------------------------------------------------------------------------------

type Meeting = {
  id: string; title: string; summary?: string; content?: string; transcript?: string; todos?: unknown[];
  attendees?: string[]; start: string; end?: string; modified_at: string; share_link?: string;
  finalized?: boolean; has_transcript?: boolean; history_locked?: boolean; shared?: boolean; owner?: { name?: string };
};

// a page ends with "\n\n(...truncated, N chars remaining; continue with view_transcript.start_char=M...)". match exactly
// those two newlines: any other whitespace before them is the transcript's own (a page can end mid-sentence on a space)
const MORE = /\n\n\(\.\.\.truncated, \d+ chars remaining; continue with \w+\.start_char=(\d+)\.\.\.\)$/;
// the transcript is wrapped in two guard lines meant for a model reading it; they aren't part of what was said
const clean = (s = "") => s.replace(/^<<<PARTICIPANT NAMES[^\n]*>>>\n/, "").replace(/\n<<<END TRANSCRIPT>>>\s*$/, "");

/** One field (transcript or content) in full: the first page as given, then every page after it. */
async function whole(id: string, field: "transcript" | "content", first: string): Promise<string> {
  let text = "", page = clean(first);
  for (;;) {
    const more = page.match(MORE);
    text += more ? page.slice(0, more.index) : page;
    if (!more) return text.trim();
    const next: Meeting = await tool("get_meeting", { meeting_id: id, [`view_${field}`]: { start_char: Number(more[1]), char_limit: PAGE } });
    page = clean(next[field]);
  }
}

async function fetchMeeting(id: string): Promise<Meeting> {
  const m: Meeting = await tool("get_meeting", { meeting_id: id, view_transcript: { char_limit: PAGE }, view_content: { char_limit: PAGE } });
  return { ...m, transcript: await whole(id, "transcript", m.transcript ?? ""), content: await whole(id, "content", m.content ?? "") };
}

// ---- notes ---------------------------------------------------------------------------------------------------------

function local(iso: string): { day: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
  }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute} ${p.timeZoneName}` };
}

// characters obsidian can't keep in a file name or a [[link]]
const fileName = (m: Meeting) => {
  const { day, time } = local(m.start);
  const title = (m.title || `untitled ${time.slice(0, 5)}`).replace(/[\\/:*?"<>|#^[\]]+/g, "-").replace(/\s+/g, " ").trim();
  return `${day} ${title}.md`;
};

const yaml = (v: unknown) => JSON.stringify(v); // a json string or list is valid yaml

function note(m: Meeting): string {
  const { day, time } = local(m.start);
  const end = m.end ? local(m.end).time : undefined;
  const front = [
    "---", "source: Wispr Flow", `wispr_id: ${m.id}`, `title: ${yaml(m.title)}`, `date: ${day} ${time}`,
    ...(end ? [`end: ${end}`] : []), `modified_at: ${m.modified_at}`, ...(m.share_link ? [`share_link: ${m.share_link}`] : []),
    `attendees: ${yaml(m.attendees ?? [])}`, ...(m.shared ? [`shared_by: ${yaml(m.owner?.name ?? "someone else")}`] : []),
    "tags:", "  - wispr", "---",
  ];
  const todos = (m.todos ?? []).map((t) => `- ${typeof t === "string" ? t : JSON.stringify(t)}`).join("\n");
  const sections: [string, string | undefined][] = [
    ["summary", m.summary?.trim()], ["my notes", m.content], ["to-dos", todos], ["transcript", m.transcript],
  ];
  return [...front, "", `# ${m.title || "untitled"}`, "",
    ...sections.filter(([, body]) => body).flatMap(([h, body]) => [`## ${h}`, "", body!, ""])].join("\n");
}

/** Every note this job wrote before, by wispr id: its file name and the wispr edit it holds. */
function written(): Map<string, { file: string; modified: string }> {
  const out = new Map<string, { file: string; modified: string }>();
  for (const file of readdirSync(NOTES).filter((f) => f.endsWith(".md"))) {
    const head = readFileSync(join(NOTES, file), "utf8").slice(0, 1000);
    const id = head.match(/^wispr_id: (\S+)$/m)?.[1];
    if (id) out.set(id, { file, modified: head.match(/^modified_at: (\S+)$/m)?.[1] ?? "" });
  }
  return out;
}

function writeIndex(): void {
  const links = [...written().values()].map((w) => w.file.slice(0, -3)).sort().reverse();
  writeFileSync(join(NOTES, `${INDEX}.md`), [
    "# wispr flow index", "",
    `Last run: ${local(new Date().toISOString()).day} ${local(new Date().toISOString()).time}`, "",
    "Every wispr flow meeting, newest first. Written daily by `private/infra/scripts/wispr-meetings.ts` on the thinkpad: " +
      "wispr's summary, anything typed during the meeting, and the full transcript. Notes before 2026-09-19 came from granola: [[Granola Backup Index]].", "",
    ...links.map((l) => `- [[${l}]]`), "",
  ].join("\n"));
}

async function backup(): Promise<void> {
  try { tokens = JSON.parse(readFileSync(tokensFile, "utf8")); } catch { throw new Error(`not signed in to wispr (no ${tokensFile}): node wispr-meetings.ts login`); }
  if (tokens.expires_at - 60_000 < Date.now()) await refresh();
  const init = await rpc("initialize", { protocolVersion: protocol, capabilities: {}, clientInfo: { name: "wispr-meetings", version: "1" } });
  protocol = init.protocolVersion ?? protocol;
  await rpc("notifications/initialized", {}, true);

  // every meeting wispr will still show: past 30 days they're locked, and the run before saved them
  const since = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const { meetings } = (await tool("search_meetings", { sort: "start", since, limit: 200 })) as { meetings: Meeting[] };
  const have = written();
  let changed = 0;
  for (const item of meetings) {
    if (item.history_locked || !item.finalized) continue; // locked: nothing to read; unfinished: the next run gets it
    const old = have.get(item.id);
    if (old && old.modified === item.modified_at && old.file === fileName(item)) continue;
    const m = await fetchMeeting(item.id);
    if (!m.title && !m.summary?.trim() && (m.transcript ?? "").length < 200) continue; // an empty recording
    const file = fileName(m);
    writeFileSync(join(NOTES, file), note(m));
    if (old && old.file !== file) unlinkSync(join(NOTES, old.file)); // renamed in wispr
    changed++;
    console.log(`${old ? "updated" : "saved"} ${file} (${(m.transcript ?? "").length} chars of transcript)`);
  }
  writeIndex();
  console.log(`${changed} written, ${meetings.length} seen`);

  const { HEARTBEAT_URL: url, HEARTBEAT_KEY: key } = process.env;
  if (!url || !key) return console.log("no HEARTBEAT_URL/HEARTBEAT_KEY: uptime not told");
  const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`the meetings are saved, but uptime refused the report: ${r.status}`);
}

await (process.argv[2] === "login" ? login() : backup());
