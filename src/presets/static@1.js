// @ts-check
// static@1: a site built on the runner (dist/), served as plain files. Frozen: a change means static@2 (D16).
import { definePreset } from './define.js';

export default definePreset({
  name: 'static',
  version: 1,
  site_type: 'php',
  runtime: {},
  settings: { source: 'dist' },
  detect: (p) =>
    !p.exists('composer.json') && !p.exists('index.php') &&
    (p.exists('dist/index.html') || (typeof p.pkg()?.scripts?.build === 'string' && typeof p.pkg()?.scripts?.start !== 'string')),
  notes: {
    en: 'Build the site in the workflow first (e.g. npm run build); the contents of dist/ are uploaded to public_html.',
    pl: 'Najpierw zbuduj stronę w workflow (np. npm run build); do public_html trafia zawartość dist/.',
  },
});
