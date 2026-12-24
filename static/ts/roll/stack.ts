import { matrixOver, type Point, type Quad } from './caption';
import type { Unstacking } from './scene';

const SHOWN = 4;
/** The sheet turns into the stack's own small print of it over this part of its way. */
const FADE_FROM = 0.55;
const FADE_TO = 0.92;

/** A sheet's place on the stack, while it is on its way there. */
export interface Arrival {
  /** Where it will lie, in window pixels. */
  readonly place: Quad;
  /** Its paper is here now, this `part` of the way. */
  follow(paper: Quad, part: number): void;
  land(): void;
}

/** The torn sheets, piled in the corner. */
export class Stack {
  /** Oldest first. A sheet counts from when it is let go. */
  readonly torn: number[] = [];
  private readonly sheets: HTMLElement;

  constructor(
    private readonly page: HTMLElement,
    private readonly pile: HTMLElement,
    private readonly ticket: (index: number) => HTMLElement
  ) {
    this.sheets = pile.querySelector('.roll-pile-sheets')!;
  }

  receive(index: number): Arrival {
    this.torn.push(index);
    this.label();
    const lying = this.ticket(index);
    lying.classList.add('is-coming');
    this.sheets.append(lying);
    const { offsetWidth: width, offsetHeight: height } = lying;
    const flying = this.ticket(index);
    flying.classList.add('is-flying');
    Object.assign(flying.style, { width: `${width}px`, fontSize: getComputedStyle(lying).fontSize, opacity: '0' });
    this.page.append(flying);
    const place = this.placeOf(lying, width, height);
    return {
      place,
      follow: (paper, part) => {
        // From behind there is nothing printed to see.
        const shown = facesViewer(paper) ? Math.min(1, Math.max(0, (part - FADE_FROM) / (FADE_TO - FADE_FROM))) : 0;
        flying.style.opacity = String(shown);
        if (shown > 0) flying.style.transform = matrixOver(width, height, paper);
      },
      land: () => {
        flying.remove();
        lying.classList.remove('is-coming');
        this.bury();
      },
    };
  }

  /** Gets ready to go back on the roll, with the roll's first sheet at the bottom. */
  unstack(): Unstacking {
    const bottom = this.sheets.firstElementChild as HTMLElement;
    const first = this.ticket(0);
    first.style.setProperty('--lean', bottom.style.getPropertyValue('--lean'));
    bottom.replaceWith(first);
    const { length } = this.sheets.children;
    let place = this.placeOf(first, first.offsetWidth, first.offsetHeight);
    return {
      place: () => {
        if (first.isConnected) place = this.placeOf(first, first.offsetWidth, first.offsetHeight);
        return place;
      },
      left: (part) => {
        if (part === 0) {
          if (this.torn.length > 0) this.clear();
          return;
        }
        [...this.sheets.children].slice(Math.ceil(part * length)).forEach((sheet) => sheet.remove());
      },
    };
  }

  private clear(): void {
    this.torn.length = 0;
    this.sheets.replaceChildren();
    this.label();
  }

  private label(): void {
    const { length } = this.torn;
    this.pile.hidden = length === 0;
    this.pile.setAttribute('aria-label', length === 1 ? 'See the sheet you tore off' : `See the ${length} sheets you tore off`);
  }

  /** Only the top few are drawn, not counting any still on its way. */
  private bury(): void {
    const lying = [...this.sheets.children].filter((sheet) => !sheet.classList.contains('is-coming'));
    lying.slice(0, -SHOWN).forEach((sheet) => sheet.remove());
  }

  private placeOf(sheet: HTMLElement, width: number, height: number): Quad {
    const pile = this.pile.getBoundingClientRect();
    const lean = parseFloat(sheet.style.getPropertyValue('--lean')) * (Math.PI / 180);
    const x = pile.left + width / 2, y = pile.bottom - height / 2;
    const corner = (across: number, down: number): Point => ({
      x: x + across * width * Math.cos(lean) - down * height * Math.sin(lean),
      y: y + across * width * Math.sin(lean) + down * height * Math.cos(lean),
    });
    return [corner(-0.5, -0.5), corner(0.5, -0.5), corner(0.5, 0.5), corner(-0.5, 0.5)];
  }
}

function facesViewer([a, b, c, d]: Quad): boolean {
  const turns = [[a, b, c], [b, c, d], [c, d, a], [d, a, b]] as const;
  return turns.every(([p, q, r]) => (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x) > 0);
}
