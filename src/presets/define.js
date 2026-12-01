// @ts-check
// The shape of a preset (design: m3-config-presets-plan.md §4). A preset is frozen data: settings of the registry,
// the MyDevil website type it is made for, the runtime versions its commands use, and a detect() for init.

/**
 * What detect() may look at: whether a file exists, a JSON file, the start of a text file, the names in the
 * project's root directory.
 *
 * @typedef {{
 *   exists: (rel: string) => boolean, pkg: () => any, json: (rel: string) => any, head: (rel: string) => string,
 *   rootFiles: () => string[],
 * }} ProjectProbe
 * @typedef {{
 *   name: string, version: number, site_type: string, runtime: Readonly<Record<string, string>>,
 *   settings: Readonly<Record<string, string | readonly string[]>>,
 *   requires?: Readonly<Record<string, { pattern: string, example: string }>>,
 *   detect: (p: ProjectProbe) => boolean, notes: Readonly<{ en: string, pl: string }>,
 * }} Preset
 *
 * `requires`: settings the user must set, each matching a pattern (e.g. the target of a WordPress theme), because
 * the preset cannot know them and the default would be wrong.
 */

/**
 * @param {Preset} p
 * @returns {Readonly<Preset>}
 */
function definePreset(p) {
  /** @type {Record<string, string | readonly string[]>} */
  const settings = {};
  for (const [k, v] of Object.entries(p.settings)) settings[k] = Array.isArray(v) ? Object.freeze([...v]) : v;
  return Object.freeze({
    ...p,
    runtime: Object.freeze({ ...p.runtime }),
    settings: Object.freeze(settings),
    ...(p.requires ? { requires: Object.freeze(Object.fromEntries(Object.entries(p.requires).map(([k, v]) => [k, Object.freeze({ ...v })]))) } : {}),
    notes: Object.freeze({ ...p.notes }),
  });
}

export { definePreset };
