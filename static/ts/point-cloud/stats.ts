import type { Settings } from './config';
import type { PointCloudScene } from './scene';

const SCROLLING_MS = 120;
const KEEP_FRAMES = 900;
const REFRESH_MS = 500;

function percentile(sorted: number[], share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
}

/** `?stats=1`: how this device is keeping up, readable on the device itself. Only frames during a scroll count. */
export function initStats(scene: PointCloudScene, settings: Settings): void {
  const panel = document.createElement('div');
  panel.className = 'pc-stats';
  const text = document.createElement('pre');
  const ratio = document.createElement('button');
  const clear = document.createElement('button');
  panel.append(text, ratio, clear);
  document.body.append(panel);

  let frames: number[] = [];
  let draws: number[] = [];
  let scrolledAt = -Infinity;
  let last = 0;
  window.addEventListener('scroll', () => { scrolledAt = performance.now(); }, { passive: true });

  const reset = (): void => {
    frames = [];
    draws = [];
    ratio.textContent = `${settings.maxPixelRatio}x`;
    clear.textContent = 'reset';
  };
  ratio.addEventListener('click', () => {
    settings.maxPixelRatio = settings.maxPixelRatio === 3 ? 2 : 3;
    scene.applySettings();
    reset();
  });
  clear.addEventListener('click', reset);
  reset();

  const onFrame = (now: number): void => {
    if (last && now - scrolledAt < SCROLLING_MS) {
      frames = [...frames.slice(1 - KEEP_FRAMES), now - last];
      draws = [...draws.slice(1 - KEEP_FRAMES), scene.status().drawMs];
    }
    last = now;
    requestAnimationFrame(onFrame);
  };
  requestAnimationFrame(onFrame);

  window.setInterval(() => {
    const byLength = [...frames].sort((a, b) => a - b);
    const byDraw = [...draws].sort((a, b) => a - b);
    const typical = percentile(byLength, 0.5);
    const dropped = frames.filter((frame) => frame > typical * 1.6).length;
    const { clouds, points, loaded, uploading, canvas } = scene.status();
    text.textContent = [
      `scroll frames ${frames.length}, late ${dropped}`,
      `ms  p50 ${typical.toFixed(1)}  p95 ${percentile(byLength, 0.95).toFixed(1)}  max ${percentile(byLength, 1).toFixed(0)}`,
      `script ms  p50 ${percentile(byDraw, 0.5).toFixed(1)}  p95 ${percentile(byDraw, 0.95).toFixed(1)}`,
      `clouds ${clouds}/${loaded}  points ${Math.round(points / 1000)}k  up ${uploading}`,
      `canvas ${canvas}`,
    ].join('\n');
  }, REFRESH_MS);
}
