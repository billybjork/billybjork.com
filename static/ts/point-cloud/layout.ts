import { nextFrame, tween, waitFor } from './tween';

const MAX_OFFSET = 0.5;
/** Touch browsers can move the page once more after their toolbar settles. */
const TOUCH_SETTLE_MS = 120;

export function isTouchDevice(): boolean {
  return navigator.maxTouchPoints > 0;
}

/** Past the stylesheet's smooth scrolling, which would fight a scroll that has to track something. */
function jumpTo(top: number): void {
  window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
}

function topOf(element: Element): number {
  return element.getBoundingClientRect().top - (window.visualViewport?.offsetTop ?? 0);
}

/** Scrolls until `element` sits `desiredTop` from the viewport's top, over the frames layout takes to settle. */
async function holdTopAt(element: Element, desiredTop: number, maxFrames: number, signal: AbortSignal): Promise<void> {
  for (let frame = 0; frame < maxFrames; frame += 1) {
    await nextFrame();
    if (signal.aborted) return;
    const offset = topOf(element) - desiredTop;
    if (Math.abs(offset) > MAX_OFFSET) {
      jumpTo(window.scrollY + offset);
    } else if (frame > 0) {
      return;
    }
  }
}

/** Changes the layout around `element` without it moving on screen. */
export async function keepInPlace(
  element: Element,
  mutate: () => void,
  signal: AbortSignal,
  highestTop = -Infinity
): Promise<void> {
  const top = Math.max(topOf(element), highestTop);
  mutate();
  await holdTopAt(element, top, 10, signal);
}

export async function settleAtTop(element: Element, signal: AbortSignal): Promise<void> {
  await holdTopAt(element, 0, 4, signal);
  if (isTouchDevice()) {
    await waitFor(TOUCH_SETTLE_MS, signal);
    if (!signal.aborted) await holdTopAt(element, 0, 1, signal);
  }
}

export function scrollToTopOf(element: Element, durationMs: number, signal: AbortSignal): Promise<void> {
  const from = window.scrollY;
  const distance = element.getBoundingClientRect().top;
  return tween((progress) => jumpTo(from + distance * progress), { durationMs, signal });
}

const shiftCleanups = new WeakMap<HTMLElement, () => void>();

export function stopShift(element: HTMLElement): void {
  shiftCleanups.get(element)?.();
}

/** Applies a layout change and slides `element` from its old place to its new one. */
export function shiftWith(element: HTMLElement, durationMs: number, mutate: () => void): void {
  stopShift(element);
  if (durationMs <= 0) {
    mutate();
    return;
  }

  const before = element.getBoundingClientRect().top;
  mutate();
  const distance = before - element.getBoundingClientRect().top;
  if (Math.abs(distance) < MAX_OFFSET) return;

  const animation = element.animate(
    [{ transform: `translateY(${distance}px)` }, { transform: 'translateY(0)' }],
    { duration: durationMs, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
  );
  const cleanup = (): void => {
    shiftCleanups.delete(element);
    animation.cancel();
  };
  shiftCleanups.set(element, cleanup);
  animation.finished.then(cleanup, () => {
    // Cancelled by the shift that replaced it.
  });
}
