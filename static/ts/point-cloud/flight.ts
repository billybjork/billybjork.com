import type { Rect } from './thumbnail';
import { lerp, tween, type Easing } from './tween';

/** Draws `element`, whose own place is `home`, over `rect` instead. */
function drawOver(element: HTMLElement, home: Rect, rect: Rect): void {
  element.style.transform = `translate(${rect.left - home.left}px, ${rect.top - home.top}px) `
    + `scale(${rect.width / home.width}, ${rect.height / home.height})`;
}

/**
 * Takes a card's container out of the page so it can move between the list and
 * the hero, leaving a placeholder that keeps its place. The cloud follows, and
 * so does a passenger: the hero slot, whose own place is the placeholder's.
 */
export class ContainerFlight {
  private readonly placeholders = new Map<HTMLElement, HTMLElement>();

  constructor(private readonly onMove: () => void) {}

  lift(container: HTMLElement, rect: Rect): void {
    if (!this.placeholders.has(container)) {
      const placeholder = document.createElement('div');
      placeholder.className = 'pc-thumb-placeholder';
      container.replaceWith(placeholder);
      document.body.appendChild(container);
      container.classList.add('transition-overlay');
      this.placeholders.set(container, placeholder);
    }
    this.moveTo(container, rect);
  }

  /** Home from `from`, wherever layout has home by then. */
  async fly(
    container: HTMLElement,
    passenger: HTMLElement,
    from: Rect,
    options: { durationMs: number; signal: AbortSignal; easing: Easing }
  ): Promise<void> {
    drawOver(passenger, this.homeRect(container), from);
    await tween((progress) => {
      const home = this.homeRect(container);
      const rect = {
        left: lerp(from.left, home.left, progress),
        top: lerp(from.top, home.top, progress),
        width: lerp(from.width, home.width, progress),
        height: lerp(from.height, home.height, progress),
      };
      this.moveTo(container, rect);
      drawOver(passenger, home, rect);
    }, options);
    passenger.style.removeProperty('transform');
  }

  land(container: HTMLElement): void {
    const placeholder = this.placeholders.get(container);
    if (!placeholder) return;
    this.placeholders.delete(container);
    container.classList.remove('transition-overlay');
    container.removeAttribute('style');
    placeholder.replaceWith(container);
    this.onMove();
  }

  /** Where the container sits, or would if it were not flying. */
  homeRect(container: HTMLElement): DOMRect {
    return (this.placeholders.get(container) ?? container).getBoundingClientRect();
  }

  private moveTo(container: HTMLElement, rect: Rect): void {
    Object.assign(container.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    this.onMove();
  }
}
