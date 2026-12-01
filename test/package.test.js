// The npm package (the CLI): publishable metadata, a complete file list and docs that name the current version.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('package.json: publishable, and the repository matches the trusted publisher', () => {
  assert.equal(pkg.private, undefined, 'a private package cannot be published');
  // npm trusted publishing compares this with the repository the workflow runs in.
  assert.equal(pkg.repository.url, 'git+https://github.com/hebda-dev/mydevil-deploy.git');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
});

test('package.json: "files" contains every module the CLI imports', () => {
  const included = (rel) =>
    pkg.files.some((f) => (f.endsWith('/') ? rel.startsWith(f) : rel === f));
  const bin = pkg.bin['mydevil-deploy'];
  assert.ok(included(bin), `${bin} is not in "files"`);
  assert.match(fs.readFileSync(path.join(ROOT, bin), 'utf8'), /^#!\/usr\/bin\/env node\n/);

  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    assert.ok(included(rel), `${rel} is imported by the CLI but not in "files"`);
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const [, spec] of src.matchAll(/^import [^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      visit(path.posix.join(path.posix.dirname(rel), spec));
    }
  };
  visit(bin);
  assert.ok(seen.has('src/deploy.js') && seen.has('src/remote/atomic.js'), 'import scan found the shared modules');
});

test('package.json: the package ships the code, the config schema, the MyDevil facts, README and LICENSE only', () => {
  // Nothing else is published: no tests, docs, workflows, tsconfig or lockfile.
  assert.deepEqual(pkg.files, ['bin/', 'src/', 'schema/', 'data/', 'README.md', 'LICENSE']);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'schema')), ['v1.json']);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'data')), ['mydevil-facts.json']);
  const walk = (dir) =>
    fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.posix.join(dir, e.name)) : [path.posix.join(dir, e.name)],
    );
  for (const f of [...walk('src'), ...walk('bin')]) assert.match(f, /\.js$/, `unexpected file in the package: ${f}`);
});

test('docs: npx examples use the version in package.json', () => {
  for (const rel of ['docs/cli.md', 'docs/pl/cli.md']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const versions = [...text.matchAll(/npx --yes mydevil-deploy@([^\s`]+)/g)].map((m) => m[1]);
    assert.ok(versions.length > 0, `${rel}: no npx example`);
    for (const v of versions) assert.equal(v, pkg.version, `${rel}: mydevil-deploy@${v}`);
  }
});
