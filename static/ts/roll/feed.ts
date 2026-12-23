const MAX_STEP_SPEED = 14;
const COAST_FRICTION = 2.4;

/** How much paper is off the roll, and the spinning mass that decides how fast more can come. */
export class Feed {
  fed = 0;
  speed = 0;
  target: number | null = null;
  private stiffness = 60;
  private topSpeed = MAX_STEP_SPEED;

  /** Follows a hand closely. */
  hold(target: number): void {
    this.target = target;
    this.stiffness = 420;
    this.topSpeed = MAX_STEP_SPEED;
  }

  /** Eases to a place. */
  easeTo(target: number, stiffness = 60): void {
    this.target = target;
    this.stiffness = stiffness;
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
      this.speed += (this.stiffness * (target - this.fed) - 2 * Math.sqrt(this.stiffness) * this.speed) * dt;
    }
    this.speed = Math.max(-this.topSpeed, Math.min(fastest, this.speed));
    this.fed += this.speed * dt;
    if (this.fed < least || this.fed > most) {
      this.fed = Math.min(most, Math.max(least, this.fed));
      this.speed = 0;
    }
  }
}
