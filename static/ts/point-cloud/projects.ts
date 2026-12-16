import { isEditingActive } from '../core/edit-state';
import type { HomepageRuntimeApi } from '../core/runtime-registry';
import { cleanupProjectDetail, hydrateProjectDetail, prepareHeroVideo } from '../project/detail-runtime';
import { scrollToHashTarget } from '../project/hash-scroll';
import type { Card } from './card';
import { DetailLoader } from './detail-loader';
import { ContainerFlight } from './flight';
import { isTouchDevice, keepInPlace, scrollToTopOf, settleAtTop, shiftWith, stopShift } from './layout';
import { nextFrame, tween, waitFor } from './tween';
import { projectSlugFromSceneUrl, sceneUrl, writeSceneUrl } from './url';

const HERO_OPEN_MS = 640;
const PLAIN_OPEN_MS = 320;
const CLOSE_MS = 420;
const SCATTER_MS = 620;
const GATHER_MS = 540;
const HERO_CROSSFADE_MS = 180;
/** Lets the fade or flight get under way before the list collapses, so they read as one motion. */
const HERO_COMPACT_DELAY_MS = 220;
const PLAIN_COMPACT_DELAY_MS = 170;

/** How the other clouds leave while one project opens: blown apart, backward and away. */
const SCATTERED = { coherence: -0.4, scatterBackBias: 0.75, zPush: -18, scatterDepthBoost: 0.65, opacity: 0 } as const;

export interface SceneLink {
  settings(): { transitionCurve: number };
  reducedMotion(): boolean;
  /** Card boxes are changing for reasons the observers won't report; measure every frame for a while. */
  trackLayout(durationMs: number): void;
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
  private readonly basePath: string;
  /** The project that is open, opening, or not yet fully closed. */
  private active: Card | null = null;
  private running: Promise<void> | null = null;
  private renamedSlug: string | null = null;
  private transition = new AbortController();
  private readonly listeners = new AbortController();

  constructor(
    private readonly listScene: HTMLElement,
    cards: Card[],
    private readonly link: SceneLink
  ) {
    this.cards = new Map(cards.map((card) => [card.slug, card]));
    this.basePath = listScene.dataset.basePath ?? '';
    this.flight = new ContainerFlight(() => link.trackLayout(200));
  }

  init(): void {
    const { signal } = this.listeners;
    document.addEventListener('click', (event) => this.onClick(event), { capture: true, signal });
    document.addEventListener('keydown', (event) => this.onKeyDown(event), { signal });
    ['pointerover', 'pointerdown', 'focusin'].forEach((type) => {
      document.addEventListener(type, (event) => this.onIntent(event), { capture: true, passive: true, signal });
    });
    window.addEventListener('popstate', () => void this.onPopState(), { signal });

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

  /** Mid-transition: script is moving cards and scroll together. */
  get isMoving(): boolean {
    return this.running !== null;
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
    writeSceneUrl('replace', nextSlug, this.basePath);
  }

  private cardInUrl(): Card | null {
    const slug = projectSlugFromSceneUrl(window.location.href, this.basePath);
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

  /** The URL has already moved, so it wins: whatever is running is cut short and the page jumps to match. */
  private async onPopState(): Promise<void> {
    // The editor holds this page, and closing the project would wipe it. Leaving goes through Save or Discard.
    if (isEditingActive()) {
      const editing = this.renamedSlug ?? this.active?.slug;
      if (editing) {
        const url = new URL(sceneUrl(editing, this.basePath));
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
      if (this.running) return this.onPopState();
    }

    const target = this.cardInUrl();
    if (target === this.active && !interrupted) {
      if (target) scrollToHashTarget();
      return;
    }
    this.run(async () => {
      if (this.active) await this.close(this.active, { history: 'none', instant: true });
      if (target) await this.open(target, { history: 'none', instant: true });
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

    card.item.classList.add('pc-open');
    card.closeButton.disabled = true;
    card.thumbnail.freezeFrame();
    card.thumbnail.setMotionFrozen(true);

    let html: string;
    try {
      html = await this.details.load(card.slug);
    } catch (error) {
      if (signal.aborted) return;
      console.error(`Failed to load ${card.slug}:`, error);
      this.reset(card);
      this.leaveDetailMode();
      return;
    }
    if (signal.aborted) return;

    const hero = this.mountDetails(card, html);
    card.item.classList.toggle('pc-has-hero-video', hero !== null);

    // The other cards fade by CSS transition, which needs a frame painted before it starts.
    if (!instant) await nextFrame();
    if (signal.aborted) return;

    this.enterDetailMode(card, instant, signal);
    if (instant) {
      await this.setCompact(card, true, signal);
      if (signal.aborted) return;
      await settleAtTop(card.item, signal);
      if (signal.aborted) return;
      if (hero) {
        card.item.classList.add('pc-hero-expanded');
        this.showHeroSlot(card, 'poster');
        card.container.classList.add('thumb-hidden');
        card.thumbnail.setSuppressed(true);
        void this.prepareHero(card, hero, signal).then((ready) => {
          if (ready && !signal.aborted) this.showHeroSlot(card, 'video');
        });
      }
      card.thumbnail.release();
    } else if (hero) {
      await this.openIntoHero(card, hero, signal);
    } else {
      await Promise.all([
        card.thumbnail.drive('coherence', 1, { durationMs: PLAIN_OPEN_MS, signal, easing: 'inOut' }),
        this.scrollAndCompact(card, PLAIN_OPEN_MS, PLAIN_COMPACT_DELAY_MS, signal),
      ]);
      if (signal.aborted) return;
      await settleAtTop(card.item, signal);
      card.thumbnail.release();
    }
    if (signal.aborted) return;

    card.item.classList.add('pc-content-visible');
    card.closeButton.disabled = false;
    this.writeHistory(options.history, card.slug);
    // Only after a click or key: on arrival by URL the browser would ring a button nobody reached for.
    if (options.history === 'push') card.closeButton.focus({ preventScroll: true });
    scrollToHashTarget();
  }

  private async openIntoHero(card: Card, hero: HTMLVideoElement, signal: AbortSignal): Promise<void> {
    const start = card.container.getBoundingClientRect();
    this.flight.lift(card.container, start);
    const heroReady = this.prepareHero(card, hero, signal);
    const moving = this.scrollAndCompact(card, HERO_OPEN_MS, HERO_COMPACT_DELAY_MS, signal);
    shiftWith(card.main, HERO_OPEN_MS, () => card.item.classList.add('pc-hero-expanded'));

    await Promise.all([
      moving,
      card.thumbnail.drive('coherence', 1, { durationMs: HERO_OPEN_MS, signal, easing: 'inOut' }),
      this.flight.fly(card.container, start, () => card.heroSlot.getBoundingClientRect(), HERO_OPEN_MS, signal),
    ]);
    if (signal.aborted) return;
    await settleAtTop(card.item, signal);

    const ready = await heroReady;
    if (signal.aborted) return;
    if (ready) {
      this.showHeroSlot(card, 'video');
      await card.container.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: HERO_CROSSFADE_MS,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
        fill: 'forwards',
      }).finished.catch(() => {});
      if (signal.aborted) return;
      card.container.classList.add('thumb-hidden');
      card.thumbnail.setSuppressed(true);
      this.flight.land(card.container);
    } else {
      shiftWith(card.main, 280, () => card.item.classList.remove('pc-hero-expanded'));
      this.flight.land(card.container);
      card.thumbnail.release();
    }
  }

  private async close(card: Card, options: TransitionOptions): Promise<void> {
    const signal = this.begin();
    card.closeButton.disabled = true;

    if (options.instant || this.link.reducedMotion()) {
      await this.setCompact(card, false, signal);
      if (signal.aborted) return;
      this.cards.forEach((other) => this.reset(other));
      this.leaveDetailMode();
      if (options.history === 'push') card.link.focus({ preventScroll: true });
      this.writeHistory(options.history, null);
      return;
    }

    const heroRect = (card.item.classList.contains('pc-has-hero-video') ? card.heroSlot : card.container).getBoundingClientRect();
    this.pinCloseButton(card);
    card.item.classList.add('pc-closing');
    card.thumbnail.setSuppressed(false);
    card.thumbnail.hold('coherence', 1);
    card.thumbnail.freezeFrame();
    card.container.classList.remove('thumb-hidden');
    this.link.trackLayout(CLOSE_MS + 400);
    await this.waitUntilDrawn(card, signal);
    if (signal.aborted) return;

    this.showHeroSlot(card, 'hidden');
    card.thumbnail.setMotionFrozen(false);
    shiftWith(card.main, CLOSE_MS, () => card.item.classList.remove('pc-hero-expanded'));
    this.flight.lift(card.container, heroRect);
    await this.setCompact(card, false, signal);
    if (signal.aborted) return;
    card.item.classList.remove('pc-content-visible');

    const coherence = card.thumbnail.coherenceAt(this.flight.homeRect(card.container), this.link.settings().transitionCurve);
    const driving = { durationMs: CLOSE_MS, signal };
    await Promise.all([
      this.flight.fly(card.container, heroRect, () => this.flight.homeRect(card.container), CLOSE_MS, signal),
      card.thumbnail.drive('coherence', coherence, driving),
    ]);
    if (signal.aborted) return;

    this.reset(card);
    this.leaveDetailMode();
    if (options.history === 'push') card.link.focus({ preventScroll: true });
    void this.gatherOthers(card, signal);
    this.writeHistory(options.history, null);
  }

  private writeHistory(mode: TransitionOptions['history'], slug: string | null): void {
    if (mode !== 'none') writeSceneUrl(mode, slug, this.basePath);
  }

  private mountDetails(card: Card, html: string): HTMLVideoElement | null {
    const fragment = document.createElement('div');
    fragment.innerHTML = html;
    const heroContainer = fragment.querySelector('.video-container');
    const content = fragment.querySelector('.project-content');
    card.heroSlot.replaceChildren(...(heroContainer ? [heroContainer] : []));
    card.details.replaceChildren(...(content ? [content] : []));
    card.details.hidden = !content;
    hydrateProjectDetail(card.item);
    return card.heroSlot.querySelector('video');
  }

  private async prepareHero(card: Card, video: HTMLVideoElement, signal: AbortSignal): Promise<boolean> {
    video.muted = true;
    video.autoplay = true;
    const ready = await prepareHeroVideo(video, signal);
    if (ready && !signal.aborted && video.videoWidth > 0 && video.videoHeight > 0) {
      card.item.style.setProperty('--pc-stage-aspect-ratio', String(video.videoWidth / video.videoHeight));
    }
    return ready;
  }

  private showHeroSlot(card: Card, state: 'hidden' | 'poster' | 'video'): void {
    card.heroSlot.classList.toggle('slot-visible', state !== 'hidden');
    card.heroSlot.classList.toggle('video-visible', state === 'video');
    card.heroSlot.setAttribute('aria-hidden', state === 'hidden' ? 'true' : 'false');
  }

  private enterDetailMode(card: Card, instant: boolean, signal: AbortSignal): void {
    this.listScene.classList.add('pc-single-project-mode');
    this.listScene.classList.remove('pc-opening');
    document.body.classList.add('pc-detail-mode');

    const driving = { durationMs: instant ? 0 : SCATTER_MS, signal };
    this.cards.forEach((other) => {
      const { thumbnail } = other;
      if (other === card || !thumbnail.hasCloud) return;
      void thumbnail.drive('coherence', SCATTERED.coherence, { ...driving, easing: 'inOut' });
      void thumbnail.drive('opacity', SCATTERED.opacity, { ...driving, easing: 'inOut' });
      void thumbnail.drive('scatterBackBias', SCATTERED.scatterBackBias, driving);
      void thumbnail.drive('zPush', SCATTERED.zPush, driving);
      void thumbnail.drive('scatterDepthBoost', SCATTERED.scatterDepthBoost, driving);
    });
  }

  private leaveDetailMode(): void {
    this.listScene.classList.remove('pc-single-project-mode', 'pc-single-project-compact', 'pc-opening');
    document.body.classList.remove('pc-detail-mode', 'pc-header-collapsed');
    this.active = null;
  }

  /** The other clouds come back together, from wherever they were scattered to. */
  private async gatherOthers(card: Card, signal: AbortSignal): Promise<void> {
    const others = [...this.cards.values()].filter((other) => other !== card && other.thumbnail.hasCloud);
    const driving = { durationMs: GATHER_MS, signal, easing: 'inOut' } as const;
    this.link.trackLayout(GATHER_MS + 200);
    await Promise.all(others.flatMap(({ thumbnail, container }) => {
      (Object.keys(SCATTERED) as (keyof typeof SCATTERED)[]).forEach((channel) => {
        thumbnail.hold(channel, SCATTERED[channel]);
      });
      const coherence = thumbnail.coherenceAt(container.getBoundingClientRect(), this.link.settings().transitionCurve);
      return [
        thumbnail.drive('coherence', coherence, driving),
        thumbnail.drive('opacity', 1, { ...driving, durationMs: 320 }),
        thumbnail.drive('scatterBackBias', 0, driving),
        thumbnail.drive('zPush', 0, driving),
        thumbnail.drive('scatterDepthBoost', 0, driving),
      ];
    }));
    if (!signal.aborted) others.forEach((other) => other.thumbnail.release());
  }

  private async scrollAndCompact(card: Card, durationMs: number, delayMs: number, signal: AbortSignal): Promise<void> {
    const scrolling = scrollToTopOf(card.item, durationMs, signal);
    // On touch, correcting the scroll while also animating it stutters, so collapse afterwards.
    await (isTouchDevice() ? scrolling : waitFor(delayMs, signal));
    if (!signal.aborted) await this.setCompact(card, true, signal);
    await scrolling;
  }

  /** Takes the rest of the list, and the site header, out of the layout, or puts them back. */
  private async setCompact(card: Card, compact: boolean, signal: AbortSignal): Promise<void> {
    if (this.listScene.classList.contains('pc-single-project-compact') === compact) return;
    await keepInPlace(card.item, () => {
      this.listScene.classList.toggle('pc-single-project-compact', compact);
      document.body.classList.toggle('pc-header-collapsed', compact);
      // Closed from deep inside a long project, the card comes back into view instead of staying scrolled past.
    }, signal, compact ? -Infinity : 0);
    this.link.trackLayout(320);
  }

  /** Returns a card to how the list shows it, whatever a transition had done to it. */
  private reset(card: Card): void {
    cleanupProjectDetail(card.item);
    this.flight.land(card.container);
    stopShift(card.main);
    this.showHeroSlot(card, 'hidden');
    card.heroSlot.replaceChildren();
    card.details.replaceChildren();
    card.details.hidden = true;
    card.container.classList.remove('thumb-hidden');
    card.item.classList.remove('pc-open', 'pc-content-visible', 'pc-has-hero-video', 'pc-hero-expanded', 'pc-closing');
    card.item.style.setProperty('--pc-stage-aspect-ratio', card.item.dataset.stageAspectRatio ?? '');
    card.closeButton.disabled = false;
    card.closeButton.classList.remove('pc-close-pinned');
    card.closeButton.removeAttribute('style');
    card.thumbnail.setSuppressed(false);
    card.thumbnail.release();
  }

  /** The list reappears around the button while it fades; it should not be carried along. */
  private pinCloseButton({ closeButton }: Card): void {
    const { left, top, width, height } = closeButton.getBoundingClientRect();
    if (!width || !height) return;
    closeButton.classList.add('pc-close-pinned');
    Object.assign(closeButton.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  }

  /** The cloud has to be on screen before the hero in front of it goes. */
  private async waitUntilDrawn({ thumbnail }: Card, signal: AbortSignal): Promise<void> {
    for (let frame = 0; frame < 6 && thumbnail.hasCloud && !thumbnail.isDrawn && !signal.aborted; frame += 1) {
      await nextFrame();
    }
    await tween(() => {}, { durationMs: 60, signal });
  }
}
