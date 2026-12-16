"""Video Depth Anything on a Modal GPU: frames in, one depth map per frame out.

The caller sends the frames it will put in the colour atlas, so depth and colour
cannot drift apart. media/rgbd.py calls the deployed app; an idle one costs nothing.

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
    scaledown_window=30,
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
        """JPEG frames to an .npz holding `depth`: float16 [frame, y, x], larger is nearer."""
        import io

        import numpy as np
        from PIL import Image

        video = np.stack([np.asarray(Image.open(io.BytesIO(frame)).convert("RGB")) for frame in frames])
        depth, _ = self.model.infer_video_depth(video, 10, input_size=518, device="cuda")
        packed = io.BytesIO()
        np.savez_compressed(packed, depth=depth.astype(np.float16))
        return packed.getvalue()
