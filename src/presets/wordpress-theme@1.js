// @ts-check
// wordpress-theme@1: one theme, uploaded into wp-content/themes/<name> of an existing WordPress site. That
// directory is inside the web root, so it is synced in place (strategy sync); the target must name the theme's
// directory. Frozen (D16). Not yet verified on a MyDevil server (m3-config-presets-plan.md §7.3).
import { definePreset } from './define.js';

export default definePreset({
  name: 'wordpress-theme',
  version: 1,
  site_type: 'php',
  runtime: {},
  settings: {
    strategy: 'sync',
    exclude: ['.github/', 'node_modules/'],
  },
  requires: {
    target: { pattern: '^(.+/)?wp-content/themes/[A-Za-z0-9._-]+/?$', example: 'domains/example.com/public_html/wp-content/themes/<name>' },
  },
  detect: (p) => /^[\s/*#@]*Theme Name:/im.test(p.head('style.css')),
  notes: {
    en: 'Set target to the theme directory, e.g. domains/example.com/public_html/wp-content/themes/<name>.',
    pl: 'Ustaw target na katalog motywu, np. domains/example.com/public_html/wp-content/themes/<nazwa>.',
  },
});
