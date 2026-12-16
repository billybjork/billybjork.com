"""RGBD atlases: the colour and depth frames behind a project's point cloud.

A project stores the folder its atlases are in, how many frames they hold and the frame
sizes they come in. File names, rows and sheet sizes follow from that, here and only here.
"""
from __future__ import annotations

from dataclasses import dataclass

from object_storage import rewrite_managed_public_url

# WebGL on many phones refuses a texture with a longer edge than this.
MAX_ATLAS_EDGE = 4096
FRAME_LONG_EDGES = (640, 320)
RGBD_FPS = 10


def frame_sizes(source_width: int, source_height: int) -> tuple[tuple[int, int], ...]:
    """Frame sizes in the source's aspect ratio, largest first, one per FRAME_LONG_EDGES."""
    longest = max(source_width, source_height)
    return tuple(
        (max(1, round(source_width * edge / longest)), max(1, round(source_height * edge / longest)))
        for edge in FRAME_LONG_EDGES
    )


def max_frames(frame_width: int, frame_height: int) -> int:
    return (MAX_ATLAS_EDGE // frame_width) * (MAX_ATLAS_EDGE // frame_height)


def atlas_columns(frames: int, frame_width: int, frame_height: int) -> int:
    """The grid with the fewest empty cells that fits MAX_ATLAS_EDGE; of those, the squarest sheet."""
    fitting = [
        columns
        for columns in range(1, min(frames, MAX_ATLAS_EDGE // frame_width) + 1)
        if _rows(frames, columns) * frame_height <= MAX_ATLAS_EDGE
    ]
    if not fitting:
        raise ValueError(f"{frames} frames of {frame_width}x{frame_height} do not fit one atlas")
    return min(
        fitting,
        key=lambda columns: (
            columns * _rows(frames, columns),
            max(columns * frame_width, _rows(frames, columns) * frame_height),
        ),
    )


def _rows(frames: int, columns: int) -> int:
    return -(-frames // columns)


def _size_key(size: tuple[int, int]) -> str:
    return f"{size[0]}x{size[1]}"


def rgb_file(size: tuple[int, int]) -> str:
    return f"rgb_{_size_key(size)}.avif"


def depth_file(size: tuple[int, int]) -> str:
    return f"depth_{_size_key(size)}.avif"


@dataclass(frozen=True)
class RgbdSprite:
    """The `video.rgbd` frontmatter."""

    base_url: str
    frames: int
    columns: int
    sizes: tuple[tuple[int, int], ...]

    @classmethod
    def from_stored(cls, raw) -> "RgbdSprite | None":
        """None for anything malformed: the project then shows its still thumbnail."""
        try:
            base_url = rewrite_managed_public_url(raw["base_url"].strip().rstrip("/"))
            sizes = tuple(tuple(int(edge) for edge in size.split("x")) for size in raw["sizes"])
            sprite = cls(base_url, int(raw["frames"]), int(raw["columns"]), sizes)
        except (AttributeError, KeyError, TypeError, ValueError):
            return None
        positive = [sprite.frames, sprite.columns, *(edge for size in sizes for edge in size)]
        well_formed = base_url and sizes and all(len(size) == 2 for size in sizes) and min(positive) > 0
        return sprite if well_formed else None

    def to_stored(self) -> dict:
        return {
            "base_url": self.base_url,
            "frames": self.frames,
            "columns": self.columns,
            "sizes": [_size_key(size) for size in self.sizes],
        }

    @property
    def files(self) -> list[str]:
        return [name for size in self.sizes for name in (rgb_file(size), depth_file(size))]

    @property
    def asset_urls(self) -> set[str]:
        return {f"{self.base_url}/{name}" for name in self.files}

    def to_client(self) -> dict:
        """What the page's renderer reads."""
        width, height = self.sizes[0]
        rows = _rows(self.frames, self.columns)
        return {
            "base_url": self.base_url,
            "frames": self.frames,
            "columns": self.columns,
            "rows": rows,
            "aspect_ratio": width / height,
            # The folder is new for every build, so its name is the version.
            "atlas_version": self.base_url.rsplit("/", 1)[-1],
            "resolutions": {
                _size_key(size): {
                    "frame_width": size[0],
                    "frame_height": size[1],
                    "sheet_width": self.columns * size[0],
                    "sheet_height": rows * size[1],
                    "rgb_file": rgb_file(size),
                    "depth_file": depth_file(size),
                }
                for size in self.sizes
            },
        }
