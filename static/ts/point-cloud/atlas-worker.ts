import { packAtlas, type SheetLayout } from './pack';

/** Fetches and decodes atlases off the main thread, where each would hold up scrolling for several frames. */

export interface AtlasRequest {
  id: number;
  rgbUrl: string;
  depthUrl: string;
  sheet: SheetLayout;
  stride: number;
}

export type ToWorker = AtlasRequest | { cancel: number };
export type FromWorker = { id: number; texels: Uint8Array<ArrayBuffer> } | { id: number; error: string };

/** The part of a worker's global scope used here; the project's types are the page's. */
interface WorkerScope {
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const running = new Map<number, AbortController>();
/** One decode at a time: each holds tens of megabytes. */
let decoding: Promise<unknown> = Promise.resolve();

async function download(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.blob();
}

async function readPixels(blob: Blob, { sheetWidth, sheetHeight }: SheetLayout): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  const context = new OffscreenCanvas(sheetWidth, sheetHeight).getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No 2D canvas to decode with');
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, sheetWidth, sheetHeight).data;
}

async function load({ id, rgbUrl, depthUrl, sheet, stride }: AtlasRequest): Promise<void> {
  const request = new AbortController();
  const { signal } = request;
  running.set(id, request);
  try {
    const [rgb, depth] = await Promise.all([download(rgbUrl, signal), download(depthUrl, signal)]);
    const work = decoding.then(async () => {
      if (signal.aborted) return;
      const texels = packAtlas(await readPixels(rgb, sheet), await readPixels(depth, sheet), sheet, stride);
      scope.postMessage({ id, texels: texels as Uint8Array<ArrayBuffer> }, [texels.buffer as ArrayBuffer]);
    });
    decoding = work.catch(() => {});
    await work;
  } catch (error) {
    if (!signal.aborted) scope.postMessage({ id, error: String(error) });
  } finally {
    running.delete(id);
  }
}

scope.onmessage = ({ data }) => {
  if ('cancel' in data) {
    running.get(data.cancel)?.abort();
  } else {
    void load(data);
  }
};
