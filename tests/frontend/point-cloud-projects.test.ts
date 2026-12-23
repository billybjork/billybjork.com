import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectTransitions } from '../../static/ts/point-cloud/projects';
import { PointCloudScene } from '../../static/ts/point-cloud/scene';
import { stepTweens, tween } from '../../static/ts/point-cloud/tween';
import {
  clickCard,
  FakeHls,
  flushAsyncWork,
  FULL_DETAIL_HTML,
  item,
  mountHomepage,
  navigateTo,
  openHomepage,
  openSlugs,
  pressEscape,
  stubDetailFetch,
} from './homepage-fixture';

let projects: ProjectTransitions;

function setUp(...args: Parameters<typeof openHomepage>): void {
  projects = openHomepage(...args);
}

const settle = () => flushAsyncWork(30);

describe('point-cloud projects', () => {
  let fetchMock: ReturnType<typeof stubDetailFetch>;
  beforeEach(() => {
    fetchMock = stubDetailFetch();
  });
  afterEach(() => projects.destroy());

  it('opens a card in place, hydrated, and closes it with Escape', async () => {
    setUp();
    clickCard('one');
    await settle();
    expect(openSlugs()).toEqual(['one']);
    expect(window.location.pathname).toBe('/one');
    expect(item('one').querySelector('.html-block-sandbox[data-html-b64]')).toBeNull();

    pressEscape();
    await settle();
    expect(openSlugs()).toEqual([]);
    expect(window.location.pathname).toBe('/');
    expect(item('one').querySelector('.pc-project-details')!.childElementCount).toBe(0);
  });

  it('leaves Escape to whatever handled it first, and to the editor', async () => {
    setUp('/one');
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
      respond = () => resolve({ ok: true, text: async () => '<section class="project-content"></section>' });
    }));
    clickCard('one');
    await settle();
    expect(projects.getOpenProjectSlug()).toBe('one');

    navigateTo('/two');
    respond();
    await settle();
    expect(openSlugs()).toEqual(['two']);
    expect(window.location.pathname).toBe('/two');

    navigateTo('/');
    await settle();
    expect(openSlugs()).toEqual([]);
  });

  it('marks a prefetch, and asks for the counted fragment once the project opens', async () => {
    setUp();
    const urls = () => fetchMock.mock.calls.filter(([url]) => url.includes('_partial')).map(([url]) => new URL(url).search);
    const link = item('one').querySelector<HTMLElement>('.pc-card-link')!;
    link.dispatchEvent(new Event('pointerover', { bubbles: true }));
    link.dispatchEvent(new Event('pointerover', { bubbles: true }));
    await settle();
    expect(urls()).toEqual(['?_partial=1&_prefetch=1']);

    clickCard('one');
    await settle();
    expect(openSlugs()).toEqual(['one']);
    expect(urls()).toEqual(['?_partial=1&_prefetch=1', '?_partial=1']);
  });

  it('returns to the list when a project cannot be fetched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockImplementation(async () => ({ ok: false, status: 500 }));
    setUp();
    clickCard('one');
    await settle();
    expect(openSlugs()).toEqual([]);
    expect(window.location.pathname).toBe('/');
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
    setUp('/one');
    expect(projects.getOpenProjectSlug()).toBe('one');
    expect(await projects.waitForProjectReady('one')).toBe('one');
    expect(await projects.waitForProjectReady('two')).toBeNull();
    projects.renameProjectSlug('uno');
    expect(window.location.pathname).toBe('/uno');
  });

  it('holds the page while it is being edited, whatever history does', async () => {
    setUp('/one');
    await settle();
    document.body.classList.add('editing');
    navigateTo('/');
    await settle();
    expect(openSlugs()).toEqual(['one']);
    expect(window.location.pathname).toBe('/one');
    expect(new URLSearchParams(window.location.search).has('edit')).toBe(true);

    projects.renameProjectSlug('uno');
    navigateTo('/');
    await settle();
    document.body.classList.remove('editing');
    expect(window.location.pathname).toBe('/uno');
  });

  it('lands on the heading a URL names, and moves between headings without fetching again', async () => {
    const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    const headings = () => scrolled.mock.contexts.map((element) => (element as HTMLElement).id);
    setUp('/one#section-one');
    await settle();
    expect(headings()).toContain('section-one');

    navigateTo('/one#section-two');
    await settle();
    expect(headings()).toContain('section-two');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('closes on Back and opens again on Forward from what it fetched, without touching history', async () => {
    setUp();
    clickCard('one');
    await settle();
    const pushed = vi.spyOn(window.history, 'pushState');
    navigateTo('/');
    await settle();
    expect(openSlugs()).toEqual([]);
    expect(await projects.waitForProjectReady('one')).toBeNull();

    navigateTo('/one');
    await settle();
    expect(openSlugs()).toEqual(['one']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(pushed).not.toHaveBeenCalled();
  });

  describe('the hero video', () => {
    const networkError = { fatal: true, type: FakeHls.ErrorTypes.NETWORK_ERROR, details: 'manifestLoadError' };
    const slot = () => item('one').querySelector('.pc-hero-slot')!;

    async function showFirstFrame(): Promise<HTMLVideoElement> {
      await settle();
      const video = slot().querySelector('video')!;
      Object.defineProperties(video, {
        readyState: { configurable: true, value: 2 },
        videoWidth: { configurable: true, value: 1280 },
        videoHeight: { configurable: true, value: 720 },
      });
      video.dispatchEvent(new Event('loadeddata'));
      await vi.waitFor(() => expect(slot().classList).toContain('video-visible'));
      return video;
    }

    beforeEach(() => {
      FakeHls.instances = [];
      vi.stubGlobal('Hls', FakeHls);
      stubDetailFetch(FULL_DETAIL_HTML);
    });
    afterEach(() => {
      FakeHls.manifestLoads = true;
    });

    it('shows once it has a frame, and is torn down on closing', async () => {
      setUp('/one');
      await settle();
      expect(slot().classList).not.toContain('video-visible');
      await showFirstFrame();

      pressEscape();
      await settle();
      expect(FakeHls.instances[0]!.destroyed).toBe(true);
      expect(slot().childElementCount).toBe(0);
    });

    it('plays with sound, in the element loaded during the click', async () => {
      const load = vi.spyOn(HTMLMediaElement.prototype, 'load');
      try {
        setUp();
        load.mockClear();
        clickCard('one');
        const clicked = load.mock.contexts[0];
        await showFirstFrame();
        const video = slot().querySelector('video')!;
        expect(video).toBe(clicked);
        expect(video.dataset.hlsUrl).toBeTruthy();
        expect(video.muted).toBe(false);
      } finally {
        load.mockRestore();
      }
    });

    it('plays without sound where the browser refuses it', async () => {
      const triedMuted: boolean[] = [];
      const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        if (slot().contains(this)) triedMuted.push(this.muted);
        return this.muted ? Promise.resolve() : Promise.reject(new DOMException('', 'NotAllowedError'));
      });
      try {
        setUp('/one');
        const video = await showFirstFrame();
        expect(video.muted).toBe(true);
        expect(triedMuted).toEqual([false, true]);
      } finally {
        play.mockRestore();
      }
    });

    it('is given up after three recoveries in a row, and the project stays open', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      FakeHls.manifestLoads = false;
      setUp('/one');
      await settle();
      const hls = FakeHls.instances[0]!;
      for (let attempt = 0; attempt < 3; attempt += 1) hls.emit(FakeHls.Events.ERROR, networkError);
      expect([hls.startLoads, hls.destroyed]).toEqual([3, false]);

      hls.emit(FakeHls.Events.ERROR, networkError);
      await settle();
      expect([hls.startLoads, hls.destroyed]).toEqual([3, true]);
      expect(openSlugs()).toEqual(['one']);
      expect(slot().classList).not.toContain('video-visible');
    });

    it('gets fresh recoveries once a fragment has loaded, also after it has started', async () => {
      setUp('/one');
      await settle();
      const hls = FakeHls.instances[0]!;
      for (let attempt = 0; attempt < 3; attempt += 1) hls.emit(FakeHls.Events.ERROR, networkError);
      hls.emit(FakeHls.Events.FRAG_LOADED);
      for (let attempt = 0; attempt < 3; attempt += 1) hls.emit(FakeHls.Events.ERROR, networkError);
      expect([hls.startLoads, hls.destroyed]).toEqual([6, false]);
      hls.emit(FakeHls.Events.ERROR, networkError);
      expect([hls.startLoads, hls.destroyed]).toEqual([6, true]);
    });
  });

  it('moves focus without a ring, until someone reaches for the keyboard', async () => {
    setUp();
    clickCard('one');
    await settle();
    const closeButton = item('one').querySelector('.pc-close-project')!;
    expect(closeButton.closest('[inert]')).toBeNull();
    expect(item('two').querySelector('.pc-stage-toolbar[inert]')).not.toBeNull();
    expect(document.activeElement).toBe(closeButton);
    expect(closeButton.classList).toContain('pc-quiet-focus');

    pressEscape();
    await settle();
    const link = item('one').querySelector<HTMLElement>('.pc-card-link')!;
    expect(closeButton.closest('[inert]')).not.toBeNull();
    expect(document.activeElement).toBe(link);
    expect(link.classList).toContain('pc-quiet-focus');
    link.blur();
    expect(link.classList).not.toContain('pc-quiet-focus');
  });

  it('changes the layout in one step with the click, and closes to the same place in the list', async () => {
    const cardTop = 1000;
    vi.spyOn(window, 'scrollTo').mockImplementation(((options: ScrollToOptions) => {
      window.scrollY = options.top!;
    }) as typeof window.scrollTo);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
      const compact = document.querySelector('.pc-single-project-compact') !== null;
      return new DOMRect(0, (compact ? 0 : cardTop) - window.scrollY, 300, 200);
    });
    setUp('/', { reducedMotion: false });
    window.scrollY = 700;
    clickCard('one');

    // No frame has passed: the project has its place, the neighbour is held in its own, and the card flies from where it was.
    expect(window.scrollY).toBe(0);
    expect(projects.isMoving).toBe(true);
    expect(item('two').classList).toContain('pc-pinned');
    expect(item('two').style.top).toBe('300px');
    expect(document.querySelector<HTMLElement>('.transition-overlay')!.style.top).toBe('300px');

    await vi.waitFor(() => expect(item('one').classList).toContain('pc-content-visible'), { timeout: 3000 });
    expect(document.querySelectorAll('.pc-pinned, .transition-overlay')).toHaveLength(0);
    expect(projects.isMoving).toBe(false);

    window.scrollY = 450;
    pressEscape();
    expect(window.scrollY).toBe(700);
    await vi.waitFor(() => expect(openSlugs()).toEqual([]), { timeout: 3000 });
    expect(window.scrollY).toBe(700);
    expect(document.querySelectorAll('.pc-pinned, .transition-overlay, .pc-thumb-placeholder')).toHaveLength(0);
    vi.restoreAllMocks();
    window.scrollY = 0;
  });
});

describe('posters', () => {
  it('shows the spare poster only on the card with unreadable atlas metadata', () => {
    const list = mountHomepage();
    item('one').dataset.rgbd = '{}';
    const scene = new PointCloudScene(list);
    expect(item('one').querySelector('.pc-thumbnail-container > .pc-poster')).not.toBeNull();
    expect(item('two').querySelector('.pc-poster')).toBeNull();
    scene.projects.destroy();
  });

  it('stay out of the page until a cloud cannot come, as without WebGL', () => {
    const scene = new PointCloudScene(mountHomepage());
    expect(document.querySelector('.pc-poster')).toBeNull();

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    scene.init(document.querySelector('canvas')!);
    expect(document.querySelectorAll('.pc-thumbnail-container > .pc-poster')).toHaveLength(2);
    scene.projects.destroy();
  });
});

describe('tween', () => {
  it('waits for a late frame instead of jumping ahead, and steps once per frame', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const seen: number[] = [];
    void tween((progress) => seen.push(progress), { durationMs: 100, signal: new AbortController().signal });
    now += 500;
    stepTweens(now);
    stepTweens(now);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeLessThan(0.8);
    for (let frame = 0; frame < 10; frame += 1) stepTweens(now += 16);
    expect(seen.at(-1)).toBe(1);
    vi.restoreAllMocks();
  });
});
