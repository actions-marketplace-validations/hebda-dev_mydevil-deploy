// GitHub Action entry point: reads INPUT_*, writes the SSH key to RUNNER_TEMP and runs deploy().
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as lib from './lib.js';
import { readConfig, deploy } from './deploy.js';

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
    lib.setFailed(`Deployment cancelled (${sig})`);
    process.exit(1);
  });
}

/**
 * Runs a program without a shell. Its output is wrapped in ::stop-commands::,
 * so e.g. a malicious file name cannot trigger a runner workflow command.
 */
function run(cmd, args) {
  return lib.runProcess(cmd, args, {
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
    throw new Error('Windows runners are not supported — use a Linux or macOS runner (e.g. ubuntu-latest)');
  }

  // --- Inputs and validation ----------------------------------------------
  const rawKey = lib.getInput('ssh_private_key', { required: true });
  lib.setSecret(rawKey);
  const privateKey = lib.normalizePrivateKey(rawKey);
  const knownHosts = lib.normalizeKnownHosts(lib.getInput('known_hosts', { required: true }));

  const cfg = readConfig({
    str: (name, opts) => lib.getInput(name, opts),
    bool: (name) => lib.getBooleanInput(name),
    list: (name) => lib.getMultilineInput(name),
  });
  const workspace = process.env.GITHUB_WORKSPACE;
  const sourceDir = lib.resolveSource(lib.getInput('source') || '.', workspace);

  // --- Temporary key files (0700 / 0600) ------------------------------------
  const base = process.env.RUNNER_TEMP;
  if (!base) throw new Error('RUNNER_TEMP is not set — this action must run on a GitHub Actions runner');
  tmpDir = lib.writeKeyFiles(base, { privateKey, knownHosts });
  lib.saveState('tmp_dir', tmpDir);

  const sshOpts = lib.sshOptions({
    keyFile: path.join(tmpDir, 'id_deploy'),
    knownHostsFile: path.join(tmpDir, 'known_hosts'),
    port: cfg.port,
  });

  await deploy({
    cfg,
    sourceDir,
    baseDir: workspace,
    sshOpts,
    io: { run, info: lib.info, setOutput: lib.setOutput },
  });
}

main()
  .catch((err) => lib.setFailed(err && err.message ? err.message : String(err)))
  .finally(cleanup);
