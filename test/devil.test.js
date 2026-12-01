// Parsing MyDevil's `devil www list` (src/remote/devil.js) on anonymized samples of the real output.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseWwwList, findSite, defaultTarget } from '../src/remote/devil.js';

const sample = (name) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', `devil-www-list-${name}.txt`), 'utf8');

test('parseWwwList: php, nodejs and proxy sites; colours are ignored', () => {
  const sites = parseWwwList(`\x1b[1m${sample('sites')}\x1b[0m`);
  assert.deepEqual(sites, [
    { domain: 'example.com', type: 'nodejs', location: '/usr/home/login/domains/example.com' },
    { domain: 'login.usermd.net', type: 'php', location: '/usr/home/login/domains/login.usermd.net' },
    { domain: 'api.example.com', type: 'proxy', location: 'http://127.0.0.1:30988' },
  ]);
  assert.deepEqual(parseWwwList(sample('empty')), []);
});

test('parseWwwList: an unknown layout is an error, not a guess', () => {
  for (const text of ['', 'Domain name  Type  Directory\n\nexample.com php /x', `${sample('empty')}example.com php\n`, `${sample('empty')}not_a_domain php /x\n`]) {
    assert.throws(() => parseWwwList(text), /MDD-404/, JSON.stringify(text));
  }
});

test('findSite and defaultTarget', () => {
  const sites = parseWwwList(sample('sites'));
  assert.equal(defaultTarget(findSite(sites, 'example.com')), 'domains/example.com/public_nodejs/');
  assert.equal(defaultTarget(findSite(sites, 'login.usermd.net')), 'domains/login.usermd.net/public_html/');
  assert.throws(() => defaultTarget(findSite(sites, 'api.example.com')), /MDD-405: .*"proxy" website.*set target/);
  assert.throws(() => findSite(sites, 'missing.example.com'), /MDD-405: No website missing\.example\.com/);
});
