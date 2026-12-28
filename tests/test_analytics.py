import os
import unittest
from unittest.mock import patch

from config import AppSettings
from tests.support import managed_test_app

BROWSER = {"user-agent": "Mozilla/5.0 (iPhone)"}
OPEN = "/sample-project?_partial=1"


def _views(app) -> list[str]:
    return [key for key in app.storage.objects if key.startswith("views/")]


class PageViewTests(unittest.TestCase):
    def test_opening_a_project_counts_and_prefetching_it_or_loading_its_page_does_not(self) -> None:
        with managed_test_app(record_views=True) as app:
            self.assertIn("Seed project body", app.client.get(f"{OPEN}&_prefetch=1", headers=BROWSER).text)
            app.client.get("/sample-project", headers=BROWSER)
            self.assertEqual(_views(app), [])
            app.client.get(OPEN, headers=BROWSER)
            self.assertEqual(len(_views(app)), 1)
            self.assertRegex(_views(app)[0], r"^views/sample-project/\d{4}-\d\d-\d\d/[0-9a-f]{16}-[0-9a-f]{16}$")

    def test_bots_do_not_count(self) -> None:
        with managed_test_app(record_views=True) as app:
            for agent in ("Googlebot/2.1", ""):
                app.client.get(OPEN, headers={"user-agent": agent})
            self.assertEqual(_views(app), [])

    def test_an_editor_does_not_count(self) -> None:
        with managed_test_app(record_views=True) as app:
            app.login()
            app.client.get(OPEN, headers=BROWSER)
            self.assertEqual(_views(app), [])

    def test_the_editor_sees_views_and_visitors_of_that_project_only(self) -> None:
        with managed_test_app(record_views=True) as app:
            for address in ("1.1.1.1", "1.1.1.1", "2.2.2.2"):
                app.client.get(OPEN, headers={**BROWSER, "x-forwarded-for": address})
            app.storage.put("views/sample-project-2/2026-01-01/aaaa-bbbb", b"")
            app.login()
            page = app.client.get("/sample-project").text
            self.assertRegex(page, r'title="Total views[^>]*>.*?</svg>\s*3\s*<')
            self.assertRegex(page, r'title="Unique visitors[^>]*>.*?</svg>\s*2\s*<')

    def test_a_failed_upload_leaves_the_page_alone(self) -> None:
        with managed_test_app(record_views=True) as app:
            app.storage.failing_upload_prefixes = ("views/",)
            with self.assertLogs("routers.pages", "WARNING"):
                self.assertEqual(app.client.get(OPEN, headers=BROWSER).status_code, 200)

    def test_a_renamed_project_keeps_its_views(self) -> None:
        with managed_test_app() as app:
            views = [f"2026-01-0{day}/aaaa-{day}" for day in range(1, 6)]
            for view in views:
                app.storage.put(f"views/sample-project/{view}", b"")
            app.storage.put("views/sample-project-2/2026-01-01/bbbb-1", b"")
            app.login()
            self._rename(app)
            self.assertEqual(
                sorted(_views(app)),
                sorted(["views/sample-project-2/2026-01-01/bbbb-1", *(f"views/moved/{view}" for view in views)]),
            )

    def test_a_failed_move_keeps_the_old_views_and_the_rename(self) -> None:
        with managed_test_app() as app:
            app.storage.put("views/sample-project/2026-01-01/aaaa-1", b"")
            app.storage.failing_upload_prefixes = ("views/",)
            app.login()
            with self.assertLogs("routers.admin", "ERROR"):
                self._rename(app)
            self.assertEqual(_views(app), ["views/sample-project/2026-01-01/aaaa-1"])
            self.assertTrue((app.projects_dir / "moved.md").exists())

    def _rename(self, app) -> None:
        revision = app.client.get("/api/project/sample-project").json()["revision"]
        response = app.client.post(
            "/api/save-project",
            json={
                "slug": "moved",
                "original_slug": "sample-project",
                "name": "Moved",
                "date": "2024-01-15",
                "markdown": "Body",
                "base_revision": revision,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)

    def test_only_production_counts(self) -> None:
        with managed_test_app() as app:
            app.client.get(OPEN, headers=BROWSER)
            self.assertEqual(_views(app), [])
        for name, expected in (("production", True), ("staging", False), ("", False)):
            with patch.dict(os.environ, {"RAILWAY_ENVIRONMENT_NAME": name}):
                self.assertEqual(AppSettings.from_env().record_views, expected)


if __name__ == "__main__":
    unittest.main()
