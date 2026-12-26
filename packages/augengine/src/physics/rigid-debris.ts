/**
 * Rigid debris (phase 5, opt-in): small rigid bodies for things that break, fall and tumble - the
 * planks and fruit of a smashed market stall, a pipe knocked out of a hand, a plank dropped on the
 * floor. Boxes collide by their 8 corners (so they tip over and come to rest on a face), spheres by
 * their radius, against the ground plane and static axis-aligned boxes (walls, stalls). Impulse
 * response with restitution and Coulomb friction, angular velocity from the contact lever arm,
 * sleeping, a fixed substep (frame-rate independent, deterministic for a call sequence).
 *
 * DebrisWorld drives scene entities: pooled primitives it creates (one mesh per shape, so the
 * renderer instances them - a few draws for the whole pool), or an entity the game already owns
 * (`launch` a floor weapon). Cost: ~30 bodies x 8 corners per substep.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

const qmul = (a: Q4, b: Q4): Q4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
function qrot(q: Q4, v: V3): V3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
const qconj = (q: Q4): Q4 => [-q[0], -q[1], -q[2], q[3]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export type DebrisShape = "box" | "sphere" | "cylinder";

export interface DebrisSpawn {
  shape?: DebrisShape;
  /** Full extents (m). Spheres use size[0] as the diameter; cylinders collide as boxes. */
  size: Vec3;
  color?: Vec3;
  at: Vec3;
  rot?: readonly [number, number, number, number];
  vel?: Vec3;
  /** Angular velocity (rad/s, world). */
  spin?: Vec3;
  /** Density-free mass (kg); inertia from the box. Default 1. */
  mass?: number;
  restitution?: number;
  friction?: number;
  /** Seconds before the piece sinks away (pooled pieces). Default 6. */
  life?: number;
  metallic?: number;
  roughness?: number;
  emissive?: Vec3;
}

interface Body {
  id: EntityId;
  owned: boolean;
  shape: DebrisShape;
  half: V3;
  p: V3;
  q: Q4;
  v: V3;
  w: V3;
  invMass: number;
  invI: V3;
  e: number;
  mu: number;
  life: number;
  age: number;
  still: number;
  asleep: boolean;
  alive: boolean;
  /** Ease to this resting transform once asleep (a game's authoritative position). */
  settle: { p: V3; q: Q4; t: number } | null;
  scale: V3;
}

export interface DebrisBox { min: Vec3; max: Vec3 }

export interface DebrisWorldOptions {
  /** Pool sizes per shape for spawn(). Default box 24, sphere 12, cylinder 6. */
  capacity?: Partial<Record<DebrisShape, number>>;
  gravity?: number;
  groundY?: number;
  substep?: number;
  prefix?: string;
}

export class DebrisWorld {
  boxes: DebrisBox[] = [];
  readonly gravity: number;
  readonly groundY: number;
  readonly substep: number;
  private readonly bodies: Body[] = [];
  private readonly pools = new Map<DebrisShape, Body[]>();
  private acc = 0;
  /** Bodies spawned so far (tests). */
  spawned = 0;

  constructor(private readonly scene: Scene | null, o: DebrisWorldOptions = {}) {
    this.gravity = o.gravity ?? 9.81;
    this.groundY = o.groundY ?? 0;
    this.substep = o.substep ?? 1 / 120;
    const caps: Record<DebrisShape, number> = { box: 24, sphere: 12, cylinder: 6, ...o.capacity };
    const prefix = o.prefix ?? "debris";
    for (const shape of Object.keys(caps) as DebrisShape[]) {
      const list: Body[] = [];
      for (let i = 0; i < caps[shape]; i++) {
        const id = `${prefix}_${shape}_${i}` as EntityId;
        scene?.add({ id, name: id, components: {
          [Tag.Transform]: { position: [0, -50, 0], rotation: [0, 0, 0, 1], scale: [0.001, 0.001, 0.001], parent: null },
          [Tag.Mesh]: { geometry: { kind: "primitive", shape }, material: { kind: "pbr", baseColor: [0.4, 0.3, 0.2], metallic: 0, roughness: 0.85 }, visible: false },
        } });
        list.push(this.blank(id, shape, true));
      }
      this.pools.set(shape, list);
    }
  }

  private blank(id: EntityId, shape: DebrisShape, owned: boolean): Body {
    return { id, owned, shape, half: [0.1, 0.1, 0.1], p: [0, -50, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], invMass: 1, invI: [1, 1, 1], e: 0.3, mu: 0.5, life: 6, age: 0, still: 0, asleep: false, alive: false, settle: null, scale: [1, 1, 1] };
  }

  private setup(b: Body, s: DebrisSpawn): void {
    const shape = s.shape ?? b.shape;
    const hx = s.size[0] / 2, hy = (shape === "sphere" ? s.size[0] : s.size[1]) / 2, hz = (shape === "sphere" ? s.size[0] : s.size[2]) / 2;
    b.half = [hx, hy, hz];
    const m = Math.max(1e-3, s.mass ?? 1);
    b.invMass = 1 / m;
    // Solid box inertia (a sphere uses the same: close enough for debris).
    const ix = (m / 3) * (hy * hy + hz * hz), iy = (m / 3) * (hx * hx + hz * hz), iz = (m / 3) * (hx * hx + hy * hy);
    b.invI = [1 / Math.max(1e-6, ix), 1 / Math.max(1e-6, iy), 1 / Math.max(1e-6, iz)];
    b.p = [s.at[0], s.at[1], s.at[2]];
    b.q = s.rot ? [s.rot[0], s.rot[1], s.rot[2], s.rot[3]] : [0, 0, 0, 1];
    b.v = s.vel ? [s.vel[0], s.vel[1], s.vel[2]] : [0, 0, 0];
    b.w = s.spin ? [s.spin[0], s.spin[1], s.spin[2]] : [0, 0, 0];
    b.e = s.restitution ?? 0.3;
    b.mu = s.friction ?? 0.55;
    b.life = s.life ?? 6;
    b.age = 0; b.still = 0; b.asleep = false; b.alive = true; b.settle = null;
    // Primitive extents: box 1 (full), sphere / cylinder radius 1 and height 2.
    b.scale = shape === "box" ? [s.size[0], s.size[1], s.size[2]] : shape === "sphere" ? [hx, hx, hx] : [hx, hy, hz];
  }

  /** A pooled piece (oldest reused when the pool is full). Returns its entity id. */
  spawn(s: DebrisSpawn): EntityId | null {
    const shape = s.shape ?? "box";
    const pool = this.pools.get(shape);
    if (!pool || pool.length === 0) return null;
    let b = pool.find((x) => !x.alive);
    if (!b) b = pool.reduce((a, c) => (c.age > a.age ? c : a));
    this.setup(b, s);
    if (!this.bodies.includes(b)) this.bodies.push(b);
    const mesh = this.scene?.get(b.id)?.components[Tag.Mesh];
    if (mesh) {
      mesh.visible = true;
      if (mesh.material.kind === "pbr") {
        const c = s.color ?? [0.4, 0.3, 0.2];
        mesh.material = { kind: "pbr", baseColor: [c[0], c[1], c[2]], metallic: s.metallic ?? 0, roughness: s.roughness ?? 0.85, ...(s.emissive ? { emissive: [s.emissive[0], s.emissive[1], s.emissive[2]] as Vec3 } : {}) };
      }
    }
    this.spawned++;
    this.write(b);
    return b.id;
  }

  /**
   * Throw an entity the game owns (a floor weapon): it tumbles from `at` with `vel` / `spin`, and
   * once at rest eases to `settle` (the sim's authoritative position / facing) if given. Calling it
   * again for the same entity restarts it.
   */
  launch(id: EntityId, s: Omit<DebrisSpawn, "life" | "color"> & { settle?: { at: Vec3; rot: readonly [number, number, number, number] } }): void {
    let b = this.bodies.find((x) => x.id === id && !x.owned);
    if (!b) { b = this.blank(id, s.shape ?? "box", false); this.bodies.push(b); }
    this.setup(b, { ...s, life: Infinity });
    b.settle = s.settle ? { p: [s.settle.at[0], s.settle.at[1], s.settle.at[2]], q: [s.settle.rot[0], s.settle.rot[1], s.settle.rot[2], s.settle.rot[3]], t: 0 } : null;
    this.write(b);
  }

  /** Stop driving a game-owned entity (it is removed, picked up...). */
  release(id: EntityId): void {
    const i = this.bodies.findIndex((x) => x.id === id && !x.owned);
    if (i >= 0) this.bodies.splice(i, 1);
  }

  /** Is this game-owned entity still moving under the debris physics? */
  moving(id: EntityId): boolean {
    const b = this.bodies.find((x) => x.id === id);
    return !!b && b.alive && (!b.asleep || (b.settle !== null && b.settle.t < 1));
  }

  /** Live bodies (tests, HUD). */
  get live(): number {
    return this.bodies.filter((b) => b.alive).length;
  }

  /** A body's state (tests). */
  state(id: EntityId): { p: Vec3; q: readonly [number, number, number, number]; v: Vec3; asleep: boolean } | null {
    const b = this.bodies.find((x) => x.id === id);
    return b ? { p: [...b.p] as Vec3, q: [...b.q] as [number, number, number, number], v: [...b.v] as Vec3, asleep: b.asleep } : null;
  }

  update(dt: number, maxSubsteps = 6): void {
    if (dt <= 0) return;
    this.acc += dt;
    let n = 0;
    while (this.acc >= this.substep - 1e-9 && n < maxSubsteps) { this.acc -= this.substep; this.stepOnce(this.substep); n++; }
    if (n >= maxSubsteps) this.acc = Math.min(this.acc, this.substep);
    for (const b of this.bodies) if (b.alive) this.write(b);
  }

  private stepOnce(h: number): void {
    for (const b of this.bodies) {
      if (!b.alive) continue;
      b.age += h;
      if (b.owned && b.age > b.life) {
        // Sink away, then free the slot.
        b.p[1] -= h * 0.15;
        if (b.age > b.life + 1.5) { b.alive = false; const mesh = this.scene?.get(b.id)?.components[Tag.Mesh]; if (mesh) mesh.visible = false; this.scene?.setLocalTransform(b.id, [0, -50, 0], [0, 0, 0, 1], [0.001, 0.001, 0.001]); }
        continue;
      }
      if (b.asleep) {
        if (b.settle && b.settle.t < 1) {
          b.settle.t = Math.min(1, b.settle.t + h / 0.25);
          const u = b.settle.t, e = u * u * (3 - 2 * u);
          for (let k = 0; k < 3; k++) b.p[k] = b.p[k]! + (b.settle.p[k]! - b.p[k]!) * e;
          const s = b.q[0] * b.settle.q[0] + b.q[1] * b.settle.q[1] + b.q[2] * b.settle.q[2] + b.q[3] * b.settle.q[3] < 0 ? -1 : 1;
          const q: Q4 = [b.q[0] + (b.settle.q[0] * s - b.q[0]) * e, b.q[1] + (b.settle.q[1] * s - b.q[1]) * e, b.q[2] + (b.settle.q[2] * s - b.q[2]) * e, b.q[3] + (b.settle.q[3] * s - b.q[3]) * e];
          const l = Math.hypot(...q) || 1;
          b.q = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
        }
        continue;
      }
      b.v[1] -= this.gravity * h;
      // Light air drag on spin and speed.
      const ad = Math.exp(-0.05 * h), wd = Math.exp(-0.4 * h);
      for (let k = 0; k < 3; k++) { b.v[k] = b.v[k]! * ad; b.w[k] = b.w[k]! * wd; }
      for (let k = 0; k < 3; k++) b.p[k] = b.p[k]! + b.v[k]! * h;
      const wq: Q4 = [b.w[0], b.w[1], b.w[2], 0];
      const dq = qmul(wq, b.q);
      const q: Q4 = [b.q[0] + 0.5 * h * dq[0], b.q[1] + 0.5 * h * dq[1], b.q[2] + 0.5 * h * dq[2], b.q[3] + 0.5 * h * dq[3]];
      const l = Math.hypot(...q) || 1;
      b.q = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
      this.collide(b);
      const sp = Math.hypot(...b.v), sw = Math.hypot(...b.w);
      if (sp < 0.08 && sw < 0.25) { b.still += h; if (b.still > 0.35) { b.asleep = true; b.v = [0, 0, 0]; b.w = [0, 0, 0]; } }
      else b.still = 0;
    }
  }

  /** World inverse inertia applied to a vector: R diag(invI) R^T v. */
  private invIWorld(b: Body, v: V3): V3 {
    const l = qrot(qconj(b.q), v);
    return qrot(b.q, [l[0] * b.invI[0], l[1] * b.invI[1], l[2] * b.invI[2]]);
  }

  /** Contact points (world) of the body's shape against a half-space test. */
  private points(b: Body): V3[] {
    if (b.shape === "sphere") return [[b.p[0], b.p[1] - b.half[0], b.p[2]]];
    const out: V3[] = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const r = qrot(b.q, [sx * b.half[0], sy * b.half[1], sz * b.half[2]]);
      out.push([b.p[0] + r[0], b.p[1] + r[1], b.p[2] + r[2]]);
    }
    return out;
  }

  private impulse(b: Body, c: V3, n: V3, depth: number): void {
    const r: V3 = [c[0] - b.p[0], c[1] - b.p[1], c[2] - b.p[2]];
    const vc: V3 = [b.v[0] + b.w[1] * r[2] - b.w[2] * r[1], b.v[1] + b.w[2] * r[0] - b.w[0] * r[2], b.v[2] + b.w[0] * r[1] - b.w[1] * r[0]];
    const vn = dot(vc, n);
    if (vn < 0) {
      const rn = cross(r, n);
      const k = b.invMass + dot(cross(this.invIWorld(b, rn), r), n);
      const e = vn < -0.6 ? b.e : 0;
      const j = (-(1 + e) * vn) / Math.max(1e-6, k);
      for (let i = 0; i < 3; i++) b.v[i] = b.v[i]! + n[i]! * j * b.invMass;
      const dw = this.invIWorld(b, cross(r, [n[0] * j, n[1] * j, n[2] * j]));
      for (let i = 0; i < 3; i++) b.w[i] = b.w[i]! + dw[i]!;
      // Coulomb friction along the sliding direction.
      const vc2: V3 = [b.v[0] + b.w[1] * r[2] - b.w[2] * r[1], b.v[1] + b.w[2] * r[0] - b.w[0] * r[2], b.v[2] + b.w[0] * r[1] - b.w[1] * r[0]];
      const vn2 = dot(vc2, n);
      const vt: V3 = [vc2[0] - n[0] * vn2, vc2[1] - n[1] * vn2, vc2[2] - n[2] * vn2];
      const st = Math.hypot(...vt);
      if (st > 1e-5) {
        const t: V3 = [vt[0] / st, vt[1] / st, vt[2] / st];
        const kt = b.invMass + dot(cross(this.invIWorld(b, cross(r, t)), r), t);
        const jt = Math.max(-b.mu * j, -st / Math.max(1e-6, kt));
        for (let i = 0; i < 3; i++) b.v[i] = b.v[i]! + t[i]! * jt * b.invMass;
        const dwt = this.invIWorld(b, cross(r, [t[0] * jt, t[1] * jt, t[2] * jt]));
        for (let i = 0; i < 3; i++) b.w[i] = b.w[i]! + dwt[i]!;
      }
    }
    // Push out (most of the depth).
    for (let i = 0; i < 3; i++) b.p[i] = b.p[i]! + n[i]! * depth * 0.6;
  }

  private collide(b: Body): void {
    // Ground: sequential impulses over every corner touching it (a few passes so a box resting on a
    // face settles instead of rocking), then one push out by the deepest penetration.
    let dmax = 0;
    for (let pass = 0; pass < 4; pass++) {
      const pts = this.points(b);
      let any = false;
      for (const c of pts) {
        const d = this.groundY - c[1];
        if (d <= -0.002) continue;
        any = true;
        if (d > dmax) dmax = d;
        this.impulse(b, c, [0, 1, 0], 0);
      }
      if (!any) break;
    }
    if (dmax > 0) b.p[1] = b.p[1]! + dmax * 0.8;
    // Static boxes: a corner inside a box is pushed out through the nearest face.
    for (const bx of this.boxes) {
      const pts = this.points(b);
      for (const c of pts) {
        if (c[0] <= bx.min[0] || c[0] >= bx.max[0] || c[1] <= bx.min[1] || c[1] >= bx.max[1] || c[2] <= bx.min[2] || c[2] >= bx.max[2]) continue;
        const f = [c[0] - bx.min[0], bx.max[0] - c[0], c[1] - bx.min[1], bx.max[1] - c[1], c[2] - bx.min[2], bx.max[2] - c[2]];
        let k = 0;
        for (let i = 1; i < 6; i++) if (f[i]! < f[k]!) k = i;
        const n: V3 = [k === 0 ? -1 : k === 1 ? 1 : 0, k === 2 ? -1 : k === 3 ? 1 : 0, k === 4 ? -1 : k === 5 ? 1 : 0];
        this.impulse(b, c, n, f[k]!);
        break;
      }
    }
  }

  private write(b: Body): void {
    if (!this.scene) return;
    this.scene.setLocalTransform(b.id, b.p, b.q, b.owned ? b.scale : (this.scene.get(b.id)?.components[Tag.Transform]?.scale ?? b.scale));
  }

  /** Remove every pooled piece from view (a level change). Game-owned entities are released. */
  clear(): void {
    for (const b of this.bodies) {
      if (!b.owned) continue;
      b.alive = false;
      const mesh = this.scene?.get(b.id)?.components[Tag.Mesh];
      if (mesh) mesh.visible = false;
      this.scene?.setLocalTransform(b.id, [0, -50, 0], [0, 0, 0, 1], [0.001, 0.001, 0.001]);
    }
    for (let i = this.bodies.length - 1; i >= 0; i--) if (!this.bodies[i]!.owned) this.bodies.splice(i, 1);
  }

  dispose(): void {
    for (const list of this.pools.values()) for (const b of list) this.scene?.remove(b.id);
    this.bodies.length = 0;
  }
}
