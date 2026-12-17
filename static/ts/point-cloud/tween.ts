export type Easing = 'out' | 'inOut' | 'glide';

const EASINGS: Record<Easing, (t: number) => number> = {
  out: (t) => 1 - Math.pow(1 - t, 3),
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  /** Leaves softly and quickly, and settles slowly. */
  glide: (t) => 1 - Math.pow(1 - Math.pow(t, 1.4), 3),
};

interface TweenOptions {
  durationMs: number;
  signal: AbortSignal;
  easing?: Easing;
}

/** A frame later than this makes motion wait for it: a pause of a few frames shows far less than a jump. */
const MAX_STEP_MS = 34;

const running = new Set<() => void>();
let requested = false;
let lastStep = -1;

function requestStep(): void {
  if (requested) return;
  requested = true;
  requestAnimationFrame((now) => {
    requested = false;
    stepTweens(now);
  });
}

/**
 * Moves every tween on, once per frame: whoever draws calls this first with the
 * frame's timestamp, so that what it draws is where everything is in this frame.
 */
export function stepTweens(now: number): void {
  if (now !== lastStep) {
    lastStep = now;
    [...running].forEach((step) => step());
  }
  if (running.size > 0) requestStep();
}

/** Calls `apply` with eased progress every frame, ending on exactly 1. Resolves when done, or early on abort. */
export function tween(apply: (progress: number) => void, { durationMs, signal, easing = 'out' }: TweenOptions): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  if (durationMs <= 0) {
    apply(1);
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let elapsed = 0;
    let last = performance.now();
    const finish = (): void => {
      running.delete(step);
      resolve();
    };
    const step = (): void => {
      if (signal.aborted) {
        finish();
        return;
      }
      const now = performance.now();
      elapsed += Math.min(now - last, MAX_STEP_MS);
      last = now;
      const t = Math.min(1, elapsed / durationMs);
      apply(t < 1 ? EASINGS[easing](t) : 1);
      if (t >= 1) finish();
    };
    running.add(step);
    requestStep();
  });
}

export function waitFor(durationMs: number, signal: AbortSignal): Promise<void> {
  return tween(() => {}, { durationMs, signal });
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}
