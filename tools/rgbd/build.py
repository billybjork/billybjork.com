#!/usr/bin/env python3
"""Build a project's RGBD atlases from its hero video, and publish them.

    just rgbd surf                      build into .local/rgbd/surf
    just rgbd --all                     every project with a video or sprite sheet
    just rgbd surf --publish            also upload, and record them in the project's frontmatter

The clip is the sprite range picked in the editor (`sprite_start`, `sprite_duration` in the
frontmatter), at 10 fps. Depth runs on a Modal GPU and is paid for once: frames and depth are
kept beside the atlases, and reused until the clip changes. A project that fails is listed at
the end, the others still finish, and the site shows its still thumbnail.
"""
from __future__ import annotations

import argparse
import io
import json
import subprocess
import sys
import time
import urllib.request
from dataclasses import asdict, dataclass, replace
from pathlib import Path

import numpy as np
from dotenv import load_dotenv
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from cms import sync  # noqa: E402
from cms.documents import read_document  # noqa: E402
from cms.paths import get_content_paths  # noqa: E402
from cms.projects import ProjectInfo, load_all_projects, load_project, save_project  # noqa: E402
from media.keys import rgbd_prefix  # noqa: E402
from media.rgbd_format import RgbdSprite, frame_sizes, max_frames  # noqa: E402
from media.sprite_format import DEFAULT_SPRITE_COLUMNS, DEFAULT_SPRITE_FRAMES, SPRITE_FPS  # noqa: E402
from media.video import get_video_info  # noqa: E402
from object_storage import public_asset_url, upload_file  # noqa: E402
from tools.rgbd.encode import to_grey, write_atlases  # noqa: E402

FPS = 10
# The longer edge the depth model works at for 16:9; more would only be uploaded and shrunk.
FRAME_LONG_EDGE = 924
WORK_DIR = ROOT / ".local" / "rgbd"


@dataclass(frozen=True)
class Clip:
    """What the frames are cut from. Depth is reused while this is unchanged."""

    source: str
    start: float
    duration: float
    fps: int = FPS


def choose_clip(project: ProjectInfo, start: float | None, duration: float | None) -> Clip:
    video = project.video
    if video.hls:
        start = video.sprite_start if start is None else start
        duration = duration or video.sprite_duration
        if start is None or not duration:
            raise ValueError("no sprite range in the frontmatter; pass --start and --duration")
        return Clip(video.hls, start, duration)
    if video.sprite_sheet:
        return Clip(video.sprite_sheet, 0, (video.frames or DEFAULT_SPRITE_FRAMES) / SPRITE_FPS)
    raise ValueError("no hero video or sprite sheet")


def _video_frames(clip: Clip, folder: Path) -> None:
    edge = FRAME_LONG_EDGE
    info = get_video_info(clip.source)
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            # Seek on the container clock, which HLS often starts above zero.
            "-ss", str(clip.start + info["start_time"]), "-i", clip.source, "-t", str(clip.duration),
            "-vf", f"fps={clip.fps},scale='min({edge},iw)':'min({edge},ih)'"
            ":force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1",
            str(folder / "%04d.png"),
        ],
        check=True,
    )


def _sheet_frames(project: ProjectInfo, clip: Clip, folder: Path) -> None:
    """Every second frame of the 20 fps sprite sheet, for a project whose video is gone."""
    video = project.video
    with urllib.request.urlopen(clip.source) as response:
        sheet = Image.open(io.BytesIO(response.read())).convert("RGB")
    frames, columns = video.frames or DEFAULT_SPRITE_FRAMES, video.columns or DEFAULT_SPRITE_COLUMNS
    width, height = sheet.width // columns, sheet.height // -(-frames // columns)
    for number, index in enumerate(range(0, frames, SPRITE_FPS // clip.fps), start=1):
        left, top = index % columns * width, index // columns * height
        sheet.crop((left, top, left + width, top + height)).save(folder / f"{number:04d}.png")


def _frames(project: ProjectInfo, clip: Clip, work: Path) -> list[Image.Image]:
    """The clip's frames, extracted unless `work` already holds them."""
    folder, record = work / "frames", work / "clip.json"
    if not record.exists() or json.loads(record.read_text()) != asdict(clip):
        record.unlink(missing_ok=True)
        (work / "depth.npz").unlink(missing_ok=True)
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("*.png"):
            old.unlink()
        if project.video.hls:
            _video_frames(clip, folder)
        else:
            _sheet_frames(project, clip, folder)
        record.write_text(json.dumps(asdict(clip)))
    frames = [Image.open(path).convert("RGB") for path in sorted(folder.glob("*.png"))]
    if not frames:
        raise ValueError("no frames in the clip")
    return frames


def _jpeg(frame: Image.Image) -> bytes:
    packed = io.BytesIO()
    frame.save(packed, "JPEG", quality=92, subsampling=0)
    return packed.getvalue()


def _sizes(frames: list[Image.Image]) -> tuple[tuple[int, int], ...]:
    """The standard sizes, without any the source would have to be enlarged for."""
    sizes = frame_sizes(*frames[0].size)
    return tuple(size for size in sizes if size[0] <= frames[0].width) or sizes[-1:]


def build(project: ProjectInfo, frames: list[Image.Image], work: Path, folder: Path) -> RgbdSprite:
    with np.load(work / "depth.npz") as stored:
        depth = to_grey(stored["depth"])
    sprite = write_atlases(frames, depth, _sizes(frames), folder, base_url=str(folder))
    (folder / "rgbd.json").write_text(json.dumps(sprite.to_stored(), indent=2))
    kb = {name: (folder / name).stat().st_size // 1024 for name in sprite.files}
    print(f"{project.slug}: {sprite.frames} frames, KB {kb}", flush=True)
    return sprite


def publish(project: ProjectInfo, sprite: RgbdSprite, folder: Path) -> None:
    """Upload the atlases first, so frontmatter never names files that are not there."""
    prefix = rgbd_prefix(project.slug, folder.name)
    sprite = replace(sprite, base_url=public_asset_url(prefix))
    for name in sprite.files:
        with open(folder / name, "rb") as file:
            upload_file(file, f"{prefix}/{name}", "image/avif")
    document = read_document(get_content_paths().projects_dir / f"{project.slug}.md")
    frontmatter = dict(document.frontmatter)
    frontmatter["video"] = {**frontmatter["video"], "rgbd": sprite.to_stored()}
    if not save_project(project.slug, frontmatter, document.markdown):
        raise RuntimeError("the atlases are uploaded but the frontmatter did not sync")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("slugs", nargs="*")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--start", type=float, help="seconds into the video, for one project")
    parser.add_argument("--duration", type=float, help="seconds, for one project")
    parser.add_argument("--publish", action="store_true", help="upload and update frontmatter")
    args = parser.parse_args()
    if bool(args.slugs) == args.all:
        parser.error("name projects, or pass --all")
    if (args.start is not None or args.duration) and len(args.slugs) != 1:
        parser.error("--start and --duration apply to one project")
    return args


def main() -> int:
    load_dotenv()
    args = parse_args()
    if args.publish:
        # The bucket holds the live content; a stale local copy would overwrite an edit.
        sync.sync_from_object_storage()

    projects = load_all_projects(include_drafts=True) if args.all else [load_project(s) for s in args.slugs]
    if None in projects:
        print(f"unknown project in {args.slugs}", file=sys.stderr)
        return 2

    version = str(int(time.time()))
    failed: dict[str, str] = {}
    ready: list[tuple[ProjectInfo, list[Image.Image], Path]] = []
    for project in projects:
        work = WORK_DIR / project.slug
        try:
            work.mkdir(parents=True, exist_ok=True)
            frames = _frames(project, choose_clip(project, args.start, args.duration), work)
            frames = frames[: max_frames(*_sizes(frames)[0])]
            ready.append((project, frames, work))
        except Exception as error:
            failed[project.slug] = str(error)

    need_depth = [item for item in ready if not (item[2] / "depth.npz").exists()]
    if need_depth:
        from tools.rgbd.depth_modal import Depth, app

        started = time.time()
        with app.run():
            batches = ([_jpeg(frame) for frame in frames] for _, frames, _ in need_depth)
            results = Depth().infer.map(batches, return_exceptions=True)
            for (project, _, work), result in zip(need_depth, results, strict=True):
                if isinstance(result, Exception):
                    failed[project.slug] = f"depth: {result}"
                else:
                    (work / "depth.npz").write_bytes(result)
        print(f"depth for {len(need_depth)} project(s) took {time.time() - started:.0f}s on Modal")

    for project, frames, work in ready:
        if project.slug in failed:
            continue
        try:
            sprite = build(project, frames, work, work / version)
            if args.publish:
                publish(project, sprite, work / version)
        except Exception as error:
            failed[project.slug] = str(error)

    for slug, reason in failed.items():
        print(f"FAILED {slug}: {reason}", file=sys.stderr)
    print(f"{len(projects) - len(failed)} built, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
