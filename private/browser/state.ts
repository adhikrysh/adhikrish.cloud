import type { CookieData } from "@cloudflare/puppeteer";
export type State = { cookies: CookieData[]; storage: Record<string, string> };
export type Env = {
  DB: D1Database;
  BROWSER: BrowserRun;
  SESSION_KEY: string;
  AUD: string;
  CLIENTS: string;
};
export class Failure extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
const utf = new TextEncoder();
async function key(env: Env) {
  return crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(env.SESSION_KEY), (c) => c.charCodeAt(0)),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}
export async function seal(env: Env, label: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = utf.encode(JSON.stringify(value));
  if (data.length > 1800000) throw new Failure("session too large", 413);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf.encode(label) },
    await key(env),
    data,
  );
  const out = new Uint8Array(12 + ciphertext.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ciphertext), 12);
  return out;
}
export async function open(
  env: Env,
  label: string,
  data: Uint8Array<ArrayBuffer>,
) {
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: data.slice(0, 12),
      additionalData: utf.encode(label),
    },
    await key(env),
    data.slice(12),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}
export function sessions(env: Env, site: string, profile: string) {
  const db = env.DB;
  const label = (revision: string) => JSON.stringify([site, profile, revision]);
  return {
    async revoke() {
      await db
        .prepare("DELETE FROM sessions WHERE site=? AND profile=?")
        .bind(site, profile)
        .run();
    },
    async load(): Promise<{ revision: string; state: State | null }> {
      const now = Date.now();
      // Reserve a revision before launching. Deletion invalidates even the first in-flight save.
      await db
        .prepare(
          "INSERT INTO sessions(site,profile,revision,updated,expires) VALUES(?,?,?,?,?) ON CONFLICT(site,profile) DO UPDATE SET revision=excluded.revision,state=NULL,updated=excluded.updated,expires=excluded.expires WHERE sessions.expires<=?",
        )
        .bind(site, profile, crypto.randomUUID(), now, now + 900000, now)
        .run();
      const row = await db
        .prepare(
          "SELECT revision,state FROM sessions WHERE site=? AND profile=?",
        )
        .bind(site, profile)
        .first<{ revision: string; state: ArrayBuffer | null }>();
      if (!row) throw new Failure("revoked", 409);
      return {
        revision: row.revision,
        state: row.state
          ? await open(env, label(row.revision), new Uint8Array(row.state))
          : null,
      };
    },
    async save(previous: string, state: State) {
      const revision = crypto.randomUUID();
      const now = Date.now();
      const cookies = state.cookies.filter(
        (c) => !c.expires || c.expires < 0 || c.expires * 1000 > now,
      );
      const indefinite =
        Object.keys(state.storage).length > 0 ||
        cookies.some((c) => !c.expires || c.expires < 0);
      const expires = indefinite
        ? null
        : Math.max(now, ...cookies.map((c) => c.expires! * 1000));
      const data = await seal(env, label(revision), { ...state, cookies });
      const result = await db
        .prepare(
          "UPDATE sessions SET revision=?,state=?,updated=?,expires=? WHERE site=? AND profile=? AND revision=?",
        )
        .bind(revision, data.buffer, now, expires, site, profile, previous)
        .run();
      if (!result.meta.changes)
        throw new Failure("session changed or revoked", 409);
    },
  };
}
