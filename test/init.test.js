// `mydevil-deploy init`: the wizard is driven through piped stdin, one answer per line.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { domainFromTarget } from '../src/init.js';

const CLI = path.join(import.meta.dirname, '..', 'bin', 'mydevil-deploy.js');

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'init-'));
  fs.mkdirSync(path.join(dir, 'dist'));
  return dir;
}

function init(cwd, answers, args = []) {
  return spawnSync(process.execPath, [CLI, 'init', ...args], {
    cwd,
    input: answers.map((a) => `${a}\n`).join(''),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: cwd },
  });
}

const readCfg = (dir, f = 'mydevil-deploy.json') => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

test('init: atomic Node.js app, defaults accepted with Enter, only non-defaults written', () => {
  const dir = project();
  const r = init(dir, [
    's1.mydevil.net', '', 'login', 'dist', // host, port, username, source
    'y', '', '.env', // atomic, exclude, preserve
    'domains/example.com/public_nodejs', 'npm ci --omit=dev', '', // target, prepare, migrate
    '', '', 'https://example.com/', // after_activate, domain (default from target), health
  ]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readCfg(dir), {
    host: 's1.mydevil.net',
    username: 'login',
    source: 'dist',
    preserve: ['.env'],
    target: 'domains/example.com/public_nodejs',
    prepare_command: 'npm ci --omit=dev',
    domain: 'example.com',
    health_url: 'https://example.com/',
  });
  assert.match(r.stdout, /Atomic deployment\? \(strategy: atomic\)\n  The default: uploads a new release into <target>\.releases/);
  assert.match(r.stdout, /mydevil-deploy --config mydevil-deploy\.json --dry-run/);
});

test('init: invalid answers are explained and asked again', () => {
  const dir = project();
  const r = init(dir, [
    'not a host', 's1.mydevil.net', '99999', '2222', 'login', '../', '.',
    'n', 'y', // atomic, delete
    '!.git', 'node_modules/, .env', // exclude
    'domains', 'domains/example.com/public_html', // target: too shallow for delete, then fine
    '', '', '', '', '', // prepare, migrate, after_activate, domain (from target), health
  ]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /! Invalid host: not a host/);
  assert.match(r.stdout, /! Invalid port: 99999/);
  assert.match(r.stdout, /! Source directory must be inside the current directory/);
  assert.match(r.stdout, /! exclude patterns must not start with/);
  assert.match(r.stdout, /! Refusing delete=true for a too shallow path/);
  assert.deepEqual(readCfg(dir), {
    host: 's1.mydevil.net',
    port: '2222',
    username: 'login',
    strategy: 'sync',
    delete: true,
    exclude: ['node_modules/', '.env'],
    target: 'domains/example.com/public_html',
    domain: 'example.com',
  });
});

test('init: atomic commands must not cd into the live directory; database backup questions', () => {
  const dir = project();
  const r = init(dir, [
    's1.mydevil.net', '', 'login', '',
    'y', '-', '', // atomic, no excludes, no preserve
    'domains/example.com/public_nodejs',
    'cd domains/example.com/public_nodejs && npm ci', 'npm ci', // prepare: rejected, then fine
    'npx prisma migrate deploy',
    'sqlite', 'mysql', 'mysql1.mydevil.net', 'm1234_app', '', '', '5', // db_backup … keep
    '', '-', '', // after_activate, domain: none, health
  ]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /! In atomic mode prepare_command already runs inside domains\/example\.com\/public_nodejs\.releases\/<id>/);
  assert.match(r.stdout, /! db_backup must be one of/);
  assert.deepEqual(readCfg(dir), {
    host: 's1.mydevil.net',
    username: 'login',
    exclude: [],
    target: 'domains/example.com/public_nodejs',
    prepare_command: 'npm ci',
    migrate_command: 'npx prisma migrate deploy',
    db_backup: 'mysql',
    db_host: 'mysql1.mydevil.net',
    db_name: 'm1234_app',
    db_backup_keep: '5',
  });
});

test('init: an existing file is kept unless overwriting is confirmed; --output and --force', () => {
  const dir = project();
  const file = path.join(dir, 'mydevil-deploy.json');
  fs.writeFileSync(file, '{"keep":"me"}');
  const declined = init(dir, ['n']);
  assert.equal(declined.status, 1);
  assert.match(declined.stderr, /Nothing written/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"keep":"me"}');

  const answers = ['s1.mydevil.net', '', 'login', '', 'n', 'n', '', 'domains/example.com/public_html', '', '', '', '', ''];
  const forced = init(dir, answers, ['--force']);
  assert.equal(forced.status, 0, forced.stdout + forced.stderr);
  assert.equal(readCfg(dir).target, 'domains/example.com/public_html');

  const other = init(dir, answers, ['-o', 'deploy/prod.json']);
  assert.equal(other.status, 1, 'the directory of --output must exist');
  assert.match(other.stderr, /Directory for the config file does not exist/);
  fs.mkdirSync(path.join(dir, 'deploy'));
  assert.equal(init(dir, answers, ['-o', 'deploy/prod.json']).status, 0);
  assert.equal(readCfg(dir, 'deploy/prod.json').username, 'login');
});

test('init: input ending early writes nothing', () => {
  const dir = project();
  const r = init(dir, ['s1.mydevil.net', '']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Input ended before all questions were answered/);
  assert.equal(fs.existsSync(path.join(dir, 'mydevil-deploy.json')), false);
});

test('domainFromTarget reads the domain from the MyDevil directory layout', () => {
  assert.equal(domainFromTarget('domains/example.com/public_nodejs'), 'example.com');
  assert.equal(domainFromTarget('/usr/home/login/domains/example.com/public_html/'), 'example.com');
  assert.equal(domainFromTarget('apps/x'), '');
});
