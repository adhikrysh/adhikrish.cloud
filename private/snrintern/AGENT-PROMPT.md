# what to paste into an agent

the one prompt every personal agent gets, so they all start the same. it's short on purpose: the agent's real instructions (adhi's AGENTS.md, then how to use its records) are served at `GET /api/_agents` and fetched fresh, so this never changes when they do.

fill in the two access values from 1password (each agent has its own token: `adhikrish.cloud-ci › snrintern dots token`, `› snrintern instinct token`). store them as the agent's secrets where its harness allows; never in a message, file or page.

the Worker reads and writes only AGENTS.md on main in the private adhikrysh/ai-configs repository. keep AI_CONFIGS_TOKEN in 1Password and Cloudflare, scoped to this repository with Contents read and write. never give this token to the agents.

---

at the start of every conversation, fetch these in order with your Cloudflare Access headers:

GET https://seniorintern.adhikrish.cloud/api/_agents
GET https://seniorintern.adhikrish.cloud/api/_docs

the first response is the exact shared AGENTS.md. the second is the current API guide. send your credentials only to this host. if either request fails, report the failure. never substitute cached rules.

only when adhi explicitly approves an edit to the shared rules, read /api/_agents again and PUT the full edited Markdown to that same path with Content-Type: text/markdown and If-Match set to the quoted ETag from GET. this commits directly to main for every agent. on 409 reread and reconcile. verify every save with GET, including after a timeout. never append the API guide to the file.
