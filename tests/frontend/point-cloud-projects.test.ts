import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readCards } from '../../static/ts/point-cloud/card';
import { ProjectTransitions } from '../../static/ts/point-cloud/projects';
import { FULL_DETAIL_HTML, flushAsyncWork } from './homepage-fixture';

const PLAIN_DETAIL_HTML = FULL_DETAIL_HTML.replace(/<section class="video-container"[\s\S]*?<\/section>/, '');

function cardHtml(slug: string): string {
  return `
    <article class="pc-project" data-slug="${slug}" data-stage-aspect-ratio="1.5">
      <div class="pc-stage-toolbar"><button class="pc-close-project"></button></div>
      <div class="pc-stage">
        <div class="pc-thumbnail-container"></div>
        <a class="pc-card-link" href="/test/${slug}">${slug}</a>
        <section class="pc-hero-slot"></section>
      </div>
      <div class="pc-project-main"><section class="pc-project-details" hidden></section></div>
    </article>`;
}

let projects: ProjectTransitions;

function setUp(url = '/test') {
  window.history.replaceState(null, '', url);
  document.body.innerHTML = `
    <div id="pc-list-scene" data-base-path="/test">${cardHtml('one')}${cardHtml('two')}</div>`;
  const listScene = document.getElementById('pc-list-scene')!;
  projects = new ProjectTransitions(listScene, readCards(listScene), {
    settings: () => ({ transitionCurve: 1 }),
    reducedMotion: () => true,
    trackLayout: () => {},
    onSettled: () => {},
  });
  projects.init();
}

const item = (slug: string) => document.querySelector<HTMLElement>(`[data-slug="${slug}"]`)!;
const openSlugs = () => [...document.querySelectorAll<HTMLElement>('.pc-open')].map((element) => element.dataset.slug);
const pressEscape = () => document.body.dispatchEvent(
  new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
);
const settle = () => flushAsyncWork(30);

describe('point-cloud projects', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true, text: async () => PLAIN_DETAIL_HTML }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => projects.destroy());

  it('opens a card in place, hydrated, and closes it with Escape', async () => {
    setUp();
    item('one').querySelector<HTMLElement>('.pc-card-link')!.click();
    await settle();
    expect(openSlugs()).toEqual(['one']);
    expect(window.location.pathname).toBe('/test/one');
    expect(item('one').querySelector('.html-block-sandbox[data-html-b64]')).toBeNull();

    pressEscape();
    await settle();
    expect(openSlugs()).toEqual([]);
    expect(window.location.pathname).toBe('/test');
    expect(item('one').querySelector('.pc-project-details')!.childElementCount).toBe(0);
  });

  it('leaves Escape to whatever handled it first, and to the editor', async () => {
    setUp('/test/one');
    await settle();
    const lightbox = (event: Event) => event.preventDefault();
    document.body.addEventListener('keydown', lightbox);
    pressEscape();
    document.body.removeEventListener('keydown', lightbox);
    document.body.classList.add('editing');
    pressEscape();
    document.body.classList.remove('editing');
    await settle();
    expect(openSlugs()).toEqual(['one']);
  });

  it('follows the URL when history moves during a transition', async () => {
    setUp();
    let respond = (): void => {};
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => {
      respond = () => resolve({ ok: true, text: async () => PLAIN_DETAIL_HTML });
    }));
    item('one').querySelector<HTMLElement>('.pc-card-link')!.click();
    await settle();
    expect(openSlugs()).toEqual(['one']);

    window.history.replaceState(null, '', '/test/two');
    window.dispatchEvent(new PopStateEvent('popstate'));
    respond();
    await settle();
    expect(openSlugs()).toEqual(['two']);
    expect(window.location.pathname).toBe('/test/two');

    window.history.replaceState(null, '', '/test');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await settle();
    expect(openSlugs()).toEqual([]);
  });

  it('marks a prefetch, and asks for the counted fragment once the project opens', async () => {
    setUp();
    const urls = () => fetchMock.mock.calls.map(([url]) => new URL(url as string).search);
    const link = item('one').querySelector<HTMLElement>('.pc-card-link')!;
    link.dispatchEvent(new Event('pointerover', { bubbles: true }));
    link.dispatchEvent(new Event('pointerover', { bubbles: true }));
    await settle();
    expect(urls()).toEqual(['?_partial=1&_prefetch=1']);

    link.click();
    await settle();
    expect(openSlugs()).toEqual(['one']);
    expect(urls()).toEqual(['?_partial=1&_prefetch=1', '?_partial=1']);
  });

  it('returns to the list when a project cannot be fetched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockImplementation(async () => ({ ok: false, status: 500 }));
    setUp();
    item('one').querySelector<HTMLElement>('.pc-card-link')!.click();
    await settle();
    expect(openSlugs()).toEqual([]);
    expect(window.location.pathname).toBe('/test');
  });

  it('leaves a click with a modifier key to the browser, which opens a new tab', async () => {
    setUp();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    item('one').querySelector('.pc-card-link')!.dispatchEvent(click);
    await settle();
    expect(click.defaultPrevented).toBe(false);
    expect(openSlugs()).toEqual([]);
  });

  it('tells the editor which project is open once it is ready, and follows a rename', async () => {
    setUp('/test/one');
    expect(projects.getOpenProjectSlug()).toBe('one');
    expect(await projects.waitForProjectReady('one')).toBe('one');
    expect(await projects.waitForProjectReady('two')).toBeNull();
    projects.renameProjectSlug('uno');
    expect(window.location.pathname).toBe('/test/uno');
  });

  it('holds the page while it is being edited, whatever history does', async () => {
    setUp('/test/one');
    await settle();
    document.body.classList.add('editing');
    window.history.replaceState(null, '', '/test');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await settle();
    document.body.classList.remove('editing');
    expect(openSlugs()).toEqual(['one']);
    expect(window.location.pathname).toBe('/test/one');
    expect(new URLSearchParams(window.location.search).has('edit')).toBe(true);
  });
});
