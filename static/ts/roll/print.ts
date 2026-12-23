import { CanvasTexture, SRGBColorSpace } from 'three';
import type { SheetLayout } from './layout';

export const PAPER = '#f4f1ea';
const INK = '#1b1a18';
const FAINT = '#8d877b';
const WIDTH = 1024;
const TEETH = 26;
const FPS = 10;
/** A frame carried back from the page gives way to the print over this long. */
const CARRIED_SECONDS = 0.6;

export interface Moving {
  url: string;
  frames: number;
  columns: number;
  width: number;
  height: number;
}

export interface Project {
  slug: string;
  name: string;
  date: string;
  poster: string;
  hlsUrl: string;
  aspect: number;
  moving: Moving | null;
}

/** One sheet as printed: picture, caption, and half a perforation along its top and bottom edges. */
export class Print {
  readonly texture: CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  private frames: ImageBitmap | null = null;
  private loadingFrames = false;
  private frame = -1;
  private poster: HTMLImageElement | null = null;
  private carried: { image: HTMLCanvasElement; since: number } | null = null;
  private disposed = false;

  constructor(
    private readonly project: Project,
    private readonly layout: SheetLayout,
    private readonly number: string,
    anisotropy: number
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = Math.round(WIDTH * layout.height);
    this.context = canvas.getContext('2d')!;
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = anisotropy;
    this.drawPaper();
    void document.fonts.load('600 60px "Roboto Slab"').then(() => {
      if (this.disposed) return;
      this.drawCaption();
      this.texture.needsUpdate = true;
    });
    void this.loadPoster();
  }

  dispose(): void {
    this.disposed = true;
    this.frames?.close();
    this.texture.dispose();
  }

  /** The picture as it is now. */
  snapshot(): HTMLCanvasElement {
    const { picture } = this.layout;
    const still = document.createElement('canvas');
    still.width = Math.round(picture.width * WIDTH);
    still.height = Math.round(picture.height * WIDTH);
    still.getContext('2d')!.drawImage(
      this.context.canvas,
      picture.x * WIDTH, picture.y * WIDTH, picture.width * WIDTH, picture.height * WIDTH,
      0, 0, still.width, still.height
    );
    return still;
  }

  /** Shows a frame of the project's video, which then fades into what is printed. */
  carry(image: HTMLCanvasElement, seconds: number): void {
    this.carried = { image, since: seconds };
    this.settle(seconds);
  }

  /** Moves a carried frame along. */
  settle(seconds: number): void {
    const { carried } = this;
    if (!carried) return;
    const left = 1 - (seconds - carried.since) / CARRIED_SECONDS;
    if (this.frames && this.project.moving) this.drawFrame(this.frames, this.project.moving, seconds);
    else if (this.poster) this.drawPoster(this.poster);
    if (left <= 0) {
      this.carried = null;
      return;
    }
    this.context.globalAlpha = left;
    this.drawPicture(carried.image, 0, 0, carried.image.width, carried.image.height);
    this.context.globalAlpha = 1;
  }

  /** Runs the project's clip in the picture. Its first frame is the poster, so it starts without a jump. */
  play(seconds: number): void {
    const { moving } = this.project;
    if (!moving || this.carried) return;
    if (!this.frames) {
      void this.loadFrames(moving);
      return;
    }
    if (Math.floor(seconds * FPS) % moving.frames !== this.frame) this.drawFrame(this.frames, moving, seconds);
  }

  private drawFrame(frames: ImageBitmap, moving: Moving, seconds: number): void {
    const frame = Math.floor(seconds * FPS) % moving.frames;
    this.frame = frame;
    this.drawPicture(
      frames,
      (frame % moving.columns) * moving.width,
      Math.floor(frame / moving.columns) * moving.height,
      moving.width,
      moving.height
    );
  }

  private async loadFrames(moving: Moving): Promise<void> {
    if (this.loadingFrames) return;
    this.loadingFrames = true;
    try {
      const response = await fetch(moving.url);
      if (!response.ok) return;
      const bitmap = await createImageBitmap(await response.blob());
      if (this.disposed) bitmap.close();
      else this.frames = bitmap;
    } catch {
      // It stays a still picture.
    }
  }

  private async loadPoster(): Promise<void> {
    if (!this.project.poster) return;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    // The homepage caches this file without CORS headers, which a canvas may not read. A query keeps the two apart.
    image.src = `${this.project.poster}?print`;
    try {
      await image.decode();
    } catch {
      return;
    }
    if (this.disposed) return;
    this.poster = image;
    if (this.frame < 0 && !this.carried) this.drawPoster(image);
  }

  private drawPoster(image: HTMLImageElement): void {
    const { picture } = this.layout;
    const aspect = picture.width / picture.height;
    const width = Math.min(image.naturalWidth, image.naturalHeight * aspect);
    const height = width / aspect;
    this.drawPicture(image, (image.naturalWidth - width) / 2, (image.naturalHeight - height) / 2, width, height);
  }

  private drawPicture(source: CanvasImageSource, x: number, y: number, width: number, height: number): void {
    const { picture } = this.layout;
    this.context.imageSmoothingQuality = 'high';
    this.context.drawImage(
      source, x, y, width, height,
      picture.x * WIDTH, picture.y * WIDTH, picture.width * WIDTH, picture.height * WIDTH
    );
    this.texture.needsUpdate = true;
  }

  private drawPaper(): void {
    const { context: c, layout: { picture } } = this;
    const { height } = c.canvas;
    c.fillStyle = PAPER;
    c.fillRect(0, 0, WIDTH, height);
    c.fillStyle = '#dcd7cc';
    c.fillRect(picture.x * WIDTH, picture.y * WIDTH, picture.width * WIDTH, picture.height * WIDTH);
    c.globalCompositeOperation = 'destination-out';
    // It stops short of the paper's edges.
    const inset = 0.01 * WIDTH;
    const pitch = (WIDTH - inset * 2) / TEETH;
    for (let tooth = 0; tooth < TEETH; tooth += 1) {
      // Every perforation is cut by the same worn blade, so the halves of a slit always meet.
      const worn = Math.sin(tooth * 12.9898) * 0.5 + 0.5;
      const long = pitch * (0.27 + worn * 0.07);
      const wide = pitch * (0.085 + worn * 0.035);
      const x = inset + (tooth + 0.47 + worn * 0.06) * pitch;
      [0, height].forEach((y) => {
        c.beginPath();
        c.roundRect(x - long, y - wide, long * 2, wide * 2, wide * 0.8);
        c.fill();
      });
    }
    c.globalCompositeOperation = 'source-over';
  }

  private drawCaption(): void {
    const { context: c, layout: { picture }, project } = this;
    const left = 0.065 * WIDTH;
    const right = WIDTH - left;
    const top = (picture.y + picture.height) * WIDTH;
    c.textBaseline = 'alphabetic';
    c.fillStyle = FAINT;
    c.font = '400 27px "Roboto Slab"';
    c.textAlign = 'right';
    c.fillText(this.number, right, top + 137);
    c.textAlign = 'left';
    c.fillText(project.date, left, top + 137);
    c.fillStyle = INK;
    let size = 58;
    do {
      size -= 2;
      c.font = `600 ${size}px "Roboto Slab"`;
    } while (size > 28 && c.measureText(project.name).width > right - left);
    c.fillText(project.name, left, top + 82);
  }
}
