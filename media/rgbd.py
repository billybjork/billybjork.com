"""A project's point-cloud atlases: frames from its sprite range go to Modal, which returns AVIF sheets.

`tools/rgbd/build.py` drives this by hand. The site drives it after a save that leaves a hero
video without atlases, when it has a Modal token; `tools/rgbd/depth_modal.py` is the app it calls.
"""
from __future__ import annotations

import io
import logging
import os
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Iterator

from PIL import Image

from cms.documents import read_document
from cms.paths import get_content_paths
from cms.projects import ProjectVideo, load_all_projects, project_write_lock, save_project
from media.keys import rgbd_prefix
from media.rgbd_format import (
    RGBD_FPS,
    RgbdSprite,
    atlas_columns,
    depth_file,
    frame_sizes,
    max_frames,
    rgb_file,
)
from media.video import get_video_info
from object_storage import public_asset_url, upload_file

logger = logging.getLogger(__name__)

MODAL_APP = "rgbd-depth"
# The longer edge the depth model works at for 16:9; more would only be uploaded and shrunk.
_FRAME_LONG_EDGE = 924

@dataclass(frozen=True)
class Clip:
    """What the frames are cut from."""

    source: str
    start: float
    duration: float
    fps: int = RGBD_FPS


def picked_clip(video: ProjectVideo) -> Clip | None:
    """The sprite range picked in the editor, when the video and the range are both known."""
    if not video.hls or video.sprite_start is None or not video.sprite_duration:
        return None
    return Clip(video.hls, video.sprite_start, video.sprite_duration)


def extract_frames(clip: Clip, folder: Path) -> None:
    """Write the clip's frames as numbered PNGs."""
    edge = _FRAME_LONG_EDGE
    # Seek on the container clock, which HLS often starts above zero.
    seek = clip.start + get_video_info(clip.source)["start_time"]
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-ss", str(seek), "-i", clip.source, "-t", str(clip.duration),
            "-vf", f"fps={clip.fps},scale='min({edge},iw)':'min({edge},ih)'"
            ":force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1",
            str(folder / "%04d.png"),
        ],
        check=True,
        capture_output=True,
    )


def load_frames(folder: Path) -> list[Image.Image]:
    """The frames in a folder, as many as one atlas holds."""
    paths = sorted(folder.glob("*.png"))
    if not paths:
        raise ValueError("no frames in the clip")
    with Image.open(paths[0]) as first:
        limit = max_frames(*_sizes(first)[0])
    return [Image.open(path).convert("RGB") for path in paths[:limit]]


def _sizes(frame: Image.Image) -> tuple[tuple[int, int], ...]:
    """The standard sizes, without any the source would have to be enlarged for."""
    sizes = frame_sizes(*frame.size)
    return tuple(size for size in sizes if size[0] <= frame.width) or sizes[-1:]


def _jpeg(frame: Image.Image) -> bytes:
    packed = io.BytesIO()
    frame.save(packed, "JPEG", quality=95, subsampling=0)
    return packed.getvalue()


def build_on_modal(jobs: list[tuple[list[Image.Image], Path]]) -> Iterator[RgbdSprite | Exception]:
    """For each clip's frames, its atlases written to the folder, or what went wrong. Costs money.

    Until they are published, a sprite's base_url is its folder.
    """
    import modal

    def arguments():
        for frames, _ in jobs:
            sizes = _sizes(frames[0])
            yield [_jpeg(frame) for frame in frames], atlas_columns(len(frames), *sizes[0]), list(sizes)

    build = modal.Function.from_name(MODAL_APP, "build_atlases")
    for (frames, folder), atlases in zip(jobs, build.starmap(arguments(), return_exceptions=True), strict=True):
        if isinstance(atlases, Exception):
            yield atlases
            continue
        sizes = _sizes(frames[0])
        folder.mkdir(parents=True, exist_ok=True)
        for size, (rgb, depth) in zip(sizes, atlases, strict=True):
            (folder / rgb_file(size)).write_bytes(rgb)
            (folder / depth_file(size)).write_bytes(depth)
        yield RgbdSprite(str(folder), len(frames), atlas_columns(len(frames), *sizes[0]), sizes)


def upload_atlases(sprite: RgbdSprite, folder: Path, slug: str) -> RgbdSprite:
    """A new folder in the bucket each time, so a cached atlas is never stale."""
    prefix = rgbd_prefix(slug, str(int(time.time())))
    for name in sprite.files:
        with open(folder / name, "rb") as file:
            upload_file(file, f"{prefix}/{name}", "image/avif")
    return replace(sprite, base_url=public_asset_url(prefix))


def record_atlases(slug: str, sprite: RgbdSprite) -> None:
    with project_write_lock:
        document = read_document(get_content_paths().projects_dir / f"{slug}.md")
        frontmatter = dict(document.frontmatter)
        frontmatter["video"] = {**frontmatter["video"], "rgbd": sprite.to_stored()}
        synced = save_project(slug, frontmatter, document.markdown)
    if not synced:
        raise RuntimeError("the atlases are uploaded but the frontmatter did not sync")


# Clips being built, and clips that failed. A failure is not retried until the app restarts:
# the editor saves as you type, and every attempt is paid for.
_attempted: set[Clip] = set()
_attempted_lock = threading.Lock()


def build_after_save(slug: str, video: ProjectVideo) -> None:
    """Start building the atlases a just-saved project lacks. Returns at once; needs a Modal token."""
    clip = picked_clip(video)
    if video.rgbd or not clip or not (os.getenv("MODAL_TOKEN_ID") and os.getenv("MODAL_TOKEN_SECRET")):
        return
    with _attempted_lock:
        if clip in _attempted:
            return
        _attempted.add(clip)
    threading.Thread(target=_build_and_record, args=(slug, clip), daemon=True).start()


def _build_and_record(slug: str, clip: Clip) -> None:
    try:
        with tempfile.TemporaryDirectory() as temp_dir:
            folder = Path(temp_dir)
            extract_frames(clip, folder)
            frames = load_frames(folder)
            [built] = build_on_modal([(frames, folder)])
            if isinstance(built, Exception):
                raise built
            sprite = upload_atlases(built, folder, slug)
        # By clip, not slug: the project may have been renamed, or its range changed, meanwhile.
        with project_write_lock:
            for project in load_all_projects(include_drafts=True):
                if project.video.rgbd or picked_clip(project.video) != clip:
                    continue
                record_atlases(project.slug, sprite)
                logger.info("Recorded point-cloud atlases for %s", project.slug)
        with _attempted_lock:
            _attempted.discard(clip)
    except Exception:
        logger.exception("Point-cloud atlases failed for %s; it shows its still thumbnail", slug)
