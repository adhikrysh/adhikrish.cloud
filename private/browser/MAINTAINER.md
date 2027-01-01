# browser sessions

```text
agent → HTTPS + Access service token → /api/browser/session
  → Worker verifies Access signature, audience and service identity
    ├─► Browser Run binding → fresh browser → HTTPS site
    └─► D1 binding → encrypted cookies and local storage
```

the [route](cloudflare.config.ts) uses the existing Access application.
only approved service identities can POST JSON. the [worker](worker.ts)
accepts run, login, finish, status and forget for one HTTPS origin and
profile. run accepts click, type and wait steps. never log request bodies,
page contents or live view links. the private browser skill holds examples.

[storage](state.ts) binds each encrypted record to its origin, profile and
revision with AES-GCM. a concurrent save or removal invalidates older
writers. a conflict can happen after an action took effect. inspect the
site before retrying. cookies with deadlines expire individually. an
hourly sweep drops expired snapshots. local storage and session cookies
have no universal expiry. forget them explicitly on logout.
[approvals](migrations/0001_sessions.sql) require an operator to insert
the exact origin and profile for restricted sites after owner approval.
the domain list is a backstop. agents must also classify sensitive sites.

A login handoff needs a visible sign-in control. HTTP 422 can mean a site
returned a block page with HTTP 200. Use local browsing for that site.

## release and recovery

[actions](../../.github/workflows/browser.yml) needs BROWSER_DB_ID,
BROWSER_AUD and BROWSER_CLIENTS matching the Access application and
allowed service identities. supply BROWSER_INITIAL_KEY only for first
deployment (32 random bytes in base64). remove it after verifying the
worker secret. losing the key requires clearing the rows and signing in
again. to remove one agent, revoke its Access token and remove its
client id from the deployment list. to revoke a login, forget the profile
and end sessions at the provider. deleting a snapshot cannot invalidate a
cookie already loaded in a running browser or erase D1 recovery history.

run npm ci, npm run check and npm run build. after release run the private
skill's test with an authorized identity. verify a new browser restores
the login, unrelated profiles start signed out and forget clears it.
roll back through actions. keep the same key and database.
