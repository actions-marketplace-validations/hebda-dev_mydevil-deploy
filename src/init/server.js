// @ts-check
// What init reads from the user's ssh setup and creates locally for the server step (decision M3-D11): the host
// and port ssh really uses (ssh -G, so a ~/.ssh/config alias works), the host key the user already trusts (from
// their known_hosts, never from ssh-keyscan), and a new deploy key in a private temporary directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MddError } from '../errors.js';

/** Days a deploy key from init stays valid (expiry-time in authorized_keys). */
const KEY_DAYS = 90;

/**
 * @typedef {(cmd: string, args: string[], opts?: { capture?: boolean, input?: string }) => Promise<string>} Run
 */

/**
 * The host name, port and known_hosts files ssh uses for a host or alias.
 *
 * @param {string} host
 * @param {Run} run
 * @returns {Promise<{ hostname: string, port: string, knownHostsFiles: string[] }>}
 */
async function sshConfig(host, run) {
  const out = await run('ssh', ['-G', '--', host], { capture: true });
  /** @type {Record<string, string>} */
  const conf = {};
  for (const line of out.split('\n')) {
    const m = /^(\S+)\s+(.*)$/.exec(line.trim());
    if (m && !(m[1] in conf)) conf[m[1].toLowerCase()] = m[2];
  }
  const home = os.homedir();
  const files = (conf.userknownhostsfile ?? '~/.ssh/known_hosts').split(/\s+/).filter(Boolean)
    .map((f) => (f.startsWith('~/') ? path.join(home, f.slice(2)) : f));
  return { hostname: conf.hostkeyalias || conf.hostname || host, port: conf.port || '22', knownHostsFiles: files };
}

/**
 * The known_hosts line of a host from the user's own known_hosts (ed25519 preferred), written with the plain host
 * name so the config file shows which server it pins. Empty when the user never connected.
 *
 * @param {{ hostname: string, port: string, knownHostsFiles: string[] }} c
 * @param {Run} run
 * @returns {Promise<string>}
 */
async function knownHostLine({ hostname, port, knownHostsFiles }, run) {
  const name = port === '22' ? hostname : `[${hostname}]:${port}`;
  /** @type {string[][]} */
  const found = [];
  for (const file of knownHostsFiles) {
    if (!fs.existsSync(file)) continue;
    let out = '';
    try {
      out = await run('ssh-keygen', ['-F', name, '-f', file], { capture: true });
    } catch {
      continue; // not in this file
    }
    for (const line of out.split('\n')) {
      const f = line.trim().split(/\s+/);
      if (line.startsWith('#') || f.length < 3 || f[0].startsWith('@')) continue;
      found.push([f[1], f[2]]);
    }
  }
  const best = found.find(([type]) => type === 'ssh-ed25519') ?? found[0];
  return best ? `${name} ${best[0]} ${best[1]}` : '';
}

/**
 * A new ed25519 deploy key, without a passphrase (CI cannot type one), in a 0700 directory that `cleanup` removes,
 * and the process's exit too if `cleanup` was never reached (cancellation).
 * The private key is returned as text for gh/glab (stdin) or a file the user asked for; it is never printed.
 *
 * @param {{ comment: string, run: Run }} opts
 * @returns {Promise<{ publicKey: string, privateKey: string, cleanup: () => void }>}
 */
async function newDeployKey({ comment, run }) {
  if (!/^mydevil-deploy [A-Za-z0-9._-]+ \d{4}-\d{2}-\d{2}$/.test(comment)) throw new MddError('MDD-902', `Unsafe key comment: ${comment}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydevil-deploy-key-'));
  // Also on exit: on Ctrl+C the CLI calls process.exit, which skips the caller's `finally` and would leave the key.
  const remove = () => fs.rmSync(dir, { recursive: true, force: true });
  process.on('exit', remove);
  const cleanup = () => {
    process.off('exit', remove);
    remove();
  };
  try {
    fs.chmodSync(dir, 0o700);
    const file = path.join(dir, 'id_ed25519');
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', file]);
    return { publicKey: fs.readFileSync(`${file}.pub`, 'utf8').trim(), privateKey: fs.readFileSync(file, 'utf8'), cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * The authorized_keys line of a deploy key: `restrict` (no shell features beyond commands: no pty, no forwarding)
 * and an expiry date, so a forgotten key stops working by itself.
 *
 * @param {string} publicKey
 * @param {Date} expires
 * @returns {string}
 */
function authorizedKeyLine(publicKey, expires) {
  if (!/^ssh-ed25519 [A-Za-z0-9+/]+=* mydevil-deploy [A-Za-z0-9._-]+ \d{4}-\d{2}-\d{2}$/.test(publicKey)) {
    throw new MddError('MDD-902', 'Unexpected public key format');
  }
  const day = expires.toISOString().slice(0, 10).replace(/-/g, '');
  return `restrict,expiry-time="${day}" ${publicKey}`;
}

/**
 * "mydevil-deploy <project> <date>": the comment that marks init's keys (doctor reads it).
 *
 * @param {string} cwd
 * @param {Date} today
 * @returns {string}
 */
function keyComment(cwd, today) {
  const project = path.basename(cwd).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
  return `mydevil-deploy ${project} ${today.toISOString().slice(0, 10)}`;
}

export { KEY_DAYS, sshConfig, knownHostLine, newDeployKey, authorizedKeyLine, keyComment };
