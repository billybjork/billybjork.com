import { MathUtils, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { CAMERA_FOV, CAMERA_Z, MAX_PIXEL_RATIO } from './config';

/** CSS pixels per world unit at the plane the clouds sit on. */
export function pixelsPerWorld(canvasHeight: number): number {
  return canvasHeight / (2 * CAMERA_Z * Math.tan(MathUtils.degToRad(CAMERA_FOV / 2)));
}

/** The one canvas, fixed over the viewport, that draws every cloud where its card is. */
export class SharedRenderer {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(CAMERA_FOV, 1, 0.1, 2000);
  readonly maxTextureSize: number;
  width = 0;
  height = 0;
  private readonly renderer: WebGLRenderer;

  /** Throws where WebGL 2 is unavailable. */
  constructor(private readonly canvas: HTMLCanvasElement) {
    // MSAA does nothing for point sprites.
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 0);
    this.maxTextureSize = this.renderer.capabilities.maxTextureSize;
    this.camera.position.set(0, 0, CAMERA_Z);
    this.camera.updateMatrixWorld();
    this.resize();
  }

  /** Follows the canvas's own box, not the window: CSS keeps it still while a phone's URL bar slides. */
  resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    if (!width || !height) return;
    if (width === this.width && height === this.height && pixelRatio === this.renderer.getPixelRatio()) return;

    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
