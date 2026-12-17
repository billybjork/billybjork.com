import { isEditingActive } from '../core/edit-state';
import { watchReducedMotion } from '../core/reduced-motion';
import { AtlasLoader } from './atlas';
import { readCards, type Card } from './card';
import { PointCloud } from './cloud';
import { CANVAS_OVERSCAN_PX, COLOR_MODES, withoutMotion, type Settings } from './config';
import { clamp, ease } from './math';
import { ProjectTransitions } from './projects';
import { SharedRenderer } from './renderer';
import { chooseResolution, pointStride, type SpriteResolution } from './sprites';
import { stepTweens } from './tween';

/** Clouds load and unload by how many viewport heights away their cards are. The gap stops them flapping. */
const LOAD_WITHIN = 1.5;
const UNLOAD_BEYOND = 4;
/** Depth and scatter reach this far to the side of a card's box. */
const SIDE_MARGIN_PX = 180;
/** A stall longer than this counts as one frame, not as that much motion. */
const MAX_FRAME_SECONDS = 0.1;
const SCROLL_SETTLE_MS = 140;
const STARTUP_SETTLE_MS = 900;

const MAX_SPRITE_SPEED = 30;
const SCROLL_PX_PER_SPRITE_FRAME = 15;
const SCROLL_SPEED_RATE = 0.35;

/** Not while typing: the header's dialogs and the panel take digits too. */
export function isColorModeKey(event: KeyboardEvent): boolean {
  if (event.key !== '1' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return false;
  return !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'));
}

interface CloudSlot {
  card: Card;
  /** The atlas and spacing loaded or loading, as `loadKey` names them. */
  loaded: string | null;
  request: AbortController | null;
  failed: boolean;
}

function loadKey(resolution: SpriteResolution, stride: number): string {
  return `${resolution.rgb_file}@${stride}`;
}

/**
 * The page: one renderer drawing every card's cloud. A card shows its poster
 * until its atlas has loaded, and whenever it has none.
 */
export class PointCloudScene {
  private readonly cards: Card[];
  private readonly slots: CloudSlot[];
  readonly projects: ProjectTransitions;
  private renderer: SharedRenderer | null = null;
  private atlases: AtlasLoader | null = null;
  private drawMs = 0;
  private contextLost = false;
  private reducedMotion = false;

  private frameRequest: number | null = null;
  private lastFrameTime = 0;
  private trackLayoutUntil = performance.now() + STARTUP_SETTLE_MS;
  private layoutChanged = true;

  private progress = 0;
  private spriteSpeed = 0;
  private lastScrollY = window.scrollY;
  private lastScrollTime = performance.now();
  private pointerX = 0;
  private pointerY = 0;
  private colorMode = 0;

  constructor(listScene: HTMLElement, private readonly settings: Settings) {
    this.cards = readCards(listScene);
    this.slots = this.cards
      .filter((card) => card.sprite)
      .map((card) => ({ card, loaded: null, request: null, failed: false }));
    this.projects = new ProjectTransitions(listScene, this.cards, {
      settings: () => this.settings,
      reducedMotion: () => this.reducedMotion,
      trackLayout: (durationMs) => this.trackLayout(durationMs),
      redraw: () => this.redraw(),
      onSettled: () => this.updateResidency(),
    });
  }

  init(canvas: HTMLCanvasElement): void {
    watchReducedMotion((reduced) => {
      this.reducedMotion = reduced;
      this.wake();
    });

    try {
      this.atlases = new AtlasLoader(new Worker(canvas.dataset.atlasWorker!));
      this.renderer = new SharedRenderer(canvas, this.settings.maxPixelRatio);
      this.watchContext(canvas);
      this.watchCards();
      this.watchInput();
    } catch (error) {
      console.warn('No WebGL; the page keeps its posters:', error);
    }

    this.projects.init();
    this.updateResidency();
    this.wake();
  }

  /** A control changed a setting. */
  applySettings(): void {
    this.updateResidency();
    this.wake();
  }

  private watchContext(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('webglcontextlost', () => {
      this.contextLost = true;
      this.slots.forEach((slot) => this.unload(slot));
    });
    // three has rebuilt its own state by the time this runs; it listens first.
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.updateResidency();
      this.wake();
    });
  }

  private watchCards(): void {
    const onResidency = (): void => this.updateResidency();
    [LOAD_WITHIN, UNLOAD_BEYOND].forEach((viewports) => {
      const margin = `${viewports * 100}% 0px`;
      const observer = new IntersectionObserver(onResidency, { rootMargin: margin });
      this.slots.forEach(({ card }) => observer.observe(card.item));
    });

    const onLayout = (): void => {
      this.layoutChanged = true;
      this.wake();
    };
    const sizes = new ResizeObserver(onLayout);
    this.slots.forEach(({ card }) => sizes.observe(card.container));
    window.addEventListener('resize', () => {
      onLayout();
      this.updateResidency();
    });
  }

  private watchInput(): void {
    window.addEventListener('scroll', () => this.onScroll(), { passive: true });
    document.addEventListener('keydown', (event) => this.onKeyDown(event));
    window.addEventListener('pointermove', (event) => {
      if (event.pointerType !== 'mouse') return;
      this.pointerX = (event.clientX / window.innerWidth) * 2 - 1;
      this.pointerY = (event.clientY / window.innerHeight) * 2 - 1;
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => {
      this.pointerX = 0;
      this.pointerY = 0;
    });
  }

  /** An easter egg: `1` recolours every cloud by the next of COLOR_MODES. */
  private onKeyDown(event: KeyboardEvent): void {
    if (!isColorModeKey(event) || this.projects.isDetailOpen || isEditingActive()) return;
    this.colorMode = (this.colorMode + 1) % COLOR_MODES.length;
    this.wake();
  }

  /** Scrolling plays the sprites, and they coast to a stop after it. */
  private onScroll(): void {
    const now = performance.now();
    const seconds = (now - this.lastScrollTime) / 1000;
    if (seconds > 0 && !this.reducedMotion) {
      const speed = clamp(
        (window.scrollY - this.lastScrollY) / seconds / SCROLL_PX_PER_SPRITE_FRAME,
        -MAX_SPRITE_SPEED,
        MAX_SPRITE_SPEED
      );
      this.spriteSpeed = ease(this.spriteSpeed, speed, SCROLL_SPEED_RATE, Math.min(seconds, MAX_FRAME_SECONDS));
    }
    this.lastScrollY = window.scrollY;
    this.lastScrollTime = now;
    this.trackLayout(SCROLL_SETTLE_MS);
  }

  /**
   * Script has changed the layout and the scroll at once: draws the clouds where
   * the cards are now, before the browser paints, and takes none of it for scrolling.
   */
  private redraw(): void {
    this.spriteSpeed = 0;
    this.lastScrollY = window.scrollY;
    const { renderer } = this;
    if (!renderer || this.contextLost) return;
    this.wake();
    renderer.resize(this.settings.maxPixelRatio);
    renderer.place(this.projects.isMoving);
    this.measureCards();
    this.draw(renderer, performance.now() / 1000, 0);
  }

  private trackLayout(durationMs: number): void {
    this.trackLayoutUntil = Math.max(this.trackLayoutUntil, performance.now() + durationMs);
    this.wake();
  }

  private updateResidency(): void {
    const { renderer } = this;
    if (!renderer || this.contextLost) return;
    // While a project is open the rest of the list is out of the layout, which says nothing about its distance.
    const openSlug = this.projects.getOpenProjectSlug();

    const viewport = window.innerHeight;
    this.slots.forEach((slot) => {
      if (openSlug && slot.card.slug !== openSlug) return;
      const { top, bottom, height } = slot.card.item.getBoundingClientRect();
      if (height === 0) return;
      const distance = Math.max(top - viewport, -bottom, 0) / viewport;
      if (distance > UNLOAD_BEYOND) {
        this.unload(slot);
        slot.failed = false;
      } else if (distance <= LOAD_WITHIN && !slot.failed) {
        const resolution = chooseResolution(slot.card.sprite!, {
          density: this.settings.pointDensity,
          maxTextureSize: renderer.maxTextureSize,
        });
        if (!resolution) return;
        const stride = pointStride(resolution, this.settings.pointDensity);
        if (loadKey(resolution, stride) !== slot.loaded) void this.load(slot, resolution, stride, renderer);
      }
    });
  }

  /** A cloud already there stays until its replacement is ready. */
  private async load(slot: CloudSlot, resolution: SpriteResolution, stride: number, renderer: SharedRenderer): Promise<void> {
    slot.request?.abort();
    const request = new AbortController();
    slot.request = request;
    slot.loaded = loadKey(resolution, stride);
    try {
      const atlas = await this.atlases!.load(slot.card.sprite!, resolution, stride, request.signal);
      const uploading = renderer.uploads.add(atlas, request.signal);
      this.wake();
      const texture = await uploading;
      if (request.signal.aborted) {
        texture.dispose();
        return;
      }
      slot.card.thumbnail.attachCloud(new PointCloud(atlas, texture), renderer);
      slot.card.container.classList.add('pc-cloud-ready');
      this.layoutChanged = true;
      this.wake();
    } catch (error) {
      if (request.signal.aborted) return;
      console.error(`No point cloud for ${slot.card.slug}; it keeps its poster:`, error);
      slot.failed = true;
    }
  }

  private unload(slot: CloudSlot): void {
    slot.request?.abort();
    slot.request = null;
    slot.loaded = null;
    slot.card.thumbnail.detachCloud();
    slot.card.container.classList.remove('pc-cloud-ready');
  }

  private wake(): void {
    if (this.frameRequest !== null || !this.renderer || this.contextLost) return;
    this.lastFrameTime = performance.now();
    this.frameRequest = requestAnimationFrame((timestamp) => this.onFrame(timestamp));
  }

  private onFrame(timestamp: number): void {
    this.frameRequest = null;
    const { renderer } = this;
    if (!renderer || this.contextLost) return;

    stepTweens(timestamp);
    const now = performance.now();
    const deltaSeconds = Math.min((now - this.lastFrameTime) / 1000, MAX_FRAME_SECONDS);
    this.lastFrameTime = now;
    this.coast(deltaSeconds);
    renderer.uploads.step();

    const tracking = now < this.trackLayoutUntil;
    renderer.resize(this.settings.maxPixelRatio);
    renderer.place(this.projects.isMoving);
    if (tracking || this.layoutChanged) this.measureCards();

    const drew = this.draw(renderer, now / 1000, deltaSeconds);
    // Nothing on screen: this frame cleared the canvas, and the next waits for something to change.
    this.drawMs = performance.now() - now;
    if (drew || tracking || renderer.uploads.size > 0) this.frameRequest = requestAnimationFrame((next) => this.onFrame(next));
  }

  /** For the `?stats=1` readout. */
  status(): { clouds: number; loaded: number; points: number; uploading: number; canvas: string; drawMs: number } {
    const thumbnails = this.slots.map(({ card }) => card.thumbnail);
    const drawn = thumbnails.filter((thumbnail) => thumbnail.isDrawn);
    const { renderer } = this;
    return {
      clouds: drawn.length,
      loaded: thumbnails.filter((thumbnail) => thumbnail.hasCloud).length,
      points: drawn.reduce((sum, thumbnail) => sum + thumbnail.pointCount, 0),
      uploading: renderer?.uploads.size ?? 0,
      canvas: renderer ? `${renderer.width}x${renderer.height} @${renderer.pixelRatio}` : 'none',
      drawMs: this.drawMs,
    };
  }

  private coast(deltaSeconds: number): void {
    const slowing = (15 + Math.abs(this.spriteSpeed) * 0.1) * deltaSeconds;
    this.spriteSpeed = Math.sign(this.spriteSpeed) * Math.max(0, Math.abs(this.spriteSpeed) - slowing);
    this.progress += this.spriteSpeed * deltaSeconds;
  }

  private measureCards(): void {
    this.layoutChanged = false;
    this.slots.forEach(({ card: { thumbnail, container } }) => {
      const rect = thumbnail.canDraw ? container.getBoundingClientRect() : null;
      const onScreen = rect !== null && rect.height > 0
        && rect.bottom > -CANVAS_OVERSCAN_PX && rect.top < window.innerHeight + CANVAS_OVERSCAN_PX
        && rect.right > -SIDE_MARGIN_PX && rect.left < window.innerWidth + SIDE_MARGIN_PX;
      thumbnail.rect = onScreen ? rect : null;
    });
  }

  private draw(renderer: SharedRenderer, time: number, deltaSeconds: number): boolean {
    const frame = {
      progress: this.progress,
      time,
      deltaSeconds,
      pointerX: this.pointerX,
      pointerY: this.pointerY,
      settings: this.reducedMotion ? withoutMotion(this.settings) : this.settings,
      colorMode: this.colorMode,
      reducedMotion: this.reducedMotion,
    };
    let drew = false;
    this.slots.forEach(({ card: { thumbnail } }) => {
      if (thumbnail.rect && thumbnail.canDraw) {
        thumbnail.update(frame, thumbnail.rect, renderer);
        drew = true;
      } else {
        thumbnail.hide();
      }
    });
    renderer.render();
    return drew;
  }
}
