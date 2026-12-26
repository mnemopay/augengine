/**
 * High-quality skinning (dual quaternions) and the hero tier's bone capsules: the CPU reference
 * maths the renderer's compute pass mirrors, the candy-wrapper case it exists for, the root
 * factoring that keeps a non-uniform character build exact, and capsule radii measured from a mesh.
 */
import { describe, expect, it } from "vitest";
import type { AugEngineAnimationFromGltf, LoadedGlb } from "../scene/loaders/gltf.js";
import { boneDualQuats, skinVertexDQ, skinVertexLBS, DQ_FLOATS_PER_JOINT } from "./skinning.js";
import { deformationReport } from "./deform-check.js";
import { heroCapsules } from "./hero-capsules.js";
import { packSkinDualQuats, dqBoneFloats } from "../runtime/live/webgpu/skinning.js";

/** Column-major TRS matrix (rotation about an axis by an angle, uniform or per-axis scale). */
function trs(t: [number, number, number], axis: [number, number, number], ang: number, s: [number, number, number] = [1, 1, 1]): Float32Array {
  const l = Math.hypot(...axis) || 1;
  const [x, y, z] = [axis[0] / l, axis[1] / l, axis[2] / l];
  const c = Math.cos(ang), sn = Math.sin(ang), k = 1 - c;
  const r = [
    c + x * x * k, y * x * k + z * sn, z * x * k - y * sn,
    x * y * k - z * sn, c + y * y * k, z * y * k + x * sn,
    x * z * k + y * sn, y * z * k - x * sn, c + z * z * k,
  ];
  return Float32Array.from([r[0]! * s[0], r[1]! * s[0], r[2]! * s[0], 0, r[3]! * s[1], r[4]! * s[1], r[5]! * s[1], 0, r[6]! * s[2], r[7]! * s[2], r[8]! * s[2], 0, t[0], t[1], t[2], 1]);
}
const apply = (m: ArrayLike<number>, p: readonly number[]) => [
  m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + m[12]!,
  m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + m[13]!,
  m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]! + m[14]!,
];

describe("dual-quaternion skinning (CPU reference)", () => {
  it("a single rigid bone moves a vertex exactly as its matrix does, scale included", () => {
    for (const s of [1, 0.01, 2.5]) {
      const m = trs([0.3, -1.2, 4], [0.2, 1, -0.4], 1.1, [s, s, s]);
      const dq = boneDualQuats(m, 1);
      const p = [0.7, 0.2, -0.35];
      const got = skinVertexDQ(p, [0, 0, 0, 0], [1, 0, 0, 0], dq);
      const want = apply(m, p);
      for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k]!, 5);
    }
  });

  it("identity bones leave the mesh where it is; equal weights of one bone match linear blending", () => {
    const mats = new Float32Array(32);
    mats.set(trs([0, 0, 0], [0, 1, 0], 0), 0);
    mats.set(trs([1, 2, 3], [1, 0, 0], 0.4), 16);
    const dq = boneDualQuats(mats, 2);
    expect(dq.length).toBe(2 * DQ_FLOATS_PER_JOINT);
    const p = Float32Array.from([0.1, 0.5, -0.2]);
    expect(skinVertexDQ(p, [0, 0, 0, 0], [1, 0, 0, 0], dq).map((v) => +v.toFixed(6))).toEqual([0.1, 0.5, -0.2]);
    const a = skinVertexDQ(p, [1, 1, 0, 0], [0.5, 0.5, 0, 0], dq), b = skinVertexLBS(p, Uint16Array.from([1, 1, 0, 0]), Float32Array.from([0.5, 0.5, 0, 0]), mats);
    for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(b[k], 5);
  });

  it("candy wrapper: a half-blended vertex under a 170 degree twist keeps its distance from the axis (linear collapses it)", () => {
    const mats = new Float32Array(32);
    mats.set(trs([0, 0, 0], [0, 1, 0], 0), 0);
    mats.set(trs([0, 0, 0], [0, 1, 0], (170 * Math.PI) / 180), 16);
    const dq = boneDualQuats(mats, 2);
    const p = Float32Array.from([0.1, 1, 0]);
    const lbs = skinVertexLBS(p, Uint16Array.from([0, 1, 0, 0]), Float32Array.from([0.5, 0.5, 0, 0]), mats);
    const dqs = skinVertexDQ(p, [0, 1, 0, 0], [0.5, 0.5, 0, 0], dq);
    expect(Math.hypot(lbs[0], lbs[2])).toBeLessThan(0.01);
    expect(Math.hypot(dqs[0], dqs[2])).toBeCloseTo(0.1, 5);
  });

  it("the renderer's root factoring: skinning in model space then applying a NON-uniform root equals the full matrices", () => {
    const root = trs([2, 0, -1], [0, 1, 0], 0.7, [1.2, 1, 0.9]);
    const local = trs([0, 1, 0], [1, 0, 0], 0.5);
    const bone = new Float32Array(16);
    // bone = root x local (what buildBoneMatricesGltf writes for a joint under a scaled root)
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let v = 0; for (let k = 0; k < 4; k++) v += root[k * 4 + r]! * local[c * 4 + k]!; bone[c * 4 + r] = v; }
    const out = new Float32Array(dqBoneFloats(1));
    packSkinDualQuats(bone, 1, root, out);
    const p = [0.3, 0.2, 0.1];
    const modelSpace = skinVertexDQ(p, [0, 0, 0, 0], [1, 0, 0, 0], out);
    const got = apply(out.subarray(12, 28), modelSpace);
    const want = apply(bone, p);
    for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k]!, 5);
  });
});

/** A two-bone tube (radius 0.1, y 0..2), weights blending linearly between y 0.75 and 1.25. */
function tube(): LoadedGlb {
  const rows = 17, seg = 12;
  const n = rows * seg;
  const vertices = new Float32Array(n * 6), joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
  for (let r = 0; r < rows; r++) {
    const y = (2 * r) / (rows - 1);
    const w1 = Math.min(1, Math.max(0, (y - 0.75) / 0.5));
    for (let s = 0; s < seg; s++) {
      const a = (2 * Math.PI * s) / seg, v = r * seg + s;
      vertices.set([0.1 * Math.cos(a), y, 0.1 * Math.sin(a), Math.cos(a), 0, Math.sin(a)], v * 6);
      joints.set([0, 1, 0, 0], v * 4);
      weights.set([1 - w1, w1, 0, 0], v * 4);
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) for (let s = 0; s < seg; s++) {
    const a = r * seg + s, b = r * seg + ((s + 1) % seg);
    idx.push(a, b, a + seg, b, b + seg, a + seg);
  }
  const ibm = new Float32Array(32);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1], 16);
  const skin = { joints: [0, 1], inverseBindMatrices: ibm };
  return {
    parsed: { root: { nodes: [{ name: "LeftArm", children: [1] }, { name: "LeftForeArm", translation: [0, 1, 0] }, { name: "mesh", mesh: 0, skin: 0 }] } },
    primitives: [{ primitiveIndex: 0, meshIndex: 0, meshPrimitiveIndex: 0, mesh: { vertices, vertexStride: 6, indices: Uint32Array.from(idx), vertexCount: n, indexCount: idx.length, joints, weights } }],
    skins: [skin], skin, mesh: null, animations: [],
  } as unknown as LoadedGlb;
}

const twist: AugEngineAnimationFromGltf = {
  name: "twist", duration: 1,
  tracks: [{ node: 1, path: "rotation", interpolation: "LINEAR", times: Float32Array.from([0, 0.5, 1]), values: Float32Array.from([0, 0, 0, 1, 0, Math.sin(0.75), 0, Math.cos(0.75), 0, Math.sin(1.45), 0, Math.cos(1.45)]) }],
};

describe("deformation check: linear vs dual quaternion", () => {
  it("a 166 degree forearm twist crushes the wrist ring under linear blending and not under dual quaternions", () => {
    const g = tube();
    const lbs = deformationReport(g, [twist], { samples: 5 })[0]!;
    const dq = deformationReport(g, [twist], { samples: 5, skinning: "dualQuat" })[0]!;
    expect(lbs.worst.crushed).toBeGreaterThan(0);
    expect(dq.worst.crushed).toBe(0);
    expect(dq.worst.minStretch).toBeGreaterThan(0.8);
  });
});

describe("hero capsules", () => {
  it("one capsule per resolvable bone pair, radius measured from the mesh and inset", () => {
    const g = tube();
    const m = g.primitives[0]!.mesh as unknown as { vertices: Float32Array; joints: Uint16Array; weights: Float32Array; vertexCount: number };
    // The tube's joint names resolve to leftUpperArm -> leftLowerArm; no hand: that pair only.
    const caps = heroCapsules(g, m, 6);
    expect(caps.length).toBe(1);
    expect(caps[0]![0]).toBe(0);
    expect(caps[0]![1]).toBe(1);
    expect(caps[0]![2]).toBeCloseTo(0.075, 3);
    expect(heroCapsules(g, m, 6, { inset: 0.5 })[0]![2]).toBeCloseTo(0.05, 3);
  });
});
