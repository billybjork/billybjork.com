import unittest
from unittest.mock import patch

from cms.projects import ProjectInfo, ProjectVideo, load_all_projects
from tests.support import managed_test_app


class ProjectCardTests(unittest.TestCase):
    def test_thumbnail_takes_the_video_shape_over_the_sprite_shape(self) -> None:
        card = ProjectInfo(
            slug="portrait",
            video=ProjectVideo(
                hls="https://example.com/master.m3u8",
                sprite_sheet="https://example.com/sprite.jpg",
                frames=60,
                columns=5,
                rows=12,
                frame_width=320,
                frame_height=180,
                video_width=1216,
                video_height=2160,
            ),
        ).to_card()

        self.assertAlmostEqual(card.hero_aspect_ratio or 0, 1216 / 2160)

    def test_thumbnail_falls_back_to_the_sprite_shape_without_video_dimensions(self) -> None:
        card = ProjectInfo(
            slug="sprite-only",
            video=ProjectVideo(
                sprite_sheet="https://example.com/sprite.jpg", frame_width=320, frame_height=240
            ),
        ).to_card()

        self.assertAlmostEqual(card.hero_aspect_ratio or 0, 320 / 240)


class ProjectOrderTests(unittest.TestCase):
    def test_same_day_projects_keep_one_order_however_the_disk_lists_them(self) -> None:
        with managed_test_app() as app:
            source = app.project_file.read_text(encoding="utf-8")
            for slug in ("b", "a"):
                (app.projects_dir / f"{slug}.md").write_text(source, encoding="utf-8")
            files = sorted(app.projects_dir.glob("*.md"))
            for listed in (files, files[::-1]):
                with patch("pathlib.Path.glob", return_value=listed):
                    self.assertEqual([project.slug for project in load_all_projects()], ["a", "b", "sample-project"])


if __name__ == "__main__":
    unittest.main()
