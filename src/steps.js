// @ts-check
// The steps of a deployment, always in this order (the contract of milestone M1, docs/steps.md). A deployment
// is a list of these steps, each either run or skipped with a reason; nothing runs outside a step. Progress is
// reported as events, which the action shows as log groups and the CLI as text (or, later, as JSON lines).
import { MddError } from './errors.js';
import { escapeData } from './workflow.js';

/** The step names, in the order they run. */
const STEP_NAMES = Object.freeze([
  'preflight',
  'upload',
  'shared',
  'prepare',
  'migrate',
  'activate',
  'after_activate',
  'restart',
  'health',
  'cleanup',
]);

/**
 * @typedef {{ type: 'step_start', step: string, index: number, total: number }
 *   | { type: 'step_end', step: string, ms: number, ok: boolean, code?: string }
 *   | { type: 'step_skip', step: string, reason: string, plan?: string }
 *   | { type: 'warning', message: string, code?: string }
 *   | { type: 'rollback', from: string, to: string, ok: boolean }} StepEvent
 *
 * A dry run reports the steps it does not run as step_skip with reason "dry run" and `plan`: what the step
 * would do in a real deployment.
 */

/**
 * One planned step: `run` when it does something in this deployment, otherwise `skip` with the reason.
 *
 * `lazy` decides at the step's turn, e.g. from what preflight found on the server.
 *
 * `plan` says what the step does, for a dry run: "run prepare_command in …".
 *
 * @typedef {{ run?: () => Promise<void>, skip?: string, plan?: () => string }} StepChoice
 * @typedef {StepChoice & { name: string, lazy?: () => StepChoice }} Step
 */

/**
 * Runs the steps in the fixed order and reports each one. A failing step ends the deployment: its error is
 * rethrown after a step_end event with ok: false, and the later steps do not run.
 *
 * @param {Step[]} steps one entry per name in STEP_NAMES, in that order
 * @param {(event: StepEvent) => void} emit
 * @param {() => number} [now]
 * @returns {Promise<void>}
 */
async function runSteps(steps, emit, now = Date.now) {
  const names = steps.map((s) => s.name);
  if (names.join() !== STEP_NAMES.join()) {
    throw new MddError('MDD-902', `Steps out of order: ${names.join(', ')}`); // a bug in the caller, never user input
  }
  for (const [i, planned] of steps.entries()) {
    const step = planned.lazy ? { name: planned.name, ...planned.lazy() } : planned;
    if (!step.run) {
      const plan = step.plan?.();
      emit({ type: 'step_skip', step: step.name, reason: step.skip ?? 'nothing to do', ...(plan ? { plan } : {}) });
      continue;
    }
    emit({ type: 'step_start', step: step.name, index: i + 1, total: steps.length });
    const t0 = now();
    try {
      await step.run();
    } catch (err) {
      const code = /** @type {{ code?: unknown }} */ (err)?.code;
      emit({ type: 'step_end', step: step.name, ms: now() - t0, ok: false, ...(typeof code === 'string' ? { code } : {}) });
      throw err;
    }
    emit({ type: 'step_end', step: step.name, ms: now() - t0, ok: true });
  }
}

/**
 * The step as a dry run shows it: not run, but with what it would do (or why it would be skipped).
 *
 * @param {Step} planned
 * @returns {Step}
 */
function previewStep(planned) {
  return {
    name: planned.name,
    lazy: () => {
      const step = planned.lazy ? planned.lazy() : planned;
      if (!step.run) return { skip: step.skip };
      const plan = step.plan?.() ?? 'run';
      return { skip: 'dry run', plan: () => plan };
    },
  };
}

/**
 * Turns step events into log lines. With `groups` (on a GitHub runner) each step that runs becomes a
 * collapsible log group and a warning a workflow annotation (escaped); otherwise a short header line and
 * "Warning: …".
 *
 * @param {(line: string) => void} write
 * @param {{ groups: boolean }} opts
 * @returns {(event: StepEvent) => void}
 */
function stepLogger(write, { groups }) {
  return (e) => {
    if (e.type === 'step_start') {
      write(groups ? `::group::${e.step} (${e.index}/${e.total})` : `==> ${e.step} (${e.index}/${e.total})`);
    } else if (e.type === 'step_end') {
      const secs = (e.ms / 1000).toFixed(1);
      if (groups) write('::endgroup::');
      write(e.ok ? `    ${e.step}: done in ${secs} s` : `    ${e.step}: failed after ${secs} s${e.code ? ` (${e.code})` : ''}`);
    } else if (e.type === 'rollback') {
      write(`${groups ? '::warning::' : 'Warning: '}Automatic rollback from release ${e.from} to ${e.to}: ${e.ok ? 'done' : 'not completed'}`);
    } else if (e.type === 'warning') {
      write(groups ? `::warning::${escapeData(e.message)}` : `Warning: ${e.message}`);
    } else if (e.plan) {
      write(`    ${e.step}: ${e.reason}, would ${e.plan}`);
    } else {
      write(`    ${e.step}: skipped (${e.reason})`);
    }
  };
}

export { STEP_NAMES, runSteps, previewStep, stepLogger };
