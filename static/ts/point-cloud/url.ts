import { withShowDrafts } from '../core/show-drafts';

/** The project a URL opens: `/slug`, under the page's base path if it has one. */
export function projectSlugFromSceneUrl(href: string, basePath: string): string | null {
  const { pathname } = new URL(href, window.location.origin);
  if (!pathname.startsWith(`${basePath}/`)) return null;
  const segment = pathname.slice(basePath.length + 1).split('/')[0] ?? '';
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return null;
  }
}

export function sceneUrl(slug: string | null, basePath: string): string {
  const url = new URL(withShowDrafts(slug ? `${basePath}/${encodeURIComponent(slug)}` : basePath || '/'));
  const current = new URLSearchParams(window.location.search);
  // The tuning panel's switch, which opening and closing a project must not lose.
  const controls = current.get('controls');
  if (controls !== null) url.searchParams.set('controls', controls);
  // Opening the project the URL already names keeps the heading it points at.
  if (slug && projectSlugFromSceneUrl(window.location.href, basePath) === slug) {
    url.hash = window.location.hash;
  }
  return url.toString();
}

/** The URL alone says what is open, so history entries carry no state. */
export function writeSceneUrl(mode: 'push' | 'replace', slug: string | null, basePath: string): void {
  const method = mode === 'push' ? 'pushState' : 'replaceState';
  window.history[method](null, '', sceneUrl(slug, basePath));
}
