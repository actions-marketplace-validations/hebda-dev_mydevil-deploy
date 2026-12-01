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

/** @typedef {import('./define.js').Preset} Preset */

/** @type {readonly Readonly<Preset>[]} */
const PRESETS = Object.freeze([staticV1, phpV1, nodeV1]);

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
  return JSON.stringify(sort({ runtime: p.runtime, settings: p.settings, site_type: p.site_type }));
}

/**
 * A read-only view of a project directory for detect().
 *
 * @param {string} dir
 * @returns {import('./define.js').ProjectProbe}
 */
function projectProbe(dir) {
  /** @type {any} */
  let pkg;
  return {
    exists: (rel) => fs.existsSync(path.join(dir, rel)),
    pkg: () => {
      if (pkg === undefined) {
        try {
          pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        } catch {
          pkg = null;
        }
      }
      return pkg;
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
  return [...new Set(PRESETS.map((p) => p.name))]
    .map((name) => /** @type {Readonly<Preset>} */ (latest(name)))
    .filter((p) => p.detect(probe))
    .map(presetId);
}

export { PRESETS, presetId, findPreset, canonicalPreset, detectPresets };
