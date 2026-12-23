import { isEditingActive } from '../core/edit-state';
import { projectSlugFromPath } from '../core/project-path';
import type { HomepageRuntimeApi } from '../core/runtime-registry';
import { cleanupProjectDetail, hydrateProjectDetail, prepareHeroVideo } from '../project/detail-runtime';
import { scrollToHashTarget } from '../project/hash-scroll';
import type { Card } from './card';
import { DetailLoader } from './detail-loader';
import { ContainerFlight } from './flight';
import { jumpTo, pinOnScreen } from './layout';
import type { Rect } from './thumbnail';
import { waitFor } from './tween';
import { sceneUrl, writeSceneUrl } from './url';

const OPEN_MS = 500;
const CLOSE_MS = 380;
const SCATTER_MS = 490;
const GATHER_MS = 430;
/** The video comes in over the cloud once the cloud is nearly its shape, and the two arrive as one. */
const VIDEO_IN_AFTER_MS = 265;
const VIDEO_IN_MS = 220;
const VIDEO_OUT_MS = 190;
/** Reading down a long project leaves its player far above the screen. The flight home starts no further off than this. */
const FARTHEST_START_VIEWPORTS = 0.5;

const ASPECT_ROUNDING = 0.01;
const FIRST_PAINT_TIMEOUT_MS = 200;

/** How the other clouds leave while one project opens: blown apart, backward and away. */
const SCATTERED = { coherence: -0.4, scatterBackBias: 0.75, zPush: -18, scatterDepthBoost: 0.65, opacity: 0 } as const;

export interface SceneLink {
  settings: { transitionCurve: number };
  reducedMotion(): boolean;
  /** Card boxes are changing for reasons the observers won't report; measure every frame for a while. */
  trackLayout(durationMs: number): void;
  /** The layout has just changed under the cards: draw them where they are now, before the browser paints. */
  redraw(): void;
  /** A project opened or closed, so which clouds are worth keeping loaded may have changed. */
  onSettled(): void;
}

interface TransitionOptions {
  history: 'push' | 'replace' | 'none';
  instant: boolean;
}

/**
 * Opens a project in place and closes it again, driven by clicks, Escape and
 * the URL. One transition runs at a time, each with its own AbortSignal.
 * Clicks during one are ignored; history navigation interrupts it.
 */
export class ProjectTransitions implements HomepageRuntimeApi {
  private readonly cards: Map<string, Card>;
  private readonly details = new DetailLoader();
  private readonly flight: ContainerFlight;
  /** The project that is open, opening, or not yet fully closed. */
  private active: Card | null = null;
  private running: Promise<void> | null = null;
  private moving = false;
  /** Where the open card was on screen before it opened, to close back to. Null if it opened by its URL. */
  private homeTop: number | null = null;
  private unpin = (): void => {};
  private renamedSlug: string | null = null;
  /** For the next project's player, from the click that opens it. */
  private clickedVideo: HTMLVideoElement | null = null;
  private transition = new AbortController();
  private readonly listeners = new AbortController();

  constructor(
    private readonly listScene: HTMLElement,
    cards: Card[],
    private readonly link: SceneLink
  ) {
    this.cards = new Map(cards.map((card) => [card.slug, card]));
    this.flight = new ContainerFlight(() => link.trackLayout(200));
  }

  init(): void {
    const { signal } = this.listeners;
    document.addEventListener('click', (event) => this.onClick(event), { capture: true, signal });
    document.addEventListener('keydown', (event) => this.onKeyDown(event), { signal });
    ['pointerover', 'pointerdown', 'focusin'].forEach((type) => {
      document.addEventListener(type, (event) => this.onIntent(event), { capture: true, passive: true, signal });
    });
    window.addEventListener('popstate', (event) => void this.onPopState(event), { signal });

    const initial = this.cardInUrl();
    if (initial) {
      this.run(() => this.open(initial, { history: 'replace', instant: true }));
    } else {
      this.listScene.classList.remove('pc-opening');
    }
  }

  destroy(): void {
    this.listeners.abort();
    this.transition.abort();
  }

  /** Cards are crossing the screen on their own, whatever the page does. */
  get isMoving(): boolean {
    return this.moving;
  }

  get isDetailOpen(): boolean {
    return this.active !== null;
  }

  getOpenProjectSlug(): string | null {
    return this.active?.slug ?? null;
  }

  async waitForProjectReady(slug: string): Promise<string | null> {
    while (this.running) await this.running;
    return this.active?.slug === slug && this.active.details.childElementCount > 0 ? slug : null;
  }

  renameProjectSlug(nextSlug: string): void {
    this.renamedSlug = nextSlug;
    writeSceneUrl('replace', nextSlug);
  }

  private cardInUrl(): Card | null {
    const slug = projectSlugFromPath(window.location.pathname);
    return (slug && this.cards.get(slug)) || null;
  }

  private onClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const card = this.cardOf(target);
    if (!card) return;

    if (target.closest('.pc-close-project')) {
      event.preventDefault();
      event.stopPropagation();
      if (card === this.active && !isEditingActive()) this.run(() => this.close(card, { history: 'push', instant: false }));
      return;
    }

    if (card === this.active || !target.closest('.pc-project-header, .pc-card-link')) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.running) return;
    this.clickedVideo = card.hlsUrl ? videoAllowedSound() : null;
    this.run(async () => {
      if (this.active) await this.close(this.active, { history: 'none', instant: false });
      await this.open(card, { history: 'push', instant: false });
    });
  }

  private onKeyDown(event: KeyboardEvent): void {
    const card = this.active;
    if (event.key !== 'Escape' || event.defaultPrevented || isEditingActive() || !card || this.running) return;
    event.preventDefault();
    this.run(() => this.close(card, { history: 'push', instant: false }));
  }

  private onIntent(event: Event): void {
    const card = event.target instanceof Element ? this.cardOf(event.target) : null;
    if (card && card !== this.active) this.details.prefetch(card.slug, card.hlsUrl);
  }

  private cardOf(element: Element): Card | null {
    const slug = element.closest<HTMLElement>('.pc-project[data-slug]')?.dataset.slug;
    return (slug && this.cards.get(slug)) || null;
  }

  /**
   * The URL has already moved, so it wins: whatever is running is cut short and
   * the page jumps to match. Otherwise it moves as it would for a click, unless
   * the browser has shown a transition of its own, as a swipe back does.
   */
  private async onPopState(event: PopStateEvent): Promise<void> {
    // The editor holds this page, and closing the project would wipe it. Leaving goes through Save or Discard.
    if (isEditingActive()) {
      const editing = this.renamedSlug ?? this.active?.slug;
      if (editing) {
        const url = new URL(sceneUrl(editing));
        url.searchParams.set('edit', '');
        window.history.pushState(null, '', url.toString());
      }
      return;
    }

    const interrupted = this.running !== null;
    if (interrupted) {
      this.transition.abort();
      await this.running;
      // Another navigation got here first and started its own.
      if (this.running) return this.onPopState(event);
    }

    const target = this.cardInUrl();
    if (target === this.active && !interrupted) {
      if (target) scrollToHashTarget();
      return;
    }
    const { hasUAVisualTransition } = event as PopStateEvent & { hasUAVisualTransition?: boolean };
    const instant = interrupted || hasUAVisualTransition !== false;
    this.run(async () => {
      if (this.active) await this.close(this.active, { history: 'none', instant });
      if (target) await this.open(target, { history: 'none', instant });
    });
  }

  private run(steps: () => Promise<void>): void {
    if (this.running) return;
    this.running = steps()
      .catch((error) => {
        console.error('Project transition failed:', error);
      })
      .finally(() => {
        this.running = null;
        this.link.onSettled();
      });
  }

  private begin(): AbortSignal {
    this.transition.abort();
    this.transition = new AbortController();
    return this.transition.signal;
  }

  private async open(card: Card, options: TransitionOptions): Promise<void> {
    const signal = this.begin();
    const instant = options.instant || this.link.reducedMotion();
    this.active = card;
    const from = card.container.getBoundingClientRect();
    const seen = from.height > 0 && from.bottom > 0 && from.top < window.innerHeight;
    this.homeTop = seen && !this.listScene.classList.contains('pc-opening') ? from.top : null;
    card.thumbnail.freezeFrame();

    const loading = this.details.load(card.slug);
    try {
      // With nothing to watch in the meantime, the list stays until there is a project to show.
      if (instant) await loading;
      if (signal.aborted) return;
      this.showProject(card, instant ? null : from);
      const mounting = loading.then((html) => (signal.aborted ? null : this.mountDetails(card, html)));

      if (instant) {
        card.thumbnail.release();
        void this.revealVideo(card, mounting, Promise.resolve(), true, signal);
        await mounting;
      } else {
        this.scatterOthers(card, signal);
        const driving = { durationMs: OPEN_MS, signal, easing: 'inOut' } as const;
        const flying = this.flight.fly(card.container, card.heroSlot, from, { durationMs: OPEN_MS, signal, easing: 'glide' });
        if (card.hlsUrl) {
          void card.thumbnail.drive('picture', 1, driving);
          void card.thumbnail.drive('coherence', 1, driving);
          void card.thumbnail.drive('motion', 0, { ...driving, easing: 'glide' });
        } else {
          // It stays a cloud, so it goes straight to how it will sit there.
          void card.thumbnail.drive('coherence', this.restingCoherence(card), driving);
        }
        const playing = this.revealVideo(card, mounting, flying, false, signal);
        await Promise.all([mounting, flying]);
        if (signal.aborted) return;
        this.land(card);
        // It stays a still picture while a video is on its way.
        void playing.then((shown) => {
          if (!shown && !signal.aborted) card.thumbnail.release();
        });
      }
    } catch (error) {
      if (signal.aborted) return;
      console.error(`Failed to load ${card.slug}:`, error);
      await this.close(card, { history: 'none', instant });
      return;
    }
    if (signal.aborted) return;

    document.body.classList.remove('pc-moving');
    card.item.classList.add('pc-content-visible');
    card.toolbar.removeAttribute('inert');
    this.writeHistory(options.history, card.slug);
    // Only after a click or key: on arrival by URL nobody has reached for a button.
    if (options.history === 'push') focusQuietly(card.closeButton);
    scrollToHashTarget();
  }

  /**
   * The whole change of layout, list to project, between two paints. What was on
   * screen is held where it was, so from here on things only move themselves.
   */
  private showProject(card: Card, from: Rect | null): void {
    this.unpin();
    if (from) {
      const others = [...this.cards.values()].filter((other) => other !== card).map((other) => other.item);
      this.unpin = pinOnScreen([...others, ...document.querySelectorAll<HTMLElement>('#main-header, body > footer')]);
    }
    card.toolbar.setAttribute('inert', '');
    card.item.classList.add('pc-open');
    card.item.classList.toggle('pc-has-hero-video', card.hlsUrl !== '');
    card.item.classList.toggle('pc-hero-expanded', card.hlsUrl !== '');
    this.listScene.classList.add('pc-single-project-mode', 'pc-single-project-compact');
    this.listScene.classList.remove('pc-opening');
    document.body.classList.add('pc-detail-mode', 'pc-header-collapsed', 'pc-moving');
    if (from) this.lift(card, from);
    this.moving = from !== null;
    // This page puts the list back where it was; the browser doing it too would be a second jump.
    window.history.scrollRestoration = 'manual';
    jumpTo(0);
    this.link.trackLayout(OPEN_MS);
    this.link.redraw();
  }

  private lift(card: Card, from: Rect): void {
    this.flight.lift(card.container, from);
    card.thumbnail.setInFront(true);
  }

  /** The cloud is where the page has it, and scrolls with it again. */
  private land(card: Card): void {
    this.unpin();
    this.flight.land(card.container);
    card.thumbnail.setInFront(false);
    this.moving = false;
    this.link.redraw();
  }

  /** Brings the video in over the cloud. Resolves false if there is none to show. */
  private async revealVideo(
    card: Card,
    mounting: Promise<HTMLVideoElement | null>,
    flying: Promise<void>,
    instant: boolean,
    signal: AbortSignal
  ): Promise<boolean> {
    const shapeTaken = instant ? Promise.resolve() : waitFor(VIDEO_IN_AFTER_MS, signal);
    const video = await mounting.catch(() => null);
    if (signal.aborted) return false;
    if (video && instant) {
      this.showHeroSlot(card, 'poster');
      this.hideCloud(card);
    }
    const ready = video !== null && await this.prepareHero(card, video, signal);
    await shapeTaken;
    if (signal.aborted) return false;
    if (!ready) {
      await flying;
      return false;
    }

    await startPlayback(video);
    if (signal.aborted) return false;
    this.showHeroSlot(card, 'video');
    showControlsOnReach(video, signal);
    if (!instant) {
      await fade(card.heroSlot, 0, 1, VIDEO_IN_MS);
      if (signal.aborted) return false;
      await flying;
      if (signal.aborted) return false;
    }
    this.hideCloud(card);
    return true;
  }

  private hideCloud(card: Card): void {
    card.container.classList.add('thumb-hidden');
    card.thumbnail.setSuppressed(true);
  }

  private async close(card: Card, options: TransitionOptions): Promise<void> {
    const signal = this.begin();
    const instant = options.instant || this.link.reducedMotion();
    const playing = card.heroSlot.classList.contains('slot-visible');
    const start = card.stage.getBoundingClientRect();
    const farthest = FARTHEST_START_VIEWPORTS * window.innerHeight;
    const from = { left: start.left, top: Math.max(start.top, -start.height - farthest), width: start.width, height: start.height };

    this.showList(card, instant ? null : from, playing);
    if (!instant) {
      card.heroSlot.querySelector('video')?.pause();
      void this.gatherOthers(card, signal);
      const driving = { durationMs: CLOSE_MS, signal, easing: 'glide' } as const;
      await Promise.all([
        this.flight.fly(card.container, card.heroSlot, from, driving),
        playing && fade(card.heroSlot, Number(getComputedStyle(card.heroSlot).opacity), 0, VIDEO_OUT_MS),
        card.thumbnail.drive('picture', 0, driving),
        card.thumbnail.drive('coherence', this.restingCoherence(card), driving),
        card.thumbnail.drive('motion', 1, driving),
      ]);
      if (signal.aborted) return;
    }

    this.active = null;
    if (instant) {
      this.cards.forEach((other) => this.reset(other));
    } else {
      this.reset(card);
    }
    this.moving = false;
    document.body.classList.remove('pc-moving');
    this.link.redraw();
    if (options.history === 'push') focusQuietly(card.link);
    this.writeHistory(options.history, null);
    window.history.scrollRestoration = 'auto';
  }

  /** The way back, between two paints: the list as it was when the project opened, with the project still over it. */
  private showList(card: Card, from: Rect | null, playing: boolean): void {
    this.unpin();
    if (from) {
      this.unpin = pinOnScreen([card.main, card.toolbar, ...document.querySelectorAll<HTMLElement>('body > footer')]);
    }
    card.toolbar.setAttribute('inert', '');
    card.item.classList.add('pc-closing');
    card.item.classList.remove('pc-content-visible', 'pc-hero-expanded');
    if (!from) card.item.classList.remove('pc-open');
    this.listScene.classList.remove('pc-single-project-compact', 'pc-opening');
    document.body.classList.remove('pc-detail-mode', 'pc-header-collapsed');
    document.body.classList.toggle('pc-moving', from !== null);

    if (from) {
      card.container.classList.remove('thumb-hidden');
      card.thumbnail.setSuppressed(false);
      card.thumbnail.freezeFrame();
      // Behind the video it has to match the video. Otherwise it leaves from however it is.
      if (playing) {
        card.thumbnail.hold('coherence', 1);
        card.thumbnail.hold('picture', 1);
        card.thumbnail.hold('motion', 0);
      }
      this.holdOthersScattered(card);
      this.lift(card, from);
    }
    this.moving = from !== null;
    const home = this.flight.homeRect(card.container);
    jumpTo(window.scrollY + home.top - (this.homeTop ?? (window.innerHeight - home.height) / 2));
    // The other cards have been laid out, still unseen, so now they can fade in.
    this.listScene.classList.remove('pc-single-project-mode');
    this.link.trackLayout(CLOSE_MS);
    this.link.redraw();
  }

  private writeHistory(mode: TransitionOptions['history'], slug: string | null): void {
    if (mode !== 'none') writeSceneUrl(mode, slug);
  }

  private mountDetails(card: Card, html: string): HTMLVideoElement | null {
    const fragment = document.createElement('div');
    fragment.innerHTML = html;
    const heroContainer = fragment.querySelector('.video-container');
    const content = fragment.querySelector('.project-content');
    let video = fragment.querySelector<HTMLVideoElement>('.video-container video');
    if (video && this.clickedVideo) {
      for (const { name, value } of video.attributes) this.clickedVideo.setAttribute(name, value);
      video.replaceWith(this.clickedVideo);
      video = this.clickedVideo;
    }
    this.clickedVideo = null;
    // They would darken the video as it comes in, and cost a few frames to build: see `showControlsOnReach`.
    if (video) video.controls = false;
    card.heroSlot.replaceChildren(...(heroContainer ? [heroContainer] : []));
    card.details.replaceChildren(...(content ? [content] : []));
    card.details.hidden = !content;
    hydrateProjectDetail(card.item);
    return video;
  }

  private async prepareHero(card: Card, video: HTMLVideoElement, signal: AbortSignal): Promise<boolean> {
    // Silent until it is on screen: see `startPlayback`.
    video.muted = true;
    const ready = await prepareHeroVideo(video, signal);
    if (ready && !signal.aborted && video.videoWidth > 0 && video.videoHeight > 0) {
      const actual = video.videoWidth / video.videoHeight;
      const expected = Number(card.item.dataset.stageAspectRatio);
      // Encoders round to even pixels, which is no reason to reshape the stage under a moving cloud.
      if (!(Math.abs(actual / expected - 1) < ASPECT_ROUNDING)) {
        card.item.style.setProperty('--pc-stage-aspect-ratio', String(actual));
      }
    }
    return ready;
  }

  private showHeroSlot(card: Card, state: 'hidden' | 'poster' | 'video'): void {
    card.heroSlot.classList.toggle('slot-visible', state !== 'hidden');
    card.heroSlot.classList.toggle('video-visible', state === 'video');
    card.heroSlot.setAttribute('aria-hidden', state === 'hidden' ? 'true' : 'false');
  }

  private scatterOthers(card: Card, signal: AbortSignal): void {
    const driving = { durationMs: SCATTER_MS, signal };
    this.others(card).forEach(({ thumbnail }) => {
      void thumbnail.drive('coherence', SCATTERED.coherence, { ...driving, easing: 'inOut' });
      void thumbnail.drive('opacity', SCATTERED.opacity, { ...driving, easing: 'inOut' });
      void thumbnail.drive('scatterBackBias', SCATTERED.scatterBackBias, driving);
      void thumbnail.drive('zPush', SCATTERED.zPush, driving);
      void thumbnail.drive('scatterDepthBoost', SCATTERED.scatterDepthBoost, driving);
    });
  }

  /** What a card's place in the viewport gives it once nothing drives it. */
  private restingCoherence({ thumbnail, container }: Card): number {
    return thumbnail.coherenceAt(this.flight.homeRect(container), this.link.settings.transitionCurve);
  }

  private others(card: Card): Card[] {
    return [...this.cards.values()].filter((other) => other !== card && other.thumbnail.hasCloud);
  }

  private holdOthersScattered(card: Card): void {
    this.others(card).forEach(({ thumbnail }) => {
      (Object.keys(SCATTERED) as (keyof typeof SCATTERED)[]).forEach((channel) => {
        thumbnail.hold(channel, SCATTERED[channel]);
      });
    });
  }

  /** The other clouds come back together, from wherever they were scattered to. */
  private async gatherOthers(card: Card, signal: AbortSignal): Promise<void> {
    const others = this.others(card);
    const driving = { durationMs: GATHER_MS, signal, easing: 'inOut' } as const;
    this.link.trackLayout(GATHER_MS + 200);
    await Promise.all(others.flatMap((other) => {
      const { thumbnail } = other;
      return [
        thumbnail.drive('coherence', this.restingCoherence(other), driving),
        thumbnail.drive('opacity', 1, { ...driving, durationMs: 255 }),
        thumbnail.drive('scatterBackBias', 0, driving),
        thumbnail.drive('zPush', 0, driving),
        thumbnail.drive('scatterDepthBoost', 0, driving),
      ];
    }));
    if (!signal.aborted) others.forEach((other) => other.thumbnail.release());
  }

  /** Returns a card to how the list shows it, whatever a transition had done to it. */
  private reset(card: Card): void {
    cleanupProjectDetail(card.item);
    this.unpin();
    card.heroSlot.getAnimations?.().forEach((animation) => animation.cancel());
    this.flight.land(card.container);
    card.thumbnail.setInFront(false);
    card.heroSlot.style.removeProperty('transform');
    this.showHeroSlot(card, 'hidden');
    card.heroSlot.replaceChildren();
    card.details.replaceChildren();
    card.details.hidden = true;
    card.container.classList.remove('thumb-hidden');
    card.item.classList.remove('pc-open', 'pc-content-visible', 'pc-has-hero-video', 'pc-hero-expanded', 'pc-closing');
    card.item.style.setProperty('--pc-stage-aspect-ratio', card.item.dataset.stageAspectRatio ?? '');
    card.toolbar.setAttribute('inert', '');
    card.thumbnail.setSuppressed(false);
    card.thumbnail.release();
  }
}

/** The player's controls, from the first sign of anyone wanting them, or at once if the video did not start. */
function showControlsOnReach(video: HTMLVideoElement, signal: AbortSignal): void {
  const reached = new AbortController();
  const show = (): void => {
    reached.abort();
    video.controls = true;
  };
  if (video.paused) return show();
  signal.addEventListener('abort', () => reached.abort(), { once: true });
  const options = { signal: reached.signal, passive: true, capture: true };
  video.addEventListener('pointermove', (event) => {
    // Browsers also send one when the video arrives under a pointer at rest.
    if (event.movementX !== 0 || event.movementY !== 0) show();
  }, options);
  ['pointerdown', 'focusin', 'pause'].forEach((type) => video.addEventListener(type, show, options));
  document.addEventListener('keydown', show, options);
}

/** Moves focus for the keyboard and screen readers, without a ring for someone who did not ask where it went. */
function focusQuietly(element: HTMLElement): void {
  element.classList.add('pc-quiet-focus');
  element.addEventListener('blur', () => element.classList.remove('pc-quiet-focus'), { once: true });
  element.focus({ preventScroll: true });
}

function fade(element: HTMLElement, from: number, to: number, durationMs: number): Promise<unknown> {
  const animation = element.animate([{ opacity: from }, { opacity: to }], { duration: durationMs, easing: 'ease-in-out', fill: 'forwards' });
  return animation.finished.catch(() => {});
}

/** Safari plays sound only from an element that was loaded during a click, and the project's HTML arrives after it. */
function videoAllowedSound(): HTMLVideoElement {
  const video = document.createElement('video');
  video.load();
  return video;
}

/** Plays with sound, or without it where the browser refuses, as it may on arrival by URL. */
async function playWithSound(video: HTMLVideoElement): Promise<void> {
  video.muted = false;
  try {
    await video.play();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotAllowedError')) throw error;
    video.muted = true;
    await video.play();
  }
}

/** Resolves with a frame on screen: the first a playing video paints, or the still one if it may not play. */
async function startPlayback(video: HTMLVideoElement): Promise<void> {
  const painted = new Promise<void>((resolve) => {
    video.requestVideoFrameCallback?.(() => resolve());
    window.setTimeout(resolve, FIRST_PAINT_TIMEOUT_MS);
  });
  try {
    await playWithSound(video);
    await painted;
  } catch {
    // Low Power Mode refuses even muted autoplay; the player's own button is there for that.
  }
}
