"""The formats Python shares with the TypeScript frontend; tests/frontend reads the same fixtures."""
import base64
import json
import unittest
from pathlib import Path

from bs4 import BeautifulSoup

from cms.markdown import markdown_to_html
from cms.projects import validate_slug
from tests.support import managed_test_app

FIXTURES = Path(__file__).parent / "fixtures"


class BlockFormatTests(unittest.TestCase):
    def setUp(self) -> None:
        self.html = markdown_to_html((FIXTURES / "block-format.md").read_text(encoding="utf-8"))

    def test_each_marker_renders_as_its_block(self) -> None:
        self.assertEqual(self.html.count('class="content-block'), 6)
        self.assertIn('<div class="content-col content-col-left"><p>Left column</p></div>', self.html)
        self.assertIn('<div class="content-col content-col-right"><p>Right column</p></div>', self.html)
        self.assertIn('class="html-block-sandbox"', self.html)
        self.assertIn('style="height: 240px"', self.html)
        self.assertIn('<div style="text-align: center">', self.html)
        self.assertNotIn("<!--", self.html)


class PublishedBlockStyleTests(unittest.TestCase):
    def test_every_block_class_the_editor_can_write_is_styled(self) -> None:
        css = (FIXTURES.parent.parent / "static/ts/project/styles.css").read_text(encoding="utf-8")
        self.assertIn(".callout", css)


class AboutContentTests(unittest.TestCase):
    """The link's markup, what /me loads to run it, and the styles it shows are all it needs to work."""

    def test_git_copy_has_the_copy_email_link(self) -> None:
        about = (FIXTURES.parent.parent / "content/about.md").read_text(encoding="utf-8")
        self.assertIn(
            '<a href="#" class="copy-text-link" data-copy-text="billy@billybjork.com" '
            'data-notification-message="Email copied to clipboard!">Hit me up!</a>',
            markdown_to_html(about),
        )

    def test_about_page_loads_the_copy_handler(self) -> None:
        with managed_test_app() as app:
            self.assertIn("build/about.js", app.client.get("/me").text)

    def test_copy_styles_are_in_the_stylesheet_every_page_loads(self) -> None:
        css = (FIXTURES.parent.parent / "static/css/styles.css").read_text(encoding="utf-8")
        self.assertIn(".copy-notification", css)
        self.assertIn("@keyframes fadeInOut", css)


class SlugTests(unittest.TestCase):
    def test_slug_rules(self) -> None:
        cases = json.loads((FIXTURES / "slugs.json").read_text(encoding="utf-8"))
        for slug in cases["valid"]:
            self.assertTrue(validate_slug(slug), slug)
        for slug in cases["invalid"]:
            self.assertFalse(validate_slug(slug), slug)


CONTRACT_PROJECT = """---
name: Contract Project
slug: contract-project
date: 2024-01-15
draft: false
pinned: false
video:
  hls: https://media.test/contract/master.m3u8
  thumbnail: https://media.test/contract/poster.webp
  spriteSheet: https://media.test/contract/sprite.webp
  frames: 60
  columns: 5
  rows: 12
  frame_width: 320
  frame_height: 180
  video_width: 1920
  video_height: 1080
  rgbd:
    base_url: https://media.test/images/rgbd/contract/1700000000
    frames: 30
    columns: 5
    sizes: [640x360, 320x180]
---

<video src="https://media.test/contract/inline.mp4" loop muted></video>

<!-- block -->

<!-- html -->
<p>caf\u00e9</p>
<!-- /html -->
"""


class FrontendMarkupTests(unittest.TestCase):
    """The markup the frontend reads. tests/frontend builds its fixtures against the same list."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.contract = json.loads((FIXTURES / "frontend-contract.json").read_text(encoding="utf-8"))

    def assert_contract(self, html: str, selectors: list[str]) -> BeautifulSoup:
        soup = BeautifulSoup(html, "html.parser")
        for selector in selectors:
            self.assertTrue(soup.select(selector), f"rendered page has nothing matching {selector}")
        return soup

    def test_homepage_and_detail_fragment_carry_what_the_frontend_reads(self) -> None:
        with managed_test_app() as app:
            (app.projects_dir / "contract-project.md").write_text(CONTRACT_PROJECT, encoding="utf-8")

            self.assert_contract(app.client.get("/?view=clouds").text, self.contract["homepage"])
            self.assert_contract(app.client.get("/contract-project?view=clouds").text, self.contract["homepage"])

            fragment = app.client.get("/contract-project?_partial=1")
            soup = self.assert_contract(fragment.text, self.contract["detailFragment"])
            self.assertNotIn("<html", fragment.text)
            encoded = soup.select_one(".html-block-sandbox")["data-html-b64"]
            self.assertIn("caf\u00e9", base64.b64decode(encoded).decode("utf-8"))

            app.login()
            self.assert_contract(app.client.get("/?view=clouds").text, self.contract["homepageForEditors"])
            self.assert_contract(app.client.get("/contract-project?edit").text, self.contract["homepageForEditors"])

    def test_no_page_waits_for_a_stylesheet_to_paint(self) -> None:
        with managed_test_app() as app:
            for path in ("/", "/sample-project", "/me", "/missing"):
                soup = BeautifulSoup(app.client.get(path).text, "html.parser")
                self.assertEqual(soup.select('link[rel="stylesheet"]'), [], path)
                styles = "".join(style.get_text() for style in soup.select("style"))
                self.assertIn("--background-color", styles, path)
                # Relative URLs would resolve against the page.
                self.assertNotIn("../", styles, path)
                font = soup.select_one('link[rel="preload"][as="font"]')["href"]
                self.assertIn(f'url("{font}")', styles, path)

    def test_the_roll_reaches_behind_safaris_bars_before_its_script_is_here(self) -> None:
        with managed_test_app() as app:
            page = BeautifulSoup(app.client.get("/").text, "html.parser").select_one(".roll-page")
            first = page.find(True)
            self.assertEqual(first.name, "script")
            self.assertIn("--rise", first.get_text())

    def test_each_page_loads_its_own_versioned_assets(self) -> None:
        with managed_test_app() as app:
            homepage = app.client.get("/").text
            self.assertIn("build/roll.js", homepage)
            self.assertNotIn("build/edit.js", homepage)
            # The other view costs the homepage nothing until its key is pressed.
            self.assertNotIn("point-cloud", homepage)

            clouds = app.client.get("/?view=clouds").text
            self.assertIn("build/point-cloud.js", clouds)
            self.assertIn("build/point-cloud-atlas.js", clouds)
            self.assertNotIn("build/roll", clouds)

            valentine = app.client.get("/will-you-be-my-valentine").text
            self.assertRegex(valentine, r"/static/valentine/valentine\.js\?v=[0-9a-f]+")


if __name__ == "__main__":
    unittest.main()
