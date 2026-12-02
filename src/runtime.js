// @ts-check
// Runtimes and placeholders (design: m3-config-presets-plan.md, M3-D6 and M3-D7). The config file's `runtime`
// object pins language versions ({ "php": "8.4" }); placeholders such as {php} or {npm} in the commands become the
// absolute paths of those versions on the server, because the unnumbered `php`, `node` and `npm` there are old
// defaults. The versions that exist on MyDevil come from data/mydevil-facts.json, shipped with the package, so
// everything here is checked before connecting.
import fs from 'node:fs';
import { MddError } from './errors.js';

/**
 * @typedef {{ default: string, versions: string[] }} RuntimeFacts
 * @typedef {{ verified: string, source: string, bin_dir: string, runtimes: Record<string, RuntimeFacts> }} Facts
 */

/** @type {Facts | undefined} */
let cached;

/** @returns {Facts} */
function facts() {
  cached ??= JSON.parse(fs.readFileSync(new URL('../data/mydevil-facts.json', import.meta.url), 'utf8'));
  return /** @type {Facts} */ (cached);
}

/** The settings that run on the server and may hold placeholders. */
const COMMAND_SETTINGS = Object.freeze(['prepare_command', 'migrate_command', 'after_activate_command']);

/**
 * Each placeholder: the runtime it needs and what it becomes, from the binary directory and the version.
 * Composer has no numbered binaries, so it runs with the chosen PHP. Only the default Python has pip on MyDevil (the
 * numbered ones have no pip module), so {pip} is that pip working for the chosen Python (pip --python, pip 22.3+).
 *
 * @type {Readonly<Record<string, { runtime: string, expand: (bin: string, v: string) => string }>>}
 */
const PLACEHOLDERS = Object.freeze({
  node: { runtime: 'node', expand: (bin, v) => `${bin}/node${v}` },
  npm: { runtime: 'node', expand: (bin, v) => `${bin}/npm${v}` },
  npx: { runtime: 'node', expand: (bin, v) => `${bin}/npx${v}` },
  php: { runtime: 'php', expand: (bin, v) => `${bin}/php${v.replace('.', '')}` },
  composer: { runtime: 'php', expand: (bin, v) => `${bin}/php${v.replace('.', '')} ${bin}/composer` },
  python: { runtime: 'python', expand: (bin, v) => `${bin}/python${v}` },
  pip: { runtime: 'python', expand: (bin, v) => `${bin}/pip --python ${bin}/python${v}` },
});

// {name} in lowercase; ${name} is shell parameter expansion and stays as it is.
const PLACEHOLDER_RE = /(?<!\$)\{([a-z][a-z0-9_]*)\}/g;

/**
 * Checks the `runtime` object of a config file against the MyDevil facts.
 *
 * @param {unknown} raw
 * @param {string} where for messages
 * @returns {Record<string, string>}
 */
function validateRuntime(raw, where) {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MddError('MDD-130', `runtime in ${where} must be an object such as { "php": "8.4" }`);
  }
  const known = facts().runtimes;
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, version] of Object.entries(raw)) {
    const f = known[name];
    if (!f) throw new MddError('MDD-130', `Unknown runtime in ${where}: ${name} (known: ${Object.keys(known).join(', ')})`);
    if (typeof version !== 'string') {
      throw new MddError('MDD-130', `runtime.${name} in ${where} must be a string, e.g. "${f.default}" (in quotes)`);
    }
    if (!f.versions.includes(version)) {
      throw new MddError('MDD-130', `${name} ${version} is not available on MyDevil (${where}); available: ${f.versions.join(', ')}`);
    }
    out[name] = version;
  }
  return out;
}

/**
 * Replaces the placeholders of one command. An unknown placeholder, or one whose runtime is not set, is an error.
 *
 * @param {string} command
 * @param {Record<string, string>} runtime
 * @param {string} name the setting, for messages
 * @returns {string}
 */
function expandPlaceholders(command, runtime, name) {
  const bin = facts().bin_dir;
  return command.replace(PLACEHOLDER_RE, (_, key) => {
    const p = PLACEHOLDERS[key];
    if (!p) {
      throw new MddError('MDD-131', `Unknown placeholder {${key}} in ${name}; known: ${Object.keys(PLACEHOLDERS).map((k) => `{${k}}`).join(', ')}`);
    }
    const v = runtime[p.runtime];
    if (!v) throw new MddError('MDD-131', `{${key}} in ${name} needs runtime.${p.runtime} in the config file, e.g. "runtime": { "${p.runtime}": "${facts().runtimes[p.runtime].default}" }`);
    return p.expand(bin, v);
  });
}

export { COMMAND_SETTINGS, PLACEHOLDERS, facts, validateRuntime, expandPlaceholders };
