"""/static, in brotli where the build made it."""
from __future__ import annotations

import mimetypes

from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope


def _accepts_brotli(scope: Scope) -> bool:
    codings = Headers(scope=scope).get("accept-encoding", "").split(",")
    return "br" in {coding.split(";")[0].strip() for coding in codings}


class CompressedStaticFiles(StaticFiles):
    """Serves `file.br`, which `npm run build` writes beside each bundle, as `file`."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        if not path.endswith((".js", ".css")) or not _accepts_brotli(scope):
            return await super().get_response(path, scope)
        try:
            response = await super().get_response(f"{path}.br", scope)
        except HTTPException:
            return await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Content-Type"] = f"{mimetypes.guess_type(path)[0]}; charset=utf-8"
            response.headers["Content-Encoding"] = "br"
        response.headers.add_vary_header("Accept-Encoding")
        return response
