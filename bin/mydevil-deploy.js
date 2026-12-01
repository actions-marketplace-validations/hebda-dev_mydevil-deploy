#!/usr/bin/env node
// CLI entry point: `npx mydevil-deploy --host ... --username ... --target ...`.
// Same settings, validation and deployment flow as the GitHub Action (src/deploy.js).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { info, setFailed, setOutput, setSecret } from '../src/workflow.js';
import { resolveSource } from '../src/validate.js';
import { localSshOptions, normalizeKnownHosts, normalizePrivateKey, runProcess, sshOptions, writeKeyFiles } from '../src/ssh.js';
import { readConfig, deploy, unlock, releases } from '../src/deploy.js';
import { stepLogger } from '../src/steps.js';
import { jsonLines } from '../src/report.js';
import { HELP, parseCommandLine, mergeSettings, accessor, localFile } from '../src/cli.js';
import { runInit } from '../src/init.js';
import { MddError } from '../src/errors.js';
import { exportGitSource } from '../src/git.js';

const PKG = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
const IN_GITHUB_ACTIONS = process.env.GITHUB_ACTIONS === 'true';
// --json: events as JSON lines on stdout; everything else (log lines, ssh and rsync output) goes to stderr.
// Read from argv directly, so that even an error in the options themselves is reported as JSON.
const JSON_MODE = process.argv.slice(2).includes('--json');
const emitJson = jsonLines((text) => process.stdout.write(text));
const say = JSON_MODE ? (/** @type {string} */ msg) => process.stderr.write(`${msg}\n`) : info;

let tmpDir = null;
/** The commit exported for --source-git (removed at the end and on cancellation). */
let gitDir = null;
let currentChild = null;
/** ssh arguments that release the server lock while this run holds it. */
let lockRelease = null;

function cleanup() {
  if (gitDir) {
    fs.rmSync(gitDir, { recursive: true, force: true });
    gitDir = null;
  }
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
}

function fail(msg, code = '') {
  if (JSON_MODE) emitJson({ type: 'error', code, message: msg.replace(/^MDD-\d{3}: /, '') });
  if (IN_GITHUB_ACTIONS) setFailed(msg);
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
    // Release the server lock before a temporary key is removed; bounded, so Ctrl+C never hangs.
    if (lockRelease) spawnSync(lockRelease[0], lockRelease[1], { stdio: 'ignore', timeout: 5000 });
    cleanup();
    fail(`Deployment cancelled (${sig})`);
    process.exit(1);
  });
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
    throw new MddError('MDD-118', `${e.message}\nRun "mydevil-deploy --help" for usage.`);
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
  // mydevil-deploy unlock --force <settings>: removes a lock left by a deployment that was killed.
  // mydevil-deploy releases / rollback [--to <id>] [--yes] <settings>: kept releases (strategy atomic).
  const sub = ['unlock', 'releases', 'rollback'].includes(process.argv[2]) ? process.argv[2] : '';
  const isUnlock = sub === 'unlock';
  const args = parseCommandLine(process.argv.slice(sub ? 3 : 2), { unlock: isUnlock, rollback: sub === 'rollback' });
  if (isUnlock && !args.help && !args.force) {
    throw new MddError('MDD-118', 'unlock removes the lock of another deployment, even a running one; run it with --force');
  }
  if (args.help) return void process.stdout.write(HELP);
  if (args.version) return void process.stdout.write(`${PKG.version}\n`);
  if (process.platform === 'win32') {
    throw new MddError('MDD-121', 'Windows is not supported — run mydevil-deploy from WSL, Linux or macOS');
  }

  const settings = mergeSettings(args);
  // ~/.ssh/config (and with it a Host alias) only applies in local mode, not with MYDEVIL_SSH_KEY.
  const cfg = readConfig(accessor(settings), { allowHostAlias: !process.env.MYDEVIL_SSH_KEY });
  const cwd = process.cwd();
  let sourceDir = resolveSource(accessor(settings).str('source') || '.', cwd, 'the current directory');
  let baseDir = cwd;
  if (args['allow-dirty'] && !cfg.sourceGit) throw new MddError('MDD-118', '--allow-dirty needs --source-git');

  let sshOpts;
  let interactive = false;
  const envKey = process.env.MYDEVIL_SSH_KEY;
  if (envKey) {
    // CI mode: same isolation as the GitHub Action.
    if (args.identity) throw new MddError('MDD-119', 'Use either MYDEVIL_SSH_KEY or --identity, not both');
    if (IN_GITHUB_ACTIONS) setSecret(envKey);
    const privateKey = normalizePrivateKey(envKey);
    const knownHostsText = args['known-hosts']
      ? fs.readFileSync(localFile(args['known-hosts'], 'known_hosts file'), 'utf8')
      : process.env.MYDEVIL_KNOWN_HOSTS;
    if (!knownHostsText) throw new MddError('MDD-119', 'MYDEVIL_SSH_KEY requires MYDEVIL_KNOWN_HOSTS or --known-hosts');
    const knownHosts = normalizeKnownHosts(knownHostsText);
    tmpDir = writeKeyFiles(os.tmpdir(), { privateKey, knownHosts });
    sshOpts = sshOptions({
      keyFile: path.join(tmpDir, 'id_deploy'),
      knownHostsFile: path.join(tmpDir, 'known_hosts'),
      port: cfg.port,
    });
  } else {
    sshOpts = localSshOptions({
      port: cfg.port,
      identityFile: args.identity ? localFile(args.identity, 'Identity file') : '',
      knownHostsFile: args['known-hosts'] ? localFile(args['known-hosts'], 'known_hosts file') : '',
    });
    // Let ssh ask for a key passphrase / confirm an agent key when a person is at the terminal.
    interactive = Boolean(process.stdin.isTTY);
  }

  const run = (cmd, cmdArgs, opts = {}) =>
    runProcess(cmd, cmdArgs, {
      ...opts,
      stopCommands: IN_GITHUB_ACTIONS,
      toStderr: JSON_MODE,
      interactive,
      agent: !envKey,
      onSpawn: (child) => {
        currentChild = child;
      },
    }).finally(() => {
      currentChild = null;
    });

  if (isUnlock) return void (await unlock({ cfg, sshOpts, io: { run, info: say } }));
  if (sub === 'releases') return void showReleases(await releases({ cfg, sshOpts, io: { run, info: say } }));
  let rollback = null;
  if (sub === 'rollback') {
    const to = typeof args.to === 'string' ? args.to : '';
    if (to && !/^[0-9A-Za-z-]{1,64}$/.test(to)) throw new MddError('MDD-128', `--to is not a release id: "${to}"`);
    // A rollback changes the live site: it asks first, unless --yes. Without a terminal there is no one to ask.
    if (!args.yes && !process.stdin.isTTY && !cfg.dryRun) {
      throw new MddError('MDD-409', 'rollback asks for confirmation in a terminal; pass --yes to roll back without asking');
    }
    rollback = { to, confirm: args.yes ? undefined : confirm };
  }

  // --source-git: the committed state (before the upload, so a refusal changes nothing on the server).
  let commit = '';
  if (cfg.sourceGit && sub === '') {
    const exported = await exportGitSource({ sourceDir, run, allowDirty: Boolean(args['allow-dirty']) });
    gitDir = exported.dir;
    for (const line of exported.changes) say(`Warning: not uploaded, not committed: ${line.slice(3)}`);
    say(`source_git: uploading commit ${exported.commit}`);
    ({ sourceDir, commit } = exported);
    baseDir = path.join(gitDir, 'tree');
  }

  const result = await deploy({
    cfg,
    sourceDir,
    baseDir,
    sshOpts,
    io: {
      run,
      info: say,
      setOutput,
      event: JSON_MODE ? emitJson : stepLogger(info, { groups: IN_GITHUB_ACTIONS }),
      // The outputs go to GITHUB_OUTPUT when it is set (inside GitHub Actions), as in the action.
      report: (summary) => {
        if (summary.release_id) setOutput('release_id', summary.release_id);
        setOutput('url', summary.url);
        if (summary.changed_files !== null) setOutput('changed_files', summary.changed_files);
        if (JSON_MODE) emitJson(summary);
      },
      lock: (lockArgs) => {
        lockRelease = lockArgs;
      },
    },
    meta: { owner: `cli ${os.hostname()}`, version: PKG.version, commit },
    rollback,
  });
  if (result.dbBackupFile) say(`Database backup file: ~/${result.dbBackupFile}`);
}

/** Asks a yes/no question in the terminal (on stderr, so that stdout stays JSON with --json). */
async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

/** mydevil-deploy releases: a table, or one JSON object with --json. */
function showReleases(list) {
  if (JSON_MODE) return emitJson({ type: 'releases', releases: list });
  if (list.length === 0) return say('No releases yet.');
  const rows = list.map((r) => [r.live ? '*' : ' ', r.id, r.time || '-', r.commit ? r.commit.slice(0, 12) : '-', r.live ? 'live' : r.failed ? 'failed' : '']);
  const width = (i) => Math.max(...rows.map((r) => r[i].length));
  process.stdout.write(`  ${'ID'.padEnd(width(1))}  ${'TIME'.padEnd(width(2))}  COMMIT\n`);
  for (const r of rows) {
    process.stdout.write(`${r[0]} ${r[1].padEnd(width(1))}  ${r[2].padEnd(width(2))}  ${r[3].padEnd(width(3))}  ${r[4]}`.trimEnd() + '\n');
  }
}

main()
  .catch((err) => fail(err && err.message ? err.message : String(err), typeof err?.code === 'string' && /^MDD-/.test(err.code) ? err.code : ''))
  .finally(cleanup);
