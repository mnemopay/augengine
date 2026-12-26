/**
 * Secondary motion for cloth bits a CC0 body does not have: belt tails, armband ribbons, head-tie
 * tails, a chain over a shoulder. A short Verlet chain hangs from an anchor that follows a bone;
 * gravity, damping and fixed segment lengths give free follow-through when the body snaps a
 * strike. Optional: a sphere it cannot enter (the body), so a tail swings round the hips instead
 * of through them. Deterministic, allocation-free per step.
 */
export type V3 = [number, number, number];

export interface SpringChainOptions {
  segments: number;
  /** Length of each segment (m). */
  length: number;
  /** 0-1 velocity kept per 1/60 s (default 0.9). */
  damping?: number;
  gravity?: number;
  /** Solver iterations for the length constraints (default 3). */
  iterations?: number;
  /** Stiffness pulling each node toward the rest direction from the anchor, 0-1 (default 0.02). */
  stiffness?: number;
}

export class SpringChain {
  readonly pos: V3[];
  private readonly prev: V3[];
  private readonly o: Required<SpringChainOptions>;

  constructor(opts: SpringChainOptions, anchor: V3 = [0, 0, 0], restDir: V3 = [0, -1, 0]) {
    this.o = { damping: 0.9, gravity: 9.8, iterations: 3, stiffness: 0.02, ...opts };
    this.pos = [];
    this.prev = [];
    for (let i = 0; i <= opts.segments; i++) {
      const p: V3 = [anchor[0] + restDir[0] * opts.length * i, anchor[1] + restDir[1] * opts.length * i, anchor[2] + restDir[2] * opts.length * i];
      this.pos.push(p);
      this.prev.push([...p] as V3);
    }
  }

  /** Step with the anchor at `anchor`; `restDir` = the direction the chain hangs toward at rest (body space, e.g. down-and-back). */
  step(dt: number, anchor: V3, restDir: V3 = [0, -1, 0], avoid?: { c: V3; r: number }): void {
    if (dt <= 0) { this.pos[0] = [anchor[0], anchor[1], anchor[2]]; return; }
    const o = this.o;
    const keep = Math.pow(o.damping, dt * 60);
    this.pos[0] = [anchor[0], anchor[1], anchor[2]];
    this.prev[0] = [anchor[0], anchor[1], anchor[2]];
    for (let i = 1; i < this.pos.length; i++) {
      const p = this.pos[i]!, q = this.prev[i]!;
      const vx = (p[0] - q[0]) * keep, vy = (p[1] - q[1]) * keep, vz = (p[2] - q[2]) * keep;
      q[0] = p[0]; q[1] = p[1]; q[2] = p[2];
      p[0] += vx; p[1] += vy - o.gravity * dt * dt; p[2] += vz;
      // A gentle pull toward the rest shape.
      const rx = anchor[0] + restDir[0] * o.length * i, ry = anchor[1] + restDir[1] * o.length * i, rz = anchor[2] + restDir[2] * o.length * i;
      p[0] += (rx - p[0]) * o.stiffness; p[1] += (ry - p[1]) * o.stiffness; p[2] += (rz - p[2]) * o.stiffness;
    }
    for (let it = 0; it < o.iterations; it++) {
      for (let i = 1; i < this.pos.length; i++) {
        const a = this.pos[i - 1]!, b = this.pos[i]!;
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        const d = Math.hypot(dx, dy, dz) || 1e-6;
        const k = (d - o.length) / d;
        if (i === 1) { b[0] -= dx * k; b[1] -= dy * k; b[2] -= dz * k; }
        else { a[0] += dx * k * 0.5; a[1] += dy * k * 0.5; a[2] += dz * k * 0.5; b[0] -= dx * k * 0.5; b[1] -= dy * k * 0.5; b[2] -= dz * k * 0.5; }
        if (avoid) {
          const ex = b[0] - avoid.c[0], ey = b[1] - avoid.c[1], ez = b[2] - avoid.c[2];
          const el = Math.hypot(ex, ey, ez);
          if (el < avoid.r && el > 1e-6) { const s = avoid.r / el; b[0] = avoid.c[0] + ex * s; b[1] = avoid.c[1] + ey * s; b[2] = avoid.c[2] + ez * s; }
        }
      }
    }
  }

  /** Segment i: midpoint, unit direction, length (to place a box / cylinder along it). */
  segment(i: number): { mid: V3; dir: V3; len: number } {
    const a = this.pos[i]!, b = this.pos[i + 1]!;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1e-6;
    return { mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], dir: [dx / len, dy / len, dz / len], len };
  }

  get segmentCount(): number {
    return this.pos.length - 1;
  }
}

/** Rotation taking +Y onto unit vector v (to orient a primitive along a segment). */
export function quatYTo(v: readonly number[]): [number, number, number, number] {
  const x = v[0]!, y = v[1]!, z = v[2]!;
  if (y < -0.9999) return [1, 0, 0, 0];
  const qx = z, qz = -x, qw = 1 + y;
  const l = Math.hypot(qx, qz, qw) || 1;
  return [qx / l, 0, qz / l, qw / l];
}
