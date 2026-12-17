const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Calls back with the preference now and whenever it changes. */
export function watchReducedMotion(onChange: (reduced: boolean) => void): void {
  const media = window.matchMedia(REDUCED_MOTION);
  onChange(media.matches);
  media.addEventListener('change', () => onChange(media.matches));
}
