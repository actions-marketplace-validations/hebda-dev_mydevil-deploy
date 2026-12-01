// @ts-check
// rsync arguments for the upload.
import { MddError } from './errors.js';

/**
 * @typedef {{ sourceDir: string, target: string, user: string, host: string, sshOpts: string[],
 *   excludes: string[], del?: boolean, dryRun?: boolean, copyDest?: string }} RsyncArgs
 */

// rsync -e takes a string (split by rsync, not by a shell); paths are quoted.
/**
 * @param {string} s
 * @returns {string}
 */
function quoteForRsyncShell(s) {
  if (/['\0\r\n]/.test(s)) throw new MddError('MDD-902', `Disallowed characters in path: ${s}`);
  return /^[A-Za-z0-9_./=,:@+-]+$/.test(s) ? s : `'${s}'`;
}

/**
 * @param {RsyncArgs} opts
 * @returns {string[]}
 */
function buildRsyncArgs({ sourceDir, target, user, host, sshOpts, excludes, del, dryRun, copyDest }) {
  const args = [
    '--recursive',
    '--links',
    '--safe-links', // skip symlinks pointing outside the transferred tree
    '--times',
    '--perms',
    // Never upload group/world-writable modes (a local umask of 002 gives 775/664): other users in the
    // server group could then modify the site. Execute bits and the rest of the mode are kept.
    '--chmod=go-w',
    // Compare by content, not size+mtime: a fresh checkout gives every file a new mtime, and two
    // different files with equal size and mtime would otherwise be skipped as "unchanged".
    '--checksum',
    '--compress',
    '--itemize-changes',
    '--stats',
    '--human-readable',
    '--rsh', ['ssh', ...sshOpts].map(quoteForRsyncShell).join(' '),
  ];
  if (del) args.push('--delete-after');
  if (dryRun) args.push('--dry-run');
  // Unchanged files are copied on the server from this directory instead of over the network.
  if (copyDest) args.push(`--copy-dest=${copyDest}`);
  for (const p of excludes) args.push(`--exclude=${p}`);
  args.push('--', sourceDir, `${user}@${host}:${target}`);
  return args;
}

export {
  quoteForRsyncShell,
  buildRsyncArgs,
};
