from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parent
CONTENT_SYNC_POLICIES = {"off", "always", "guarded"}


def _env(name: str) -> str | None:
    """A variable's value; blank, as `cp .env.example .env` leaves them, counts as unset."""
    return (os.environ.get(name) or "").strip() or None


@dataclass(frozen=True)
class ContentPaths:
    content_dir: Path
    projects_dir: Path
    settings_file: Path
    about_file: Path
    assets_file: Path

    @classmethod
    def from_root(cls, content_dir: Path | str) -> "ContentPaths":
        root = Path(content_dir).resolve()
        return cls(
            content_dir=root,
            projects_dir=root / "projects",
            settings_file=root / "settings.json",
            about_file=root / "about.md",
            assets_file=root / "assets.json",
        )


DEFAULT_CONTENT_PATHS = ContentPaths.from_root(SRC_DIR / "content")


@dataclass(frozen=True)
class AuthSettings:
    edit_token: str | None = None
    cookie_secret: str = ""
    localhost_bypass_enabled: bool = True

    @classmethod
    def from_env(cls) -> "AuthSettings":
        edit_token = _env("EDIT_TOKEN")
        bypass = _env("LOCALHOST_EDIT_BYPASS")
        return cls(
            edit_token=edit_token,
            cookie_secret=_env("COOKIE_SECRET") or edit_token or "",
            localhost_bypass_enabled=(
                not edit_token if bypass is None else bypass.lower() in {"1", "true", "yes", "on"}
            ),
        )


@dataclass(frozen=True)
class AppSettings:
    content_paths: ContentPaths = DEFAULT_CONTENT_PATHS
    auth: AuthSettings = field(default_factory=AuthSettings)
    startup_content_sync_policy: str = "off"
    # Only production counts views: a local server may hold the same bucket's credentials.
    record_views: bool = False

    @classmethod
    def from_env(cls) -> "AppSettings":
        policy = (_env("CONTENT_STARTUP_SYNC_POLICY") or "always").lower()
        if policy not in CONTENT_SYNC_POLICIES:
            raise ValueError(f"Unknown CONTENT_STARTUP_SYNC_POLICY: {policy!r}")
        return cls(
            auth=AuthSettings.from_env(),
            startup_content_sync_policy=policy,
            # Railway sets this in every container.
            record_views=_env("RAILWAY_ENVIRONMENT_NAME") == "production",
        )
