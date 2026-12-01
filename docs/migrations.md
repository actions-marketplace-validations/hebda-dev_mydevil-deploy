# Database migrations

`migrate_command` runs your project's own migration tool on the server, so it works with any framework and
any database MyDevil offers (MySQL, PostgreSQL, MongoDB, …). The action itself never connects to the database
and never sees its password.

| Tool | `migrate_command` |
|------|-------------------|
| Prisma | `npx prisma migrate deploy` |
| Knex | `npx knex migrate:latest` |
| Laravel | `php artisan migrate --force` |
| Symfony / Doctrine | `php bin/console doctrine:migrations:migrate --no-interaction` |
| Django | `python manage.py migrate --noinput` |
| Alembic | `alembic upgrade head` |
| migrate-mongo | `npx migrate-mongo up` |

On MyDevil call `npx` through the npm of your site's Node.js version, e.g. `/usr/local/bin/npx24 prisma migrate deploy`
([why](getting-started.md#use-the-npm-of-your-sites-nodejs-version)).

The command runs without a terminal and with no input: a tool that asks for confirmation fails instead of
hanging, so use its non-interactive flag (as above). Database credentials usually come from the app's `.env`
on the server — in atomic mode list it in `preserve`.

## Backup before migrations

MyDevil backs up your files daily, but a database backup can only be requested from their support. With
`db_backup` the action dumps the database **right before** `migrate_command`; if the dump fails, the migrations
do not run.

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          target: domains/example.com/public_nodejs
          strategy: atomic
          preserve: |
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev
          migrate_command: /usr/local/bin/npx24 prisma migrate deploy
          db_backup: mysql
          db_host: mysql1.mydevil.net
          db_name: m1111_app
          db_user: m1111
          domain: example.com
          health_url: https://example.com/
```

One-time setup on the server — the password stays there and never passes through GitHub:

- **MySQL** — `~/.my.cnf` (`chmod 600 ~/.my.cnf`):

  ```ini
  [client]
  user=m1111
  password=YOUR_DB_PASSWORD
  ```

- **PostgreSQL** — `~/.pgpass` (`chmod 600 ~/.pgpass`; PostgreSQL ignores the file otherwise):

  ```
  pgsql1.mydevil.net:5432:p1111_app:p1111_app:YOUR_DB_PASSWORD
  ```

Backups go to `~/mydevil-deploy-backups/<db_name>-<UTC time>.sql.gz` (MySQL, `mysqldump --single-transaction
--routines --triggers --no-tablespaces`) or `.dump` (PostgreSQL, `pg_dump --format=custom`). The directory
must not be inside a web root, files are created with mode `600`, and only the newest `db_backup_keep` dumps
of each database are kept. The path is available as the `db_backup_file` output. The backup stops with an error if
`~/.my.cnf` or `~/.pgpass` can be read or written by other users. MySQL dumps contain no GTID statements
(`--set-gtid-purged=OFF`), so they can be restored on a regular hosting account.

> **Personal data:** dumps are stored unencrypted on the same account as the database, and MyDevil's own daily
> backups of your home directory keep copies for 14 days — longer than `db_backup_keep` suggests. If the database
> holds personal data, account for these copies in your retention and erasure (e.g. GDPR) procedures, or move
> dumps to encrypted storage.

Restore (on the server, from the home directory):

```bash
gunzip -c mydevil-deploy-backups/m1111_app-20261129-153000123Z.sql.gz | mysql --host=mysql1.mydevil.net --user=m1111 m1111_app
```

```bash
pg_restore --host=pgsql1.mydevil.net --username=p1111_app --no-password --clean --if-exists --dbname=p1111_app mydevil-deploy-backups/p1111_app-20261129-153000123Z.dump
```

If a migration fails, the error message contains the exact restore command for that run.

A restore brings back the tables that are in the dump, with their data at backup time. It does not remove
what was created after the backup: a table the failed migration added stays (both commands finish without
an error), so drop it yourself if the next attempt would create it again. Rows the live site wrote after the
backup are lost in the restored tables.

## Order and safety rules

- **Atomic mode (recommended):** migrations run inside the new release, *before* the swap. If they fail,
  the new release is not activated and the previous one stays live. The schema may still be partially
  changed — MySQL cannot roll back DDL (`ALTER TABLE`, …) — which is what the backup is for.
- **Default mode:** migrations run after the files were synced, so the new code is briefly live against
  the old schema. Prefer `strategy: atomic` when you use migrations.
- **Write backward-compatible migrations** (expand → deploy → contract): add columns and tables first,
  remove old ones in a later release. During the swap — and after a code rollback to an earlier release — the
  previous version of the code runs against the new schema. Rolling back code does not roll back the database.
- **Never run two deployments at once:** keep the `concurrency` group from the workflow examples.
- **Do not cancel a run during migrations.** Cancelling closes the connection, but the remote command may keep running.
- **MongoDB:** `migrate_command` works, but the built-in backup supports only MySQL and PostgreSQL.
