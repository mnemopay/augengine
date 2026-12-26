/** PoseSolver (FK + IK on an animation pose), clip files, and the detached-feet retarget fix-up. */
import { describe, expect, it } from "vitest";
import { copyPose, createAnimRig, createPose, type AnimRigNode } from "../gameplay/anim-graph.js";
import type { AugEngineAnimationFromGltf } from "../scene/loaders/gltf.js";
import { sampleGltfAnimationTrack } from "../scene/loaders/gltf-instance.js";
import { bindClipFile, serializeClip } from "./clip-file.js";
import { PoseSolver, qaxis } from "./pose-solver.js";
import { detachedFeetLayout, pinDetachedFeet } from "./retarget-fixup.js";
import type { RigNode } from "./retarget-clip.js";

// A small arm under an armature scaled x100 (Blender/FBX style): Hips -> Spine -> UpperArm -> LowerArm -> Hand.
const ARM: AnimRigNode[] = [
  { name: "Armature", scale: [100, 100, 100], children: [1] },
  { name: "Hips", translation: [0, 0.01, 0], children: [2] },
  { name: "Spine", translation: [0, 0.004, 0], children: [3] },
  { name: "UpperArm.R", translation: [-0.002, 0.003, 0], rotation: qaxis([0, 0, 1], Math.PI / 2), children: [4] },
  { name: "LowerArm.R", translation: [0, 0.003, 0], children: [5] },
  { name: "Wrist.R", translation: [0, 0.003, 0] },
];

describe("PoseSolver", () => {
  const rig = createAnimRig(ARM);
  const pose = createPose(rig.names.length);
  copyPose(pose, rig.rest);
  const s = new PoseSolver(rig);
  s.bind(pose, { x: 1, y: 0, z: 2, yaw: Math.PI / 2, sx: 1, sy: 1, sz: 1 });

  it("forward kinematics include the armature scale and the root placement", () => {
    const hips = s.worldPos(s.slot("Hips"));
    expect(hips[1]).toBeCloseTo(1, 5);
    expect(hips[0]).toBeCloseTo(1, 5);
    expect(s.humanoid("rightHand")).toBe(s.slot("Wrist.R"));
    expect(s.modelScale(s.slot("Spine"))).toBeCloseTo(100, 3);
  });

  it("two-bone IK puts the hand on a reachable world goal and keeps bone lengths", () => {
    const sh = s.worldPos(s.slot("UpperArm.R"));
    const goal = [sh[0] + 0.2, sh[1] - 0.3, sh[2] + 0.25];
    const miss = s.twoBone(s.slot("UpperArm.R"), s.slot("LowerArm.R"), s.slot("Wrist.R"), goal, 1);
    expect(miss).toBeLessThan(1e-3);
    const e = s.worldPos(s.slot("LowerArm.R")), h = s.worldPos(s.slot("Wrist.R"));
    expect(Math.hypot(h[0] - e[0], h[1] - e[1], h[2] - e[2])).toBeCloseTo(0.3, 4);
  });

  it("world -> model -> world round-trips through a non-uniform build", () => {
    const s2 = new PoseSolver(rig);
    s2.bind(pose, { x: 0.5, y: 0.1, z: -1, yaw: 0.7, sx: 1.3, sy: 1.1, sz: 0.9 });
    const p = [0.3, 1.2, 0.4];
    const back = s2.toWorld(s2.toModel(p));
    back.forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 6));
  });
});

describe("clip files", () => {
  it("serialise by bone name, drop rest-equal tracks, and bind to another file's node order", () => {
    const clip: AugEngineAnimationFromGltf = {
      name: "wave", duration: 1, tracks: [
        { node: 3, path: "rotation", times: Float32Array.from([0, 1]), values: Float32Array.from([...qaxis([0, 0, 1], Math.PI / 2), ...qaxis([0, 0, 1], 1)]), interpolation: "LINEAR" },
        { node: 2, path: "translation", times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0.004, 0, 0, 0.004, 0]), interpolation: "LINEAR" },
      ],
    };
    const j = serializeClip(ARM, clip);
    expect(j.tracks.map((t) => t.b)).toEqual(["UpperArm.R"]);
    const reordered = ["Wrist.R", "UpperArm.R", "Armature"];
    const [bound] = bindClipFile({ clips: [j] }, reordered);
    expect(bound!.tracks[0]!.node).toBe(1);
    const v = sampleGltfAnimationTrack(bound!.tracks[0]!, 1)!;
    expect(v[3]).toBeCloseTo(Math.cos(0.5), 3);
  });
});

describe("detached-feet retarget fix-up", () => {
  // Root -> Body -> {Hips, UpperLeg.L -> LowerLeg.L -> LowerLeg.L_end}; Root -> Foot.L (an IK foot).
  const N: RigNode[] = [
    { name: "Root", children: [1, 6] },
    { name: "Body", translation: [0, 1, 0], children: [2, 3] },
    { name: "Hips", translation: [0, 0, 0] },
    { name: "UpperLeg.L", translation: [0.1, 0, 0], rotation: qaxis([1, 0, 0], Math.PI), children: [4] },
    { name: "LowerLeg.L", translation: [0, 0.5, 0], children: [5] },
    { name: "LowerLeg.L_end", translation: [0, 0.45, 0] },
    { name: "Foot.L", translation: [0.1, 0.05, 0] },
    { name: "UpperLeg.R", translation: [-0.1, 0, 0] },
    { name: "LowerLeg.R" },
    { name: "Foot.R" },
  ];
  // Give the right leg a proper detached shape too.
  N[1]!.children!.push(7);
  N[7]!.children = [8];
  N[8]!.translation = [0, 0.5, 0];
  N[0]!.children!.push(9);

  it("finds the layout and pins the foot to the swinging shin, moving the hips travel onto Body", () => {
    expect(detachedFeetLayout(N)).not.toBeNull();
    const kneeUp = qaxis([1, 0, 0], Math.PI - 1.2);
    const clip: AugEngineAnimationFromGltf = {
      name: "kick", duration: 1, tracks: [
        { node: 3, path: "rotation", times: Float32Array.from([0, 1]), values: Float32Array.from([...qaxis([1, 0, 0], Math.PI), ...kneeUp]), interpolation: "LINEAR" },
        { node: 2, path: "translation", times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0, 0, 0, -0.2, 0]), interpolation: "LINEAR" },
      ],
    };
    const fixed = pinDetachedFeet(N, clip);
    const foot = fixed.tracks.find((t) => t.node === 6 && t.path === "translation")!;
    const body = fixed.tracks.find((t) => t.node === 1 && t.path === "translation")!;
    expect(fixed.tracks.some((t) => t.node === 2 && t.path === "translation")).toBe(false);
    // At t = 1 the body dropped 0.2 m and the foot rose with the knee (off its rest spot).
    const bodyEnd = sampleGltfAnimationTrack(body, 1)!;
    expect(bodyEnd[1]).toBeCloseTo(0.8, 3);
    const footEnd = sampleGltfAnimationTrack(foot, 1)!;
    expect(footEnd[1]).toBeGreaterThan(0.3);
  });
});
