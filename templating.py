from __future__ import annotations

import hashlib
import os
from datetime import datetime
from functools import lru_cache
from pathlib import Path

from fastapi.templating import Jinja2Templates
from markupsafe import Markup

from config import SRC_DIR

_STATIC_ROOT = SRC_DIR / "static"


@lru_cache(maxsize=64)
def _digest(file: Path, _mtime_ns: int) -> str:
    return hashlib.sha256(file.read_bytes()).hexdigest()[:12]


def file_version(file: Path) -> str | None:
    """The version a page asks for the file by; None when there is no such file."""
    version = os.getenv("STATIC_VERSION", "").strip()
    if version:
        return version
    try:
        return _digest(file, file.stat().st_mtime_ns)
    except (FileNotFoundError, IsADirectoryError):
        return None


def versioned_url(url: str, file: Path) -> str:
    """
    The URL with a `?v=` cache-buster, since /static is served immutable. It comes from the
    content, so a deploy that leaves a file as it was leaves it in visitors' caches.
    """
    version = file_version(file)
    return f"{url}?v={version}" if version else url


@lru_cache(maxsize=8)
def _stylesheet(file: Path, _mtime_ns: int) -> Markup:
    css = file.read_text(encoding="utf-8").replace("url(\"../assets/", "url(\"/static/assets/")
    return Markup(f"<style>{css}</style>")


def inline_css(path: str) -> Markup:
    """A stylesheet in the page itself, which then paints without waiting for another request."""
    file = _STATIC_ROOT / path
    try:
        return _stylesheet(file, file.stat().st_mtime_ns)
    except FileNotFoundError:
        return Markup("")


def inline_js(path: str) -> Markup:
    """A script in the page itself, for what has to happen before the first paint."""
    try:
        return Markup(f"<script>{(_STATIC_ROOT / path).read_text(encoding='utf-8')}</script>")
    except FileNotFoundError:
        return Markup("")


def static_url(request, path: str) -> str:
    normalized = path.lstrip("/")
    return versioned_url(str(request.url_for("static", path=normalized)), _STATIC_ROOT / normalized)


templates = Jinja2Templates(directory=SRC_DIR / "templates")
templates.env.globals["static_url"] = static_url
templates.env.globals["inline_css"] = inline_css
templates.env.globals["inline_js"] = inline_js
templates.env.globals["current_year"] = lambda: datetime.now().year
