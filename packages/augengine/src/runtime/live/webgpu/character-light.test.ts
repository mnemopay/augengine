/**
 * Character light (opt-in material `fill`): a camera-side key so figures read in a dark set, and the
 * per-character rim colour on TEXTURED models (the fill variant drops UV tiling so emissive.a can carry
 * it). Off means the draw is exactly what it was: the default-variant digest in stylize.test.ts pins
 * every default shader; these tests pin where the new code lives and how it is fed.
 */
import { describe, expect, it } from "vitest";
import { buildWgsl, pipelineKeyString, type PipelineKey } from "./pipeline-factory.js";
import { fastPipelineKey, fillOf, writeMaterialParams } from "./renderer.js";

const key = (over: Partial<PipelineKey> = {}): PipelineKey => ({
  materialKind: "pbr", vertexStride: 8, sampleCount: 1, hasVertexColors: false, hasMorphTargets: false,
  hasPbrBaseColorTexture: true, hasPbrMetallicRoughnessTexture: false, hasPbrNormalTexture: false, ...over,
} as PipelineKey);

describe("character light (material fill)", () => {
  it("fill code lives only in the fill variant; textured draws without it keep their UV tiling and no rim tint", () => {
    for (const k of [key(), key({ rim: true }), key({ paint: true, rim: true }), key({ hasPbrBaseColorTexture: false, vertexStride: 6, hasVertexColors: true, rim: true })]) {
      const w = buildWgsl(k);
      expect(w, pipelineKeyString(k)).not.toContain("fillK");
      expect(pipelineKeyString(k)).not.toContain("fill");
    }
    const plainTex = buildWgsl(key({ rim: true }));
    expect(plainTex).toContain("select(1.0, u_draw.emissive.a, u_draw.emissive.a > 0.0)");
    expect(plainTex).not.toContain("rimPk");
  });

  it("the fill variant on a textured model: no tiling, the key from beside the lens, the rim colour read from emissive.a", () => {
    const w = buildWgsl(key({ fill: true, rim: true }));
    expect(w).toContain("let uv = in.uv;");
    expect(w).not.toContain("u_draw.emissive.a > 0.0");
    expect(w).toContain("let fillK = u_draw.params.w;");
    expect(w).toContain("if (fillK > 0.0)");
    expect(w).toContain("rimPk");
    // The fill goes through the material's own light response (one function, the paint bands when painted).
    const painted = buildWgsl(key({ fill: true, rim: true, paint: true }));
    expect(painted.match(/fn augengine_pbr_light\(/g)?.length).toBe(1);
    expect(painted).toContain("augengine_brush");
    expect(painted.indexOf("fillK")).toBeLessThan(painted.indexOf("augengine_paint_finish(lit)"));
    expect(painted).not.toMatch(/@!?paint-(begin|end)/);
    // Skinned characters with natural light / PCSS / double-sided all compile the block.
    for (const k of [key({ fill: true, natural: true, pcss: true }), key({ fill: true, doubleSided: true }), key({ fill: true, toon: true }), key({ fill: true, hasPbrBaseColorTexture: false, vertexStride: 6, hasVertexColors: true })]) {
      expect(buildWgsl(k), pipelineKeyString(k)).toContain("let fillK = u_draw.params.w;");
    }
  });

  it("never in an alpha-masked variant (params.z is the cutoff there)", () => {
    const w = buildWgsl(key({ fill: true, alphaMask: true, rim: true }));
    expect(w).not.toContain("fillK");
    expect(w).toContain("discard");
  });

  it("cache keys separate the variant; without it the numeric key is master's", () => {
    expect(pipelineKeyString(key({ fill: true }))).toContain("|fill");
    const a = fastPipelineKey("pbr", 8, 1, false, false, true, false, false, false, false, false, false, false, false, true, false, false);
    expect(fastPipelineKey("pbr", 8, 1, false, false, true, false, false, false, false, false, false, false, false, true, false, false, false, false)).toBe(a);
    expect(fastPipelineKey("pbr", 8, 1, false, false, true, false, false, false, false, false, false, false, false, true, false, false, false, true)).not.toBe(a);
  });

  it("strength: material fill, 0 when absent or not a positive number; material params are unchanged by it", () => {
    expect(fillOf({})).toBe(0);
    expect(fillOf({ fill: -2 })).toBe(0);
    expect(fillOf({ fill: Number.NaN })).toBe(0);
    expect(fillOf({ fill: 1.6 })).toBe(1.6);
    const out = [9, 9, 9, 9];
    writeMaterialParams(out, 0, "pbr", { metallic: 0, roughness: 0.7, rim: 0.4, fill: 1.6 });
    expect(out).toEqual([0, 0.7, 0.4, 0]);
  });
});
