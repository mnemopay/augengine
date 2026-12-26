/**
 * Ragdoll knock-outs for melee games (opt-in, phase 5).
 *
 *   humanoidRagdoll(solver, bones)  builds an engine ParticleRagdoll from any rig the engine maps
 *                                  to canonical humanoid bones (Quaternius, Mixamo, VRM, Unreal,
 *                                  Rigify, AugEngine auto-rig...): one particle per joint, bone
 *                                  links, torso braces, elbow / knee / neck limits, sized from the
 *                                  pose it starts in.
 *   HumanoidRagdoll                 the ragdoll bound to one character: begin() from the pose on
 *                                  screen (hit reaction) with the blow's momentum, step(), write()
 *                                  the particles back into the pose as bone rotations (hips and
 *                                  chest get a full frame, the rest are aimed), weighted for the
 *                                  blend in; snapshot() for the blend back to a get-up clip.
 *   RagdollPool                     the budget: at most `maxActive` ragdolls simulate at once
 *                                  (settled ones sleep and stop costing anything); the arena's
 *                                  static boxes (walls, stalls, railings) they collide with.
 *   blendPose(out, a, b, w)         per-bone nlerp / lerp of two local poses (blend in / out).
 *
 * The gameplay sim stays the authority on WHERE a body is: the ragdoll's hips are anchored to the
 * actor's (x, z) path with a spring that moves the whole body without deforming it, so a body that
 * bowls over two Tollmen in the sim is seen hitting them; the limbs fall freely.
 */
import { ParticleRagdoll, type RagdollBox, type RagdollLinkDef } from "../physics/ragdoll.js";
import { qfromto, qinv, qmul, qnorm, qrot, type PoseSolver, type Q4, type V3 } from "../characters/pose-solver.js";
import type { RigPose } from "../gameplay/anim-graph.js";
import type { BodyBones } from "./paired.js";

/** Particle indices of the humanoid ragdoll. */
export const RAG = {
  hips: 0, chest: 1, head: 2, headTop: 3,
  lShoulder: 4, lElbow: 5, lHand: 6, rShoulder: 7, rElbow: 8, rHand: 9,
  lHip: 10, lKnee: 11, lFoot: 12, rHip: 13, rKnee: 14, rFoot: 15,
} as const;
const N = 16;

/** The bone (slot) each particle sits on; headTop is virtual (above the head). */
function particleSlots(B: BodyBones): number[] {
  return [B.hips, B.chest, B.head, -1, B.lUpperArm, B.lLowerArm, B.lHand, B.rUpperArm, B.rLowerArm, B.rHand, B.lUpperLeg, B.lLowerLeg, B.lFoot, B.rUpperLeg, B.rLowerLeg, B.rFoot];
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Quaternion of an orthonormal frame given by its x and y axes (z = x cross y). */
function frameQuat(x: V3, y: V3): Q4 {
  const z = cross(x, y);
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q: Q4;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]; }
  return qnorm(q);
}

/** Orthonormal frame (x = right, y = up) from a right vector and a rough up vector. */
function frameOf(right: V3, up: V3): Q4 {
  const x = norm(right);
  const z = norm(cross(x, up));
  const y = cross(z, x);
  return frameQuat(x, y);
}

/**
 * A ParticleRagdoll laid out on a humanoid standing / posed as `positions` (16 world points in RAG
 * order). Lengths come from those positions, so any body size or proportion works.
 */
export function humanoidRagdoll(positions: ArrayLike<number>, height = 1.8): ParticleRagdoll {
  const P = (i: number): V3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  const d = (a: number, b: number) => len(sub(P(a), P(b)));
  const s = height / 1.8;
  const R = RAG;
  const links: RagdollLinkDef[] = [
    // Spine, neck, head.
    { a: R.hips, b: R.chest }, { a: R.chest, b: R.head }, { a: R.head, b: R.headTop }, { a: R.chest, b: R.headTop, stiffness: 0.6 },
    // Shoulder girdle and the torso box (braced so it does not shear).
    { a: R.lShoulder, b: R.rShoulder }, { a: R.chest, b: R.lShoulder }, { a: R.chest, b: R.rShoulder },
    { a: R.lHip, b: R.rHip }, { a: R.hips, b: R.lHip }, { a: R.hips, b: R.rHip },
    { a: R.lShoulder, b: R.lHip }, { a: R.rShoulder, b: R.rHip }, { a: R.lShoulder, b: R.rHip }, { a: R.rShoulder, b: R.lHip },
    { a: R.chest, b: R.lHip }, { a: R.chest, b: R.rHip }, { a: R.hips, b: R.lShoulder }, { a: R.hips, b: R.rShoulder },
    { a: R.head, b: R.lShoulder, stiffness: 0.5 }, { a: R.head, b: R.rShoulder, stiffness: 0.5 },
    // Limbs.
    { a: R.lShoulder, b: R.lElbow }, { a: R.lElbow, b: R.lHand }, { a: R.rShoulder, b: R.rElbow }, { a: R.rElbow, b: R.rHand },
    { a: R.lHip, b: R.lKnee }, { a: R.lKnee, b: R.lFoot }, { a: R.rHip, b: R.rKnee }, { a: R.rKnee, b: R.rFoot },
    // Limits: an elbow / knee cannot fold flat, the head cannot sink into the hips.
    { a: R.lShoulder, b: R.lHand, kind: "min", minLength: 0.42 * (d(R.lShoulder, R.lElbow) + d(R.lElbow, R.lHand)) },
    { a: R.rShoulder, b: R.rHand, kind: "min", minLength: 0.42 * (d(R.rShoulder, R.rElbow) + d(R.rElbow, R.rHand)) },
    { a: R.lHip, b: R.lFoot, kind: "min", minLength: 0.5 * (d(R.lHip, R.lKnee) + d(R.lKnee, R.lFoot)) },
    { a: R.rHip, b: R.rFoot, kind: "min", minLength: 0.5 * (d(R.rHip, R.rKnee) + d(R.rKnee, R.rFoot)) },
    { a: R.hips, b: R.headTop, kind: "min", minLength: 0.85 * d(R.hips, R.headTop) },
    { a: R.lFoot, b: R.rFoot, kind: "min", minLength: 0.08 * s }, { a: R.lKnee, b: R.rKnee, kind: "min", minLength: 0.1 * s },
  ];
  return new ParticleRagdoll({
    particles: [
      { name: "hips", radius: 0.13 * s, mass: 3 }, { name: "chest", radius: 0.14 * s, mass: 3 }, { name: "head", radius: 0.09 * s, mass: 1.2 }, { name: "headTop", radius: 0.11 * s, mass: 0.6 },
      { name: "lShoulder", radius: 0.07 * s }, { name: "lElbow", radius: 0.05 * s, mass: 0.6 }, { name: "lHand", radius: 0.05 * s, mass: 0.4 },
      { name: "rShoulder", radius: 0.07 * s }, { name: "rElbow", radius: 0.05 * s, mass: 0.6 }, { name: "rHand", radius: 0.05 * s, mass: 0.4 },
      { name: "lHip", radius: 0.09 * s, mass: 1.5 }, { name: "lKnee", radius: 0.06 * s }, { name: "lFoot", radius: 0.055 * s, mass: 0.6 },
      { name: "rHip", radius: 0.09 * s, mass: 1.5 }, { name: "rKnee", radius: 0.06 * s }, { name: "rFoot", radius: 0.055 * s, mass: 0.6 },
    ],
    links,
    // Knees bend forward. A character's right is -X when it faces +Z (engine convention), so
    // cross(hips -> right hip, hips -> chest) points backward: sign -1 gives "forward".
    hinges: [
      { j: R.lKnee, a: R.lHip, b: R.lFoot, o: R.hips, x: R.rHip, y: R.chest, sign: -1, min: 0.015 * s },
      { j: R.rKnee, a: R.rHip, b: R.rFoot, o: R.hips, x: R.rHip, y: R.chest, sign: -1, min: 0.015 * s },
    ],
    friction: 0.14,
    restitution: 0.12,
    // Limbs must not swing forever: a little air damping, more where the body touches the ground.
    airDrag: 0.55,
    contactDamping: 0.06,
    iterations: 5,
  });
}

/** Per-bone blend of two local poses into `out` (rotations nlerp on the short path, translations lerp). */
export function blendPose(out: RigPose, a: { t: ArrayLike<number>; r: ArrayLike<number> }, b: { t: ArrayLike<number>; r: ArrayLike<number> }, w: number): void {
  const n = out.r.length / 4;
  const u = Math.max(0, Math.min(1, w));
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = a.r[o]! * b.r[o]! + a.r[o + 1]! * b.r[o + 1]! + a.r[o + 2]! * b.r[o + 2]! + a.r[o + 3]! * b.r[o + 3]!;
    const sg = d < 0 ? -1 : 1;
    let x = a.r[o]! + (b.r[o]! * sg - a.r[o]!) * u, y = a.r[o + 1]! + (b.r[o + 1]! * sg - a.r[o + 1]!) * u, z = a.r[o + 2]! + (b.r[o + 2]! * sg - a.r[o + 2]!) * u, ww = a.r[o + 3]! + (b.r[o + 3]! * sg - a.r[o + 3]!) * u;
    const l = Math.hypot(x, y, z, ww) || 1;
    x /= l; y /= l; z /= l; ww /= l;
    out.r[o] = x; out.r[o + 1] = y; out.r[o + 2] = z; out.r[o + 3] = ww;
    const t = i * 3;
    for (let k = 0; k < 3; k++) out.t[t + k] = a.t[t + k]! + (b.t[t + k]! - a.t[t + k]!) * u;
  }
}

/** Static collision for every ragdoll in an arena (walls, props) and the simulation budget. */
export class RagdollPool {
  boxes: RagdollBox[] = [];
  private readonly active = new Set<string>();
  /** Ragdolls started / refused for lack of budget (tests, HUD). */
  started = 0;
  refused = 0;
  constructor(public maxActive = 3) {}

  /**
   * Collide with a box arena: every prop (x, z, half extents, height) plus the arena's four sides
   * as tall walls `wall` m thick.
   */
  setArena(a: { minX: number; maxX: number; minZ: number; maxZ: number; props: ReadonlyArray<{ x: number; z: number; hw: number; hd: number; h: number }> }, wall = 1): void {
    const H = 6;
    this.boxes = [
      ...a.props.map((p) => ({ min: [p.x - p.hw, 0, p.z - p.hd] as V3, max: [p.x + p.hw, p.h, p.z + p.hd] as V3 })),
      { min: [a.minX - wall - 0.3, 0, a.minZ - 40], max: [a.minX - 0.3, H, a.maxZ + 40] },
      { min: [a.maxX + 0.3, 0, a.minZ - 40], max: [a.maxX + wall + 0.3, H, a.maxZ + 40] },
    ];
  }

  get activeCount(): number {
    return this.active.size;
  }

  /** Ask to simulate `id` now (true = go). Already-active ids always get true. */
  request(id: string): boolean {
    if (this.active.has(id)) return true;
    if (this.active.size >= this.maxActive) { this.refused++; return false; }
    this.active.add(id);
    this.started++;
    return true;
  }

  release(id: string): void {
    this.active.delete(id);
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }
}

/** Options for HumanoidRagdoll.begin. */
export interface RagdollStart {
  /** Per-particle world velocity (flat xyz, RAG order), e.g. from the last frames of animation. */
  velocities?: ArrayLike<number>;
  /** The blow: horizontal knock velocity (m/s) the sim gave the body, and an upward pop (m/s). */
  knock: [number, number];
  pop?: number;
  /** Extra share of the knock the upper body gets (it topples away from the blow). Default 0.6. */
  topple?: number;
}

/**
 * One character's ragdoll. The view calls begin() when a knock-out / launch starts (from the pose
 * on screen), step() with game time, anchorTo() with the sim actor's position each frame, and
 * write() after the animation pass.
 */
export class HumanoidRagdoll {
  readonly slots: number[];
  ragdoll: ParticleRagdoll | null = null;
  /** Seconds since begin. */
  t = 0;
  private hipsFrame0: Q4 = [0, 0, 0, 1];
  private chestFrame0: Q4 = [0, 0, 0, 1];
  private hipsModel0: Q4 = [0, 0, 0, 1];
  private chestModel0: Q4 = [0, 0, 0, 1];
  /** Root rotation (yaw, plus a thrower's tilt) when the ragdoll started. */
  private rootQ0: Q4 = [0, 0, 0, 1];
  private headTopOffset = 0.2;
  private readonly footCarry: Array<{ off: V3; rot: Q4 } | null> = [null, null];
  /** Anchor offset: where the hips sit relative to the actor's position. */
  private anchorOff: [number, number] = [0, 0];

  constructor(readonly solver: PoseSolver, readonly bones: BodyBones, readonly height = 1.8) {
    this.slots = particleSlots(bones);
  }

  /** World positions of the 16 particles from the solver's current (bound) pose. */
  measure(out: Float64Array = new Float64Array(N * 3)): Float64Array {
    const S = this.solver, B = this.bones;
    for (let i = 0; i < N; i++) {
      const slot = this.slots[i]!;
      if (slot < 0) continue;
      const p = S.worldPos(slot);
      out[i * 3] = p[0]; out[i * 3 + 1] = p[1]; out[i * 3 + 2] = p[2];
    }
    // headTop: above the head along the neck -> head direction.
    const h = S.worldPos(B.head), nk = S.worldPos(B.neck !== B.head ? B.neck : B.chest);
    const up = norm(sub(h, nk));
    const k = this.headTopOffset;
    out[RAG.headTop * 3] = h[0] + up[0] * k; out[RAG.headTop * 3 + 1] = h[1] + up[1] * k; out[RAG.headTop * 3 + 2] = h[2] + up[2] * k;
    return out;
  }

  get active(): boolean {
    return this.ragdoll !== null;
  }

  get sleeping(): boolean {
    return !!this.ragdoll?.sleeping;
  }

  /** Start from the pose the solver is bound to now. `yaw`: the body's facing (root yaw). */
  begin(o: RagdollStart, boxes: RagdollBox[], yaw: number, actorX: number, actorZ: number): void {
    const S = this.solver, B = this.bones;
    this.headTopOffset = 0.2 * (this.height / 1.8);
    const p = this.measure();
    const r = humanoidRagdoll(p, this.height);
    r.boxes = boxes;
    const v = new Float64Array(N * 3);
    if (o.velocities) for (let i = 0; i < N * 3; i++) v[i] = Math.max(-6, Math.min(6, o.velocities[i]!));
    const top = 1 + (o.topple ?? 0.6);
    const upper = new Set<number>([RAG.chest, RAG.head, RAG.headTop, RAG.lShoulder, RAG.rShoulder, RAG.lElbow, RAG.rElbow, RAG.lHand, RAG.rHand]);
    for (let i = 0; i < N; i++) {
      const k = upper.has(i) ? top : i === RAG.lFoot || i === RAG.rFoot || i === RAG.lKnee || i === RAG.rKnee ? 0.55 : 1;
      v[i * 3] = v[i * 3]! + o.knock[0] * k;
      v[i * 3 + 1] = v[i * 3 + 1]! + (o.pop ?? 0) * (upper.has(i) ? 1.1 : 0.8);
      v[i * 3 + 2] = v[i * 3 + 2]! + o.knock[1] * k;
    }
    r.setPositions(p, v);
    this.ragdoll = r;
    this.t = 0;
    const yq: Q4 = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    this.rootQ0 = S.root.tilt ? qmul(yq, S.root.tilt) : yq;
    this.hipsFrame0 = this.hipsFrame();
    this.chestFrame0 = this.chestFrame();
    this.hipsModel0 = S.modelRot(B.hips);
    this.chestModel0 = S.modelRot(B.chest);
    this.anchorOff = [p[0]! - actorX, p[2]! - actorZ];
    // Rigs whose feet are detached IK bones: carry each foot with its shin.
    const legs: Array<[number, number]> = [[B.lLowerLeg, B.lFoot], [B.rLowerLeg, B.rFoot]];
    legs.forEach(([lo, ft], i) => {
      if (S.rig.parent[ft] === lo) { this.footCarry[i] = null; return; }
      const inv = qinv(S.modelRot(lo));
      this.footCarry[i] = { off: qrot(inv, sub(S.modelPos(ft), S.modelPos(lo))), rot: qmul(inv, S.modelRot(ft)) };
    });
  }

  end(): void {
    this.ragdoll = null;
  }

  /**
   * Keep the hips on the sim actor's path (position + velocity, m and m/s) while the body flies;
   * once the flight is over (`release` s, or the sim's knock has died away) the anchor lets go and
   * the body stays where it lies, so it can settle and sleep (the get-up blend re-aligns it).
   */
  anchorTo(x: number, z: number, vx: number, vz: number, k = 26, c = 9, release = 0.7): void {
    const r = this.ragdoll;
    if (!r) return;
    if (this.t > release || (this.t > 0.25 && Math.hypot(vx, vz) < 0.6)) { r.anchor = null; return; }
    r.anchor = { particle: RAG.hips, x: x + this.anchorOff[0], z: z + this.anchorOff[1], vx, vz, k, c };
  }

  step(dt: number): void {
    if (!this.ragdoll || dt <= 0) return;
    this.t += dt;
    this.ragdoll.step(dt);
  }

  /** Hit a lying body (a stomp): push the nearest particle to `at` along `dir`. */
  impulse(at: V3, dir: V3, speed: number): void {
    const r = this.ragdoll;
    if (!r) return;
    let best = 0, bd = Infinity;
    for (let i = 0; i < N; i++) { const q = r.position(i); const dd = Math.hypot(q[0] - at[0], q[1] - at[1], q[2] - at[2]); if (dd < bd) { bd = dd; best = i; } }
    const l = len(dir) || 1;
    r.addVelocity(best, [(dir[0] / l) * speed, (dir[1] / l) * speed, (dir[2] / l) * speed]);
  }

  private P(i: number): V3 {
    return this.ragdoll!.position(i);
  }

  private hipsFrame(): Q4 {
    return frameOf(sub(this.P(RAG.rHip), this.P(RAG.lHip)), sub(this.P(RAG.chest), this.P(RAG.hips)));
  }

  private chestFrame(): Q4 {
    return frameOf(sub(this.P(RAG.rShoulder), this.P(RAG.lShoulder)), sub(this.P(RAG.headTop), this.P(RAG.chest)));
  }

  /**
   * Write the ragdoll into the solver's pose: hips and chest from their particle frames (full
   * orientation), every other bone aimed at its child particle. `sink` lowers the body (m, a KO'd
   * body sinking away). The solver must be bound to the pose to overwrite.
   */
  write(sink = 0): void {
    const r = this.ragdoll;
    if (!r) return;
    const S = this.solver, B = this.bones;
    const curYaw = S.root.yaw;
    const yq: Q4 = [0, Math.sin(curYaw / 2), 0, Math.cos(curYaw / 2)];
    const rootQ: Q4 = S.root.tilt ? qmul(yq, S.root.tilt) : yq;
    const toM = (p: V3): V3 => S.toModel([p[0], p[1] - sink, p[2]]);
    // World rotation delta of a frame since begin, expressed in model space for the current root.
    const modelRotFrom = (frame: Q4, frame0: Q4, model0: Q4): Q4 => {
      const dWorld = qmul(frame, qinv(frame0));
      const world0 = qmul(this.rootQ0, model0);
      return qnorm(qmul(qinv(rootQ), qmul(dWorld, world0)));
    };
    S.setModelRot(B.hips, modelRotFrom(this.hipsFrame(), this.hipsFrame0, this.hipsModel0));
    S.setModelPos(B.hips, toM(this.P(RAG.hips)));
    if (B.spine !== B.chest) S.aim(B.spine, B.chest, toM(this.P(RAG.chest)));
    S.setModelRot(B.chest, modelRotFrom(this.chestFrame(), this.chestFrame0, this.chestModel0));
    if (B.neck !== B.head) S.aim(B.neck, B.head, toM(this.P(RAG.head)));
    // Head: point its bone axis (+Y in bone space on every supported rig) at the head-top particle.
    {
      const from = qrot(S.modelRot(B.head), [0, 1, 0]);
      const hp = S.modelPos(B.head), tp = toM(this.P(RAG.headTop));
      const to = sub(tp, hp);
      if (len(to) > 1e-6) S.rotateModel(B.head, qfromto(from, to), 1);
    }
    S.aim(B.lUpperArm, B.lLowerArm, toM(this.P(RAG.lElbow)));
    S.aim(B.lLowerArm, B.lHand, toM(this.P(RAG.lHand)));
    S.aim(B.rUpperArm, B.rLowerArm, toM(this.P(RAG.rElbow)));
    S.aim(B.rLowerArm, B.rHand, toM(this.P(RAG.rHand)));
    this.leg(0, B.lUpperLeg, B.lLowerLeg, B.lFoot, toM(this.P(RAG.lKnee)), toM(this.P(RAG.lFoot)));
    this.leg(1, B.rUpperLeg, B.rLowerLeg, B.rFoot, toM(this.P(RAG.rKnee)), toM(this.P(RAG.rFoot)));
  }

  private leg(side: number, up: number, lo: number, ft: number, knee: V3, foot: V3): void {
    const S = this.solver;
    const carry = this.footCarry[side];
    const place = () => {
      if (!carry) return;
      const q = S.modelRot(lo), p = S.modelPos(lo), o = qrot(q, carry.off);
      S.setModelPos(ft, [p[0] + o[0], p[1] + o[1], p[2] + o[2]]);
      S.setModelRot(ft, qmul(q, carry.rot));
    };
    S.aim(up, lo, knee);
    place();
    S.aim(lo, ft, foot);
    place();
  }

  /** Copy the solver's pose (local TRS) for a blend. */
  snapshot(pose: RigPose): { t: Float32Array; r: Float32Array } {
    return { t: Float32Array.from(pose.t), r: Float32Array.from(pose.r) };
  }

  /** Where the body lies: hips (world) and the hips -> head direction on the ground (unit x, z). */
  lying(): { hips: V3; axis: [number, number]; faceUp: boolean } | null {
    const r = this.ragdoll;
    if (!r) return null;
    const h = r.position(RAG.hips), t = r.position(RAG.headTop);
    const ax = t[0] - h[0], az = t[2] - h[2];
    const l = Math.hypot(ax, az) || 1;
    // Chest front: up x right (right is -X for a body facing +Z, so this is +Z, the front).
    const right = sub(r.position(RAG.rShoulder), r.position(RAG.lShoulder)), up = sub(t, r.position(RAG.chest));
    const front = cross(norm(up), norm(right));
    return { hips: h, axis: [ax / l, az / l], faceUp: front[1] > 0 };
  }
}
