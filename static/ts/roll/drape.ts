import { BufferAttribute, BufferGeometry } from 'three';
import type { SheetLayout } from './layout';
import { COLUMNS } from './paper';

/** The cloth is simulated coarsely and drawn as the smooth surface through it. */
const ACROSS = 4;
const ALONG = 3;
export const DRAWN_COLUMNS = (COLUMNS - 1) * ACROSS + 1;
/** Hanging paper is never quite flat. Less than the gap the cloth keeps between two sheets. */
const RIPPLE = 0.0035;
const EDGE_RIPPLE = 0.005;

export const drawnRows = (rows: number): number => (rows - 1) * ALONG + 1;

/** Weights of the four points around a place `t` of the way between the middle two. */
function weights(steps: number): Float32Array {
  const all = new Float32Array(steps * 4);
  for (let step = 0; step < steps; step += 1) {
    const t = step / steps;
    all[step * 4] = (-t + 2 * t * t - t ** 3) / 2;
    all[step * 4 + 1] = (2 - 5 * t * t + 3 * t ** 3) / 2;
    all[step * 4 + 2] = (t + 4 * t * t - 3 * t ** 3) / 2;
    all[step * 4 + 3] = (t ** 3 - t * t) / 2;
  }
  return all;
}

const ACROSS_WEIGHTS = weights(ACROSS);
const ALONG_WEIGHTS = weights(ALONG);

/**
 * Runs a smooth curve through `count` points `stride` apart, writing `steps` for each gap.
 * Past either end the line carries straight on, so flat paper stays flat to its edges.
 */
function curve(
  from: Float32Array, start: number, stride: number, count: number,
  to: Float32Array, into: number, step: number, steps: number, weight: Float32Array
): void {
  for (let axis = 0; axis < 3; axis += 1) {
    const point = (i: number): number => from[start + i * stride + axis]!;
    let before = 2 * point(0) - point(1), a = point(0), b = point(1);
    let write = into + axis;
    for (let gap = 0; gap < count - 1; gap += 1) {
      const after = gap + 2 < count ? point(gap + 2) : 2 * b - a;
      for (let part = 0; part < steps; part += 1) {
        const w = part * 4;
        to[write] = before * weight[w]! + a * weight[w + 1]! + b * weight[w + 2]! + after * weight[w + 3]!;
        write += step;
      }
      before = a;
      a = b;
      b = after;
    }
    to[write] = a;
  }
}

/** A drawn sheet. `uv` is its place on the print, `uv1` its place on the whole strip in sheet widths. */
export function sheetGeometry(simulatedRows: number, layout: SheetLayout): BufferGeometry {
  const rows = drawnRows(simulatedRows);
  const geometry = new BufferGeometry();
  const uv = new Float32Array(rows * DRAWN_COLUMNS * 2);
  const strip = new Float32Array(rows * DRAWN_COLUMNS * 2);
  const faces: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < DRAWN_COLUMNS; column += 1) {
      const i = row * DRAWN_COLUMNS + column;
      uv[i * 2] = column / (DRAWN_COLUMNS - 1);
      uv[i * 2 + 1] = row / (rows - 1);
      strip[i * 2] = uv[i * 2]!;
      strip[i * 2 + 1] = layout.offset + uv[i * 2 + 1]! * layout.height;
      if (row < rows - 1 && column < DRAWN_COLUMNS - 1) {
        faces.push(i, i + 1, i + DRAWN_COLUMNS, i + 1, i + DRAWN_COLUMNS + 1, i + DRAWN_COLUMNS);
      }
    }
  }
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(rows * DRAWN_COLUMNS * 3), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(rows * DRAWN_COLUMNS * 3), 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setAttribute('uv1', new BufferAttribute(strip, 2));
  geometry.setIndex(faces);
  return geometry;
}

let between = new Float32Array(0);

/** Lays the drawn surface over the simulated points. */
export function drape(geometry: BufferGeometry, simulated: Float32Array, layout: SheetLayout): void {
  const rows = simulated.length / 3 / COLUMNS;
  const drawn = drawnRows(rows);
  const position = geometry.getAttribute('position') as BufferAttribute;
  const at = position.array as Float32Array;
  if (between.length < drawn * COLUMNS * 3) between = new Float32Array(drawn * COLUMNS * 3);
  for (let column = 0; column < COLUMNS; column += 1) {
    curve(simulated, column * 3, COLUMNS * 3, rows, between, column * 3, COLUMNS * 3, ALONG, ALONG_WEIGHTS);
  }
  for (let row = 0; row < drawn; row += 1) {
    curve(between, row * COLUMNS * 3, 3, COLUMNS, at, row * DRAWN_COLUMNS * 3, 3, ACROSS, ACROSS_WEIGHTS);
    // By its place on the strip, so that sheets still joined ripple as one.
    const along = layout.offset + (layout.height * row) / (drawn - 1);
    for (let column = 0; column < DRAWN_COLUMNS; column += 1) {
      const i = (row * DRAWN_COLUMNS + column) * 3;
      const hanging = Math.min(1, Math.max(0, -at[i + 1]! / 0.45));
      if (hanging === 0) continue;
      const across = (column / (DRAWN_COLUMNS - 1)) * 2 - 1;
      const swell = Math.sin(along * 4.3 + across * 1.7) + Math.sin(along * 7.9 - across * 2.6 + 1.3) * 0.5;
      const edge = Math.abs(across) ** 5 * Math.sin(along * 11.3 + (across < 0 ? 2.1 : 0));
      at[i + 2] = at[i + 2]! + hanging * (swell * RIPPLE * 0.6 + edge * EDGE_RIPPLE);
    }
  }
  position.needsUpdate = true;
  smooth(geometry);
}

/** Normals from each point's neighbours. */
export function smooth(geometry: BufferGeometry): void {
  const at = geometry.getAttribute('position').array as Float32Array;
  const normal = geometry.getAttribute('normal') as BufferAttribute;
  const out = normal.array as Float32Array;
  const rows = at.length / 3 / DRAWN_COLUMNS;
  for (let row = 0; row < rows; row += 1) {
    const above = Math.min(rows - 1, row + 1) * DRAWN_COLUMNS;
    const below = Math.max(0, row - 1) * DRAWN_COLUMNS;
    for (let column = 0; column < DRAWN_COLUMNS; column += 1) {
      const i = (row * DRAWN_COLUMNS + column) * 3;
      const right = column < DRAWN_COLUMNS - 1 ? i + 3 : i;
      const left = column > 0 ? i - 3 : i;
      const up = (above + column) * 3, down = (below + column) * 3;
      const ax = at[right]! - at[left]!, ay = at[right + 1]! - at[left + 1]!, az = at[right + 2]! - at[left + 2]!;
      const bx = at[up]! - at[down]!, by = at[up + 1]! - at[down + 1]!, bz = at[up + 2]! - at[down + 2]!;
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      out[i] = nx / length;
      out[i + 1] = ny / length;
      out[i + 2] = nz / length;
    }
  }
  normal.needsUpdate = true;
}
