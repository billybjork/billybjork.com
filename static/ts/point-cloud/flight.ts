import type { Rect } from './thumbnail';
import { lerp, tween } from './tween';

interface Flight {
  placeholder: HTMLElement;
}

/**
 * Takes a card's container out of the page so it can move between the list and
 * the hero, leaving a placeholder that keeps its place. The cloud follows.
 */
export class ContainerFlight {
  private readonly flights = new Map<HTMLElement, Flight>();

  constructor(private readonly onMove: () => void) {}

  isFlying(container: HTMLElement): boolean {
    return this.flights.has(container);
  }

  lift(container: HTMLElement, rect: Rect): void {
    if (!this.flights.has(container)) {
      const placeholder = document.createElement('div');
      placeholder.className = 'pc-thumb-placeholder';
      container.replaceWith(placeholder);
      document.body.appendChild(container);
      container.classList.add('transition-overlay');
      this.flights.set(container, { placeholder });
    }
    this.moveTo(container, rect);
  }

  async fly(container: HTMLElement, from: Rect, target: () => Rect, durationMs: number, signal: AbortSignal): Promise<void> {
    await tween((progress) => {
      const to = target();
      this.moveTo(container, {
        left: lerp(from.left, to.left, progress),
        top: lerp(from.top, to.top, progress),
        width: lerp(from.width, to.width, progress),
        height: lerp(from.height, to.height, progress),
      });
    }, { durationMs, signal });
  }

  land(container: HTMLElement): void {
    const flight = this.flights.get(container);
    if (!flight) return;
    this.flights.delete(container);
    container.getAnimations?.().forEach((animation) => animation.cancel());
    container.classList.remove('transition-overlay');
    container.removeAttribute('style');
    flight.placeholder.replaceWith(container);
    this.onMove();
  }

  /** Where the container sits, or would if it were not flying. */
  homeRect(container: HTMLElement): DOMRect {
    return (this.flights.get(container)?.placeholder ?? container).getBoundingClientRect();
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
