/** Contact shadows (multiply-blend patches) and skinned-character LOD selection. */
import { describe, expect, it } from "vitest";
import { Scene } from "../scene/scene.js";
import { Tag, type EntityId } from "../scene/types.js";
import { ContactShadows, contactBlobMesh, contactPatch } from "./contact-shadows.js";
import { CharacterLod, pickLod, screenHeightFraction } from "./character-lod.js";

describe("contact shadows", () => {
  it("the blob is dark in the middle and leaves the ground untouched at its rim", () => {
    const m = contactBlobMesh(16);
    expect(m.vertexCount).toBe(1 + 16 * 3);
    expect(m.colors[0]).toBe(0);
    expect(m.colors[(m.vertexCount - 1) * 4]).toBe(1);
    expect(Math.max(...Array.from({ length: m.vertexCount }, (_, i) => Math.hypot(m.vertices[i * 6]!, m.vertices[i * 6 + 2]!)))).toBeCloseTo(1, 6);
    for (let i = 0; i < m.indexCount; i++) expect(m.indices[i]).toBeLessThan(m.vertexCount);
  });

  it("a patch fades and spreads as the body part lifts; gone at the fade height", () => {
    const o = { fadeHeight: 0.9, spread: 0.8 };
    const ground = contactPatch(0, 0.2, 0.7, o), lifted = contactPatch(0.4, 0.2, 0.7, o);
    expect(ground).toEqual({ radius: 0.2, opacity: 0.7 });
    expect(lifted.radius).toBeGreaterThan(0.2);
    expect(lifted.opacity).toBeLessThan(0.7);
    expect(contactPatch(0.95, 0.2, 0.7, o).opacity).toBe(0);
    expect(contactPatch(-0.1, 0.2, 0.7, o).opacity).toBe(0.7);
  });

  it("owns one multiply-blend entity per point, hides extras, removes cleanly", () => {
    const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });
    const uploads: string[] = [];
    const cs = new ContactShadows(scene, { uploadMesh: (n) => { uploads.push(n); } });
    expect(uploads).toEqual(["proc:contact-blob:0"]);
    cs.update("a", [{ at: [1, 0.05, 2], radius: 0.15 }, { at: [0, 1, 0], radius: 0.4, strength: 0.5 }]);
    const e0 = scene.get("cshadow_a_0" as EntityId)!.components[Tag.Mesh]!;
    expect(e0.material).toMatchObject({ kind: "unlit", blend: "multiply" });
    expect(e0.visible).toBe(true);
    cs.update("a", [{ at: [1, 0.05, 2], radius: 0.15 }]);
    expect(scene.get("cshadow_a_1" as EntityId)!.components[Tag.Mesh]!.visible).toBe(false);
    cs.clear();
    expect(scene.get("cshadow_a_0" as EntityId)).toBeUndefined();
  });
});

describe("character LOD", () => {
  it("screen fraction: a 1.8 m figure at 3 m under a 60 degree lens fills about half the height", () => {
    expect(screenHeightFraction(1.8, 3, Math.PI / 3)).toBeCloseTo(0.5196, 3);
  });

  it("levels change with hysteresis, never flickering at a threshold", () => {
    const th = [0.3, 0.12];
    expect(pickLod(0.5, 0, th)).toBe(0);
    expect(pickLod(0.28, 0, th)).toBe(0); // inside the band: stay
    expect(pickLod(0.24, 0, th)).toBe(1);
    expect(pickLod(0.32, 1, th)).toBe(1); // not clearly above: stay
    expect(pickLod(0.36, 1, th)).toBe(0);
    expect(pickLod(0.05, 0, th)).toBe(2);
  });

  it("swaps the mesh entity's geometry url", () => {
    const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [{ id: "m" as EntityId, name: "m", components: {
      [Tag.Transform]: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
      [Tag.Mesh]: { geometry: { kind: "gltf", url: "hero.glb", primitiveIndex: 0 }, material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 0.5 }, visible: true },
    } }] });
    const lod = new CharacterLod(scene, "m" as EntityId, ["hero.glb", "lod1.glb"], [0.3]);
    expect(lod.update([0, 1, 2], Math.PI / 3, [0, 0, 0], 1.8)).toBe(0);
    expect(lod.update([0, 1, 12], Math.PI / 3, [0, 0, 0], 1.8)).toBe(1);
    expect((scene.get("m" as EntityId)!.components[Tag.Mesh]!.geometry as { url: string }).url).toBe("lod1.glb");
    expect(() => new CharacterLod(scene, "m" as EntityId, ["a"], [0.3])).toThrow();
  });
});
