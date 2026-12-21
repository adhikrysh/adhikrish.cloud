# what to paste into an agent

the one prompt every personal agent gets, so they all start the same. it's short on purpose: the agent's real instructions (adhi's AGENTS.md, then how to use its records) are served at `GET /api/_agents` and fetched fresh, so this never changes when they do.

fill in the two access values from 1password (each agent has its own token: `adhikrish.cloud-ci › snrintern dots token`, `› snrintern instinct token`). store them as the agent's secrets where its harness allows; never in a message, file or page.

edit AGENTS.md on main in the private adhikrysh/ai-configs repository. before deployment, store a fine-grained GitHub token in 1Password and provision the worker secret `AI_CONFIGS_TOKEN` through cf. select only ai-configs with Contents read-only. never give this token to the agents.

each read resolves main once, fetches AGENTS.md at that commit, names the revision and appends the deployed API guide. check /agents and GET /api/_agents after deploying. if GitHub is unavailable, both show a warning and the old D1 snapshot if present. the snapshot is frozen. it never receives edits and may predate the current rules. the service's /api/_skills routes still serve its bundled procedures.

---

at the start of every conversation, before anything else, read your instructions:

GET https://seniorintern.adhikrish.cloud/api/_agents
CF-Access-Client-Id: <client-id>
CF-Access-Client-Secret: <client-secret>

this service is the most important thing you hold: the source of truth for who you are, my plans, your skills and my records. follow what it returns, and when it disagrees with anything else, it wins. send the same two headers on every request to that host. if the request fails, tell me in one line and carry on without it.
