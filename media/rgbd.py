"""A project's point-cloud atlases: frames from its sprite range, depth from a Modal GPU, AVIF sheets.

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
from typing import Iterable, Iterator

import numpy as np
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
# Greyscale AVIF is full range. Lossy WebP is not: it leaves 220 of 256 depth levels,
# which shows as steps in smooth depth.
_RGB_AVIF = {"quality": 60, "speed": 4}
_DEPTH_AVIF = {"quality": 85, "speed": 4}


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
    frame.save(packed, "JPEG", quality=92, subsampling=0)
    return packed.getvalue()


def infer_depth(clips: Iterable[list[Image.Image]]) -> Iterator[bytes | Exception]:
    """For each clip, an .npz holding `depth` [frame, y, x], larger is nearer; or what went wrong. Costs money."""
    import modal

    depth = modal.Cls.from_name(MODAL_APP, "Depth")()
    batches = ([_jpeg(frame) for frame in frames] for frames in clips)
    return depth.infer.map(batches, return_exceptions=True)


def _grey(depth: np.ndarray) -> list[Image.Image]:
    """8-bit frames, normalized over the whole clip so depth does not pump from frame to frame."""
    depth = depth.astype(np.float32)
    low, high = float(depth.min()), float(depth.max())
    scaled = (depth - low) / max(high - low, 1e-6) * 255
    return [Image.fromarray(frame) for frame in np.rint(scaled).astype(np.uint8)]


def _sheet(frames: list[Image.Image], columns: int, size: tuple[int, int]) -> Image.Image:
    width, height = size
    sheet = Image.new(frames[0].mode, (columns * width, -(-len(frames) // columns) * height))
    for index, frame in enumerate(frames):
        tile = frame if frame.size == size else frame.resize(size, Image.Resampling.LANCZOS)
        sheet.paste(tile, (index % columns * width, index // columns * height))
    return sheet


def write_atlases(frames: list[Image.Image], depth_npz: bytes, folder: Path) -> RgbdSprite:
    """The atlases in every size. Until they are published, the sprite's base_url is the folder."""
    with np.load(io.BytesIO(depth_npz)) as stored:
        depth = _grey(stored["depth"])
    if len(frames) != len(depth):
        raise ValueError(f"{len(frames)} colour frames but {len(depth)} depth frames")
    sizes = _sizes(frames[0])
    columns = atlas_columns(len(frames), *sizes[0])
    folder.mkdir(parents=True, exist_ok=True)
    for size in sizes:
        _sheet(frames, columns, size).save(folder / rgb_file(size), **_RGB_AVIF)
        _sheet(depth, columns, size).save(folder / depth_file(size), **_DEPTH_AVIF)
    return RgbdSprite(base_url=str(folder), frames=len(frames), columns=columns, sizes=sizes)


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
            [depth] = infer_depth([frames])
            if isinstance(depth, Exception):
                raise depth
            sprite = upload_atlases(write_atlases(frames, depth, folder), folder, slug)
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
