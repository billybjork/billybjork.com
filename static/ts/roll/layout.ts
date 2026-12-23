/** Lengths are in sheet widths. A sheet's place on the roll is `offset`, the paper length from the roll's free end to its bottom edge. */

export const CORE_RADIUS = 0.145;
const EMPTY_RADIUS = 0.17;
const FULL_RADIUS = 0.36;

const SIDE = 0.065;
const HEAD = 0.085;
const CAPTION = 0.2;
/** A portrait picture is narrowed rather than given a sheet longer than the screen. */
const TALLEST_PICTURE = 0.8;

/** In sheet widths from the sheet's top left. */
export interface Picture {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SheetLayout {
  offset: number;
  height: number;
  picture: Picture;
}

export function layoutSheets(aspects: number[]): SheetLayout[] {
  let offset = 0;
  return aspects.map((aspect) => {
    const height = Math.min((1 - SIDE * 2) / aspect, TALLEST_PICTURE);
    const width = height * aspect;
    const sheet = {
      offset,
      height: HEAD + height + CAPTION,
      picture: { x: (1 - width) / 2, y: HEAD, width, height },
    };
    offset += sheet.height;
    return sheet;
  });
}

/** Paper has thickness, so what is left on the roll is an area: the radius goes with its square root. */
export function rollRadius(fed: number, total: number): number {
  const left = total > 0 ? Math.max(0, 1 - fed / total) : 0;
  return Math.sqrt(EMPTY_RADIUS ** 2 + (FULL_RADIUS ** 2 - EMPTY_RADIUS ** 2) * left);
}

/** Fed this far, the whole sheet hangs just under the roll. */
export function presentedAt(sheet: SheetLayout, total: number): number {
  return Math.min(total, sheet.offset + sheet.height + 0.05);
}

/** The first sheet still on the roll is the free end, and some of it always hangs out to be grabbed. */
export function leastFed(sheets: SheetLayout[], first: number, total: number): number {
  const sheet = sheets[first];
  return sheet ? sheet.offset + sheet.height * 0.45 : total;
}
