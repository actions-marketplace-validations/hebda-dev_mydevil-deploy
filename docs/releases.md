# Example: deploy on GitHub release

Deploy only when you publish a release, instead of on every push to `main`. The workflow builds
the exact code of the release tag, writes the tag to `dist/VERSION`, and deploys it.

The build and the deployment run in **two jobs**. `npm ci` runs install scripts of every dependency,
and the build runs your build tools. If any of them is compromised, it could rewrite the deploy action's
files on the runner and steal the key in the next step. The `build` job therefore never has access to
the key, and the `deploy` job runs no code from your dependencies (see
[Hardening the deploy key](security.md#hardening-the-deploy-key)).

```yaml
# .github/workflows/deploy-release.yml
name: deploy-release

on:
  release:
    types: [published]
  # Manual (re)deploy of any existing release — also your rollback button.
  workflow_dispatch:
    inputs:
      tag:
        description: 'Release tag to deploy, e.g. v1.2.3'
        required: true
        type: string

permissions:
  contents: read

concurrency:
  group: deploy-production
  cancel-in-progress: false

jobs:
  # Runs npm and the build. It has no environment, so it never sees the deploy key.
  build:
    # Pre-releases (e.g. v2.0.0-rc.1) are not deployed automatically.
    if: github.event_name == 'workflow_dispatch' || !github.event.release.prerelease
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      # Tag names are user input: pass them through env, never as ${{ }} inside run scripts.
      RELEASE_TAG: ${{ inputs.tag || github.event.release.tag_name }}
    steps:
      - name: Check the tag
        run: |
          # A manual run could otherwise deploy any tag, including ones outside your v* tag ruleset.
          if [[ ! "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
            echo "::error::Only release tags (vX.Y.Z or vX.Y.Z-suffix) can be deployed"
            exit 1
          fi

      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: refs/tags/${{ env.RELEASE_TAG }}
          persist-credentials: false

      - name: Build
        run: |
          npm ci
          npm run build
          printf '%s\n' "$RELEASE_TAG" > dist/VERSION

      - name: Pack
        # tar keeps file permissions and hidden files (e.g. .htaccess), which an artifact alone does not.
        run: tar -cf "$RUNNER_TEMP/site.tar" -C dist .

      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: site
          path: ${{ runner.temp }}/site.tar
          retention-days: 1
          if-no-files-found: error

  # Holds the deploy key: no checkout, no npm, no build — only the downloaded files and this action.
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: production
    timeout-minutes: 15
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: site
          path: ${{ runner.temp }}

      - name: Unpack
        run: mkdir site && tar -xf "$RUNNER_TEMP/site.tar" -C site --no-same-owner

      - uses: hebda-dev/mydevil-deploy@<full-commit-sha>
        with:
          host: s1.mydevil.net
          username: ${{ secrets.MYDEVIL_USER }}
          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}
          known_hosts: ${{ secrets.MYDEVIL_KNOWN_HOSTS }}
          source: site
          target: domains/example.com/public_html
```

- **Rollback:** Actions → *deploy-release* → *Run workflow*, enter a previous tag (e.g. `v1.2.2`).
  The deployed files match that release exactly (the default `strategy: atomic` replaces the whole release;
  excluded paths are left untouched).
- **Pre-releases** are skipped automatically; a manual run deploys any `vX.Y.Z` tag you enter.
- **Only release tags:** the *Check the tag* step rejects anything that is not `vX.Y.Z` (optionally with a
  suffix such as `-rc.1`). The environment rule checks the branch the workflow was started from, not the
  tag being deployed, so without this check a manual run could deploy a tag created outside your tag ruleset.
- **Environment protection:** in *Settings → Environments → production → Deployment branches and tags*
  allow the `v*` tag pattern (release runs) **and** the `main` branch (manual runs are started from a branch).
  Add required reviewers if a release should not reach production without approval.
- **Tag protection:** add a tag ruleset for `v*` so only maintainers can create, move or delete release tags.

**Variant: deploy a pre-built release asset.** If your release pipeline already attaches a built
archive (e.g. `site.tar.gz`) to the release, replace the *checkout* and *Build* steps of the `build`
job with:

```yaml
      # Instead of checkout + Build in the build job: use the archive attached to the release.
      - name: Download release asset
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          gh release download "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" \
            --pattern 'site.tar.gz' --dir "$RUNNER_TEMP"
          mkdir dist
          tar -xzf "$RUNNER_TEMP/site.tar.gz" -C dist --no-same-owner
```

`gh` is preinstalled on GitHub-hosted runners, and `contents: read` is enough to download assets
of the same repository. The *Pack* step and the `deploy` job stay the same.
