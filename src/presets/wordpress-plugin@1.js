// @ts-check
// wordpress-plugin@1: one plugin, uploaded into wp-content/plugins/<name> of an existing WordPress site, synced in
// place like a theme. Frozen (D16). Not yet verified on a MyDevil server (m3-config-presets-plan.md §7.3).
import { definePreset } from './define.js';

export default definePreset({
  name: 'wordpress-plugin',
  version: 1,
  site_type: 'php',
  runtime: {},
  settings: {
    strategy: 'sync',
    exclude: ['.github/', 'node_modules/'],
  },
  requires: {
    target: { pattern: '^(.+/)?wp-content/plugins/[A-Za-z0-9._-]+/?$', example: 'domains/example.com/public_html/wp-content/plugins/<name>' },
  },
  detect: (p) => p.rootFiles().some((f) => f.endsWith('.php') && /^[\s/*#@]*Plugin Name:/im.test(p.head(f))),
  notes: {
    en: 'Set target to the plugin directory, e.g. domains/example.com/public_html/wp-content/plugins/<name>.',
    pl: 'Ustaw target na katalog wtyczki, np. domains/example.com/public_html/wp-content/plugins/<nazwa>.',
  },
});
