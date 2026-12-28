import { separate, unfold, type Surface } from './contact';
import type { SheetLayout } from './layout';

export const COLUMNS = 9;
const ROW_SPACING = 0.05;
export const STEP_SECONDS = 1 / 120;
const ITERATIONS = 14;
const ITERATIONS_PER_CONTACT = 5;
/** Paper no point of which moves further than this in a step, for this many steps, hangs still. Far less than a pixel. */
const STILL_MOVE = 2e-5;
const STILL_STEPS = 24;
/** A sheet is about a hand wide, for which this is slow: at its real pace paper is gone before it is seen to fall. */
const GRAVITY = 40;
/** Air holds a sheet back face on and lets it slip by edge on, which is what makes loose paper swing as it falls. */
const DRAG_FACE_ON = 0.05;
const DRAG_EDGE_ON = 0.004;
const MAX_MOVE_PER_STEP = 0.12;
/** Each turn lies this much further in per radian, so the outer layer covers the one below it. */
export const SPIRAL = 0.003;
/** Past this angle paper on the roll is out of sight. */
export const WOUND_OUT_OF_SIGHT = 3.8;
/** Deep enough to be inside the roll, which is blank. */
const BURIED = 0.03;
/** A rip runs on by itself this fast, and faster the harder the hand pulls. */
const RIP_COLUMNS_PER_SECOND = 40;
const RIP_COLUMNS_PER_PULL = 500;
const RIP_FASTEST = 130;
/** Paper springs back from a bend: hardest from a sharp one, over a row or two, and less from a long sweep. Spans, and how hard. */
const BEND_ALONG = [[1, 0.32], [3, 0.1]] as const;
const BEND_ACROSS = [[1, 0.35], [2, 0.25], [4, 0.2]] as const;
/** What it keeps of the roll's curl, as a curvature. */
const CURL = 0.7;
const GRAB_REACH = 0.16;
/** Paper in the hand does not swing round behind what hangs, which it would have to come back through. It is brought forward this fast. */
const FORWARD = 0.05;

export interface Sheet {
  index: number;
  layout: SheetLayout;
  rows: number;
  /** x, y, z by row from the bottom, then by column. */
  at: Float32Array;
  before: Float32Array;
  live: boolean;
  /** `leaving` is let go: it flutters by itself, and is drawn on its way to the stack. */
  state: 'attached' | 'loose' | 'leaving' | 'gone';
  /** Which tear took it: sheets torn together are one strip. 0 is the roll's own. */
  strip: number;
}

export interface Grab {
  sheet: number;
  row: number;
  column: number;
  x: number;
  y: number;
  z: number;
}

interface Rip {
  sheet: number;
  fromLeft: boolean;
  columns: number;
}

/**
 * The strip as cloth. The roll's axis is x at the origin, paper comes over the
 * top and leaves at the front, z = radius, hanging toward -y.
 */
export class Paper {
  readonly sheets: Sheet[];
  /** The lowest sheet still attached. */
  first = 0;
  grab: Grab | null = null;
  /** How far down hanging paper is worth simulating. */
  floor = -3;
  private rip: Rip | null = null;
  private tears = 0;
  private stillFor = 0;

  constructor(layouts: SheetLayout[], private readonly onTorn: (sheets: number[]) => void) {
    this.sheets = layouts.map((layout, index) => {
      const rows = Math.max(6, Math.round(layout.height / ROW_SPACING)) + 1;
      const size = rows * COLUMNS * 3;
      return { index, layout, rows, at: new Float32Array(size), before: new Float32Array(size), live: false, state: 'attached', strip: 0 };
    });
  }

  get ripping(): boolean {
    return this.rip !== null;
  }

  /** It has come to rest, and stays so until something moves it. */
  get still(): boolean {
    return this.rip === null && this.stillFor >= STILL_STEPS;
  }

  /** Tears this sheet, and what hangs from it, off at the perforation above it. */
  tear(sheet: number, fromLeft: boolean): void {
    if (!this.rip && this.sheets[sheet]?.state === 'attached') this.rip = { sheet, fromLeft, columns: 0 };
  }

  /** Lets a torn sheet go. False if it is already out of sight. */
  letGo(sheet: number): boolean {
    const { state, live } = this.sheets[sheet]!;
    if (state !== 'loose' || !live) return false;
    this.sheets[sheet]!.state = 'leaving';
    return true;
  }

  remove(sheet: number): void {
    Object.assign(this.sheets[sheet]!, { state: 'gone', live: false });
  }

  /** How fast a sheet's middle is moving, by the second. */
  speedOf({ at, before }: Sheet): [number, number, number] {
    const sum: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < at.length; i += 1) sum[i % 3]! += at[i]! - before[i]!;
    return sum.map((moved) => moved / (at.length / 3) / STEP_SECONDS) as [number, number, number];
  }

  reset(): void {
    this.sheets.forEach((sheet) => {
      sheet.state = 'attached';
      sheet.live = false;
      sheet.strip = 0;
    });
    this.first = 0;
    this.grab = null;
    this.rip = null;
    this.stillFor = 0;
  }

  step(fed: number, radius: number): void {
    this.wake(fed, radius);
    const live = this.sheets.filter((sheet) => sheet.live).reverse();
    live.forEach((sheet) => this.move(sheet, fed, radius));
    const surfaces = live.map((sheet) => this.surface(sheet, fed, radius));
    const meetings = this.meetings(live, surfaces);
    const strips = [...new Set(live.map(({ strip }) => strip))].map((strip) => surfaces.filter((_, i) => live[i]!.strip === strip));
    const part = (): void => meetings.forEach(([over, under]) => separate(over, under));
    for (let i = 0; i < ITERATIONS; i += 1) {
      this.pull(fed);
      live.forEach((sheet) => {
        const pinned = this.pinnedFrom(sheet, fed);
        this.stiffen(sheet, pinned);
        this.join(sheet, fed);
        this.hold(sheet, pinned);
      });
      if (i % ITERATIONS_PER_CONTACT === ITERATIONS_PER_CONTACT - 1) part();
    }
    strips.forEach(unfold);
    live.forEach((sheet) => this.confine(sheet, fed, radius));
    part();
    this.stillFor = live.every(isStill) ? this.stillFor + 1 : 0;
    this.advanceRip();
  }

  private surface(sheet: Sheet, fed: number, radius: number): Surface {
    const { offset, height } = sheet.layout;
    const spacing = height / (sheet.rows - 1);
    const overTheTop = Math.ceil((fed + radius * (Math.PI / 2) - offset) / spacing);
    return {
      at: sheet.at,
      columns: COLUMNS,
      pinned: this.pinnedFrom(sheet, fed),
      facing: sheet.state === 'attached' ? Math.max(0, Math.min(sheet.rows, overTheTop)) : sheet.rows,
      offset,
      spacing,
    };
  }

  /** Every two sheets of different strips, the later torn first: it was pulled off toward the viewer. */
  private meetings(live: Sheet[], surfaces: Surface[]): [Surface, Surface][] {
    return live.flatMap((over, i) => live.flatMap((under, j): [Surface, Surface][] => (
      over.strip > under.strip && over.state !== 'leaving' && under.state !== 'leaving' ? [[surfaces[i]!, surfaces[j]!]] : []
    )));
  }

  /** Rows from here up are on the roll and go where it goes. */
  private pinnedFrom(sheet: Sheet, fed: number): number {
    if (sheet.state !== 'attached') return sheet.rows;
    const spacing = sheet.layout.height / (sheet.rows - 1);
    return Math.max(0, Math.ceil((fed - sheet.layout.offset) / spacing - 1e-4));
  }

  private wake(fed: number, radius: number): void {
    this.sheets.forEach((sheet) => {
      if (sheet.state === 'gone' || sheet.state === 'leaving') return;
      if (sheet.state === 'loose') {
        let top = -Infinity;
        for (let i = 1; i < sheet.at.length; i += 3) top = Math.max(top, sheet.at[i]!);
        if (top < this.floor) {
          sheet.state = 'gone';
          sheet.live = false;
        }
        return;
      }
      const { offset, height } = sheet.layout;
      const wanted = offset - fed < WOUND_OUT_OF_SIGHT * radius && offset + height - fed > this.floor;
      if (wanted && !sheet.live) this.lay(sheet, fed, radius);
      sheet.live = wanted;
    });
  }

  private lay(sheet: Sheet, fed: number, radius: number): void {
    for (let row = 0; row < sheet.rows; row += 1) this.place(sheet, row, fed, radius);
    sheet.before.set(sheet.at);
  }

  private place(sheet: Sheet, row: number, fed: number, radius: number): void {
    placeOnRoll(sheet.at, row, sheet.layout.offset + (sheet.layout.height * row) / (sheet.rows - 1) - fed, radius);
  }

  private move(sheet: Sheet, fed: number, radius: number): void {
    const { at, before, rows } = sheet;
    const pinned = this.pinnedFrom(sheet, fed);
    for (let row = 0; row < rows; row += 1) {
      if (row >= pinned) {
        const from = row * COLUMNS * 3;
        before.set(at.subarray(from, from + COLUMNS * 3), from);
        this.place(sheet, row, fed, radius);
        continue;
      }
      const above = Math.min(rows - 1, row + 1) * COLUMNS;
      const below = Math.max(0, row - 1) * COLUMNS;
      for (let column = 0; column < COLUMNS; column += 1) {
        const i = (row * COLUMNS + column) * 3;
        const right = (row * COLUMNS + Math.min(COLUMNS - 1, column + 1)) * 3;
        const left = (row * COLUMNS + Math.max(0, column - 1)) * 3;
        const up = (above + column) * 3;
        const down = (below + column) * 3;
        const ax = at[right]! - at[left]!, ay = at[right + 1]! - at[left + 1]!, az = at[right + 2]! - at[left + 2]!;
        const bx = at[up]! - at[down]!, by = at[up + 1]! - at[down + 1]!, bz = at[up + 2]! - at[down + 2]!;
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const length = Math.hypot(nx, ny, nz) || 1;
        nx /= length; ny /= length; nz /= length;

        let vx = at[i]! - before[i]!, vy = at[i + 1]! - before[i + 1]!, vz = at[i + 2]! - before[i + 2]!;
        const faceOn = (vx * nx + vy * ny + vz * nz) * (DRAG_FACE_ON - DRAG_EDGE_ON);
        const keep = 1 - DRAG_EDGE_ON;
        vx = vx * keep - nx * faceOn;
        vy = vy * keep - ny * faceOn;
        vz = vz * keep - nz * faceOn;
        const speed = Math.hypot(vx, vy, vz);
        const limit = speed > MAX_MOVE_PER_STEP ? MAX_MOVE_PER_STEP / speed : 1;
        before[i] = at[i]!;
        before[i + 1] = at[i + 1]!;
        before[i + 2] = at[i + 2]!;
        at[i] = at[i]! + vx * limit;
        at[i + 1] = at[i + 1]! + vy * limit - GRAVITY * STEP_SECONDS * STEP_SECONDS;
        at[i + 2] = at[i + 2]! + vz * limit;
      }
    }
  }

  /** Keeps a sheet's stiffness: it bends, but springs back to the curl the roll gave it. */
  private stiffen(sheet: Sheet, pinned: number): void {
    const { at, rows } = sheet;
    const high = sheet.layout.height / (rows - 1);
    for (let row = Math.min(rows, pinned) - 1; row >= 0; row -= 1) {
      const from = row * COLUMNS;
      for (const [span, stiffness] of BEND_ACROSS) {
        for (let column = span; column < COLUMNS - span; column += span) {
          straighten(at, from + column - span, from + column, from + column + span, 1, 1, stiffness, 0, 0, 0);
        }
      }
    }
    for (let row = Math.min(rows - 2, pinned); row > 0; row -= 1) {
      const from = row * COLUMNS;
      for (const [span, stiffness] of BEND_ALONG) {
        if (row < span || row + span >= rows || row - span >= pinned) continue;
        const middle = from + (COLUMNS - 1) / 2;
        const left = from * 3, right = (from + COLUMNS - 1) * 3, up = (middle + COLUMNS * span) * 3, down = (middle - COLUMNS * span) * 3;
        const ax = at[right]! - at[left]!, ay = at[right + 1]! - at[left + 1]!, az = at[right + 2]! - at[left + 2]!;
        const bx = at[up]! - at[down]!, by = at[up + 1]! - at[down + 1]!, bz = at[up + 2]! - at[down + 2]!;
        const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const bow = (CURL * (span * high) ** 2) / 2 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        for (let column = 0; column < COLUMNS; column += 1) {
          const i = from + column;
          straighten(
            at, i - COLUMNS * span, i, i + COLUMNS * span, row < pinned ? 1 : 0, row + span < pinned ? 1 : 0,
            stiffness, nx * bow, ny * bow, nz * bow
          );
        }
      }
    }
  }

  /** Keeps a sheet its size. Works down from the roll, which settles a hanging strip fastest. */
  private hold(sheet: Sheet, pinned: number): void {
    const { at, rows } = sheet;
    const high = sheet.layout.height / (rows - 1);
    const wide = 1 / (COLUMNS - 1);
    const across = Math.hypot(high, wide);
    for (let row = rows - 1; row >= 0; row -= 1) {
      const free = row < pinned;
      const from = row * COLUMNS;
      if (free) {
        for (let column = 0; column < COLUMNS - 1; column += 1) link(at, from + column, from + column + 1, wide, 0.5, 0.5);
      }
      if (row === 0) break;
      if (row - 1 >= pinned) continue;
      const upper = free ? 0.5 : 0;
      const lower = free ? 0.5 : 1;
      for (let column = 0; column < COLUMNS; column += 1) {
        link(at, from + column, from + column - COLUMNS, high, upper, lower);
        if (column > 0) link(at, from + column, from + column - COLUMNS - 1, across, upper, lower);
        if (column < COLUMNS - 1) link(at, from + column, from + column - COLUMNS + 1, across, upper, lower);
      }
    }
  }

  /** The perforation: this sheet's top edge is the bottom edge of the one above, where it has not torn. */
  private join(sheet: Sheet, fed: number): void {
    const above = this.sheets[sheet.index + 1];
    const last = above === undefined;
    if (!last && (!above.live || above.state !== sheet.state)) return;
    if (last && sheet.state !== 'attached') return;
    if (last || this.pinnedFrom(above, fed) === 0) return;
    const top = (sheet.rows - 1) * COLUMNS;
    for (let column = 0; column < COLUMNS; column += 1) {
      if (this.isRipped(sheet.index, column)) continue;
      const a = (top + column) * 3;
      const b = column * 3;
      for (let axis = 0; axis < 3; axis += 1) {
        const middle = (sheet.at[a + axis]! + above.at[b + axis]!) / 2;
        sheet.at[a + axis] = middle;
        above.at[b + axis] = middle;
      }
    }
  }

  private isRipped(sheet: number, column: number): boolean {
    const { rip } = this;
    if (!rip || rip.sheet !== sheet) return false;
    return (rip.fromLeft ? column : COLUMNS - 1 - column) < rip.columns;
  }

  private pull(fed: number): void {
    const { grab } = this;
    const sheet = grab && this.sheets[grab.sheet];
    if (!sheet?.live) return;
    const pinned = this.pinnedFrom(sheet, fed);
    if (grab!.row >= pinned) return;
    const { at } = sheet;
    const held = (grab!.row * COLUMNS + grab!.column) * 3;
    const dx = grab!.x - at[held]!, dy = grab!.y - at[held + 1]!, dz = grab!.z - at[held + 2]!;
    const high = sheet.layout.height / (sheet.rows - 1);
    for (let row = Math.max(0, grab!.row - 3); row <= Math.min(pinned - 1, grab!.row + 3); row += 1) {
      for (let column = 0; column < COLUMNS; column += 1) {
        const away = Math.hypot((row - grab!.row) * high, (column - grab!.column) / (COLUMNS - 1));
        const share = Math.max(0, 1 - away / GRAB_REACH) * 0.5;
        if (share === 0) continue;
        const i = (row * COLUMNS + column) * 3;
        at[i] = at[i]! + dx * share;
        at[i + 1] = at[i + 1]! + dy * share;
        at[i + 2] = at[i + 2]! + dz * share;
      }
    }
  }

  private confine(sheet: Sheet, fed: number, radius: number): void {
    const { at } = sheet;
    const pinned = this.pinnedFrom(sheet, fed);
    const spacing = sheet.layout.height / (sheet.rows - 1);
    const anchored = sheet.state === 'attached' && !(this.rip && sheet.index <= this.rip.sheet);
    for (let row = 0; row < pinned; row += 1) {
      const reach = (fed - sheet.layout.offset - spacing * row) * 1.003;
      for (let column = 0; column < COLUMNS; column += 1) {
        const i = (row * COLUMNS + column) * 3;
        // However hard it is pulled, paper reaches no further from the roll than its own length.
        if (anchored) {
          const homeX = column / (COLUMNS - 1) - 0.5;
          const dx = at[i]! - homeX, dy = at[i + 1]!, dz = at[i + 2]! - radius;
          const away = Math.hypot(dx, dy, dz);
          if (away > reach) {
            const scale = reach / away;
            at[i] = homeX + dx * scale;
            at[i + 1] = dy * scale;
            at[i + 2] = radius + dz * scale;
          }
        }
        if (sheet.state === 'loose' && at[i + 2]! < radius) at[i + 2] = Math.min(radius, at[i + 2]! + FORWARD);
        const y = at[i + 1]!, z = at[i + 2]!;
        const out = Math.hypot(y, z);
        if (out < radius && Math.abs(at[i]!) < 0.55 && out > 1e-4) {
          at[i + 1] = (y / out) * radius;
          at[i + 2] = (z / out) * radius;
        }
      }
    }
  }

  /** How far the hand is ahead of the paper it holds. */
  private tug(): number {
    const { grab } = this;
    if (!grab) return 0;
    const { at } = this.sheets[grab.sheet]!;
    const held = (grab.row * COLUMNS + grab.column) * 3;
    return Math.hypot(grab.x - at[held]!, grab.y - at[held + 1]!, grab.z - at[held + 2]!);
  }

  private advanceRip(): void {
    const { rip } = this;
    if (!rip) return;
    rip.columns += Math.min(RIP_FASTEST, RIP_COLUMNS_PER_SECOND + this.tug() * RIP_COLUMNS_PER_PULL) * STEP_SECONDS;
    if (rip.columns < COLUMNS) return;
    const torn: number[] = [];
    this.tears += 1;
    for (let index = this.first; index <= rip.sheet; index += 1) {
      const sheet = this.sheets[index]!;
      sheet.state = sheet.live ? 'loose' : 'gone';
      sheet.strip = this.tears;
      torn.push(index);
    }
    this.first = rip.sheet + 1;
    this.rip = null;
    this.onTorn(torn);
  }
}

function isStill({ at, before }: Sheet): boolean {
  for (let i = 0; i < at.length; i += 1) {
    if (Math.abs(at[i]! - before[i]!) > STILL_MOVE) return false;
  }
  return true;
}

/** Lays a row where it goes with this much paper between it and the front of the roll: wound on, or below 0 hanging straight. */
export function placeOnRoll(at: Float32Array, row: number, up: number, radius: number): void {
  const angle = Math.max(0, up / radius);
  const r = radius - SPIRAL * angle - (angle > WOUND_OUT_OF_SIGHT ? BURIED : 0);
  const y = up < 0 ? up : r * Math.sin(angle);
  const z = up < 0 ? radius : r * Math.cos(angle);
  for (let column = 0; column < COLUMNS; column += 1) {
    const i = (row * COLUMNS + column) * 3;
    at[i] = column / (COLUMNS - 1) - 0.5;
    at[i + 1] = y;
    at[i + 2] = z;
  }
}

/** Moves two points toward their distance apart, each by its share of the error. */
function link(at: Float32Array, a: number, b: number, rest: number, shareA: number, shareB: number): void {
  const i = a * 3;
  const j = b * 3;
  const dx = at[j]! - at[i]!, dy = at[j + 1]! - at[i + 1]!, dz = at[j + 2]! - at[i + 2]!;
  const apart = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
  const error = (apart - rest) / apart;
  at[i] = at[i]! + dx * error * shareA;
  at[i + 1] = at[i + 1]! + dy * error * shareA;
  at[i + 2] = at[i + 2]! + dz * error * shareA;
  at[j] = at[j]! - dx * error * shareB;
  at[j + 1] = at[j + 1]! - dy * error * shareB;
  at[j + 2] = at[j + 2]! - dz * error * shareB;
}

/**
 * Brings the middle of three points in a row to a little off the line between the other two.
 * The first always gives way; the others where `middle` and `far` are 1.
 */
function straighten(
  at: Float32Array, a: number, b: number, c: number, middle: number, far: number,
  stiffness: number, offX: number, offY: number, offZ: number
): void {
  const i = a * 3, j = b * 3, k = c * 3;
  const share = stiffness / (middle + 0.25 + far * 0.25);
  const dx = ((at[i]! + at[k]!) / 2 + offX - at[j]!) * share;
  const dy = ((at[i + 1]! + at[k + 1]!) / 2 + offY - at[j + 1]!) * share;
  const dz = ((at[i + 2]! + at[k + 2]!) / 2 + offZ - at[j + 2]!) * share;
  at[i] = at[i]! - dx / 2;
  at[i + 1] = at[i + 1]! - dy / 2;
  at[i + 2] = at[i + 2]! - dz / 2;
  at[j] = at[j]! + dx * middle;
  at[j + 1] = at[j + 1]! + dy * middle;
  at[j + 2] = at[j + 2]! + dz * middle;
  at[k] = at[k]! - (dx / 2) * far;
  at[k + 1] = at[k + 1]! - (dy / 2) * far;
  at[k + 2] = at[k + 2]! - (dz / 2) * far;
}
