// @ts-check
// php@1: a PHP site; Composer dependencies are installed on the server with the chosen PHP. Frozen (D16).
import { definePreset } from './define.js';

export default definePreset({
  name: 'php',
  version: 1,
  site_type: 'php',
  runtime: { php: '8.4' },
  settings: {
    exclude: ['.github/', 'vendor/'],
    prepare_command: 'if test -f composer.json; then {composer} install --no-dev --optimize-autoloader --no-interaction; fi',
  },
  detect: (p) => p.exists('composer.json') || p.exists('index.php'),
  notes: {
    en: 'vendor/ is installed on the server from composer.lock, so it is never uploaded.',
    pl: 'vendor/ jest instalowany na serwerze z composer.lock, więc nigdy nie jest wysyłany.',
  },
});
