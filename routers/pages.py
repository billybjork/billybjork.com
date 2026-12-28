from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

from analytics import get_project_stats, is_bot, record_view
from client_address import client_ip
from cms.about import load_about
from cms.projects import ProjectCard, ProjectInfo, load_all_projects, load_project
from cms.site_settings import load_site_settings
from edit_auth import is_edit_mode
from templating import SRC_DIR, templates

logger = logging.getLogger(__name__)

router = APIRouter()


def _is_partial_request(request: Request) -> bool:
    """The homepage fetches project details as fragments with `_partial`."""
    return request.query_params.get("_partial") == "1"


def _homepage_cards(drafts_only: bool) -> list[ProjectCard]:
    projects = load_all_projects(include_drafts=drafts_only)
    if drafts_only:
        projects = [project for project in projects if project.is_draft]
    return [project.to_card() for project in projects]


def _page_context(request: Request) -> dict:
    site = load_site_settings()
    return {
        "site": site,
        "is_dev_mode": is_edit_mode(request),
        "og_image_link": site.about_photo_link,
    }


def _visible_project(request: Request, slug: str) -> ProjectInfo:
    """The project, or a 404 for one that does not exist or is a draft this visitor may not see."""
    project = load_project(slug)
    if not project or (project.is_draft and not is_edit_mode(request)):
        raise HTTPException(status_code=404, detail="Project not found")
    return project


async def _stats(request: Request, slug: str) -> dict | None:
    """How often a project was seen, for its editor."""
    if not is_edit_mode(request):
        return None
    try:
        return await asyncio.to_thread(get_project_stats, slug)
    except Exception:
        logger.warning("Failed to load analytics for %s", slug, exc_info=True)
        return None


def _count_view(request: Request, slug: str) -> None:
    """Visitors only: neither bots nor whoever may edit the site."""
    settings = request.app.state.settings
    secret = settings.auth.cookie_secret
    if not settings.record_views or not secret:
        return
    if is_edit_mode(request) or is_bot(request.headers.get("user-agent")):
        return
    try:
        record_view(slug, client_ip(request), secret)
    except Exception:
        logger.warning("Failed to count a view of %s", slug, exc_info=True)


def _homepage(request: Request, context: dict) -> HTMLResponse:
    """
    The projects as a roll of paper. The `1` key swaps it for the point clouds, by loading
    `?view=clouds`, so the roll carries nothing of theirs. Projects are edited there too.
    """
    params = request.query_params
    clouds = params.get("view") == "clouds" or (context["is_dev_mode"] and "edit" in params)
    return templates.TemplateResponse(request, "clouds.html" if clouds else "roll.html", context)


def _homepage_context(request: Request, show_drafts: bool, opening: ProjectInfo | None = None) -> dict:
    """`opening` is the project the URL names; the page opens it from its place in the list, so it always has one."""
    page = _page_context(request)
    if opening:
        page["page_title"] = opening.name
        page["page_meta_description"] = opening.meta_description
        page["og_image_link"] = opening.og_image_link or page["og_image_link"]
        page["opening_slug"] = opening.slug
        page["opening_project"] = opening
    cards = _homepage_cards(show_drafts and page["is_dev_mode"])
    if opening and all(card.slug != opening.slug for card in cards):
        cards.append(opening.to_card())
    page["projects"] = cards
    return page


@router.get("/", response_class=HTMLResponse)
async def read_root(request: Request, show_drafts: bool = Query(False)):
    return _homepage(request, _homepage_context(request, show_drafts))


@router.get("/home", include_in_schema=False)
@router.get("/roll", include_in_schema=False)
async def redirect_home():
    return RedirectResponse(url="/")


@router.get("/about", include_in_schema=False)
async def redirect_about():
    return RedirectResponse(url="/me", status_code=301)


@router.get("/me", response_class=HTMLResponse)
async def read_about(request: Request):
    return templates.TemplateResponse(
        request,
        "about.html",
        {
            **_page_context(request),
            "about_content": load_about().html,
            "page_title": "About",
            "page_meta_description": "Learn more about Billy Bjork and his work.",
        },
    )


@router.api_route("/robots.txt", methods=["GET", "HEAD"], include_in_schema=False)
async def robots():
    return FileResponse(SRC_DIR / "robots.txt", media_type="text/plain")


@router.get("/{project_slug}", response_class=HTMLResponse)
async def read_project(
    request: Request,
    background_tasks: BackgroundTasks,
    project_slug: str,
    show_drafts: bool = Query(False),
):
    project = _visible_project(request, project_slug)

    if not _is_partial_request(request):
        context = _homepage_context(request, show_drafts, opening=project)
        return _homepage(request, {**context, "analytics": await _stats(request, project_slug)})

    # Views count on the fragment only: opening a project, including by direct
    # entry, always fetches it, so counting full pages too would double-count.
    # A `_prefetch` is only a pointer passing over a card.
    if request.query_params.get("_prefetch") != "1":
        background_tasks.add_task(_count_view, request, project_slug)

    return templates.TemplateResponse(
        request, "project_details.html", {"project": project, "analytics": await _stats(request, project_slug)}
    )
