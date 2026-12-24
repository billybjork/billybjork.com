import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from static_files import CompressedStaticFiles


class CompressedStaticFilesTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        (root / "both.js").write_text("plain")
        (root / "both.js.br").write_bytes(b"compressed")
        (root / "plain.css").write_text("plain")
        app = FastAPI()
        app.mount("/static", CompressedStaticFiles(directory=root))
        self.client = TestClient(app)

    def _get(self, name: str, accepts: str):
        with self.client.stream("GET", f"/static/{name}", headers={"accept-encoding": accepts}) as response:
            return response.status_code, response.headers, b"".join(response.iter_raw())

    def test_serves_the_compressed_file_as_the_one_it_was_made_from(self) -> None:
        status, headers, body = self._get("both.js", "gzip, br;q=1.0")
        self.assertEqual((status, body), (200, b"compressed"))
        self.assertEqual(headers["content-encoding"], "br")
        self.assertIn("javascript", headers["content-type"])
        self.assertEqual(headers["vary"], "Accept-Encoding")

    def test_serves_the_file_itself_to_a_browser_without_brotli_and_where_there_is_no_compressed_one(self) -> None:
        for name, accepts in (("both.js", "gzip"), ("plain.css", "br")):
            status, headers, body = self._get(name, accepts)
            self.assertEqual((status, body), (200, b"plain"))
            self.assertNotIn("content-encoding", headers)
        self.assertEqual(self._get("missing.js", "br")[0], 404)


if __name__ == "__main__":
    unittest.main()
