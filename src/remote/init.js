// @ts-check
// Scripts for the server changes of mydevil-deploy init, run only after the user saw the list and said yes
// (decision M3-D11). Each one is idempotent: run twice, it changes nothing the second time.
import { assertSafeRemotePath, remoteSh } from './sh.js';

/**
 * Appends one line, read from stdin (it holds quotes, so it never goes into the script), to ~/.ssh/authorized_keys,
 * unless that exact line is there already. Creates ~/.ssh (0700) and the file (0600) when missing.
 * Prints ADDED or EXISTS.
 *
 * @returns {string}
 */
function appendAuthorizedKeyScript() {
  return remoteSh(
    'umask 077; mkdir -p .ssh; f=.ssh/authorized_keys; IFS= read -r l; ' +
      'if test -f $f && grep -qxF -- "$l" $f; then echo EXISTS; else printf "%s\\n" "$l" >> $f; echo ADDED; fi',
  );
}

/**
 * The shared directory of a target and a private .env template in it, unless one exists. Prints CREATED or EXISTS.
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function sharedEnvScript({ live }) {
  const dir = assertSafeRemotePath(`${live}.shared`);
  return remoteSh(
    `mkdir -p ${dir}; if test -e ${dir}/.env || test -L ${dir}/.env; then echo EXISTS; else umask 077; ` +
      `printf "%s\\n" "# Production settings of this website, read by the application. Never commit this file." > ${dir}/.env; echo CREATED; fi`,
  );
}

/**
 * Whether the shared directory of a target already has a .env (a file or a link), read only. Prints EXISTS or MISSING.
 *
 * @param {{ live: string }} opts
 * @returns {string}
 */
function sharedEnvStateScript({ live }) {
  const env = assertSafeRemotePath(`${live}.shared/.env`);
  return remoteSh(`if test -e ${env} || test -L ${env}; then echo EXISTS; else echo MISSING; fi`);
}

/**
 * The physical path of the home directory (the shared paths in php_openbasedir must be absolute).
 *
 * @returns {string}
 */
function homeScript() {
  return remoteSh('cd && pwd -P');
}

/**
 * The deploy keys init added (comment "mydevil-deploy <project> <date>"): their options and comment only, for
 * doctor (the expiry date), never the key itself.
 *
 * @returns {string}
 */
function deployKeysScript() {
  return remoteSh('if test -f .ssh/authorized_keys; then grep -E " mydevil-deploy [A-Za-z0-9._-]+ [0-9-]+$" .ssh/authorized_keys | sed -E "s/ ssh-[a-z0-9]+ [A-Za-z0-9+\\/=]+ / /"; fi; true');
}

export { appendAuthorizedKeyScript, sharedEnvScript, sharedEnvStateScript, homeScript, deployKeysScript };
