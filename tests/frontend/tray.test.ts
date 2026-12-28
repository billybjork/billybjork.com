import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Tray } from '../../static/ts/roll/tray';

let dialog: HTMLDialogElement;
let sheets: HTMLElement;
let pile: HTMLElement;
let tray: Tray;
/** Ends the sheets' way back to the pile, which jsdom does not animate. */
let arrive: () => void;
const onPick = vi.fn();

beforeEach(() => {
  document.body.innerHTML = `
    <button class="pile"><span class="roll-ticket"></span></button>
    <dialog><button class="roll-close"></button><div class="roll-tray-sheets"></div></dialog>`;
  dialog = document.querySelector('dialog')!;
  sheets = document.querySelector('.roll-tray-sheets')!;
  pile = document.querySelector('.pile')!;
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn() }) as unknown as MediaQueryList);
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event('close'));
  };
  const finished = new Promise<void>((resolve) => { arrive = resolve; });
  Element.prototype.animate = vi.fn(() => ({ finished }) as unknown as Animation);
  Element.prototype.getAnimations = () => [];
  const ticket = (): HTMLElement => {
    const element = document.createElement('span');
    element.className = 'roll-ticket';
    return element;
  };
  const words = document.createElement('span');
  tray = new Tray({ dialog, pile, ticket, caption: { title: words, date: words, shift: 0 }, onPick });
  tray.spread([0, 1]);
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'animate');
  Reflect.deleteProperty(Element.prototype, 'getAnimations');
});

function touch(type: string, y: number): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = { clientX: 100, clientY: y };
  Object.assign(event, { touches: type === 'touchend' ? [] : [point] });
  (sheets.querySelector('.roll-ticket') ?? sheets).dispatchEvent(event);
}

function pull(to: number): void {
  touch('touchstart', 100);
  touch('touchmove', 110);
  touch('touchmove', to);
}

it('goes back to the pile from where a finger lets the sheets go', async () => {
  pull(410);
  expect(sheets.style.translate).toBe('0 300px');
  touch('touchend', 410);
  expect(sheets.style.translate).toContain('300px');
  expect(tray.open).toBe(true);
  arrive();
  await vi.waitFor(() => expect(tray.open).toBe(false));
  expect(sheets.style.translate).toBe('');
  expect(onPick).not.toHaveBeenCalled();
});

it('stays open when the sheets are scrolled down, or already on their way', () => {
  dialog.scrollTop = 40;
  pull(410);
  expect(sheets.style.translate).toBe('');
  dialog.scrollTop = 0;
  dialog.classList.add('is-lifting');
  pull(410);
  touch('touchend', 410);
  expect(sheets.style.translate).toBe('');
  expect(tray.open).toBe(true);
});
