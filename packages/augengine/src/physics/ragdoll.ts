/**
 * Two-bone ragdoll — Phase 11.
 *
 * A minimal rigid-body chain solver that takes over a character's
 * skeleton on death-impact-frame and lets gravity + impulse drive the
 * body until it settles. Each ragdoll bone is a capsule with mass +
 * angular inertia; constraints between bones are pin joints with
 * optional swing/twist limits.
 *
 * Phase 11 ships the data structures + Verlet-integration step. Joint
 * limits beyond simple pin are deferred to Phase 11.1.
 */

import type { Vec3 } from "../scene/types.js";
import type { Capsule } from "./colliders.js";
import {
  v3Add,
  v3Sub,
  v3Length,
  v3Scale,
  type MutVec3,
} from "../scene/math.js";

export interface RagdollBone {
  /** Source skeleton joint index this bone is anchored to. */
  jointIndex: number;
  /** Capsule collider in world space; updated each step. */
  capsule: Capsule;
  /** Total mass; used for impulse application. */
  mass: number;
  /** Linear velocity. */
  velocity: MutVec3;
  /** Previous world position of capsule midpoint (for Verlet). */
  prevMid: MutVec3;
}

export interface RagdollPinJoint {
  /** Bone A index in `Ragdoll.bones`. */
  a: number;
  /** Bone B index. */
  b: number;
  /** Anchor point on A in world space (typically midpoint or capsule.p1). */
  anchorA: Vec3;
  /** Anchor point on B (typically capsule.p0). */
  anchorB: Vec3;
}

export interface RagdollOptions {
  bones: RagdollBone[];
  joints: RagdollPinJoint[];
  /** Gravity acceleration. Default [0, -9.81, 0]. */
  gravity?: Vec3;
  /** Linear damping (0..1 per second). Default 0.04. */
  damping?: number;
  /** Constraint solver iterations per step. */
  solverIterations?: number;
}

/** Verlet-integrated ragdoll. Step deterministically under fixed dt. */
export class Ragdoll {
  bones: RagdollBone[];
  joints: RagdollPinJoint[];
  gravity: Vec3;
  damping: number;
  solverIterations: number;

  constructor(opts: RagdollOptions) {
    this.bones = opts.bones;
    this.joints = opts.joints;
    this.gravity = opts.gravity ?? [0, -9.81, 0];
    this.damping = opts.damping ?? 0.04;
    this.solverIterations = opts.solverIterations ?? 6;
  }

  /** Apply an impulse at a world point on a bone (e.g., bullet hit). */
  applyImpulse(boneIdx: number, impulse: Vec3): void {
    const b = this.bones[boneIdx];
    if (!b) return;
    b.velocity[0] += impulse[0] / b.mass;
    b.velocity[1] += impulse[1] / b.mass;
    b.velocity[2] += impulse[2] / b.mass;
  }

  /**
   * Integrate one step of dt seconds. Calls in order:
   *   1. apply gravity + damping → update velocities
   *   2. integrate positions
   *   3. iterate constraint solver `solverIterations` times
   *   4. recompute velocities from new positions (Verlet)
   */
  step(dt: number): void {
    if (dt <= 0) return;

    // Save previous mid before stepping for Verlet velocity update.
    const prev: MutVec3[] = this.bones.map((b) => [
      midX(b.capsule), midY(b.capsule), midZ(b.capsule),
    ]);

    // 1. Apply gravity + damping → 2. integrate.
    for (let i = 0; i < this.bones.length; i++) {
      const b = this.bones[i]!;
      // Damping (1 - damping)^dt approximated linearly for small dt.
      const k = 1 - this.damping * dt;
      b.velocity[0] = b.velocity[0] * k + this.gravity[0] * dt;
      b.velocity[1] = b.velocity[1] * k + this.gravity[1] * dt;
      b.velocity[2] = b.velocity[2] * k + this.gravity[2] * dt;
      // Translate the capsule midpoint by velocity * dt.
      const mx = midX(b.capsule) + b.velocity[0] * dt;
      const my = midY(b.capsule) + b.velocity[1] * dt;
      const mz = midZ(b.capsule) + b.velocity[2] * dt;
      setMid(b.capsule, mx, my, mz);
    }

    // 3. Constraint solver — pin joints: enforce |posA - posB| ≈ |restLength|.
    // Pin joints here are treated as zero-length constraints between anchors.
    for (let iter = 0; iter < this.solverIterations; iter++) {
      for (const j of this.joints) {
        const A = this.bones[j.a]!;
        const B = this.bones[j.b]!;
        const aWorld = anchorWorld(A.capsule, j.anchorA);
        const bWorld = anchorWorld(B.capsule, j.anchorB);
        const diff: MutVec3 = [
          bWorld[0] - aWorld[0],
          bWorld[1] - aWorld[1],
          bWorld[2] - aWorld[2],
        ];
        const dist = v3Length(diff);
        if (dist < 1e-9) continue;
        // Move both anchors halfway toward each other (mass-weighted).
        const totalMass = A.mass + B.mass;
        const wA = B.mass / totalMass;
        const wB = A.mass / totalMass;
        translateCapsuleMid(A.capsule, diff[0] * wA, diff[1] * wA, diff[2] * wA);
        translateCapsuleMid(B.capsule, -diff[0] * wB, -diff[1] * wB, -diff[2] * wB);
      }
    }

    // 4. Recompute velocities (Verlet implicit form).
    for (let i = 0; i < this.bones.length; i++) {
      const b = this.bones[i]!;
      const mx = midX(b.capsule);
      const my = midY(b.capsule);
      const mz = midZ(b.capsule);
      b.velocity[0] = (mx - prev[i]![0]) / dt;
      b.velocity[1] = (my - prev[i]![1]) / dt;
      b.velocity[2] = (mz - prev[i]![2]) / dt;
      b.prevMid[0] = mx;
      b.prevMid[1] = my;
      b.prevMid[2] = mz;
    }
  }
}

// ──────────────────────────────────────────────────────────────────────
// Capsule helpers (mid-point math)
// ──────────────────────────────────────────────────────────────────────

function midX(c: Capsule): number { return (c.p0[0] + c.p1[0]) * 0.5; }
function midY(c: Capsule): number { return (c.p0[1] + c.p1[1]) * 0.5; }
function midZ(c: Capsule): number { return (c.p0[2] + c.p1[2]) * 0.5; }

function setMid(c: Capsule, x: number, y: number, z: number): void {
  const cx = midX(c), cy = midY(c), cz = midZ(c);
  const dx = x - cx, dy = y - cy, dz = z - cz;
  (c.p0 as MutVec3)[0] += dx; (c.p0 as MutVec3)[1] += dy; (c.p0 as MutVec3)[2] += dz;
  (c.p1 as MutVec3)[0] += dx; (c.p1 as MutVec3)[1] += dy; (c.p1 as MutVec3)[2] += dz;
}

function translateCapsuleMid(c: Capsule, dx: number, dy: number, dz: number): void {
  (c.p0 as MutVec3)[0] += dx; (c.p0 as MutVec3)[1] += dy; (c.p0 as MutVec3)[2] += dz;
  (c.p1 as MutVec3)[0] += dx; (c.p1 as MutVec3)[1] += dy; (c.p1 as MutVec3)[2] += dz;
}

function anchorWorld(c: Capsule, local: Vec3): Vec3 {
  // Phase 11 simplification: treat anchor as already in world space (caller
  // updates it post-step). Phase 11.1 will properly transform local-to-world
  // through the capsule's orientation when we add per-bone rotation state.
  void c;
  return local;
}

void v3Add; void v3Sub; void v3Scale;

// ──────────────────────────────────────────────────────────────────────
// ParticleRagdoll — phase 5 (brawler): the ragdoll a game actually uses.
// ──────────────────────────────────────────────────────────────────────

/** One point mass of a particle ragdoll (a joint of the skeleton). */
export interface RagdollParticleDef {
  /** Free-form label (tests, debugging). */
  name: string;
  /** Collision sphere radius (m). */
  radius: number;
  /** Mass (default 1). Heavier points move less when a constraint is solved. */
  mass?: number;
}

/**
 * A distance constraint between two particles. "rigid" holds the length (bones, torso braces);
 * "min" only stops them getting closer (an elbow or knee that cannot fold through itself, a chin
 * that cannot sink into the chest). The length defaults to the distance at the first setPositions.
 */
export interface RagdollLinkDef {
  a: number;
  b: number;
  kind?: "rigid" | "min";
  /** Rigid: fixed length (m), omitted = measured. Min: the fraction of the measured length (default 0.5). */
  length?: number;
  /** Min links: an absolute minimum distance (m) instead of a fraction of the measured one. */
  minLength?: number;
  /** 0..1 per iteration (default 1). */
  stiffness?: number;
}

/**
 * A one-sided hinge: particle `j` (a knee) must stay on the positive side of the plane through
 * the midpoint of `a`-`b` (hip-foot) whose normal is `sign` x cross(P[x] - P[o], P[y] - P[o]) (a
 * frame from three other particles, e.g. the pelvis), so the joint bends one way only.
 */
export interface RagdollHingeDef { j: number; a: number; b: number; o: number; x: number; y: number; sign: 1 | -1; /** Minimum offset (m) on the allowed side (default 0.02). */ min?: number }

/** A static axis-aligned box the ragdoll collides with (walls, stalls, railings). */
export interface RagdollBox { min: Vec3; max: Vec3 }

export interface ParticleRagdollOptions {
  particles: RagdollParticleDef[];
  links: RagdollLinkDef[];
  hinges?: RagdollHingeDef[];
  /** Gravity (default [0, -9.81, 0]). */
  gravity?: Vec3;
  /** Ground plane height (default 0). */
  groundY?: number;
  /** Share of horizontal motion a particle touching the ground or a box loses per substep (default 0.12). */
  friction?: number;
  /** Bounce off the ground (default 0.15). */
  restitution?: number;
  /** Velocity kept per second in the air, 0..1 (default 0.98). */
  airDrag?: number;
  /** Share of a particle's whole velocity lost per substep while it touches the ground or a box (default 0): lets a body settle. */
  contactDamping?: number;
  /** Constraint iterations per substep (default 5). */
  iterations?: number;
  /** Fixed substep (default 1/120 s): step(dt) runs as many as fit, so results do not depend on frame rate. */
  substep?: number;
  /** Fall asleep when every particle moves slower than this (m/s) for `sleepAfter` s (defaults 0.18, 0.35). */
  sleepSpeed?: number;
  sleepAfter?: number;
}

/**
 * Verlet point-mass ragdoll (Jakobsen-style): one particle per joint, distance constraints for
 * bones and torso braces, "min" links and one-sided hinges as joint limits, sphere collisions with
 * the ground and static boxes, friction, and sleeping. Skeleton-agnostic: a game builds the particle
 * set from its rig's canonical humanoid joints (melee `humanoidRagdoll`) and reads the particles
 * back as bone directions. Deterministic for a given call sequence (fixed substeps, no randomness).
 * Cheap: ~16 particles and ~30 constraints.
 */
export class ParticleRagdoll {
  readonly n: number;
  readonly pos: Float64Array;
  readonly prev: Float64Array;
  readonly radius: Float64Array;
  readonly invMass: Float64Array;
  readonly links: Array<{ a: number; b: number; kind: "rigid" | "min"; length: number; frac: number; stiffness: number; measured: boolean }>;
  readonly hinges: RagdollHingeDef[];
  boxes: RagdollBox[] = [];
  gravity: Vec3;
  groundY: number;
  friction: number;
  restitution: number;
  airDrag: number;
  contactDamping: number;
  iterations: number;
  readonly substep: number;
  sleepSpeed: number;
  sleepAfter: number;
  /** Asleep: step() does nothing until wake() or an impulse. */
  sleeping = false;
  /** Particles touching the ground or a box during the last substep (1 = yes). */
  readonly touching: Uint8Array;
  /**
   * Optional horizontal anchor: a uniform acceleration on every particle (it moves the body, never
   * deforms it) pulls `particle` toward (x, z) moving at (vx, vz). Lets a game keep a ragdoll on
   * the path its deterministic gameplay sim decided, while the limbs still fall freely.
   */
  anchor: { particle: number; x: number; z: number; vx: number; vz: number; k: number; c: number } | null = null;
  readonly names: string[];
  private still = 0;
  private acc = 0;
  private landSpeed = 0;
  /** Boxes near the body this substep (broadphase). */
  private near: RagdollBox[] = [];
  private maxRadius = 0;

  constructor(o: ParticleRagdollOptions) {
    this.n = o.particles.length;
    this.names = o.particles.map((p) => p.name);
    this.pos = new Float64Array(this.n * 3);
    this.prev = new Float64Array(this.n * 3);
    this.radius = Float64Array.from(o.particles.map((p) => p.radius));
    this.invMass = Float64Array.from(o.particles.map((p) => 1 / Math.max(1e-3, p.mass ?? 1)));
    this.touching = new Uint8Array(this.n);
    this.links = o.links.map((l) => {
      const min = l.kind === "min";
      return { a: l.a, b: l.b, kind: min ? "min" as const : "rigid" as const, length: min ? l.minLength ?? 0 : l.length ?? 0, frac: min ? l.length ?? 0.5 : 1, stiffness: l.stiffness ?? 1, measured: min ? l.minLength !== undefined : l.length !== undefined };
    });
    this.hinges = o.hinges ?? [];
    this.gravity = o.gravity ?? [0, -9.81, 0];
    this.groundY = o.groundY ?? 0;
    this.friction = o.friction ?? 0.12;
    this.restitution = o.restitution ?? 0.15;
    this.airDrag = o.airDrag ?? 0.98;
    this.contactDamping = o.contactDamping ?? 0;
    this.iterations = o.iterations ?? 5;
    this.substep = o.substep ?? 1 / 120;
    this.sleepSpeed = o.sleepSpeed ?? 0.18;
    this.sleepAfter = o.sleepAfter ?? 0.35;
    for (let i = 0; i < this.n; i++) this.maxRadius = Math.max(this.maxRadius, this.radius[i]!);
  }

  /**
   * Place every particle (flat xyz array) and give each a velocity (flat xyz, default 0). The first
   * call measures the rest lengths of links that have none.
   */
  setPositions(p: ArrayLike<number>, v?: ArrayLike<number>): void {
    const h = this.substep;
    for (let i = 0; i < this.n * 3; i++) {
      this.pos[i] = p[i]!;
      this.prev[i] = p[i]! - (v ? v[i]! : 0) * h;
    }
    for (const l of this.links) {
      if (l.measured) continue;
      const d = this.dist(l.a, l.b);
      l.length = l.kind === "rigid" ? d : d * l.frac;
      l.measured = true;
    }
    this.sleeping = false;
    this.still = 0;
    this.acc = 0;
  }

  private dist(a: number, b: number): number {
    const P = this.pos;
    return Math.hypot(P[b * 3]! - P[a * 3]!, P[b * 3 + 1]! - P[a * 3 + 1]!, P[b * 3 + 2]! - P[a * 3 + 2]!);
  }

  /** World position of particle i. */
  position(i: number): [number, number, number] {
    return [this.pos[i * 3]!, this.pos[i * 3 + 1]!, this.pos[i * 3 + 2]!];
  }

  /** Velocity of particle i (m/s, over the last substep). */
  velocity(i: number): [number, number, number] {
    const h = this.substep;
    return [(this.pos[i * 3]! - this.prev[i * 3]!) / h, (this.pos[i * 3 + 1]! - this.prev[i * 3 + 1]!) / h, (this.pos[i * 3 + 2]! - this.prev[i * 3 + 2]!) / h];
  }

  /** Add a velocity change (m/s) to particle i. Wakes the body. */
  addVelocity(i: number, dv: Vec3): void {
    const h = this.substep;
    this.prev[i * 3] = this.prev[i * 3]! - dv[0] * h;
    this.prev[i * 3 + 1] = this.prev[i * 3 + 1]! - dv[1] * h;
    this.prev[i * 3 + 2] = this.prev[i * 3 + 2]! - dv[2] * h;
    this.wake();
  }

  /** Add a velocity change to every particle (the whole body is knocked). */
  addVelocityAll(dv: Vec3): void {
    for (let i = 0; i < this.n; i++) this.addVelocity(i, dv);
  }

  wake(): void {
    this.sleeping = false;
    this.still = 0;
  }

  /** The hardest landing (m/s into the ground or a box) since the last call; resets. */
  takeLanding(): number {
    const v = this.landSpeed;
    this.landSpeed = 0;
    return v;
  }

  /** Advance by dt seconds in fixed substeps (at most `maxSubsteps` this call). Returns the substeps run. */
  step(dt: number, maxSubsteps = 6): number {
    if (this.sleeping || dt <= 0) return 0;
    this.acc += dt;
    let ran = 0;
    while (this.acc >= this.substep - 1e-9 && ran < maxSubsteps) {
      this.acc -= this.substep;
      this.substepOnce();
      ran++;
      if (this.sleeping) { this.acc = 0; break; }
    }
    if (ran >= maxSubsteps) this.acc = Math.min(this.acc, this.substep);
    return ran;
  }

  private substepOnce(): void {
    const h = this.substep, P = this.pos, Q = this.prev, n = this.n;
    const drag = Math.pow(Math.max(0, Math.min(1, this.airDrag)), h);
    const g = this.gravity;
    let ax = 0, az = 0;
    const A = this.anchor;
    if (A) {
      const i = A.particle;
      const vx = (P[i * 3]! - Q[i * 3]!) / h, vz = (P[i * 3 + 2]! - Q[i * 3 + 2]!) / h;
      ax = A.k * (A.x - P[i * 3]!) + A.c * (A.vx - vx);
      az = A.k * (A.z - P[i * 3 + 2]!) + A.c * (A.vz - vz);
    }
    let maxV2 = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      for (let k = 0; k < 3; k++) {
        const x = P[o + k]!, v = (x - Q[o + k]!) * drag;
        const a = g[k]! + (k === 0 ? ax : k === 2 ? az : 0);
        Q[o + k] = x;
        P[o + k] = x + v + a * h * h;
        const vs = v / h;
        if (vs * vs > maxV2) maxV2 = vs * vs;
      }
      this.touching[i] = 0;
    }
    // Broadphase: only the boxes the body (grown by its largest sphere) can touch this substep.
    this.near.length = 0;
    if (this.boxes.length > 0) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < n; i++) {
        const o = i * 3, x = P[o]!, y = P[o + 1]!, z = P[o + 2]!;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      const m = this.maxRadius + 0.05;
      for (const b of this.boxes) {
        if (b.max[0] < x0 - m || b.min[0] > x1 + m || b.max[1] < y0 - m || b.min[1] > y1 + m || b.max[2] < z0 - m || b.min[2] > z1 + m) continue;
        this.near.push(b);
      }
    }
    for (let it = 0; it < this.iterations; it++) {
      for (const l of this.links) {
        const a = l.a * 3, b = l.b * 3;
        const dx = P[b]! - P[a]!, dy = P[b + 1]! - P[a + 1]!, dz = P[b + 2]! - P[a + 2]!;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 1e-9) continue;
        if (l.kind === "min" && d >= l.length) continue;
        const wa = this.invMass[l.a]!, wb = this.invMass[l.b]!, w = wa + wb;
        if (w <= 0) continue;
        const k = (((d - l.length) / d) * l.stiffness) / w;
        P[a] = P[a]! + dx * k * wa; P[a + 1] = P[a + 1]! + dy * k * wa; P[a + 2] = P[a + 2]! + dz * k * wa;
        P[b] = P[b]! - dx * k * wb; P[b + 1] = P[b + 1]! - dy * k * wb; P[b + 2] = P[b + 2]! - dz * k * wb;
      }
      for (const hg of this.hinges) this.solveHinge(hg);
      this.collide(it === this.iterations - 1);
    }
    // Contact damping: a resting body bleeds energy where it touches something.
    if (this.contactDamping > 0) {
      const k = 1 - this.contactDamping;
      for (let i = 0; i < n; i++) {
        if (!this.touching[i]) continue;
        const o = i * 3;
        for (let c = 0; c < 3; c++) Q[o + c] = P[o + c]! - (P[o + c]! - Q[o + c]!) * k;
      }
    }
    if (maxV2 < this.sleepSpeed * this.sleepSpeed) {
      this.still += h;
      if (this.still >= this.sleepAfter) {
        this.sleeping = true;
        for (let i = 0; i < n * 3; i++) Q[i] = P[i]!;
      }
    } else this.still = 0;
  }

  private solveHinge(hg: RagdollHingeDef): void {
    const P = this.pos;
    const ox = P[hg.o * 3]!, oy = P[hg.o * 3 + 1]!, oz = P[hg.o * 3 + 2]!;
    const ux = P[hg.x * 3]! - ox, uy = P[hg.x * 3 + 1]! - oy, uz = P[hg.x * 3 + 2]! - oz;
    const vx = P[hg.y * 3]! - ox, vy = P[hg.y * 3 + 1]! - oy, vz = P[hg.y * 3 + 2]! - oz;
    let nx = (uy * vz - uz * vy) * hg.sign, ny = (uz * vx - ux * vz) * hg.sign, nz = (ux * vy - uy * vx) * hg.sign;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nl < 1e-9) return;
    nx /= nl; ny /= nl; nz /= nl;
    const mx = (P[hg.a * 3]! + P[hg.b * 3]!) / 2, my = (P[hg.a * 3 + 1]! + P[hg.b * 3 + 1]!) / 2, mz = (P[hg.a * 3 + 2]! + P[hg.b * 3 + 2]!) / 2;
    const j = hg.j * 3;
    const s = (P[j]! - mx) * nx + (P[j + 1]! - my) * ny + (P[j + 2]! - mz) * nz;
    const min = hg.min ?? 0.02;
    if (s >= min) return;
    const push = min - s;
    P[j] = P[j]! + nx * push; P[j + 1] = P[j + 1]! + ny * push; P[j + 2] = P[j + 2]! + nz * push;
  }

  private collide(final: boolean): void {
    const P = this.pos, Q = this.prev, h = this.substep;
    for (let i = 0; i < this.n; i++) {
      const o = i * 3, r = this.radius[i]!;
      const floor = this.groundY + r;
      if (P[o + 1]! < floor) {
        const vy = (P[o + 1]! - Q[o + 1]!) / h;
        P[o + 1] = floor;
        if (final) {
          if (vy < -0.5) this.landSpeed = Math.max(this.landSpeed, -vy);
          Q[o + 1] = floor + Math.max(0, -vy) * h * this.restitution;
          Q[o] = Q[o]! + (P[o]! - Q[o]!) * this.friction;
          Q[o + 2] = Q[o + 2]! + (P[o + 2]! - Q[o + 2]!) * this.friction;
        }
        this.touching[i] = 1;
      }
      for (const b of this.near) {
        const cx = Math.max(b.min[0], Math.min(b.max[0], P[o]!));
        const cy = Math.max(b.min[1], Math.min(b.max[1], P[o + 1]!));
        const cz = Math.max(b.min[2], Math.min(b.max[2], P[o + 2]!));
        let dx = P[o]! - cx, dy = P[o + 1]! - cy, dz = P[o + 2]! - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r * r) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-6) {
          // Centre inside the box: out through the nearest face.
          const faces = [P[o]! - b.min[0], b.max[0] - P[o]!, P[o + 1]! - b.min[1], b.max[1] - P[o + 1]!, P[o + 2]! - b.min[2], b.max[2] - P[o + 2]!];
          let best = 0;
          for (let f = 1; f < 6; f++) if (faces[f]! < faces[best]!) best = f;
          dx = best === 0 ? -1 : best === 1 ? 1 : 0; dy = best === 2 ? -1 : best === 3 ? 1 : 0; dz = best === 4 ? -1 : best === 5 ? 1 : 0;
          d = -faces[best]!;
        } else { dx /= d; dy /= d; dz /= d; }
        const push = r - d;
        P[o] = P[o]! + dx * push; P[o + 1] = P[o + 1]! + dy * push; P[o + 2] = P[o + 2]! + dz * push;
        if (final) {
          // Lose the velocity into the face (a little bounce) and some of the slide along it.
          const vx = P[o]! - Q[o]!, vy = P[o + 1]! - Q[o + 1]!, vz = P[o + 2]! - Q[o + 2]!;
          const vn = vx * dx + vy * dy + vz * dz;
          if (vn < 0) {
            if (-vn / h > 0.5) this.landSpeed = Math.max(this.landSpeed, -vn / h);
            const tx = vx - vn * dx, ty = vy - vn * dy, tz = vz - vn * dz;
            const f = 1 - this.friction, e = -this.restitution;
            Q[o] = P[o]! - (tx * f + dx * vn * e); Q[o + 1] = P[o + 1]! - (ty * f + dy * vn * e); Q[o + 2] = P[o + 2]! - (tz * f + dz * vn * e);
          }
        }
        this.touching[i] = 1;
      }
    }
  }
}
