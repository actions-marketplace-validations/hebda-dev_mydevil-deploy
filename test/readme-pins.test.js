// Dependabot keeps the SHA pins in .github/workflows up to date, but it does not touch the README
// and docs examples. These tests fail when the two drift apart (e.g. in a Dependabot pull request), so the
// examples people copy are always pinned to the same, current commit as our own workflows.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
// The READMEs and every page of the documentation site (docs/ and docs/<lang>/).
const DOC_DIRS = ['docs', ...fs.readdirSync(path.join(ROOT, 'docs'), { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-z]{2}$/.test(d.name)).map((d) => path.join('docs', d.name))];
const READMES = ['README.md', 'README.pl.md', ...DOC_DIRS.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.md')).map((f) => path.join(d, f)))];
const WORKFLOW_DIR = path.join(ROOT, '.github', 'workflows');
const OUR_ACTION = 'hebda-dev/mydevil-deploy';
const USES_RE = /uses:\s*([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)@(\S+)(?:\s+#\s*(v[0-9.]+))?/g;

function pins(file) {
  const text = fs.readFileSync(file, 'utf8');
  return [...text.matchAll(USES_RE)].map(([, action, ref, version]) => ({ action, ref, version, file }));
}

const workflowPins = fs
  .readdirSync(WORKFLOW_DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .flatMap((f) => pins(path.join(WORKFLOW_DIR, f)));
const readmePins = READMES.flatMap((f) => pins(path.join(ROOT, f)));

test('workflows pin every third-party action to a full commit SHA with a version comment', () => {
  assert.ok(workflowPins.length > 0);
  for (const p of workflowPins) {
    assert.match(p.ref, /^[0-9a-f]{40}$/, `${path.basename(p.file)}: ${p.action}@${p.ref} is not a commit SHA`);
    assert.ok(p.version, `${path.basename(p.file)}: ${p.action} has no "# vX.Y.Z" comment`);
  }
  // One version per action across all workflows.
  const byAction = new Map();
  for (const p of workflowPins) {
    const prev = byAction.get(p.action);
    assert.ok(!prev || prev.ref === p.ref, `${p.action} is pinned to different SHAs in the workflows`);
    byAction.set(p.action, p);
  }
});

test('README examples use the same pins as the workflows', () => {
  const byAction = new Map(workflowPins.map((p) => [p.action, p]));
  const examples = readmePins.filter((p) => p.action !== OUR_ACTION);
  assert.ok(examples.length > 0, 'no pinned actions found in the READMEs');
  for (const p of examples) {
    const where = `${p.file.replace(`${ROOT}/`, '')}: ${p.action}@${p.ref}`;
    assert.match(p.ref, /^[0-9a-f]{40}$/, `${where} is not pinned to a commit SHA`);
    const wf = byAction.get(p.action);
    assert.ok(wf, `${where} is not used in any workflow, so Dependabot cannot keep it current`);
    assert.equal(p.ref, wf.ref, `${where} differs from the workflows (${wf.ref} ${wf.version}); update the README`);
    assert.equal(p.version, wf.version, `${where} has version comment ${p.version}, workflows say ${wf.version}`);
  }
});

test('README references to this action use a placeholder or a commit SHA, never a tag', () => {
  for (const p of readmePins.filter((x) => x.action === OUR_ACTION)) {
    assert.match(p.ref, /^(<full-commit-sha>|[0-9a-f]{40})$/, `${p.file}: ${OUR_ACTION}@${p.ref}`);
  }
});
