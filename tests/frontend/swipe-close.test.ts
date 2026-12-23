import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closes, swipeToClose } from '../../static/ts/project/swipe-close';

describe('letting go of a pulled project', () => {
  it.each([
    ['a long, slow pull', 200, 0.1, true],
    ['a short flick', 60, 0.9, true],
    ['a short, slow pull', 60, 0.1, false],
    ['a twitch', 12, 2, false],
    ['a long pull on its way back up', 200, -0.4, false],
  ])('%s', (_name, down, speed, closed) => {
    expect(closes(down, speed, 714)).toBe(closed);
  });
});

describe('pulling a project down', () => {
  let sheet: HTMLElement;
  let scroller: { scrollTop: number; scrollHeight: number; clientHeight: number };
  const onClose = vi.fn();
  let listeners: AbortController;

  beforeEach(() => {
    document.body.innerHTML = '<div id="sheet"><p>Words</p></div>';
    sheet = document.querySelector('#sheet')!;
    scroller = { scrollTop: 0, scrollHeight: 700, clientHeight: 700 };
    onClose.mockClear();
    listeners = new AbortController();
    swipeToClose({ area: document, scroller: () => scroller as Element, sheet: () => sheet, onClose }, listeners.signal);
  });
  afterEach(() => listeners.abort());

  function touch(type: string, x: number, y: number, fingers = 1): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const point = { clientX: x, clientY: y };
    Object.assign(event, { touches: type === 'touchend' ? [] : Array(fingers).fill(point), changedTouches: [point] });
    sheet.querySelector('p')!.dispatchEvent(event);
    return event;
  }

  it('moves with the finger, and closes from where it was let go', () => {
    touch('touchstart', 100, 100);
    expect(touch('touchmove', 102, 110).defaultPrevented).toBe(true);
    touch('touchmove', 104, 410);
    expect(sheet.style.translate).toBe('0 300px');
    touch('touchend', 104, 410);
    expect(onClose).toHaveBeenCalledOnce();
    expect(sheet.style.translate).toBe('0 300px');
  });

  it('leaves a pull across, a second finger and a page scrolled down alone', () => {
    touch('touchstart', 100, 100);
    expect(touch('touchmove', 130, 105).defaultPrevented).toBe(false);
    touch('touchmove', 130, 400);
    touch('touchstart', 100, 100, 2);
    touch('touchmove', 100, 400, 2);
    scroller.scrollTop = 40;
    touch('touchstart', 100, 100);
    touch('touchmove', 100, 400);
    expect(sheet.style.translate).toBe('');
    touch('touchend', 100, 400);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('holds a project that fits still, and lets a longer one scroll', () => {
    touch('touchstart', 100, 300);
    expect(touch('touchmove', 100, 280).defaultPrevented).toBe(true);
    scroller.scrollHeight = 2000;
    touch('touchstart', 100, 300);
    expect(touch('touchmove', 100, 280).defaultPrevented).toBe(false);
  });
});
