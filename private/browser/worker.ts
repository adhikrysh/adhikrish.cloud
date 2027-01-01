import puppeteer, { type Page, type CookieData } from "@cloudflare/puppeteer";
import { getDomain } from "tldts";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  Failure,
  open,
  seal,
  sessions,
  type Env,
  type State,
} from "./state.ts";

const issuer = "https://adhikrish.cloudflareaccess.com";
const keys = createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs"));
const endpoint = "/api/browser/session";
const restricted = new Set([
  "1password.com",
  "1password.eu",
  "1password.ca",
  "bitwarden.com",
  "lastpass.com",
  "cloudflare.com",
  "amazon.com",
  "aws.amazon.com",
  "azure.com",
  "stripe.com",
  "paypal.com",
  "github.com",
  "adhikrish.cloud",
  "cloud.google.com",
  "google.com",
]);
function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function check(
  ok: unknown,
  message = "invalid request",
  status = 400,
): asserts ok {
  if (!ok) throw new Failure(message, status);
}
type Step =
  { click: string } | { wait: string } | { type: string; value: string };
type Input = {
  action: "run" | "login" | "finish" | "forget" | "status";
  url: string;
  profile: string;
  category: "ordinary" | "sensitive";
  steps?: Step[];
  ticket?: string;
};
async function restore(page: Page, state: State, origin: string) {
  const valid = state.cookies.filter(
    (c) => !c.expires || c.expires < 0 || c.expires * 1000 > Date.now(),
  );
  if (valid.length) await page.browserContext().setCookie(...valid);
  // Remove the bootstrap after the initial navigation. Don't undo logout on a subsequent page.
  return page.evaluateOnNewDocument(
    (site, items) => {
      if (location.origin === site && window === window.top)
        for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
    },
    origin,
    state.storage,
  );
}
async function capture(page: Page, site: URL): Promise<State> {
  const cookies: CookieData[] = [];
  for (const c of await page.browserContext().cookies()) {
    if (
      c.partitionKey ||
      !(
        c.domain === site.hostname ||
        (c.domain.startsWith(".") && ("." + site.hostname).endsWith(c.domain))
      )
    )
      continue;
    const { name, value, domain, path, expires, httpOnly, secure, sameSite } =
      c;
    cookies.push({
      name,
      value,
      domain,
      path,
      httpOnly,
      secure,
      sameSite,
      ...(expires > 0 ? { expires } : {}),
    });
  }
  const storage = await page.evaluate((origin) => {
    if (location.origin !== origin) throw Error("wrong origin");
    return Object.fromEntries(Object.entries(localStorage)) as Record<
      string,
      string
    >;
  }, site.origin);
  return { cookies, storage };
}
async function steps(page: Page, url: URL, actions: Step[]) {
  check(Array.isArray(actions) && actions.length <= 20);
  for (const step of actions) {
    check(
      new URL(page.url()).origin === url.origin,
      "left requested site",
      409,
    );
    if ("wait" in step)
      await page.waitForSelector(step.wait, { visible: true });
    else if ("click" in step) await page.click(step.click);
    else if ("type" in step && typeof step.value === "string")
      await page.type(step.type, step.value);
    else throw new Failure("unknown step");
  }
}
// A network block can be served as HTTP 200. Check the page the owner will see.
async function checkPage(page: Page, login: boolean) {
  const result = await page
    .waitForFunction(
      (needLogin) => {
        if (!document.body) return false;
        const text = document.body.innerText.slice(0, 1200);
        if (
          /blocked by network security|^access denied\b|^sorry, you have been blocked/i.test(
            text,
          )
        )
          return "blocked";
        if (!needLogin) return "ready";
        const controls = document.querySelectorAll(
          "input, button, [role=button]",
        );
        for (const el of Array.from(controls)) {
          if (
            !el.getClientRects().length ||
            getComputedStyle(el).visibility === "hidden" ||
            el.matches(":disabled")
          )
            continue;
          if (
            el.matches(
              "input[type=password],input[type=email],input[autocomplete=username],input[autocomplete=current-password],input[name=username]",
            ) ||
            /sign in|log in|login|continue with|passkey/i.test(
              el.textContent || el.getAttribute("aria-label") || "",
            )
          )
            return "ready";
        }
        return false;
      },
      { timeout: 6000 },
      login,
    )
    .catch(() => null);
  check(
    result && (await result.jsonValue()) === "ready",
    "site blocked or login unavailable; use a local browser",
    422,
  );
}
async function run(env: Env, caller: string, input: Input) {
  const { profile, action, category } = input;
  check(typeof profile === "string" && /^[a-z0-9_-]{1,48}$/.test(profile));
  check(typeof input.url === "string" && URL.canParse(input.url));
  const url = new URL(input.url);
  const domain = getDomain(url.hostname, { allowPrivateDomains: true });
  check(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      domain &&
      !url.hostname.endsWith("."),
  );
  const store = sessions(env, url.origin, profile);
  if (action === "forget") {
    await store.revoke();
    return { forgotten: true };
  }
  check(
    category === "ordinary" || category === "sensitive",
    "classify the site first",
  );
  if (
    category === "sensitive" ||
    restricted.has(domain) ||
    restricted.has(url.hostname)
  ) {
    check(
      await env.DB.prepare("SELECT 1 FROM approvals WHERE site=? AND profile=?")
        .bind(url.origin, profile)
        .first(),
      "owner approval required",
      403,
    );
  }
  if (action === "status") {
    const row = await env.DB.prepare(
      "SELECT updated,expires FROM sessions WHERE site=? AND profile=? AND state IS NOT NULL AND (expires IS NULL OR expires>?)",
    )
      .bind(url.origin, profile, Date.now())
      .first();
    return { saved: !!row, ...row };
  }
  check(["login", "finish", "run"].includes(action));
  const { revision, state } = await store.load();
  const label = JSON.stringify([
    "login",
    caller,
    url.origin,
    profile,
    revision,
  ]);
  let session: string | undefined;
  if (action === "finish") {
    check(typeof input.ticket === "string");
    try {
      const t = await open(
        env,
        label,
        Uint8Array.from(atob(input.ticket), (c) => c.charCodeAt(0)),
      );
      check(t.exp > Date.now());
      session = t.id;
    } catch {
      throw new Failure("expired or invalid handoff", 409);
    }
  }
  let stage = "launch";
  const browser = session
    ? await puppeteer.connect(env.BROWSER, session)
    : await puppeteer.launch(env.BROWSER, {
        keep_alive: action === "login" ? 300000 : 60000,
        recording: false,
      });
  let handoff = false;
  try {
    const id = browser.sessionId();
    const page = session
      ? (await browser.pages()).find((p) =>
          p.url().startsWith(url.origin + "/"),
        )
      : await browser.newPage();
    check(page, "return to the requested site to finish", 409);
    page.setDefaultTimeout(12000);
    if (!session) {
      stage = "restore";
      const script = state ? await restore(page, state, url.origin) : null;
      stage = "navigate";
      const res = await page.goto(url.href, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      if (script)
        await page.removeScriptToEvaluateOnNewDocument(script.identifier);
      check(
        res && res.status() < 400,
        "site returned HTTP " + res?.status(),
        422,
      );
    }
    if (action === "login") {
      stage = "login check";
      await checkPage(page, true);
      stage = "live view";
      const view = await env.BROWSER.getLiveView(id, {
        mode: "full",
        expiresInMs: 300000,
      });
      const ticket = btoa(
        String.fromCharCode(
          ...(await seal(env, label, { id, exp: Date.now() + 300000 })),
        ),
      );
      await browser.disconnect();
      handoff = true;
      return { live: view.devtoolsFrontendUrl, ticket };
    }
    stage = "interaction";
    await steps(page, url, input.steps ?? []);
    check(
      new URL(page.url()).origin === url.origin,
      "left requested site",
      409,
    );
    stage = "read";
    await checkPage(page, false);
    const result = await page.evaluate((origin) => {
      if (location.origin !== origin) throw Error("wrong origin");
      return {
        title: document.title,
        path: location.pathname,
        text: document.body.innerText.slice(0, 16000),
      };
    }, url.origin);
    stage = "save";
    await store.save(revision, await capture(page, url));
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(id),
    );
    return {
      ...result,
      restored: !!state,
      browser: Array.from(new Uint8Array(digest).slice(0, 8), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join(""),
    };
  } catch (e) {
    if (e instanceof Failure) throw e;
    throw new Failure("browser failed at " + stage, 502);
  } finally {
    if (!handoff) await browser.close();
  }
}
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (
      url.origin !== "https://seniorintern.adhikrish.cloud" ||
      url.pathname !== endpoint ||
      url.search
    )
      return reply({}, 404);
    const jwt = request.headers.get("cf-access-jwt-assertion");
    if (!jwt) return reply({}, 403);
    const auth = await jwtVerify(jwt, keys, {
      issuer,
      audience: env.AUD,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    }).catch(() => null);
    const agent = auth?.payload.common_name;
    if (
      !agent ||
      typeof agent !== "string" ||
      auth?.payload.email ||
      !env.CLIENTS.split(",").includes(agent)
    )
      return reply({}, 403);
    if (
      request.method !== "POST" ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      return reply({}, 405);
    try {
      const body = await request.text();
      check(body.length <= 65536, "request too large", 413);
      return reply(await run(env, agent, JSON.parse(body)));
    } catch (e) {
      if (e instanceof Failure) return reply({ error: e.message }, e.status);
      return reply({ error: "request failed" }, 502);
    }
  },
  async scheduled(_: ScheduledController, env: Env) {
    await env.DB.prepare("DELETE FROM sessions WHERE expires<=?")
      .bind(Date.now())
      .run();
  },
};
