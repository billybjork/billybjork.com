#!/usr/bin/env python3
"""Build projects' point-cloud atlases by hand, and publish them.

    just rgbd surf                      build into .local/rgbd/surf
    just rgbd --all                     every project with a video or sprite sheet
    just rgbd surf --publish            also upload, and record them in the project's frontmatter

The clip is the sprite range picked in the editor. Depth is paid for once: frames and depth are
kept beside the atlases, and reused until the clip changes. A project that fails is listed at
the end, the others still finish, and the site shows its still thumbnail.
"""
from __future__ import annotations

import argparse
import io
import json
import sys
import time
import urllib.request
from dataclasses import asdict
from pathlib import Path

from dotenv import load_dotenv
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from cms import sync  # noqa: E402
from cms.projects import ProjectInfo, load_all_projects, load_project  # noqa: E402
from media import rgbd  # noqa: E402
from media.sprite_format import DEFAULT_SPRITE_COLUMNS, DEFAULT_SPRITE_FRAMES, SPRITE_FPS  # noqa: E402

WORK_DIR = ROOT / ".local" / "rgbd"


def choose_clip(project: ProjectInfo, start: float | None, duration: float | None) -> rgbd.Clip:
    video = project.video
    if video.hls:
        start = video.sprite_start if start is None else start
        duration = duration or video.sprite_duration
        if start is None or not duration:
            raise ValueError("no sprite range in the frontmatter; pass --start and --duration")
        return rgbd.Clip(video.hls, start, duration)
    if video.sprite_sheet:
        return rgbd.Clip(video.sprite_sheet, 0, (video.frames or DEFAULT_SPRITE_FRAMES) / SPRITE_FPS)
    raise ValueError("no hero video or sprite sheet")


def _sheet_frames(project: ProjectInfo, clip: rgbd.Clip, folder: Path) -> None:
    """Every second frame of the 20 fps sprite sheet, for a project whose video is gone."""
    video = project.video
    with urllib.request.urlopen(clip.source) as response:
        sheet = Image.open(io.BytesIO(response.read())).convert("RGB")
    frames, columns = video.frames or DEFAULT_SPRITE_FRAMES, video.columns or DEFAULT_SPRITE_COLUMNS
    width, height = sheet.width // columns, sheet.height // -(-frames // columns)
    for number, index in enumerate(range(0, frames, SPRITE_FPS // clip.fps), start=1):
        left, top = index % columns * width, index // columns * height
        sheet.crop((left, top, left + width, top + height)).save(folder / f"{number:04d}.png")


def _frames(project: ProjectInfo, clip: rgbd.Clip, work: Path) -> list[Image.Image]:
    """The clip's frames, extracted unless `work` already holds them."""
    folder, record = work / "frames", work / "clip.json"
    if not record.exists() or json.loads(record.read_text()) != asdict(clip):
        record.unlink(missing_ok=True)
        (work / "depth.npz").unlink(missing_ok=True)
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("*.png"):
            old.unlink()
        if project.video.hls:
            rgbd.extract_frames(clip, folder)
        else:
            _sheet_frames(project, clip, folder)
        record.write_text(json.dumps(asdict(clip)))
    return rgbd.load_frames(folder)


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

    failed: dict[str, str] = {}
    ready: list[tuple[ProjectInfo, list[Image.Image], Path]] = []
    for project in projects:
        work = WORK_DIR / project.slug
        try:
            work.mkdir(parents=True, exist_ok=True)
            ready.append((project, _frames(project, choose_clip(project, args.start, args.duration), work), work))
        except Exception as error:
            failed[project.slug] = str(error)

    need_depth = [item for item in ready if not (item[2] / "depth.npz").exists()]
    if need_depth:
        started = time.time()
        depths = rgbd.infer_depth(frames for _, frames, _ in need_depth)
        for (project, _, work), depth in zip(need_depth, depths, strict=True):
            if isinstance(depth, Exception):
                failed[project.slug] = f"depth: {depth}"
            else:
                (work / "depth.npz").write_bytes(depth)
        print(f"depth for {len(need_depth)} project(s) took {time.time() - started:.0f}s on Modal")

    for project, frames, work in ready:
        if project.slug in failed:
            continue
        try:
            folder = work / "atlases"
            sprite = rgbd.write_atlases(frames, (work / "depth.npz").read_bytes(), folder)
            kb = {name: (folder / name).stat().st_size // 1024 for name in sprite.files}
            print(f"{project.slug}: {sprite.frames} frames, KB {kb}", flush=True)
            if args.publish:
                rgbd.record_atlases(project.slug, rgbd.upload_atlases(sprite, folder, project.slug))
        except Exception as error:
            failed[project.slug] = str(error)

    for slug, reason in failed.items():
        print(f"FAILED {slug}: {reason}", file=sys.stderr)
    print(f"{len(projects) - len(failed)} built, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
