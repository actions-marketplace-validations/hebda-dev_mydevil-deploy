// @ts-check
// Building blocks of scripts that run on the server: safe paths and the sh -c wrapper; and `printable`, for the
// text that comes back from it.
import { MddError } from '../errors.js';

// Remote paths are built only from validated targets (see validateTarget), but every script
// re-checks them, so a future change can never smuggle shell syntax into a remote command.
const SAFE_REMOTE_PATH_RE = /^\/?[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/;

/**
 * @param {string} p
 * @returns {string}
 */
function assertSafeRemotePath(p) {
  if (!SAFE_REMOTE_PATH_RE.test(p) || p.split('/').some((s) => s === '..' || s.startsWith('-'))) {
    throw new MddError('MDD-902', `Unsafe remote path: ${p}`);
  }
  return p;
}

/**
 * Wraps a POSIX sh script for the remote login shell. The script is passed in single quotes, so
 * it works the same whether the account's shell is sh, bash or (t)csh.
 */
/**
 * @param {string} script
 * @returns {string}
 */
function remoteSh(script) {
  if (/['!\0\r\n]/.test(script)) throw new MddError('MDD-902', 'Unsafe characters in remote script');
  return `sh -c '${script}'`;
}

/**
 * Text read back from the server (a release marker, a lock owner, a file name), made safe to quote in a message:
 * anything running as the account can write it. Control characters become "?": a line break (also one that
 * JSON.parse makes of "\n") or a carriage return, at which the runner splits lines too, could start a line it runs
 * as a workflow command, and ESC could drive the user's terminal.
 *
 * @param {string} text
 * @returns {string}
 */
function printable(text) {
  return text.replace(/[\0-\x1f\x7f-\x9f]/g, '?');
}

export {
  SAFE_REMOTE_PATH_RE,
  assertSafeRemotePath,
  remoteSh,
  printable,
};
