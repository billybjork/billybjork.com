import unittest

from media.rgbd_format import MAX_ATLAS_EDGE, RgbdSprite, atlas_columns, frame_sizes, max_frames

STORED = {
    "base_url": "https://media.test/images/rgbd/surf/1700000000",
    "frames": 30,
    "columns": 5,
    "sizes": ["640x480", "320x240"],
}


class AtlasLayoutTests(unittest.TestCase):
    def test_every_shape_and_frame_count_fits_the_texture_limit(self) -> None:
        for source in ((1920, 1080), (1080, 810), (1216, 2160), (1080, 1350), (1080, 450), (1000, 1000)):
            width, height = frame_sizes(*source)[0]
            self.assertEqual(max(width, height), 640)
            self.assertAlmostEqual(width / height, source[0] / source[1], delta=0.01)
            for frames in range(1, max_frames(width, height) + 1):
                columns = atlas_columns(frames, width, height)
                self.assertLessEqual(columns * width, MAX_ATLAS_EDGE)
                self.assertLessEqual(-(-frames // columns) * height, MAX_ATLAS_EDGE)
            with self.assertRaises(ValueError):
                atlas_columns(frames + 1, width, height)


class StoredRgbdTests(unittest.TestCase):
    def test_frontmatter_round_trips(self) -> None:
        self.assertEqual(RgbdSprite.from_stored(STORED).to_stored(), STORED)

    def test_client_gets_the_smallest_atlas_and_storage_keeps_both(self) -> None:
        sprite = RgbdSprite.from_stored(STORED)
        self.assertEqual(len(sprite.asset_urls), 4)
        self.assertEqual(
            sprite.to_client(),
            {
                "base_url": STORED["base_url"],
                "atlas_version": "1700000000",
                "columns": 5,
                "frames": 30,
                "frame_width": 320,
                "frame_height": 240,
                "sheet_width": 1600,
                "sheet_height": 1440,
                "rgb_file": "rgb_320x240.avif",
                "depth_file": "depth_320x240.avif",
            },
        )
        for sizes, expected in [(["180x320", "360x640"], "180x320"), (["640x480"], "640x480")]:
            client = RgbdSprite.from_stored({**STORED, "sizes": sizes}).to_client()
            self.assertEqual(client["rgb_file"], f"rgb_{expected}.avif")

    def test_malformed_frontmatter_means_no_point_cloud(self) -> None:
        for change in ({"frames": 0}, {"sizes": []}, {"sizes": ["640"]}, {"base_url": ""}, {"columns": "x"}):
            self.assertIsNone(RgbdSprite.from_stored({**STORED, **change}), change)
        for raw in (None, "surf", []):
            self.assertIsNone(RgbdSprite.from_stored(raw))


if __name__ == "__main__":
    unittest.main()
