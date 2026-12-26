/**
 * Hit reactions and knockdowns that respond to the blow, layered over clips.
 *
 *   LeanSpring    a damped 2D spring: a hit kicks it along the blow's direction and the upper body
 *                 (spine -> head) leans with it, overshoots and settles. Exaggerated on purpose
 *                 (snappy / stylised direction): reads on a phone screen.
 *   Topple        a gravity pendulum (the body pivoting over its feet) started by the impact; its
 *                 angle drives a fall clip's playhead through `fallCurve`, so a harder hit falls
 *                 faster, and the landing gives a bounce. This is a physics-timed blend of an
 *                 authored fall, NOT a full ragdoll: limbs follow the clip, not collisions.
 *   fallCurve     measures a fall clip (head height over time) into a progress -> clip time map.
 * All pure math, deterministic for a given call sequence.
 */

export class LeanSpring {
  x = 0;
  z = 0;
  private vx = 0;
  private vz = 0;

  constructor(public stiffness = 170, public damping = 13, public max = 0.75) {}

  /** A blow along world direction (dirX, dirZ) with angular speed `amount` (rad/s). */
  kick(dirX: number, dirZ: number, amount: number): void {
    const l = Math.hypot(dirX, dirZ) || 1;
    this.vx += (dirX / l) * amount;
    this.vz += (dirZ / l) * amount;
  }

  update(dt: number): void {
    // Semi-implicit Euler, sub-stepped for stability at low frame rates.
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.vx += (-this.stiffness * this.x - this.damping * this.vx) * h;
      this.vz += (-this.stiffness * this.z - this.damping * this.vz) * h;
      this.x += this.vx * h;
      this.z += this.vz * h;
    }
    const a = Math.hypot(this.x, this.z);
    if (a > this.max) { this.x *= this.max / a; this.z *= this.max / a; }
  }

  /** Lean angle (rad) and the world axis to rotate about (horizontal, perpendicular to the lean). */
  get angle(): number {
    return Math.hypot(this.x, this.z);
  }
  get axis(): [number, number, number] {
    const a = this.angle || 1;
    // Leaning toward +dir means rotating about up x dir.
    return [this.z / a, 0, -this.x / a];
  }

  reset(): void {
    this.x = this.z = this.vx = this.vz = 0;
  }
}

export class Topple {
  /** 0 standing .. PI/2 flat on the ground. */
  angle = 0;
  vel = 0;
  landed = false;
  /** Seconds since landing. */
  sinceLand = 0;
  /** Angular speed at the moment of landing (bounce size). */
  landSpeed = 0;
  private active = false;

  /** `g / L` of the pendulum (gravity over centre-of-mass height). */
  constructor(public gOverL = 11, public restitution = 0.22) {}

  /** Start a fall with an initial angular speed (rad/s) from the blow. */
  start(initialSpeed: number): void {
    this.angle = 0.04;
    this.vel = Math.max(0.5, initialSpeed);
    this.landed = false;
    this.sinceLand = 0;
    this.landSpeed = 0;
    this.active = true;
  }

  get running(): boolean {
    return this.active;
  }

  stop(): void {
    this.active = false;
  }

  update(dt: number): void {
    if (!this.active) return;
    if (!this.landed) {
      this.vel += this.gOverL * Math.sin(this.angle) * dt;
      this.angle += this.vel * dt;
      if (this.angle >= Math.PI / 2) {
        this.angle = Math.PI / 2;
        this.landed = true;
        this.landSpeed = this.vel;
        this.vel = -this.vel * this.restitution;
      }
      return;
    }
    this.sinceLand += dt;
    // Small rebound off the ground, then rest.
    this.vel += this.gOverL * 2.2 * dt;
    this.angle += this.vel * dt;
    if (this.angle >= Math.PI / 2) { this.angle = Math.PI / 2; this.vel = -this.vel * this.restitution * 0.5; if (Math.abs(this.vel) < 0.05) this.vel = 0; }
  }

  /** 0..1 fall progress (1 = on the ground). */
  get progress(): number {
    return Math.min(1, Math.max(0, this.angle / (Math.PI / 2)));
  }

  /** Vertical body bounce (m) after landing, decaying. */
  get bounce(): number {
    if (!this.landed) return 0;
    const amp = Math.min(0.09, this.landSpeed * 0.012);
    return amp * Math.exp(-9 * this.sinceLand) * Math.abs(Math.sin(this.sinceLand * 22));
  }
}

/**
 * Measure a fall clip: `height(t)` is the head height at clip time t. Returns progress -> clip time
 * (progress 0 = standing at the clip start, 1 = the lowest point), monotonic.
 */
export function fallCurve(height: (t: number) => number, duration: number, samples = 60): (progress: number) => number {
  const ts: number[] = [], ps: number[] = [];
  const h0 = height(0);
  let lowest = h0, tLow = 0;
  for (let i = 0; i <= samples; i++) {
    const t = (duration * i) / samples;
    const h = height(t);
    if (h < lowest) { lowest = h; tLow = t; }
  }
  const span = Math.max(1e-4, h0 - lowest);
  let best = 0;
  for (let i = 0; i <= samples; i++) {
    const t = (tLow * i) / samples;
    best = Math.max(best, (h0 - height(t)) / span); // monotonic envelope
    ts.push(t);
    ps.push(Math.min(1, best));
  }
  return (p: number) => {
    const q = Math.min(1, Math.max(0, p));
    for (let i = 1; i < ps.length; i++) {
      if (ps[i]! >= q) {
        const a = ps[i - 1]!, b = ps[i]!;
        const u = b > a ? (q - a) / (b - a) : 0;
        return ts[i - 1]! + (ts[i]! - ts[i - 1]!) * u;
      }
    }
    return tLow;
  };
}

// -- Directional hit reactions (feel pass, opt-in through MeleeViewOptions.hitReact) -------------

export type HitSide = "front" | "back" | "left" | "right";

export interface HitClass {
  /** Where the blow came FROM, relative to the body's facing. */
  side: HitSide;
  /** Push direction in the body frame: along = forward (+) / back (-), lateral = to the body's right (+) / left (-). */
  along: number;
  lateral: number;
  /** Blow weight 0-1 (a sim hit's camera shake) and whether it counts as heavy. */
  strength: number;
  heavy: boolean;
}

/**
 * Classify a blow on a body facing `yaw` (forward = (sin yaw, cos yaw); right = (-cos yaw, sin yaw),
 * the engine's convention) that pushes it along world (dirX, dirZ). A push backward is a hit from the
 * front; a push forward, from behind; otherwise from the side it pushes away from.
 */
export function classifyHit(yaw: number, dirX: number, dirZ: number, strength: number, heavy = false): HitClass {
  const l = Math.hypot(dirX, dirZ) || 1;
  const dx = dirX / l, dz = dirZ / l;
  const along = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  const lateral = -dx * Math.cos(yaw) + dz * Math.sin(yaw);
  const side: HitSide = along < -0.55 ? "front" : along > 0.55 ? "back" : lateral > 0 ? "left" : "right";
  const s = Math.max(0, Math.min(1, strength));
  return { side, along, lateral, strength: s, heavy: heavy || s >= 0.5 };
}

/**
 * Procedural layer for hit reactions that depend on where and how hard a body was hit, on top of
 * whatever hit clip plays (CC0 packs have one or two front reactions; this is what sells the rest):
 *
 *   head      a fast, stiff spring: the head whips along the blow and snaps back (bigger on head shots)
 *   hips      the pelvis is shoved along the blow (metres) with the feet left planted, so the legs
 *             buckle and the body sways off its base instead of the whole figure sliding
 *   dip       heavy blows sag the knees for a moment (metres down)
 *   bend      a blow from behind folds the spine forward (the front-hit clip would recoil the wrong way)
 *   clipScale how far the (front) hit clip may play: all of it from the front, part of it from the
 *             side, little from behind, where the procedural layer carries the reaction
 *
 * Deterministic for a given call sequence; pure math (the view applies it to the pose).
 */
export class HitReactor {
  readonly head = new LeanSpring(420, 17, 0.55);
  readonly hips = new LeanSpring(170, 13, 0.2);
  dip = 0;
  private dipV = 0;
  bend = 0;
  private bendV = 0;
  /** The last blow (null before any). */
  last: HitClass | null = null;

  /** A blow landed (world push direction, weight 0-1, where it was aimed). */
  kick(c: HitClass, dirX: number, dirZ: number, aim: "head" | "body"): void {
    this.last = c;
    const k = c.strength;
    this.head.kick(dirX, dirZ, (aim === "head" ? 9 : 3.5) + (aim === "head" ? 16 : 7) * k);
    this.hips.kick(dirX, dirZ, 0.6 + 2.2 * k + (c.side === "back" ? 0.6 : 0));
    if (c.heavy) this.dipV -= 0.8 + 1.4 * k;
    if (c.side === "back") this.bendV += 5 + 9 * k;
  }

  update(dt: number): void {
    this.head.update(dt);
    this.hips.update(dt);
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.dipV += (-260 * this.dip - 20 * this.dipV) * h;
      this.dip += this.dipV * h;
      this.bendV += (-110 * this.bend - 14 * this.bendV) * h;
      this.bend += this.bendV * h;
    }
    this.dip = Math.max(-0.16, Math.min(0.02, this.dip));
    this.bend = Math.max(-0.2, Math.min(0.8, this.bend));
  }

  /** How much of the front hit clip to play for the last blow. */
  clipScale(): number {
    const s = this.last?.side;
    return s === "back" ? 0.25 : s === "left" || s === "right" ? 0.65 : 1;
  }

  /** Anything left to apply (skip the pose work when settled). */
  get active(): boolean {
    return this.head.angle > 1e-3 || this.hips.angle > 1e-3 || Math.abs(this.dip) > 1e-3 || Math.abs(this.bend) > 1e-3;
  }

  reset(): void {
    this.head.reset();
    this.hips.reset();
    this.dip = this.dipV = this.bend = this.bendV = 0;
    this.last = null;
  }
}
