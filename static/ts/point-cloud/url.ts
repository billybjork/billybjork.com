import { inThisView } from '../core/homepage-view';
import { projectSlugFromPath } from '../core/project-path';
import { withShowDrafts } from '../core/show-drafts';

/** Where a project, or the list, lives. */
export function sceneUrl(slug: string | null): string {
  const url = new URL(inThisView(withShowDrafts(slug ? `/${encodeURIComponent(slug)}` : '/')));
  // Opening the project the URL already names keeps the heading it points at.
  if (slug && projectSlugFromPath(window.location.pathname) === slug) {
    url.hash = window.location.hash;
  }
  return url.toString();
}

/** The URL alone says what is open, so history entries carry no state. */
export function writeSceneUrl(mode: 'push' | 'replace', slug: string | null): void {
  const method = mode === 'push' ? 'pushState' : 'replaceState';
  window.history[method](null, '', sceneUrl(slug));
}
