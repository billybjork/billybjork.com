"""Turn matching colour and depth frames into the atlases media.rgbd_format describes."""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

from media.rgbd_format import RgbdSprite, atlas_columns, depth_file, rgb_file

# Greyscale AVIF is full range. Lossy WebP is not: it leaves 220 of 256 depth levels,
# which shows as steps in smooth depth.
RGB_AVIF = {"quality": 60, "speed": 4}
DEPTH_AVIF = {"quality": 85, "speed": 4}


def to_grey(depth: np.ndarray) -> list[Image.Image]:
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


def write_atlases(
    rgb: list[Image.Image],
    depth: list[Image.Image],
    sizes: tuple[tuple[int, int], ...],
    folder: Path,
    base_url: str,
) -> RgbdSprite:
    if len(rgb) != len(depth):
        raise ValueError(f"{len(rgb)} colour frames but {len(depth)} depth frames")
    columns = atlas_columns(len(rgb), *sizes[0])
    folder.mkdir(parents=True, exist_ok=True)
    for size in sizes:
        _sheet(rgb, columns, size).save(folder / rgb_file(size), **RGB_AVIF)
        _sheet(depth, columns, size).save(folder / depth_file(size), **DEPTH_AVIF)
    return RgbdSprite(base_url=base_url, frames=len(rgb), columns=columns, sizes=sizes)
