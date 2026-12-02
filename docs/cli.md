# Command-line tool

The same deployment is also available as a command-line tool, `mydevil-deploy`. You can use it to deploy
from your own machine or from a CI system other than GitHub Actions (GitLab CI, Bitbucket Pipelines, a cron
job, …). The CLI and the action share one code path (`src/deploy.js`). Every setting is validated by the
same rules, and the steps run in the same order, as described in [Inputs](inputs.md).

Run it with `npx`, pinned to an exact version:

```bash
npx --yes mydevil-deploy@1.0.0 --help
```

The package has no dependencies, so `npx` downloads only this project's code. It is published to npm by
this repository's `publish` workflow when a GitHub release is published, with
[trusted publishing](https://docs.npmjs.com/trusted-publishers): no npm token exists that could be stolen,
and the package page on npmjs.com shows a provenance statement linking each version to the commit and the
workflow run that built it. A published version can never be changed, so a pinned version always runs the same code.
To pin to a commit instead, run it straight from GitHub:
`npx --yes github:hebda-dev/mydevil-deploy#<full-commit-sha>`.

## Requirements

- Node.js 22.12 or newer, plus `ssh` and `rsync` on your `PATH`. Every Node.js line is supported until its
  end of life; the first minor release after that raises the minimum (Node.js 22: 30 April 2027), announced in the
  release notes.
- Linux or macOS. On Windows, use WSL. macOS ships an old or replacement `rsync`; if it rejects an
  option, install a current one (e.g. `brew install rsync`).
- The server's host key in `~/.ssh/known_hosts` (or in a file passed with `--known-hosts`). Host key
  checking is always strict, so the CLI never accepts an unknown key on first connect. To add the key, see
  [Quick start](getting-started.md).

## Usage

The quickest start is the interactive [`init`](#creating-a-config-with-init) command. It asks for each
setting and writes a config file. You can also pass everything as options. Preview first, then deploy:

```bash
npx --yes mydevil-deploy@1.0.0 \
  --host s1.mydevil.net --username login \
  --source dist --target domains/example.com/public_html --delete --dry-run
```

Drop `--dry-run` to deploy for real. Options use the [input](inputs.md) names in `--kebab-case`, e.g.
`prepare_command` → `--prepare-command`:

| Option | Input / meaning |
|---|---|
| `--host`, `--port`, `--username` (`-u`) | `host`, `port`, `username`. In local mode `--host` may also be a `Host` alias from `~/.ssh/config` |
| `--source` | `source`, relative to the current directory. It must stay inside it, so `..` is rejected |
| `--source-git`, `--allow-dirty` | `source_git`; `--allow-dirty` uploads the last commit even with uncommitted changes (see [Uploading the last commit](#uploading-the-last-commit)) |
| `--domain`, `--target` | `domain`, `target` |
| `--exclude <pattern>` | `exclude`. Repeat the option for several patterns. Giving it replaces the default (`.github/`) |
| `--strategy`, `--adopt`, `--delete`, `--dry-run` (`-n`) | `strategy` (`atomic`, the default, or `sync`), `adopt`, `delete`, `dry_run` |
| `--keep-releases <n>` | `keep_releases` |
| `--rollback-on-failure <true\|false>` | `rollback_on_failure` |
| `--allow-files <pattern>` | `allow_files`, repeatable |
| `--shared <path>` | `shared`, repeatable |
| `--preserve <path>` | `preserve`, repeatable |
| `--prepare-command`, `--migrate-command` | `prepare_command`, `migrate_command` |
| `--db-backup`, `--db-host`, `--db-name`, `--db-user`, `--db-backup-dir`, `--db-backup-keep` | the [database backup](migrations.md) inputs |
| `--after-activate-command`, `--restart` | `after_activate_command`, `restart` |
| `--health-url`, `--health-expect` | `health_url`, `health_expect` |
| `--identity <file>` (`-i`) | private key to use (see [Authentication](#authentication)) |
| `--known-hosts <file>` | known_hosts file to verify the server with |
| `--config <file>` (`-c`) | settings file (see [Config file](#config-file)) |
| `--json` | events as JSON lines on stdout (see [JSON output](#json-output---json)) |
| `--help` (`-h`), `--version` (`-v`) | |

The command exits with 0 on success and 1 on any error. Error messages go to stderr. When a database backup
was made, its path is printed at the end (`Database backup file: ~/…`).

## JSON output (`--json`)

For scripts and agents, `--json` prints one JSON object per line on **stdout**. Log lines and the output of
`ssh` and `rsync` go to **stderr**. The format may still change before 1.0.

| `type` | Fields |
|---|---|
| `step_start` | `step`, `index`, `total` |
| `step_end` | `step`, `ms`, `ok`, and `code` when the step failed |
| `step_skip` | `step`, `reason`; in a dry run a step that would run has `reason: "dry run"` and `plan` |
| `warning` | `message`, and `code` when a dry run reports a check that would stop the deployment |
| `rollback` | `from`, `to`, `ok`: an [automatic rollback](rollback.md#automatic-rollback) after a failed step |
| `summary` | `ok`, `dry_run`, `strategy`, `target`, `release_id`, `previous_release_id`, `rolled_back_to`, `url`, `changed_files`, `db_backup_file`, `health` (`url`, `status`), `steps` (each with `step`, `status`: `done`, `failed`, `skipped`, `planned` or `not_run`, and `ms`, `reason` or `plan`), and `error` after a failure |
| `error` | `code`, `message`; the last line when the command fails, also for an invalid option |

```text
{"type":"step_start","step":"preflight","index":1,"total":10}
{"type":"step_end","step":"preflight","ms":312,"ok":true}
…
{"type":"summary","ok":true,"dry_run":false,"strategy":"atomic","target":"domains/example.com/public_html/",…}
```

## Creating a config with `init`

```bash
npx --yes mydevil-deploy@1.0.0 init
```

`init` asks one question per setting, each with a one- or two-line explanation:

- the connection (host, port, login),
- what to upload (source, atomic mode or delete, exclude, preserve),
- where to (target),
- what runs afterwards (prepare command, migrations, database backup, after-activate command, restart, health check URL).

Questions that do not apply are skipped. For example, delete is asked only without atomic mode, and the
database questions only when there is a migration command. Press Enter to accept the value in `[brackets]`.
For lists, separate items with commas and type `-` for an empty list.

Every answer is checked at once with the same validators as a deployment, and an invalid answer is
explained and asked again. The whole result is checked once more before anything is written. Some
examples of what gets caught:

- a target too shallow for `delete`,
- a prepare command that `cd`s into the live directory with `strategy: atomic`,
- an exclude pattern that atomic mode does not allow.

Some defaults are derived from earlier answers. For example, the restart domain is suggested from a
`domains/<domain>/public_nodejs` target.

The file contains only the values that differ from the defaults. It is written to
`mydevil-deploy.json`, or to `--output <file>` (`-o`). An existing file is replaced only after you confirm
it or pass `--force`. `init` never asks for the SSH key or known_hosts. Ctrl+C or the end of input stops
the wizard without writing anything. The file is meant to be committed with the project.

## Removing a stale lock with `unlock`

A deployment holds a lock on the server (`<target>.lock`, see [Atomic deployments](atomic.md#first-deployment-the-lock-and-the-release-marker))
and removes it at the end, after a failure and on cancellation. If a deployment was killed hard and left the
lock behind, the next one stops with `MDD-406`. Remove the lock with the same connection settings and target:

```bash
npx --yes mydevil-deploy@1.0.0 unlock --force --config mydevil-deploy.json
```

It prints who held the lock and since when. `--force` is required, because it also removes the lock of a
deployment that is still running.

## Uploading the last commit

From your own machine it is easy to deploy files that were never committed: a debug change, a local `.env`, a
build left over from another branch. `--source-git` (`source_git: true` in the action or the config file)
uploads exactly the last commit instead:

```bash
npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json --source-git
```

- `git archive HEAD` writes the commit's files into a private temporary directory, which is uploaded and then
  removed (also on Ctrl+C). With `source: dist`, only `dist/` of the commit is uploaded.
- Paths marked `export-ignore` in `.gitattributes` are left out, and so are untracked and ignored files.
- Tracked files with uncommitted changes stop the deployment, since those changes would not be uploaded.
  `--allow-dirty` uploads the last commit anyway and lists what was left out.
- The commit goes into the release marker, so `releases` shows which commit each release came from.
- A build output that is not committed (e.g. `dist/` from `npm run build`) is not part of the commit: use
  `source_git` for sites deployed straight from the repository.

## Releases and rollback

With `strategy: atomic`, `releases` lists the live release and the earlier ones kept on the server, and
`rollback` makes one of them live again (by default the newest one older than the live release; `--to <id>`
picks another). `rollback` asks before it changes anything; pass `--yes` where no terminal is attached. Both
take the same settings as a deployment:

```bash
npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json releases
npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json rollback
```

See [Rollback](rollback.md) for what runs after the swap and the workflow for GitHub Actions.

## Checks

`check` (offline) and `doctor` (read-only on the server) report problems before a deployment runs into them,
in English or Polish (`--lang`): see [Checks](doctor.md).

## Config file

Settings you repeat on every deploy can live in a JSON file, created by `init` or by hand. It uses the input names as keys, in
`snake_case`, and lists can be arrays. Options given on the command line override the file:

```json
{
  "host": "s1.mydevil.net",
  "username": "login",
  "source": ".",
  "target": "domains/example.com/public_nodejs",
  "strategy": "atomic",
  "exclude": [".github/", "node_modules/", ".env"],
  "prepare_command": "/usr/local/bin/npm24 ci --omit=dev",
  "domain": "example.com",
  "health_url": "https://example.com/"
}
```

```bash
npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json --dry-run
```

An unknown key is an error, so a typo cannot silently turn a setting off. `ssh_private_key` is rejected in
the file, because config files tend to be committed; pass the key the ways described below. The file can also
pin the host key (`known_hosts`) and hold several environments (`--env`): see [Config file](config.md).

## Authentication

**On your own machine (default),** the CLI calls `ssh` with your usual setup: ssh-agent,
`~/.ssh/config` and `~/.ssh/known_hosts`. A passphrase-protected key works. ssh asks for the passphrase
when you run the CLI in a terminal, but an agent saves you from typing it for every connection, since a
deploy opens several of them. A few settings are always forced, whatever your `~/.ssh/config` says:

- host key checking is strict,
- password and keyboard-interactive login are disabled,
- agent, X11 and port forwarding are off.

`--identity <file>` uses only that key (`IdentitiesOnly=yes`). `--known-hosts <file>` verifies the
server against that file only.

**In CI (no agent),** set two environment variables from the CI system's secret store:

| Variable | Content |
|---|---|
| `MYDEVIL_SSH_KEY` | the private key, as for the action's `ssh_private_key` (no passphrase) |
| `MYDEVIL_KNOWN_HOSTS` | the server's known_hosts entries (or pass `--known-hosts <file>`) |

In this mode the CLI isolates SSH the same way the action does:

- the key is written to a fresh `0700` directory under the system temp directory as a `0600` file, and
  the directory is removed when the CLI exits (on success, on error or when cancelled with Ctrl+C or
  SIGTERM),
- `~/.ssh/config`, the agent and the system known_hosts files are ignored.

Example for GitLab CI:

```yaml
deploy:
  image: node:24
  script:
    - apt-get update && apt-get install -y --no-install-recommends rsync openssh-client
    - npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json
  # MYDEVIL_SSH_KEY and MYDEVIL_KNOWN_HOSTS: Settings → CI/CD → Variables (protected, masked)
```

## Differences from the action

- **Child processes get a minimal environment.** `ssh` and `rsync` receive only `PATH`, `HOME`, locale
  variables and, in local mode, `SSH_AUTH_SOCK`. `MYDEVIL_SSH_KEY` and other variables are not passed on.
- **Inside GitHub Actions** (`GITHUB_ACTIONS=true`), the CLI behaves like the action:
  - `MYDEVIL_SSH_KEY` is masked in the log,
  - rsync and ssh output is wrapped in `::stop-commands::`, so a file name cannot run a workflow command,
  - errors become `::error::` annotations,
  - the [outputs](inputs.md#outputs) `url`, `changed_files` and `db_backup_file` are written to `GITHUB_OUTPUT`
    (the job summary is written only by the action).

  In a workflow, prefer the [action](getting-started.md) itself. It needs no `npx` download in the job
  that holds the key.
- **In local mode your `~/.ssh/config` applies.** Options such as `ProxyJump` or `HostName` for the server
  name take effect, so `--host` can be a `Host` alias (e.g. `--host mydevil` for `Host mydevil`). Pass
  `--username` anyway: it overrides `User` from the config. The forced options listed under
  [Authentication](#authentication) cannot be overridden. With `MYDEVIL_SSH_KEY` the config is ignored, so
  an alias is rejected there.
- **Settings given as options are visible in the process list** of your machine (`ps`). They contain no
  secrets: the key goes through the agent, a file or an environment variable. Database passwords stay on the
  server, as described in [Database migrations](migrations.md).
