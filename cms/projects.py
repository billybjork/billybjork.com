"""Projects: markdown files under content/projects, and the views of them the site renders."""
from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime
from functools import cached_property

from cms.documents import (
    Document,
    archive_document,
    delete_document,
    read_document,
    remove_document,
    write_document,
)
from cms.markdown import html_excerpt, markdown_to_html
from cms.paths import get_content_paths
from media.rgbd_format import RgbdSprite
from media.sprite_format import DEFAULT_SPRITE_COLUMNS, DEFAULT_SPRITE_FRAMES, sprite_rows
from object_storage import extract_public_asset_urls, rewrite_managed_public_url

# Held from reading a project to writing it back, so a save and the atlas builder cannot undo each other.
project_write_lock = threading.RLock()

_SLUG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


def validate_slug(slug: str) -> bool:
    return bool(_SLUG_PATTERN.match(slug))


def _non_empty_string(value) -> str | None:
    if isinstance(value, str):
        return value.strip() or None
    return None


def _positive_int(value) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        try:
            value = float(value.strip())
        except ValueError:
            return None
    if isinstance(value, (int, float)) and value > 0:
        return int(value) or None
    return None


def _seconds(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        return None
    return float(value)


def _asset_url(value) -> str | None:
    """A stored asset reference as an absolute URL on the current host."""
    return rewrite_managed_public_url(_non_empty_string(value))


def _ratio(width: int | None, height: int | None) -> float | None:
    return width / height if width and height else None


@dataclass(frozen=True)
class ProjectVideo:
    """The `video:` frontmatter. Field names match the stored keys except sprite_sheet."""

    hls: str | None = None
    thumbnail: str | None = None
    sprite_sheet: str | None = None
    frames: int | None = None
    columns: int | None = None
    rows: int | None = None
    frame_width: int | None = None
    frame_height: int | None = None
    fps: int | None = None
    sprite_start: float | None = None
    sprite_duration: float | None = None
    rgbd: RgbdSprite | None = None
    video_width: int | None = None
    video_height: int | None = None

    @classmethod
    def from_stored(cls, raw) -> "ProjectVideo":
        if not isinstance(raw, dict):
            return cls()
        return cls(
            hls=_asset_url(raw.get("hls")),
            thumbnail=_asset_url(raw.get("thumbnail")),
            sprite_sheet=_asset_url(raw.get("spriteSheet")),
            frames=_positive_int(raw.get("frames")),
            columns=_positive_int(raw.get("columns")),
            rows=_positive_int(raw.get("rows")),
            frame_width=_positive_int(raw.get("frame_width")),
            frame_height=_positive_int(raw.get("frame_height")),
            fps=_positive_int(raw.get("fps")),
            sprite_start=_seconds(raw.get("sprite_start")),
            sprite_duration=_seconds(raw.get("sprite_duration")),
            rgbd=RgbdSprite.from_stored(raw.get("rgbd")),
            video_width=_positive_int(raw.get("video_width")),
            video_height=_positive_int(raw.get("video_height")),
        )

    def to_payload(self) -> dict:
        """Every field under its stored key, absent ones as None."""
        fields = asdict(self)
        sprite_sheet = fields.pop("sprite_sheet")
        hls, thumbnail = fields.pop("hls"), fields.pop("thumbnail")
        fields["rgbd"] = self.rgbd.to_stored() if self.rgbd else None
        return {"hls": hls, "thumbnail": thumbnail, "spriteSheet": sprite_sheet, **fields}

    def to_stored(self) -> dict:
        return {key: value for key, value in self.to_payload().items() if value is not None}

    def with_rgbd_of(self, stored: "ProjectVideo") -> "ProjectVideo":
        """Keep the stored atlases if they still show this video and range; an editor opened before
        they were made does not know of them."""
        same_clip = (self.hls, self.sprite_start, self.sprite_duration) == (
            stored.hls,
            stored.sprite_start,
            stored.sprite_duration,
        )
        return replace(self, rgbd=stored.rgbd if same_clip else None)

    @property
    def asset_urls(self) -> set[str]:
        urls = {url for url in (self.hls, self.thumbnail, self.sprite_sheet) if url}
        return urls | (self.rgbd.asset_urls if self.rgbd else set())

    @property
    def aspect_ratio(self) -> float | None:
        return _ratio(self.video_width, self.video_height)


def _as_date(value) -> date | None:
    if isinstance(value, str):
        try:
            return datetime.strptime(value, "%Y-%m-%d").date()
        except ValueError:
            return None
    return value if isinstance(value, date) else None


@dataclass(frozen=True)
class ProjectCard:
    """What a homepage list item shows."""

    slug: str
    name: str
    formatted_date: str
    thumbnail_link: str | None = None
    hls_link: str | None = None
    sprite_sheet_link: str | None = None
    frames: int | None = None
    columns: int | None = None
    rows: int | None = None
    sprite_aspect_ratio: float | None = None
    hero_aspect_ratio: float | None = None
    rgbd: RgbdSprite | None = None

    @property
    def has_sprite_animation(self) -> bool:
        return bool(self.sprite_sheet_link)



@dataclass(frozen=True)
class ProjectInfo:
    slug: str
    name: str = ""
    creation_date: date | str | None = None
    is_draft: bool = False
    pinned: bool = False
    markdown_content: str = ""
    video: ProjectVideo = field(default_factory=ProjectVideo)
    youtube_link: str | None = None
    og_image: str | None = None
    revision: str | None = None

    @cached_property
    def html_content(self) -> str:
        return markdown_to_html(self.markdown_content)

    @property
    def meta_description(self) -> str:
        return html_excerpt(self.html_content)

    @property
    def created_on(self) -> date | None:
        return _as_date(self.creation_date)

    @property
    def formatted_date(self) -> str:
        if self.created_on:
            return self.created_on.strftime("%B, %Y")
        return str(self.creation_date) if self.creation_date else ""

    @property
    def og_image_link(self) -> str | None:
        return self.og_image or self.video.thumbnail or self.video.sprite_sheet

    @property
    def asset_urls(self) -> set[str]:
        """Every managed asset this project references."""
        return referenced_asset_urls(self.markdown_content, self.video, self.og_image)

    def to_edit_payload(self) -> dict:
        return {
            "slug": self.slug,
            "name": self.name,
            "date": self.creation_date,
            "pinned": self.pinned,
            "draft": self.is_draft,
            "youtube": self.youtube_link,
            "og_image": self.og_image,
            "video": self.video.to_payload(),
            "markdown": self.markdown_content,
            "html": self.html_content,
            "revision": self.revision,
        }

    def to_card(self) -> ProjectCard:
        video = self.video
        sprite_aspect_ratio = _ratio(video.frame_width, video.frame_height)
        sprite_fields = {}
        if video.sprite_sheet:
            frames = video.frames or DEFAULT_SPRITE_FRAMES
            columns = video.columns or DEFAULT_SPRITE_COLUMNS
            sprite_fields = {
                "sprite_sheet_link": video.sprite_sheet,
                "frames": frames,
                "columns": columns,
                "rows": video.rows or sprite_rows(frames, columns),
            }
        return ProjectCard(
            slug=self.slug,
            name=self.name,
            formatted_date=self.formatted_date,
            thumbnail_link=video.thumbnail,
            hls_link=video.hls,
            sprite_aspect_ratio=sprite_aspect_ratio,
            hero_aspect_ratio=video.aspect_ratio or sprite_aspect_ratio,
            rgbd=video.rgbd,
            **sprite_fields,
        )


def referenced_asset_urls(markdown_content: str, video: ProjectVideo, og_image: str | None) -> set[str]:
    urls = extract_public_asset_urls(markdown_content) | video.asset_urls
    if og_image:
        urls.add(og_image)
    return urls


def _project_file(slug: str):
    return get_content_paths().projects_dir / f"{slug}.md"


def _revision(document: Document) -> str:
    """Of everything an editor can change. The server adds `rgbd` by itself, which must not conflict with a save."""
    frontmatter = dict(document.frontmatter)
    if isinstance(frontmatter.get("video"), dict):
        frontmatter["video"] = {key: value for key, value in frontmatter["video"].items() if key != "rgbd"}
    content = json.dumps([frontmatter, document.markdown], default=str)
    return "sha256:" + hashlib.sha256(content.encode("utf-8")).hexdigest()[:16]


def load_project(slug: str) -> ProjectInfo | None:
    if not validate_slug(slug):
        return None
    document = read_document(_project_file(slug))
    if not document:
        return None

    frontmatter = document.frontmatter
    return ProjectInfo(
        slug=slug,
        name=_non_empty_string(frontmatter.get("name")) or slug,
        creation_date=frontmatter.get("date"),
        is_draft=frontmatter.get("draft", False),
        pinned=frontmatter.get("pinned", False),
        markdown_content=document.markdown,
        video=ProjectVideo.from_stored(frontmatter.get("video")),
        youtube_link=_non_empty_string(frontmatter.get("youtube")),
        og_image=_asset_url(frontmatter.get("og_image")),
        revision=_revision(document),
    )


def load_all_projects(include_drafts: bool = False) -> list[ProjectInfo]:
    """Pinned first, then newest first."""
    projects_dir = get_content_paths().projects_dir
    if not projects_dir.exists():
        return []

    projects = [
        project
        for project in map(load_project, (path.stem for path in projects_dir.glob("*.md")))
        if project and (include_drafts or not project.is_draft)
    ]

    return sorted(
        projects,
        key=lambda project: (not project.pinned, -(project.created_on or date.min).toordinal()),
    )


def save_project(slug: str, frontmatter: dict, markdown_content: str) -> bool:
    return write_document(_project_file(slug), frontmatter, markdown_content)


def rename_project(original_slug: str, slug: str, frontmatter: dict, markdown_content: str) -> bool:
    """Archives first, so a failed archive leaves both slugs exactly as they were."""
    original = _project_file(original_slug)
    archive_document(original)
    synced = save_project(slug, frontmatter, markdown_content)
    remove_document(original)
    return synced


def delete_project(slug: str) -> None:
    path = _project_file(slug)
    if path.exists():
        delete_document(path)
