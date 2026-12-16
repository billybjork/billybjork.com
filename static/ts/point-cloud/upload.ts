import { ClampToEdgeWrapping, DataTexture, LinearFilter, NoColorSpace, Vector2, type WebGLRenderer } from 'three';
import type { AtlasPixels } from './atlas';

/** Small enough to send between two frames of a scroll. */
const BAND_BYTES = 384 * 1024;

interface Upload {
  atlas: AtlasPixels;
  texture: DataTexture;
  nextRow: number;
  signal: AbortSignal;
  resolve(texture: DataTexture): void;
  reject(reason: unknown): void;
}

function createTexture({ layout: { sheetWidth, sheetHeight } }: AtlasPixels): DataTexture {
  const texture = new DataTexture(null, sheetWidth, sheetHeight);
  // The shader reads colour as stored and writes it as read, so three must not convert it.
  texture.colorSpace = NoColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  // Only the storage is made at first; the bands fill it.
  texture.source.dataReady = false;
  texture.needsUpdate = true;
  return texture;
}

/** Sends atlases to the GPU a band per frame, so a card loading mid-scroll never costs one. */
export class UploadQueue {
  private readonly uploads: Upload[] = [];

  constructor(private readonly renderer: WebGLRenderer) {}

  get size(): number {
    return this.uploads.length;
  }

  add(atlas: AtlasPixels, signal: AbortSignal): Promise<DataTexture> {
    return new Promise((resolve, reject) => {
      this.uploads.push({ atlas, texture: createTexture(atlas), nextRow: 0, signal, resolve, reject });
    });
  }

  /** One frame's worth. */
  step(): void {
    const upload = this.uploads[0];
    if (!upload) return;
    const { atlas: { layout, texels }, texture, signal } = upload;
    if (signal.aborted) {
      this.uploads.shift();
      texture.dispose();
      upload.reject(signal.reason);
      return;
    }

    const rowBytes = layout.sheetWidth * 4;
    const rows = Math.min(Math.max(1, Math.floor(BAND_BYTES / rowBytes)), layout.sheetHeight - upload.nextRow);
    const start = upload.nextRow * rowBytes;
    const band = new DataTexture(texels.subarray(start, start + rows * rowBytes), layout.sheetWidth, rows);
    this.renderer.copyTextureToTexture(band, texture, null, new Vector2(0, upload.nextRow));
    upload.nextRow += rows;
    if (upload.nextRow < layout.sheetHeight) return;
    this.uploads.shift();
    upload.resolve(texture);
  }
}
