/** Paper meeting paper. Sheets face the viewer, so one lies over another along z and each pair keeps its order. */

/** A sheet's points as contact sees them: x, y, z by row from the bottom, then by column. */
export interface Surface {
  id: number;
  at: Float32Array;
  columns: number;
  /** Rows from here up are on the roll and do not give way. */
  pinned: number;
  /** Rows from here up have gone over the top of the roll. */
  facing: number;
  /** How far along its strip each row is. */
  offset: number;
  spacing: number;
}

const THICKNESS = 0.018;
/** Paper folded back on itself keeps a loop open. */
const FOLD_GAP = 0.06;
const FOLD_ALONG = 0.2;
/** Sheets that start out crossed ease apart rather than jump. */
const MAX_PUSH = 0.02;
/** A newcomer this little behind still goes in front. */
const FRONT_BIAS = 0.06;

/** The quad under a point: its lowest corner, which triangle, and the weights of that triangle's corners. */
interface Hit {
  z: number;
  corners: [number, number, number];
  weights: [number, number, number];
}

interface Box {
  left: number;
  right: number;
  low: number;
  high: number;
}

export class Contacts {
  /** Per overlapping pair, 1 where the first is in front. Kept until they part, so a fast sheet cannot slip through. */
  private readonly sides = new Map<string, 1 | -1>();

  clear(): void {
    this.sides.clear();
  }

  /** Works out which of two sheets is in front, if they have just come to overlap. `over` is the one that prefers to be. */
  meet(over: Surface, under: Surface): void {
    const key = `${over.id}/${under.id}`;
    let sum = 0;
    let count = 0;
    const known = this.sides.has(key);
    const add = (sign: number) => (z: number, hit: Hit): void => {
      sum += sign * (z - hit.z);
      count += 1;
    };
    eachOverlap(over, under, 1, add(1));
    eachOverlap(under, over, -1, add(-1));
    if (count === 0) this.sides.delete(key);
    else if (!known) this.sides.set(key, sum / count > -FRONT_BIAS ? 1 : -1);
  }

  separate(over: Surface, under: Surface): void {
    const side = this.sides.get(`${over.id}/${under.id}`);
    if (!side) return;
    push(over, under, side);
    push(under, over, side === 1 ? -1 : 1);
  }
}

/** Keeps a strip from passing through itself where it folds. */
export function unfold(strip: Surface[]): void {
  const rows = strip.flatMap((sheet) => Array.from({ length: Math.min(sheet.pinned, sheet.facing) }, (_, row) => {
    const from = row * sheet.columns * 3;
    let low = Infinity, high = -Infinity;
    for (let i = from + 1; i < from + sheet.columns * 3; i += 3) {
      low = Math.min(low, sheet.at[i]!);
      high = Math.max(high, sheet.at[i]!);
    }
    return { at: sheet.at, columns: sheet.columns, from, low, high, along: sheet.offset + row * sheet.spacing };
  }));
  rows.forEach((a, i) => {
    for (let j = i + 1; j < rows.length; j += 1) {
      const b = rows[j]!;
      if (Math.abs(a.along - b.along) < FOLD_ALONG || a.low > b.high + FOLD_GAP || b.low > a.high + FOLD_GAP) continue;
      for (let p = a.from; p < a.from + a.columns * 3; p += 3) {
        for (let q = b.from; q < b.from + b.columns * 3; q += 3) {
          const dx = b.at[q]! - a.at[p]!, dy = b.at[q + 1]! - a.at[p + 1]!, dz = b.at[q + 2]! - a.at[p + 2]!;
          const apart = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (apart >= FOLD_GAP || apart < 1e-6) continue;
          const share = Math.min(MAX_PUSH, (FOLD_GAP - apart) / 2) / apart;
          a.at[p] = a.at[p]! - dx * share;
          a.at[p + 1] = a.at[p + 1]! - dy * share;
          a.at[p + 2] = a.at[p + 2]! - dz * share;
          b.at[q] = b.at[q]! + dx * share;
          b.at[q + 1] = b.at[q + 1]! + dy * share;
          b.at[q + 2] = b.at[q + 2]! + dz * share;
        }
      }
    }
  });
}

/** Moves points that are on the wrong side of a surface, and the surface, apart by what each can give. */
function push(points: Surface, surface: Surface, side: 1 | -1): void {
  eachOverlap(points, surface, side, (z, hit, point) => {
    const depth = THICKNESS - side * (z - hit.z);
    if (depth <= 0) return;
    const free = point < points.pinned * points.columns ? 1 : 0;
    const gives = hit.corners.map((corner) => (corner < surface.pinned * surface.columns ? 1 : 0));
    const total = free + hit.weights.reduce((sum, weight, i) => sum + weight * weight * gives[i]!, 0);
    if (total < 1e-6) return;
    const move = (side * Math.min(depth, MAX_PUSH)) / total;
    points.at[point * 3 + 2] = z + move * free;
    hit.corners.forEach((corner, i) => {
      const k = corner * 3 + 2;
      surface.at[k] = surface.at[k]! - move * hit.weights[i]! * gives[i]!;
    });
  });
}

/** Visits each point of one sheet that lies over or under another, with the other's outermost paper on that side. */
export function eachOverlap(points: Surface, surface: Surface, side: 1 | -1, visit: (z: number, hit: Hit, point: number) => void): void {
  const around = bounds(points.at, 0, points.facing * points.columns);
  const strips: (Box & { row: number })[] = [];
  for (let row = 0; row < surface.facing - 1; row += 1) {
    const box = bounds(surface.at, row * surface.columns, (row + 2) * surface.columns);
    if (box.left < around.right && box.right > around.left && box.low < around.high && box.high > around.low) strips.push({ ...box, row });
  }
  if (strips.length === 0) return;
  for (let point = 0; point < points.facing * points.columns; point += 1) {
    const x = points.at[point * 3]!, y = points.at[point * 3 + 1]!;
    let best: Hit | null = null;
    for (const strip of strips) {
      if (x < strip.left || x > strip.right || y < strip.low || y > strip.high) continue;
      for (let column = 0; column < surface.columns - 1; column += 1) {
        const a = strip.row * surface.columns + column;
        const hit = under(surface.at, x, y, a, a + 1, a + surface.columns)
          ?? under(surface.at, x, y, a + 1, a + surface.columns + 1, a + surface.columns);
        if (hit && (!best || side * (hit.z - best.z) > 0)) best = hit;
      }
    }
    if (best) visit(points.at[point * 3 + 2]!, best, point);
  }
}

function under(at: Float32Array, x: number, y: number, a: number, b: number, c: number): Hit | null {
  const ax = at[a * 3]!, ay = at[a * 3 + 1]!;
  const bx = at[b * 3]! - ax, by = at[b * 3 + 1]! - ay;
  const cx = at[c * 3]! - ax, cy = at[c * 3 + 1]! - ay;
  const area = bx * cy - by * cx;
  // Edge on, it covers nothing.
  if (Math.abs(area) < 1e-5) return null;
  const px = x - ax, py = y - ay;
  const v = (px * cy - py * cx) / area;
  if (v < 0 || v > 1) return null;
  const w = (bx * py - by * px) / area;
  if (w < 0 || v + w > 1) return null;
  const u = 1 - v - w;
  return { z: at[a * 3 + 2]! * u + at[b * 3 + 2]! * v + at[c * 3 + 2]! * w, corners: [a, b, c], weights: [u, v, w] };
}

function bounds(at: Float32Array, from: number, to: number): Box {
  let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
  for (let i = from * 3; i < to * 3; i += 3) {
    const x = at[i]!, y = at[i + 1]!;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < low) low = y;
    if (y > high) high = y;
  }
  return { left, right, low, high };
}
