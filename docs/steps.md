# Deployment steps

Every deployment runs the same steps in the same order. A step either runs or is skipped with a reason, and
the log shows both: on GitHub each step that runs is a collapsible group, the CLI prints a header line.

| # | Step | What it does today | Skipped when |
|---|---|---|---|
| 1 | `preflight` | nothing yet (checks before anything changes on the server will run here) | always, for now |
| 2 | `upload` | rsync to the target, or to `<target>.next` in [atomic mode](atomic.md) | never |
| 3 | `shared` | atomic mode: copies excluded paths and `preserve` paths from the live release into the new one | `strategy: sync` |
| 4 | `prepare` | runs `prepare_command` (atomic mode: inside the new release, before it goes live) | `prepare_command` is not set |
| 5 | `migrate` | [database backup](migrations.md) if `db_backup` is set, then `migrate_command` | `migrate_command` is not set |
| 6 | `activate` | atomic mode: swaps the new release in with two renames | `strategy: sync` (files are live after the upload) |
| 7 | `after_activate` | runs `after_activate_command` (atomic mode: in the live directory, after the swap) | `after_activate_command` is not set |
| 8 | `restart` | `devil www restart <restart_domain>` | `restart_domain` is not set |
| 9 | `health` | requests `health_url` and checks the answer against `health_expect` (5xx and network errors are retried, any other mismatch fails at once) | `health_url` is not set |
| 10 | `cleanup` | reports the result | never |

A failing step ends the deployment: its group closes with the [error code](errors.md), and no later step
runs. In atomic mode a failure before `activate` leaves the live site untouched.

With `dry_run` only `upload` runs, as a preview; every other step is skipped.

Example of the CLI output:

```text
    preflight: skipped (no checks yet)
==> upload (2/10)
Deploy: dist/ -> s1.mydevil.net:domains/example.com/public_html/
…
    upload: done in 2.4 s
    shared: skipped (only in atomic mode)
```
