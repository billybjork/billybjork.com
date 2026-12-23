export interface Point {
  x: number;
  y: number;
}

/** Corners on screen: top left, top right, bottom right, bottom left. */
export type Quad = [Point, Point, Point, Point];

/** Some of the caption, in the page's own type. `from` is where it is off the page. */
export interface Piece {
  text: string;
  /** The page's element it comes to rest in. */
  like: HTMLElement;
  page: DOMRect;
  ink: string;
}

export function quadOf({ x, y, width, height }: DOMRect): Quad {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }];
}

/** Where `text` is in an element's first line of text, or all of it. */
export function textRect(element: HTMLElement, start = 0, end = element.textContent!.length): DOMRect {
  const range = document.createRange();
  const text = element.firstChild!;
  range.setStart(text, start);
  range.setEnd(text, end);
  return range.getBoundingClientRect();
}

/** A CSS transform that lays a box of this size, from its top left, over a quad. */
export function matrixOver(width: number, height: number, [a, b, c, d]: Quad): string {
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y;
  const area = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / area;
  const h = (dx1 * dy3 - dx3 * dy1) / area;
  const m = [
    (b.x - a.x + g * b.x) / width, (b.y - a.y + g * b.y) / width, 0, g / width,
    (d.x - a.x + h * d.x) / height, (d.y - a.y + h * d.y) / height, 0, h / height,
    0, 0, 1, 0,
    a.x, a.y, 0, 1,
  ];
  return `matrix3d(${m.map((value) => value.toFixed(8)).join(',')})`;
}

export function between(from: Quad, to: Quad, part: number): Quad {
  return from.map(({ x, y }, i) => ({ x: x + (to[i]!.x - x) * part, y: y + (to[i]!.y - y) * part })) as Quad;
}

export interface Edge {
  from: Point;
  to: Point;
}

/** How far down the screen an edge is at `x`, carried straight on past its ends. */
function edgeAt({ from, to }: Edge, x: number): number {
  return from.y + ((to.y - from.y) * (x - from.x)) / (to.x - from.x || 1);
}

/**
 * A line of type this `part` of the way from the roll to the page. The paper grows and is trimmed on
 * the way, but the line goes straight from the one size to the other, keeping its place under the
 * picture, whose lower edge is `now`.
 */
export function underPicture(onRoll: Quad, page: Quad, part: number, edge: Record<'onRoll' | 'now' | 'page', Edge>): Quad {
  const start = onRoll[0], end = page[0];
  const x = start.x + (end.x - start.x) * part;
  const gapOnRoll = start.y - edgeAt(edge.onRoll, start.x);
  const gapOnPage = end.y - edgeAt(edge.page, end.x);
  const y = edgeAt(edge.now, x) + gapOnRoll + (gapOnPage - gapOnRoll) * part;
  return between(onRoll, page, part).map((corner, _, [first]) => ({
    x: x + corner.x - first!.x,
    y: y + corner.y - first!.y,
  })) as Quad;
}

/**
 * The one title and date there are while a project opens or closes. Set twice in the same place: in the
 * page's colour, and over that in ink, which only shows where there is paper behind it.
 */
export class FlyingCaption {
  private readonly root = document.createElement('div');
  private readonly inked = document.createElement('div');
  private readonly spans: HTMLElement[][];

  constructor(host: HTMLElement, private readonly pieces: Piece[]) {
    this.root.className = 'roll-caption';
    this.root.setAttribute('aria-hidden', 'true');
    const lit = document.createElement('div');
    this.spans = [lit, this.inked].map((layer) => {
      layer.className = 'roll-caption-layer';
      const spans = pieces.map(({ text, like, page, ink }) => {
        const { fontSize, fontWeight, color } = getComputedStyle(like);
        const span = document.createElement('span');
        span.textContent = text;
        Object.assign(span.style, { fontSize, fontWeight, lineHeight: `${page.height}px`, color: layer === lit ? color : ink });
        layer.append(span);
        return span;
      });
      return spans;
    });
    this.root.append(lit, this.inked);
    host.append(this.root);
  }

  /** Puts each piece over its own quad. */
  place(quads: Quad[]): void {
    this.pieces.forEach(({ text, page }, i) => {
      if (!text) return;
      const transform = matrixOver(page.width, page.height, quads[i]!);
      this.spans.forEach((layer) => {
        layer[i]!.style.transform = transform;
      });
    });
  }

  /** Where the paper is, as its outline on screen. */
  paper(outline: Point[]): void {
    this.inked.style.clipPath = `polygon(${outline.map(({ x, y }) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})`;
  }

  /** For paper that fades where it is, rather than being trimmed away. */
  ink(shown: number): void {
    this.inked.style.opacity = String(shown);
  }

  remove(): void {
    this.root.remove();
  }
}
