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

    def test_client_gets_every_size_with_its_files(self) -> None:
        client = RgbdSprite.from_stored(STORED).to_client()
        self.assertEqual((client["rows"], client["atlas_version"]), (6, "1700000000"))
        self.assertEqual(
            client["resolutions"]["640x480"],
            {
                "frame_width": 640,
                "frame_height": 480,
                "sheet_width": 3200,
                "sheet_height": 2880,
                "rgb_file": "rgb_640x480.avif",
                "depth_file": "depth_640x480.avif",
            },
        )

    def test_malformed_frontmatter_means_no_point_cloud(self) -> None:
        for change in ({"frames": 0}, {"sizes": []}, {"sizes": ["640"]}, {"base_url": ""}, {"columns": "x"}):
            self.assertIsNone(RgbdSprite.from_stored({**STORED, **change}), change)
        for raw in (None, "surf", []):
            self.assertIsNone(RgbdSprite.from_stored(raw))


if __name__ == "__main__":
    unittest.main()
