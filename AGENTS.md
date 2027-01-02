# AGENTS.md (adhikrish.cloud)

this repo hosts the public site, uptime, browser sessions and infrastructure for `*.adhikrish.cloud`. the global AGENTS.md and the subfolders' instructions apply.

## Map

| path | what | runs on | deploys when |
|---|---|---|---|
| `public/` | adhikrish.cloud, static site (`public/site/` is what gets served) | cloudflare worker, assets only (`public/cloudflare.config.ts`) | `.github/workflows/public.yml` |
| `private/admin/` | uptime.adhikrish.cloud: links + live health of every service; emails when one goes down or comes back | cloudflare worker | `.github/workflows/admin.yml` |
| [senior intern](https://github.com/adhikrysh/senior-intern) | seniorintern.adhikrish.cloud, a shared workspace with pages and a json api | cloudflare worker + d1 + cron | [.github/workflows/snrintern.yml](.github/workflows/snrintern.yml) deploys a pinned commit |
| `private/browser/` | [browser sessions](private/browser/MAINTAINER.md) on a dedicated route under the senior intern hostname | cloudflare worker + d1 + browser run | .github/workflows/browser.yml |
| `private/infra/` | the thinkpad's compose files, scripts, configs, runbooks | thinkpad | by hand (see `private/infra/README.md`) |
| `docs/` | how the cross-cutting mechanisms work (start with `docs/access.md`); rules for writing them in `docs/AGENTS.md` | | |
| `design/` | shared css and the html shell used by the sites in this repo | | triggers the sites that use it |
| `services.json` | the list of services: the uptime page's links, health probes and heartbeats | | triggers admin |

The full write-up of how it all fits together, including restart handling and failure modes: `public/content/projects/adhikrish-cloud.md` (served at /src/adhikrish-cloud).

## Where to add things

- **A self-hosted service:** follow `docs/add-a-service.md`. Its last step adds one entry to `services.json` (`name`, `url`, optional `health` url, `about`). The uptime page picks it up on the next deploy. A job with nothing to probe gets `"heartbeat": <hours>` instead and reports in when it finishes (`docs/uptime-probes.md`).
- **senior intern changes** belong in the [app repository](https://github.com/adhikrysh/senior-intern). its [maintainer guide](https://github.com/adhikrysh/senior-intern/blob/main/MAINTAINER.md) covers operations and its [api docs](https://github.com/adhikrysh/senior-intern/tree/main/docs) describe the contract for agents.
- **A write-up:** see `public/AGENTS.md`.

## Rules

- private services sit behind cloudflare access. [docs/access.md](docs/access.md) explains how apps, policies, service tokens and bypasses decide who gets in.
- No secrets in git, ever. 1password is the source of truth:
  - vault `adhikrish.cloud-ci` (the only vault ci can read, through the service account "github-actions adhikrish.cloud", whose token is the github secret `OP_SERVICE_ACCOUNT_TOKEN`): `cloudflare-deploy` (api token: workers + d1 write, workers routes + dns write on adhikrish.cloud) `ai-configs-write` (repository contents for the Senior Intern worker), `access-uptime-prober` (the uptime prober's access service token) and `uptime-heartbeat` (`HEARTBEAT_KEY`: the scheduled [meeting backup](https://github.com/adhikrysh/senior-intern/blob/main/src/wispr.ts) reports completion to uptime from the Senior Intern Worker).
  - on this mac use `senior-intern /api` for senior intern and `op-codex` for read-only access to `codex` and `dev`. in codex, `op` uses `op-codex`. never switch to a personal 1password login or another cli binary. use github actions for cloudflare deployments. if access is denied, stop and report what is missing.
  - revoke a leaked service token or api token in cloudflare.
  - the thinkpad keeps per-app `.env` files that are never committed.
- Anything that must work while the thinkpad is off runs on cloudflare (the public, uptime and senior intern workers, d1). The thinkpad only runs the self-hosted apps in `private/infra/`. Stay inside cloudflare's free plan (workers: 100k requests/day, 10 ms cpu each; d1: 5M rows read, 100k written per day, 5 GB).
- One design for every site: `design/base.css` + `design/list.css` (through `design/html.ts` on the private sites, through the templates on the public one). Every size and colour is a variable in `base.css` (`--fs-*`, `--muted`, `--good`, ...); never write a literal.
  - links are underlined. in a list row only the title is underlined. a focused link dims like a hovered one.
  - green (`--good`) and red (`--bad`) mean state, nothing else. labels and section headings are white pills; a state can be an outlined pill (white, green or red border).
  - every page below the top starts with a `←` to its parent instead of a link with the parent's name.
  - keep pages minimal. avoid counts, dot separators, filler words and invented thresholds.
- Code is typescript. The exceptions: shell glue on the thinkpad in `private/infra/scripts/` (running commands in order, moving files) is bash; and `public/scripts/navigation-preload.js` is plain js because it is inlined into pages. The public renderer is `public/scripts/render-projects.ts` (bun + pandoc).
- Tests are end-to-end only. Admin: `cd private/admin && npm run check && npm test` (the timer and its emails, against a fake internet), then `npx vite dev` to probe the real hostnames locally. Public: `bun public/test/golden.ts <reference-origin> <candidate-origin>` asks both hosts every url (every page form, every `_redirects` rule, missing pages) and compares status, redirect target, cache headers, content type and body; run it before any change to `public/cloudflare.config.ts`, `_headers` or `_redirects`, against a `workersDev` copy. It writes `public/test/artifacts/`.
- Cloudflare is managed with the `cf` cli (profile `adhi` is bound to this folder). Read freely; ask before any change.
- Bot defences (browser integrity check, the rule that lets the agents' python clients through, bot fight mode off): `docs/access.md`. Renaming senior intern's host means updating that rule.
- Leave changes uncommitted for review unless told otherwise.
