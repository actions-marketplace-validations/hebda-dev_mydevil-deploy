// Runtime code has no npm dependencies. The only devDependencies are the type checker and the Node.js
// types (decision D11), pinned exactly and locked with integrity hashes; nothing else may slip in.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));

const DEV_ALLOWED = ['@types/node', 'typescript'];
// What those two pull in: undici-types (from @types/node) and one native binary package per platform
// (optional dependencies of typescript 7).
const LOCK_ALLOWED = (name) =>
  DEV_ALLOWED.includes(name) || name === 'undici-types' || /^@typescript\/typescript-[a-z0-9-]+$/.test(name);

test('package.json: no runtime dependencies', () => {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies']) {
    assert.equal(Object.keys(pkg[field] ?? {}).length, 0, `"${field}" must be empty`);
  }
});

test('package.json: devDependencies are only typescript and @types/node, pinned exactly', () => {
  assert.deepEqual(Object.keys(pkg.devDependencies ?? {}).sort(), DEV_ALLOWED);
  for (const [name, version] of Object.entries(pkg.devDependencies)) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} must be pinned to an exact version, not "${version}"`);
  }
  // Type checks run against the oldest supported Node.js line, so newer APIs are type errors.
  const minNode = /^>=(\d+)\./.exec(pkg.engines.node)?.[1];
  assert.equal(pkg.devDependencies['@types/node'].split('.')[0], minNode, '@types/node must match engines.node');
});

test('package-lock.json: only the allowed packages, each from the npm registry with an integrity hash', () => {
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies, 'lockfile is out of date: run npm install');
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === '') continue;
    const name = key.replace(/^node_modules\//, '');
    assert.ok(key.startsWith('node_modules/') && !name.includes('node_modules/'), `unexpected lockfile entry: ${key}`);
    assert.ok(LOCK_ALLOWED(name), `package not allowed by D11: ${name}`);
    assert.equal(entry.dev, true, `${name} must be a dev dependency`);
    assert.ok(entry.resolved.startsWith('https://registry.npmjs.org/'), `${name} is not from the npm registry`);
    assert.match(entry.integrity, /^sha512-/, `${name} has no sha512 integrity hash`);
    assert.ok(!entry.hasInstallScript, `${name} has an install script`);
  }
});

test('.npmrc: install scripts are disabled', () => {
  const npmrc = fs.readFileSync(path.join(ROOT, '.npmrc'), 'utf8');
  assert.match(npmrc, /^ignore-scripts=true$/m);
});
