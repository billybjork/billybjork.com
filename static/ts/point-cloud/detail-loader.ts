import { warmHlsScript } from '../core/hls';
import { withShowDrafts } from '../core/show-drafts';

function fragmentUrl(slug: string, prefetch: boolean): string {
  return withShowDrafts(`/${encodeURIComponent(slug)}?_partial=1${prefetch ? '&_prefetch=1' : ''}`);
}

async function fetchFragment(slug: string, prefetch: boolean): Promise<string> {
  const response = await fetch(fragmentUrl(slug, prefetch));
  if (!response.ok) throw new Error(`Failed to fetch project detail (${response.status})`);
  return response.text();
}

/** Fetches detail fragments, ahead of the click where it can. Only an open counts as a view. */
export class DetailLoader {
  private readonly fragments = new Map<string, { html: Promise<string>; counted: boolean }>();
  private readonly warmedStreams = new Set<string>();

  /** The pointer or focus reached a card: fetch what opening it will need. */
  prefetch(slug: string, hlsUrl: string): void {
    warmHlsScript();
    if (hlsUrl && !this.warmedStreams.has(hlsUrl)) {
      this.warmedStreams.add(hlsUrl);
      void fetch(hlsUrl, { mode: 'no-cors', credentials: 'omit' }).catch(() => {});
    }
    if (!this.fragments.has(slug)) {
      this.request(slug, true).catch(() => {
        // The open itself tries again and reports.
      });
    }
  }

  load(slug: string): Promise<string> {
    const known = this.fragments.get(slug);
    if (!known) return this.request(slug, false);

    if (!known.counted) {
      // The server counts a view when it serves the fragment for an open, and this one was served for a prefetch.
      known.counted = true;
      void fetch(fragmentUrl(slug, false)).catch(() => {});
    }
    return known.html.catch(() => this.request(slug, false));
  }

  private request(slug: string, prefetch: boolean): Promise<string> {
    const html = fetchFragment(slug, prefetch);
    this.fragments.set(slug, { html, counted: !prefetch });
    html.catch(() => this.fragments.delete(slug));
    return html;
  }
}
