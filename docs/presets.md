# Presets

A preset holds the settings for a common kind of site, so the config file only adds what is yours:

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "preset": "node@1",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "domain": "example.com"
}
```

## How presets work

- **Always with a version.** `"preset": "node@1"`, never just `"node"`. A published version never changes,
  so an upgrade of mydevil-deploy cannot change your deployment. Improvements come as a new version
  (`node@2`), which you pick yourself.
- **Your settings win.** The preset sits right above the built-in defaults: the file, its environment, and
  command-line options or workflow inputs all override it (see [Which value wins](config.md#which-value-wins)).
  `config print --show-origin` marks its values as `preset node@1`.
- **Runtime versions.** A preset picks the Node.js, PHP or Python version its commands use, through
  [placeholders](config.md#runtime-versions-and-placeholders). Your own `runtime` overrides that version, e.g.
  `"runtime": { "php": "8.3" }` with `php@1`.
- **The website type is checked.** With `domain`, the deployment stops before the upload if the website in the
  MyDevil panel is of another type than the preset is made for ([MDD-410](errors.md#mdd-410)).
- `preset` belongs to the top level of the file and applies to every environment.

## `static@1`

A site built in the workflow (Vite, Astro, Hugo…) and served as plain files from `public_html`. Build it in an
earlier step of the job; the contents of `dist/` are uploaded.

| Setting | Value |
|---|---|
| website type | `php` |
| `source` | `dist` |

## `php@1`

A PHP site in `public_html`. When the project has a `composer.json`, its dependencies are installed on the
server from `composer.lock`, with the chosen PHP, so `vendor/` is never uploaded.

| Setting | Value |
|---|---|
| website type | `php` |
| `runtime` | `php` `8.4` |
| `exclude` | `.github/`, `vendor/` |
| `prepare_command` | `if test -f composer.json; then {composer} install --no-dev --optimize-autoloader --no-interaction; fi` |

## `node@1`

A Node.js application (a "Node.js" website, in `public_nodejs`). Dependencies are installed on the server
with the npm of the chosen Node.js version, and `devil` restarts the application after the swap. Choose the
same Node.js version in the MyDevil panel as `runtime.node`: native modules are built for that version.

| Setting | Value |
|---|---|
| website type | `nodejs` |
| `runtime` | `node` `24` |
| `exclude` | `.github/`, `node_modules/` |
| `prepare_command` | `{npm} ci --omit=dev` |

The application needs a `package-lock.json` (for `npm ci`). If it is built first (TypeScript, Next.js), build
it in the workflow and upload the result, or add the build to your own `prepare_command`, e.g.
`{npm} ci && {npm} run build && {npm} prune --omit=dev`.
