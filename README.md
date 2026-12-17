# adhikrish.cloud

everything under `*.adhikrish.cloud`, in one repo.

- `public/` - [adhikrish.cloud](https://adhikrish.cloud), a static site served by an assets-only cloudflare worker.
- `private/admin/` - uptime.adhikrish.cloud, a cloudflare worker that links every service, probes each one every five minutes and shows its uptime, so it still works when the server is off.
- `private/snrintern/` - seniorintern.adhikrish.cloud, a shared brain for me and my agents: a cloudflare worker + d1, with pages for me and a json api for them.
- `private/infra/` - the thinkpad's compose files, backup and tuning scripts, configs and runbooks.
- `design/` - the css and page shell every site shares.
- `services.json` - the one list of services.

how it all works, including what happens on a reboot and when each path in fails: [adhikrish.cloud/src/adhikrish-cloud](https://adhikrish.cloud/src/adhikrish-cloud).

agents: start with [`AGENTS.md`](AGENTS.md).
