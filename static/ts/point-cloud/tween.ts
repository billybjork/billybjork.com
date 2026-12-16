export type Easing = 'out' | 'inOut';

const EASINGS: Record<Easing, (t: number) => number> = {
  out: (t) => 1 - Math.pow(1 - t, 3),
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
};

interface TweenOptions {
  durationMs: number;
  signal: AbortSignal;
  easing?: Easing;
}

/** Calls `apply` with eased progress every frame, ending on exactly 1. Resolves when done, or early on abort. */
export function tween(apply: (progress: number) => void, { durationMs, signal, easing = 'out' }: TweenOptions): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  if (durationMs <= 0) {
    apply(1);
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const start = performance.now();
    const step = (): void => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const t = Math.min(1, (performance.now() - start) / durationMs);
      apply(t < 1 ? EASINGS[easing](t) : 1);
      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        resolve();
      }
    };
    requestAnimationFrame(step);
  });
}

export function waitFor(durationMs: number, signal: AbortSignal): Promise<void> {
  return tween(() => {}, { durationMs, signal });
}

export function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}
