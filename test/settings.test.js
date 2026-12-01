// The settings registry (src/settings.js) is the single source of the deployment settings. action.yml stays a
// hand-written file (the runner reads it), so these tests make sure it, --help and the docs agree with it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS, flag, CONFIG_KEYS, SECRET_KEYS } from '../src/settings.js';

const ROOT = path.join(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The inputs of action.yml: name -> { required, default, description }, for the YAML subset the file uses. */
function actionInputs() {
  const text = read('action.yml');
  const section = text.slice(text.indexOf('\ninputs:\n') + 1, text.indexOf('\noutputs:\n')) + '\n';
  const inputs = new Map();
  for (const m of section.matchAll(/^ {2}([a-z_]+):\n((?: {4}.*\n| {6}.*\n)+)/gm)) {
    const block = m[2];
    const quoted = (key) => {
      const q = new RegExp(`^ {4}${key}: '((?:[^']|'')*)'$`, 'm').exec(block);
      return q ? q[1].replace(/''/g, "'") : undefined;
    };
    let def = quoted('default');
    const literal = /^ {4}default: \|\n((?: {6}.*\n)+)/m.exec(block);
    if (literal) def = literal[1].replace(/^ {6}/gm, '');
    inputs.set(m[1], {
      required: /^ {4}required: true$/m.test(block),
      default: def ?? '',
      description: quoted('description'),
    });
  }
  return inputs;
}

test('registry: names are unique snake_case, every setting has summaries in both languages', () => {
  const names = SETTINGS.map((s) => s.name);
  assert.equal(new Set(names).size, names.length, 'duplicate setting');
  for (const s of SETTINGS) {
    assert.match(s.name, /^[a-z]+(?:_[a-z]+)*$/);
    assert.ok(s.summary.en && s.summary.pl, `${s.name}: summary missing`);
    // Secrets are never CLI options; action-only inputs have CLI commands instead (rollback, releases).
    assert.equal(s.cli === null, Boolean(s.secret || s.actionOnly || s.cliCustom), `${s.name}: secrets, action-only inputs and settings with their own CLI option are never --<name> options, all others are`);
    assert.ok(!(s.secret && s.actionOnly), `${s.name}: secret or action-only, not both`);
  }
  assert.deepEqual([...SECRET_KEYS].sort(), ['ssh_private_key']);
  assert.ok(CONFIG_KEYS.has('known_hosts'), 'known_hosts is public: a config file may pin it (M3-D2)');
  assert.deepEqual(SETTINGS.filter((s) => s.actionOnly).map((s) => s.name), ['config', 'env', 'command', 'rollback_to']);
  for (const n of ['config', 'env', 'command', 'rollback_to']) assert.ok(!CONFIG_KEYS.has(n), `${n} must not be accepted from a config file`);
  assert.equal(CONFIG_KEYS.size + SECRET_KEYS.size + 4, SETTINGS.length, 'every setting is a config key, a secret or action-only');
});

test('action.yml: every default is empty; the registry keeps the real ones (M3-D3)', () => {
  // The runner passes an input's default as if the user had set it, which would hide the config file.
  for (const s of SETTINGS) {
    assert.equal(s.action.default, '', `${s.name}: action.yml default must be empty`);
    if (s.default) assert.match(s.action.description, /[Dd]efault/, `${s.name}: the description must name the default`);
  }
  assert.deepEqual(SETTINGS.filter((s) => s.action.required).map((s) => s.name), ['ssh_private_key']);
});

test('action.yml: the inputs are exactly the registry, with the same required flag, default and description', () => {
  const inputs = actionInputs();
  assert.deepEqual([...inputs.keys()], SETTINGS.map((s) => s.name), 'same inputs in the same order');
  for (const s of SETTINGS) {
    assert.deepEqual(inputs.get(s.name), s.action, `action.yml input ${s.name}`);
  }
});

test('--help is built from the registry and unchanged (test/fixtures/cli-help.txt)', () => {
  const help = execFileSync(process.execPath, [path.join(ROOT, 'bin/mydevil-deploy.js'), '--help'], { encoding: 'utf8' });
  assert.equal(help, read('test/fixtures/cli-help.txt'));
  for (const s of SETTINGS.filter((x) => x.cli)) {
    assert.match(help, new RegExp(`--${flag(s.name)}\\b`), `--${flag(s.name)} is missing from --help`);
  }
});

test('docs: every setting has a row in the inputs table and every CLI option a row in the CLI table (en, pl)', () => {
  for (const rel of ['docs/inputs.md', 'docs/pl/inputs.md']) {
    const text = read(rel);
    for (const s of SETTINGS) assert.match(text, new RegExp(`^\\| \`${s.name}\` +\\|`, 'm'), `${rel}: no row for ${s.name}`);
  }
  for (const rel of ['docs/cli.md', 'docs/pl/cli.md']) {
    const firstColumns = read(rel)
      .split('\n')
      .filter((l) => l.startsWith('| `--'))
      .map((l) => l.split('|')[1])
      .join(' ');
    for (const s of SETTINGS.filter((x) => x.cli)) {
      assert.ok(firstColumns.includes(`\`--${flag(s.name)}`), `${rel}: no row for --${flag(s.name)}`);
    }
  }
});
