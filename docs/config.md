# Config file

One file, `mydevil-deploy.json`, holds the settings of a project. The CLI reads it with `--config` (`-c`), and
`init` writes it; the [action](#in-github-actions) reads it too. Its keys are the [input names](inputs.md), in `snake_case`, and lists can be arrays.

```json
{
  "$schema": "https://mydevil-deploy.hebda.dev/schema/v1.json",
  "host": "s1.mydevil.net",
  "username": "login",
  "known_hosts": "s1.mydevil.net ssh-ed25519 AAAA…",
  "source": "dist",
  "exclude": [".github/", "node_modules/"],
  "environments": {
    "production": { "domain": "example.com" },
    "staging": { "domain": "staging.example.com", "keep_releases": "1" }
  }
}
```

```bash
npx --yes mydevil-deploy@1.0.0 -c mydevil-deploy.json --env staging --dry-run
```

## What may be in it

- **Every input except the private key.** `ssh_private_key` is rejected, because the file is meant to be
  committed. Action-only inputs (`command`, `rollback_to`) are rejected too: the CLI has commands for them.
- **`known_hosts` may be in it.** A host key is public, and keeping it in the repository pins the server for
  every deployment. `--known-hosts` and `MYDEVIL_KNOWN_HOSTS` override it.
- **`$schema`** points editors at the [JSON Schema](https://mydevil-deploy.hebda.dev/schema/v1.json): with it, an
  editor suggests the keys and explains each one. The schema also ships in the npm package (`schema/v1.json`).
- **An unknown key is an error**, with the closest name as a hint (`helth_url` → did you mean `health_url`?), so
  a typo cannot silently turn a setting off.

## Environments

`environments` holds named sets of settings that override the top level: a staging site on a subdomain, a
second server, a test account. Choose one with `--env <name>`. A file with a single environment uses it without
`--env`. With several, `--env` is required: a default environment could deploy to the wrong site. Names use
lowercase letters, digits, `-` and `_`.

## Which value wins

From strongest to weakest:

1. an option on the command line, or an input set in the workflow;
2. the chosen environment;
3. the top level of the file;
4. the built-in default.

`config print --show-origin` shows the result and where each value comes from:

```bash
npx --yes mydevil-deploy@1.0.0 config print -c mydevil-deploy.json --env staging --show-origin
```

```text
# environment: staging
host          s1.mydevil.net                  file
domain        staging.example.com             env:staging
keep_releases 1                               env:staging
port          22                              default
…
```

Without `--show-origin` it prints the merged settings as JSON. `config validate` checks everything that can be
checked without connecting (it exits with 1 and an [error code](errors.md) when something is wrong). Both take
`--json`.

## In GitHub Actions

The action reads `mydevil-deploy.json` from the workspace when it exists (the `config` input names another file,
which must then exist), and `env` chooses the environment. Only the key has to stay in the workflow:

```yaml
      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          env: production
```

An input set in the workflow wins over the file. An input left out, or set to an empty string, never hides the
file's value. The log names the file, the first 12 characters of its SHA-256 and the environment, so you can tell
afterwards which version of the settings a deployment used.

## Treat it as code

The file decides which commands run on your server, just like the workflow. Review changes to it the same way:
protect it with `CODEOWNERS` and branch protection, as you do with `.github/workflows/`.
