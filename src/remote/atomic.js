// @ts-check
// Atomic mode: every deployment is a release in "<target>.releases/<id>", swapped in with two renames; the
// previous live release moves into "<target>.releases/<its id>" (design: m2-releases-plan.md, M2-D1).
import { assertSafeRemotePath, remoteSh } from './sh.js';
import { PATH_SEGMENT_RE } from '../validate.js';
import { MddError } from '../errors.js';

/**
 * Paths used by atomic mode, derived from a validated target ("a/b/" -> live a/b, releases a/b.releases).
 * The new release's directory (`next`) is added by the deployment, which knows the release id.
 *
 * @param {string} target
 * @returns {{ live: string, releases: string, name: string }}
 */
function atomicPaths(target) {
  const live = assertSafeRemotePath(target.replace(/\/+$/, ''));
  const segments = live.split('/').filter((s) => s !== '');
  const name = /** @type {string} */ (segments.pop());
  // <target>.releases is created next to the target. Inside a web root it would be served publicly: old code
  // could be executed and preserved files (.env) downloaded.
  if (segments.some((s) => s.startsWith('public_'))) {
    throw new MddError('MDD-112', 
      `atomic: true cannot be used for "${target}" because it is inside a web root (public_*): ` +
        'the .releases directory would be publicly accessible. Use the web root itself as target, ' +
        'e.g. domains/example.com/public_html',
    );
  }
  return { live, releases: `${live}.releases`, name };
}

/**
 * True if a command refers to the live directory itself. In atomic mode commands run inside the new release
 * (<target>.releases/<id>), so such a command would modify the running release instead of the new one.
 */
/**
 * @param {string} command
 * @param {{ live: string, name: string }} paths
 * @returns {boolean}
 */
function refersToLiveDir(command, { live, name }) {
  const esc = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const end = '(?![A-Za-z0-9._@+-])';
  // The full path (also matches ~/..., $HOME/..., /usr/home/login/...) or "../<name>" (also "../../<name>",
  // which from inside <target>.releases/<id> leads straight back to the live directory).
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
 * (e.g. uploads/). Runs right after the upload, before preserve and prepare_command.
 * Files are copied, not hard-linked: build tools in prepare_command must never be able to modify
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
 * Prepares the directory of the new release. Releases without a marker are leftovers of deployments that
 * failed before activation and are removed. Then the oldest releases are removed until `keep - 1` remain, so
 * after the swap (which adds the release that was live) there are `keep`, and the server never holds more
 * than `keep + 1` copies of the site (decision M2-D3; ids sort by time).
 *
 * @param {{ releases: string, next: string, keep: number }} opts
 * @returns {string}
 */
function releasesPrepareScript({ releases, next, keep }) {
  assertSafeRemotePath(releases);
  assertSafeRemotePath(next);
  if (!Number.isInteger(keep) || keep < 1 || keep > 20) throw new MddError('MDD-902', `Invalid keep_releases: ${keep}`);
  return remoteSh(
    `set -e; mkdir -p ${releases}; ` +
      `for d in ${releases}/*; do if test -d "$d"; then if test -f "$d/.mydevil-deploy/release.json"; then :; else rm -rf "$d"; fi; fi; done; ` +
      `x=$(( $(ls -1 ${releases} | wc -l) - ${keep - 1} )); ` +
      `if test "$x" -gt 0; then ls -1 ${releases} | LC_ALL=C sort | head -n "$x" | while read -r d; do rm -rf "${releases}/$d"; done; fi; ` +
      `mkdir ${next}`,
  );
}

/**
 * Reports directories of the layout before releases (<target>.next, <target>.prev), which nothing uses any
 * more: one "LEGACY <path>" line each (decision M2-D10).
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function legacyCheckScript({ live }) {
  assertSafeRemotePath(live);
  return remoteSh(`for d in ${live}.next ${live}.prev; do if test -e "$d"; then echo "LEGACY $d"; fi; done; true`);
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
 * Activates the new release with two renames: the live release moves into <target>.releases/<its id> (read
 * from its marker; "unmarked-<new id>" without one, which the next deployment removes), then the new release
 * takes its place. The site is unavailable only between the renames (milliseconds). If the second rename
 * fails, the previous release is moved back. Prints the id the previous release was stored under.
 *
 * @param {{ live: string, releases: string, next: string, id: string }} opts
 * @returns {string}
 */
function releasesSwapScript({ live, releases, next, id }) {
  [live, releases, next].forEach(assertSafeRemotePath);
  if (!RELEASE_ID_RE.test(id)) throw new MddError('MDD-902', `Invalid release id: ${id}`);
  return remoteSh(
    `set -e; old=; if test -e ${live}; then ` +
      `old=$(sed -n "s/.*\\"id\\":\\"\\([0-9A-Za-z-]*\\)\\".*/\\1/p" ${live}/.mydevil-deploy/release.json 2>/dev/null || true); ` +
      `if test -z "$old" || test -e "${releases}/$old"; then old=unmarked-${id}; fi; ` +
      `mv ${live} "${releases}/$old"; fi; ` +
      `mv ${next} ${live} || { if test -n "$old"; then mv "${releases}/$old" ${live}; fi; exit 1; }; ` +
      `echo "PREVIOUS $old"`,
  );
}

/** A release id: UTC time and four random characters, e.g. 20261201-101500-ab12. */
const RELEASE_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

export {
  atomicPaths,
  refersToLiveDir,
  ATOMIC_PATTERN_RE,
  validateAtomicExcludes,
  atomicCarryOverScript,
  validatePreserve,
  RELEASE_ID_RE,
  releasesPrepareScript,
  legacyCheckScript,
  atomicPreserveScript,
  releasesSwapScript,
};
