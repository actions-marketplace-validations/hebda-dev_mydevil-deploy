// @ts-check
// Intentionally no external dependencies — Node.js built-in modules only.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {{ required?: boolean, env?: NodeJS.ProcessEnv }} InputOptions */
/**
 * @typedef {{ stopCommands?: boolean, interactive?: boolean, agent?: boolean,
 *   onSpawn?: (child: import('node:child_process').ChildProcess) => void }} RunOptions
 */
/**
 * @typedef {{ sourceDir: string, target: string, user: string, host: string, sshOpts: string[],
 *   excludes: string[], del?: boolean, dryRun?: boolean, copyDest?: string }} RsyncArgs
 */
/**
 * @typedef {{ engine: string, host: string, user: string, db: string, dir: string, keep: number,
 *   timestamp: string }} DbBackupOptions
 */

// ---------------------------------------------------------------------------
// Minimal GitHub Actions runner API (replacement for @actions/core)
// ---------------------------------------------------------------------------

/**
 * @param {string} name
 * @param {InputOptions} [opts]
 * @returns {string}
 */
function getInput(name, { required = false, env = process.env } = {}) {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const value = (env[key] || '').trim();
  if (required && value === '') {
    throw new Error(`Missing required input: ${name}`);
  }
  return value;
}

/**
 * @param {string} name
 * @param {InputOptions} [opts]
 * @returns {boolean}
 */
function getBooleanInput(name, opts) {
  const value = getInput(name, opts).toLowerCase();
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error(`Input ${name} must be "true" or "false"`);
}

/**
 * @param {string} name
 * @param {InputOptions} [opts]
 * @returns {string[]}
 */
function getMultilineInput(name, opts) {
  return getInput(name, opts)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s !== '' && !s.startsWith('#'));
}

// Escape data in workflow commands — prevents command injection.
/**
 * @param {unknown} s
 * @returns {string}
 */
function escapeData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/**
 * @param {unknown} value
 */
function setSecret(value) {
  for (const line of String(value).split(/\r?\n/)) {
    if (line.trim() !== '') process.stdout.write(`::add-mask::${escapeData(line)}\n`);
  }
}

/**
 * @param {string} msg
 */
function info(msg) {
  process.stdout.write(`${msg}\n`);
}

/**
 * @param {string} msg
 */
function setFailed(msg) {
  process.exitCode = 1;
  process.stdout.write(`::error::${escapeData(msg)}\n`);
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) fs.appendFileSync(file, `${name}=${String(value).replace(/[\r\n]/g, '')}\n`);
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function saveState(name, value) {
  const file = process.env.GITHUB_STATE;
  if (file) fs.appendFileSync(file, `${name}=${String(value).replace(/[\r\n]/g, '')}\n`);
}

/**
 * @param {string} name
 * @returns {string}
 */
function getState(name) {
  return process.env[`STATE_${name}`] || '';
}

// ---------------------------------------------------------------------------
// Input validation — strict allowlists, nothing is ever passed to a shell
// ---------------------------------------------------------------------------

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const USERNAME_RE = /^[a-z_][a-z0-9_.-]{0,31}$/i;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._@+-]+$/;

/**
 * @param {string} host
 * @returns {string}
 */
function validateHost(host) {
  if (!HOSTNAME_RE.test(host)) throw new Error(`Invalid host: ${host}`);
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
    if (allowAlias) throw new Error(`${/** @type {Error} */ (e).message} (expected a host name or a Host alias from ~/.ssh/config)`);
    throw e;
  }
}

/**
 * @param {string} domain
 * @returns {string}
 */
function validateDomain(domain) {
  if (!HOSTNAME_RE.test(domain)) throw new Error(`Invalid domain: ${domain}`);
  return domain.toLowerCase();
}

/**
 * @param {string} port
 * @returns {number}
 */
function validatePort(port) {
  if (!/^\d{1,5}$/.test(port)) throw new Error(`Invalid port: ${port}`);
  const n = Number(port);
  if (n < 1 || n > 65535) throw new Error(`Invalid port: ${port}`);
  return n;
}

/**
 * @param {string} user
 * @returns {string}
 */
function validateUsername(user) {
  if (!USERNAME_RE.test(user)) throw new Error('Invalid username');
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
  if (typeof target !== 'string' || target === '') throw new Error('Input target must not be empty');
  const absolute = target.startsWith('/');
  const segments = target.split('/').filter((s) => s !== '');
  if (segments.length === 0) throw new Error('Input target must not point to the root directory');
  for (const seg of segments) {
    if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
      throw new Error(`Disallowed target path segment: "${seg}"`);
    }
  }
  // Safety net: --delete on $HOME or a too shallow directory would wipe the whole account.
  if (allowDelete) {
    const minDepth = absolute ? 4 : 2; // e.g. /usr/home/login/x or domains/x
    if (segments.length < minDepth) {
      throw new Error(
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
  if (!workspace) throw new Error(`${workspaceLabel} is not set`);
  const wsReal = fs.realpathSync(workspace);
  const candidate = path.resolve(wsReal, source || '.');
  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new Error(`Source directory does not exist: ${source}`);
  }
  if (real !== wsReal && !real.startsWith(wsReal + path.sep)) {
    throw new Error(`Source directory must be inside ${workspaceLabel}`);
  }
  if (!fs.statSync(real).isDirectory()) throw new Error(`Source is not a directory: ${source}`);
  return real.endsWith(path.sep) ? real : real + path.sep;
}

// Always excluded, regardless of the user's `exclude` input — uploading .git to a web root
// would publicly expose the source code and its whole history.
const ALWAYS_EXCLUDED = ['.git'];

/**
 * Validates user patterns and prepends the always-excluded ones (deduplicated).
 */
/**
 * @param {string[]} patterns
 * @returns {string[]}
 */
function validateExcludes(patterns) {
  for (const p of patterns) {
    if (/[\0\r\n]/.test(p)) throw new Error('Disallowed characters in exclude pattern');
    // rsync parses rule syntax even in --exclude: "!" clears the whole list and "+ x" is an INCLUDE
    // rule, so either could re-include .git. Plain patterns never need to start with these characters.
    if (/^[!+-]/.test(p)) {
      throw new Error(`exclude patterns must not start with "!", "+" or "-" (rsync rule syntax): "${p}"`);
    }
  }
  // .git first: rsync uses the first matching rule.
  return [...new Set([...ALWAYS_EXCLUDED, ...patterns])];
}

/**
 * Returns the cipher name of an OpenSSH-format private key ("none" when not encrypted).
 * Format: "openssh-key-v1\0" + uint32 length + ciphername + ...
 */
/**
 * @param {string} base64Body
 * @returns {string}
 */
function opensshCipherName(base64Body) {
  const buf = Buffer.from(base64Body.replace(/\s+/g, ''), 'base64');
  const magic = Buffer.from('openssh-key-v1\0', 'latin1');
  if (buf.length < magic.length + 4 || !buf.subarray(0, magic.length).equals(magic)) {
    throw new Error('ssh_private_key is not a valid OpenSSH private key');
  }
  const len = buf.readUInt32BE(magic.length);
  const start = magic.length + 4;
  if (len === 0 || len > 64 || start + len > buf.length) {
    throw new Error('ssh_private_key is not a valid OpenSSH private key');
  }
  return buf.subarray(start, start + len).toString('latin1');
}

/**
 * @param {unknown} key
 * @returns {string}
 */
function normalizePrivateKey(key) {
  const k = String(key).replace(/\r\n/g, '\n').trim();
  const m = /^-----BEGIN ([A-Z ]*)PRIVATE KEY-----\n([\s\S]+)\n-----END \1PRIVATE KEY-----$/.exec(k);
  if (!m) {
    throw new Error('ssh_private_key does not look like a PEM/OpenSSH private key');
  }
  const encryptedMsg = 'Passphrase-protected keys are not supported — use a dedicated deploy key';
  if (m[1] === 'OPENSSH ') {
    if (opensshCipherName(m[2]) !== 'none') throw new Error(encryptedMsg);
  } else if (/ENCRYPTED/.test(m[1]) || /^Proc-Type:.*ENCRYPTED/m.test(m[2])) {
    // PKCS#8 "ENCRYPTED PRIVATE KEY" or legacy PEM with a "Proc-Type: 4,ENCRYPTED" header.
    throw new Error(encryptedMsg);
  }
  return `${k}\n`;
}

/**
 * @param {unknown} text
 * @returns {string}
 */
function normalizeKnownHosts(text) {
  const lines = String(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  if (lines.length === 0) throw new Error('known_hosts is empty');
  for (const l of lines) {
    if (l.split(/\s+/).length < 3) throw new Error('Invalid known_hosts entry');
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Argument building — always argv arrays, never a shell
// ---------------------------------------------------------------------------

/**
 * @param {{ keyFile: string, knownHostsFile: string, port: number | string }} opts
 * @returns {string[]}
 */
function sshOptions({ keyFile, knownHostsFile, port }) {
  return [
    '-F', '/dev/null', // ignore the runner's ~/.ssh/config and /etc/ssh/ssh_config
    '-i', keyFile,
    '-p', String(port),
    '-o', 'IdentitiesOnly=yes',
    '-o', 'IdentityAgent=none',
    '-o', 'BatchMode=yes',
    '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${knownHostsFile}`,
    '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'UpdateHostKeys=no',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ConnectTimeout=30',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
  ];
}

/**
 * SSH options for a developer machine (the CLI without MYDEVIL_SSH_KEY): the user's ssh-agent,
 * ~/.ssh/config and ~/.ssh/known_hosts are used, so a passphrase-protected key can be unlocked.
 * Host key verification stays strict and passwords stay disabled; forwarding is always off.
 * identityFile / knownHostsFile pin a specific key or known_hosts file.
 */
/**
 * @param {{ port: number | string, identityFile?: string, knownHostsFile?: string }} opts
 * @returns {string[]}
 */
function localSshOptions({ port, identityFile = '', knownHostsFile = '' }) {
  const opts = ['-p', String(port)];
  if (identityFile) opts.push('-i', identityFile, '-o', 'IdentitiesOnly=yes');
  if (knownHostsFile) opts.push('-o', `UserKnownHostsFile=${knownHostsFile}`, '-o', 'GlobalKnownHostsFile=/dev/null');
  opts.push(
    '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ConnectTimeout=30',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
  );
  return opts;
}

/**
 * Writes the private key and known_hosts to a fresh 0700 directory inside `base`
 * (files: id_deploy, known_hosts, both 0600). Returns the directory.
 */
/**
 * @param {string} base
 * @param {{ privateKey: string, knownHosts: string }} files
 * @returns {string}
 */
function writeKeyFiles(base, { privateKey, knownHosts }) {
  const dir = fs.mkdtempSync(path.join(base, 'mydevil-deploy-'));
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, 'id_deploy'), privateKey, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'known_hosts'), knownHosts, { mode: 0o600, flag: 'wx' });
  return dir;
}

// Minimal environment for child processes — secrets from INPUT_* / MYDEVIL_* are not passed on.
// SSH_AUTH_SOCK is passed only when asked for (the CLI on a developer machine uses the agent).
/**
 * @param {{ agent?: boolean }} [opts]
 * @returns {NodeJS.ProcessEnv}
 */
function childEnv({ agent = false } = {}) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  if (process.env.HOME) env.HOME = process.env.HOME;
  if (agent && process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  return env;
}

/**
 * Runs a program without a shell, with inherited stdout/stderr. With stopCommands its output is
 * wrapped in ::stop-commands::, so e.g. a malicious file name cannot trigger a runner workflow
 * command. With interactive, stdin is inherited too (ssh can ask for a key passphrase).
 */
/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {RunOptions} [opts]
 * @returns {Promise<void>}
 */
function runProcess(cmd, args, { stopCommands = false, interactive = false, agent = false, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const token = stopCommands ? randomToken() : null;
    if (token) process.stdout.write(`::stop-commands::${token}\n`);
    const child = spawn(cmd, args, {
      shell: false,
      stdio: [interactive ? 'inherit' : 'ignore', 'inherit', 'inherit'],
      env: childEnv({ agent }),
    });
    if (onSpawn) onSpawn(child);
    /** @param {Error} [err] */
    const done = (err) => {
      // Leading newline: if the child's output did not end with one, the resume command would
      // otherwise land mid-line and the runner would never resume processing workflow commands.
      if (token) process.stdout.write(`\n::${token}::\n`);
      if (err) reject(err);
      else resolve();
    };
    child.on('error', (e) => done(new Error(`Cannot start ${cmd}: ${e.message}`)));
    child.on('close', (code, signal) => {
      if (code === 0) done();
      else done(new Error(`${cmd} exited with ${code ?? signal}`));
    });
  });
}

// rsync -e takes a string (split by rsync, not by a shell); paths are quoted.
/**
 * @param {string} s
 * @returns {string}
 */
function quoteForRsyncShell(s) {
  if (/['\0\r\n]/.test(s)) throw new Error(`Disallowed characters in path: ${s}`);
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

// ---------------------------------------------------------------------------
// Atomic mode: upload to "<target>.next", then swap directories on the server
// ---------------------------------------------------------------------------

// Remote paths are built only from validated targets (see validateTarget), but every script
// re-checks them, so a future change can never smuggle shell syntax into a remote command.
const SAFE_REMOTE_PATH_RE = /^\/?[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/;

/**
 * @param {string} p
 * @returns {string}
 */
function assertSafeRemotePath(p) {
  if (!SAFE_REMOTE_PATH_RE.test(p) || p.split('/').some((s) => s === '..' || s.startsWith('-'))) {
    throw new Error(`Unsafe remote path: ${p}`);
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
  if (/['!\0\r\n]/.test(script)) throw new Error('Unsafe characters in remote script');
  return `sh -c '${script}'`;
}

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
    throw new Error(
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
      throw new Error(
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
    if (p === '' || p.startsWith('/')) throw new Error(`preserve paths must be relative: "${raw}"`);
    for (const seg of p.split('/')) {
      if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
        throw new Error(`Disallowed preserve path segment: "${seg}"`);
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

/**
 * Warm-up URL requested from the runner after deployment (e.g. to trigger the app's cold start).
 *
 * @param {string} raw
 * @returns {string}
 */
function validateWarmupUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Invalid warmup_url: ${raw}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('warmup_url must be an http(s) URL');
  if (u.username || u.password) throw new Error('warmup_url must not contain credentials');
  return u.href;
}

// ---------------------------------------------------------------------------
// Database backup before migrations
// ---------------------------------------------------------------------------

const DB_ENGINES = ['mysql', 'postgresql'];
const DB_IDENTIFIER_RE = /^[A-Za-z0-9_]{1,64}$/;

/**
 * @param {string} value
 * @returns {string | null}
 */
function validateDbEngine(value) {
  const v = value.toLowerCase();
  if (v === '' || v === 'none') return null;
  if (!DB_ENGINES.includes(v)) throw new Error(`db_backup must be one of: none, ${DB_ENGINES.join(', ')}`);
  return v;
}

/**
 * @param {string} value
 * @param {string} label
 * @returns {string}
 */
function validateDbIdentifier(value, label) {
  if (!DB_IDENTIFIER_RE.test(value)) throw new Error(`Invalid ${label}: only letters, digits and _ are allowed`);
  return value;
}

/**
 * Backup directory, relative to $HOME. Never inside a web root (public_html, public_nodejs, ...).
 *
 * @param {string} raw
 * @returns {string}
 */
function validateBackupDir(raw) {
  const p = raw.replace(/\/+$/, '');
  if (p === '' || p.startsWith('/')) throw new Error('db_backup_dir must be a path relative to the home directory');
  for (const seg of p.split('/')) {
    if (!PATH_SEGMENT_RE.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-')) {
      throw new Error(`Disallowed db_backup_dir segment: "${seg}"`);
    }
    if (seg.startsWith('public_')) throw new Error('db_backup_dir must not be inside a web root (public_*)');
  }
  return p;
}

/**
 * @param {string} raw
 * @returns {number}
 */
function validateBackupKeep(raw) {
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 1000) {
    throw new Error('db_backup_keep must be a number between 1 and 1000');
  }
  return Number(raw);
}

/**
 * UTC timestamp with milliseconds, safe for file names: 20261129-153000123Z
 *
 * @param {Date} [date]
 * @returns {string}
 */
function backupTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '');
}

/**
 * Remote script that dumps the database into db_backup_dir and keeps only the newest `keep` dumps.
 * Credentials are never passed on the command line: mysqldump reads ~/.my.cnf, pg_dump reads ~/.pgpass.
 * Returns { script, file } where file is the backup path relative to $HOME.
 */
/**
 * @param {DbBackupOptions} opts
 * @returns {{ script: string, file: string }}
 */
function dbBackupScript({ engine, host, user, db, dir, keep, timestamp }) {
  assertSafeRemotePath(dir);
  validateHost(host);
  validateDbIdentifier(user, 'db_user');
  validateDbIdentifier(db, 'db_name');
  const ext = engine === 'mysql' ? 'sql.gz' : 'dump';
  const file = assertSafeRemotePath(`${dir}/${db}-${timestamp}.${ext}`);
  const parts = ['set -e', 'umask 077', 'cd', `mkdir -p ${dir}`];
  if (engine === 'mysql') {
    const raw = file.replace(/\.gz$/, '');
    parts.push(
      'test -f .my.cnf || { echo "~/.my.cnf with [client] user and password not found on the server" >&2; exit 1; }',
      privateFileCheck('.my.cnf'),
      // MyDevil ships the MySQL 8 client. --set-gtid-purged=OFF keeps GTID statements out of the dump
      // (they make a restore fail on a shared account); --column-statistics=0 avoids an error against
      // MariaDB/MySQL 5.7 servers. "--loose-" makes clients that do not know an option skip it.
      // A failed or empty dump removes what it wrote (mysqldump creates the result file before it
      // connects), so no partial file is left behind or mistaken for a backup.
      `{ mysqldump --host=${host} --user=${user} --single-transaction --quick --routines --triggers ` +
        `--no-tablespaces --loose-set-gtid-purged=OFF --loose-column-statistics=0 --result-file=${raw} ${db} ` +
        `&& test -s ${raw} && gzip ${raw}; } || { rc=$?; rm -f ${raw} ${file}; exit $rc; }`,
    );
  } else if (engine === 'postgresql') {
    parts.push(
      'test -f .pgpass || { echo "~/.pgpass (chmod 600) not found on the server" >&2; exit 1; }',
      privateFileCheck('.pgpass'),
      `{ pg_dump --host=${host} --username=${user} --no-password --format=custom --file=${file} ${db} ` +
        `&& test -s ${file}; } || { rc=$?; rm -f ${file}; exit $rc; }`,
    );
  } else {
    throw new Error(`Unsupported database engine: ${engine}`);
  }
  parts.push(`test -s ${file}`);
  // Retention: newest first, delete everything after the first `keep` finished dumps of this database.
  parts.push(`ls -1t ${dir}/${db}-*.${ext} | tail -n +${keep + 1} | xargs rm -f`);
  return { script: remoteSh(parts.join('; ')), file };
}

/**
 * Fails if a credentials file in $HOME can be read or written by group/others. MySQL silently reads a
 * world-readable ~/.my.cnf (exposing the password to other accounts on a shared server), and libpq
 * silently ignores an insecure ~/.pgpass. `find -perm -MODE` works the same on GNU and BSD.
 */
/**
 * @param {string} name
 * @returns {string}
 */
function privateFileCheck(name) {
  if (!/^\.[a-z]+(?:\.[a-z]+)?$/.test(name)) throw new Error(`Unexpected file name: ${name}`);
  return (
    `if test -n "$(find ${name} \\( -perm -040 -o -perm -020 -o -perm -004 -o -perm -002 \\) -print)"; then ` +
    `echo "~/${name} is readable or writable by other users. Run: chmod 600 ~/${name}" >&2; exit 1; fi`
  );
}

/**
 * @param {{ engine: string, host: string, user: string, db: string, file: string }} opts
 * @returns {string}
 */
function dbRestoreHint({ engine, host, user, db, file }) {
  return engine === 'mysql'
    ? `gunzip -c ${file} | mysql --host=${host} --user=${user} ${db}`
    : `pg_restore --host=${host} --username=${user} --no-password --clean --if-exists --dbname=${db} ${file}`;
}

/**
 * @returns {string}
 */
function randomToken() {
  return crypto.randomBytes(16).toString('hex');
}

export {
  getInput,
  getBooleanInput,
  getMultilineInput,
  escapeData,
  setSecret,
  info,
  setFailed,
  saveState,
  getState,
  validateHost,
  validateSshHost,
  validateDomain,
  validatePort,
  validateUsername,
  validateTarget,
  resolveSource,
  ALWAYS_EXCLUDED,
  validateExcludes,
  opensshCipherName,
  normalizePrivateKey,
  normalizeKnownHosts,
  sshOptions,
  localSshOptions,
  writeKeyFiles,
  childEnv,
  runProcess,
  quoteForRsyncShell,
  buildRsyncArgs,
  assertSafeRemotePath,
  remoteSh,
  atomicPaths,
  refersToLiveDir,
  validateAtomicExcludes,
  atomicCarryOverScript,
  validatePreserve,
  atomicPrepareScript,
  atomicPreserveScript,
  atomicSwapScript,
  validateWarmupUrl,
  setOutput,
  validateDbEngine,
  validateDbIdentifier,
  validateBackupDir,
  validateBackupKeep,
  backupTimestamp,
  dbBackupScript,
  dbRestoreHint,
  randomToken,
};
