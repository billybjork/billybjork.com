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
export interface RgbdSprite extends SpriteResolution {
  base_url: string;
  frames: number;
  columns: number;
  atlas_version?: number | string;
}

/** The longer edge `pointDensity` is relative to, so a density means the same cloud from any atlas, landscape or portrait. */
const REFERENCE_EDGE = 640;

type FrameSize = Pick<SpriteResolution, 'frame_width' | 'frame_height'>;

function longerEdge({ frame_width, frame_height }: FrameSize): number {
  return Math.max(frame_width, frame_height);
}

export function readRgbdSprite(json: string | undefined): RgbdSprite | null {
  if (!json) return null;
  try {
    const sprite = JSON.parse(json) as RgbdSprite;
    return sprite.base_url && sprite.frames > 0 && sprite.columns > 0 && sprite.frame_width > 0 && sprite.frame_height > 0
      ? sprite : null;
  } catch (error) {
    console.error('Unreadable RGBD sprite metadata:', error);
    return null;
  }
}

export function fitsTexture(sprite: RgbdSprite, maxTextureSize: number): boolean {
  return Math.max(sprite.sheet_width, sprite.sheet_height) <= maxTextureSize;
}

/** How many texels apart the points sit. */
export function pointStride(frame: FrameSize, density: number): number {
  return Math.max(1, Math.round(longerEdge(frame) / (REFERENCE_EDGE * clamp(density, 0.01, 1))));
}

/**
 * One reference texel, as a fraction of the frame each way: the same edges
 * scatter whichever atlas is loaded. At least half a texel, or an edge between
 * two points would read as a gentle slope.
 */
export function gradientStep(width: number, height: number): [x: number, y: number] {
  const texels = Math.max(0.5, Math.max(width, height) / REFERENCE_EDGE);
  return [texels / width, texels / height];
}

export function atlasUrl(sprite: RgbdSprite, file: string): string {
  const url = `${sprite.base_url.replace(/\/$/, '')}/${file}`;
  return sprite.atlas_version ? `${url}?v=${encodeURIComponent(String(sprite.atlas_version))}` : url;
}
