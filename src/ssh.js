// @ts-check
// SSH keys, options and child processes: always argv arrays, never a shell, minimal environment.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MddError } from './errors.js';

/**
 * @typedef {{ stopCommands?: boolean, interactive?: boolean, agent?: boolean,
 *   onSpawn?: (child: import('node:child_process').ChildProcess) => void, capture?: boolean,
 *   captureLimit?: number, toStderr?: boolean, onLine?: (line: string) => void, input?: string }} RunOptions
 */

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
    throw new MddError('MDD-201', 'ssh_private_key is not a valid OpenSSH private key');
  }
  const len = buf.readUInt32BE(magic.length);
  const start = magic.length + 4;
  if (len === 0 || len > 64 || start + len > buf.length) {
    throw new MddError('MDD-201', 'ssh_private_key is not a valid OpenSSH private key');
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
    throw new MddError('MDD-201', 'ssh_private_key does not look like a PEM/OpenSSH private key');
  }
  const encryptedMsg = 'Passphrase-protected keys are not supported — use a dedicated deploy key';
  if (m[1] === 'OPENSSH ') {
    if (opensshCipherName(m[2]) !== 'none') throw new MddError('MDD-202', encryptedMsg);
  } else if (/ENCRYPTED/.test(m[1]) || /^Proc-Type:.*ENCRYPTED/m.test(m[2])) {
    // PKCS#8 "ENCRYPTED PRIVATE KEY" or legacy PEM with a "Proc-Type: 4,ENCRYPTED" header.
    throw new MddError('MDD-202', encryptedMsg);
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
  if (lines.length === 0) throw new MddError('MDD-203', 'known_hosts is empty');
  for (const l of lines) {
    if (l.split(/\s+/).length < 3) throw new MddError('MDD-203', 'Invalid known_hosts entry');
  }
  return `${lines.join('\n')}\n`;
}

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
 * toStderr sends the program's output (and the stop-commands lines) to stderr, keeping stdout for
 * JSON lines (CLI --json). onLine also receives each line of the output that is passed through. input is written
 * to the program's stdin (never to its arguments), for data that must not appear in a process list.
 */
/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {RunOptions} [opts]
 * @returns {Promise<string>} the output, when `capture` is set; otherwise ''
 */
function runProcess(cmd, args, {
  stopCommands = false, interactive = false, agent = false, onSpawn, capture = false, captureLimit = 1024 * 1024,
  toStderr = false, onLine, input,
} = {}) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const out = [];
    let size = 0;
    const sink = toStderr ? process.stderr : process.stdout;
    const token = stopCommands ? randomToken() : null;
    if (token) sink.write(`::stop-commands::${token}\n`);
    const passThrough = !capture && (onLine || toStderr);
    const child = spawn(cmd, args, {
      shell: false,
      // With stopCommands the program's stderr goes through this process, into the same stream as the
      // stop/resume lines: the runner reads stdout and stderr separately, so a line written straight to stderr
      // just before the program exits could otherwise be read after the resume line and run as a command.
      stdio: [input !== undefined ? 'pipe' : interactive ? 'inherit' : 'ignore', capture || onLine ? 'pipe' : toStderr ? 2 : 'inherit', token ? 'pipe' : 'inherit'],
      env: childEnv({ agent }),
    });
    if (onSpawn) onSpawn(child);
    if (token) child.stderr?.on('data', (/** @type {Buffer} */ b) => sink.write(b));
    if (input !== undefined) {
      child.stdin?.on('error', () => {}); // a program that exits early must not crash the tool with EPIPE
      child.stdin?.end(input);
    }
    let partial = '';
    if (passThrough && onLine) {
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (/** @type {string} */ text) => {
        sink.write(text);
        const lines = (partial + text).split('\n');
        partial = lines.pop() ?? '';
        for (const line of lines) onLine(line);
      });
    }
    // Captured output is read by the tool, never printed. 1 MB by default is far more than any devil listing;
    // more than the limit is an error, never a silently shortened answer (the upload guard reads a file list).
    let overflow = false;
    if (capture) child.stdout?.on('data', (/** @type {Buffer} */ b) => {
      size += b.length;
      if (size <= captureLimit) out.push(b);
      else if (!overflow) {
        overflow = true;
        child.kill('SIGTERM');
      }
    });
    let finished = false;
    /** @param {Error} [err] */
    const done = (err) => {
      if (finished) return;
      finished = true;
      if (partial && onLine) onLine(partial);
      // Leading newline: if the child's output did not end with one, the resume command would
      // otherwise land mid-line and the runner would never resume processing workflow commands.
      if (token) sink.write(`\n::${token}::\n`);
      if (err) reject(err);
      else resolve(Buffer.concat(out).toString('utf8'));
    };
    child.on('error', (e) => done(new MddError('MDD-204', `Cannot start ${cmd}: ${e.message}`)));
    child.on('close', (code, signal) => {
      if (overflow) done(new MddError('MDD-205', `${cmd} printed more than ${Math.round(captureLimit / 1024 / 1024)} MB, more than this tool reads`));
      else if (code === 0) done();
      // rsync is the upload; ssh runs the commands on the server.
      else done(new MddError(cmd === 'rsync' ? 'MDD-301' : 'MDD-401', `${cmd} exited with ${code ?? signal}`));
    });
  });
}

/**
 * @returns {string}
 */
function randomToken() {
  return crypto.randomBytes(16).toString('hex');
}

export {
  opensshCipherName,
  normalizePrivateKey,
  normalizeKnownHosts,
  sshOptions,
  localSshOptions,
  writeKeyFiles,
  childEnv,
  runProcess,
  randomToken,
};
