import type { FromWorker, ToWorker } from './atlas-worker';
import { packedLayout, sheetLayout, type SheetLayout } from './pack';
import { atlasUrl, type RgbdSprite } from './sprites';

/** A project's frames, decoded: colour in RGB, depth in alpha, one texel per point. */
export interface AtlasPixels {
  sprite: RgbdSprite;
  layout: SheetLayout;
  texels: Uint8Array<ArrayBuffer>;
}

interface Pending {
  resolve(texels: Uint8Array<ArrayBuffer>): void;
  reject(reason: unknown): void;
}

/** The page's side of `atlas-worker.ts`. */
export class AtlasLoader {
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private failure: Error | null = null;

  constructor(private readonly worker: Worker) {
    worker.addEventListener('message', ({ data }: MessageEvent<FromWorker>) => {
      const request = this.pending.get(data.id);
      this.pending.delete(data.id);
      if ('error' in data) request?.reject(new Error(data.error));
      else request?.resolve(data.texels);
    });
    worker.addEventListener('error', (event) => {
      // A worker whose script failed to load cannot answer later cards either.
      const error = new Error(event.message || 'The atlas worker failed');
      this.failure = error;
      this.pending.forEach(({ reject }) => reject(error));
      this.pending.clear();
    });
  }

  /** `stride`: how many of the atlas's texels apart the points sit. */
  async load(sprite: RgbdSprite, stride: number, signal: AbortSignal): Promise<AtlasPixels> {
    signal.throwIfAborted();
    if (this.failure) throw this.failure;
    const id = this.nextId++;
    const sheet = sheetLayout(sprite);
    const texels = await new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      signal.addEventListener('abort', () => {
        if (!this.pending.delete(id)) return;
        this.send({ cancel: id });
        reject(signal.reason);
      }, { once: true });
      this.send({
        id,
        // Absolute: a worker resolves against its own script.
        rgbUrl: new URL(atlasUrl(sprite, sprite.rgb_file), document.baseURI).href,
        depthUrl: new URL(atlasUrl(sprite, sprite.depth_file), document.baseURI).href,
        sheet,
        stride,
      });
    });
    return { sprite, layout: packedLayout(sheet, stride), texels };
  }

  private send(message: ToWorker): void {
    this.worker.postMessage(message);
  }
}
