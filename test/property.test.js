// Seeded property tests, without dependencies (M4 security review, plan §15.1): random and often hostile strings
// go into every validator and every builder of a script that runs on the server. Each must either throw an
// MddError with a code from the catalog, or return a value inside its safe alphabet; every script it builds must
// be one single-quoted `sh -c` argument that POSIX sh parses (`sh -n`).
//
// The seed is in the test names; MDD_PROPERTY_SEED=<seed> npm test repeats a run exactly.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODES, MddError } from '../src/errors.js';
import { HOSTNAME_RE, validateDomain, validateExcludes, validateTarget } from '../src/validate.js';
import { SAFE_REMOTE_PATH_RE, assertSafeRemotePath } from '../src/remote/sh.js';
import {
  ATOMIC_PATTERN_RE, atomicCarryOverScript, atomicPaths, atomicPreserveScript, legacyCheckScript, markFailedScript,
  releasesListScript, releasesPrepareScript, releasesSwapScript, sharedLinkScript, validateAtomicExcludes,
  validatePreserve, validateShared,
} from '../src/remote/atomic.js';
import {
  adoptScript, adoptionCheckScript, lockAcquireScript, lockForceReleaseScript, lockReleaseScript, lockStatusScript,
  markerScript,
} from '../src/remote/guard.js';
import { DB_IDENTIFIER_RE, dbBackupScript, validateBackupDir, validateDbIdentifier } from '../src/remote/db.js';
import { sharedEnvScript } from '../src/remote/init.js';
import { binariesScript, sizeScript } from '../src/remote/doctor.js';

const SEED = process.env.MDD_PROPERTY_SEED ? Number(process.env.MDD_PROPERTY_SEED) : crypto.randomInt(1, 2 ** 31 - 1);
if (!Number.isSafeInteger(SEED)) throw new Error(`MDD_PROPERTY_SEED must be an integer, not "${process.env.MDD_PROPERTY_SEED}"`);
const RUNS = 2000;

/** mulberry32: small, fast and good enough to spread inputs; the same seed gives the same inputs. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SAFE = 'abcdefxyzABCXYZ0129._@+-';
// Shell syntax, quotes, whitespace, control characters, glob and rsync rule characters, and non-ASCII.
const HOSTILE = [...' \'"`$;|&<>(){}[]*?!~#=%\\,:^\t\n\r\0\x1b\x7f', 'ł', '€', '‮', ' '];

/** A random string: mostly safe characters, with hostile ones mixed in. */
function word(r, max = 16) {
  const n = 1 + Math.floor(r() * max);
  let s = '';
  for (let i = 0; i < n; i++) s += r() < 0.85 ? SAFE[Math.floor(r() * SAFE.length)] : HOSTILE[Math.floor(r() * HOSTILE.length)];
  return s;
}

/** A random path: segments of words, sometimes absolute, sometimes with "..", "." or a leading "-". */
function randomPath(r) {
  const parts = [];
  const n = 1 + Math.floor(r() * 4);
  for (let i = 0; i < n; i++) {
    const x = r();
    parts.push(x < 0.05 ? '..' : x < 0.08 ? '.' : x < 0.12 ? `-${word(r, 6)}` : x < 0.15 ? '' : word(r, 10));
  }
  return (r() < 0.2 ? '/' : '') + parts.join('/') + (r() < 0.2 ? '/' : '');
}

/** Either fn's value, or null when it threw an MddError with a catalog code (anything else fails the test). */
function attempt(fn, label) {
  try {
    return fn();
  } catch (e) {
    assert.ok(e instanceof MddError, `${label}: threw ${e?.constructor?.name}: ${e?.message} (seed ${SEED})`);
    assert.ok(CODES[e.code], `${label}: ${e.code} is not in the catalog (seed ${SEED})`);
    return null;
  }
}

/** The script inside `sh -c '...'`, with the checks every remote command must pass. */
function inner(command, label) {
  const m = /^sh -c '([^']*)'$/.exec(command);
  assert.ok(m, `${label}: not one single-quoted sh -c argument: ${JSON.stringify(command)} (seed ${SEED})`);
  assert.doesNotMatch(m[1], /[!\0\r\n]/, `${label}: unsafe character in ${JSON.stringify(command)} (seed ${SEED})`);
  return m[1];
}

/** Checks that POSIX sh parses every script; on an error, finds the first one that does not. */
function assertShellSyntax(scripts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-property-'));
  try {
    const parse = (list) => {
      const file = path.join(dir, 'all.sh');
      fs.writeFileSync(file, list.map(([, s]) => `(\n${s}\n)\n`).join(''));
      return spawnSync('sh', ['-n', file], { encoding: 'utf8' });
    };
    if (parse(scripts).status === 0) return;
    for (const item of scripts) {
      const r = parse([item]);
      assert.equal(r.status, 0, `${item[0]}: sh -n failed (${r.stderr.trim()}) for ${JSON.stringify(item[1])} (seed ${SEED})`);
    }
    assert.fail(`sh -n failed for the scripts together, but for none alone (seed ${SEED})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test(`property: validators accept only their safe alphabet, or throw a catalog code (seed ${SEED})`, () => {
  const r = prng(SEED);
  let accepted = 0;
  for (let i = 0; i < RUNS; i++) {
    const p = randomPath(r);
    const target = attempt(() => validateTarget(p, { allowDelete: r() < 0.5 }), `validateTarget(${JSON.stringify(p)})`);
    if (target !== null) {
      accepted++;
      assert.match(target, /\/$/);
      assert.equal(assertSafeRemotePath(target.replace(/\/+$/, '')), target.replace(/\/+$/, ''), `validateTarget(${JSON.stringify(p)}) (seed ${SEED})`);
    }
    const safe = attempt(() => assertSafeRemotePath(p), `assertSafeRemotePath(${JSON.stringify(p)})`);
    if (safe !== null) {
      assert.match(safe, SAFE_REMOTE_PATH_RE);
      assert.ok(!safe.split('/').some((s) => s === '..' || s.startsWith('-')), `assertSafeRemotePath(${JSON.stringify(p)}) (seed ${SEED})`);
    }
    for (const [name, fn] of [['validatePreserve', validatePreserve], ['validateShared', validateShared]]) {
      const out = attempt(() => fn([p]), `${name}(${JSON.stringify(p)})`);
      if (out !== null) for (const x of out) assertSafeRemotePath(x);
    }
    const w = word(r, 20);
    const ex = attempt(() => validateExcludes([w]), `validateExcludes(${JSON.stringify(w)})`);
    if (ex !== null) {
      assert.equal(ex[0], '.git', 'the always-excluded patterns come first');
      assert.doesNotMatch(w, /^[!+-]|[\0\r\n]/, `validateExcludes(${JSON.stringify(w)}) (seed ${SEED})`);
    }
    const atomicEx = attempt(() => validateAtomicExcludes([w]), `validateAtomicExcludes(${JSON.stringify(w)})`);
    if (atomicEx !== null) assert.match(w, ATOMIC_PATTERN_RE);
    const domain = attempt(() => validateDomain(`${w}.${word(r, 5)}`), 'validateDomain');
    if (domain !== null) assert.match(domain, HOSTNAME_RE);
    const id = attempt(() => validateDbIdentifier(w, 'db_name'), `validateDbIdentifier(${JSON.stringify(w)})`);
    if (id !== null) assert.match(id, DB_IDENTIFIER_RE);
    const dir = attempt(() => validateBackupDir(p), `validateBackupDir(${JSON.stringify(p)})`);
    if (dir !== null) {
      assertSafeRemotePath(dir);
      assert.ok(!dir.split('/').some((s) => s.startsWith('public_')), 'never inside a web root');
    }
  }
  assert.ok(accepted > RUNS / 20, `too few accepted targets (${accepted}) to test anything (seed ${SEED})`);
});

test(`property: remote scripts are one single-quoted sh -c argument that sh parses (seed ${SEED})`, { skip: spawnSync('sh', ['-c', 'true']).status !== 0 }, () => {
  const r = prng(SEED ^ 0x5bd1e995);
  /** @type {[string, string][]} */
  const scripts = [];
  const add = (label, build) => {
    const cmd = attempt(build, label);
    if (cmd !== null) scripts.push([label, inner(cmd, label)]);
  };
  const ids = () => `2026${String(Math.floor(r() * 1e4)).padStart(4, '0')}-${String(Math.floor(r() * 1e6)).padStart(6, '0')}-${Math.floor(r() * 0x10000).toString(16).padStart(4, '0')}`;
  for (let i = 0; i < RUNS / 2; i++) {
    const t = attempt(() => validateTarget(randomPath(r)), 'target');
    if (t === null) continue;
    const paths = attempt(() => atomicPaths(t), `atomicPaths(${t})`);
    if (paths === null) continue;
    const { live, releases } = paths;
    const next = `${releases}/${ids()}`;
    const many = () => Array.from({ length: 1 + Math.floor(r() * 3) }, () => (r() < 0.5 ? word(r, 12) : randomPath(r)));
    add('releasesPrepareScript', () => releasesPrepareScript({ releases, next, keep: 1 + Math.floor(r() * 20) }));
    add('releasesSwapScript', () => releasesSwapScript({ live, releases, next, id: ids() }));
    add('releasesListScript', () => releasesListScript({ live, releases }));
    add('legacyCheckScript', () => legacyCheckScript({ live }));
    add('markFailedScript', () => markFailedScript({ dir: live }));
    add('atomicCarryOverScript', () => atomicCarryOverScript({ live, next, excludes: validateExcludes(many()), skip: [] }));
    add('atomicPreserveScript', () => atomicPreserveScript({ live, next, preserve: validatePreserve(many()) }) ?? remoteShTrue());
    add('sharedLinkScript', () => sharedLinkScript({ live, next, shared: many() }) ?? remoteShTrue());
    add('lockAcquireScript', () => lockAcquireScript({ live, token: word(r, 32), owner: word(r, 40), since: word(r, 24) }));
    add('lockReleaseScript', () => lockReleaseScript({ live, token: word(r, 32) }));
    add('lockForceReleaseScript', () => lockForceReleaseScript({ live }));
    add('lockStatusScript', () => lockStatusScript({ live }));
    add('markerScript', () => markerScript({ dir: next, release: { id: ids(), tool: word(r, 30), commit: word(r, 40) } }));
    add('adoptionCheckScript', () => adoptionCheckScript({ live }));
    add('adoptScript', () => adoptScript({ live }));
    add('sharedEnvScript', () => sharedEnvScript({ live }));
    add('sizeScript', () => sizeScript({ dir: live }));
    add('binariesScript', () => binariesScript({ dir: randomPath(r).replace(/\/+$/, '') || '/x', names: [word(r, 8)] }));
    add('dbBackupScript', () => dbBackupScript({
      engine: r() < 0.5 ? 'mysql' : 'postgresql', host: `${word(r, 8)}.example.com`, user: word(r, 10), db: word(r, 10),
      dir: randomPath(r).replace(/^\/+|\/+$/g, '') || 'b', keep: 1 + Math.floor(r() * 30), timestamp: '20261202-120000000Z',
    }).script);
  }
  assert.ok(scripts.length > RUNS / 2, `too few scripts built (${scripts.length}) to test anything (seed ${SEED})`);
  assertShellSyntax(scripts);
});

/** A builder that returns null has nothing to run; stands in for it so the count stays simple. */
function remoteShTrue() {
  return "sh -c 'true'";
}
