const MAX_STEP_SPEED = 14;
const COAST_FRICTION = 2.4;
/** Sheet widths the roll may lag a mouse before the perforation gives. */
const TEAR_STRAIN = 0.26;
const TEAR_SIDEWAYS = 0.5;
/** How much further across than along a finger must go to mean a tear. */
const ACROSS_NOT_ALONG = 1.2;

/**
 * Whether a pull this far across and down the paper, in sheet widths, tears it. A finger has no wheel
 * to unroll with, so however fast it pulls down it only unrolls: it tears by pulling across.
 */
export function tears(touch: boolean, across: number, down: number, strain: number): boolean {
  const sideways = Math.abs(across) >= TEAR_SIDEWAYS;
  if (touch) return sideways && Math.abs(across) > Math.abs(down) * ACROSS_NOT_ALONG;
  return sideways || strain >= TEAR_STRAIN;
}

/**
 * Which edge a rip starts from: the one the pull stretches. Pulled to the right the sheet turns about its
 * right corner, so the left lets go first, and pulled straight down the side that is held does.
 */
export function ripsFromLeft(across: number, down: number, heldAcross: number, heldBelow: number): boolean {
  return across * heldBelow - Math.max(0, down) * heldAcross > 0;
}

/** How much paper is off the roll, and the spinning mass that decides how fast more can come. */
export class Feed {
  fed = 0;
  speed = 0;
  target: number | null = null;
  private stiffness = 60;
  /** At 1 it stops dead on its target. Below that it rocks past and back. */
  private damping = 1;
  private topSpeed = MAX_STEP_SPEED;

  /** Follows a hand closely. */
  hold(target: number): void {
    this.target = target;
    this.stiffness = 420;
    this.damping = 1;
    this.topSpeed = MAX_STEP_SPEED;
  }

  /** Eases to a place. */
  easeTo(target: number, stiffness = 60, damping = 1): void {
    this.target = target;
    this.stiffness = stiffness;
    this.damping = damping;
    // The far end of the roll is no longer a wait than the next few sheets.
    this.topSpeed = Math.max(MAX_STEP_SPEED, Math.abs(target - this.fed) * 2.5);
  }

  /** Let go: it spins on until friction stops it. */
  coast(): void {
    this.target = null;
  }

  /** Paper the hand has asked for that the roll has not given. */
  get strain(): number {
    return this.target === null ? 0 : this.target - this.fed;
  }

  step(dt: number, least: number, most: number, fastest = this.topSpeed): void {
    if (this.target === null) {
      this.speed *= Math.exp(-COAST_FRICTION * dt);
    } else {
      const target = Math.min(most, Math.max(least, this.target));
      this.speed += (this.stiffness * (target - this.fed) - 2 * this.damping * Math.sqrt(this.stiffness) * this.speed) * dt;
    }
    this.speed = Math.max(-this.topSpeed, Math.min(fastest, this.speed));
    // A tear leaves less hanging out than the least there should be. The roll spins on to that, it does not jump.
    const lowest = Math.min(least, this.fed);
    this.fed += this.speed * dt;
    if (this.fed < lowest || this.fed > most) {
      this.fed = Math.min(most, Math.max(lowest, this.fed));
      this.speed = 0;
    }
  }
}
