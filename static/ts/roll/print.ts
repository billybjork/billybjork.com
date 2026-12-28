import { CanvasTexture, SRGBColorSpace } from 'three';
import { measure, TITLE_WEIGHT, type Measure } from '../project/title';
import type { SheetLayout } from './layout';

export const PAPER = '#f4f1ea';
const INK = '#1b1a18';
const FAINT = '#756f64';
const WIDTH = 1024;
/** How the two look on the hanging paper, lit and soaked in. */
const SEEN: Record<string, string> = { [INK]: '#403d39', [FAINT]: '#918a7e' };
const TITLE_PIXELS = 56;
const DATE_PIXELS = 30;
/** The margin beside the caption, and how far under the picture its lines stand. */
const CAPTION_LEFT = 0.065 * WIDTH;
const TITLE_LINE = 82;
const DATE_LINE = 138;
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

/** A line of the caption, as the box around its type, in sheet widths from the sheet's top left. */
export interface Line {
  text: string;
  color: string;
  /** What `color` looks like on the roll. */
  seen: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The homepage caches this file without CORS headers, which a canvas may not read. A query keeps the two apart. */
const posterUrl = (poster: string): string => `${poster}?print`;

/** One sheet as printed: picture, caption, and half a perforation along its top and bottom edges. */
export class Print {
  readonly texture: CanvasTexture;
  /** Everything on it is drawn, or never will be. */
  readonly ready: Promise<unknown>;
  private readonly context: CanvasRenderingContext2D;
  private frames: ImageBitmap | null = null;
  private loadingFrames = false;
  private frame = -1;
  private poster: HTMLImageElement | null = null;
  private carried: { image: HTMLCanvasElement; since: number } | null = null;
  private lent = false;
  private disposed = false;

  constructor(
    private readonly project: Project,
    private readonly layout: SheetLayout,
    anisotropy: number,
    /** Something new is on it, or can now be drawn. */
    private readonly onChange: () => void
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = Math.round(WIDTH * layout.height);
    this.context = canvas.getContext('2d')!;
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = anisotropy;
    this.drawPaper();
    const type = document.fonts.load('600 60px "Roboto Slab"').then(() => {
      if (this.disposed) return;
      this.drawCaption();
      this.changed();
    });
    this.ready = Promise.allSettled([type, this.loadPoster()]);
  }

  dispose(): void {
    this.disposed = true;
    this.frames?.close();
    this.texture.dispose();
  }

  /** Its title and date. */
  get lines(): [Line, Line] {
    const { project } = this;
    const title = measure(project.name, TITLE_WEIGHT);
    const size = Math.min(TITLE_PIXELS, (WIDTH - CAPTION_LEFT * 2) / title.width);
    return [
      this.line(project.name, INK, title, size, TITLE_LINE),
      this.line(project.date, FAINT, measure(project.date, 400), DATE_PIXELS, DATE_LINE),
    ];
  }

  /** Takes the title and date off the paper, for whatever carries them to the page, or puts them back. */
  lend(lent: boolean): void {
    if (lent === this.lent) return;
    this.lent = lent;
    this.lines.forEach((line) => this.drawLine(line, lent));
    this.changed();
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

  /** Milliseconds until its clip is on its next frame, or null if it has none yet. */
  untilNextFrame(seconds: number): number | null {
    return this.frames && (1000 * (1 - ((seconds * FPS) % 1))) / FPS;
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
      if (this.disposed) {
        bitmap.close();
        return;
      }
      this.frames = bitmap;
      this.onChange();
    } catch {
      // It stays a still picture.
    }
  }

  private async loadPoster(): Promise<void> {
    if (!this.project.poster) return;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = posterUrl(this.project.poster);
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
    this.changed();
  }

  private changed(): void {
    this.texture.needsUpdate = true;
    this.onChange();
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
    this.context.textBaseline = 'alphabetic';
    this.lines.forEach((line) => this.drawLine(line, this.lent));
  }

  private line(text: string, color: string, { width, ascent, descent }: Measure, size: number, baseline: number): Line {
    const { picture } = this.layout;
    return {
      text,
      color,
      seen: SEEN[color]!,
      x: CAPTION_LEFT / WIDTH,
      y: picture.y + picture.height + (baseline - ascent * size) / WIDTH,
      width: (width * size) / WIDTH,
      height: ((ascent + descent) * size) / WIDTH,
    };
  }

  /** Draws a line, or blank paper where it was. */
  private drawLine({ text, color, x, y, width, height }: Line, blank: boolean): void {
    const { context: c } = this;
    if (blank) {
      c.fillStyle = PAPER;
      c.fillRect(x * WIDTH - 4, y * WIDTH, width * WIDTH + 8, height * WIDTH);
      return;
    }
    const [weight, face] = color === INK ? [TITLE_WEIGHT, measure(text, TITLE_WEIGHT)] : [400, measure(text, 400)];
    const size = (height * WIDTH) / (face.ascent + face.descent);
    c.textAlign = 'left';
    c.fillStyle = color;
    c.font = `${weight} ${size}px "Roboto Slab"`;
    c.fillText(text, x * WIDTH, y * WIDTH + face.ascent * size);
  }
}
