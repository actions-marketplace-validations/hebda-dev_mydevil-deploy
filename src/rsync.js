// @ts-check
// rsync arguments for the upload.
import path from 'node:path';
import { MddError } from './errors.js';
import { DEFAULT_CONFIG_FILE } from './config.js';

/**
 * @typedef {{ sourceDir: string, target: string, user: string, host: string, sshOpts: string[],
 *   excludes: string[], hide?: string[], del?: boolean, dryRun?: boolean, copyDest?: string }} RsyncArgs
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
function buildRsyncArgs({ sourceDir, target, user, host, sshOpts, excludes, hide = [], del, dryRun, copyDest }) {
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
  // Hidden from the sender only: never uploaded, and (unlike an exclude) not protected from delete.
  for (const p of hide) args.push(`--filter=H ${p}`);
  for (const p of excludes) args.push(`--exclude=${p}`);
  args.push('--', sourceDir, `${user}@${host}:${target}`);
  return args;
}

/**
 * rsync filter patterns (anchored at the source) that hide the config file from the upload: the default name,
 * and `configFile` when it lies inside the source. Wildcard characters in the name are escaped.
 *
 * @param {string} sourceDir resolved source directory
 * @param {string} [configFile] the config file in use, absolute or relative to the current directory ('' for none)
 * @returns {string[]}
 */
function configHidePatterns(sourceDir, configFile = '') {
  // The config file holds the account login, the server and the domains: it is never uploaded. The default name
  // is hidden even when another file is used, since it may still lie in the source.
  const patterns = [`/${DEFAULT_CONFIG_FILE}`];
  if (configFile) {
    const rel = path.relative(sourceDir, path.resolve(configFile));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      if (/[\0\r\n]/.test(rel)) throw new MddError('MDD-902', 'Disallowed characters in the config file path');
      const pattern = `/${rel.split(path.sep).join('/').replace(/[[\]*?\\]/g, '\\$&')}`;
      if (!patterns.includes(pattern)) patterns.push(pattern);
    }
  }
  return patterns;
}

export {
  configHidePatterns,
  quoteForRsyncShell,
  buildRsyncArgs,
};
