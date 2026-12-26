/** Merged skinned characters (one draw per character) and the "palm" hand alias. */
import { describe, expect, it } from "vitest";
import type { LoadedGlb } from "../scene/loaders/gltf.js";
import { Tag } from "../scene/types.js";
import { humanoidBoneOf, mapHumanoidBones, resolveHumanoidRig } from "./humanoid.js";
import { assertSharedSkin, buildCharacterInstance, mergeCharacter, mergeTexturedCharacter, uploadCharacter, uploadTexturedCharacter } from "./merged-character.js";

/** Two skinned meshes (body: 2 primitives, head: 1) sharing joints [1, 2]. */
function fakeCharacter(ibmOffset = 0): LoadedGlb {
  const prim = (n: number, k: number, stride: 6 | 8) => {
    const vertices = new Float32Array(3 * stride).map((_, i) => i + k * 100);
    return {
      vertices, vertexStride: stride, indices: Uint32Array.from([0, 1, 2]), vertexCount: n, indexCount: 3,
      joints: Uint16Array.from([0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0]), weights: Float32Array.from([1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0]),
      pbrMaterial: { baseColor: [0.1 * k, 0.2, 0.3] as [number, number, number], metallic: 0, roughness: 1 },
    };
  };
  const ibm = new Float32Array(32).fill(0);
  const skin = { joints: [1, 2], inverseBindMatrices: ibm };
  const skin2 = { joints: [1, 2], inverseBindMatrices: ibm.map((v, i) => (i === 3 ? v + ibmOffset : v)) };
  return {
    parsed: { root: {
      nodes: [{ name: "Root", children: [1] }, { name: "Hips", children: [2] }, { name: "Spine" }, { name: "Body", mesh: 0, skin: 0 }, { name: "Head", mesh: 1, skin: 1 }],
      meshes: [{ primitives: [{ material: 0 }, { material: 1 }] }, { primitives: [{ material: 2 }] }],
      materials: [{ name: "Shirt" }, { name: "Skin" }, { name: "Hair" }],
    } },
    mesh: null,
    primitives: [
      { primitiveIndex: 0, meshIndex: 0, meshPrimitiveIndex: 0, mesh: prim(3, 1, 6) },
      { primitiveIndex: 1, meshIndex: 0, meshPrimitiveIndex: 1, mesh: prim(3, 2, 8) },
      { primitiveIndex: 2, meshIndex: 1, meshPrimitiveIndex: 0, mesh: prim(3, 3, 6) },
    ],
    skin,
    skins: [skin, skin2],
    animations: [],
  } as unknown as LoadedGlb;
}

describe("merged characters", () => {
  it("merges every primitive into one stride-6 skinned mesh; materials become vertex colours (palette wins)", () => {
    const m = mergeCharacter(fakeCharacter(), { Skin: [0.9, 0.5, 0.1] });
    expect(m.vertexCount).toBe(9);
    expect(m.indexCount).toBe(9);
    expect(Array.from(m.indices)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(m.vertices.length).toBe(9 * 6);
    // The stride-8 primitive's UVs are dropped: its first vertex keeps position + normal.
    expect(Array.from(m.vertices.slice(18, 24))).toEqual([200, 201, 202, 203, 204, 205]);
    expect(Array.from(m.colors.slice(0, 3)).map((v) => +v.toFixed(3))).toEqual([0.1, 0.2, 0.3]); // Shirt: file colour
    expect(Array.from(m.colors.slice(12, 15)).map((v) => +v.toFixed(3))).toEqual([0.9, 0.5, 0.1]); // Skin: palette
    expect(m.joints.length).toBe(36);
  });

  it("refuses to merge meshes with different bind poses", () => {
    expect(() => assertSharedSkin(fakeCharacter())).not.toThrow();
    expect(() => assertSharedSkin(fakeCharacter(0.5))).toThrow(/bind poses/);
  });

  it("uploads under the key its single mesh entity draws, and keeps exactly one skinned mesh entity", () => {
    const uploads: string[] = [];
    uploadCharacter({ uploadMesh: (name) => { uploads.push(name); } }, fakeCharacter(), "c.glb", {});
    expect(uploads).toEqual(["gltf:c.glb#0"]);
    const inst = buildCharacterInstance(fakeCharacter(), { idPrefix: "x", url: "c.glb", position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    const meshes = inst.entities.filter((e) => e.components[Tag.Mesh]);
    expect(meshes.length).toBe(1);
    expect(meshes[0]!.components[Tag.Skin]).toBeTruthy();
    expect(meshes[0]!.components[Tag.Mesh]!.geometry).toEqual({ kind: "gltf", url: "c.glb", primitiveIndex: 0 });
    expect(inst.nodeToEntity.size).toBe(5);
  });
});

/** A textured character: every primitive stride 8, one shared atlas material. */
function fakeTextured(mats: number[] = [0, 0], cutoff?: number): LoadedGlb {
  const c = fakeCharacter();
  const tex = { bytes: Uint8Array.from([1, 2, 3]), mimeType: "image/png" };
  const prims = c.primitives.slice(0, 2).map((p, k) => ({
    ...p, primitiveIndex: k, meshIndex: 0, meshPrimitiveIndex: k,
    mesh: { ...p.mesh, vertexStride: 8, vertices: new Float32Array(3 * 8).map((_, i) => i + k * 100), pbrMaterial: { baseColor: [1, 1, 1] as [number, number, number], metallic: 0, roughness: 0.6, baseColorTexture: tex, ...(cutoff !== undefined ? { alphaCutoff: cutoff, baseColorAlpha: 1 } : {}) } },
  }));
  return { ...c, primitives: prims, skins: [c.skins[0]!], parsed: { root: { ...(c.parsed.root as object), meshes: [{ primitives: mats.map((m) => ({ material: m })) }] } } } as unknown as LoadedGlb;
}

describe("textured characters (atlas)", () => {
  it("merges into one stride-8 primitive and keeps the UVs", async () => {
    const meshes: Array<{ name: string; stride: number | undefined; vc: number; cutoff: number | undefined }> = [];
    const textures: string[] = [];
    const m = await uploadTexturedCharacter({
      uploadMesh: (name, d, stride) => { meshes.push({ name, stride, vc: d.vertexCount, cutoff: d.pbrMaterial?.alphaCutoff }); },
      uploadPbrTextures: async (name, s) => { textures.push(`${name}:${Object.keys(s).join(",")}`); return true; },
    }, fakeTextured([0, 0], 0.5), "hero.glb");
    expect(m.vertexCount).toBe(6);
    expect(m.vertices.length).toBe(6 * 8);
    // Second primitive's first vertex: position, normal AND uv (floats 6, 7) survive.
    expect(Array.from(m.vertices.slice(24, 32))).toEqual([100, 101, 102, 103, 104, 105, 106, 107]);
    expect(Array.from(m.indices)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(meshes).toEqual([{ name: "gltf:hero.glb#0", stride: 8, vc: 6, cutoff: 0.5 }]);
    expect(textures).toEqual(["gltf:hero.glb#0:baseColor"]);
  });

  it("tints the base colour for variants; without a tint the file's factor is untouched", async () => {
    const colours: number[][] = [];
    const up = { uploadMesh: (_n: string, d: { pbrMaterial?: { baseColor: readonly number[] } }) => { colours.push([...d.pbrMaterial!.baseColor]); }, uploadPbrTextures: async () => true };
    await uploadTexturedCharacter(up, fakeTextured([0, 0]), "a.glb");
    await uploadTexturedCharacter(up, fakeTextured([0, 0]), "b.glb", { tint: [0.5, 1, 2] });
    expect(colours).toEqual([[1, 1, 1], [0.5, 1, 2]]);
  });

  it("refuses more than one material (one draw call cannot show two)", () => {
    expect(() => mergeTexturedCharacter(fakeTextured([0, 1]))).toThrow(/exactly one material/);
  });

  it("refuses primitives without UVs", () => {
    expect(() => mergeTexturedCharacter({ ...fakeCharacter(), parsed: { root: { ...(fakeCharacter().parsed.root as object), meshes: [{ primitives: [{ material: 0 }, { material: 0 }] }, { primitives: [{ material: 0 }] }] } } } as unknown as LoadedGlb)).toThrow(/no UVs/);
  });

  it("leaves the untextured path unchanged (stride 6, vertex colours)", () => {
    const uploads: Array<number | undefined> = [];
    uploadCharacter({ uploadMesh: (_n, _d, stride) => { uploads.push(stride); } }, fakeCharacter(), "c.glb", {});
    expect(uploads).toEqual([6]);
  });
});

describe("'palm' hand alias", () => {
  it("maps a palm bone to the hand only when the rig has no hand / wrist bone before it", () => {
    expect(humanoidBoneOf("Palm.L")).toBe("leftHand");
    // A rig with both a wrist and a palm (palm a child of the wrist): the wrist stays the hand.
    const joints = [
      { name: "Hips", parent: -1 }, { name: "Spine", parent: 0 }, { name: "Neck", parent: 1 },
      { name: "UpperArm.L", parent: 1 }, { name: "LowerArm.L", parent: 3 }, { name: "Wrist.L", parent: 4 }, { name: "Palm.L", parent: 5 },
      { name: "hand_r", parent: 1 }, { name: "palm_r", parent: 7 },
    ];
    const r = resolveHumanoidRig(joints);
    expect(r.get(5)).toBe("leftHand");
    expect(r.has(6)).toBe(false);
    expect(r.get(7)).toBe("rightHand");
    expect(r.has(8)).toBe(false);
    expect(mapHumanoidBones(["Wrist.L", "Palm.L"], ["hand_l"])).toEqual({ "Wrist.L": "hand_l" });
  });
});
