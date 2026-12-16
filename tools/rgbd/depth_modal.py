"""Point-cloud atlases on Modal: a clip's frames in, AVIF atlases out. media/rgbd.py calls the deployed app.

Depth comes from Video Depth Anything on a GPU, run on the very frames the colour atlas holds, so
the two cannot drift apart. The atlases are encoded here too: Railway's image has no libstdc++,
which numpy and Pillow's AVIF encoder need. An idle app costs nothing.

    just rgbd-deploy        after any change here
"""
from __future__ import annotations

import modal

VDA_COMMIT = "4f5ae23172ba60fd7bc11ef671cca678842c7072"
CHECKPOINT = "video_depth_anything_vitl.pth"

app = modal.App("rgbd-depth")
checkpoints = modal.Volume.from_name("vda-checkpoints", create_if_missing=True)
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch==2.1.1",
        "torchvision==0.16.1",
        "xformers==0.0.23",
        "numpy==1.24.0",
        "opencv-python-headless==4.9.0.80",
        "pillow",
        "einops==0.4.1",
        "easydict",
        "tqdm",
        "huggingface_hub",
    )
    .run_commands(
        "git clone https://github.com/DepthAnything/Video-Depth-Anything /app/vda",
        f"git -C /app/vda checkout {VDA_COMMIT}",
    )
    .env({"PYTHONPATH": "/app/vda"})
)


@app.cls(
    image=image,
    gpu="A100",
    volumes={"/checkpoints": checkpoints},
    timeout=600,
    scaledown_window=2,  # idle GPU seconds cost as much as busy ones
    max_containers=1,
)
class Depth:
    @modal.enter()
    def load(self) -> None:
        from pathlib import Path

        import torch
        from video_depth_anything.video_depth import VideoDepthAnything

        path = Path("/checkpoints") / CHECKPOINT
        if not path.exists():
            from huggingface_hub import hf_hub_download

            hf_hub_download("depth-anything/Video-Depth-Anything-Large", CHECKPOINT, local_dir="/checkpoints")
            checkpoints.commit()
        model = VideoDepthAnything(encoder="vitl", features=256, out_channels=[256, 512, 1024, 1024])
        model.load_state_dict(torch.load(path, map_location="cpu"), strict=True)
        self.model = model.to("cuda").eval()

    @modal.method()
    def infer(self, frames: list[bytes]) -> bytes:
        """JPEG frames to an .npy of 8-bit depth [frame, y, x], larger is nearer.

        Normalized over the whole clip, so depth does not pump from frame to frame.
        """
        import io

        import numpy as np
        from PIL import Image

        video = np.stack([np.asarray(Image.open(io.BytesIO(frame)).convert("RGB")) for frame in frames])
        depth, _ = self.model.infer_video_depth(video, 10, input_size=518, device="cuda")
        low, high = float(depth.min()), float(depth.max())
        packed = io.BytesIO()
        np.save(packed, np.rint((depth - low) / max(high - low, 1e-6) * 255).astype(np.uint8))
        return packed.getvalue()


# Greyscale AVIF is full range. Lossy WebP is not: it leaves 220 of 256 depth levels,
# which shows as steps in smooth depth.
RGB_AVIF = {"quality": 60, "speed": 4}
DEPTH_AVIF = {"quality": 85, "speed": 4}


@app.function(
    image=modal.Image.debian_slim(python_version="3.12").pip_install("pillow==13.0.0", "numpy==2.5.5"),
    cpu=4,
    memory=2048,
    timeout=900,
    scaledown_window=2,
)
def build_atlases(frames: list[bytes], columns: int, sizes: list[tuple[int, int]]) -> list[tuple[bytes, bytes]]:
    """A colour and a depth atlas for each frame size, in that order."""
    import io

    import numpy as np
    from PIL import Image

    depth = np.load(io.BytesIO(Depth().infer.remote(frames)))
    colour_frames = [Image.open(io.BytesIO(frame)).convert("RGB") for frame in frames]
    depth_frames = [Image.fromarray(frame) for frame in depth]

    def atlas(tiles: list, size: tuple[int, int], options: dict) -> bytes:
        width, height = size
        sheet = Image.new(tiles[0].mode, (columns * width, -(-len(tiles) // columns) * height))
        for index, tile in enumerate(tiles):
            resized = tile.resize((width, height), Image.Resampling.LANCZOS)
            sheet.paste(resized, (index % columns * width, index // columns * height))
        packed = io.BytesIO()
        sheet.save(packed, "AVIF", **options)
        return packed.getvalue()

    return [(atlas(colour_frames, size, RGB_AVIF), atlas(depth_frames, size, DEPTH_AVIF)) for size in sizes]
