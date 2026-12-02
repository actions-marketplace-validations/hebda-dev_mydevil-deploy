# MyDevil Deploy — GitHub Action

**English** | [Polski](README.pl.md)

> **Unofficial.** This project is not created, endorsed, or supported by MyDevil.net.
>
> **Referral links:** links to MyDevil.net in this documentation are referral links — if you sign up through them,
> the author of this action receives a commission, and you get a 20% discount on your new account.
>
> **Version 0.x.** Before 1.0, setting names and default values may still change, but never silently: every such
> change is listed under **Breaking** in the [changelog](CHANGELOG.md), and a renamed setting fails with an error that
> names the new one.

A Node.js GitHub Action for securely deploying code from your repository to
[MyDevil.net](https://www.mydevil.net/pp/50Z9OOPPVA) hosting via **rsync over SSH**, with an optional
commands before and after the new files go live and application restart (`devil www restart`).

**Zero npm dependencies.** The action uses only Node.js built-in modules and the system
`ssh` and `rsync` binaries available on `ubuntu-*` runners. There is no build step and no
bundled `dist/` — the code you audit in `src/` is exactly the code that runs (~950 lines).

## Features

- **Fast, precise sync:** rsync over SSH transfers only files whose content changed. `delete`, `exclude` and
  `dry_run` (which shows the whole plan) are supported, `.git` is never uploaded, and an
  [upload guard](docs/security.md#upload-guard) stops files such as `.env`, `*.pem` or `*.sql` from landing in a
  public directory.
- **[Atomic deployments](docs/atomic.md):** every deployment is a new release, prepared in
  `<target>.releases/<id>` and swapped in with two renames. Earlier releases stay there (`keep_releases`) for an
  instant rollback, and excluded paths such as `uploads/` stay on the server, just like in the default mode.
- **[Database migrations with automatic backup](docs/migrations.md):** works with any migration tool
  (Prisma, Knex, Laravel, Django, Alembic, …). MySQL and PostgreSQL are dumped right before migrations,
  and database passwords never leave the server.
- **Built for MyDevil:** `devil www restart` for Node.js, Python and Ruby apps, plus a health check request
  that also spares the first visitor the cold start.
- **[Release-based deploys](docs/releases.md):** an example workflow deploys when you
  publish a GitHub release; redeploying an older tag is your rollback.
- **[Command-line tool](docs/cli.md):** the same deployment via `npx`, from your own machine or another CI
  system (GitLab, Bitbucket, …).
- **[Security first](docs/security.md):**
  - zero npm dependencies,
  - strict host key checking,
  - no shell on the runner,
  - the key is masked in logs and removed after the run,
  - workflow-command injection through logs is blocked,
  - every input is validated against an allowlist.
- **[Tested end to end](docs/development.md):** unit tests, local end-to-end tests with real rsync, and
  integration tests on a real GitHub runner that automatically check the logs for leaks.

## Usage

Before the first run, create a deploy key, verify the server's host key and store both as environment
secrets: see [Quick start](docs/getting-started.md). Then add a workflow:

```yaml
# .github/workflows/deploy.yml
name: deploy

on:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      # No build here: code from npm packages must never run in the job that holds the deploy key.
      # To build first, use a separate job, as in "Example: deploy on GitHub release" below.

      - id: deploy
        uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: .
          target: domains/example.com/public_nodejs
          exclude: |
            .github/
            node_modules/
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev
          domain: example.com
```

Deployments are [atomic](docs/atomic.md) by default. The first one into a site that already has files stops and
lists them: add what the server must keep to `exclude`, or set `adopt: true` once (a copy is kept).
With `domain`, the tool checks the website with `devil www list` before uploading, restarts Node.js, Python and
Ruby apps, and requests `https://example.com/` afterwards. For a static/PHP site use
`target: domains/example.com/public_html` (or leave `target` out: `domain` finds it); PHP sites are not restarted.
`npm24` stands for the npm of the Node.js version you chose for the site in the MyDevil panel
([why](docs/getting-started.md#use-the-npm-of-your-sites-nodejs-version)).

The full documentation is in [`docs/`](docs/index.md) and online at **<https://mydevil-deploy.hebda.dev>**.

## Documentation

| Page | What it covers |
|---|---|
| [Quick start](docs/getting-started.md) | deploy key, host key, secrets and your first workflow |
| [Deploy on GitHub release](docs/releases.md) | build and deploy in separate jobs, release tags, rollback |
| [Atomic deployments](docs/atomic.md) | near zero-downtime releases in `<target>.releases` |
| [Rollback](docs/rollback.md) | make an earlier release live again, from the CLI or a workflow |
| [Database migrations](docs/migrations.md) | migrations with an automatic MySQL/PostgreSQL backup |
| [Inputs](docs/inputs.md) | every input and output, order of steps, limitations |
| [Command-line tool](docs/cli.md) | `npx` deploys from your machine or another CI, with the same validation |
| [Config file](docs/config.md) | one JSON file with environments, a schema for editors, and where each value comes from |
| [Security model](docs/security.md) | what the action guarantees and how to harden the deploy key |
| [Documentation site](docs/docs-site.md) | how this site is built and deployed with the action itself |
| [Development](docs/development.md) | tests, integration tests and the log-leak check |

## Supporting the project

This action is free and maintained in spare time. If it saves you time, you can help keep it going:

- **Star the repository** — it helps other MyDevil users find the action.
- **Create your MyDevil.net account through [this referral link](https://www.mydevil.net/pp/50Z9OOPPVA).** You get a 20% discount on your new
  account, and the project receives a commission at no extra cost to you.
- **Report bugs and suggest features** in [Issues](https://github.com/hebda-dev/mydevil-deploy/issues), and tell
  how it went with the **Feedback on 0.x** form. Security issues go through [private reporting](SECURITY.md) instead.
- **Contribute:** pull requests are welcome; [CONTRIBUTING.md](CONTRIBUTING.md) has the rules and how to run the
  tests.
- **Share it** with others who deploy to MyDevil.net.

## License

MIT
