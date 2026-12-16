"""The next homepage, at /test until it replaces the current one: every project, as a point cloud where it has one."""
from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from cms.projects import ProjectCard, ProjectInfo
from edit_auth import is_edit_mode
from routers.pages import homepage_context, visible_project
from templating import build_templates

_HERE = Path(__file__).parent
_PROJECTS_FILE = _HERE / "projects.json"
_SPRITES_DIR = _HERE / "static" / "rgbd-sprites"

_templates = build_templates(_HERE / "templates")

router = APIRouter()


def _load_rgbd(sprite_id: str) -> dict:
    """What the page needs to draw a project's point cloud: where its atlases are, and their metadata."""
    metadata = json.loads((_SPRITES_DIR / sprite_id / "metadata.json").read_text(encoding="utf-8"))
    return {"base_url": f"/static/test/rgbd-sprites/{sprite_id}", **metadata}


def _rgbd_by_slug(cards: list[ProjectCard]) -> dict[str, dict]:
    """The atlases each project's frontmatter names; the ones in git stand in until a project has its own."""
    entries = json.loads(_PROJECTS_FILE.read_text(encoding="utf-8"))["projects"]
    in_git = {entry["slug"]: _load_rgbd(entry["sprite_id"]) for entry in entries}
    return in_git | {card.slug: card.rgbd.to_client() for card in cards if card.rgbd}


def _render(request: Request, show_drafts: bool, opening: ProjectInfo | None = None) -> HTMLResponse:
    page = homepage_context(request, show_drafts, opening)
    rgbd = _rgbd_by_slug(page["projects"])
    # While only some projects have a cloud, the ones that do come first, where they can be looked at.
    page["projects"].sort(key=lambda card: card.slug not in rgbd)
    return _templates.TemplateResponse(
        request,
        "test.html",
        {
            **page,
            "base_path": "/test",
            "rgbd": rgbd,
            "show_controls": is_edit_mode(request) or request.query_params.get("controls") == "1",
        },
        # Every project already has its own page; this copy should stay out of search results.
        headers={"X-Robots-Tag": "noindex"},
    )


@router.get("/test", response_class=HTMLResponse)
async def test_page(request: Request, show_drafts: bool = Query(False), project: str | None = Query(None)):
    if project:
        return RedirectResponse(url=f"/test/{quote(project.strip(), safe='')}")
    return _render(request, show_drafts)


@router.get("/test/{project_slug}", response_class=HTMLResponse)
async def test_project_page(request: Request, project_slug: str, show_drafts: bool = Query(False)):
    return _render(request, show_drafts, opening=visible_project(request, project_slug))
