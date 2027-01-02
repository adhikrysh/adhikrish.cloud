# adhikrish.cloud

the public site and infrastructure for `*.adhikrish.cloud`.

- `public/` - [adhikrish.cloud](https://adhikrish.cloud), a static site served by an assets-only cloudflare worker.
- `private/admin/` - uptime.adhikrish.cloud, a cloudflare worker that links every service, probes each one every five minutes and shows its uptime, so it still works when the server is off.
- [senior intern](https://github.com/adhikrysh/senior-intern) runs the shared workspace at seniorintern.adhikrish.cloud. [the deployment workflow](.github/workflows/snrintern.yml) pins the commit this domain runs.
- [browser sessions](private/browser/MAINTAINER.md) runs independently on the senior intern hostname.
- `private/infra/` - the thinkpad's compose files, backup and tuning scripts, configs and runbooks.
- `design/` - the css and page shell for the sites in this repo.
- `services.json` - the one list of services.

how it all works, including what happens on a reboot and when each path in fails: [adhikrish.cloud/src/adhikrish-cloud](https://adhikrish.cloud/src/adhikrish-cloud).

## releasing senior intern

review the changes between the deployed revision and the proposed [app revision](https://github.com/adhikrysh/senior-intern), including dependencies, build scripts and database migrations. update the full commit id in the checkout step of [the workflow](.github/workflows/snrintern.yml). merging that change to main runs the tests and deploys the pinned code. upstream pushes alone leave this deployment untouched.

the workflow reads installation settings from repository secrets prefixed with `SNR_`. keep the private provider credentials in the deployment vault and worker secrets. the optional PDF bucket is a repository variable. see [hosting](https://github.com/adhikrysh/senior-intern/blob/main/HOSTING.md) for the settings. never run first-time setup against an existing database.

check uptime, an authenticated read of `/api` and the version of `/api/_docs` after deploying. to revert a code change, restore the previous compatible pin and deploy again. a code rollback leaves the database intact.

agents start with [`AGENTS.md`](AGENTS.md).
