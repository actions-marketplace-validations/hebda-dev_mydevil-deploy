import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as scan from './integration/log-scan.js';

const VERIFY = path.join(import.meta.dirname, 'integration', 'verify-logs.js');

// A fake private key: armor + base64 lines.
const KEY_LINES = [crypto.randomBytes(52).toString('base64'), crypto.randomBytes(52).toString('base64'), crypto.randomBytes(20).toString('base64')];
const KEY_HASHES = KEY_LINES.map(scan.sha256);
const TS = '2026-11-29T15:30:00.1234567Z ';

const CLEAN_LOG = [
  'Run ./',
  '  with:',
  '    ssh_private_key: ***',
  '***',
  '***',
  '::stop-commands::0123456789abcdef',
  '>f+++++++++ ::warning title=IT_INJECTED_7f3a::file-name',
  '::warning title=IT_INJECTED_7f3a::remote-output',
  'IT_CANARY_REMOTE_OK',
]
  .map((l) => TS + l)
  .join('\n');

test('logLines strips timestamps and BOM', () => {
  assert.deepEqual(scan.logLines(`﻿${TS}a\r\n${TS}b`), ['a', 'b']);
});

test('countKeyLeaks finds key lines anywhere in a line, ignores masked logs', () => {
  assert.equal(scan.countKeyLeaks(CLEAN_LOG, KEY_HASHES), 0);
  assert.equal(scan.countKeyLeaks(`${TS}    ssh_private_key: ${KEY_LINES[0]}`, KEY_HASHES), 1);
  assert.equal(scan.countKeyLeaks(`${TS}x "${KEY_LINES[1]}",${KEY_LINES[2]}`, KEY_HASHES), 2);
  assert.throws(() => scan.countKeyLeaks(CLEAN_LOG, []));
});

test('countKeyArmor and hasLine', () => {
  assert.equal(scan.countKeyArmor(CLEAN_LOG), 0);
  assert.equal(scan.countKeyArmor(`${TS}  -----BEGIN OPENSSH PRIVATE KEY-----`), 1);
  assert.ok(scan.hasLine(CLEAN_LOG, 'IT_CANARY_REMOTE_OK'));
  assert.ok(scan.hasLine(CLEAN_LOG, '::warning title=IT_INJECTED_7f3a::remote-output'));
  assert.ok(!scan.hasLine(CLEAN_LOG, 'IT_CANARY'));
});

// ---------------------------------------------------------------------------
// verify-logs.js against a fake GitHub API (+ a separate fake blob storage host)
// ---------------------------------------------------------------------------

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function runVerify({ log, annotations = [] }) {
  const seen = { blobAuth: null, apiAuth: [] };
  const blob = await listen((req, res) => {
    seen.blobAuth = req.headers.authorization || null;
    res.end(log);
  });
  const blobUrl = `http://127.0.0.1:${blob.address().port}/log.txt`;
  const api = await listen((req, res) => {
    seen.apiAuth.push(req.headers.authorization);
    const json = (o) => res.setHeader('content-type', 'application/json').end(JSON.stringify(o));
    if (req.url.startsWith('/repos/o/r/actions/runs/1/attempts/1/jobs')) {
      return json({ jobs: [{ id: 42, name: 'integration', status: 'completed', check_run_url: 'https://api.github.com/repos/o/r/check-runs/42' }] });
    }
    if (req.url === '/repos/o/r/actions/jobs/42/logs') {
      res.writeHead(302, { location: blobUrl });
      return res.end();
    }
    if (req.url.startsWith('/repos/o/r/check-runs/42/annotations')) return json(annotations);
    res.writeHead(404).end();
  });
  try {
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [VERIFY], {
        env: {
          PATH: process.env.PATH,
          GITHUB_API_URL: `http://127.0.0.1:${api.address().port}`,
          GITHUB_TOKEN: 'test-token',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_RUN_ID: '1',
          GITHUB_RUN_ATTEMPT: '1',
          IT_JOB_NAME: 'integration',
          IT_KEY_HASHES: KEY_HASHES.join(' '),
          IT_CANARY: 'IT_CANARY_REMOTE_OK',
          IT_INJECTED_MARKER: 'IT_INJECTED_7f3a',
          IT_INJECTED_LINE: '::warning title=IT_INJECTED_7f3a::remote-output',
        },
      });
      let out = '';
      child.stdout.on('data', (b) => (out += b));
      child.stderr.on('data', (b) => (out += b));
      child.on('close', (status) => resolve({ status, out }));
    });
    return { ...result, seen };
  } finally {
    api.close();
    blob.close();
  }
}

test('verify-logs passes a clean log and never sends the token to blob storage', async () => {
  const r = await runVerify({ log: CLEAN_LOG });
  assert.equal(r.status, 0, r.out);
  assert.equal((r.out.match(/^PASS /gm) || []).length, 5);
  assert.equal(r.seen.blobAuth, null, 'token leaked to the blob host');
  assert.ok(r.seen.apiAuth.every((a) => a === 'Bearer test-token'));
});

test('verify-logs fails on a leaked key line without printing it', async () => {
  const r = await runVerify({ log: `${CLEAN_LOG}\n${TS}${KEY_LINES[1]}` });
  assert.equal(r.status, 1);
  assert.match(r.out, /FAIL {2}no private key line in the log/);
  assert.ok(!r.out.includes(KEY_LINES[1]), 'the leaked line must not be echoed');
});

test('verify-logs fails when the injected command became an annotation', async () => {
  const r = await runVerify({ log: CLEAN_LOG, annotations: [{ title: 'IT_INJECTED_7f3a', message: 'remote-output' }] });
  assert.equal(r.status, 1);
  assert.match(r.out, /FAIL {2}injected workflow command was not executed/);
});

test('verify-logs fails when the log is not the expected one (vacuous test guard)', async () => {
  const r = await runVerify({ log: `${TS}something else` });
  assert.equal(r.status, 1);
  assert.match(r.out, /FAIL {2}log was downloaded and is the right one/);
  assert.match(r.out, /FAIL {2}injected workflow command reached the log/);
});
