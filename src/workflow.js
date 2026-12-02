// @ts-check
// Minimal GitHub Actions runner API (replaces @actions/core): inputs, workflow commands, outputs and state.
// Everything written to stdout here is read by the runner, so user data is always escaped.
import fs from 'node:fs';
import { MddError } from './errors.js';

/** @typedef {{ required?: boolean, env?: NodeJS.ProcessEnv }} InputOptions */

/**
 * @param {string} name
 * @param {InputOptions} [opts]
 * @returns {string}
 */
function getInput(name, { required = false, env = process.env } = {}) {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const value = (env[key] || '').trim();
  if (required && value === '') {
    throw new MddError('MDD-101', `Missing required input: ${name}`);
  }
  return value;
}

/**
 * @param {string} name
 * @param {InputOptions} [opts]
 * @returns {boolean}
 */
function getBooleanInput(name, opts) {
  const value = getInput(name, opts).toLowerCase();
  if (value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new MddError('MDD-102', `Input ${name} must be "true" or "false"`);
}

/**
 * @param {string} name
 * @param {InputOptions} [opts]
 * @returns {string[]}
 */
function getMultilineInput(name, opts) {
  return getInput(name, opts)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s !== '' && !s.startsWith('#'));
}

// Escape data in workflow commands — prevents command injection.
/**
 * @param {unknown} s
 * @returns {string}
 */
function escapeData(s) {
  return String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/**
 * Masks the value line by line. The command carries the secret itself, so `out` must be a stream the runner
 * reads, never one a caller saves: the CLI with --json keeps stdout for JSON lines and passes stderr.
 *
 * @param {unknown} value
 * @param {NodeJS.WritableStream} [out]
 */
function setSecret(value, out = process.stdout) {
  for (const line of String(value).split(/\r?\n/)) {
    if (line.trim() !== '') out.write(`::add-mask::${escapeData(line)}\n`);
  }
}

/**
 * @param {string} msg
 */
function info(msg) {
  process.stdout.write(`${msg}\n`);
}

/**
 * @param {string} msg
 * @param {NodeJS.WritableStream} [out] as in setSecret
 */
function setFailed(msg, out = process.stdout) {
  process.exitCode = 1;
  out.write(`::error::${escapeData(msg)}\n`);
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) fs.appendFileSync(file, `${name}=${String(value).replace(/[\r\n]/g, '')}\n`);
}

/**
 * Appends Markdown to the job summary ($GITHUB_STEP_SUMMARY); the caller escapes user data (src/report.js).
 *
 * @param {string} markdown
 */
function appendSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) fs.appendFileSync(file, markdown);
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function saveState(name, value) {
  const file = process.env.GITHUB_STATE;
  if (file) fs.appendFileSync(file, `${name}=${String(value).replace(/[\r\n]/g, '')}\n`);
}

/**
 * @param {string} name
 * @returns {string}
 */
function getState(name) {
  return process.env[`STATE_${name}`] || '';
}

export {
  getInput,
  getBooleanInput,
  getMultilineInput,
  escapeData,
  setSecret,
  info,
  setFailed,
  setOutput,
  appendSummary,
  saveState,
  getState,
};
