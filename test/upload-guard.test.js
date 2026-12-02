// The upload guard (src/upload-guard.js): which part of the target is public, the name rules, allow_files and
// the file list from rsync. The guard inside a deployment is checked in test/e2e.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildListArgs, checkUpload, compileAllowFiles, describe, parseFileList, publicScope } from '../src/upload-guard.js';
import { runProcess } from '../src/ssh.js';

const hasRsync = spawnSync('rsync', ['--version']).status === 0;

test('publicScope: public_html is public, an app directory only in public/, other targets not at all', () => {
  assert.equal(publicScope('domains/example.com/public_html/'), '');
  assert.equal(publicScope('domains/example.com/public_html/wp-content/themes/t'), '');
  assert.equal(publicScope('/usr/home/login/domains/example.com/public_html'), '');
  assert.equal(publicScope('domains/example.com/public_nodejs'), 'public/');
  assert.equal(publicScope('domains/example.com/public_python/'), 'public/');
  assert.equal(publicScope('domains/example.com/public_ruby/public'), '');
  assert.equal(publicScope('domains/example.com/public_nodejs/src'), null);
  assert.equal(publicScope('apps/worker'), null);
});

test('checkUpload: secrets in a public directory are blocked, elsewhere and templates only warned', () => {
  const files = [
    'index.html', '.env', 'config/.env.production', 'prod.env', '.env.example', 'cert/site.pem', 'site.key',
    'id_ed25519', 'id_ed25519.pub', '.npmrc', 'db/dump.sql.gz', 'data.sqlite3', 'old.php.bak', 'notes.txt~',
    'assets/app.js.map', 'keyboard.js', 'sql.html',
  ];
  const { blocked, warned, allowed } = checkUpload(files, { target: 'domains/example.com/public_html', allow: [] });
  assert.deepEqual(blocked.map((f) => f.path), [
    '.env', 'config/.env.production', 'prod.env', 'cert/site.pem', 'site.key', 'id_ed25519', '.npmrc',
    'db/dump.sql.gz', 'data.sqlite3', 'old.php.bak', 'notes.txt~',
  ]);
  assert.deepEqual(warned.map((f) => f.path), ['.env.example', 'assets/app.js.map']);
  assert.deepEqual(allowed, []);
  assert.equal(blocked[0].what, 'environment file');

  // Other credentials files, and any case: the web server serves .ENV as readily as .env.
  const more = checkUpload(
    ['.ENV', 'SITE.PEM', '.git-credentials', 'auth.json', 'infra/terraform.tfstate', 'infra/terraform.tfstate.backup',
      'vault.kdbx', '.dockercfg', '.ENV.EXAMPLE', 'oauth.json', 'auth.js'],
    { target: 'domains/example.com/public_html', allow: [] },
  );
  assert.deepEqual(more.blocked.map((f) => f.path), [
    '.ENV', 'SITE.PEM', '.git-credentials', 'auth.json', 'infra/terraform.tfstate', 'infra/terraform.tfstate.backup',
    'vault.kdbx', '.dockercfg',
  ]);
  assert.deepEqual(more.warned.map((f) => f.path), ['.ENV.EXAMPLE']);

  // Composer's auth.json only next to composer.json or in the source root; elsewhere the name is common (translations).
  const composer = checkUpload(
    ['api/composer.json', 'api/auth.json', 'locales/en/auth.json', 'assets/i18n/AUTH.JSON'],
    { target: 'domains/example.com/public_html', allow: [] },
  );
  assert.deepEqual(composer.blocked.map((f) => f.path), ['api/auth.json']);
  assert.deepEqual(composer.warned, []);

  // In an app directory only public/ is served: secrets elsewhere are a warning, maps outside public/ nothing.
  const app = checkUpload(['.env', 'public/.env', 'public/app.js.map', 'dist/app.js.map'], {
    target: 'domains/example.com/public_nodejs', allow: [],
  });
  assert.deepEqual(app.blocked.map((f) => f.path), ['public/.env']);
  assert.deepEqual(app.warned.map((f) => [f.path, f.public]), [['.env', false], ['public/app.js.map', true]]);
});

test('allow_files: names anywhere, paths from the source root, * and **', () => {
  const allow = compileAllowFiles(['site.key', '/certs/*.pem', 'public/**/*.map']);
  const r = checkUpload(['a/site.key', 'certs/x.pem', 'certs/sub/y.pem', 'public/js/deep/app.js.map', 'other.map'], {
    target: 'domains/example.com/public_html', allow,
  });
  assert.deepEqual(r.allowed.map((f) => f.path), ['a/site.key', 'certs/x.pem', 'public/js/deep/app.js.map']);
  assert.deepEqual(r.blocked.map((f) => f.path), ['certs/sub/y.pem']);
  assert.deepEqual(r.warned.map((f) => f.path), ['other.map']);
  // A regex character in a pattern is literal.
  assert.ok(compileAllowFiles(['a+b.(key)'])[0].test('a+b.(key)'));
  assert.ok(!compileAllowFiles(['a.key'])[0].test('abkey'));
  for (const bad of ['', '../x.pem', 'a/../b', 'x\ny', 'a\\b', 'x'.repeat(201)]) {
    assert.throws(() => compileAllowFiles([bad]), /MDD-125/, JSON.stringify(bad));
  }
});

test('describe: a file name cannot add log lines', () => {
  assert.equal(describe({ path: 'a\n::error::x.pem', what: 'key or certificate', public: true }), 'a?::error::x.pem (key or certificate)');
});

test('the file list comes from rsync with the upload\'s excludes and symlink rules', { skip: !hasRsync }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  try {
    const src = path.join(root, 'src');
    fs.mkdirSync(path.join(src, 'sub', '.git'), { recursive: true });
    fs.mkdirSync(path.join(src, 'node_modules'));
    fs.mkdirSync(path.join(root, 'empty'));
    for (const f of ['.env', 'a b.txt', 'sub/x.sql', 'sub/.git/config', 'node_modules/k.pem']) fs.writeFileSync(path.join(src, f), '');
    fs.writeFileSync(path.join(src, 'new\nline.pem'), '');
    fs.symlinkSync('../outside.key', path.join(src, 'unsafe.key'));
    fs.symlinkSync('.env', path.join(src, 'safe-link'));
    const out = await runProcess(
      'rsync',
      buildListArgs({ sourceDir: `${src}/`, excludes: ['.git', 'node_modules/'], emptyDir: path.join(root, 'empty') }),
      { capture: true },
    );
    assert.deepEqual(parseFileList(out).sort(), ['.env', 'a b.txt', 'new\\#012line.pem', 'safe-link', 'sub/x.sql']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'empty')), [], 'a dry run writes nothing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runProcess: output over the capture limit is an error, never a shortened answer', async () => {
  await assert.rejects(
    runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(5000))'], { capture: true, captureLimit: 1000 }),
    /MDD-205/,
  );
  assert.equal(await runProcess(process.execPath, ['-e', 'process.stdout.write("ok")'], { capture: true, captureLimit: 1000 }), 'ok');
});
