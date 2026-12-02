// The community files: issue forms that ask for what a report needs and keep secrets out, blank issues off, security
// reports routed to private reporting, and links in CONTRIBUTING.md that resolve.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const FORMS = ['bug.yml', 'feedback.yml', 'preset.yml'];

test('issue forms: a name, a description, a body; the bug form asks for the version and doctor --json, without secrets', () => {
  for (const f of FORMS) {
    const text = read(`.github/ISSUE_TEMPLATE/${f}`);
    assert.match(text, /^name: \S/m, f);
    assert.match(text, /^description: \S/m, f);
    assert.match(text, /^body:$/m, f);
    assert.doesNotMatch(text, /\t/, `${f}: tabs are not valid in YAML`);
  }
  const bug = read('.github/ISSUE_TEMPLATE/bug.yml');
  assert.match(bug, /id: version[\s\S]*?required: true/);
  assert.match(bug, /doctor --json/);
  assert.match(bug, /Never paste a private key/);
  assert.match(bug, /my login, server and domains are replaced\.\n\s+required: true/);
});

test('issue config: no blank issues; security reports go to private reporting', () => {
  const config = read('.github/ISSUE_TEMPLATE/config.yml');
  assert.match(config, /^blank_issues_enabled: false$/m);
  assert.match(config, /url: https:\/\/github\.com\/hebda-dev\/mydevil-deploy\/security\/advisories\/new/);
});

test('CONTRIBUTING.md and the PR template: relative links resolve, the feedback form exists', () => {
  const text = read('CONTRIBUTING.md');
  for (const [, link] of text.matchAll(/\]\(((?!https?:)[^)#]+)(?:#[^)]*)?\)/g)) {
    assert.ok(fs.existsSync(path.join(ROOT, link)), `CONTRIBUTING.md: ${link}`);
  }
  for (const [, form] of text.matchAll(/template=([a-z-]+\.yml)/g)) {
    assert.ok(FORMS.includes(form), `CONTRIBUTING.md links to a missing form: ${form}`);
  }
  assert.match(read('.github/pull_request_template.md'), /English \*\*and\*\* Polish/);
});
