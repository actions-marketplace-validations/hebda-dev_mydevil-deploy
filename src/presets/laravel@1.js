// @ts-check
// laravel@1: a Laravel application in public_html (decision M3-D9): the whole application is uploaded, and a
// .htaccess in its root sends every request into public/. storage/ and .env are shared by all releases.
// Frozen (D16). Verified on a MyDevil server with Laravel 13 and PHP 8.4 (m3-config-presets-plan.md §7.1).
import { definePreset } from './define.js';

export default definePreset({
  name: 'laravel',
  version: 1,
  site_type: 'php',
  runtime: { php: '8.4' },
  settings: {
    exclude: ['.github/', 'vendor/', 'node_modules/', '.env'],
    shared: ['storage/', '.env'],
    prepare_command:
      '{composer} install --no-dev --optimize-autoloader --no-interaction && ' +
      "if test -f .htaccess; then :; else printf '%s\\n' 'RewriteEngine On' 'RewriteRule ^(?!public/)(.*)$ public/$1 [L]' > .htaccess; fi",
    migrate_command: '{php} artisan migrate --force',
    after_activate_command: '{php} artisan config:cache && {php} artisan route:cache && {php} artisan view:cache && {php} artisan queue:restart',
  },
  detect: (p) => p.exists('artisan') && Boolean(p.json('composer.json')?.require?.['laravel/framework']),
  notes: {
    en: 'Put the production .env into <target>.shared/.env on the server; every request goes through public/.',
    pl: 'Produkcyjny .env umieść na serwerze w <target>.shared/.env; każde żądanie przechodzi przez public/.',
  },
});
