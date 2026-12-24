import { CubicBezierCurve3, Vector3 } from 'three';
import { CORE_RADIUS, presentedAt, rollRadius } from './layout';
import { COLUMNS, placeOnRoll, STEP_SECONDS, WOUND_OUT_OF_SIGHT, type Sheet } from './paper';

/** Lengths are in sheet widths, places in the roll's own space. */

/** Every sheet would pass too fast to see, so only the last ones torn and the first to hang again do. */
const INNER = 5;
const OUTER = 6;
const SECONDS = 1.9;
const SECONDS_TO_SPEED = 0.6;
/** The roll slows by itself over the last of the paper, which by then hangs free. */
const SLOWING = 1.2;
const PARTS = 64;
/** Square to its way at 0, the strip bunches up inside a bend. At 1 it stays level across, as if it leaned into the bend. */
const LEAN = 0.55;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const ease = (t: number): number => t * t * (3 - 2 * t);

/** The stack: the middle of its lower edge, and its edges as they lie. */
export interface Lying {
  foot: Vector3;
  right: Vector3;
  up: Vector3;
}

/** The sheets that are seen to go back on the roll, the one that ends up outermost first. */
export function woundSheets(count: number): number[] {
  const all = Array.from({ length: count }, (_, index) => index);
  return count <= INNER + OUTER ? all : [...all.slice(0, OUTER), ...all.slice(-INNER)];
}

/** The way the paper takes from the front of the roll down to the stack, getting smaller as it goes. */
class Route {
  /** How much paper lies along it. */
  readonly length: number;
  private readonly middle: Vector3[] = [];
  private readonly right: Vector3[] = [];
  private readonly paper: number[] = [0];

  constructor(radius: number, { foot, right, up }: Lying) {
    const top = new Vector3(0, 0, radius);
    const reach = top.distanceTo(foot);
    const path = new CubicBezierCurve3(
      top, new Vector3(0, -reach * 0.5, radius), foot.clone().addScaledVector(up.clone().normalize(), reach * 0.5), foot
    );
    const small = right.length();
    const facing = new Vector3().crossVectors(right, up).normalize();
    const edge = right.clone().normalize();
    const front = new Vector3(), along = new Vector3(), level = new Vector3();
    for (let i = 0; i <= PARTS; i += 1) {
      const u = i / PARTS;
      this.middle.push(path.getPoint(u));
      const scale = 1 + (small - 1) * ease(u);
      front.set(0, 0, 1).lerp(facing, u);
      level.set(1, 0, 0).lerp(edge, u).normalize();
      const square = new Vector3().crossVectors(front, path.getTangent(u, along)).normalize();
      this.right.push(square.lerp(level, LEAN).setLength(scale));
      if (i > 0) this.paper.push(this.paper[i - 1]! + this.middle[i]!.distanceTo(this.middle[i - 1]!) / scale);
    }
    this.length = this.paper[PARTS]!;
  }

  /** Where paper this far below the roll is, and its width across. */
  at(below: number, middle: Vector3, right: Vector3): void {
    const place = Math.min(this.length, below);
    let i = 1;
    while (i < PARTS && this.paper[i]! < place) i += 1;
    const part = (place - this.paper[i - 1]!) / (this.paper[i]! - this.paper[i - 1]!);
    middle.lerpVectors(this.middle[i - 1]!, this.middle[i]!, part);
    right.lerpVectors(this.right[i - 1]!, this.right[i]!, part);
  }
}

/** The torn sheets, drawn off the stack as one strip and wound back on the empty tube. */
export class Winding {
  /** Paper off the roll, from the free end up. */
  fed = 0;
  radius = CORE_RADIUS;
  /** How much of the stack is still there, from 1 to 0. */
  left = 1;
  speed = 0;
  private seconds = 0;
  private readonly offsets: number[] = [];
  private readonly length: number;
  private readonly start: number;
  private readonly end: number;
  private readonly rest: number;
  /** The roll's radius at the end. */
  private readonly full: number;
  private readonly fastest: number;

  constructor(private readonly sheets: Sheet[], total: number, lying: Lying) {
    let offset = 0;
    sheets.forEach(({ layout }) => {
      this.offsets.push(offset);
      offset += layout.height;
    });
    this.length = offset;
    this.rest = presentedAt(sheets[0]!.layout, total);
    const { length: way } = new Route(CORE_RADIUS, lying);
    this.end = this.rest + Math.min(SLOWING, Math.max(0, way - this.rest) * 0.4);
    // The top sheet starts where it lies.
    this.start = this.length + way - sheets[sheets.length - 1]!.layout.height;
    this.full = rollRadius(this.end, total);
    this.fastest = (this.start - this.end) / (SECONDS - SECONDS_TO_SPEED / 2);
    this.fed = this.start;
  }

  /** Whether the paper reaches all the way round what is seen of the tube. */
  get covered(): boolean {
    return this.length - this.fed > WOUND_OUT_OF_SIGHT * this.radius;
  }

  get done(): boolean {
    return this.seconds >= SECONDS;
  }

  /** The spring that brings the roll from this speed to rest, without passing it. */
  get stiffness(): number {
    return (this.fastest / Math.max(0.1, this.end - this.rest)) ** 2;
  }

  advance(elapsed: number, lying: Lying): void {
    this.seconds = Math.min(SECONDS, this.seconds + elapsed);
    const t = Math.min(1, this.seconds / SECONDS_TO_SPEED);
    this.speed = -this.fastest * ease(t);
    // The integral of that ease.
    const gone = SECONDS_TO_SPEED * (t ** 3 - t ** 4 / 2) + Math.max(0, this.seconds - SECONDS_TO_SPEED);
    this.fed = this.start - this.fastest * gone;
    const wound = clamp01((this.length - this.fed) / (this.length - this.end));
    this.radius = Math.sqrt(CORE_RADIUS ** 2 + (this.full ** 2 - CORE_RADIUS ** 2) * wound);

    const route = new Route(this.radius, lying);
    this.left = clamp01((this.fed - route.length) / (this.start - route.length));
    // Once its end is off the stack, the strip swings in under the roll.
    const hanging = ease(clamp01((route.length - this.fed) / (route.length - this.end)));
    this.sheets.forEach((sheet, i) => this.lay(sheet, this.offsets[i]!, route, hanging));
    if (this.done) this.letSwing(elapsed);
  }

  private lay(sheet: Sheet, offset: number, route: Route, hanging: number): void {
    const { at, before, rows, layout: { height } } = sheet;
    sheet.live = offset - this.fed < WOUND_OUT_OF_SIGHT * this.radius && this.fed - offset - height < route.length;
    if (!sheet.live) return;
    before.set(at);
    for (let row = 0; row < rows; row += 1) {
      const below = this.fed - offset - (height * row) / (rows - 1);
      placeOnRoll(at, row, -below, this.radius);
      if (below <= 0) continue;
      route.at(below, middle, right);
      for (let column = 0; column < COLUMNS; column += 1) {
        const i = (row * COLUMNS + column) * 3;
        const across = column / (COLUMNS - 1) - 0.5;
        point.copy(middle).addScaledVector(right, across);
        point.lerp(hung.fromArray(at, i), hanging).toArray(at, i);
      }
    }
  }

  /** Gives the cloth the speed the paper has now, for it to go on from. */
  private letSwing(elapsed: number): void {
    const share = STEP_SECONDS / Math.max(elapsed, STEP_SECONDS);
    this.sheets.forEach(({ at, before }) => {
      for (let i = 0; i < at.length; i += 1) before[i] = at[i]! - (at[i]! - before[i]!) * share;
    });
  }
}

const middle = new Vector3();
const right = new Vector3();
const point = new Vector3();
const hung = new Vector3();
