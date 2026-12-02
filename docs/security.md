# Security model

What the action does:

- **No external dependencies** — even `@actions/core` is replaced by a few dozen lines of code.
  CI verifies that `package.json` has no `dependencies`. The only devDependencies are the type checker
  (`typescript`, `@types/node`), used only in a CI job without secrets and never shipped or installed by users.
- **Strict host key checking**: `StrictHostKeyChecking=yes`, only the provided `known_hosts` is trusted
  (`GlobalKnownHostsFile=/dev/null`), `UpdateHostKeys=no`.
- **Isolated SSH**: `-F /dev/null` (ignores the runner's config), `IdentitiesOnly=yes`,
  `IdentityAgent=none`, `BatchMode=yes`, no password/keyboard-interactive auth, no forwarding.
- **Key on disk only for the duration of the deployment**: `0700` directory in `RUNNER_TEMP`, `0600` file
  created with `O_EXCL`, removed in `finally`, on `SIGINT/SIGTERM`, and again in the `post` step.
- **Masking**: every line of the key is registered with `::add-mask::`.
- **No shell**: all processes are started with `spawn(..., { shell: false })` and an argument array.
  Child processes get a minimal environment (`PATH`, `HOME`, `LANG`) — `INPUT_*` variables holding
  secrets are not inherited.
- **Database passwords never pass through GitHub**: backups read them on the server from `~/.my.cnf` / `~/.pgpass`,
  dumps are private (`umask 077`) and can never be written into a web root.
- **Allowlist input validation**: host, domain, username, port, target path
  (no `..`, `~`, spaces or metacharacters; no segment may start with `-`).
- **`delete` safety net**: `delete: true` is rejected for shallow paths
  (e.g. `domains` or `/usr/home/login`), so a typo cannot wipe your account.
- **`.git` is never uploaded**, even if you override `exclude` — a `.git` directory in a web root exposes
  your source code and its whole history.
- **The config file is never uploaded** (`mydevil-deploy.json` at the root of `source`, and the file given with
  `--config` / `config` when it lies inside `source`): it names your login, server and domains. A copy left on
  the server by an earlier upload is removed by the next deployment with `delete`, and is not carried into a new
  atomic release.
- **Passphrase-protected keys are detected** up front (both OpenSSH and PEM formats) with a clear error.
- **Source confined to the workspace**: after resolving symlinks, `source` must be inside `GITHUB_WORKSPACE`.
- **`--safe-links`**: symlinks pointing outside the uploaded tree are skipped.
- **Upload guard**: files that look like secrets never reach a public directory by accident — see
  [Upload guard](#upload-guard).
- **No group- or world-writable files** (`--chmod=go-w`): write permission for the group and others is
  removed from every uploaded file and directory, so a local `umask 002` (775/664) does not let other users
  of the server group modify your site. Execute bits are kept.
- **Log protection**: `rsync`/`ssh` output, standard error included, is wrapped in
  `::stop-commands::<random token>`, so e.g. a file named `::add-mask::…` or remote command output cannot
  trigger a workflow command. Paths shown in the log (`source`) must not contain control characters.

What you need to do:

1. **Pin the action to a full commit SHA**, not a tag or branch.
2. Use a **dedicated deploy-only key** with `restrict` and `expiry-time` in `authorized_keys`.
   If possible, use a separate account/server for production.
   Keep in mind that the key gives **full shell access to the MyDevil account** (files, databases, `devil`):
   whoever can change your workflows or `main` branch effectively controls the hosting account.
3. Keep secrets in an **Environment** with protection rules — follow
   [Hardening the deploy key](#hardening-the-deploy-key) below.
4. Set `permissions: contents: read` and `persist-credentials: false` on checkout.
5. **Never run the deployment on `pull_request_target`** or for pull requests from forks — code from
   a fork would gain access to the key.
6. **Never interpolate untrusted data into `prepare_command`** (e.g. `${{ github.event.head_commit.message }}`,
   PR titles, branch names) — that is classic *script injection*. It is, by design, a shell command
   executed on the server; treat it as code.
7. Remember that whatever is in `source` ends up on the server — exclude `.env`, keys, etc. The
   [upload guard](#upload-guard) catches the usual names, not every secret. From your own machine,
   [`--source-git`](cli.md#uploading-the-last-commit) uploads only what is committed.
8. **Pass the key only as a secret** (`${{ secrets.… }}`), never through a step output or a plain variable:
   the runner prints every step's `with:` inputs, and only secrets are masked automatically.
9. **Keep application secrets out of `prepare_command` and `migrate_command`.** They are masked in the
   GitHub log, but on a shared server a command line may be visible in the process list. Store them in a
   `.env` file on the server (and list it in `preserve` in atomic mode).
   Everything inside `public_html` can be downloaded over HTTP. MyDevil refuses dotfiles such as `.env`
   (HTTP 403), but any other name (`config.local`, `secrets.json`, `config.php.bak`) is served to anyone. In
   `public_html` keep secret files outside the web root (e.g. `domains/example.com/.env`) or give them a
   name starting with a dot. In `public_nodejs` only the `public/` subdirectory is served.
10. **Prefer GitHub-hosted runners.** On a self-hosted runner the key is written to `RUNNER_TEMP` (mode `600`)
    for the duration of the deployment, so other jobs running as the same OS user could read it. Use ephemeral
    (one job per runner) self-hosted runners, and never self-hosted runners for public repositories.
11. Report vulnerabilities privately — see [SECURITY.md](../SECURITY.md).

## Trust boundaries

Where each value comes from, where it is checked, and what someone who controls it can do. The module rules
behind this table are in [Architecture](architecture.md#modules-and-trust-boundaries).

| Value | Comes from | Checked in | Whoever controls it can |
|---|---|---|---|
| The private key | a CI secret (`ssh_private_key`, `MYDEVIL_SSH_KEY`) or your ssh-agent | `src/ssh.js`: format, no passphrase; masked line by line | everything the key allows on the server: with `restrict` it is still a full shell on the account |
| Settings (`host`, `target`, `exclude`, `shared`, …) | the workflow, CLI options, the config file in the repository, a preset | `src/validate.js`, `src/remote/*.js`: allowlists; every remote path is checked again when a script is built | choose the server and the directories; nothing outside the allowed characters reaches a script |
| `prepare_command`, `migrate_command`, `after_activate_command` | the same, or a preset | not checked: they are shell commands by design | run any command on the server. Treat them, the workflow and the config file as code |
| `known_hosts` | the workflow, `MYDEVIL_KNOWN_HOSTS`, the config file, your `known_hosts` | `src/ssh.js`: format; ssh checks the server against it, strictly | point the deployment at another server; the key then logs in there, and your files go there |
| The files of `source` | the repository or your directory | the [upload guard](#upload-guard), `.git` and the config file never uploaded, `--safe-links` | put any file on the website |
| Output of the server (`devil`, scripts) | the MyDevil account | `src/remote/devil.js` and `src/remote/atomic.js` parse it by fixed formats; as it is, it appears in the log only inside stop-commands; the tool quotes parts of it (a lock owner, release ids and times, an error of `mkdir`) in its own messages, with control characters replaced, so a quoted value never starts a log line | change what the tool reads about the account; never what runs locally |
| The health check answer | the website | status and text only | make a deployment pass or roll back |

Anyone who can change the workflow, the config file or the deployed branch controls the hosting account:
protect them like the key ([Hardening the deploy key](#hardening-the-deploy-key)).

## Upload guard

Before anything changes on the server, `preflight` lists the files the upload would send (a local
`rsync --dry-run` with the same `exclude` rules) and checks their names:

| Files | In a public directory | Elsewhere |
|---|---|---|
| `.env`, `.env.*`, `*.env`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.kdbx`, `id_rsa` and other SSH private keys, `.npmrc`, `.pypirc`, `.netrc`, `.pgpass`, `.my.cnf`, `.git-credentials`, `.dockercfg`, Composer's `auth.json` (next to `composer.json` or in the root of `source`), `*.tfstate`, `*.tfstate.backup`, `*.sql`, `*.sqlite`, `*.sqlite3`, `*.dump` (also compressed), `*.bak`, `*~`; in any letter case | **error** `MDD-302`, the deployment stops | warning |
| `.env.example`, `.env.sample`, `.env.dist`, `.env.template` | warning | warning |
| `*.map` (source maps reveal the source code) | warning | — |

A public directory is one the web server serves: everything under `public_html`, and `public/` of a
Node.js, Python or Ruby application (`public_nodejs`, `public_python`, `public_ruby`). The guard judges by
the `target` path; for any other target it only warns.

When a file is meant to be uploaded, list it in `allow_files`, one pattern per line, relative to `source`:
`*` matches within a name, `**` across directories, and a pattern without `/` matches the name in any
directory.

```yaml
allow_files: |
  public/.well-known/*.pem
```

`dry_run` reports the guard's findings without stopping, together with the rest of the plan.

## Hardening the deploy key

The deploy key is a shell key for your hosting account, and on MyDevil the website's PHP/Node.js code
runs as that same account: **whoever can upload files to your web root can do anything the account can.**
No server-side restriction fully changes that, so the most effective protection is making sure the key
cannot leak from GitHub in the first place. The steps below do that, in order of impact.

[`init`](cli.md#setting-up-a-project-with-init) follows them for you: a new key per environment, `restrict` and
an expiry date in `authorized_keys`, the private key only in an environment secret (handed over on stdin, never
shown), and [`doctor`](doctor.md) warning before the key expires. The protection rules of the environment are
still yours to set.

**1. Put the key in an environment, never in repository secrets.**
Repository secrets are readable by any workflow run on any branch: anyone with write access can push a
branch with a modified workflow that prints the key. Environment secrets are released only to jobs that
pass the environment's rules.

- Settings → Environments → **New environment** `production`.
- **Deployment branches and tags** → *Selected branches and tags* → add `main`. If you deploy on releases,
  add the tag pattern `v*` as well (keep `main` for the manual rollback runs). Pushes from other branches
  never get the key.
- **Required reviewers** → add yourself (or your team), tick **Prevent self-review** when you work in a
  team, and leave **Allow administrators to bypass** unticked. Every deployment then waits for an approval
  in the Actions tab. Required reviewers are available for public repositories and, for private ones, on
  GitHub Pro/Team/Enterprise plans.
- Add `MYDEVIL_SSH_KEY`, `MYDEVIL_KNOWN_HOSTS` and `MYDEVIL_USER` here, and delete any repository-level
  copies (Settings → Secrets and variables → Actions → *Repository secrets*).

**2. Protect the branch and tags the environment trusts.**
The environment rule says "only `main`" or "only `v*` tags", so protect them with rulesets
(Settings → Rules → Rulesets):

- Branch ruleset for `main`: require a pull request (with an approving review in a team), block force
  pushes and deletion.
- Tag ruleset for `v*` (if you deploy on releases): restrict creation, update and deletion to the
  maintainers in the bypass list. Without it, anyone with write access can create a matching tag.

**3. Keep the workflow narrow.**

- Trigger only on `push` to `main`, `release: published` or `workflow_dispatch`. **Never** on
  `pull_request_target`, and do not add `pull_request` to the deploy workflow.
- Put `environment: production` on the deploy job, `permissions: contents: read` at the top, and
  `persist-credentials: false` on checkout (as in the [examples](getting-started.md#4-workflow)).
- Pin every action to a full commit SHA. Dependabot (`github-actions` ecosystem) keeps the pins current.
- **Never build in the deploy job.** `npm ci`, `composer install` and build tools run third-party code, and
  every step in a job can modify the files of the actions that job downloaded, including this one. A
  compromised dependency could rewrite the action before it runs and steal the key. Build in a job without
  `environment:`, pass the result as an artifact (packed with `tar`), and let the deploy job run nothing but
  this action, as in the [release example](releases.md).
- Add a `CODEOWNERS` entry for `.github/workflows/` (e.g. `/.github/workflows/ @your-login`) and enable
  **Require review from Code Owners** in the `main` ruleset, so workflow changes always need your review.
  If you are the only maintainer, add yourself to the ruleset's bypass list, because GitHub does not count
  an author's own approval.

**4. Make the key expire and rotate it.**
MyDevil's OpenSSH honours `expiry-time` (verified on OpenSSH 9.9). Choose a date about 90 days ahead:

```
restrict,expiry-time="20270301" ssh-ed25519 AAAA... github-deploy-example.com-2026-12
```

To rotate without downtime:

1. Generate a new key with a new comment (`…-2027-03`).
2. Add it as a **new line** in `authorized_keys` with the next expiry date.
3. Replace `MYDEVIL_SSH_KEY` in the environment and run a deployment.
4. Remove the old line.

Put a calendar reminder a week before the expiry date. An expired key makes deployments fail with
`Permission denied (publickey)`.

**5. One key per site and repository.**
Give each key a comment naming the repository and domain. A leak is then limited to one line in
`authorized_keys`, which you can delete without touching your other deployments. Check the file now and
then and remove lines you do not recognise.

**6. Secure the accounts around it.**

- Enable two-factor authentication on GitHub and, in an organization, require it for all members
  (Organization settings → Authentication security).
- Give write access to the repository only to people who need it: write access is enough to change
  workflows, and with them, to reach the deploy job.
- Enable two-factor authentication for your MyDevil panel (`devil 2fa`). It protects password logins
  only: SSH key logins, including the deploy key, are not asked for a code (verified on MyDevil). Deploys
  keep working with it on, but a stolen key is not stopped by it, so the key itself still needs
  `restrict` and `expiry-time`.

What does **not** help much on GitHub-hosted runners: `from="…"` in `authorized_keys`. GitHub's runner
IP ranges are large and shared by every GitHub Actions user, so allowing them would allow almost anyone.
It is useful only with a self-hosted runner that has a fixed IP address.
