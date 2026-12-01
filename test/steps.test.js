// The step engine (src/steps.js): fixed order, skipped steps with a reason, a failing step stops the rest.
// The end-to-end order for both deployment modes is checked in test/e2e.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { STEP_NAMES, previewStep, runSteps, stepLogger } from '../src/steps.js';
import { MddError } from '../src/errors.js';

const plan = (runs) => STEP_NAMES.map((name) => (runs[name] ? { name, run: runs[name] } : { name, skip: `no ${name}` }));

test('runSteps: runs in the fixed order, reports skipped steps with the reason', async () => {
  const events = [];
  const ran = [];
  await runSteps(
    plan({ upload: async () => ran.push('upload'), cleanup: async () => ran.push('cleanup') }),
    (e) => events.push(e),
    () => 0,
  );
  assert.deepEqual(ran, ['upload', 'cleanup']);
  assert.deepEqual(
    events.map((e) => `${e.type}:${e.step}`),
    STEP_NAMES.flatMap((n) => (n === 'upload' || n === 'cleanup' ? [`step_start:${n}`, `step_end:${n}`] : [`step_skip:${n}`])),
  );
  assert.deepEqual(events.find((e) => e.type === 'step_skip'), { type: 'step_skip', step: 'preflight', reason: 'no preflight' });
  assert.deepEqual(events.find((e) => e.type === 'step_start'), { type: 'step_start', step: 'upload', index: 2, total: 10 });
});

test('runSteps: a failing step reports its code and stops the deployment', async () => {
  const events = [];
  const ran = [];
  await assert.rejects(
    runSteps(
      plan({
        upload: async () => ran.push('upload'),
        migrate: async () => {
          throw new MddError('MDD-402', 'Migration failed');
        },
        activate: async () => ran.push('activate'),
      }),
      (e) => events.push(e),
      () => 0,
    ),
    /MDD-402/,
  );
  assert.deepEqual(ran, ['upload'], 'nothing after the failed step runs');
  assert.deepEqual(events.at(-1), { type: 'step_end', step: 'migrate', ms: 0, ok: false, code: 'MDD-402' });
});

test('runSteps: steps out of order are a bug, not a deployment', async () => {
  const steps = plan({}).reverse();
  await assert.rejects(runSteps(steps, () => {}), /MDD-902: Steps out of order/);
});

test('stepLogger: log groups on a runner, header lines elsewhere', () => {
  for (const groups of [true, false]) {
    const lines = [];
    const log = stepLogger((l) => lines.push(l), { groups });
    log({ type: 'step_start', step: 'upload', index: 2, total: 10 });
    log({ type: 'step_end', step: 'upload', ms: 1500, ok: true });
    log({ type: 'step_skip', step: 'restart', reason: 'restart_domain not set' });
    log({ type: 'step_end', step: 'migrate', ms: 200, ok: false, code: 'MDD-402' });
    assert.deepEqual(
      lines,
      groups
        ? ['::group::upload (2/10)', '::endgroup::', '    upload: done in 1.5 s', '    restart: skipped (restart_domain not set)', '::endgroup::', '    migrate: failed after 0.2 s (MDD-402)']
        : ['==> upload (2/10)', '    upload: done in 1.5 s', '    restart: skipped (restart_domain not set)', '    migrate: failed after 0.2 s (MDD-402)'],
    );
  }
});

test('previewStep: a dry run reports what a step would do, or why it would be skipped, and runs nothing', async () => {
  const events = [];
  let ran = false;
  let decided = false;
  const steps = STEP_NAMES.map((name) => {
    if (name === 'prepare') return previewStep({ name, run: async () => void (ran = true), plan: () => 'run prepare_command' });
    if (name === 'migrate') return previewStep({ name, skip: 'migrate_command not set' });
    // Decided at its turn (after preflight), like restart.
    if (name === 'restart') return previewStep({ name, lazy: () => ((decided = true), { run: async () => void (ran = true), plan: () => 'restart' }) });
    if (name === 'health') return previewStep({ name, run: async () => void (ran = true) });
    return { name, skip: 'other' };
  });
  await runSteps(steps, (e) => events.push(e), () => 0);
  assert.equal(ran, false);
  assert.equal(decided, true);
  const byStep = Object.fromEntries(events.map((e) => [e.step, e]));
  assert.deepEqual(byStep.prepare, { type: 'step_skip', step: 'prepare', reason: 'dry run', plan: 'run prepare_command' });
  assert.deepEqual(byStep.migrate, { type: 'step_skip', step: 'migrate', reason: 'migrate_command not set' });
  assert.equal(byStep.restart.plan, 'restart');
  assert.equal(byStep.health.plan, 'run');

  const lines = [];
  const log = stepLogger((l) => lines.push(l), { groups: false });
  log(byStep.prepare);
  log(byStep.migrate);
  assert.deepEqual(lines, ['    prepare: dry run, would run prepare_command', '    migrate: skipped (migrate_command not set)']);
});
