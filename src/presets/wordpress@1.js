// @ts-check
// wordpress@1: a whole WordPress site (core, themes and plugins from the repository) in public_html. Uploads and
// wp-config.php are shared by all releases and never uploaded. Frozen (D16). Not yet verified on a MyDevil
// server (m3-config-presets-plan.md §7.3).
import { definePreset } from './define.js';

export default definePreset({
  name: 'wordpress',
  version: 1,
  site_type: 'php',
  runtime: {},
  settings: {
    exclude: ['.github/', 'wp-config.php', 'wp-content/uploads/', 'wp-content/cache/', 'wp-content/upgrade/'],
    shared: ['wp-content/uploads/', 'wp-config.php'],
  },
  detect: (p) => p.exists('wp-includes/version.php') || p.exists('wp-config-sample.php'),
  notes: {
    en: 'Each deployment replaces the code, so install and update WordPress, themes and plugins in the repository, not in the admin panel.',
    pl: 'Każdy deploy podmienia kod, więc WordPressa, motywy i wtyczki instaluj i aktualizuj w repozytorium, a nie w panelu administracyjnym.',
  },
});
