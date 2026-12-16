#!/usr/bin/env python3
"""Build projects' point-cloud atlases by hand, and publish them.

    just rgbd surf                      build into .local/rgbd/surf
    just rgbd --all                     every project with a video or sprite sheet
    just rgbd surf --publish            also upload, and record them in the project's frontmatter

The clip is the sprite range picked in the editor. Atlases already built are reused until the clip
changes, so publishing after a look is free; delete the folder to rebuild. A project that fails is listed at
the end, the others still finish, and the site shows its still thumbnail.
"""
from __future__ import annotations

import argparse
import io
import json
import sys
import tempfile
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
from media.rgbd_format import RgbdSprite  # noqa: E402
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


def _frames(project: ProjectInfo, clip: rgbd.Clip, folder: Path) -> list[Image.Image]:
    if project.video.hls:
        rgbd.extract_frames(clip, folder)
    else:
        _sheet_frames(project, clip, folder)
    return rgbd.load_frames(folder)


def _built(work: Path, clip: rgbd.Clip) -> RgbdSprite | None:
    """The atlases of an earlier run, if they are of this clip."""
    record = work / "built.json"
    if not record.exists():
        return None
    built = json.loads(record.read_text())
    return RgbdSprite.from_stored(built["sprite"]) if built["clip"] == asdict(clip) else None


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
    sprites: dict[str, RgbdSprite] = {}
    to_build: list[tuple[ProjectInfo, rgbd.Clip, list[Image.Image], Path]] = []
    with tempfile.TemporaryDirectory() as temp_dir:
        for project in projects:
            work = WORK_DIR / project.slug
            try:
                clip = choose_clip(project, args.start, args.duration)
                if sprite := _built(work, clip):
                    sprites[project.slug] = sprite
                    continue
                folder = Path(temp_dir) / project.slug
                folder.mkdir()
                to_build.append((project, clip, _frames(project, clip, folder), work))
            except Exception as error:
                failed[project.slug] = str(error)

        results = rgbd.build_on_modal([(frames, work) for _, _, frames, work in to_build]) if to_build else ()
        for (project, clip, _, work), result in zip(to_build, results, strict=True):
            if isinstance(result, Exception):
                failed[project.slug] = str(result)
                continue
            sprites[project.slug] = result
            (work / "built.json").write_text(json.dumps({"clip": asdict(clip), "sprite": result.to_stored()}))

    for slug, sprite in sprites.items():
        kb = {name: (WORK_DIR / slug / name).stat().st_size // 1024 for name in sprite.files}
        print(f"{slug}: {sprite.frames} frames, KB {kb}")
        if args.publish:
            try:
                rgbd.record_atlases(slug, rgbd.upload_atlases(sprite, WORK_DIR / slug, slug))
            except Exception as error:
                failed[slug] = str(error)

    for slug, reason in failed.items():
        print(f"FAILED {slug}: {reason}", file=sys.stderr)
    print(f"{len(projects) - len(failed)} built, {len(failed)} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
