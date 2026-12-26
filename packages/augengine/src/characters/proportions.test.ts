import { describe, expect, it } from "vitest";
import { bindPositionFromInverseBind, bodyFrame, bulkMesh, jointFactors, lengthenBones, meshBounds, skinSkeleton } from "./proportions.js";

/** IBM of a joint at p with no rotation: translate(-p), column-major. */
const ibm = (p: [number, number, number]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1];

// Hips -> Spine -> Chest -> Neck -> Head, Chest -> LeftArm (T-pose, along +X) -> LeftForeArm.
const NODES = [
  { name: "Armature", children: [1] },
  { name: "Hips", children: [2] },
  { name: "Spine", children: [3] },
  { name: "Chest", children: [4, 6] },
  { name: "Neck", children: [5] },
  { name: "Head" },
  { name: "LeftArm", children: [7] },
  { name: "LeftForeArm" },
];
const POS: Array<[number, number, number]> = [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [0, 3.5, 0], [0.5, 2.8, 0], [1.5, 2.8, 0]];
const LOADED = {
  parsed: { root: { nodes: NODES } },
  skins: [{ joints: [1, 2, 3, 4, 5, 6, 7], inverseBindMatrices: new Float32Array(POS.flatMap(ibm)) }],
} as unknown as Parameters<typeof skinSkeleton>[0];

function mesh(verts: Array<{ p: [number, number, number]; n?: [number, number, number]; j: number[]; w: number[] }>) {
  const vertices = new Float32Array(verts.length * 6), joints = new Uint16Array(verts.length * 4), weights = new Float32Array(verts.length * 4);
  verts.forEach((v, i) => {
    vertices.set([...v.p, ...(v.n ?? [1, 0, 0])], i * 6);
    v.j.forEach((j, k) => { joints[i * 4 + k] = j; weights[i * 4 + k] = v.w[k]!; });
  });
  return { vertices, joints, weights, vertexCount: verts.length };
}

describe("body proportions (bulk a skinned mesh in its bind pose)", () => {
  it("reads the bind skeleton from inverse-bind matrices and resolves humanoid roles", () => {
    expect(bindPositionFromInverseBind(ibm([1, 2, 3]))).toEqual([1, 2, 3]);
    // A rotated + scaled bind matrix still inverts to the joint position.
    const c = Math.cos(0.7), s = Math.sin(0.7), k = 2;
    const R = [c * k, 0, -s * k, 0, 0, k, 0, 0, s * k, 0, c * k, 0];
    const p = [0.3, -1.2, 2.5];
    const t = [0, 1, 2].map((r) => -(R[r]! * p[0]! + R[4 + r]! * p[1]! + R[8 + r]! * p[2]!));
    const got = bindPositionFromInverseBind([...R, ...t, 1]);
    got.forEach((v, i) => expect(v).toBeCloseTo(p[i]!, 5));
    const sk = skinSkeleton(LOADED);
    expect(Array.from(sk.parent)).toEqual([-1, 0, 1, 2, 3, 2, 5]);
    const f = jointFactors(sk, { spine: 2, leftUpperArm: [1, 1.5, 1.5] });
    expect(f[1]).toEqual([2, 2, 2]);
    expect(f[5]).toEqual([1, 1.5, 1.5]);
    expect(f[0]).toBeNull();
  });

  it("pushes vertices radially from their bone segment, blends by weight, leaves unlisted bones alone", () => {
    const sk = skinSkeleton(LOADED);
    const m = mesh([
      { p: [0.5, 1.5, 0], j: [1], w: [1] },            // spine flesh -> twice as far from the spine
      { p: [0.4, 3.2, 0], j: [3], w: [1] },            // neck: not listed
      { p: [0.5, 1.5, 0], j: [1, 3], w: [0.5, 0.5] },  // half spine, half neck: half the push
      { p: [1.0, 3.0, 0.1], n: [0, 1, 0], j: [5], w: [1] }, // upper arm (along +X): thickened in Y/Z only
    ]);
    const before = meshBounds(m);
    const moved = bulkMesh(m, sk, { spine: 2, leftUpperArm: [1, 1.5, 1.5] });
    expect(moved).toBe(3);
    const v = (i: number) => Array.from(m.vertices.slice(i * 6, i * 6 + 3));
    expect(v(0)).toEqual([1, 1.5, 0]);
    expect(v(1)[0]).toBeCloseTo(0.4, 6);
    expect(v(2)[0]).toBeCloseTo(0.75, 6);
    expect(v(3)[0]).toBeCloseTo(1.0, 6);
    expect(v(3)[1]).toBeCloseTo(2.8 + 0.2 * 1.5, 5);
    expect(v(3)[2]).toBeCloseTo(0.15, 6);
    // The normal stays unit length.
    const n = Array.from(m.vertices.slice(3 * 6 + 3, 3 * 6 + 6));
    expect(Math.hypot(...n)).toBeCloseTo(1, 6);
    const after = meshBounds(m);
    expect(after.max[0]).toBeGreaterThanOrEqual(before.max[0]);
    expect(bulkMesh(m, sk, {})).toBe(0);
  });

  it("lengthenBones moves the joint subtree, its bind matrices, its rest translation and its flesh together", () => {
    // Node translations consistent with POS (no rotations): world = sum of translations down the chain.
    const parentNode = [-1, 0, 1, 2, 3, 4, 3, 6];
    const nodes = NODES.map((n, i) => {
      const j = i - 1;
      const pj = parentNode[i]! - 1;
      const t = j < 0 ? [0, 0, 0] : POS[j]!.map((v, a) => v - (pj >= 0 ? POS[pj]![a]! : 0));
      return { ...n, translation: t };
    });
    const loaded = { parsed: { root: { nodes } }, skins: [{ joints: [1, 2, 3, 4, 5, 6, 7], inverseBindMatrices: new Float32Array(POS.flatMap(ibm)) }, { joints: [1, 2, 3, 4, 5, 6, 7], inverseBindMatrices: new Float32Array(POS.flatMap(ibm)) }] } as unknown as Parameters<typeof skinSkeleton>[0];
    const m = mesh([
      { p: [1.4, 2.8, 0.05], j: [6], w: [1] },           // forearm flesh: moves with the subtree
      { p: [0.5, 2.8, 0.1], j: [2, 5], w: [0.5, 0.5] },  // half chest, half upper arm: half the move
      { p: [0, 2.2, 0.2], j: [2], w: [1] },               // chest: stays
    ]);
    // Upper arm offset from the chest joint (0,2,0)->(0.5,2.8,0) doubled: delta = (0.5, 0.8, 0).
    const movedJoints = lengthenBones(loaded, m, { leftUpperArm: 2 });
    expect(movedJoints).toBe(2);
    const v = (i: number) => Array.from(m.vertices.slice(i * 6, i * 6 + 3)).map((x) => Math.round(x * 1e6) / 1e6);
    expect(v(0)).toEqual([1.9, 3.6, 0.05]);
    expect(v(1)).toEqual([0.75, 3.2, 0.1]);
    expect(v(2)).toEqual([0, 2.2, 0.2]);
    // Bind matrices of both skins and the rest translation agree on the new joint positions.
    for (const skin of (loaded as unknown as { skins: Array<{ inverseBindMatrices: Float32Array }> }).skins) {
      expect(bindPositionFromInverseBind(skin.inverseBindMatrices, 5 * 16).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([1, 3.6, 0]);
      expect(bindPositionFromInverseBind(skin.inverseBindMatrices, 6 * 16).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([2, 3.6, 0]);
      expect(bindPositionFromInverseBind(skin.inverseBindMatrices, 4 * 16).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([0, 3.5, 0]);
    }
    expect(nodes[6]!.translation.map((x) => Math.round(x * 1e6) / 1e6)).toEqual([1, 1.6, 0]);
    expect(nodes[7]!.translation.map((x) => Math.round(x * 1e6) / 1e6)).toEqual([1, 0, 0]);
  });

  it("[width, height, depth] factors follow the body, not the mesh axes (a Z-up export gives the same result)", () => {
    // The same skeleton and vertex, authored Z-up (y -> z, z -> -y), like many FBX-to-glTF characters.
    const zUp = (p: [number, number, number]): [number, number, number] => [p[0], -p[2], p[1]];
    const loaded = { parsed: { root: { nodes: NODES } }, skins: [{ joints: [1, 2, 3, 4, 5, 6, 7], inverseBindMatrices: new Float32Array(POS.map(zUp).flatMap(ibm)) }] } as unknown as Parameters<typeof skinSkeleton>[0];
    const sk = skinSkeleton(loaded);
    const fr = bodyFrame(sk);
    expect(fr.up[2]).toBeCloseTo(1, 6);
    const m = mesh([{ p: zUp([1.0, 3.0, 0.1]), j: [5], w: [1] }, { p: zUp([0.5, 1.5, 0.2]), j: [1], w: [1] }]);
    bulkMesh(m, sk, { leftUpperArm: [1, 1.5, 1.5], spine: [2, 1, 1] });
    const v = (i: number) => Array.from(m.vertices.slice(i * 6, i * 6 + 3));
    const want = zUp([1.0, 3.1, 0.15]);
    v(0).forEach((x, i) => expect(x).toBeCloseTo(want[i]!, 5));
    // Spine: width doubled (0.5 -> 1.0), depth untouched (0.2), height untouched.
    const want2 = zUp([1.0, 1.5, 0.2]);
    v(1).forEach((x, i) => expect(x).toBeCloseTo(want2[i]!, 5));
  });
});
