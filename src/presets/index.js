// @ts-check
// The presets (design: m3-config-presets-plan.md §4, decisions D16 and M3-D5). A config file names one as
// "name@version"; its settings sit between the built-in defaults and the file, and its runtime under the file's.
// A published version never changes: test/fixtures/presets.lock holds the hash of each one.
import fs from 'node:fs';
import path from 'node:path';
import { MddError } from '../errors.js';
import { suggest } from '../settings.js';
import staticV1 from './static@1.js';
import phpV1 from './php@1.js';
import nodeV1 from './node@1.js';
import laravelV1 from './laravel@1.js';
import wordpressV1 from './wordpress@1.js';
import wordpressThemeV1 from './wordpress-theme@1.js';
import wordpressPluginV1 from './wordpress-plugin@1.js';
import djangoV1 from './django@1.js';

/** @typedef {import('./define.js').Preset} Preset */

/** @type {readonly Readonly<Preset>[]} */
const PRESETS = Object.freeze([staticV1, phpV1, nodeV1, laravelV1, wordpressV1, wordpressThemeV1, wordpressPluginV1, djangoV1]);

/** Presets for any site of their kind: init offers them only when no specific preset (laravel…) matches. */
const GENERIC = Object.freeze(['static', 'php', 'node']);

/** @param {Preset} p */
const presetId = (p) => `${p.name}@${p.version}`;

/**
 * The newest version of each preset name.
 *
 * @param {string} name
 * @returns {Readonly<Preset> | undefined}
 */
function latest(name) {
  return PRESETS.filter((p) => p.name === name).sort((a, b) => b.version - a.version)[0];
}

/**
 * The preset a config file names. A name without a version is an error (D16): the newest version today may not be
 * the newest tomorrow, and an upgrade must never change a deployment silently.
 *
 * @param {unknown} raw
 * @param {string} where for messages
 * @returns {Readonly<Preset> | null}
 */
function findPreset(raw, where) {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') throw new MddError('MDD-132', `preset in ${where} must be a string such as "node@1"`);
  const found = PRESETS.find((p) => presetId(p) === raw);
  if (found) return found;
  const name = raw.split('@')[0];
  const newest = latest(name);
  if (newest && !raw.includes('@')) {
    throw new MddError('MDD-132', `preset in ${where} needs a version: "${presetId(newest)}" (a name alone could change with an upgrade)`);
  }
  if (newest) throw new MddError('MDD-132', `No preset ${raw} (${where}); the newest ${name} preset is ${presetId(newest)}`);
  const near = suggest(name, [...new Set(PRESETS.map((p) => p.name))]);
  throw new MddError('MDD-132', `Unknown preset in ${where}: ${raw}${near ? ` (did you mean ${presetId(/** @type {Preset} */ (latest(near)))}?)` : ''}; presets: ${PRESETS.map(presetId).join(', ')}`);
}

/**
 * Checks the settings a preset needs from the user (`requires`), after all layers are merged.
 *
 * @param {Readonly<Preset>} preset
 * @param {Record<string, unknown>} values
 */
function checkRequired(preset, values) {
  for (const [key, { pattern, example }] of Object.entries(preset.requires ?? {})) {
    const v = values[key];
    if (typeof v !== 'string' || !new RegExp(pattern).test(v.trim())) {
      throw new MddError('MDD-132', `preset ${presetId(preset)} needs ${key} like ${example}${typeof v === 'string' && v ? `, not "${v}"` : ''}`);
    }
  }
}

/**
 * What a preset version commits to, as canonical JSON (sorted keys): the hash of this is what presets.lock pins.
 *
 * @param {Preset} p
 * @returns {string}
 */
function canonicalPreset(p) {
  /** @param {unknown} v @returns {unknown} */
  const sort = (v) =>
    Array.isArray(v) ? v.map(sort)
      : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(/** @type {Record<string, unknown>} */ (v)[k])]))
      : v;
  // `requires` only when a preset has it, so the hashes of the presets without it stay what they were.
  return JSON.stringify(sort({ runtime: p.runtime, settings: p.settings, site_type: p.site_type, ...(p.requires ? { requires: p.requires } : {}) }));
}

/**
 * A read-only view of a project directory for detect().
 *
 * @param {string} dir
 * @returns {import('./define.js').ProjectProbe}
 */
function projectProbe(dir) {
  /** @param {string} rel @returns {any} */
  const json = (rel) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
    } catch {
      return null;
    }
  };
  /** @type {any} */
  let pkg;
  return {
    exists: (rel) => fs.existsSync(path.join(dir, rel)),
    pkg: () => (pkg === undefined ? (pkg = json('package.json')) : pkg),
    json,
    // The first 8 KiB: enough for the header of a WordPress theme or plugin.
    head: (rel) => {
      let fd;
      try {
        fd = fs.openSync(path.join(dir, rel), 'r');
        const buf = Buffer.alloc(8192);
        return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
      } catch {
        return '';
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    },
    rootFiles: () => {
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    },
  };
}

/**
 * The presets that match a project (for init); several may match.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function detectPresets(dir) {
  const probe = projectProbe(dir);
  const found = [...new Set(PRESETS.map((p) => p.name))]
    .map((name) => /** @type {Readonly<Preset>} */ (latest(name)))
    .filter((p) => p.detect(probe));
  const specific = found.filter((p) => !GENERIC.includes(p.name));
  return (specific.length > 0 ? specific : found).map(presetId);
}

export { PRESETS, presetId, findPreset, checkRequired, canonicalPreset, detectPresets };
