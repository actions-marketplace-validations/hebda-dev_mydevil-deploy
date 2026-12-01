// @ts-check
// Command-line settings of the CLI: options, --help, the --config file and access to the merged values.
// Same settings and validation as the GitHub Action (src/deploy.js reads them through `accessor`).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_EXCLUDES } from './deploy.js';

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

/** @param {string} name */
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

/**
 * @param {string[]} argv
 * @returns {Record<string, string | boolean | (string | boolean)[] | undefined>}
 */
function parseCommandLine(argv) {
  /** @type {Record<string, import('node:util').ParseArgsOptionDescriptor>} */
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
    throw new Error(`${/** @type {Error} */ (e).message}\nRun "mydevil-deploy --help" for usage.`);
  }
}

/**
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
function readConfigFile(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read config file ${file}: ${/** @type {Error} */ (e).message}`);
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

/**
 * Settings from the config file, overridden by the command line. Keys are action input names.
 *
 * @param {Record<string, unknown>} args
 * @returns {Record<string, unknown>}
 */
function mergeSettings(args) {
  /** @type {Record<string, unknown>} */
  const settings = typeof args.config === 'string' ? readConfigFile(args.config) : {};
  for (const n of ALL_SETTINGS) {
    if (args[flag(n)] !== undefined) settings[n] = args[flag(n)];
  }
  return settings;
}

/**
 * The str/bool/list reader that readConfig (src/deploy.js) takes, over merged CLI settings.
 *
 * @param {Record<string, unknown>} settings
 */
function accessor(settings) {
  /** @param {string} name @param {{ required?: boolean }} [opts] */
  const str = (name, { required = false } = {}) => {
    const v = settings[name];
    if (v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number') {
      throw new Error(`${name} must be a string`);
    }
    const s = v === undefined || v === null ? '' : String(v).trim();
    if (required && s === '') throw new Error(`Missing required option: --${flag(name)}`);
    return s;
  };
  /** @param {string} name */
  const bool = (name) => {
    const v = settings[name];
    if (v === undefined || v === false || v === 'false') return false;
    if (v === true || v === 'true') return true;
    throw new Error(`${name} must be true or false`);
  };
  /** @param {string} name */
  const list = (name) => {
    const v = settings[name];
    if (v === undefined || v === null) return null;
    const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : null;
    if (!items || items.some((x) => typeof x !== 'string')) throw new Error(`${name} must be a list of strings`);
    return items.map((s) => s.trim()).filter((s) => s !== '' && !s.startsWith('#'));
  };
  return { str, bool, list };
}

/**
 * Absolute path to an existing local file; rejected if ssh could not take it as one option value.
 *
 * @param {string} file
 * @param {string} what
 * @returns {string}
 */
function localFile(file, what) {
  const abs = path.resolve(file);
  if (/\s/.test(abs)) throw new Error(`${what} path must not contain whitespace: ${abs}`);
  if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) throw new Error(`${what} not found: ${abs}`);
  return abs;
}

export { HELP, parseCommandLine, readConfigFile, mergeSettings, accessor, localFile };
