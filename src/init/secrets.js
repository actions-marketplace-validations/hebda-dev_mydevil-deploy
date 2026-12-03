// @ts-check
// Handing a deploy key to the CI platform (decision M3-D11): gh and glab read the private key from stdin, so it
// is never an argument (visible in a process list) or printed. Without those tools, the key goes to a 0600 file
// only when the user asked for one (--key-file); otherwise no key is made at all.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { MddError } from '../errors.js';

/** The environment of gh and glab: the user's own (their login), without this tool's secrets. */
function toolEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('MYDEVIL_')) delete env[k];
  return env;
}

/** @param {string} tool */
function hasTool(tool) {
  return spawnSync(tool, ['--version'], { stdio: 'ignore', env: toolEnv(), timeout: 10000 }).status === 0;
}

/**
 * Runs gh or glab with `input` on stdin; resolves with stdout, rejects with the tool's own message.
 *
 * @param {string} tool
 * @param {string[]} args
 * @param {{ cwd: string, input?: string }} opts
 * @returns {Promise<string>}
 */
function runTool(tool, args, { cwd, input = '' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { cwd, env: toolEnv(), stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (err += b));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', (e) => reject(new MddError('MDD-204', `Cannot start ${tool}: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      // The tool's message, without anything that could be the key (it was never in the arguments).
      else reject(new MddError('MDD-605', `${tool} ${args.slice(0, 2).join(' ')} failed: ${err.trim().split('\n').slice(-1)[0] || `exit ${code}`}`));
    });
  });
}

/**
 * Stores the private key as a CI secret of the environment. Returns a short description of where it went.
 *
 * @param {{ ci: string, env: string, privateKey: string, cwd: string }} o
 * @returns {Promise<string>}
 */
async function storeSecret({ ci, env, privateKey, cwd }) {
  if (ci === 'github') {
    // An environment secret needs the environment; PUT creates it or leaves it as it is.
    await runTool('gh', ['api', '--method', 'PUT', `repos/{owner}/{repo}/environments/${env}`, '--silent'], { cwd });
    await runTool('gh', ['secret', 'set', 'MYDEVIL_SSH_KEY', '--env', env], { cwd, input: privateKey });
    return `GitHub environment secret MYDEVIL_SSH_KEY (${env})`;
  }
  if (ci === 'gitlab') {
    // --raw: GitLab never expands $VARIABLE references inside the key.
    await runTool('glab', ['variable', 'set', 'MYDEVIL_SSH_KEY_FILE', '--type', 'file', '--protected', '--raw', '--scope', env], { cwd, input: privateKey });
    return `GitLab File variable MYDEVIL_SSH_KEY_FILE (protected, ${env})`;
  }
  throw new MddError('MDD-605', `No tool stores secrets for ${ci}`);
}

/** The CLI that can store secrets for a platform, if it is installed. @param {string} ci */
function secretTool(ci) {
  const tool = ci === 'github' ? 'gh' : ci === 'gitlab' ? 'glab' : '';
  return tool && hasTool(tool) ? tool : '';
}

/**
 * Writes the private key to a new 0600 file the user asked for (never over an existing file).
 *
 * @param {string} file
 * @param {string} privateKey
 */
function writeKeyFile(file, privateKey) {
  try {
    fs.writeFileSync(file, privateKey, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    throw new MddError('MDD-605', `Cannot write the key file ${file}: ${/** @type {Error} */ (e).message}`);
  }
}

export { storeSecret, secretTool, writeKeyFile, toolEnv };
