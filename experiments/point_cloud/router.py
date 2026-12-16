from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import HTMLResponse

from cms.projects import ProjectInfo, load_project
from edit_auth import is_edit_mode
from templating import build_templates

_HERE = Path(__file__).parent
_PROJECTS_FILE = _HERE / "projects.json"
_SPRITES_DIR = _HERE / "static" / "rgbd-sprites"


_templates = build_templates(_HERE / "templates")

router = APIRouter()


@dataclass(frozen=True)
class _PointCloudProject:
    project: ProjectInfo
    rgbd: dict
    stage_aspect_ratio: float


def _load_rgbd(sprite_id: str) -> dict:
    """What the page needs to draw a project's point cloud: where its atlases are, and their metadata."""
    metadata = json.loads((_SPRITES_DIR / sprite_id / "metadata.json").read_text(encoding="utf-8"))
    return {"base_url": f"/static/test/rgbd-sprites/{sprite_id}", **metadata}


def _load_projects() -> list[_PointCloudProject]:
    projects = []
    for entry in json.loads(_PROJECTS_FILE.read_text(encoding="utf-8"))["projects"]:
        project = load_project(entry["slug"])
        if not project:
            continue
        rgbd = _load_rgbd(entry["sprite_id"])
        projects.append(
            _PointCloudProject(
                project=project,
                rgbd=rgbd,
                stage_aspect_ratio=project.video.aspect_ratio or rgbd["aspect_ratio"],
            )
        )
    return projects


def _render(request: Request, initial_slug: str | None) -> HTMLResponse:
    projects = _load_projects()
    if initial_slug and initial_slug not in {entry.project.slug for entry in projects}:
        raise HTTPException(status_code=404, detail="Project not found in /test")

    return _templates.TemplateResponse(
        request,
        "test.html",
        {
            "projects": projects,
            "page_title": "Point Cloud Shared Renderer Test",
            "page_meta_description": "Testing shared-canvas point cloud rendering from RGBD sprite sheets",
            "is_dev_mode": is_edit_mode(request),
            "show_controls": is_edit_mode(request) or request.query_params.get("controls") == "1",
        },
    )


@router.get("/test", response_class=HTMLResponse)
async def test_page(request: Request, project: str | None = Query(None)):
    return _render(request, (project or "").strip() or None)


@router.get("/test/{project_slug}", response_class=HTMLResponse)
async def test_project_page(request: Request, project_slug: str):
    return _render(request, project_slug)
