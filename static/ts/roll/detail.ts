import { focusQuietly } from '../core/quiet-focus';
import {
  adoptVideo, cleanupProjectDetail, hydrateProjectDetail, playWithSound, prepareHeroVideo,
} from '../project/detail-runtime';
import { scrollToHashTarget } from '../project/hash-scroll';
import { settle } from '../project/swipe-close';
import { fitTitle } from '../project/title';
import { DetailLoader } from '../point-cloud/detail-loader';
import type { Project } from './print';

const POSTER_AFTER_MS = 900;
const FADE_MS = 220;

/** The page's own title and date, which stand still while their doubles fly to or from them. */
export interface PageCaption {
  title: HTMLElement;
  date: HTMLElement;
  /** Added to where they are, down the screen. */
  shift: number;
}

/** The open project, over the roll. */
export class Detail {
  readonly loader = new DetailLoader();
  private readonly hero: HTMLElement;
  private readonly body: HTMLElement;
  private readonly closeButton: HTMLAnchorElement;
  private readonly sheet: HTMLElement;
  readonly caption: PageCaption;
  private life = new AbortController();
  private landed: Promise<void> = Promise.resolve();
  private onLanded = (): void => {};

  constructor(private readonly root: HTMLElement, onClose: () => void) {
    this.sheet = root.querySelector('.roll-detail-sheet')!;
    this.hero = root.querySelector('.roll-hero')!;
    this.body = root.querySelector('.roll-detail-body')!;
    this.closeButton = root.querySelector('.roll-close')!;
    this.closeButton.addEventListener('click', (event) => {
      event.preventDefault();
      onClose();
    });
    this.caption = { title: root.querySelector('.roll-detail-title')!, date: root.querySelector('.roll-detail-date')!, shift: 0 };
  }

  /** What a finger may pull down, once it is there to read. */
  get pullable(): HTMLElement | null {
    return this.root.classList.contains('is-landed') ? this.sheet : null;
  }

  /**
   * Lays the project out, unseen, and says where its picture goes. `clicked` is
   * a player that may have sound, if a click opened this.
   */
  prepare(project: Project, clicked: HTMLVideoElement | null): DOMRect {
    this.life.abort();
    this.life = new AbortController();
    const { signal } = this.life;
    this.landed = new Promise((resolve) => {
      this.onLanded = resolve;
    });
    this.root.hidden = false;
    this.root.setAttribute('aria-label', project.name);
    this.root.scrollTop = 0;
    this.hero.style.setProperty('--aspect', String(project.aspect));
    this.hero.style.backgroundImage = project.poster ? `url("${project.poster}")` : '';
    this.hero.replaceChildren();
    this.caption.title.textContent = project.name;
    this.caption.date.textContent = project.date;
    this.caption.shift = 0;
    fitTitle(this.caption.title);
    this.body.replaceChildren();
    void this.fill(project, clicked, signal);
    return this.hero.getBoundingClientRect();
  }

  /** The page came with this project laid out, as `prepare` would have, so there is only the script to add. */
  adopt(project: Project): void {
    fitTitle(this.caption.title);
    this.land(null);
    void this.start(null, this.life.signal);
    // The server counts a view when it serves the fragment.
    void this.loader.load(project.slug).catch(() => {});
  }

  /** The title and date are flying, so the page does not show its own. */
  carry(carried: boolean): void {
    this.root.classList.toggle('is-carried', carried);
  }

  /** The words come in, after `delay` if a sheet is still on its way. */
  read(delay = 0): void {
    this.root.style.setProperty('--read-delay', `${delay}ms`);
    this.root.classList.add('is-read');
  }

  /** The picture is in place. `still` is what it showed as it landed, and stays until the video covers it. */
  land(still: HTMLCanvasElement | null): void {
    if (still) {
      still.className = 'roll-still';
      this.hero.prepend(still);
      // With no video to wait for any longer, the poster is the sharper picture.
      const timer = window.setTimeout(() => {
        if (!this.hero.querySelector('.video-container.is-ready')) still.classList.add('is-past');
      }, POSTER_AFTER_MS);
      this.life.signal.addEventListener('abort', () => window.clearTimeout(timer));
    }
    this.root.classList.add('is-landed');
    this.onLanded();
    focusQuietly(this.closeButton);
  }

  /** Where the picture is and what it shows, for the sheet that takes it back. */
  leave(): { rect: DOMRect; still: HTMLCanvasElement | null } {
    const { x, y, width, height } = this.hero.getBoundingClientRect();
    const video = this.hero.querySelector<HTMLVideoElement>('.video-container.is-ready video');
    video?.pause();
    this.root.classList.remove('is-read');
    // From far down a long page, the sheet comes in from just above the screen.
    const top = Math.max(y, -height * 1.3);
    this.caption.shift = top - y;
    return { rect: new DOMRect(x, top, width, height), still: video ? frameOf(video) : null };
  }

  /** The sheet has the picture now. */
  release(): void {
    this.root.classList.remove('is-landed');
  }

  /** For a project with no sheet to come from or go back to. */
  async fade(shown: boolean): Promise<void> {
    await this.root.animate({ opacity: shown ? [0, 1] : [1, 0] }, { duration: FADE_MS, easing: 'ease' }).finished;
  }

  clear(): void {
    this.life.abort();
    this.root.classList.remove('is-served', 'is-landed', 'is-read', 'is-carried');
    settle(this.sheet);
    cleanupProjectDetail(this.root);
    this.hero.replaceChildren();
    this.body.replaceChildren();
    this.root.hidden = true;
  }

  private async fill(project: Project, clicked: HTMLVideoElement | null, signal: AbortSignal): Promise<void> {
    const fragment = document.createElement('div');
    try {
      fragment.innerHTML = await this.loader.load(project.slug);
    } catch (error) {
      if (signal.aborted) return;
      console.error(`Failed to load ${project.slug}:`, error);
      this.body.textContent = 'This project did not load. Close it and try again.';
      return;
    }
    if (signal.aborted) return;
    const player = fragment.querySelector<HTMLElement>('.video-container');
    const content = fragment.querySelector('.project-content');
    if (content) this.body.replaceChildren(content);
    if (player) this.hero.append(player);
    void this.start(clicked, signal);
  }

  /** Brings what is laid out to life, and plays the video. */
  private async start(clicked: HTMLVideoElement | null, signal: AbortSignal): Promise<void> {
    const player = this.hero.querySelector<HTMLElement>('.video-container');
    const own = player?.querySelector('video');
    const video = own && adoptVideo(own, clicked);
    hydrateProjectDetail(this.root);
    void this.landed.then(() => {
      if (!signal.aborted) scrollToHashTarget();
    });

    if (!video) return;
    // Silent, and still, until it is on screen.
    video.muted = true;
    if (!(await prepareHeroVideo(video, signal))) return;
    await this.landed;
    if (signal.aborted) return;
    await playWithSound(video).catch(() => {
      // The player's own button is there for a browser that refuses autoplay.
    });
    if (signal.aborted) return;
    player!.classList.add('is-ready');
  }
}

/** The frame on screen, unless the browser keeps it from being read, as it may a stream it plays natively. */
function frameOf(video: HTMLVideoElement): HTMLCanvasElement | null {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(1024, video.videoWidth);
  canvas.height = Math.round((canvas.width * video.videoHeight) / video.videoWidth);
  const context = canvas.getContext('2d')!;
  try {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    // Reading one pixel answers it. Reading from the full frame would wait for all of it to leave the GPU.
    const probe = document.createElement('canvas');
    probe.width = probe.height = 1;
    const pixel = probe.getContext('2d', { willReadFrequently: true })!;
    pixel.drawImage(canvas, 0, 0, 1, 1);
    pixel.getImageData(0, 0, 1, 1);
    return canvas;
  } catch {
    return null;
  }
}
