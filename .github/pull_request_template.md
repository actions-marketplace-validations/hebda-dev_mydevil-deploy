## What and why

<!-- What changes for users, and why. Link the issue it fixes, if any. -->

## Checklist

- [ ] `npm test` passes; new behavior has tests (preferably the local end-to-end tests in `test/e2e.test.js` or `test/cli.test.js`).
- [ ] `npm ci && npm run typecheck` passes; new and changed modules start with `// @ts-check`.
- [ ] No runtime dependency added; errors are `MddError` with a code from the catalog (a new code is in `docs/errors.md` and `docs/pl/errors.md`).
- [ ] Docs changed in English **and** Polish in the same commit (`README.md` ↔ `README.pl.md`, `docs/*.md` ↔ `docs/pl/*.md`); a new setting is defined in `src/settings.js` first.
- [ ] Actions are pinned to a full commit SHA with a `# vX.Y.Z` comment.
- [ ] Nothing private: no real login, server number, domain or server output that is not anonymized (use `example.com`, `s1.mydevil.net`, `login`).
- [ ] A change of a setting name, default, step order, error code, config schema or `--json` is listed under **Breaking** in `CHANGELOG.md`.
