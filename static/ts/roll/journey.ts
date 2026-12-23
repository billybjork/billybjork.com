import { Matrix4, Quaternion, Vector3 } from 'three';

/** Lengths are in sheet widths, places in the world's own space. */

const SECONDS = 0.66;
/** Sheets torn as one strip land one after another. */
const SECONDS_BETWEEN = 0.08;
/** How keenly the stack draws a sheet in: it is all but there after five of these to the second. */
const PULL = 7.5;
/** A sheet thrown harder than this would sail past the stack and have to turn back. */
const FASTEST = 4;
/** It comes away toward the viewer, so that it can turn without cutting through what hangs behind it. */
const CLEARANCE = 0.22;
const TURNS_PER_FRAME = 3;

/** Where a sheet comes to rest: its middle, and its edges as they lie. */
export interface Rest {
  middle: Vector3;
  right: Vector3;
  up: Vector3;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const ease = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

/**
 * A sheet that has been let go, on its way to the stack. The cloth goes on fluttering as it did; what
 * this adds is where its middle is, and that it turns to face the viewer, flattens and shrinks.
 */
export class Journey {
  /** 0 as it leaves the hand, 1 on the stack. */
  part = 0;
  private readonly from = new Vector3();
  private readonly speed: Vector3;
  private readonly seconds: number;
  private readonly turned = new Quaternion();
  private started = false;

  constructor(speed: Vector3, place: number, private readonly startedAt: number) {
    this.speed = speed.clampLength(0, FASTEST);
    this.seconds = SECONDS + place * SECONDS_BETWEEN;
  }

  /** Moves a drawn sheet, `columns` points to a row from its bottom row up, from where the cloth has it to where it is by now. */
  carry(at: Float32Array, columns: number, rest: Rest, now: number): void {
    const count = at.length / 3;
    const rows = count / columns;
    const middle = new Vector3();
    for (let i = 0; i < at.length; i += 3) middle.add(point.fromArray(at, i));
    middle.divideScalar(count);
    if (!this.started) {
      this.started = true;
      this.from.copy(middle);
      this.turned.copy(facing(at, columns));
    }
    this.follow(at, columns, middle);

    const seconds = (now - this.startedAt) / 1000;
    const t = clamp01(seconds / this.seconds);
    // It is small by the time it is near the corner.
    this.part = ease(t ** 0.72);
    // A spring that never swings back, brought all the way in at the end.
    const left = Math.exp(-PULL * seconds) * (1 - ease(clamp01(t * 2 - 1)));
    const place = new Vector3().subVectors(this.from, rest.middle);
    place.addScaledVector(place, PULL * seconds).addScaledVector(this.speed, seconds).multiplyScalar(left);
    place.add(rest.middle);
    // And it stays in front until it is well past.
    const near = this.from.z + CLEARANCE * (1 - Math.exp(-20 * seconds));
    place.z = near + (rest.middle.z - near) * this.part ** 3;

    const width = rest.right.length(), height = rest.up.length();
    const back = this.turned.clone().invert();
    const turn = this.turned.clone().slerp(uprightAlong(rest), this.part);
    const flat = new Vector3();
    for (let i = 0; i < count; i += 1) {
      flat.set(((i % columns) / (columns - 1) - 0.5) * width, (Math.floor(i / columns) / (rows - 1) - 0.5) * height, 0);
      point.fromArray(at, i * 3).sub(middle).applyQuaternion(back).lerp(flat, this.part);
      point.applyQuaternion(turn).add(place).toArray(at, i * 3);
    }
  }

  /** Keeps `turned` to the way the cloth now lies, from the way it lay a frame ago, so that a folded sheet does not flip. */
  private follow(at: Float32Array, columns: number, middle: Vector3): void {
    const count = at.length / 3;
    const rows = count / columns;
    const across = new Vector3(), along = new Vector3();
    for (let i = 0; i < count; i += 1) {
      point.fromArray(at, i * 3).sub(middle);
      across.addScaledVector(point, (i % columns) / (columns - 1) - 0.5);
      along.addScaledVector(point, Math.floor(i / columns) / (rows - 1) - 0.5);
    }
    const x = new Vector3(), y = new Vector3(), axis = new Vector3();
    for (let turn = 0; turn < TURNS_PER_FRAME; turn += 1) {
      x.set(1, 0, 0).applyQuaternion(this.turned);
      y.set(0, 1, 0).applyQuaternion(this.turned);
      axis.crossVectors(x, across).add(point.crossVectors(y, along));
      axis.divideScalar(Math.abs(x.dot(across) + y.dot(along)) + 1e-6);
      const angle = axis.length();
      if (angle < 1e-5) return;
      this.turned.premultiply(new Quaternion().setFromAxisAngle(axis.divideScalar(angle), Math.min(angle, 1)));
    }
  }
}

const point = new Vector3();

function uprightAlong({ right, up }: Pick<Rest, 'right' | 'up'>): Quaternion {
  const x = right.clone().normalize();
  const z = new Vector3().crossVectors(x, up).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, new Vector3().crossVectors(z, x), z));
}

/** Which way a sheet lies, from its corners. */
function facing(at: Float32Array, columns: number): Quaternion {
  const last = at.length / 3 - columns;
  const corner = (i: number): Vector3 => new Vector3().fromArray(at, i * 3);
  const right = corner(columns - 1).sub(corner(0)).add(corner(last + columns - 1)).sub(corner(last));
  const up = corner(last).sub(corner(0)).add(corner(last + columns - 1)).sub(corner(columns - 1));
  // Folded in two its corners say nothing.
  if (new Vector3().crossVectors(right, up).length() < 1e-3) return new Quaternion();
  return uprightAlong({ right, up });
}
