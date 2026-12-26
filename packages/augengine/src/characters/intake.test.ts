/** Asset intake: BVH mocap parsing, character checks against a budget, the animation list, clip tools. */
import { describe, expect, it } from "vitest";
import type { LoadedGlb } from "../scene/loaders/gltf.js";
import { bvhClip, parseBvh } from "./bvh.js";
import { HERO_BUDGET, FIGHTER_CLIPS, characterFacts, checkCharacter, checkClips, contactTime, retimeContact, trimClip } from "./intake.js";
import { retargetClip } from "./retarget-clip.js";

const frame = (armY: number) => `0 9 0 0 0 0  0 0 0  0 0 0  0 0 0  0 0 0  0 0 0  0 0 0  0 0 0  0 ${armY} 0  0 0 0  0 0 0  0 0 0`;

/** A small CMU-style BVH: hips, legs, a spine, a left arm that swings forward over 4 frames. */
const BVH = [
  "HIERARCHY",
  "ROOT Hips", "{", "  OFFSET 0 0 0", "  CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation",
  "  JOINT LeftUpLeg", "  {", "    OFFSET 1 -1 0", "    CHANNELS 3 Zrotation Yrotation Xrotation",
  "    JOINT LeftLeg", "    {", "      OFFSET 0 -4 0", "      CHANNELS 3 Zrotation Yrotation Xrotation", "      End Site", "      {", "        OFFSET 0 -4 0", "      }", "    }", "  }",
  "  JOINT RightUpLeg", "  {", "    OFFSET -1 -1 0", "    CHANNELS 3 Zrotation Yrotation Xrotation",
  "    JOINT RightLeg", "    {", "      OFFSET 0 -4 0", "      CHANNELS 3 Zrotation Yrotation Xrotation", "      End Site", "      {", "        OFFSET 0 -4 0", "      }", "    }", "  }",
  "  JOINT Spine", "  {", "    OFFSET 0 2 0", "    CHANNELS 3 Zrotation Yrotation Xrotation",
  "    JOINT Neck", "    {", "      OFFSET 0 3 0", "      CHANNELS 3 Zrotation Yrotation Xrotation",
  "      JOINT Head", "      {", "        OFFSET 0 1 0", "        CHANNELS 3 Zrotation Yrotation Xrotation", "        End Site", "        {", "          OFFSET 0 1 0", "        }", "      }", "    }",
  "    JOINT LeftArm", "    {", "      OFFSET 1.5 2.5 0", "      CHANNELS 3 Zrotation Yrotation Xrotation",
  "      JOINT LeftForeArm", "      {", "        OFFSET 2 0 0", "        CHANNELS 3 Zrotation Yrotation Xrotation", "        End Site", "        {", "          OFFSET 2 0 0", "        }", "      }", "    }",
  "    JOINT RightArm", "    {", "      OFFSET -1.5 2.5 0", "      CHANNELS 3 Zrotation Yrotation Xrotation",
  "      JOINT RightForeArm", "      {", "        OFFSET -2 0 0", "        CHANNELS 3 Zrotation Yrotation Xrotation", "        End Site", "        {", "          OFFSET -2 0 0", "        }", "      }", "    }",
  "  }",
  "}",
  "MOTION", "Frames: 4", "Frame Time: 0.1",
  frame(0), frame(-30), frame(-60), frame(-90),
  "",
].join("\n");

describe("BVH", () => {
  it("parses joints, end sites, channels and frames", () => {
    const b = parseBvh(BVH, 0.1);
    expect(b.joints.map((j) => j.name)).toEqual(["Hips", "LeftUpLeg", "LeftLeg", "RightUpLeg", "RightLeg", "Spine", "Neck", "Head", "LeftArm", "LeftForeArm", "RightArm", "RightForeArm"]);
    expect(b.nodes.filter((n) => n.name?.endsWith("_end")).length).toBe(5);
    expect(b.frames).toBe(4);
    expect(b.channelCount).toBe(6 + 11 * 3);
    expect(b.nodes[b.joints[1]!.node]!.translation!.map((v) => +v.toFixed(6))).toEqual([0.1, -0.1, 0]);
    expect(b.joints[2]!.parent).toBe(1);
  });

  it("rotation channels in their listed order; position channels on the root; cuts", () => {
    const b = parseBvh(BVH, 0.1);
    const c = bvhClip(b, "punch");
    expect(c.duration).toBeCloseTo(0.3, 6);
    const arm = c.tracks.find((t) => t.node === b.joints[8]!.node && t.path === "rotation")!;
    // Frame 3: -90 deg about Y: (0, -sin 45, 0, cos 45).
    expect(arm.values[13]).toBeCloseTo(-Math.SQRT1_2, 5);
    expect(arm.values[15]).toBeCloseTo(Math.SQRT1_2, 5);
    const hips = c.tracks.find((t) => t.node === b.joints[0]!.node && t.path === "translation")!;
    expect(hips.values[1]).toBeCloseTo(0.9, 5);
    expect(bvhClip(b, "cut", { from: 0.1, to: 0.2 }).duration).toBeCloseTo(0.1, 6);
    expect(() => parseBvh("HIERARCHY\nROOT A\n{\nOFFSET 0 0\n}")).toThrow(/line 4: bad OFFSET/);
  });

  it("retargets onto a Mixamo-named rig through the humanoid names", () => {
    const src = parseBvh(BVH, 0.1);
    const clip = bvhClip(src, "punch");
    const tgt = parseBvh(BVH.replace(/(JOINT|ROOT) (\w+)/g, (_m, k: string, n: string) => `${k} mixamorig:${n}`), 1);
    const r = retargetClip({ source: src.rig, target: tgt.rig, clip, fps: 10 });
    expect(r.missing).toEqual([]);
    expect(r.matched.size).toBeGreaterThanOrEqual(10);
  });
});

/** A minimal skinned "character": one triangle, a rig named like Mixamo. */
function figure(o: { height?: number; facingX?: boolean; unweighted?: boolean } = {}): LoadedGlb {
  const h = o.height ?? 1.8;
  const nodes: Array<{ name: string; translation?: number[]; children?: number[]; mesh?: number; skin?: number }> = [
    { name: "mixamorig:Hips", translation: [0, h * 0.55, 0], children: [1, 2, 4] },
    { name: "mixamorig:Spine", translation: [0, h * 0.1, 0], children: [6, 8, 9] },
    { name: "mixamorig:LeftUpLeg", translation: o.facingX ? [0, -0.05, -0.1] : [0.1, -0.05, 0], children: [3] },
    { name: "mixamorig:LeftLeg", translation: [0, -h * 0.25, 0] },
    { name: "mixamorig:RightUpLeg", translation: o.facingX ? [0, -0.05, 0.1] : [-0.1, -0.05, 0], children: [5] },
    { name: "mixamorig:RightLeg", translation: [0, -h * 0.25, 0] },
    { name: "mixamorig:LeftArm", translation: [0.2, h * 0.15, 0], children: [7] },
    { name: "mixamorig:LeftForeArm", translation: [0.28, -0.01, 0] },
    { name: "mixamorig:Head", translation: [0, h * 0.2, 0] },
    { name: "mixamorig:RightArm", translation: [-0.2, h * 0.15, 0], children: [10] },
    { name: "mixamorig:RightForeArm", translation: [-0.28, -0.01, 0] },
    { name: "body", mesh: 0, skin: 0 },
  ];
  const joints = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const parent = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  const world = (i: number): number[] => { const t = nodes[i]!.translation ?? [0, 0, 0]; const p = parent.get(i); return p === undefined ? [...t] : world(p).map((v, k) => v + t[k]!); };
  const ibm = new Float32Array(joints.length * 16);
  joints.forEach((n, j) => { const w = world(n); ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -w[0]!, -w[1]!, -w[2]!, 1], j * 16); });
  const vertices = new Float32Array([0, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 0, 1, 0, h, 0, 0, 0, 1]);
  const vj = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0]);
  const vw = new Float32Array([1, 0, 0, 0, o.unweighted ? 0 : 1, 0, 0, 0, 1, 0, 0, 0]);
  const skin = { joints, inverseBindMatrices: ibm };
  return {
    parsed: { root: { nodes, meshes: [{ primitives: [{ material: 0 }] }] } },
    primitives: [{ primitiveIndex: 0, meshIndex: 0, meshPrimitiveIndex: 0, mesh: { vertices, vertexStride: 6, indices: Uint32Array.from([0, 1, 2]), vertexCount: 3, indexCount: 3, joints: vj, weights: vw } }],
    skins: [skin], skin, mesh: null, animations: [],
  } as unknown as LoadedGlb;
}

describe("character checks", () => {
  it("facts: height, facing, rest pose, humanoid bones by name", () => {
    const f = characterFacts(figure());
    expect(f.height).toBeCloseTo(1.8, 6);
    expect(f.forward[2]).toBeGreaterThan(0.99);
    expect(f.armAngle!).toBeLessThan(12);
    expect(f.humanoid.leftLowerArm).toBe("mixamorig:LeftForeArm");
    expect(f.tris).toBe(1);
  });

  it("flags the classic delivery mistakes: centimetres, wrong facing, unweighted vertices, odd textures", () => {
    const errors = checkCharacter(figure(), HERO_BUDGET).checks.filter((c) => c.level === "error" && !c.ok).map((c) => c.id);
    expect(errors).toEqual([]);
    expect(checkCharacter(figure({ height: 180 }), HERO_BUDGET).checks.find((c) => c.id === "height")!.ok).toBe(false);
    expect(checkCharacter(figure({ facingX: true }), HERO_BUDGET).checks.find((c) => c.id === "facing")!.ok).toBe(false);
    expect(checkCharacter(figure({ unweighted: true }), HERO_BUDGET).checks.find((c) => c.id === "unweighted")!.ok).toBe(false);
    const tex = checkCharacter(figure(), HERO_BUDGET, { textures: { baseColor: [4096, 4096], normal: [2048, 1000], orm: [2048, 2048] } }).checks;
    expect(tex.filter((c) => c.id.startsWith("texture:") && !c.ok).map((c) => c.id)).toEqual(["texture:baseColor", "texture:normal"]);
  });
});

describe("animation list and clip tools", () => {
  it("coverage by need; loops must close", () => {
    const clip = (name: string, last: number[]) => ({ name, duration: 1, tracks: [{ node: 0, path: "rotation" as const, interpolation: "LINEAR" as const, times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0, 0, 1, ...last]) }] });
    const r = checkClips([clip("idle_guard", [0, 0, 0, 1]), clip("walk_fwd", [0, Math.sin(0.2), 0, Math.cos(0.2)])]);
    expect(r.coverage.required.have).toBe(2);
    expect(r.coverage.required.of).toBe(FIGHTER_CLIPS.filter((c) => c.need === "required").length);
    expect(r.checks.find((c) => c.id === "clip:idle_guard")!.ok).toBe(true);
    expect(r.checks.find((c) => c.id === "clip:walk_fwd")!.ok).toBe(false); // 23 degrees open
    expect(r.checks.find((c) => c.id === "clip:run_fwd")!.level).toBe("error");
  });

  it("trim, retime the contact, and find the moment of furthest reach", () => {
    const b = parseBvh(BVH, 0.1);
    const c = bvhClip(b, "punch");
    expect(trimClip(c, 0.05, 0.25).duration).toBeCloseTo(0.2, 6);
    const r = retimeContact(c, 0.2, 0.1);
    expect(r.duration).toBeCloseTo(0.2, 6);
    expect(Array.from(r.tracks[0]!.times).map((x) => +x.toFixed(3))).toEqual([0, 0.05, 0.1, 0.2]);
    expect(() => retimeContact(c, 0.5, 0.1)).toThrow();
    // A swing to the front: the forearm's distance to the chest is constant (a rigid arm), so the
    // first sample wins; the point is that the bones resolve on a CMU rig and a time comes back.
    const ibm = new Float32Array(b.rig.joints.length * 16);
    for (let j = 0; j < b.rig.joints.length; j++) ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], j * 16);
    const loaded = { parsed: { root: { nodes: b.nodes } }, skins: [{ joints: b.rig.joints, inverseBindMatrices: ibm }] } as unknown as LoadedGlb;
    const ct = contactTime(loaded, c, "leftLowerArm", 30);
    expect(ct).not.toBeNull();
    expect(ct!.reach).toBeGreaterThan(0.1);
    expect(contactTime(loaded, c, "leftToes", 30)).toBeNull();
  });
});
