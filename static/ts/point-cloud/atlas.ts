import { ClampToEdgeWrapping, LinearFilter, NoColorSpace, Texture } from 'three';
import { atlasUrl, type RgbdSprite, type SpriteResolution } from './sprites';

export interface Atlas {
  sprite: RgbdSprite;
  resolution: SpriteResolution;
  rgb: Texture;
  depth: Texture;
}

async function loadTexture(url: string, signal: AbortSignal): Promise<Texture> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const bitmap = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });

  const texture = new Texture(bitmap);
  // The shader reads colour as stored and writes it as read, so three must not convert it on the way in.
  texture.colorSpace = NoColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  // The GPU has its copy now; the decoded bitmap is tens of megabytes.
  texture.onUpdate = () => bitmap.close();
  return texture;
}

export async function loadAtlas(sprite: RgbdSprite, resolution: SpriteResolution, signal: AbortSignal): Promise<Atlas> {
  const loads = await Promise.allSettled([
    loadTexture(atlasUrl(sprite, resolution.rgb_file), signal),
    loadTexture(atlasUrl(sprite, resolution.depth_file), signal),
  ]);
  const [rgb, depth] = loads;
  if (rgb.status === 'fulfilled' && depth.status === 'fulfilled' && !signal.aborted) {
    return { sprite, resolution, rgb: rgb.value, depth: depth.value };
  }

  loads.forEach((load) => {
    if (load.status === 'fulfilled') discardTexture(load.value);
  });
  signal.throwIfAborted();
  throw loads.find((load) => load.status === 'rejected')?.reason;
}

function discardTexture(texture: Texture): void {
  (texture.image as ImageBitmap).close();
  texture.dispose();
}

export function disposeAtlas(atlas: Atlas): void {
  discardTexture(atlas.rgb);
  discardTexture(atlas.depth);
}
