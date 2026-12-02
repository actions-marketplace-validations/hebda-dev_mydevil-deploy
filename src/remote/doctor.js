// @ts-check
// Read-only scripts for mydevil-deploy doctor (src/doctor.js). They only test and measure: nothing is written.
import { MddError } from '../errors.js';
import { assertSafeRemotePath, remoteSh } from './sh.js';

const BINARY_RE = /^[a-z][a-z0-9.]*$/;

/**
 * Prints "yes <name>" or "no <name>" for each binary, by whether <dir>/<name> is executable.
 *
 * @param {{ dir: string, names: string[] }} opts
 * @returns {string}
 */
function binariesScript({ dir, names }) {
  return remoteSh(names.map((b) => {
    if (!BINARY_RE.test(b)) throw new MddError('MDD-902', `Invalid binary name: ${b}`);
    return `if test -x ${assertSafeRemotePath(`${dir}/${b}`)}; then echo "yes ${b}"; else echo "no ${b}"; fi`;
  }).join('; '));
}

/**
 * Prints the size in KiB of a directory (0 when it does not exist), from du -sk.
 *
 * @param {{ dir: string }} opts
 * @returns {string}
 */
function sizeScript({ dir }) {
  assertSafeRemotePath(dir);
  return remoteSh(`if test -d ${dir}; then du -sk ${dir} | cut -f 1; else echo 0; fi`);
}

/**
 * Prints the free space in KiB of the file system of the home directory (df -k, the "Avail" column).
 *
 * @returns {string}
 */
function freeSpaceScript() {
  return remoteSh('df -k . | tail -n 1 | awk "{ print \\$4 }"');
}

export { binariesScript, sizeScript, freeSpaceScript };
