import type { SpriteResolution } from './sprites';

/** How a sheet of frames is laid out, in texels. */
export interface SheetLayout {
  frameWidth: number;
  frameHeight: number;
  sheetWidth: number;
  sheetHeight: number;
}

/** In a block of texels, depth this close (of 255) to the nearest one belongs to the same surface. */
const SAME_SURFACE = 12;

export function sheetLayout(resolution: SpriteResolution): SheetLayout {
  return {
    frameWidth: resolution.frame_width,
    frameHeight: resolution.frame_height,
    sheetWidth: resolution.sheet_width,
    sheetHeight: resolution.sheet_height,
  };
}

/** The same sheet with one texel per point, for points `stride` texels apart. */
export function packedLayout(sheet: SheetLayout, stride: number): SheetLayout {
  const frameWidth = Math.ceil(sheet.frameWidth / stride);
  const frameHeight = Math.ceil(sheet.frameHeight / stride);
  return {
    frameWidth,
    frameHeight,
    sheetWidth: frameWidth * Math.floor(sheet.sheetWidth / sheet.frameWidth),
    sheetHeight: frameHeight * Math.floor(sheet.sheetHeight / sheet.frameHeight),
  };
}

/**
 * Colour and depth as one RGBA sheet, depth in alpha, with a texel per point.
 * A point standing for several texels averages those on the nearest surface
 * among them, so none hangs in the air between a subject and its background.
 */
export function packAtlas(color: Uint8ClampedArray, depth: Uint8ClampedArray, sheet: SheetLayout, stride: number): Uint8Array {
  const packed = packedLayout(sheet, stride);
  const out = new Uint8Array(packed.sheetWidth * packed.sheetHeight * 4);
  // One point per texel needs no neighbourhood search or averaging.
  if (stride === 1) {
    out.set(color);
    for (let i = 0; i < out.length; i += 4) out[i + 3] = depth[i]!;
    return out;
  }
  for (let y = 0; y < packed.sheetHeight; y += 1) {
    const top = Math.floor(y / packed.frameHeight) * sheet.frameHeight + (y % packed.frameHeight) * stride;
    const rows = Math.min(stride, sheet.frameHeight - (y % packed.frameHeight) * stride);
    for (let x = 0; x < packed.sheetWidth; x += 1) {
      const left = Math.floor(x / packed.frameWidth) * sheet.frameWidth + (x % packed.frameWidth) * stride;
      const columns = Math.min(stride, sheet.frameWidth - (x % packed.frameWidth) * stride);
      let nearest = 0;
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          nearest = Math.max(nearest, depth[((top + row) * sheet.sheetWidth + left + column) * 4]!);
        }
      }
      let red = 0;
      let green = 0;
      let blue = 0;
      let far = 0;
      let count = 0;
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const from = ((top + row) * sheet.sheetWidth + left + column) * 4;
          if (depth[from]! < nearest - SAME_SURFACE) continue;
          red += color[from]!;
          green += color[from + 1]!;
          blue += color[from + 2]!;
          far += depth[from]!;
          count += 1;
        }
      }
      const to = (y * packed.sheetWidth + x) * 4;
      out[to] = Math.round(red / count);
      out[to + 1] = Math.round(green / count);
      out[to + 2] = Math.round(blue / count);
      out[to + 3] = Math.round(far / count);
    }
  }
  return out;
}
