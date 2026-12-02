// @ts-check
// What init finds out about a project without asking (m3-config-presets-plan.md §6, step 1): the git platform from
// the origin remote, the presets that match, the package manager, the build script and its output directory.
// Nothing is run except read-only git commands.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectPresets } from '../presets/index.js';
import { toolEnv } from './secrets.js';

/** @typedef {'github' | 'gitlab' | 'forgejo' | 'bitbucket' | 'mydevil' | 'other' | 'none'} Platform */

/** CI platforms init can write files for. */
const CI_PLATFORMS = Object.freeze(['github', 'gitlab', 'forgejo', 'bitbucket', 'none']);

/**
 * The platform of a git remote URL (https://, ssh:// or scp-like user@host:path).
 *
 * @param {string} url
 * @returns {Platform}
 */
function platformOf(url) {
  if (!url) return 'none';
  const host = (/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url) ?? /^(?:[^@/]+@)?([^/:]+):/.exec(url))?.[1]?.toLowerCase() ?? '';
  if (host === 'github.com') return 'github';
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) return 'gitlab';
  if (host === 'codeberg.org' || /(^|\.)(forgejo|gitea)\./.test(host)) return 'forgejo';
  if (host === 'bitbucket.org') return 'bitbucket';
  if (/(^|\.)mydevil\.net$/.test(host)) return 'mydevil';
  return 'other';
}

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, env: toolEnv() });
  return r.status === 0 ? r.stdout.trim() : '';
}

/**
 * @typedef {{
 *   platform: Platform, ci: string, branch: string, presets: string[],
 *   packageManager: 'npm' | 'pnpm' | 'yarn' | '', lockfile: boolean, build: boolean, buildDir: string,
 * }} Detected
 */

/**
 * @param {string} cwd
 * @returns {Detected}
 */
function detectProject(cwd) {
  const platform = platformOf(git(cwd, ['remote', 'get-url', 'origin']));
  // The branch that deploys: the remote's default, else the current one, else main.
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'origin/HEAD']).replace(/^origin\//, '') ||
    git(cwd, ['symbolic-ref', '--short', 'HEAD']) || 'main';
  const exists = (/** @type {string} */ rel) => fs.existsSync(path.join(cwd, rel));
  /** @type {any} */
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  } catch {
    // no package.json
  }
  const lock = exists('pnpm-lock.yaml') ? 'pnpm' : exists('yarn.lock') ? 'yarn' : exists('package-lock.json') ? 'npm' : '';
  const packageManager = lock || (pkg ? 'npm' : '');
  const build = Boolean(pkg) && typeof pkg?.scripts?.build === 'string';
  const presets = detectPresets(cwd);
  const name = presets[0]?.split('@')[0] ?? '';
  // Where the build writes what is uploaded: Laravel's Vite output, else a usual directory of a static build.
  const buildDir = !build ? ''
    : name === 'laravel' ? 'public/build'
      : ['dist', 'build', 'out', 'public'].find((d) => exists(d)) ?? (name === 'static' ? 'dist' : '');
  const ci = /** @type {string[]} */ (CI_PLATFORMS).includes(platform) ? platform : 'none';
  // A build job needs to know what to hand to the deploy job; without an output directory the build is left to the
  // project (e.g. in prepare_command on the server).
  return { platform, ci, branch, presets, packageManager, lockfile: Boolean(lock), build: build && buildDir !== '', buildDir };
}

export { CI_PLATFORMS, platformOf, detectProject };
