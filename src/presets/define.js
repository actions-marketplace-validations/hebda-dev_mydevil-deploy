// @ts-check
// The shape of a preset (design: m3-config-presets-plan.md §4). A preset is frozen data: settings of the registry,
// the MyDevil website type it is made for, the runtime versions its commands use, and a detect() for init.

/**
 * What detect() may look at: files of the project, never their full contents except package.json.
 *
 * @typedef {{ exists: (rel: string) => boolean, pkg: () => any }} ProjectProbe
 * @typedef {{
 *   name: string, version: number, site_type: string, runtime: Readonly<Record<string, string>>,
 *   settings: Readonly<Record<string, string | readonly string[]>>,
 *   detect: (p: ProjectProbe) => boolean, notes: Readonly<{ en: string, pl: string }>,
 * }} Preset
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
    notes: Object.freeze({ ...p.notes }),
  });
}

export { definePreset };
