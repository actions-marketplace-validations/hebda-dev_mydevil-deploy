// @ts-check
// django@1: a Django application (a "python" website, in public_python). Each release gets its own venv, built on
// the server with the chosen Python: MyDevil's numbered Pythons have no pip, so the venv is made without pip and
// filled by the server's pip (pip --python). passenger_wsgi.py (from the repository) re-runs itself with that venv,
// relative to its own location, so a release keeps working after the swap renames its directory (M3-D10).
// Frozen (D16). Verified on a MyDevil server with Django 5.2 and Python 3.13 (m3-config-presets-plan.md §7.2).
import { definePreset } from './define.js';

export default definePreset({
  name: 'django',
  version: 1,
  site_type: 'python',
  runtime: { python: '3.13' },
  settings: {
    exclude: ['.github/', 'venv/', '.venv/', '__pycache__/', '.env', 'public/media/', 'public/static/'],
    shared: ['public/media/', '.env'],
    prepare_command:
      "if test -f passenger_wsgi.py; then :; else echo 'django@1 needs passenger_wsgi.py in the project root' >&2; exit 1; fi && " +
      '{python} -m venv --clear --without-pip venv && ' +
      '/usr/local/bin/pip --python venv/bin/python install --no-input --disable-pip-version-check -r requirements.txt && ' +
      'venv/bin/python manage.py collectstatic --noinput',
    migrate_command: 'venv/bin/python manage.py migrate --noinput',
  },
  detect: (p) => p.exists('manage.py') && /^\s*django\b/im.test(p.head('requirements.txt')),
  notes: {
    en: 'Keep the passenger_wsgi.py from the docs in the project root; static files are collected into public/static/.',
    pl: 'Trzymaj w katalogu głównym projektu passenger_wsgi.py z dokumentacji; pliki statyczne trafiają do public/static/.',
  },
});
