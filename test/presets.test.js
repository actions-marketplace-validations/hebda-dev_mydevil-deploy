// Presets (src/presets/): frozen versions pinned by test/fixtures/presets.lock, settings that the registry knows,
// detection on the mini-apps in test/fixtures/apps, and the preset layer of the config file. Deployments with
// each preset run in test/e2e.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PRESETS, presetId, findPreset, canonicalPreset, detectPresets } from '../src/presets/index.js';
import { CONFIG_KEYS, SETTINGS } from '../src/settings.js';
import { facts, expandPlaceholders } from '../src/runtime.js';
import { resolveSettings, describeSettings } from '../src/config.js';
import { configSchema } from '../src/schema.js';

const ROOT = path.join(import.meta.dirname, '..');
const APPS = path.join(ROOT, 'test', 'fixtures', 'apps');

function withFile(data, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preset-'));
  try {
    const file = path.join(dir, 'mydevil-deploy.json');
    fs.writeFileSync(file, JSON.stringify(data));
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('presets.lock: a published preset version never changes (M3-D5)', () => {
  const lock = new Map(
    fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'presets.lock'), 'utf8')
      .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ')),
  );
  for (const p of PRESETS) {
    const hash = crypto.createHash('sha256').update(canonicalPreset(p)).digest('hex');
    assert.ok(lock.has(presetId(p)), `${presetId(p)} is new: add "${presetId(p)} ${hash}" to test/fixtures/presets.lock`);
    assert.equal(hash, lock.get(presetId(p)), `${presetId(p)} changed after it was published: make it ${p.name}@${p.version + 1} instead`);
  }
  // A published version is never removed either: config files name it.
  for (const id of lock.keys()) assert.ok(PRESETS.some((p) => presetId(p) === id), `${id} is in presets.lock but no longer exists`);
});

test('presets: frozen data made of registry settings, known runtimes and placeholders', () => {
  assert.equal(new Set(PRESETS.map(presetId)).size, PRESETS.length);
  const types = Object.fromEntries(SETTINGS.map((s) => [s.name, s.type]));
  for (const p of PRESETS) {
    const id = presetId(p);
    assert.match(id, /^[a-z][a-z0-9-]*@[1-9]\d*$/);
    assert.ok(Object.isFrozen(p) && Object.isFrozen(p.settings) && Object.isFrozen(p.runtime), `${id} is frozen`);
    assert.ok(['php', 'nodejs', 'python'].includes(p.site_type), `${id}: site_type ${p.site_type}`);
    for (const [key, value] of Object.entries(p.settings)) {
      assert.ok(CONFIG_KEYS.has(key), `${id}: ${key} is not a config setting`);
      assert.equal(Array.isArray(value), types[key] === 'list', `${id}: ${key} has the wrong type`);
      if (Array.isArray(value)) assert.ok(Object.isFrozen(value), `${id}: ${key} is frozen`);
    }
    for (const [name, v] of Object.entries(p.runtime)) assert.ok(facts().runtimes[name]?.versions.includes(v), `${id}: ${name} ${v}`);
    // Every command expands with the preset's own runtime.
    for (const key of ['prepare_command', 'migrate_command', 'after_activate_command']) {
      if (typeof p.settings[key] === 'string') expandPlaceholders(p.settings[key], p.runtime, `${id} ${key}`);
    }
    assert.ok(p.notes.en && p.notes.pl, `${id}: notes in both languages`);
  }
});

test('findPreset: name@version only; a bare name or a typo gets a hint', () => {
  assert.equal(findPreset(undefined, 'f'), null);
  assert.equal(presetId(/** @type {any} */ (findPreset('node@1', 'f'))), 'node@1');
  for (const [raw, msg] of [
    ['node', /MDD-132: preset in f needs a version: "node@1"/],
    ['node@9', /MDD-132: No preset node@9 \(f\); the newest node preset is node@1/],
    ['nodee@1', /MDD-132: Unknown preset in f: nodee@1 \(did you mean node@1\?\); presets: static@1, php@1, node@1, laravel@1, wordpress@1/],
    [1, /MDD-132: preset in f must be a string/],
  ]) {
    assert.throws(() => findPreset(raw, 'f'), msg, String(raw));
  }
});

test('detectPresets: each mini-app is recognised as its own preset only', () => {
  // A specific preset (laravel, wordpress…) hides the generic ones (php, static, node) that also match.
  for (const name of ['static', 'php', 'node', 'laravel', 'wordpress', 'wordpress-theme', 'wordpress-plugin', 'django']) {
    assert.deepEqual(detectPresets(path.join(APPS, name)), [`${name}@1`], name);
  }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'preset-empty-'));
  try {
    assert.deepEqual(detectPresets(empty), []);
    fs.writeFileSync(path.join(empty, 'package.json'), '{ not json');
    assert.deepEqual(detectPresets(empty), []);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('resolveSettings: the preset sits between the defaults and the file; its runtime under the file\'s', () => {
  withFile({ preset: 'php@1', runtime: { php: '8.3' }, exclude: ['.github/'], environments: { production: { domain: 'example.com' } } }, (f) => {
    const r = resolveSettings({ file: f });
    assert.equal(presetId(/** @type {any} */ (r.preset)), 'php@1');
    assert.deepEqual(r.runtime, { php: '8.3' });
    assert.equal(r.values.prepare_command,
      'if test -f composer.json; then /usr/local/bin/php83 /usr/local/bin/composer install --no-dev --optimize-autoloader --no-interaction; fi');
    assert.equal(r.origins.prepare_command, 'preset php@1');
    assert.deepEqual(r.values.exclude, ['.github/']);
    assert.equal(r.origins.exclude, 'file');
    assert.deepEqual(describeSettings(r).prepare_command.origin, 'preset php@1');
    // A flag still wins over the preset, and its placeholders use the preset's runtime too.
    const flag = resolveSettings({ file: f, flags: { prepare_command: '{php} -v' } });
    assert.equal(flag.values.prepare_command, '/usr/local/bin/php83 -v');
  });
  withFile({ preset: 'node@1' }, (f) => {
    const r = resolveSettings({ file: f });
    assert.deepEqual(r.runtime, { node: '24' });
    assert.equal(r.values.prepare_command, '/usr/local/bin/npm24 ci --omit=dev');
  });
  withFile({ preset: 'node' }, (f) => assert.throws(() => resolveSettings({ file: f }), /MDD-132: preset in .* needs a version: "node@1"/));
  // A theme or plugin preset needs the user's target: the website's default would be the web root.
  withFile({ preset: 'wordpress-theme@1', domain: 'example.com' }, (f) => {
    assert.throws(() => resolveSettings({ file: f }),
      /MDD-132: preset wordpress-theme@1 needs target like domains\/example\.com\/public_html\/wp-content\/themes\/<name>$/);
    assert.throws(() => resolveSettings({ file: f, flags: { target: 'domains/example.com/public_html' } }),
      /MDD-132: preset wordpress-theme@1 needs target like .*, not "domains\/example\.com\/public_html"/);
    const r = resolveSettings({ file: f, flags: { target: 'domains/example.com/public_html/wp-content/themes/my-theme/' } });
    assert.equal(r.values.strategy, 'sync');
  });
  withFile({ preset: 'wordpress-plugin@1', target: 'domains/example.com/public_html/wp-content/themes/x' }, (f) =>
    assert.throws(() => resolveSettings({ file: f }), /MDD-132: preset wordpress-plugin@1 needs target like .*plugins\/<name>/));
  withFile({ environments: { prod: { preset: 'node@1' } } }, (f) =>
    assert.throws(() => resolveSettings({ file: f }), /MDD-115: preset can only be set at the top level/));
});

test('schema: preset is one of the published versions', () => {
  assert.deepEqual(configSchema().properties.preset.enum, PRESETS.map(presetId));
});

test('docs: the table of every preset matches its data (en, pl)', () => {
  const code = (v) => `\`${v}\``;
  for (const [rel, typeLabel] of [['docs/presets.md', 'website type'], ['docs/pl/presets.md', 'typ strony']]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const p of PRESETS) {
      // A section may cover several presets with the same settings (wordpress-theme@1 and wordpress-plugin@1).
      const section = text.split(/^## /m).find((s) => s.split('\n')[0].includes(code(presetId(p))));
      assert.ok(section, `${rel}: no section for ${presetId(p)}`);
      const rows = [...section.matchAll(/^\| (.+?) \| (.+) \|$/gm)].map((m) => [m[1], m[2]]).slice(1);
      const required = Object.keys(p.requires ?? {}).map(code);
      const expected = [
        `${typeLabel} = ${code(p.site_type)}`,
        ...Object.entries(p.runtime).map(([k, v]) => `${code('runtime')} = ${code(k)} ${code(v)}`),
        ...Object.entries(p.settings).map(([k, v]) => `${code(k)} = ${Array.isArray(v) ? v.map(code).join(', ') : code(v)}`),
      ];
      assert.deepEqual(rows.filter(([k]) => !required.includes(k)).map(([k, v]) => `${k} = ${v}`), expected, `${rel}: ${presetId(p)}`);
      // A required setting has its row, and the section shows this preset's example of it.
      for (const [k, { example }] of Object.entries(p.requires ?? {})) {
        assert.ok(rows.some(([key]) => key === code(k)), `${rel}: ${presetId(p)} has no row for ${k}`);
        const localized = rel.includes('/pl/') ? example.replace('<name>', '<nazwa>') : example;
        assert.ok(section.includes(code(localized)), `${rel}: ${presetId(p)} does not show ${localized}`);
      }
    }
  }
});

test('docs: the passenger_wsgi.py of django@1 is the one in the mini-app (en, pl)', () => {
  const file = fs.readFileSync(path.join(APPS, 'django', 'passenger_wsgi.py'), 'utf8').replace(/^# The directory.*\n/m, '');
  for (const rel of ['docs/presets.md', 'docs/pl/presets.md']) {
    const block = /```python\n([\s\S]*?)```/.exec(fs.readFileSync(path.join(ROOT, rel), 'utf8'))?.[1];
    assert.equal(block, file, rel);
  }
});
