// The .mydevil-deploy job of ci/gitlab.yml, read without a YAML library (the template is kept simple on
// purpose): its image, its variables, and its before_script and script lines. The integration workflow runs
// those lines in that image, as a GitLab runner would, against the throwaway SSH server.
//
//   node test/integration/gitlab-job.js image    -> the pinned image
//   node test/integration/gitlab-job.js script   -> a POSIX sh script: variables, before_script, script
import fs from 'node:fs';
import path from 'node:path';

const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'ci', 'gitlab.yml');

/**
 * @param {string} text the template
 * @returns {{ image: string, variables: Record<string, string>, beforeScript: string[], script: string[] }}
 */
export function parseGitlabJob(text) {
  const lines = text.split('\n');
  const start = lines.indexOf('.mydevil-deploy:');
  if (start < 0) throw new Error('no .mydevil-deploy job in ci/gitlab.yml');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith(' ')) break;
    body.push(line);
  }
  const image = /^ {2}image: (\S+)$/m.exec(body.join('\n'))?.[1] ?? '';
  /** @param {string} key */
  const block = (key) => {
    const i = body.indexOf(`  ${key}:`);
    if (i < 0) return [];
    const out = [];
    for (const line of body.slice(i + 1)) {
      if (!line.startsWith('    ')) break;
      out.push(line.slice(4));
    }
    return out;
  };
  const list = (/** @type {string} */ key) =>
    block(key).map((l) => {
      if (!l.startsWith('- ')) throw new Error(`${key}: expected "- <command>", got "${l}"`);
      return l.slice(2);
    });
  /** @type {Record<string, string>} */
  const variables = {};
  for (const l of block('variables')) {
    const m = /^([A-Z_][A-Z0-9_]*): "?([^"]*)"?$/.exec(l);
    if (!m) throw new Error(`variables: cannot read "${l}"`);
    variables[m[1]] = m[2];
  }
  return { image, variables, beforeScript: list('before_script'), script: list('script') };
}

/**
 * A POSIX sh script that runs the job like a GitLab runner: the job's variables as defaults (an environment
 * value set by the caller wins, as a project variable would), then each line, stopping at the first failure.
 *
 * @param {ReturnType<typeof parseGitlabJob>} job
 * @returns {string}
 */
export function jobScript(job) {
  const quote = (/** @type {string} */ s) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    'set -e',
    ...Object.entries(job.variables).map(([k, v]) => `: "\${${k}:=${v.replace(/["$`\\]/g, '\\$&')}}"; export ${k}`),
    ...[...job.beforeScript, ...job.script].map((l) => `printf '$ %s\\n' ${quote(l)}\n${l}`),
  ].join('\n');
}

if (process.argv[1] === import.meta.filename) {
  const job = parseGitlabJob(fs.readFileSync(TEMPLATE, 'utf8'));
  const what = process.argv[2];
  if (what === 'image') process.stdout.write(`${job.image}\n`);
  else if (what === 'script') process.stdout.write(`${jobScript(job)}\n`);
  else {
    process.stderr.write('usage: gitlab-job.js image|script\n');
    process.exitCode = 2;
  }
}
