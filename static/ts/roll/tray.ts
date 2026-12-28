import { focusQuietly, hushFocus } from '../core/quiet-focus';
import { watchReducedMotion } from '../core/reduced-motion';
import { settle, swipeToClose } from '../project/swipe-close';
import { between, FlyingCaption, quadOf, textRect, type Piece, type Quad } from './caption';
import type { PageCaption } from './detail';

const SPREAD_MS = 560;
const GATHER_MS = 440;
/** Between one sheet leaving the pile and the next, less when there are many. */
const STAGGER_MS = 28;
const STAGGER_TOTAL_MS = 320;
const LIFT_MS = 520;
const LIFT_EASING = 'cubic-bezier(0.5, 0, 0.15, 1)';
/** The tray's own sheets fade over this long as one of them goes: `.roll-tray-sheets` in the stylesheet. */
const FADE_MS = 300;
const EASING = 'cubic-bezier(0.3, 0.9, 0.25, 1)';

export interface TrayParts {
  dialog: HTMLDialogElement;
  pile: HTMLElement;
  /** Draws the sheet with this index. */
  ticket(index: number): HTMLElement;
  /** The page's title and date, for the ones on a sheet to go to. */
  caption: PageCaption;
  onPick(index: number): void;
}

/** The pile, dealt out over the page, and gathered up again. */
export class Tray {
  private readonly sheets: HTMLElement;
  private readonly close: HTMLElement;
  private gathering: Promise<void> | null = null;
  private reducedMotion = false;
  private scrolled = 0;

  constructor(private readonly parts: TrayParts) {
    const { dialog } = parts;
    this.sheets = dialog.querySelector('.roll-tray-sheets')!;
    this.close = dialog.querySelector('.roll-close')!;
    this.close.addEventListener('click', () => void this.gather());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog || event.target === this.sheets) void this.gather();
    });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      void this.gather();
    });
    swipeToClose({
      area: dialog,
      scroller: () => dialog,
      sheet: () => this.pullable,
      onClose: () => void this.gather(),
    });
    // However it closed, the pile is back where it was.
    dialog.addEventListener('close', () => this.settle());
    watchReducedMotion((reduced) => {
      this.reducedMotion = reduced;
    });
  }

  get open(): boolean {
    return this.parts.dialog.open;
  }

  /** The sheets, for a finger to pull down together, unless they are on their way somewhere. */
  private get pullable(): HTMLElement | null {
    const { dialog } = this.parts;
    const leaving = this.gathering || dialog.classList.contains('is-lifting') || dialog.querySelector('.roll-lifted');
    return this.open && !leaving ? this.sheets : null;
  }

  /** Newest first, which is the top of the pile. */
  spread(torn: number[]): void {
    if (this.open) return;
    this.show(torn);
    this.parts.dialog.scrollTop = 0;
    // Once a sheet has landed, the page's own styles have it.
    this.pileward().forEach(({ button, onPile, buried, delay }) => button.animate([
      { ...onPile, opacity: buried ? 0 : 1 },
      { opacity: 1, offset: 0.15 },
      { transform: 'none', opacity: 1 },
    ], { duration: SPREAD_MS, delay, easing: EASING, fill: 'backwards' }));
  }

  /** One sheet's picture grows to `target`, where its project is about to be, and the rest go. */
  async lift(index: number, target: DOMRect): Promise<void> {
    const { dialog } = this.parts;
    this.scrolled = dialog.scrollTop;
    dialog.classList.add('is-lifting');
    await this.carry(index, target, null, false);
  }

  /** The project has the picture now. */
  leave(): void {
    this.shut();
  }

  /** The way back from `lift`, starting from what the project last showed. */
  async land(torn: number[], index: number, from: DOMRect, still: HTMLCanvasElement | null): Promise<void> {
    const { dialog } = this.parts;
    dialog.classList.add('is-lifting');
    this.show(torn);
    dialog.scrollTop = this.scrolled;
    // Laid out while the rest are hidden, so that they fade in.
    void dialog.offsetWidth;
    dialog.classList.remove('is-lifting');
    await this.carry(index, from, still, true);
  }

  private show(torn: number[]): void {
    const { dialog, pile, ticket, onPick } = this.parts;
    this.sheets.replaceChildren(...[...torn].reverse().map((index, place) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.index = String(index);
      button.style.zIndex = String(torn.length - place);
      button.append(ticket(index));
      button.addEventListener('click', () => {
        if (!this.gathering) onPick(index);
      });
      return button;
    }));
    dialog.showModal();
    focusQuietly(this.close);
    pile.classList.add('is-dealt');
    dialog.classList.add('is-spread');
  }

  /** Moves a sheet's picture between its place among the sheets and `page`, its place on a project's page. */
  private async carry(index: number, page: DOMRect, still: HTMLCanvasElement | null, back: boolean): Promise<void> {
    const image = this.sheets.querySelector<HTMLImageElement>(`[data-index="${index}"] img`);
    if (!image || this.reducedMotion) return;
    const lifted = document.createElement('div');
    lifted.className = 'roll-lifted';
    Object.assign(lifted.style, { left: `${page.x}px`, top: `${page.y}px`, width: `${page.width}px`, height: `${page.height}px` });
    lifted.append(image.cloneNode());
    if (still) {
      lifted.append(still);
      still.animate({ opacity: [1, 0] }, { duration: LIFT_MS * 0.7, fill: 'forwards' });
    }
    const caption = this.liftCaption(image.closest<HTMLElement>('.roll-ticket')!);
    const box = image.getBoundingClientRect();
    const scale = Math.max(image.offsetWidth / page.width, image.offsetHeight / page.height);
    const x = box.x + box.width / 2 - (page.x + page.width / 2);
    const y = box.y + box.height / 2 - (page.y + page.height / 2);
    const across = (page.width - image.offsetWidth / scale) / 2;
    const down = (page.height - image.offsetHeight / scale) / 2;
    const lean = getComputedStyle(image.closest('.roll-ticket')!).rotate;
    const path = [
      { transform: `translate(${x}px, ${y}px) scale(${scale}) rotate(${lean === 'none' ? '0deg' : lean})`, clipPath: `inset(${down}px ${across}px)` },
      { transform: 'none', clipPath: 'inset(0px 0px)' },
    ];
    this.parts.dialog.append(lifted);
    image.style.visibility = 'hidden';
    const move = lifted.animate(back ? path.reverse() : path, { duration: LIFT_MS, easing: LIFT_EASING, fill: 'both' });
    const follow = (): void => {
      const { progress } = move.effect!.getComputedTiming();
      const faded = Math.min(1, Number(move.currentTime ?? 0) / FADE_MS);
      caption.follow(back ? 1 - (progress ?? 1) : progress ?? 1, back ? faded : 1 - faded);
      if (move.playState === 'running') requestAnimationFrame(follow);
    };
    follow();
    await move.finished;
    if (!back) return;
    image.style.visibility = '';
    lifted.remove();
    caption.settle();
  }

  /** Takes the title and date off a ticket. It may break the title where the page does not, so each word flies alone. */
  private liftCaption(ticket: HTMLElement): { follow(part: number, ink: number): void; settle(): void } {
    const { title, date, shift } = this.parts.caption;
    const name = ticket.querySelector<HTMLElement>('.roll-ticket-name')!;
    const when = ticket.querySelector<HTMLElement>('.roll-ticket-date')!;
    const placed = getComputedStyle(ticket);
    const lean = placed.rotate === 'none' ? 0 : parseFloat(placed.rotate) * (Math.PI / 180);
    // Measured upright, then leaned about the ticket's middle.
    Object.assign(ticket.style, { transition: 'none', rotate: '0deg' });
    const box = ticket.getBoundingClientRect();
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const leaned = (rect: DOMRect): Quad => quadOf(rect).map(({ x, y }) => ({
      x: middle.x + (x - middle.x) * Math.cos(lean) - (y - middle.y) * Math.sin(lean),
      y: middle.y + (x - middle.x) * Math.sin(lean) + (y - middle.y) * Math.cos(lean),
    })) as Quad;
    const from: Quad[] = [];
    const pieces: Piece[] = [];
    const add = (on: HTMLElement, like: HTMLElement, text: string, start: number): void => {
      if (!text) return;
      const { x, y, width, height } = textRect(like, start, start + text.length);
      from.push(leaned(textRect(on, start, start + text.length)));
      pieces.push({ text, like, page: new DOMRect(x, y + shift, width, height), ink: getComputedStyle(on).color });
    };
    [...title.textContent!.matchAll(/\S+/g)].forEach(({ 0: word, index }) => add(name, title, word, index));
    add(when, date, date.textContent!, 0);
    ticket.style.rotate = '';
    void ticket.offsetWidth;
    ticket.style.transition = '';
    [name, when].forEach((line) => {
      line.style.visibility = 'hidden';
    });
    const caption = new FlyingCaption(this.parts.dialog, pieces);
    return {
      follow: (part, ink) => {
        caption.place(from.map((quad, i) => between(quad, quadOf(pieces[i]!.page), part)));
        caption.ink(ink);
      },
      settle: () => {
        [name, when].forEach((line) => {
          line.style.visibility = '';
        });
        caption.remove();
      },
    };
  }

  /** Back onto the pile, from wherever the sheets are. */
  gather(): Promise<void> {
    const { dialog } = this.parts;
    if (!this.open || dialog.querySelector('.roll-lifted')) return Promise.resolve();
    if (this.gathering) return this.gathering;
    dialog.classList.remove('is-spread');
    // Pulled down, or springing back from it, they leave from there.
    const { translate } = getComputedStyle(this.sheets);
    this.sheets.getAnimations().forEach((move) => move.cancel());
    this.sheets.style.translate = translate;
    const ways = this.pileward();
    const last = ways.length - 1;
    // From wherever each has got to, the bottom of the pile first.
    const from = ways.map(({ button }) => {
      const { transform, opacity } = getComputedStyle(button);
      return { transform, opacity };
    });
    this.gathering = Promise.all(ways.map(({ button, onPile, buried }, place) => {
      button.getAnimations().forEach((move) => move.cancel());
      return button.animate([
        from[place]!,
        { opacity: 1, offset: 0.85 },
        { ...onPile, opacity: buried ? 0 : 1 },
      ], { duration: GATHER_MS, delay: ways[last - place]!.delay / 2, easing: EASING, fill: 'both' }).finished;
    })).then(() => this.shut(), () => undefined);
    return this.gathering;
  }

  /** The pile is back in the frame the dialog goes: the dialog's own event comes a frame late. */
  private shut(): void {
    const { dialog, pile } = this.parts;
    pile.classList.remove('is-dealt');
    // The browser hands focus back to it.
    hushFocus(pile);
    dialog.close();
  }

  private settle(): void {
    const { dialog, pile } = this.parts;
    pile.classList.remove('is-dealt');
    dialog.classList.remove('is-spread', 'is-lifting');
    dialog.querySelectorAll('.roll-lifted, .roll-caption').forEach((left) => left.remove());
    this.gathering = null;
    settle(this.sheets);
    this.sheets.replaceChildren();
  }

  /** Where each sheet on the page belongs on the pile, as a move from its place on the page. */
  private pileward(): { button: HTMLElement; onPile: { transform: string }; buried: boolean; delay: number }[] {
    const buttons = [...this.sheets.children] as HTMLElement[];
    const stacked = [...this.parts.pile.querySelectorAll<HTMLElement>('.roll-ticket')].reverse();
    if (this.reducedMotion || stacked.length === 0) return [];
    const stagger = Math.min(STAGGER_MS, STAGGER_TOTAL_MS / buttons.length);
    const pileBox = this.parts.pile.getBoundingClientRect();
    const grid = this.sheets.getBoundingClientRect();
    return buttons.map((button, place) => {
      const from = stacked[Math.min(place, stacked.length - 1)]!;
      // Offsets, because a sheet may be on its way already. The pile stands on its bottom edge.
      const x = pileBox.left + from.offsetWidth / 2 - (grid.left + button.offsetLeft + button.offsetWidth / 2);
      const y = pileBox.bottom - from.offsetHeight / 2 - (grid.top + button.offsetTop + button.offsetHeight / 2);
      const scale = from.offsetWidth / button.offsetWidth;
      const lean = `calc(${from.style.getPropertyValue('--lean')} * 0.667)`;
      return {
        button,
        onPile: { transform: `translate(${x}px, ${y}px) scale(${scale}) rotate(${lean})` },
        buried: place >= stacked.length,
        delay: place * stagger,
      };
    });
  }
}
