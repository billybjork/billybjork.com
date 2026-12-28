import os
import unittest
from unittest.mock import patch

import httpx
from starlette.requests import Request

import edge_cache
from client_address import client_ip
from tests.support import managed_test_app

CONFIGURED = {"CLOUDFLARE_ZONE_ID": "zone", "CLOUDFLARE_PURGE_TOKEN": "token"}


class FakeTimer:
    """Collects what would run later; the test runs it."""

    started: list["FakeTimer"] = []

    def __init__(self, delay, function, args=()) -> None:
        self.delay, self.function, self.args = delay, function, args

    def start(self) -> None:
        self.started.append(self)

    def run(self) -> None:
        self.function(*self.args)


class EdgeCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        FakeTimer.started = []
        edge_cache._content_timer = None
        self.addCleanup(setattr, edge_cache, "_content_timer", None)
        timer = patch("edge_cache.threading.Timer", FakeTimer)
        timer.start()
        self.addCleanup(timer.stop)
        post = patch("edge_cache.httpx.post", return_value=httpx.Response(200, request=httpx.Request("POST", "https://x")))
        self.post = post.start()
        self.addCleanup(post.stop)

    def test_saves_close_together_share_a_purge_and_a_later_one_gets_its_own(self) -> None:
        with patch.dict(os.environ, CONFIGURED):
            edge_cache.content_changed()
            edge_cache.content_changed()
            self.assertEqual(len(FakeTimer.started), 1)
            FakeTimer.started[0].run()
            self.assertEqual(self.post.call_args.kwargs["json"], {"tags": ["content"]})
            edge_cache.content_changed()
            self.assertEqual(len(FakeTimer.started), 2)

    def test_a_failed_purge_is_tried_again_and_then_given_up(self) -> None:
        self.post.side_effect = httpx.ConnectError("down")
        with patch.dict(os.environ, CONFIGURED), self.assertLogs("edge_cache", "ERROR"):
            edge_cache.version_started()
            for index in range(3):
                FakeTimer.started[index].run()
        self.assertEqual((self.post.call_count, len(FakeTimer.started)), (3, 3))

    def test_nothing_is_purged_without_a_token(self) -> None:
        with patch.dict(os.environ, {"CLOUDFLARE_ZONE_ID": "zone", "CLOUDFLARE_PURGE_TOKEN": ""}):
            edge_cache.content_changed()
            edge_cache.version_started()
        self.assertEqual(FakeTimer.started, [])

    def test_saving_and_deleting_a_project_clear_the_edge(self) -> None:
        with managed_test_app() as app, patch("cms.documents.edge_cache.content_changed") as changed:
            app.login()
            app.client.post("/api/create-project", json={"name": "New", "slug": "new-one"})
            self.assertEqual(changed.call_count, 1)
            app.client.delete("/api/project/new-one")
            self.assertEqual(changed.call_count, 2)


class ClientAddressTests(unittest.TestCase):
    def test_the_visitor_is_who_cloudflare_says_it_is(self) -> None:
        def ip(headers):
            encoded = [(name.encode(), value.encode()) for name, value in headers.items()]
            return client_ip(Request({"type": "http", "headers": encoded, "client": ("10.0.0.1", 1)}))

        self.assertEqual(ip({"cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "172.64.0.1"}), "198.51.100.7")
        self.assertEqual(ip({"x-forwarded-for": "198.51.100.8, 10.0.0.2"}), "198.51.100.8")
        self.assertEqual(ip({}), "10.0.0.1")
