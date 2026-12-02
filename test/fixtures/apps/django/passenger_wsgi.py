import os
import sys

# The directory of this release, wherever it is now (the swap renames it).
HERE = os.path.dirname(os.path.abspath(__file__))
VENV_PYTHON = os.path.join(HERE, "venv", "bin", "python")

# Passenger starts the website's Python; run again with the release's venv (the Python of runtime.python).
if sys.prefix == sys.base_prefix and os.path.exists(VENV_PYTHON):
    os.execl(VENV_PYTHON, VENV_PYTHON, *sys.argv)

sys.path.insert(0, HERE)
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "mysite.settings")

from django.core.wsgi import get_wsgi_application  # noqa: E402

application = get_wsgi_application()
