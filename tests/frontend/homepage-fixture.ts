import { expect, vi } from 'vitest';

import contract from '../fixtures/frontend-contract.json';
import { readCards } from '../../static/ts/point-cloud/card';
import { ProjectTransitions } from '../../static/ts/point-cloud/projects';

export const FULL_DETAIL_HTML = `
  <section class="video-container" id="hero">
    <video data-hls-url="/video.m3u8" data-video-width="1280" data-video-height="720"></video>
  </section>
  <section class="project-content">
    <p>Body</p>
    <video class="lazy-inline-video" data-src="/inline.mp4" loop muted></video>
    <div class="html-block-sandbox" data-html-b64="PHA+SGk8L3A+"></div>
    <button class="copy-text-link" data-copy-text="http://localhost/one"></button>
  </section>
`;

/** A project with no video, which settles without a player. */
const PLAIN_DETAIL_HTML = `
  <section class="project-content">
    <h2 id="section-one">One</h2>
    <h2 id="section-two">Two</h2>
    <div class="html-block-sandbox" data-html-b64="PHA+SGk8L3A+"></div>
  </section>
`;

// The fixture mounts the page body; base.html's stylesheets and scripts are checked against the real render.
const PAGE_ASSET = /^head |^script/;

function expectContract(root: ParentNode, selectors: string[]): void {
  selectors.forEach((selector) => {
    expect(root.querySelector(selector), selector).not.toBeNull();
  });
}

const RGBD = {
  base_url: '/rgbd/one',
  frames: 2,
  columns: 2,
  rows: 1,
  aspect_ratio: 1.5,
  resolutions: {
    '300x200': { frame_width: 300, frame_height: 200, sheet_width: 600, sheet_height: 200, rgb_file: 'rgb.avif', depth_file: 'depth.avif' },
  },
};

function cardHtml(slug: string): string {
  return `
    <article class="pc-project" data-slug="${slug}" data-stage-aspect-ratio="1.5" data-hls-url="/${slug}.m3u8" data-rgbd='${JSON.stringify(RGBD)}'>
      <div class="pc-stage-toolbar edit-buttons">
        <button class="pc-edit-project" type="button" data-homepage-edit-project></button>
        <button class="pc-close-project" type="button"></button>
      </div>
      <div class="pc-stage">
        <div class="pc-thumbnail-container"><noscript></noscript></div>
        <a class="pc-card-link" href="/${slug}">${slug}</a>
        <section class="pc-hero-slot"></section>
      </div>
      <div class="pc-project-main">
        <header class="pc-project-header">
          <h2 class="pc-project-title">${slug}</h2>
          <time class="pc-project-meta">2024</time>
        </header>
        <section class="pc-project-details" hidden></section>
      </div>
    </article>`;
}

/** The homepage's body with two projects, `one` and `two`. Their posters are text, as a `<noscript>` is to a browser running script. */
export function mountHomepage(): HTMLElement {
  document.body.innerHTML = `
    <header id="main-header"><nav></nav></header>
    <canvas id="shared-depth-canvas" data-atlas-worker="/atlas.js"></canvas>
    <div id="pc-list-scene">${cardHtml('one')}${cardHtml('two')}</div>`;
  document.querySelectorAll('noscript').forEach((noscript) => {
    noscript.textContent = '<img class="pc-poster" src="/poster.webp" alt="">';
  });

  expectContract(document, [...contract.homepage, ...contract.homepageForEditors.filter((selector) => !PAGE_ASSET.test(selector))]);
  const fullDetail = document.createElement('div');
  fullDetail.innerHTML = FULL_DETAIL_HTML;
  expectContract(fullDetail, contract.detailFragment);
  return document.getElementById('pc-list-scene')!;
}

/** The homepage at `url`, without WebGL: its projects open and close, instantly unless told otherwise. */
export function openHomepage(url = '/', { reducedMotion = true } = {}): ProjectTransitions {
  window.history.replaceState(null, '', url);
  const listScene = mountHomepage();
  const projects = new ProjectTransitions(listScene, readCards(listScene), {
    settings: { transitionCurve: 1 },
    reducedMotion: () => reducedMotion,
    trackLayout: () => {},
    redraw: () => {},
    onSettled: () => {},
  });
  projects.init();
  return projects;
}

export const item = (slug: string): HTMLElement => document.querySelector<HTMLElement>(`.pc-project[data-slug="${slug}"]`)!;

export const openSlugs = (): Array<string | undefined> => (
  [...document.querySelectorAll<HTMLElement>('.pc-open')].map((element) => element.dataset.slug)
);

export function clickCard(slug: string): void {
  item(slug).querySelector<HTMLElement>('.pc-card-link')!.click();
}

export function pressEscape(): void {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

export function stubDetailFetch(html: string = PLAIN_DETAIL_HTML) {
  const fetchMock = vi.fn(async (_url: string): Promise<unknown> => ({ ok: true, text: async () => html }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export function navigateTo(url: string): void {
  window.history.replaceState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export class FakeHls {
  static Events = { MANIFEST_PARSED: 'manifest-parsed', FRAG_LOADED: 'frag-loaded', ERROR: 'error' };
  static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
  static instances: FakeHls[] = [];
  static isSupported = (): boolean => true;

  levels: unknown[] = [];
  startLevel = -1;
  destroyed = false;
  startLoads = 0;
  mediaRecoveries = 0;
  /** Stands in for a server with nothing to play: the manifest never parses. */
  static manifestLoads = true;
  private readonly handlers = new Map<string, (event: string, data: unknown) => void>();

  constructor() {
    FakeHls.instances.push(this);
  }

  on(event: string, handler: (event: string, data: unknown) => void): void {
    this.handlers.set(event, handler);
  }

  emit(event: string, data?: unknown): void {
    this.handlers.get(event)?.(event, data);
  }

  startLoad(): void {
    this.startLoads += 1;
  }

  recoverMediaError(): void {
    this.mediaRecoveries += 1;
  }

  loadSource(): void {}

  attachMedia(): void {
    if (FakeHls.manifestLoads) queueMicrotask(() => this.emit(FakeHls.Events.MANIFEST_PARSED));
  }

  destroy(): void {
    this.destroyed = true;
  }
}

export async function flushAsyncWork(iterations: number = 6): Promise<void> {
  for (let index = 0; index < iterations; index += 1) {
    await Promise.resolve();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  }
}
