import { withShowDrafts } from '../core/show-drafts';

const PROJECT_PARAM = 'project';
/** Switches for looking at the page, which opening and closing a project must not lose. */
const KEPT_PARAMS = ['controls', 'titles'];

/** `/test?project=slug` or `/test/slug`. */
export function projectSlugFromSceneUrl(href: string, basePath: string): string | null {
  const url = new URL(href, window.location.origin);
  const fromQuery = url.searchParams.get(PROJECT_PARAM)?.trim();
  if (fromQuery) return fromQuery;

  const prefix = `${basePath.replace(/\/$/, '')}/`;
  if (!url.pathname.startsWith(prefix)) return null;
  const segment = url.pathname.slice(prefix.length).split('/')[0] ?? '';
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return segment.trim() || null;
  }
}

export function sceneUrl(slug: string | null, basePath: string): string {
  const url = new URL(withShowDrafts(basePath));
  const current = new URLSearchParams(window.location.search);
  KEPT_PARAMS.forEach((name) => {
    const value = current.get(name);
    if (value !== null) url.searchParams.set(name, value);
  });
  if (slug) url.searchParams.set(PROJECT_PARAM, slug);
  return url.toString();
}

/** The URL alone says what is open, so history entries carry no state. */
export function writeSceneUrl(mode: 'push' | 'replace', slug: string | null, basePath: string): void {
  const method = mode === 'push' ? 'pushState' : 'replaceState';
  window.history[method](null, '', sceneUrl(slug, basePath));
}
