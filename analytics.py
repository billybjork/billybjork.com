"""
Page views, each an empty object in object storage whose name says everything:
`views/<slug>/<day>/<visitor>-<random id>`. Counting is listing. Objects survive deploys, and
two versions running during one never write the same name.

The bucket can be read in public by anyone who knows a name, so nothing goes in the body.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import datetime, timezone

from object_storage import create_empty_object, list_keys

VIEWS_PREFIX = "views/"

BOT_PATTERN = re.compile(
    r"bot|crawl|spider|slurp|bingpreview|mediapartners-google|googlebot"
    r"|baiduspider|yandex|duckduck|facebookexternalhit|twitterbot"
    r"|linkedinbot|embedly|quora link preview|showyoubot|outbrain"
    r"|pinterest|applebot|semrush|ahrefs|mj12bot|dotbot|petalbot"
    r"|bytespider|gptbot|claudebot|anthropic|curl|wget|python-requests"
    r"|httpx|go-http-client|java/|libwww|scrapy|nutch|archive\.org_bot",
    re.IGNORECASE,
)


def is_bot(user_agent: str | None) -> bool:
    return not user_agent or bool(BOT_PATTERN.search(user_agent))


def visitor_hash(ip: str, day: str, secret: str) -> str:
    """The same visitor within one day; without the secret, a hash cannot be tried against every address."""
    return hmac.new(secret.encode(), f"view|{day}|{ip}".encode(), hashlib.sha256).hexdigest()[:16]


def record_view(slug: str, ip: str, secret: str) -> None:
    day = datetime.now(timezone.utc).date().isoformat()
    create_empty_object(f"{VIEWS_PREFIX}{slug}/{day}/{visitor_hash(ip, day, secret)}-{secrets.token_hex(8)}")


def get_project_stats(slug: str) -> dict:
    """`unique_visitors` counts a visitor once for each day they came."""
    views = [key.rsplit("/", 1)[-1] for key in list_keys(f"{VIEWS_PREFIX}{slug}/")]
    return {"total_views": len(views), "unique_visitors": len({view.split("-")[0] for view in views})}
