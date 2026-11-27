// action.yml is read by the runner, not by our code, so no other test would notice a YAML error in it:
// every workflow using the action would fail with "Failed to load …/action.yml". Without a YAML parser
// (zero dependencies), this checks the subset of YAML the file uses: quoted scalars on one line,
// `key: |` blocks, and an input section where every input has a description.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FILE = path.join(import.meta.dirname, '..', 'action.yml');
const lines = fs.readFileSync(FILE, 'utf8').split('\n');

test('action.yml: quoted values are closed and inner quotes are escaped', () => {
  for (const [i, line] of lines.entries()) {
    const m = line.match(/^\s*[a-z_]+:\s+(['"])(.*)$/i);
    if (!m) continue;
    const [, q, rest] = m;
    const where = `action.yml:${i + 1}`;
    assert.ok(rest.trimEnd().endsWith(q), `${where}: quoted value must end on the same line`);
    const inner = rest.trimEnd().slice(0, -1);
    if (q === "'") {
      // In a single-quoted scalar a ' is written as ''.
      assert.doesNotMatch(inner.replace(/''/g, ''), /'/, `${where}: write ' as '' inside a single-quoted value`);
    } else {
      assert.doesNotMatch(inner.replace(/\\./g, ''), /"/, `${where}: escape " inside a double-quoted value`);
    }
  }
});

test('action.yml: every input has a description, runs node24 with main and post', () => {
  const text = lines.join('\n');
  const inputs = text.slice(text.indexOf('\ninputs:\n'), text.indexOf('\noutputs:\n'));
  const names = [...inputs.matchAll(/^ {2}([a-z_]+):$/gm)].map((m) => m[1]);
  assert.ok(names.length > 10, 'inputs found');
  for (const name of names) {
    const block = inputs.slice(inputs.indexOf(`\n  ${name}:\n`) + 1).split(/\n {2}[a-z_]+:\n/)[0];
    assert.match(block, /^ {4}description: \S/m, `input ${name} has no description`);
  }
  assert.match(text, /^runs:\n {2}using: 'node24'\n {2}main: 'src\/main\.js'\n {2}post: 'src\/post\.js'/m);
});
