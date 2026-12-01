// source_git (src/git.js): the export of the last commit, with a real git and an injectable runner. End to end
// in test/e2e.test.js and test/cli.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportGitSource } from '../src/git.js';
import { runProcess } from '../src/ssh.js';

const hasGit = spawnSync('git', ['--version']).status === 0;
const run = (cmd, args, opts) => runProcess(cmd, args, opts);

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-'));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  return { root, git };
}

test('exportGitSource: a repository without a commit is refused', { skip: !hasGit }, async () => {
  const { root } = repo();
  try {
    await assert.rejects(exportGitSource({ sourceDir: `${root}/`, run, tmpBase: root }), /MDD-206: source_git: the repository has no commit yet/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('exportGitSource: the whole repository, a subdirectory, and one that is all export-ignored', { skip: !hasGit }, async () => {
  const { root, git } = repo();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-tmp-'));
  try {
    fs.mkdirSync(path.join(root, 'site', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'site', 'index.html'), 'hello');
    fs.writeFileSync(path.join(root, 'site', 'assets', 'a.css'), 'a');
    fs.writeFileSync(path.join(root, 'docs', 'x.md'), 'x');
    fs.writeFileSync(path.join(root, '.gitattributes'), 'docs export-ignore\n');
    git('add', '.');
    git('commit', '-q', '-m', 'c');

    const all = await exportGitSource({ sourceDir: root, run, tmpBase: tmp });
    assert.equal(all.commit, git('rev-parse', 'HEAD'));
    assert.deepEqual(all.changes, []);
    assert.deepEqual(fs.readdirSync(all.sourceDir).sort(), ['.gitattributes', 'site']);
    assert.equal((fs.statSync(all.dir).mode & 0o777).toString(8), '700');
    assert.ok(all.dir.startsWith(tmp));

    const sub = await exportGitSource({ sourceDir: path.join(root, 'site') + path.sep, run, tmpBase: tmp });
    assert.equal(fs.readFileSync(path.join(sub.sourceDir, 'assets', 'a.css'), 'utf8'), 'a');
    assert.ok(sub.sourceDir.endsWith(`${path.sep}tree${path.sep}site${path.sep}`));

    const ignored = await exportGitSource({ sourceDir: path.join(root, 'docs'), run, tmpBase: tmp });
    assert.deepEqual(fs.readdirSync(ignored.sourceDir), [], 'an all-ignored source exports as an empty directory');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('exportGitSource: a failure while unpacking removes the temporary directory', { skip: !hasGit }, async () => {
  const { root, git } = repo();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'git-tmp-'));
  try {
    fs.writeFileSync(path.join(root, 'a'), 'a');
    git('add', '.');
    git('commit', '-q', '-m', 'c');
    const failingTar = (cmd, args, opts) => (cmd === 'tar' ? Promise.reject(new Error('tar exited with 2')) : run(cmd, args, opts));
    await assert.rejects(exportGitSource({ sourceDir: root, run: failingTar, tmpBase: tmp }), /MDD-206: source_git: unpacking the archive failed \(tar exited with 2\)/);
    assert.deepEqual(fs.readdirSync(tmp), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
