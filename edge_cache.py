"""Clearing Cloudflare's copies of the site when what it serves changes. Off without a token."""
from __future__ import annotations

import logging
import os
import threading

import httpx

logger = logging.getLogger(__name__)

# Marks every response that shows content, so a save clears those and leaves /static.
CONTENT_TAG = "content"

# Saves within this wait share one purge: the free plan allows five a minute, and the editor saves by itself.
SAVE_DELAY_SECONDS = 15
# The previous version still answers for a while after this one starts, and could refill the edge with its pages.
DEPLOY_DELAY_SECONDS = 120
_ATTEMPTS = 3
_RETRY_SECONDS = 20

_lock = threading.Lock()
_content_timer: threading.Timer | None = None


def _config() -> tuple[str, str] | None:
    zone = os.getenv("CLOUDFLARE_ZONE_ID", "").strip()
    token = os.getenv("CLOUDFLARE_PURGE_TOKEN", "").strip()
    return (zone, token) if zone and token else None


def _purge(body: dict, attempt: int = 1) -> None:
    config = _config()
    if not config:
        return
    zone, token = config
    try:
        response = httpx.post(
            f"https://api.cloudflare.com/client/v4/zones/{zone}/purge_cache",
            headers={"Authorization": f"Bearer {token}"},
            json=body,
            timeout=10,
        )
        response.raise_for_status()
        logger.info("Cleared the edge cache: %s", body)
    except httpx.HTTPError as error:
        if attempt < _ATTEMPTS:
            _start(_RETRY_SECONDS, body, attempt + 1)
        else:
            logger.error("Could not clear the edge cache (%s): %s", body, error)


def _start(delay: float, body: dict, attempt: int = 1) -> threading.Timer:
    timer = threading.Timer(delay, _purge, (body, attempt))
    timer.daemon = True
    timer.start()
    return timer


def _purge_content() -> None:
    global _content_timer
    with _lock:
        _content_timer = None  # A save from here on needs a purge of its own.
    _purge({"tags": [CONTENT_TAG]})


def content_changed() -> None:
    """Clear every page soon. Call it after the change is what the site serves."""
    global _content_timer
    if not _config():
        return
    with _lock:
        if _content_timer is None:
            _content_timer = threading.Timer(SAVE_DELAY_SECONDS, _purge_content)
            _content_timer.daemon = True
            _content_timer.start()


def version_started() -> None:
    """Clear everything once this version is the only one answering."""
    if _config():
        _start(DEPLOY_DELAY_SECONDS, {"purge_everything": True})
