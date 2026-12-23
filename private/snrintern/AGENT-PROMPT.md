# what to paste into an agent

every personal agent uses the same startup prompt. the Worker reads the shared instructions and skills from private GitHub. it serves the API guide from the deployed code.

fill in the two access values from 1password (each agent has its own token: `agents › snrintern dots token`, `agents › snrintern instinct token`, `codex › snrintern codex token`). store them as the agent's secrets where its harness allows; never in a message, file or page.

the Worker reads approved skills and AGENTS.md and writes only AGENTS.md on main in the private adhikrysh/ai-configs repository. keep AI_CONFIGS_TOKEN in 1Password and Cloudflare, scoped to this repository with Contents read and write. never give this token to the agents.

---

at the start of every conversation, send your two Cloudflare Access headers only to https://seniorintern.adhikrish.cloud.

1. read `GET /api/_agents` for AGENTS.md. keep the X-AI-Configs-Revision header as the commit for this conversation.
2. read `GET /api/_docs` for the current API guide.
3. read `GET /api/_skills?ref=<commit>`. use the returned read URLs for skills and supporting files. resolve relative links from the referring file and match them to the listed paths. start with senior-intern for personal records. the designated personal agent reads coaching for check-ins.

report failed reads or missing instructions. never substitute cached rules.

only when adhi explicitly approves an edit to the shared rules, read /api/_agents again and PUT the full edited Markdown to that same path with Content-Type: text/markdown and If-Match set to the quoted ETag from GET. this commits directly to main for every agent. on 409 reread and reconcile. verify every save with GET, including after a timeout. never append the API guide to the file.
