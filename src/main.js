// GitHub Action entry point: reads INPUT_*, writes the SSH key to RUNNER_TEMP and runs deploy().
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getBooleanInput, getInput, getMultilineInput, info, saveState, setFailed, setOutput, setSecret } from './workflow.js';
import { resolveSource } from './validate.js';
import { normalizeKnownHosts, normalizePrivateKey, runProcess, sshOptions, writeKeyFiles } from './ssh.js';
import { readConfig, deploy } from './deploy.js';
import { stepLogger } from './steps.js';
import { RENAMED } from './settings.js';
import { MddError } from './errors.js';

let tmpDir = null;
let currentChild = null;

function cleanup() {
  if (tmpDir) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* post.js will try again */
    }
    tmpDir = null;
  }
}

// On job cancellation also stop the running rsync/ssh and remove the key. This stops the upload; a remote
// command keeps running on the server until it next writes output (one that writes nothing runs to the end),
// because a session without a terminal gets no SIGHUP from sshd when the connection closes.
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
    setFailed(`Deployment cancelled (${sig})`);
    process.exit(1);
  });
}

/**
 * Runs a program without a shell. Its output is wrapped in ::stop-commands::,
 * so e.g. a malicious file name cannot trigger a runner workflow command.
 */
function run(cmd, args, opts = {}) {
  return runProcess(cmd, args, {
    ...opts,
    stopCommands: true,
    onSpawn: (child) => {
      currentChild = child;
    },
  }).finally(() => {
    currentChild = null;
  });
}

async function main() {
  if (process.platform === 'win32') {
    throw new MddError('MDD-121', 'Windows runners are not supported — use a Linux or macOS runner (e.g. ubuntu-latest)');
  }

  // --- Inputs and validation ----------------------------------------------
  const rawKey = getInput('ssh_private_key', { required: true });
  setSecret(rawKey);
  const privateKey = normalizePrivateKey(rawKey);
  const knownHosts = normalizeKnownHosts(getInput('known_hosts', { required: true }));

  // Inputs renamed before 1.0: the runner still passes them (with an "Unexpected input" warning), so say what to use.
  for (const [old, now] of Object.entries(RENAMED)) {
    if (getInput(old) !== '') throw new MddError('MDD-122', `Input ${old} is now ${now}`);
  }
  const cfg = readConfig({
    str: (name, opts) => getInput(name, opts),
    bool: (name) => getBooleanInput(name),
    list: (name) => getMultilineInput(name),
  });
  const workspace = process.env.GITHUB_WORKSPACE;
  const sourceDir = resolveSource(getInput('source') || '.', workspace);

  // --- Temporary key files (0700 / 0600) ------------------------------------
  const base = process.env.RUNNER_TEMP;
  if (!base) throw new MddError('MDD-901', 'RUNNER_TEMP is not set — this action must run on a GitHub Actions runner');
  tmpDir = writeKeyFiles(base, { privateKey, knownHosts });
  saveState('tmp_dir', tmpDir);

  const sshOpts = sshOptions({
    keyFile: path.join(tmpDir, 'id_deploy'),
    knownHostsFile: path.join(tmpDir, 'known_hosts'),
    port: cfg.port,
  });

  await deploy({
    cfg,
    sourceDir,
    baseDir: workspace,
    sshOpts,
    io: { run, info, setOutput, event: stepLogger(info, { groups: true }) },
  });
}

main()
  .catch((err) => setFailed(err && err.message ? err.message : String(err)))
  .finally(cleanup);
