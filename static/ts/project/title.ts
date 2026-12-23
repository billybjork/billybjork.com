let context: CanvasRenderingContext2D | null | undefined;

/** How a run of text set in the site's face measures, in ems. */
export interface Measure {
  width: number;
  ascent: number;
  descent: number;
}

const AT = 100;

export function measure(text: string, weight: number): Measure {
  context ??= document.createElement('canvas').getContext('2d');
  if (!context) return { width: 0, ascent: 0, descent: 0 };
  context.font = `${weight} ${AT}px "Roboto Slab"`;
  const { width, fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText(text);
  return { width: width / AT, ascent: fontBoundingBoxAscent / AT, descent: fontBoundingBoxDescent / AT };
}

export const TITLE_WEIGHT = 600;

/** Keeps a title on one line, however narrow the page: its stylesheet shrinks it by its length. */
export function fitTitle(title: HTMLElement): void {
  const { width } = measure(title.textContent!.trim(), TITLE_WEIGHT);
  if (width === 0) return;
  // A hair over, so that rounding never clips it.
  title.style.setProperty('--ems', (width * 1.004).toFixed(3));
}
