// readConfig (src/deploy.js): defaults that depend on other settings.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/deploy.js';

const get = (values) => ({
  str: (name, { required = false } = {}) => {
    const v = values[name] ?? '';
    if (required && !v) throw new Error(`missing ${name}`);
    return v;
  },
  bool: (name) => values[name] === 'true',
  list: () => null,
});
const base = { host: 's1.mydevil.net', username: 'login' };

test('domain: health check at https://<domain>/ unless health_url is set or off; target set later', () => {
  const cfg = readConfig(get({ ...base, domain: 'Example.com' }));
  assert.equal(cfg.domain, 'example.com');
  assert.equal(cfg.healthUrl, 'https://example.com/');
  assert.equal(cfg.target, '', 'the target comes from the website in preflight');
  assert.equal(cfg.restart, 'auto');
  assert.equal(readConfig(get({ ...base, domain: 'example.com', health_url: 'OFF' })).healthUrl, '');
  assert.equal(readConfig(get({ ...base, domain: 'example.com', health_url: 'http://example.com/up' })).healthUrl, 'http://example.com/up');
  assert.equal(readConfig(get({ ...base, target: 'domains/example.com/public_html' })).healthUrl, '', 'no domain, no default');
});

test('target or domain is required; restart: true needs domain; restart has three values', () => {
  assert.throws(() => readConfig(get(base)), /MDD-101: Missing required setting: target \(or domain/);
  assert.throws(() => readConfig(get({ ...base, target: 'domains/x.pl/public_html', restart: 'true' })), /MDD-124: restart: true needs domain/);
  assert.throws(() => readConfig(get({ ...base, domain: 'x.pl', restart: 'yes' })), /MDD-124: restart must be auto, true or false/);
});
