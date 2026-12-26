/**
 * World pass (opt-in): the additive unlit variant (material blend "add") behind light pools, halos
 * and haze cones, and the textured batch / cut-out cards of the night-market kit. Without them the
 * draw is exactly what it was (the default-variant digest in stylize.test.ts pins the shaders);
 * these tests pin the new variant and the kit's geometry.
 */
import { describe, expect, it } from "vitest";
import { buildWgsl, canInstance, pipelineKeyString, type PipelineKey } from "./pipeline-factory.js";
import { fastPipelineKey } from "./renderer.js";
import { Scene } from "../../../scene/scene.js";
import { Tag, type EntityId } from "../../../scene/types.js";
import { StageKit, bakeTexturedBatch, flatCard, neonSign, type TexturedBakeTarget } from "../../../scenes/night-market.js";

const key = (over: Partial<PipelineKey> = {}): PipelineKey => ({
  materialKind: "unlit", vertexStride: 6, sampleCount: 1, hasVertexColors: true, hasMorphTargets: false,
  hasPbrBaseColorTexture: false, hasPbrMetallicRoughnessTexture: false, hasPbrNormalTexture: false, ...over,
} as PipelineKey);

function target(): TexturedBakeTarget & { meshes: Map<string, { vertices: Float32Array; indices: Uint32Array; colors?: Float32Array; pbrMaterial?: Record<string, unknown> }>; textures: string[]; released: string[] } {
  const meshes = new Map();
  const textures: string[] = [], released: string[] = [];
  return {
    meshes, textures, released,
    uploadMesh: (name: string, data: never) => { meshes.set(name, data); },
    releaseMesh: (name: string) => { released.push(name); },
    uploadPbrTextures: async (name: string) => { textures.push(name); return true; },
  };
}

describe("additive unlit variant (material blend: add)", () => {
  it("only the additive key compiles the additive fragment; the default unlit shader is untouched", () => {
    const plain = buildWgsl(key());
    expect(plain).toContain("return vec4<f32>((u_draw.color.rgb * in.color.rgb + u_draw.emissive.rgb) * u_frame.exposure.a, 1.0);");
    expect(plain).not.toContain("(1.0 - augengine_fog_factor(in.worldPos))");
    const add = buildWgsl(key({ additive: true }));
    expect(add).toContain("glow * (1.0 - augengine_fog_factor(in.worldPos))");
    expect(add.match(/fn fs_main\(/g)?.length).toBe(1);
    expect(() => buildWgsl(key({ materialKind: "pbr", additive: true }))).toThrow(/unlit only/);
  });

  it("keys: |add only when set, never instanced, its own numeric key", () => {
    expect(pipelineKeyString(key())).not.toContain("add");
    expect(pipelineKeyString(key({ additive: true }))).toMatch(/\|add$/);
    expect(canInstance(key({ hasVertexColors: false }))).toBe(true);
    expect(canInstance(key({ hasVertexColors: false, additive: true }))).toBe(false);
    const a = fastPipelineKey("unlit", 6, 1, true, false, false, false, false, false, false, false, false, false);
    expect(fastPipelineKey("unlit", 6, 1, true, false, false, false, false, false, false, false, false, false, false, false, false, false, false)).toBe(a);
    expect(fastPipelineKey("unlit", 6, 1, true, false, false, false, false, false, false, false, false, false, false, false, false, false, true)).not.toBe(a);
  });
});

describe("night-market kit: glow pieces, textured batch, cut-out cards", () => {
  it("light pools, halos and cones bake into ONE additive unlit mesh whose glow fades to zero at the rim", () => {
    const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });
    const kit = new StageKit(scene, "w");
    const t = target();
    kit.box([0, 0.5, 0], [1, 1, 1], [0.3, 0.3, 0.3]);
    kit.lightPool([2, 0, 0], 2, [0.2, 0.12, 0.05]);
    kit.halo([0, 3, -2], 2, 1, 0, [0.1, 0.4, 0.5]);
    kit.lightCone([0, 4.5, 3], 4.4, 1.6, [0.05, 0.03, 0.01]);
    const r = kit.bake(t);
    expect(r.ids.length).toBe(2); // the matte box + the glow mesh
    const glowId = r.ids.find((id) => id.includes("_glow_"))!;
    const m = scene.get(glowId as EntityId)!.components[Tag.Mesh]!;
    expect(m.material).toEqual({ kind: "unlit", color: [1, 1, 1], blend: "add" });
    const mesh = t.meshes.get(`gltf:${glowId}#0`)!;
    const n = mesh.vertices.length / 6;
    // The pool: centre = full colour, every vertex 2 m out (its rim) = 0; it lies just above the ground.
    let centre = -1, rim = 0, rimZero = true;
    for (let k = 0; k < n; k++) {
      const x = mesh.vertices[k * 6]!, y = mesh.vertices[k * 6 + 1]!, z = mesh.vertices[k * 6 + 2]!;
      if (Math.abs(y - 0.012) > 1e-6) continue;
      const d = Math.hypot(x - 2, z);
      if (d < 1e-6) centre = mesh.colors![k * 4]!;
      if (Math.abs(d - 2) < 1e-4) { rim++; rimZero &&= mesh.colors![k * 4]! === 0; }
    }
    expect(centre).toBeCloseTo(0.2, 6);
    expect(rim).toBe(16);
    expect(rimZero).toBe(true);
    // Cone: its bottom ring (1.6 m radius, 0.1 m up) adds nothing.
    for (let k = 0; k < n; k++) if (Math.abs(mesh.vertices[k * 6 + 1]! - 0.1) < 1e-6) expect(mesh.colors![k * 4]!).toBe(0);
    // A kit with no glow pieces bakes exactly what it did before.
    const kit2 = new StageKit(scene, "v");
    kit2.box([0, 0.5, 0], [1, 1, 1], [0.3, 0.3, 0.3]);
    expect(kit2.bake(target()).ids.length).toBe(1);
    kit.clear();
    expect(t.released.length).toBe(2);
  });

  it("a textured batch places copies in world space (yaw about y, scale, normals turned) as one mesh + one texture", () => {
    const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });
    const kit = new StageKit(scene, "b");
    const t = target();
    const card = flatCard(2, 1, [0.25, 0, 0.5, 0.5]);
    const r = bakeTexturedBatch(kit, t, { card }, [
      { source: "card", at: [0, 0, 0] },
      { source: "card", at: [5, 0, 1], yaw: Math.PI / 2, scale: 2 },
      { source: "missing", at: [0, 0, 0] },
    ], { uri: "atlas.png" }, { material: { roughness: 0.7, paint: 0.6 }, name: "props" });
    expect(r.copies).toBe(2);
    expect(r.triangles).toBe(4);
    const mesh = t.meshes.get(`gltf:${r.id}#0`)!;
    expect(mesh.vertices.length).toBe(8 * 8);
    expect(mesh.pbrMaterial).toBeUndefined();
    // Second copy, first vertex: local (-1, 1, 0) * 2 turned 90 deg -> (0, 2, 2) + (5, 0, 1); its normal +Z -> +X.
    const v = Array.from(mesh.vertices.slice(32, 40));
    expect(v[0]).toBeCloseTo(5, 6); expect(v[1]).toBeCloseTo(2, 6); expect(v[2]).toBeCloseTo(3, 6);
    expect(v[3]).toBeCloseTo(1, 6); expect(v[5]).toBeCloseTo(0, 6);
    expect(v[6]).toBeCloseTo(0.25, 6); expect(v[7]).toBeCloseTo(0, 6);
    expect(t.textures).toEqual([`gltf:${r.id}#0`]);
    const mat = scene.get(r.id!)!.components[Tag.Mesh]!.material as Record<string, unknown>;
    expect(mat).toMatchObject({ kind: "pbr", roughness: 0.7, paint: 0.6 });
    // Cut-outs carry glTF-MASK factors so the renderer alpha-tests them.
    const c = bakeTexturedBatch(kit, t, { card }, [{ source: "card", at: [0, 0, 0] }], { uri: "flats.webp" }, { alphaCutoff: 0.5, doubleSided: true });
    expect(t.meshes.get(`gltf:${c.id}#0`)!.pbrMaterial).toMatchObject({ alphaCutoff: 0.5, baseColorAlpha: 1, doubleSided: true });
    expect(bakeTexturedBatch(kit, t, { card }, [], { uri: "x" }).id).toBeNull();
  });

  it("neonSign face: false draws the four tubes only", () => {
    const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });
    const kit = new StageKit(scene, "n");
    expect(neonSign(kit, [0, 3, 0], 2, 1, 0, [2, 0.5, 2]).length).toBe(5);
    expect(neonSign(kit, [0, 3, 0], 2, 1, 0, [2, 0.5, 2], undefined, { face: false }).length).toBe(4);
  });
});
