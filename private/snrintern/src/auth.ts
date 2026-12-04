// Who is calling? Cloudflare Access answers that before the request reaches us: it signs a JWT
// (Cf-Access-Jwt-Assertion header) for every request it lets through, you after login or dots with
// its service token. We verify that signature, so a device on the LAN that reaches the container
// directly, skipping Access, gets nothing.
// The public keys it's checked with are fetched from access, 20 to 110 ms away, and a fresh copy of the worker starts without
// them. So they're also kept in the data center's cache for a day. A signature by a key we don't know fetches them again.
import { createRemoteJWKSet, jwksCache, jwtVerify, type JWKSCacheInput } from "jose";

export type Auth = { team: string; aud: string; certsUrl?: string };
type Caller = { who: string };
const KEEP = 86_400; // seconds

export function verifier(auth: Auth) {
  const url = new URL(auth.certsUrl ?? `https://${auth.team}.cloudflareaccess.com/cdn-cgi/access/certs`), issuer = `https://${auth.team}.cloudflareaccess.com`;
  let keys: JWKSCacheInput | undefined, jwks: ReturnType<typeof createRemoteJWKSet>, kept: number | undefined;
  return async function caller(request: Request, ctx: ExecutionContext): Promise<Caller | null> {
    const token = request.headers.get("cf-access-jwt-assertion");
    if (!token) return null;
    const at = new URL("/_keys", request.url).href;
    if (!keys) {
      const found = await caches.default.match(at).then((r) => r?.json<JWKSCacheInput>()).catch(() => undefined);
      if (!keys) { // another request may have got here first
        keys = found ?? {}; kept = keys.uat;
        jwks = createRemoteJWKSet(url, { [jwksCache]: keys, cacheMaxAge: KEEP * 1000 });
      }
    }
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer, audience: auth.aud });
      if (keys.uat !== kept) { // fetched just now
        kept = keys.uat;
        ctx.waitUntil(caches.default.put(at, Response.json(keys, { headers: { "cache-control": `max-age=${KEEP}` } })).catch(() => {}));
      }
      // People carry an email; service tokens carry common_name (the token's client id).
      const who = typeof payload.email === "string" ? payload.email : `service:${String(payload.common_name ?? "unknown")}`;
      return { who };
    } catch {
      return null;
    }
  };
}
