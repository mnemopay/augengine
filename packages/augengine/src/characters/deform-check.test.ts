/** Skinning QA (deform-check): CPU skinning matches the bind pose, and torn / crushed edges are caught. */
import { describe, expect, it } from "vitest";
import type { AugEngineAnimationFromGltf, LoadedGlb } from "../scene/loaders/gltf.js";
import { deformationReport, meshEdges, poseWorldMatrices, skinPositions } from "./deform-check.js";

/**
 * A 2-bone "arm": joint 0 at the origin, joint 1 one unit up. A strip 2 units tall, 0.2 wide,
 * split at y = 0, 0.5, 1, 1.5, 2; rows below y = 1 follow joint 0, above follow joint 1, the
 * elbow row is shared. `bad` puts one upper vertex on the wrong bone.
 */
function arm(bad = false): LoadedGlb {
  const ys = [0, 0.5, 1, 1.5, 2];
  const vertices = new Float32Array(ys.length * 2 * 6);
  const joints = new Uint16Array(ys.length * 2 * 4);
  const weights = new Float32Array(ys.length * 2 * 4);
  ys.forEach((y, r) => {
    for (let c = 0; c < 2; c++) {
      const v = r * 2 + c;
      vertices.set([c * 0.2, y, 0, 0, 0, 1], v * 6);
      if (y < 1) { joints.set([0, 0, 0, 0], v * 4); weights.set([1, 0, 0, 0], v * 4); }
      else if (y > 1) { joints.set([1, 0, 0, 0], v * 4); weights.set([1, 0, 0, 0], v * 4); }
      else { joints.set([0, 1, 0, 0], v * 4); weights.set([0.5, 0.5, 0, 0], v * 4); }
    }
  });
  if (bad) { joints.set([0, 0, 0, 0], 9 * 4); weights.set([1, 0, 0, 0], 9 * 4); } // top-right vertex on the wrong bone
  const idx: number[] = [];
  for (let r = 0; r < ys.length - 1; r++) { const a = r * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const ibm = new Float32Array(32);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1], 16); // joint 1 bound at y = 1
  const skin = { joints: [0, 1], inverseBindMatrices: ibm };
  return {
    parsed: { root: { nodes: [{ name: "upper", children: [1] }, { name: "lower", translation: [0, 1, 0] }, { name: "mesh", mesh: 0, skin: 0 }] } },
    primitives: [{ primitiveIndex: 0, meshIndex: 0, meshPrimitiveIndex: 0, mesh: { vertices, vertexStride: 6, indices: Uint32Array.from(idx), vertexCount: 10, indexCount: idx.length, joints, weights } }],
    skins: [skin], skin, mesh: null, animations: [],
  } as unknown as LoadedGlb;
}

/** Bend joint 1 by 90 degrees about z over one second. */
const bend: AugEngineAnimationFromGltf = {
  name: "bend", duration: 1,
  tracks: [{ node: 1, path: "rotation", interpolation: "LINEAR", times: Float32Array.from([0, 1]), values: Float32Array.from([0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2]) }],
};
/** Pull joint 1 three units away (an "exploding" pose). */
const yank: AugEngineAnimationFromGltf = {
  name: "yank", duration: 1,
  tracks: [{ node: 1, path: "translation", interpolation: "LINEAR", times: Float32Array.from([0, 1]), values: Float32Array.from([0, 1, 0, 3, 1, 0]) }],
};

describe("deform-check", () => {
  it("skinning the rest pose gives back the bind vertices", () => {
    const g = arm();
    const p = skinPositions(g, poseWorldMatrices(g, null, 0));
    for (let v = 0; v < 10; v++) {
      for (let k = 0; k < 3; k++) expect(p[v * 3 + k]).toBeCloseTo(g.primitives[0]!.mesh.vertices[v * 6 + k]!, 6);
    }
    expect(meshEdges(g).length / 2).toBe(4 * 2 + 5 + 4); // rungs + rails + diagonals: 5 rungs, 8 rail segments, 4 diagonals
  });

  it("a clean bend tears nothing; the bent part stays rigid", () => {
    const [r] = deformationReport(arm(), [bend], { samples: 5 });
    expect(r!.clip).toBe("bend");
    expect(r!.worst.torn).toBe(0);
    expect(r!.worst.maxStretch).toBeLessThan(2);
  });

  it("one vertex on the wrong bone tears its edges when the joint bends", () => {
    const [r] = deformationReport(arm(true), [bend], { samples: 5 });
    expect(r!.worst.torn).toBeGreaterThan(0);
    expect(r!.worst.maxStretch).toBeGreaterThan(5); // the 0.2 top rung is pulled ~1.56 long
    expect(r!.worst.time).toBe(1);
  });

  it("sliver edges stretched by a hair are not counted (absolute floor)", () => {
    const g = arm(true);
    const verts = g.primitives[0]!.mesh.vertices;
    for (let v = 0; v < 10; v++) for (let k = 0; k < 3; k++) verts[v * 6 + k]! *= 0.001; // a 2 mm tall arm
    const ibm = g.skins[0]!.inverseBindMatrices as Float32Array;
    ibm[16 + 13] = -0.001;
    (g.parsed.root.nodes![1] as { translation: number[] }).translation = [0, 0.001, 0];
    const [r] = deformationReport(g, [bend], { samples: 5 });
    expect(r!.worst.maxStretch).toBeGreaterThan(5); // same shape of damage...
    expect(r!.worst.torn).toBe(0); // ...but under 2 cm, so not reported
    const [fine] = deformationReport(g, [bend], { samples: 5, minTear: 0 });
    expect(fine!.worst.torn).toBeGreaterThan(0);
  });

  it("an exploding pose is reported as torn", () => {
    const [r] = deformationReport(arm(), [yank], { samples: 3 });
    expect(r!.worst.torn).toBeGreaterThan(0);
    expect(r!.worst.time).toBe(1);
  });
});
