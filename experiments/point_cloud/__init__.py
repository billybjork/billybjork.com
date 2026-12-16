"""
The /test page: projects as point clouds, rendered from the RGBD atlases their frontmatter names.

Its Python and templates live here, its frontend in static/ts/point-cloud.
The rest of the site does not import from this folder except `install`,
called from main.create_app.
"""
from fastapi import FastAPI

from .router import router


def install(app: FastAPI) -> None:
    app.include_router(router)
