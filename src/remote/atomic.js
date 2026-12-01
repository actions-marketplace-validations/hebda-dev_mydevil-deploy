// @ts-check
// Atomic mode: upload to "<target>.next", then swap directories on the server.
import { assertSafeRemotePath, remoteSh } from './sh.js';
import { PATH_SEGMENT_RE } from '../validate.js';
import { MddError } from '../errors.js';

/**
 * Paths used by atomic mode, derived from a validated target ("a/b/" -> a/b, a/b.next, a/b.prev).
 *
 * @param {string} target
 * @returns {{ live: string, next: string, prev: string, name: string }}
 */
function atomicPaths(target) {
  const live = assertSafeRemotePath(target.replace(/\/+$/, ''));
  const segments = live.split('/').filter((s) => s !== '');
  const name = /** @type {string} */ (segments.pop());
  // <target>.next and <target>.prev are created next to the target. Inside a web root they would be
  // served publicly: old code could be executed and preserved files (.env) downloaded.
  if (segments.some((s) => s.startsWith('public_'))) {
    throw new MddError('MDD-112', 
      `atomic: true cannot be used for "${target}" because it is inside a web root (public_*): ` +
        'the .next/.prev directories would be publicly accessible. Use the web root itself as target, ' +
        'e.g. domains/example.com/public_html',
    );
  }
  return { live, next: `${live}.next`, prev: `${live}.prev`, name };
}

/**
 * True if a command refers to the live directory itself (not .next/.prev). In atomic mode commands run
 * inside <target>.next, so such a command would modify the running release instead of the new one.
 */
/**
 * @param {string} command
 * @param {{ live: string, name: string }} paths
 * @returns {boolean}
 */
function refersToLiveDir(command, { live, name }) {
  const esc = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const end = '(?![A-Za-z0-9._@+-])';
  // The full path (also matches ~/..., $HOME/..., /usr/home/login/...) or "../<name>", which from
  // inside <target>.next leads straight back to the live directory.
  return (
    new RegExp(`${esc(live.replace(/^\/+/, ''))}${end}`).test(command) ||
    new RegExp(`\\.\\./${esc(name)}${end}`).test(command)
  );
}

// Exclude patterns are reused in a remote script in atomic mode, so they are limited to the characters
// rsync patterns actually need (no quotes, $, backslashes, spaces or other shell syntax).
const ATOMIC_PATTERN_RE = /^[A-Za-z0-9._@+*?/[\]-]+$/;

/**
 * @param {string[]} patterns
 * @returns {string[]}
 */
function validateAtomicExcludes(patterns) {
  for (const p of patterns) {
    if (!ATOMIC_PATTERN_RE.test(p)) {
      throw new MddError('MDD-108', 
        `With atomic: true, exclude patterns may only contain letters, digits and . _ @ + - * ? / [ ]: "${p}"`,
      );
    }
  }
  return patterns;
}

/**
 * Copies everything matching the exclude patterns from the live release into the new one, so that
 * excluded paths behave as in the default mode: owned by the server and never dropped by a deploy
 * (e.g. uploads/). Runs right after the upload, before preserve and post_deploy_command.
 * Files are copied, not hard-linked: build tools in post_deploy_command must never be able to modify
 * the running release through a shared inode.
 */
/**
 * @param {{ live: string, next: string, excludes: string[] }} opts
 * @returns {string}
 */
function atomicCarryOverScript({ live, next, excludes }) {
  [live, next].forEach(assertSafeRemotePath);
  validateAtomicExcludes(excludes);
  const filters = ['"--include=*/"'];
  for (const p of excludes) {
    const base = p.replace(/\/+$/, '');
    filters.push(`"--include=${p}"`, `"--include=${base}/***"`);
  }
  filters.push('"--exclude=*"');
  return remoteSh(
    `set -e; if test -d ${live}; then rsync -a --ignore-existing --prune-empty-dirs ${filters.join(' ')} ` +
      `${live}/ ${next}/; fi`,
  );
}

/**
 * Relative paths (files or directories) carried over from the live release into the new one,
 * e.g. ".env" or "uploads". Same character rules as the target path.
 */
/**
 * @param {string[]} paths
 * @returns {string[]}
 */
function validatePreserve(paths) {
  return paths.map((raw) => {
    const p = raw.replace(/\/+$/, '');
    if (p === '' || p.startsWith('/')) throw new MddError('MDD-111', `preserve paths must be relative: "${raw}"`);
    for (const seg of p.split('/')) {
      if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
        throw new MddError('MDD-111', `Disallowed preserve path segment: "${seg}"`);
      }
    }
    return p;
  });
}

/**
 * @param {{ next: string, prev: string }} paths
 * @returns {string}
 */
function atomicPrepareScript({ next, prev }) {
  assertSafeRemotePath(next);
  assertSafeRemotePath(prev);
  // A leftover .next from a failed deployment is discarded; the parent directory must exist.
  // The release from two deployments ago (.prev) is removed up front, so at most two copies of the
  // site exist at any time (live + next), not three.
  return remoteSh(`set -e; rm -rf ${next} ${prev}; mkdir ${next}`);
}

/**
 * @param {{ live: string, next: string, preserve: string[] }} opts
 * @returns {string | null}
 */
function atomicPreserveScript({ live, next, preserve }) {
  if (preserve.length === 0) return null;
  const parts = ['set -e'];
  for (const p of preserve) {
    const from = assertSafeRemotePath(`${live}/${p}`);
    const to = assertSafeRemotePath(`${next}/${p}`);
    const parent = to.slice(0, to.lastIndexOf('/'));
    // The server's copy wins over an uploaded one (e.g. a placeholder committed to the repo).
    parts.push(`if test -e ${from}; then rm -rf ${to}; mkdir -p ${parent}; cp -Rp ${from} ${to}; fi`);
  }
  return remoteSh(parts.join('; '));
}

/**
 * @param {{ live: string, next: string, prev: string }} paths
 * @returns {string}
 */
function atomicSwapScript({ live, next, prev }) {
  [live, next, prev].forEach(assertSafeRemotePath);
  // Two renames: the site is unavailable only between them (milliseconds). If the second rename
  // fails, the previous release is moved back so the site is not left without a document root.
  return remoteSh(
    `set -e; if test -e ${live}; then rm -rf ${prev}; mv ${live} ${prev}; fi; ` +
      `mv ${next} ${live} || { if test -e ${prev}; then mv ${prev} ${live}; fi; exit 1; }`,
  );
}

export {
  atomicPaths,
  refersToLiveDir,
  ATOMIC_PATTERN_RE,
  validateAtomicExcludes,
  atomicCarryOverScript,
  validatePreserve,
  atomicPrepareScript,
  atomicPreserveScript,
  atomicSwapScript,
};
