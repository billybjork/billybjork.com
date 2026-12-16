/** Billy tuned every easing here on a 120 Hz screen, so rates are the share of the gap closed per 120 Hz frame. */
const TUNED_FRAME_SECONDS = 1 / 120;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Moves toward `target` at the tuned rate, whatever the time since the last frame. */
export function ease(current: number, target: number, rate: number, deltaSeconds: number): number {
  return current + (target - current) * (1 - Math.pow(1 - rate, deltaSeconds / TUNED_FRAME_SECONDS));
}

/** 0 at the viewport's bottom edge, 1 at its top, for a box's centre; a little overshoot is allowed. */
export function viewportPosition(rect: { top: number; height: number }, viewportHeight: number): number {
  return clamp(1 - (rect.top + rect.height / 2) / viewportHeight, -0.2, 1.2);
}

/** 1 at the viewport's centre, where the cloud reads as a picture, falling to 0 at its edges. */
export function naturalCoherence(position: number, curve: number): number {
  return 1 - Math.pow(Math.min(1, Math.abs((position - 0.5) * 2)), curve);
}

export function wrapFrame(progress: number, frames: number): number {
  const frame = Math.floor(progress) % frames;
  return frame < 0 ? frame + frames : frame;
}
