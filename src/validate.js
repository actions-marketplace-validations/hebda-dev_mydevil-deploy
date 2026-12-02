// @ts-check
// Validation of user input: strict allowlists, nothing is ever passed to a shell.
import fs from 'node:fs';
import path from 'node:path';
import { MddError, detailOf } from './errors.js';

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const USERNAME_RE = /^[a-z_][a-z0-9_.-]{0,31}$/i;

const PATH_SEGMENT_RE = /^[A-Za-z0-9._@+-]+$/;

/**
 * @param {string} host
 * @returns {string}
 */
function validateHost(host) {
  if (!HOSTNAME_RE.test(host)) throw new MddError('MDD-103', `Invalid host: ${host}`);
  return host.toLowerCase();
}

// A single-label name (e.g. "mydevil"), as used for a Host alias in ~/.ssh/config.
const HOST_ALIAS_RE = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/i;

/**
 * The SSH server. With allowAlias (CLI in local mode, where ~/.ssh/config applies) a single-label
 * Host alias is accepted too; the action ignores ~/.ssh/config, so there it would only be a typo.
 */
/**
 * @param {string} host
 * @param {{ allowAlias?: boolean }} [opts]
 * @returns {string}
 */
function validateSshHost(host, { allowAlias = false } = {}) {
  if (allowAlias && HOST_ALIAS_RE.test(host)) return host.toLowerCase();
  try {
    return validateHost(host);
  } catch (e) {
    if (allowAlias) throw new MddError('MDD-103', `${detailOf(e)} (expected a host name or a Host alias from ~/.ssh/config)`);
    throw e;
  }
}

/**
 * @param {string} domain
 * @returns {string}
 */
function validateDomain(domain) {
  if (!HOSTNAME_RE.test(domain)) throw new MddError('MDD-109', `Invalid domain: ${domain}`);
  return domain.toLowerCase();
}

/**
 * @param {string} port
 * @returns {number}
 */
function validatePort(port) {
  if (!/^\d{1,5}$/.test(port)) throw new MddError('MDD-104', `Invalid port: ${port}`);
  const n = Number(port);
  if (n < 1 || n > 65535) throw new MddError('MDD-104', `Invalid port: ${port}`);
  return n;
}

/**
 * @param {string} user
 * @returns {string}
 */
function validateUsername(user) {
  if (!USERNAME_RE.test(user)) throw new MddError('MDD-105', 'Invalid username');
  return user;
}

/**
 * Remote target path. Only safe characters are allowed: no "..", no spaces,
 * no "~", no shell metacharacters. Returns the path with a trailing "/".
 */
/**
 * @param {string} target
 * @param {{ allowDelete?: boolean }} [opts]
 * @returns {string}
 */
function validateTarget(target, { allowDelete = false } = {}) {
  if (typeof target !== 'string' || target === '') throw new MddError('MDD-106', 'Input target must not be empty');
  const absolute = target.startsWith('/');
  const segments = target.split('/').filter((s) => s !== '');
  if (segments.length === 0) throw new MddError('MDD-106', 'Input target must not point to the root directory');
  for (const seg of segments) {
    if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
      throw new MddError('MDD-106', `Disallowed target path segment: "${seg}"`);
    }
  }
  // Safety net: --delete on $HOME or a too shallow directory would wipe the whole account.
  if (allowDelete) {
    const minDepth = absolute ? 4 : 2; // e.g. /usr/home/login/x or domains/x
    if (segments.length < minDepth) {
      throw new MddError('MDD-106', 
        `Refusing delete=true for a too shallow path "${target}". ` +
          'Point to a specific directory, e.g. domains/example.com/public_html',
      );
    }
  }
  return `${absolute ? '/' : ''}${segments.join('/')}/`;
}

/**
 * The source directory must exist and be located inside the workspace (after resolving symlinks).
 */
/**
 * @param {string} source
 * @param {string | undefined} workspace
 * @param {string} [workspaceLabel]
 * @returns {string}
 */
function resolveSource(source, workspace, workspaceLabel = 'GITHUB_WORKSPACE') {
  if (!workspace) throw new MddError('MDD-901', `${workspaceLabel} is not set`);
  // The path is shown in the log: a line break in it could start a line the runner reads as a workflow command.
  if (/[\0-\x1f\x7f]/.test(source ?? '')) throw new MddError('MDD-107', 'Source directory must not contain control characters');
  const wsReal = fs.realpathSync(workspace);
  const candidate = path.resolve(wsReal, source || '.');
  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new MddError('MDD-107', `Source directory does not exist: ${source}`);
  }
  if (real !== wsReal && !real.startsWith(wsReal + path.sep)) {
    throw new MddError('MDD-107', `Source directory must be inside ${workspaceLabel}`);
  }
  // Also a symlinked source that resolves to such a name.
  if (/[\0-\x1f\x7f]/.test(path.relative(wsReal, real))) throw new MddError('MDD-107', 'Source directory must not contain control characters');
  if (!fs.statSync(real).isDirectory()) throw new MddError('MDD-107', `Source is not a directory: ${source}`);
  return real.endsWith(path.sep) ? real : real + path.sep;
}

// Always excluded, regardless of the user's `exclude` input — uploading .git to a web root
// would publicly expose the source code and its whole history. The release marker (/.mydevil-deploy/) belongs to
// the server: it is never uploaded, and never removed by delete.
const ALWAYS_EXCLUDED = ['.git', '/.mydevil-deploy/'];

/**
 * Validates user patterns and prepends the always-excluded ones (deduplicated).
 */
/**
 * @param {string[]} patterns
 * @returns {string[]}
 */
function validateExcludes(patterns) {
  for (const p of patterns) {
    if (/[\0\r\n]/.test(p)) throw new MddError('MDD-108', 'Disallowed characters in exclude pattern');
    // rsync parses rule syntax even in --exclude: "!" clears the whole list and "+ x" is an INCLUDE
    // rule, so either could re-include .git. Plain patterns never need to start with these characters.
    if (/^[!+-]/.test(p)) {
      throw new MddError('MDD-108', `exclude patterns must not start with "!", "+" or "-" (rsync rule syntax): "${p}"`);
    }
  }
  // .git first: rsync uses the first matching rule.
  return [...new Set([...ALWAYS_EXCLUDED, ...patterns])];
}

/**
 * Warm-up URL requested from the runner after deployment (e.g. to trigger the app's cold start).
 *
 * @param {string} raw
 * @returns {string}
 */
function validateHealthUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new MddError('MDD-110', `Invalid health_url: ${raw}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new MddError('MDD-110', 'health_url must be an http(s) URL');
  if (u.username || u.password) throw new MddError('MDD-110', 'health_url must not contain credentials');
  return u.href;
}

/**
 * What health_url must answer: a status code or range ("200", "200-399"), or a text the page must contain.
 *
 * @param {string} raw
 * @returns {{ min: number, max: number, text: string }}
 */
function validateHealthExpect(raw) {
  const v = raw.trim() || '200-399';
  const range = /^(\d{3})(?:-(\d{3}))?$/.exec(v);
  if (range) {
    const min = Number(range[1]);
    const max = Number(range[2] ?? range[1]);
    if (min < 100 || max > 599 || min > max) throw new MddError('MDD-110', `health_expect is not a valid status range: ${v}`);
    return { min, max, text: '' };
  }
  if (v.length > 200 || /[\0-\x1f]/.test(v)) {
    throw new MddError('MDD-110', 'health_expect text must be one line of at most 200 characters');
  }
  return { min: 200, max: 399, text: v };
}

/**
 * @param {string} raw
 * @returns {'atomic' | 'sync'} atomic by default (decision D2)
 */
function validateStrategy(raw) {
  const v = raw.trim().toLowerCase() || 'atomic';
  if (v !== 'atomic' && v !== 'sync') throw new MddError('MDD-123', `strategy must be atomic or sync, not "${raw}"`);
  return v;
}

export {
  HOSTNAME_RE,
  USERNAME_RE,
  PATH_SEGMENT_RE,
  validateHost,
  HOST_ALIAS_RE,
  validateSshHost,
  validateDomain,
  validatePort,
  validateUsername,
  validateTarget,
  resolveSource,
  ALWAYS_EXCLUDED,
  validateExcludes,
  validateHealthUrl,
  validateHealthExpect,
  validateStrategy,
};
