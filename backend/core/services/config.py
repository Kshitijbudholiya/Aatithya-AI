from pathlib import Path

import environ

BASE_DIR = Path(__file__).resolve().parents[2]

_env = environ.Env()
_env.read_env(str(BASE_DIR / ".env"))

_MISSING = object()


def value(name, default=_MISSING, cast=str):
    try:
        raw = _env(name)
    except environ.ImproperlyConfigured:
        if default is _MISSING:
            raise RuntimeError(f"{name} is not set. Add it to {BASE_DIR / '.env'}")
        return default
    if raw in (None, ""):
        if default is _MISSING:
            raise RuntimeError(f"{name} is empty. Set it in {BASE_DIR / '.env'}")
        return default
    return cast(raw)
