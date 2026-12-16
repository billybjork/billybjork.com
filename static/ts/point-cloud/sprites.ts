import { clamp } from './math';

export interface SpriteResolution {
  frame_width: number;
  frame_height: number;
  sheet_width: number;
  sheet_height: number;
  rgb_file: string;
  depth_file: string;
}

/** A card's `data-rgbd`: where its atlases are, and the metadata they were generated with. */
export interface RgbdSprite {
  base_url: string;
  frames: number;
  columns: number;
  rows: number;
  aspect_ratio: number;
  atlas_version?: number | string;
  resolutions: Record<string, SpriteResolution>;
}

/** The frame width `pointDensity` is relative to, so a density means the same cloud from any atlas. */
export const REFERENCE_FRAME_WIDTH = 640;

/** A screen this narrow shows the cloud too small for a larger atlas to add anything. */
const SMALL_SCREEN_WIDTH = 640;

export function readRgbdSprite(json: string | undefined): RgbdSprite | null {
  if (!json) return null;
  try {
    const sprite = JSON.parse(json) as RgbdSprite;
    return sprite.base_url && sprite.frames > 0 && sprite.resolutions ? sprite : null;
  } catch (error) {
    console.error('Unreadable RGBD sprite metadata:', error);
    return null;
  }
}

/** The smallest atlas with a texel for every point, or the largest there is, among those the GPU can hold. */
export function chooseResolution(
  sprite: RgbdSprite,
  options: { density: number; viewportWidth: number; maxTextureSize: number }
): SpriteResolution | null {
  const usable = Object.values(sprite.resolutions)
    .filter((resolution) => resolution.frame_width > 0 && resolution.frame_height > 0
      && Math.max(resolution.sheet_width, resolution.sheet_height) <= options.maxTextureSize)
    .sort((a, b) => a.frame_width - b.frame_width);
  if (options.viewportWidth <= SMALL_SCREEN_WIDTH) return usable[0] ?? null;

  const pointsAcross = REFERENCE_FRAME_WIDTH * options.density;
  return usable.find((resolution) => resolution.frame_width >= pointsAcross) ?? usable.at(-1) ?? null;
}

/** How many texels apart the points sit in a frame this wide. */
export function pointStride(frameWidth: number, density: number): number {
  return Math.max(1, Math.round(frameWidth / (REFERENCE_FRAME_WIDTH * clamp(density, 0.01, 1))));
}

export function atlasUrl(sprite: RgbdSprite, file: string): string {
  const url = `${sprite.base_url.replace(/\/$/, '')}/${file}`;
  return sprite.atlas_version ? `${url}?v=${encodeURIComponent(String(sprite.atlas_version))}` : url;
}
