/**
 * PoseSolver: procedural layer on top of the animation graph's pose (AnimGraph.pose, local TRS per glTF
 * node). Forward kinematics, two-bone IK (the engine's exact `solveTwoBoneWorld`), and bone
 * rotations given in world space - everything the paired moves need so that two bodies actually
 * connect (a hand on a collar, a knee in a stomach, a face into a shutter).
 *
 * The maths runs in the character's MODEL space (the glTF root's local space, before the
 * per-archetype build scale) where every transform is a rotation + uniform scale; world points
 * are mapped in and out through the instance root's TRS, so a widened (non-uniformly scaled) build never shears the IK.
 * Allocation-free per frame except for small tuples.
 */
import { solveTwoBoneWorld } from "./ik-runtime.js";
import type { AnimRig, RigPose } from "../gameplay/anim-graph.js";
import { humanoidBoneOf, type HumanoidBone } from "./humanoid.js";

export type V3 = [number, number, number];
export type Q4 = [number, number, number, number];

// -- quaternion / matrix helpers --------------------------------------------------------

export const qmul = (a: readonly number[], b: readonly number[]): Q4 => [
  a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
  a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
  a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
  a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];
export const qinv = (q: readonly number[]): Q4 => [-q[0]!, -q[1]!, -q[2]!, q[3]!];
export function qnorm(q: readonly number[]): Q4 {
  const l = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  return [q[0]! / l, q[1]! / l, q[2]! / l, q[3]! / l];
}
export function qaxis(axis: readonly number[], angle: number): Q4 {
  const l = Math.hypot(axis[0]!, axis[1]!, axis[2]!) || 1;
  const s = Math.sin(angle / 2) / l;
  return [axis[0]! * s, axis[1]! * s, axis[2]! * s, Math.cos(angle / 2)];
}
/** nlerp from identity toward q by w (0..1). */
export function qscale(q: readonly number[], w: number): Q4 {
  const s = q[3]! < 0 ? -1 : 1;
  return qnorm([q[0]! * s * w, q[1]! * s * w, q[2]! * s * w, 1 + (q[3]! * s - 1) * w]);
}
export function qslerpish(a: readonly number[], b: readonly number[], w: number): Q4 {
  const d = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!;
  const s = d < 0 ? -1 : 1;
  return qnorm([a[0]! + (b[0]! * s - a[0]!) * w, a[1]! + (b[1]! * s - a[1]!) * w, a[2]! + (b[2]! * s - a[2]!) * w, a[3]! + (b[3]! * s - a[3]!) * w]);
}
export function qrot(q: readonly number[], v: readonly number[]): V3 {
  const [x, y, z, w] = q as Q4;
  const ix = w * v[0]! + y * v[2]! - z * v[1]!, iy = w * v[1]! + z * v[0]! - x * v[2]!, iz = w * v[2]! + x * v[1]! - y * v[0]!, iw = -x * v[0]! - y * v[1]! - z * v[2]!;
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
/** Shortest rotation taking direction a onto direction b. */
export function qfromto(a: readonly number[], b: readonly number[]): Q4 {
  const la = Math.hypot(a[0]!, a[1]!, a[2]!) || 1, lb = Math.hypot(b[0]!, b[1]!, b[2]!) || 1;
  const ax = a[0]! / la, ay = a[1]! / la, az = a[2]! / la, bx = b[0]! / lb, by = b[1]! / lb, bz = b[2]! / lb;
  const d = ax * bx + ay * by + az * bz;
  if (d < -0.99999) {
    const p = Math.abs(ax) < 0.9 ? [0, -az, ay] : [az, 0, -ax];
    return qaxis(p, Math.PI);
  }
  return qnorm([ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx, 1 + d]);
}

function trsInto(o: Float64Array, off: number, t: ArrayLike<number>, to: number, r: ArrayLike<number>, ro: number, s: ArrayLike<number>, so: number): void {
  const x = r[ro]!, y = r[ro + 1]!, z = r[ro + 2]!, w = r[ro + 3]!;
  const sx = s[so]!, sy = s[so + 1]!, sz = s[so + 2]!;
  o[off] = (1 - 2 * (y * y + z * z)) * sx; o[off + 1] = 2 * (x * y + z * w) * sx; o[off + 2] = 2 * (x * z - y * w) * sx; o[off + 3] = 0;
  o[off + 4] = 2 * (x * y - z * w) * sy; o[off + 5] = (1 - 2 * (x * x + z * z)) * sy; o[off + 6] = 2 * (y * z + x * w) * sy; o[off + 7] = 0;
  o[off + 8] = 2 * (x * z + y * w) * sz; o[off + 9] = 2 * (y * z - x * w) * sz; o[off + 10] = (1 - 2 * (x * x + y * y)) * sz; o[off + 11] = 0;
  o[off + 12] = t[to]!; o[off + 13] = t[to + 1]!; o[off + 14] = t[to + 2]!; o[off + 15] = 1;
}

function mulInto(o: Float64Array, oo: number, a: Float64Array, ao: number, b: Float64Array, bo: number): void {
  for (let c = 0; c < 4; c++) {
    const b0 = b[bo + c * 4]!, b1 = b[bo + c * 4 + 1]!, b2 = b[bo + c * 4 + 2]!, b3 = b[bo + c * 4 + 3]!;
    for (let r = 0; r < 4; r++) o[oo + c * 4 + r] = a[ao + r]! * b0 + a[ao + 4 + r]! * b1 + a[ao + 8 + r]! * b2 + a[ao + 12 + r]! * b3;
  }
}

function quatOfMat(m: Float64Array, o: number): Q4 {
  const sx = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!) || 1, sy = Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!) || 1, sz = Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!) || 1;
  const r00 = m[o]! / sx, r10 = m[o + 1]! / sx, r20 = m[o + 2]! / sx, r01 = m[o + 4]! / sy, r11 = m[o + 5]! / sy, r21 = m[o + 6]! / sy, r02 = m[o + 8]! / sz, r12 = m[o + 9]! / sz, r22 = m[o + 10]! / sz;
  const tr = r00 + r11 + r22;
  let q: Q4;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s, 0.25 * s]; }
  else if (r00 > r11 && r00 > r22) { const s = Math.sqrt(1 + r00 - r11 - r22) * 2; q = [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s]; }
  else if (r11 > r22) { const s = Math.sqrt(1 + r11 - r00 - r22) * 2; q = [(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s]; }
  else { const s = Math.sqrt(1 + r22 - r00 - r11) * 2; q = [(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s]; }
  return qnorm(q);
}

/** The instance root's placement: position, yaw and per-axis scale (CHARACTER_SCALE x build). */
export interface RootXform { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tilt?: Q4 }

export class PoseSolver {
  private readonly w: Float64Array;
  private readonly ok: Uint8Array;
  private readonly scratch = new Float64Array(16);
  pose!: RigPose;
  root: RootXform = { x: 0, y: 0, z: 0, yaw: 0, sx: 1, sy: 1, sz: 1 };

  constructor(readonly rig: AnimRig) {
    const n = rig.names.length;
    this.w = new Float64Array(n * 16);
    this.ok = new Uint8Array(n);
  }

  slot(name: string): number {
    const i = this.rig.names.indexOf(name);
    if (i < 0) throw new Error(`PoseSolver: no bone ${name}`);
    return i;
  }

  /** Slot of a canonical humanoid bone ("leftHand", "spine", ...) on any supported rig naming, or -1. */
  humanoid(bone: HumanoidBone): number {
    return this.rig.names.findIndex((n) => humanoidBoneOf(n) === bone);
  }

  bind(pose: RigPose, root: RootXform): void {
    this.pose = pose;
    this.root = root;
    this.ok.fill(0);
  }

  invalidate(): void {
    this.ok.fill(0);
  }

  private model(i: number): number {
    if (this.ok[i]) return i * 16;
    const p = this.rig.parent[i]!;
    const off = i * 16;
    // Parent first: the recursion reuses `scratch`.
    const po = p >= 0 ? this.model(p) : -1;
    trsInto(this.scratch, 0, this.pose.t, i * 3, this.pose.r, i * 4, this.pose.s, i * 3);
    if (po >= 0) mulInto(this.w, off, this.w, po, this.scratch, 0);
    else this.w.set(this.scratch, off);
    this.ok[i] = 1;
    return off;
  }

  /** Model-space position of a bone's head. */
  modelPos(i: number): V3 {
    const o = this.model(i);
    return [this.w[o + 12]!, this.w[o + 13]!, this.w[o + 14]!];
  }

  /** Model-space rotation of a bone. */
  modelRot(i: number): Q4 {
    return quatOfMat(this.w, this.model(i));
  }

  /** Model-space position of a point given in a bone's local frame. */
  modelPoint(i: number, local: readonly number[]): V3 {
    const o = this.model(i), m = this.w;
    return [
      m[o]! * local[0]! + m[o + 4]! * local[1]! + m[o + 8]! * local[2]! + m[o + 12]!,
      m[o + 1]! * local[0]! + m[o + 5]! * local[1]! + m[o + 9]! * local[2]! + m[o + 13]!,
      m[o + 2]! * local[0]! + m[o + 6]! * local[1]! + m[o + 10]! * local[2]! + m[o + 14]!,
    ];
  }

  /** Uniform scale of a bone's model matrix (e.g. 100 under a Blender/FBX armature). */
  modelScale(i: number): number {
    const o = this.model(i), m = this.w;
    return Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!);
  }

  /** Model -> world. */
  toWorld(p: readonly number[]): V3 {
    const r = this.root;
    let v: V3 = [p[0]! * r.sx, p[1]! * r.sy, p[2]! * r.sz];
    if (r.tilt) v = qrot(r.tilt, v);
    const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
    return [r.x + v[0] * c + v[2] * s, r.y + v[1], r.z - v[0] * s + v[2] * c];
  }

  /** World -> model. */
  toModel(p: readonly number[]): V3 {
    const r = this.root;
    const dx = p[0]! - r.x, dy = p[1]! - r.y, dz = p[2]! - r.z;
    const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
    let v: V3 = [dx * c - dz * s, dy, dx * s + dz * c];
    if (r.tilt) v = qrot(qinv(r.tilt), v);
    return [v[0] / r.sx, v[1] / r.sy, v[2] / r.sz];
  }

  /** World-space direction -> model space (rotation only; ignores the non-uniform scale). */
  dirToModel(d: readonly number[]): V3 {
    const r = this.root;
    const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
    let v: V3 = [d[0]! * c - d[2]! * s, d[1]!, d[0]! * s + d[2]! * c];
    if (r.tilt) v = qrot(qinv(r.tilt), v);
    return v;
  }

  worldPos(i: number): V3 {
    return this.toWorld(this.modelPos(i));
  }

  /** Set a bone's model-space rotation (rewrites its local rotation). */
  setModelRot(i: number, q: readonly number[]): void {
    const p = this.rig.parent[i]!;
    const parentRot = p >= 0 ? this.modelRot(p) : ([0, 0, 0, 1] as Q4);
    const local = qnorm(qmul(qinv(parentRot), q));
    this.pose.r[i * 4] = local[0]; this.pose.r[i * 4 + 1] = local[1]; this.pose.r[i * 4 + 2] = local[2]; this.pose.r[i * 4 + 3] = local[3];
    this.invalidate();
  }

  /** Rotate a bone by a model-space delta (about its own head), weighted 0..1. */
  rotateModel(i: number, delta: readonly number[], weight = 1): void {
    if (weight <= 0) return;
    this.setModelRot(i, qmul(qscale(delta, Math.min(1, weight)), this.modelRot(i)));
  }

  /** Rotate a bone by a WORLD-space axis/angle (e.g. lean the spine away from a punch). */
  rotateWorldAxis(i: number, worldAxis: readonly number[], angle: number): void {
    if (Math.abs(angle) < 1e-5) return;
    this.rotateModel(i, qaxis(this.dirToModel(worldAxis), angle), 1);
  }

  /** Set a bone's local translation so its head lands on a model-space point. */
  setModelPos(i: number, p: readonly number[]): void {
    const par = this.rig.parent[i]!;
    let local: V3 = [p[0]!, p[1]!, p[2]!];
    if (par >= 0) {
      const o = this.model(par), m = this.w;
      // Inverse of an (R * uniform s) + t matrix.
      const sx = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!) || 1;
      const s2 = sx * sx;
      const dx = p[0]! - m[o + 12]!, dy = p[1]! - m[o + 13]!, dz = p[2]! - m[o + 14]!;
      local = [(m[o]! * dx + m[o + 1]! * dy + m[o + 2]! * dz) / s2, (m[o + 4]! * dx + m[o + 5]! * dy + m[o + 6]! * dz) / s2, (m[o + 8]! * dx + m[o + 9]! * dy + m[o + 10]! * dz) / s2];
    }
    this.pose.t[i * 3] = local[0]; this.pose.t[i * 3 + 1] = local[1]; this.pose.t[i * 3 + 2] = local[2];
    this.invalidate();
  }

  /**
   * Two-bone IK toward a WORLD goal, blended with the animated pose by `weight`.
   * `pole`: world point the elbow / knee should bend toward (optional).
   * Returns how far (world metres) the tip ended from the goal.
   */
  twoBone(a: number, b: number, c: number, goalWorld: readonly number[], weight: number, poleWorld?: readonly number[]): number {
    if (weight <= 0) return Infinity;
    const goal = this.toModel(goalWorld);
    const pa = this.modelPos(a), pb = this.modelPos(b), pc = this.modelPos(c);
    const g: V3 = [pc[0] + (goal[0] - pc[0]) * weight, pc[1] + (goal[1] - pc[1]) * weight, pc[2] + (goal[2] - pc[2]) * weight];
    const sol = solveTwoBoneWorld(pa, pb, pc, g, poleWorld ? this.toModel(poleWorld) : undefined);
    const ra = this.modelRot(a), rb = this.modelRot(b);
    const newA = qmul(sol.rootDelta, ra);
    const newB = qmul(sol.midDelta, qmul(sol.rootDelta, rb));
    this.setModelRot(a, newA);
    this.setModelRot(b, newB);
    const tip = this.worldPos(c);
    return Math.hypot(tip[0] - goalWorld[0]!, tip[1] - goalWorld[1]!, tip[2] - goalWorld[2]!);
  }

  /** Aim a bone so the direction to `childSlot` points at a model-space target. */
  aim(i: number, childSlot: number, targetModel: readonly number[], weight = 1): void {
    const a = this.modelPos(i), b = this.modelPos(childSlot);
    const from: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const to: V3 = [targetModel[0]! - a[0], targetModel[1]! - a[1], targetModel[2]! - a[2]];
    if (Math.hypot(...to) < 1e-6 || Math.hypot(...from) < 1e-6) return;
    this.rotateModel(i, qfromto(from, to), weight);
  }

  /** Copy the pose's local transforms of slots out (snapshots for blends). */
  snapshot(out?: { t: Float32Array; r: Float32Array }): { t: Float32Array; r: Float32Array } {
    const o = out ?? { t: new Float32Array(this.pose.t.length), r: new Float32Array(this.pose.r.length) };
    o.t.set(this.pose.t);
    o.r.set(this.pose.r);
    return o;
  }
}
