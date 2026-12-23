const SLOP_PIXELS = 8;
/** Let go past this much of the screen, or faster than the flick, and the project closes. */
const FAR_ENOUGH = 0.18;
const FLICK_PIXELS_PER_MS = 0.5;
const FLICK_LEAST_PIXELS = 30;
/** A finger that rests before it lifts is no flick. */
const FLICK_WINDOW_MS = 80;
const SPRING_MS = 280;
const SPRING_EASING = 'cubic-bezier(0.3, 0.9, 0.25, 1)';

export interface Swipe {
  /** Where touches are listened for. */
  area: HTMLElement | Document;
  /** What scrolls the project. */
  scroller(): Element;
  /** The project, if it is open, at rest, and the touch is on it. It follows the finger. */
  sheet(target: Element): HTMLElement | null;
  /** The sheet has moved. */
  onMove?(): void;
  /** Let go to close, with the sheet still where the finger left it: `settle` puts it back. */
  onClose(): void;
}

/** Whether letting go here closes the project. `down` in pixels, `speed` in pixels a millisecond. */
export function closes(down: number, speed: number, viewport: number): boolean {
  if (speed < 0) return false;
  return down >= viewport * FAR_ENOUGH || (down >= FLICK_LEAST_PIXELS && speed >= FLICK_PIXELS_PER_MS);
}

/** Drops whatever a swipe had done to the sheet. */
export function settle(sheet: HTMLElement): void {
  sheet.style.removeProperty('translate');
  sheet.style.removeProperty('--pulled');
  sheet.classList.remove('is-pulled');
}

/** Something under the finger, short of the project itself, that has its own way to go down. */
function scrollsInside(target: Element, sheet: HTMLElement): boolean {
  for (let element: Element | null = target; element && element !== sheet; element = element.parentElement) {
    if (element.scrollTop > 0) return true;
  }
  return false;
}

/** From the top of an open project, a finger pulls it down and lets it go to close it. */
export function swipeToClose({ area, scroller, sheet: find, onMove, onClose }: Swipe, signal?: AbortSignal): void {
  let drag: { sheet: HTMLElement; x: number; y: number; began: boolean; trail: { y: number; at: number }[] } | null = null;

  const place = (sheet: HTMLElement, down: number): void => {
    sheet.classList.add('is-pulled');
    sheet.style.translate = `0 ${down}px`;
    sheet.style.setProperty('--pulled', String(Math.min(1, down / (window.innerHeight * FAR_ENOUGH * 2))));
    onMove?.();
  };

  const springBack = (sheet: HTMLElement): void => {
    const from = getComputedStyle(sheet).translate;
    settle(sheet);
    sheet.animate?.({ translate: [from, '0 0'] }, { duration: SPRING_MS, easing: SPRING_EASING });
    onMove?.();
  };

  const giveUp = (): void => {
    if (drag?.began) springBack(drag.sheet);
    drag = null;
  };

  const onStart = (event: TouchEvent): void => {
    if (event.touches.length !== 1) return giveUp();
    const { target } = event;
    const touch = event.touches[0]!;
    if (!(target instanceof Element) || scroller().scrollTop > 0 || (window.visualViewport?.scale ?? 1) > 1.01) return;
    const sheet = find(target);
    if (!sheet || scrollsInside(target, sheet)) return;
    drag = { sheet, x: touch.clientX, y: touch.clientY, began: false, trail: [{ y: touch.clientY, at: event.timeStamp }] };
  };

  const onTouchMove = (event: TouchEvent): void => {
    if (!drag) return;
    const touch = event.touches[0]!;
    const down = touch.clientY - drag.y;
    if (!drag.began) {
      const across = Math.abs(touch.clientX - drag.x);
      if (across > Math.abs(down)) {
        if (across > SLOP_PIXELS) drag = null;
        return;
      }
      const { scrollHeight, clientHeight } = scroller();
      // The browser takes the touch for scrolling at the first move it is let have. One that fits has nowhere to go.
      if (event.cancelable && (down > 0 || (down < 0 && scrollHeight <= clientHeight))) event.preventDefault();
      if (down < -SLOP_PIXELS) drag = null;
      if (down < SLOP_PIXELS || !drag) return;
      drag.began = true;
      // The sheet starts from under the finger, without jumping the slop.
      drag.y = touch.clientY;
    }
    if (event.cancelable) event.preventDefault();
    drag.trail.push({ y: touch.clientY, at: event.timeStamp });
    place(drag.sheet, Math.max(0, touch.clientY - drag.y));
  };

  const onEnd = (event: TouchEvent): void => {
    if (!drag?.began) {
      drag = null;
      return;
    }
    const { sheet, y, trail } = drag;
    const recent = trail.filter(({ at }) => event.timeStamp - at <= FLICK_WINDOW_MS);
    const last = trail[trail.length - 1]!;
    const first = recent[0] ?? last;
    const speed = (last.y - first.y) / Math.max(1, event.timeStamp - first.at);
    drag = null;
    if (closes(last.y - y, speed, window.innerHeight)) onClose();
    else springBack(sheet);
  };

  // `Document` and `HTMLElement` share these events, but not a type for them.
  const target = area as HTMLElement;
  target.addEventListener('touchstart', onStart, { passive: true, signal });
  target.addEventListener('touchmove', onTouchMove, { passive: false, signal });
  target.addEventListener('touchend', onEnd, { signal });
  target.addEventListener('touchcancel', giveUp, { signal });
}
