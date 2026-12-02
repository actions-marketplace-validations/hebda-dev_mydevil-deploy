// The GitLab CI template stays readable by the integration test's parser (test/integration/gitlab-job.js), which
// runs its job in its image: the image pinned by digest, and the commands the job is known to need.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { jobScript, parseGitlabJob } from './integration/gitlab-job.js';

const job = parseGitlabJob(fs.readFileSync(path.join(import.meta.dirname, '..', 'ci', 'gitlab.yml'), 'utf8'));

test('ci/gitlab.yml: the job, its pinned image, variables and commands', () => {
  assert.match(job.image, /^node:\d+\.\d+\.\d+-alpine@sha256:[0-9a-f]{64}$/);
  assert.equal(job.variables.MYDEVIL_CONFIG, 'mydevil-deploy.json');
  assert.deepEqual(job.beforeScript, ['apk add --no-cache rsync openssh-client']);
  assert.ok(job.script.at(-1).includes('npx --yes "mydevil-deploy@$MYDEVIL_DEPLOY_VERSION"'));
  assert.ok(job.script.some((l) => l.includes('test -f "$MYDEVIL_SSH_KEY_FILE"')));
});

test('the job script: variables as overridable defaults, stops at the first failing line', { skip: spawnSync('sh', ['-c', 'true']).status !== 0 }, () => {
  const fake = { image: 'x', variables: { A: 'one', B: '$HOME' }, beforeScript: ['echo "a=$A b=$B"'], script: ['false', 'echo never'] };
  const r = spawnSync('sh', ['-c', jobScript(fake)], { encoding: 'utf8', env: { PATH: process.env.PATH, A: 'set' } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^a=set b=\$HOME$/m);
  assert.doesNotMatch(r.stdout, /^never$/m);
  assert.equal(spawnSync('sh', ['-n', '-c', jobScript(job)]).status, 0);
});
