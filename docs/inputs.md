# Inputs

| Input                 | Required | Default              | Description |
|-----------------------|----------|----------------------|-------------|
| `host`                | yes      |                      | e.g. `s1.mydevil.net` |
| `port`                | no       | `22`                 | |
| `username`            | yes      |                      | MyDevil login |
| `ssh_private_key`     | yes      |                      | private key (no passphrase), from `secrets` |
| `known_hosts`         | yes      |                      | server known_hosts entry/entries |
| `source`              | no       | `.`                  | directory in the workspace; its **contents** are uploaded |
| `target`              | yes      |                      | server directory, relative to `$HOME` or absolute |
| `delete`              | no       | `false`              | delete files missing from the source (`--delete-after`) |
| `exclude`             | no       | `.github/`           | rsync patterns, one per line; replaces the default. `.git` is **always** excluded; patterns starting with `!`, `+` or `-` (rsync rule syntax) are rejected |
| `atomic`              | no       | `false`              | upload to `<target>.next`, then swap directories — see [Atomic deployments](atomic.md) |
| `preserve`            | no       |                      | atomic mode: paths whose server copy replaces the uploaded one (e.g. `.env`), one per line; excluded paths are carried over automatically |
| `warmup_url`          | no       |                      | URL requested after deployment to trigger the cold start; must answer 2xx/3xx (5xx retried, 4xx fails at once) |
| `dry_run`             | no       | `false`              | preview changes only |
| `post_deploy_command` | no       |                      | command run on the server after syncing (atomic mode: inside `<target>.next`, before the swap) |
| `migrate_command`     | no       |                      | migration command run on the server — see [Database migrations](migrations.md) |
| `db_backup`           | no       | `none`               | `mysql` or `postgresql`: dump the database right before `migrate_command` |
| `db_host`             | with backup |                   | e.g. `mysql1.mydevil.net`, `pgsql1.mydevil.net` |
| `db_name`             | with backup |                   | database name |
| `db_user`             | no       | `db_name`            | database user |
| `db_backup_dir`       | no       | `mydevil-deploy-backups` | relative to the home directory, never inside `public_*` |
| `db_backup_keep`      | no       | `10`                 | newest backups to keep per database |
| `restart_domain`      | no       |                      | `devil www restart <domain>` |

Order: rsync → `post_deploy_command` → `db_backup` → `migrate_command` → `restart_domain` → `warmup_url`
(atomic mode: rsync → `preserve` → `post_deploy_command` → `db_backup` → `migrate_command` → swap →
`restart_domain` → `warmup_url`). A failure at any stage aborts the deployment.

Output: `db_backup_file` — path of the database backup made before migrations (relative to the home directory).
Cancelling the workflow stops the local `rsync`/`ssh` process and closes the connection: the remote side of
rsync stops with it, but a long-running remote command (e.g. `npm ci`) may continue until it next writes output;
a command that writes nothing runs to the end. The temporary key is removed either way, and in atomic mode the new
release is not activated.

## Limitations

- **The default mode is not atomic.** Files are replaced one by one, so while rsync is running the site
  may briefly serve a mix of old and new files. Deletions (`delete: true`) happen only after all files were
  transferred. Use [`atomic: true`](atomic.md) to swap in a complete release instead.
- **Files are compared by content** (`rsync --checksum`), so both sides read every file on each deployment.
  This is fast for typical sites, and only files whose content changed are transferred and listed in the log.
- **The target directory must exist.** rsync does not create missing parent directories —
  MyDevil creates `domains/<domain>/public_*` when you add the domain in the panel.
- **Linux/macOS runners only** (`ubuntu-latest` recommended). On Windows the action fails immediately.
