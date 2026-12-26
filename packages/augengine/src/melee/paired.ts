/**
 * Paired-move contact: make two bodies actually touch. Neither CC0 packs nor phone mocap give
 * matched two-person animations, so paired moves are a base clip per body plus IK built here:
 * the attacker's hands land on the victim's collar / neck / wrist, a knee or foot lands on the
 * victim's middle, the victim's hands grip the attacker's forearms, and the victim's spine bends
 * toward (or away from) the contact point. Bones are found through the engine's canonical
 * humanoid names, so any supported rig works.
 */
import { qinv, qmul, qrot, type PoseSolver, type V3 } from "../characters/pose-solver.js";

export interface BodyBones {
  hips: number; spine: number; chest: number; neck: number; head: number;
  lUpperArm: number; lLowerArm: number; lHand: number;
  rUpperArm: number; rLowerArm: number; rHand: number;
  lUpperLeg: number; lLowerLeg: number; lFoot: number;
  rUpperLeg: number; rLowerLeg: number; rFoot: number;
}

export function bodyBones(s: PoseSolver): BodyBones {
  const h = (b: Parameters<PoseSolver["humanoid"]>[0]) => {
    const i = s.humanoid(b);
    if (i < 0) throw new Error(`melee: rig has no ${b}`);
    return i;
  };
  const chest = s.humanoid("upperChest") >= 0 ? s.humanoid("upperChest") : h("chest");
  return {
    hips: h("hips"), spine: h("spine"), chest, neck: s.humanoid("neck") >= 0 ? h("neck") : h("head"), head: h("head"),
    lUpperArm: h("leftUpperArm"), lLowerArm: h("leftLowerArm"), lHand: h("leftHand"),
    rUpperArm: h("rightUpperArm"), rLowerArm: h("rightLowerArm"), rHand: h("rightHand"),
    lUpperLeg: h("leftUpperLeg"), lLowerLeg: h("leftLowerLeg"), lFoot: h("leftFoot"),
    rUpperLeg: h("rightUpperLeg"), rLowerLeg: h("rightLowerLeg"), rFoot: h("rightFoot"),
  };
}

export type BodyPoint = "head" | "face" | "chest" | "belly" | "collarL" | "collarR" | "neckBack" | "hips" | "wristL" | "wristR";

const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** A world-space point on a body (from its current pose). `facing` = the body's yaw. */
export function bodyPoint(s: PoseSolver, b: BodyBones, where: BodyPoint, facing: number, depth = 0.1): V3 {
  const fx = Math.sin(facing) * depth, fz = Math.cos(facing) * depth;
  switch (where) {
    case "head": return s.worldPos(b.head).map((v, i) => v + (i === 1 ? 0.08 : 0)) as V3;
    case "face": { const p = s.worldPos(b.head); return [p[0] + fx * 1.2, p[1] + 0.08, p[2] + fz * 1.2]; }
    case "chest": { const p = s.worldPos(b.chest); return [p[0] + fx, p[1], p[2] + fz]; }
    case "belly": { const p = lerp3(s.worldPos(b.spine), s.worldPos(b.hips), 0.3); return [p[0] + fx * 1.1, p[1], p[2] + fz * 1.1]; }
    case "collarL": { const p = lerp3(s.worldPos(b.lUpperArm), s.worldPos(b.neck), 0.45); return [p[0] + fx * 0.6, p[1], p[2] + fz * 0.6]; }
    case "collarR": { const p = lerp3(s.worldPos(b.rUpperArm), s.worldPos(b.neck), 0.45); return [p[0] + fx * 0.6, p[1], p[2] + fz * 0.6]; }
    case "neckBack": { const p = s.worldPos(b.neck); return [p[0] - fx * 0.9, p[1] + 0.03, p[2] - fz * 0.9]; }
    case "hips": return s.worldPos(b.hips);
    case "wristL": return s.worldPos(b.lHand);
    case "wristR": return s.worldPos(b.rHand);
  }
}

/** Reach a hand to a world point (two-bone IK on the arm), weight 0..1. Returns the miss distance. */
export function reachHand(s: PoseSolver, b: BodyBones, side: "L" | "R", goal: readonly number[], weight: number, pole?: readonly number[]): number {
  if (weight <= 0) return Infinity;
  return side === "L" ? s.twoBone(b.lUpperArm, b.lLowerArm, b.lHand, goal, weight, pole) : s.twoBone(b.rUpperArm, b.rLowerArm, b.rHand, goal, weight, pole);
}

/**
 * Reach a foot (or, with the knee as the tip, a knee) to a world point. Rigs that drive the feet as
 * detached IK bones (the foot is not a child of the shin - Quaternius / Blender "IK feet") would
 * leave the foot where the clip put it while the leg bends away; there the foot is carried with
 * the shin, rigidly, as if it were attached, so the whole leg reaches the goal.
 */
export function reachFoot(s: PoseSolver, b: BodyBones, side: "L" | "R", goal: readonly number[], weight: number, pole?: readonly number[]): number {
  if (weight <= 0) return Infinity;
  const up = side === "L" ? b.lUpperLeg : b.rUpperLeg, lo = side === "L" ? b.lLowerLeg : b.rLowerLeg, ft = side === "L" ? b.lFoot : b.rFoot;
  const detached = ft >= 0 && lo >= 0 && s.rig.parent[ft] !== lo;
  let offL: V3 | null = null, rotL: number[] | null = null;
  if (detached) {
    const inv = qinv(s.modelRot(lo)), pLo = s.modelPos(lo), pF = s.modelPos(ft);
    offL = qrot(inv, [pF[0] - pLo[0], pF[1] - pLo[1], pF[2] - pLo[2]]);
    rotL = qmul(inv, s.modelRot(ft));
  }
  const miss = s.twoBone(up, lo, ft, goal, weight, pole);
  if (!offL || !rotL) return miss;
  const qLo = s.modelRot(lo), pLo = s.modelPos(lo), o = qrot(qLo, offL);
  s.setModelPos(ft, [pLo[0] + o[0], pLo[1] + o[1], pLo[2] + o[2]]);
  s.setModelRot(ft, qmul(qLo, rotL));
  const tip = s.worldPos(ft);
  return Math.hypot(tip[0] - goal[0]!, tip[1] - goal[1]!, tip[2] - goal[2]!);
}

/** Bend the spine chain toward a world direction by `angle` (rad), spread over spine/chest/neck. */
export function bendToward(s: PoseSolver, b: BodyBones, dirX: number, dirZ: number, angle: number, spread: [number, number, number] = [0.35, 0.45, 0.2]): void {
  if (Math.abs(angle) < 1e-4) return;
  const l = Math.hypot(dirX, dirZ) || 1;
  const axis = [dirZ / l, 0, -dirX / l];
  s.rotateWorldAxis(b.spine, axis, angle * spread[0]);
  s.rotateWorldAxis(b.chest, axis, angle * spread[1]);
  s.rotateWorldAxis(b.neck, axis, angle * spread[2]);
}

/** A 0..1 weight that rises over `rise`, holds, and falls over `fall` around [t0, t1]. */
export function envelope(t: number, t0: number, t1: number, rise = 0.06, fall = 0.1): number {
  if (t < t0 - rise || t > t1 + fall) return 0;
  if (t < t0) return 1 - (t0 - t) / rise;
  if (t > t1) return 1 - (t - t1) / fall;
  return 1;
}

/** A bell around `at` (peaks at 1, zero beyond +/- width). */
export function bell(t: number, at: number, width: number): number {
  const u = Math.abs(t - at) / width;
  return u >= 1 ? 0 : 0.5 + 0.5 * Math.cos(u * Math.PI);
}
