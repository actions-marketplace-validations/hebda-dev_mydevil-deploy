// @ts-check
// source_git (decision M2-D7): upload the committed state of the source directory instead of the files on disk.
// `git archive HEAD` writes the commit's files (export-ignore in .gitattributes applies) into a fresh private
// temporary directory, which the caller uploads and then removes. Programs run without a shell, like ssh/rsync.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MddError, detailOf } from './errors.js';

/**
 * @typedef {(cmd: string, args: string[], opts?: { capture?: boolean }) => Promise<string>} Run
 * @typedef {{ dir: string, sourceDir: string, commit: string, changes: string[] }} GitExport
 */

/**
 * Exports the committed state of `sourceDir` (HEAD) into a new 0700 temporary directory.
 *
 * Tracked files changed since HEAD stop it (they would silently not be uploaded), unless `allowDirty`; untracked
 * files never do, since they are not part of a commit anyway.
 *
 * @param {{ sourceDir: string, run: Run, allowDirty?: boolean, tmpBase?: string }} opts `tmpBase`: where the
 *   temporary directory goes (the action uses RUNNER_TEMP, which the runner empties after the job)
 * @returns {Promise<GitExport>} `dir` to remove afterwards, `sourceDir` to upload (with a trailing separator),
 *   the commit, and the uncommitted changes that were left out (with `allowDirty`)
 */
async function exportGitSource({ sourceDir, run, allowDirty = false, tmpBase = os.tmpdir() }) {
  /** @param {string[]} args @param {string} what */
  const git = async (args, what) => {
    try {
      // trimEnd, not trim: porcelain status lines start with a space (" M file").
      return (await run('git', args, { capture: true })).trimEnd();
    } catch (e) {
      throw new MddError('MDD-206', `source_git: ${what} (${detailOf(e)})`);
    }
  };
  const src = sourceDir.replace(/[/\\]+$/, '');
  const root = await git(['-C', src, 'rev-parse', '--show-toplevel'], `${src} is not inside a git repository`);
  const commit = await git(['-C', root, 'rev-parse', '--verify', 'HEAD^{commit}'], 'the repository has no commit yet');
  // The path of the source inside the repository, with "/" separators: both sides are real paths.
  const prefix = path.relative(fs.realpathSync(root), fs.realpathSync(src)).split(path.sep).join('/');
  if (prefix.startsWith('..')) throw new MddError('MDD-206', `source_git: ${src} is outside the repository ${root}`);
  const changes = (await git(['-C', root, 'status', '--porcelain', '--untracked-files=no', '--', prefix || '.'], 'git status failed'))
    .split('\n')
    .filter(Boolean);
  if (changes.length > 0 && !allowDirty) {
    throw new MddError('MDD-206',
      `source_git uploads the last commit, but ${changes.length} tracked file${changes.length === 1 ? ' has' : 's have'} ` +
        `uncommitted changes (${changes.slice(0, 5).map((l) => l.slice(3)).join(', ')}${changes.length > 5 ? ', …' : ''}). ` +
        'Commit or stash them (the CLI\'s --allow-dirty uploads the last commit anyway).');
  }
  const dir = fs.mkdtempSync(path.join(tmpBase, 'mydevil-deploy-git-'));
  try {
    fs.chmodSync(dir, 0o700);
    const tar = path.join(dir, 'source.tar');
    const tree = path.join(dir, 'tree');
    fs.mkdirSync(tree, { mode: 0o700 });
    // The whole commit, then the source's subdirectory: a subtree archive (HEAD:<path>) would not apply the
    // export-ignore rules of the repository's root .gitattributes.
    await git(['-C', root, 'archive', '--format=tar', '-o', tar, commit, '--', prefix || '.'], 'git archive failed');
    try {
      await run('tar', ['-xf', tar, '-C', tree]);
    } catch (e) {
      throw new MddError('MDD-206', `source_git: unpacking the archive failed (${detailOf(e)})`);
    }
    fs.rmSync(tar);
    const exported = prefix ? path.join(tree, ...prefix.split('/')) : tree;
    // A source directory whose files are all export-ignored (or not committed) is not in the archive at all.
    if (!fs.existsSync(exported)) fs.mkdirSync(exported, { recursive: true });
    return { dir, sourceDir: exported + path.sep, commit, changes };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

export { exportGitSource };
