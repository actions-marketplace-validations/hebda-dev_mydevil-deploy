#!/usr/bin/env node
// CLI entry point: `npx mydevil-deploy --host ... --username ... --target ...`.
// Same settings, validation and deployment flow as the GitHub Action (src/deploy.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as lib from '../src/lib.js';
import { readConfig, deploy, DEFAULT_EXCLUDES } from '../src/deploy.js';
import { runInit } from '../src/init.js';

const PKG = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
const IN_GITHUB_ACTIONS = process.env.GITHUB_ACTIONS === 'true';

// Settings by action input name. --kebab-case on the command line, snake_case in --config.
const STRING_SETTINGS = [
  'host', 'port', 'username', 'source', 'target', 'warmup_url', 'post_deploy_command', 'migrate_command',
  'db_backup', 'db_host', 'db_name', 'db_user', 'db_backup_dir', 'db_backup_keep', 'restart_domain',
];
const BOOLEAN_SETTINGS = ['delete', 'atomic', 'dry_run'];
const LIST_SETTINGS = ['exclude', 'preserve'];
const ALL_SETTINGS = new Set([...STRING_SETTINGS, ...BOOLEAN_SETTINGS, ...LIST_SETTINGS]);
// Secrets never come from a config file (it tends to end up in the repository).
const SECRET_SETTINGS = new Set(['ssh_private_key', 'known_hosts']);

const flag = (name) => name.replace(/_/g, '-');

const HELP = `Usage: mydevil-deploy --host <host> --username <login> --target <dir> [options]
       mydevil-deploy --config <file> [options]
       mydevil-deploy init [--output <file>] [--force]

Deploys a local directory to MyDevil.net via rsync over SSH (unofficial).

Connection:
  --host <host>                MyDevil SSH server, e.g. s1.mydevil.net, or a Host alias
                               from ~/.ssh/config (not with MYDEVIL_SSH_KEY)
  --port <port>                SSH port (default 22)
  --username, -u <login>       MyDevil account login
  --identity, -i <file>        Private key to use (default: ssh-agent / ~/.ssh/config)
  --known-hosts <file>         known_hosts file to verify the server with
                               (default: ~/.ssh/known_hosts; verification is always strict)

What and where:
  --source <dir>               Local directory to upload, inside the current directory (default .)
  --target <dir>               Target directory on the server, relative to $HOME or absolute
  --exclude <pattern>          rsync --exclude pattern; repeatable. Replaces the default (${DEFAULT_EXCLUDES.join(', ')});
                               .git is always excluded
  --delete                     Delete files on the server that do not exist in the source
  --atomic                     Upload to <target>.next and swap it in (previous kept in <target>.prev)
  --preserve <path>            Atomic mode: server copy of this path wins (e.g. .env); repeatable
  --dry-run, -n                Only show what would change

After the upload (run on the server):
  --post-deploy-command <cmd>  e.g. "/usr/local/bin/npm24 ci --omit=dev"
  --migrate-command <cmd>      e.g. "/usr/local/bin/npx24 prisma migrate deploy"
  --db-backup <engine>         none | mysql | postgresql — backup right before migrations
  --db-host, --db-name, --db-user, --db-backup-dir, --db-backup-keep
  --restart-domain <domain>    Run "devil www restart <domain>"
  --warmup-url <url>           Request this URL afterwards (cold start + smoke test)

Setup:
  init                         Ask for each setting (with a short explanation) and write a config
                               file; --output <file> (default mydevil-deploy.json), --force to overwrite

Other:
  --config, -c <file>          JSON file with the settings above (snake_case keys, e.g. "dry_run");
                               command-line options override it
  --help, -h                   Show this help
  --version, -v                Show the version

CI without ssh-agent: set MYDEVIL_SSH_KEY (private key) and MYDEVIL_KNOWN_HOSTS (known_hosts
entries); the key is written to a temporary 0600 file and removed afterwards, and ~/.ssh/config
is ignored — the same isolation as the GitHub Action.
`;

let tmpDir = null;
let currentChild = null;

function cleanup() {
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
}

function fail(msg) {
  if (IN_GITHUB_ACTIONS) lib.setFailed(msg);
  else process.stderr.write(`mydevil-deploy: error: ${msg}\n`);
  process.exitCode = 1;
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (currentChild && currentChild.exitCode === null && currentChild.signalCode === null) {
      try {
        currentChild.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
    cleanup();
    fail(`Deployment cancelled (${sig})`);
    process.exit(1);
  });
}

function parseCommandLine(argv) {
  const options = {
    identity: { type: 'string', short: 'i' },
    'known-hosts': { type: 'string' },
    config: { type: 'string', short: 'c' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  };
  for (const n of STRING_SETTINGS) options[flag(n)] = { type: 'string' };
  for (const n of BOOLEAN_SETTINGS) options[flag(n)] = { type: 'boolean' };
  for (const n of LIST_SETTINGS) options[flag(n)] = { type: 'string', multiple: true };
  options.username.short = 'u';
  options['dry-run'].short = 'n';
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values;
  } catch (e) {
    throw new Error(`${e.message}\nRun "mydevil-deploy --help" for usage.`);
  }
}

function readConfigFile(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read config file ${file}: ${e.message}`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Config file ${file} must contain a JSON object`);
  }
  for (const key of Object.keys(data)) {
    if (SECRET_SETTINGS.has(key)) {
      throw new Error(`${key} must not be stored in a config file — use ssh-agent, --identity or MYDEVIL_SSH_KEY`);
    }
    if (!ALL_SETTINGS.has(key)) throw new Error(`Unknown setting in ${file}: ${key}`);
  }
  return data;
}

/** Settings from the config file, overridden by the command line. Keys are action input names. */
function mergeSettings(args) {
  const settings = args.config ? readConfigFile(args.config) : {};
  for (const n of ALL_SETTINGS) {
    if (args[flag(n)] !== undefined) settings[n] = args[flag(n)];
  }
  return settings;
}

function accessor(settings) {
  const str = (name, { required = false } = {}) => {
    const v = settings[name];
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number') {
      throw new Error(`${name} must be a string`);
    }
    const s = v === undefined || v === null ? '' : String(v).trim();
    if (required && s === '') throw new Error(`Missing required option: --${flag(name)}`);
    return s;
  };
  const bool = (name) => {
    const v = settings[name];
    if (v === undefined || v === false || v === 'false') return false;
    if (v === true || v === 'true') return true;
    throw new Error(`${name} must be true or false`);
  };
  const list = (name) => {
    const v = settings[name];
    if (v === undefined || v === null) return null;
    const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : null;
    if (!items || items.some((x) => typeof x !== 'string')) throw new Error(`${name} must be a list of strings`);
    return items.map((s) => s.trim()).filter((s) => s !== '' && !s.startsWith('#'));
  };
  return { str, bool, list };
}

/** Absolute path to an existing local file; rejected if ssh could not take it as one option value. */
function localFile(file, what) {
  const abs = path.resolve(file);
  if (/\s/.test(abs)) throw new Error(`${what} path must not contain whitespace: ${abs}`);
  if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) throw new Error(`${what} not found: ${abs}`);
  return abs;
}

async function init(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        output: { type: 'string', short: 'o', default: 'mydevil-deploy.json' },
        force: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    throw new Error(`${e.message}\nRun "mydevil-deploy --help" for usage.`);
  }
  if (args.help) return void process.stdout.write(HELP);
  await runInit({
    input: process.stdin,
    output: process.stdout,
    cwd: process.cwd(),
    file: args.output,
    force: Boolean(args.force),
    // The config is meant for this CLI, which may run in local mode, so a ~/.ssh/config alias is fine.
    validate: (settings) => readConfig(accessor(settings), { allowHostAlias: true }),
  });
}

async function main() {
  if (process.argv[2] === 'init') return init(process.argv.slice(3));
  const args = parseCommandLine(process.argv.slice(2));
  if (args.help) return void process.stdout.write(HELP);
  if (args.version) return void process.stdout.write(`${PKG.version}\n`);
  if (process.platform === 'win32') {
    throw new Error('Windows is not supported — run mydevil-deploy from WSL, Linux or macOS');
  }

  const settings = mergeSettings(args);
  // ~/.ssh/config (and with it a Host alias) only applies in local mode, not with MYDEVIL_SSH_KEY.
  const cfg = readConfig(accessor(settings), { allowHostAlias: !process.env.MYDEVIL_SSH_KEY });
  const cwd = process.cwd();
  const sourceDir = lib.resolveSource(accessor(settings).str('source') || '.', cwd, 'the current directory');

  let sshOpts;
  let interactive = false;
  const envKey = process.env.MYDEVIL_SSH_KEY;
  if (envKey) {
    // CI mode: same isolation as the GitHub Action.
    if (args.identity) throw new Error('Use either MYDEVIL_SSH_KEY or --identity, not both');
    if (IN_GITHUB_ACTIONS) lib.setSecret(envKey);
    const privateKey = lib.normalizePrivateKey(envKey);
    const knownHostsText = args['known-hosts']
      ? fs.readFileSync(localFile(args['known-hosts'], 'known_hosts file'), 'utf8')
      : process.env.MYDEVIL_KNOWN_HOSTS;
    if (!knownHostsText) throw new Error('MYDEVIL_SSH_KEY requires MYDEVIL_KNOWN_HOSTS or --known-hosts');
    const knownHosts = lib.normalizeKnownHosts(knownHostsText);
    tmpDir = lib.writeKeyFiles(os.tmpdir(), { privateKey, knownHosts });
    sshOpts = lib.sshOptions({
      keyFile: path.join(tmpDir, 'id_deploy'),
      knownHostsFile: path.join(tmpDir, 'known_hosts'),
      port: cfg.port,
    });
  } else {
    sshOpts = lib.localSshOptions({
      port: cfg.port,
      identityFile: args.identity ? localFile(args.identity, 'Identity file') : '',
      knownHostsFile: args['known-hosts'] ? localFile(args['known-hosts'], 'known_hosts file') : '',
    });
    // Let ssh ask for a key passphrase / confirm an agent key when a person is at the terminal.
    interactive = Boolean(process.stdin.isTTY);
  }

  const run = (cmd, cmdArgs) =>
    lib
      .runProcess(cmd, cmdArgs, {
        stopCommands: IN_GITHUB_ACTIONS,
        interactive,
        agent: !envKey,
        onSpawn: (child) => {
          currentChild = child;
        },
      })
      .finally(() => {
        currentChild = null;
      });

  const result = await deploy({
    cfg,
    sourceDir,
    baseDir: cwd,
    sshOpts,
    io: { run, info: lib.info, setOutput: lib.setOutput },
  });
  if (result.dbBackupFile) lib.info(`Database backup file: ~/${result.dbBackupFile}`);
}

main()
  .catch((err) => fail(err && err.message ? err.message : String(err)))
  .finally(cleanup);
