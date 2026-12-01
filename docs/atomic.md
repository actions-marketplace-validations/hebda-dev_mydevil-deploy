# Atomic deployments (near zero-downtime)

MyDevil has no built-in maintenance mode, and a plain rsync replaces files one by one. With `strategy: atomic`
the new release is prepared next to the live one and swapped in only when it is complete:

1. rsync uploads to `<target>.next/`. Unchanged files are copied on the server from the live directory
   (`--copy-dest`), so only changed files travel over the network.
2. Everything matching `exclude` (e.g. `uploads/`, `node_modules/`, `.env`) is copied from the live release into
   the new one, so excluded paths belong to the server exactly as in the default mode. Paths in `preserve` are
   copied too, and their server copy replaces the uploaded one.
3. `prepare_command` runs **inside `<target>.next/`**, before anything goes live — e.g. `npm ci`
   no longer modifies `node_modules` under the running application. If it fails, the live site is untouched.
4. Two renames swap the directories: `<target>` → `<target>.prev`, `<target>.next` → `<target>`.
   The site is unavailable only between the two renames (milliseconds). If the second rename fails,
   the previous release is moved back.
5. `after_activate_command` runs in the live directory (e.g. `php artisan queue:restart`). With `domain`
   set, Node.js, Python and Ruby apps are restarted; `health_url` then requests the site from the runner, so the first visitor does not pay for
   the cold start. It doubles as a smoke test: the answer must match `health_expect` (default 2xx/3xx); 5xx is
   retried while the app starts, and any other mismatch (e.g. a 404 after a broken deployment) fails at once.

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          target: domains/example.com/public_nodejs
          strategy: atomic
          exclude: |
            .github/
            node_modules/
          preserve: |
            .env
          prepare_command: /usr/local/bin/npm24 ci --omit=dev   # runs in public_nodejs.next; npm of the site's Node.js
          domain: example.com
          health_url: https://example.com/
```

**Before you switch it on:**

- **Server-only files that are not excluded are dropped.** Anything on the server that matches `exclude` is
  carried over; any other file that is not part of the upload disappears with the swap (it stays in `.prev`
  until the next deployment). Run a `dry_run` first: it lists exactly which files would be deleted.
- **Carried-over data is copied, not linked**, so build steps in `.next` can never modify the running release.
  Large or frequently written directories (user uploads, SQLite databases) are therefore better kept outside the
  release directory, e.g. in `domains/example.com/storage`: they are copied on every deployment, and files written
  into them while a deployment runs end up in `.prev` instead of the new release.
- **Exclude patterns are limited** in atomic mode to letters, digits and `. _ @ + - * ? / [ ]`, because they are
  reused in a command on the server.
- **No absolute paths to `.next`.** `prepare_command` runs in `<target>.next`; anything that bakes the
  current absolute path into generated files (e.g. framework config caches) would point to a directory that
  no longer exists after the swap. Generate such caches at runtime or with relative paths.
- **Disk usage:** at most two copies of the site exist at any time. The release from two deployments ago is
  removed before the upload, so the server holds live + `.next` during the deployment and live + `.prev` afterwards.
- **Rollback** to the previous release (instant, no upload):

  ```bash
  ssh LOGIN@s1.mydevil.net 'cd domains/example.com && mv public_html public_html.failed && mv public_html.prev public_html'
  ```

  Or redeploy an older tag (see the release example above).
- **Set `domain` for Node.js, Python and Ruby apps.** On a MyDevil server (checked in December 2026) PHP and
  static sites serve the new release right after the swap, but an app keeps running its old code until it is
  restarted; with `domain` that restart happens automatically.
- **The target must be the web root itself** (e.g. `domains/example.com/public_html`) or lie outside any web root.
  A target nested inside `public_*` is rejected, because `.next` and `.prev` would be publicly accessible.
- **Commands already run inside the new release.** If you switch an existing workflow to `strategy: atomic`, remove
  any `cd` to the live directory from `prepare_command` and `migrate_command`. Otherwise they would modify the
  running site instead of the new release; the action refuses commands that mention the live directory.
- `atomic` implies an exact copy (like `delete: true`) and uses the same safety check for shallow paths.

## First deployment, the lock and the release marker

`strategy: atomic` is the default. Every release gets a marker, `.mydevil-deploy/release.json` (id, time, tool
version, strategy, commit). A directory whose name starts with a dot is not served by MyDevil's web server.

- **The first deployment into a directory without the marker** stops if the directory has files, and lists them:
  files that are neither in the source nor in `exclude` would be gone after the second deployment. Add what the
  server must keep (e.g. `wp-content/uploads/`) to `exclude`, or set `adopt: true` once: the directory is first
  copied to `<target>.pre-mydevil-deploy`, which the tool never deletes. An empty or missing directory needs
  nothing.
- **Only one deployment at a time.** `preflight` creates `<target>.lock` (next to the target, never inside it). A
  second deployment stops with the owner and the time of the first. The lock is removed at the end, after a failure
  and when the job is cancelled. If a deployment was killed and left it behind, remove it with
  `mydevil-deploy unlock --force` (see [CLI](cli.md)).
