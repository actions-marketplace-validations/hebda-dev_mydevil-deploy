// Error codes: every error shown to the user comes from src/errors.js, and every code is documented in
// docs/errors.md in both languages with the same title and fix as in the catalog.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CODES, MddError, detailOf } from '../src/errors.js';

const ROOT = path.join(import.meta.dirname, '..');
const sources = (dir) =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    return e.isDirectory() ? sources(rel) : rel.endsWith('.js') ? [rel] : [];
  });
const CODE_FILES = [...sources('src'), ...sources('bin')];

test('MddError: the message starts with the code; detailOf strips it', () => {
  const e = new MddError('MDD-103', 'Invalid host: x');
  assert.equal(e.message, 'MDD-103: Invalid host: x');
  assert.equal(e.code, 'MDD-103');
  assert.equal(detailOf(e), 'Invalid host: x');
  assert.equal(detailOf(new Error('plain')), 'plain');
  assert.throws(() => new MddError('MDD-999', 'x'), /Unknown error code/);
});

test('codes: MDD-<3 digits>, every catalog code is used, every used code is in the catalog', () => {
  const used = new Set();
  for (const rel of CODE_FILES) {
    for (const m of fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/'(MDD-\d{3})'/g)) used.add(m[1]);
  }
  for (const code of Object.keys(CODES)) {
    assert.match(code, /^MDD-\d{3}$/);
    assert.ok(used.has(code), `${code} is in the catalog but never used`);
  }
  for (const code of used) assert.ok(code in CODES, `${code} is used but not in src/errors.js`);
});

test('no plain Error for the user: src/ and bin/ throw MddError only', () => {
  for (const rel of CODE_FILES) {
    if (rel === 'src/errors.js') continue;
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /new Error\(/, `${rel}: use new MddError(code, message) instead of new Error()`);
  }
});

test('docs: every code has an entry with its title and fix in docs/errors.md (en, pl)', () => {
  for (const [lang, rel] of [['en', 'docs/errors.md'], ['pl', 'docs/pl/errors.md']]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const headings = [...text.matchAll(/^### (MDD-\d{3})$/gm)].map((m) => m[1]);
    assert.deepEqual(headings, Object.keys(CODES), `${rel}: one heading per code, in catalog order`);
    for (const [code, { title, fix }] of Object.entries(CODES)) {
      assert.ok(text.includes(`### ${code}\n\n**${title[lang]}.** ${fix[lang]}\n`), `${rel}: ${code} differs from src/errors.js`);
    }
  }
});
