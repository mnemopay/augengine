/**
 * Ragdoll knock-outs (phase 5): the humanoid ragdoll works on any rig the engine maps to canonical
 * bones (two different rigs below), keeps the blow's direction, lies on the ground, writes back
 * into the pose so the shown bones sit on the particles (detached IK feet included), and the pool
 * caps how many simulate at once.
 */
import { describe, expect, it } from "vitest";
import { copyPose, createAnimRig, createPose, type AnimRigNode } from "../gameplay/anim-graph.js";
import { PoseSolver } from "../characters/pose-solver.js";
import { bodyBones } from "./paired.js";
import { HumanoidRagdoll, RAG, RagdollPool, blendPose } from "./ragdoll-ko.js";

type P3 = [number, number, number];
const sub = (a: readonly number[], b: readonly number[]): P3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];

/** Mixamo naming, metres, feet children of the shins. Facing +Z: the character's left is +X. */
function mixamo(): AnimRigNode[] {
  const n = (name: string, t: P3, children: number[] = []): AnimRigNode => ({ name: `mixamorig:${name}`, translation: t, children });
  return [
    n("Hips", [0, 1.0, 0], [1, 9, 12]),
    n("Spine", [0, 0.12, 0], [2]),
    n("Spine1", [0, 0.18, 0], [3, 5, 7]),
    n("Neck", [0, 0.2, 0], [4]),
    n("Head", [0, 0.1, 0]),
    n("LeftArm", [0.2, 0.15, 0], [6]), n("LeftForeArm", [0.27, 0, 0], [15]),
    n("RightArm", [-0.2, 0.15, 0], [8]), n("RightForeArm", [-0.27, 0, 0], [16]),
    n("LeftUpLeg", [0.1, -0.05, 0], [10]), n("LeftLeg", [0, -0.45, 0.01], [11]), n("LeftFoot", [0, -0.42, -0.01]),
    n("RightUpLeg", [-0.1, -0.05, 0], [13]), n("RightLeg", [0, -0.45, 0.01], [14]), n("RightFoot", [0, -0.42, -0.01]),
    n("LeftHand", [0.24, 0, 0]), n("RightHand", [-0.24, 0, 0]),
  ];
}

/** Blender / Rigify-style names under an x100 armature, feet as detached IK bones (children of the armature). */
function rigify(): AnimRigNode[] {
  const c = 0.0001; // centimetres under an x100 armature
  const n = (name: string, t: P3, children: number[] = []): AnimRigNode => ({ name, translation: [t[0] * c, t[1] * c, t[2] * c], children });
  return [
    { name: "Armature", scale: [100, 100, 100], children: [1, 12, 13] },
    n("Hips", [0, 104, 0], [2, 8, 10]),
    n("Spine", [0, 14, 0], [3]),
    n("Chest", [0, 20, 0], [4, 5, 7]),
    n("Head", [0, 28, 0]),
    n("UpperArm.L", [21, 14, 0], [6]), n("LowerArm.L", [29, 0, 0], [14]),
    n("UpperArm.R", [-21, 14, 0], [15]),
    n("UpperLeg.L", [11, -6, 0], [9]), n("LowerLeg.L", [0, -47, 1]),
    n("UpperLeg.R", [-11, -6, 0], [11]), n("LowerLeg.R", [0, -47, 1]),
    // Detached IK feet: world-space under the armature, not children of the shins.
    n("Foot.L", [11, 7, 0]), n("Foot.R", [-11, 7, 0]),
    n("Hand.L", [25, 0, 0]),
    n("LowerArm.R", [-29, 0, 0], [16]), n("Hand.R", [-25, 0, 0]),
  ];
}

function body(nodes: AnimRigNode[]) {
  const rig = createAnimRig(nodes);
  const pose = createPose(rig.names.length);
  copyPose(pose, rig.rest);
  const S = new PoseSolver(rig);
  S.bind(pose, { x: 0, y: 0, z: 0, yaw: 0, sx: 1, sy: 1, sz: 1 });
  return { rig, pose, S, B: bodyBones(S) };
}

for (const [label, nodes] of [["Mixamo rig", mixamo], ["Rigify-style rig (x100 armature, detached feet)", rigify]] as const) {
  describe(`HumanoidRagdoll on a ${label}`, () => {
    it("a backward knock-out falls backward, lies on the ground, and the written pose sits on the particles", () => {
      const { pose, S, B } = body(nodes());
      const hr = new HumanoidRagdoll(S, B, 1.8);
      const head0 = S.worldPos(B.head);
      expect(head0[1]).toBeGreaterThan(1.4);
      hr.begin({ knock: [0, -4.5], pop: 1.2 }, [], 0, 0, 0);
      // The sim slides the actor back ~0.65 m (knockback decaying like MeleeSim's exp(-7 t)).
      let z = 0, vz = -4.5;
      for (let i = 0; i < 150; i++) {
        z += vz / 60; vz *= Math.exp(-7 / 60);
        hr.anchorTo(0, z, 0, vz);
        hr.step(1 / 60);
        S.bind(pose, { x: 0, y: 0, z: 0, yaw: 0, sx: 1, sy: 1, sz: 1 });
        hr.write();
      }
      const r = hr.ragdoll!;
      const head = S.worldPos(B.head), hips = S.worldPos(B.hips);
      expect(head[1]).toBeLessThan(0.45);
      expect(head[2]).toBeLessThan(hips[2] + 0.1); // head toward the blow's direction (-Z)
      expect(head[2]).toBeLessThan(-0.4);
      // Shown bones on the particles: hips exactly, hands / feet / knees within a few cm.
      const near = (slot: number, p: number, tol: number) => {
        const a = S.worldPos(slot), b = r.position(p);
        expect(Math.hypot(...sub(a, b)), `${label} slot ${slot} vs particle ${p}`).toBeLessThan(tol);
      };
      near(B.hips, RAG.hips, 0.01);
      for (const [slot, p] of [[B.lLowerLeg, RAG.lKnee], [B.rLowerLeg, RAG.rKnee], [B.lLowerArm, RAG.lElbow], [B.rLowerArm, RAG.rElbow]] as const) near(slot, p, 0.06);
      for (const [slot, p] of [[B.lFoot, RAG.lFoot], [B.rFoot, RAG.rFoot], [B.lHand, RAG.lHand], [B.rHand, RAG.rHand]] as const) near(slot, p, 0.09);
      // Nothing under the floor.
      for (let i = 0; i < r.n; i++) expect(r.position(i)[1]).toBeGreaterThanOrEqual(r.radius[i]! - 1e-6);
      // Settled: it fell asleep within the 2.5 s (a sleeping ragdoll costs nothing; budget for iPhone).
      expect(r.sleeping).toBe(true);
    });

    it("collides with a wall box: a body launched into it stops at its face", () => {
      const { S, B } = body(nodes());
      const hr = new HumanoidRagdoll(S, B, 1.8);
      hr.begin({ knock: [0, -7], pop: 1 }, [{ min: [-3, 0, -1.6], max: [3, 3, -1.2] }], 0, 0, 0);
      for (let i = 0; i < 120; i++) { hr.step(1 / 60); }
      const r = hr.ragdoll!;
      for (let i = 0; i < r.n; i++) expect(r.position(i)[2], r.names[i]).toBeGreaterThan(-1.2 + r.radius[i]! - 0.02);
    });
  });
}

describe("RagdollPool and blendPose", () => {
  it("caps how many ragdolls simulate at once; a released slot is reused", () => {
    const pool = new RagdollPool(2);
    expect(pool.request("a")).toBe(true);
    expect(pool.request("b")).toBe(true);
    expect(pool.request("a")).toBe(true); // already active
    expect(pool.request("c")).toBe(false);
    expect(pool.refused).toBe(1);
    pool.release("a");
    expect(pool.request("c")).toBe(true);
    expect(pool.activeCount).toBe(2);
  });

  it("arena boxes: every prop plus both long walls", () => {
    const pool = new RagdollPool();
    pool.setArena({ minX: -6, maxX: 6, minZ: -13, maxZ: 13, props: [{ x: 5.2, z: 3, hw: 0.8, hd: 1.1, h: 1.5 }] });
    expect(pool.boxes.length).toBe(3);
    expect(pool.boxes[0]!.max[1]).toBe(1.5);
  });

  it("blendPose: w = 0 is the first pose, w = 1 the second, rotations stay unit length", () => {
    const out = createPose(1);
    const a = { t: Float32Array.from([0, 0, 0]), r: Float32Array.from([0, 0, 0, 1]) };
    const b = { t: Float32Array.from([1, 2, 3]), r: Float32Array.from([0, Math.SQRT1_2, 0, Math.SQRT1_2]) };
    blendPose(out, a, b, 0);
    expect(Array.from(out.t)).toEqual([0, 0, 0]);
    blendPose(out, a, b, 1);
    expect(out.t[2]).toBeCloseTo(3, 6);
    expect(out.r[1]).toBeCloseTo(Math.SQRT1_2, 5);
    blendPose(out, a, b, 0.5);
    expect(Math.hypot(out.r[0]!, out.r[1]!, out.r[2]!, out.r[3]!)).toBeCloseTo(1, 6);
  });
});
