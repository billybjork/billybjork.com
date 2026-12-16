import { MathUtils, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { CAMERA_FOV, CAMERA_Z, CANVAS_OVERSCAN_PX } from './config';
import { UploadQueue } from './upload';

/** The canvas moves down the page in steps, not every frame, and keeps at least three quarters of its overscan. */
const ANCHOR_STEP_PX = CANVAS_OVERSCAN_PX / 4;

/** CSS pixels per world unit at the plane the clouds sit on. */
export function pixelsPerWorld(viewportHeight: number): number {
  return viewportHeight / (2 * CAMERA_Z * Math.tan(MathUtils.degToRad(CAMERA_FOV / 2)));
}

/** How far to move a canvas whose top is at `top` in the viewport: a whole number of pixels, or 0 while it is near enough. */
export function anchorShift(top: number): number {
  const shift = -CANVAS_OVERSCAN_PX - top;
  return Math.abs(shift) < ANCHOR_STEP_PX ? 0 : Math.round(shift);
}

/**
 * The one canvas that draws every cloud where its card is.
 *
 * It belongs to the page and scrolls with it, so a cloud cannot trail its card
 * however late a frame comes: browsers scroll on a thread of their own, ahead
 * of any script. Script moves it along as the page goes by. While a project
 * opens or closes, script moves cards and scroll together, and the canvas stays
 * fixed to the viewport instead.
 */
export class SharedRenderer {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(CAMERA_FOV, 1, 0.1, 2000);
  readonly maxTextureSize: number;
  readonly uploads: UploadQueue;
  /** The viewport the camera sees: the canvas without its overscan. */
  width = 0;
  height = 0;
  private anchor = 0;
  private fixed = false;
  private readonly renderer: WebGLRenderer;

  /** Throws where WebGL 2 is unavailable. */
  constructor(private readonly canvas: HTMLCanvasElement, maxPixelRatio: number) {
    // MSAA does nothing for point sprites.
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 0);
    this.maxTextureSize = this.renderer.capabilities.maxTextureSize;
    this.uploads = new UploadQueue(this.renderer);
    this.camera.position.set(0, 0, CAMERA_Z);
    this.camera.updateMatrixWorld();
    canvas.style.setProperty('--pc-overscan', `${CANVAS_OVERSCAN_PX}px`);
    this.resize(maxPixelRatio);
  }

  get pixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  /** Follows the canvas's own box, not the window: CSS keeps it still while a phone's URL bar slides. */
  resize(maxPixelRatio: number): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight - 2 * CANVAS_OVERSCAN_PX;
    const pixelRatio = Math.min(window.devicePixelRatio, maxPixelRatio);
    if (width <= 0 || height <= 0) return;
    if (width === this.width && height === this.height && pixelRatio === this.pixelRatio) return;

    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height + 2 * CANVAS_OVERSCAN_PX, false);
  }

  /** Puts the canvas around the viewport, and the camera where the viewport is in it. Once per frame, before drawing. */
  place(fixed: boolean): void {
    if (fixed !== this.fixed) {
      this.fixed = fixed;
      this.canvas.classList.toggle('pc-canvas-fixed', fixed);
    }
    let top = -CANVAS_OVERSCAN_PX;
    if (!fixed) {
      top = this.canvas.getBoundingClientRect().top;
      const shift = anchorShift(top);
      if (shift !== 0) {
        this.anchor += shift;
        this.canvas.style.transform = `translate3d(0, ${this.anchor}px, 0)`;
        top += shift;
      }
    }
    const { width, height } = this;
    this.camera.aspect = width / height;
    this.camera.setViewOffset(width, height, 0, top, width, height + 2 * CANVAS_OVERSCAN_PX);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
