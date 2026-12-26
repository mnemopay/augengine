/**
 * Signboard look (phase 5, opt-in): the paint variant of the PBR shader and the ink hull. Off
 * means the draw is exactly what it was (the default-variant digest in stylize.test.ts pins the
 * shaders); these tests pin where the new code lives and how it is fed.
 */
import { describe, expect, it } from "vitest";
import { buildWgsl, pipelineKeyString, type PipelineKey } from "./pipeline-factory.js";
import { fastPipelineKey, inkOf, paintOf } from "./renderer.js";
import { DRAW_RECORD_FLOATS, packDrawRecord } from "./instanced-draws.js";

const key = (over: Partial<PipelineKey> = {}): PipelineKey => ({
  materialKind: "pbr", vertexStride: 6, sampleCount: 1, hasVertexColors: true, hasMorphTargets: false,
  hasPbrBaseColorTexture: false, hasPbrMetallicRoughnessTexture: false, hasPbrNormalTexture: false, ...over,
} as PipelineKey);

describe("signboard paint (material paint)", () => {
  it("paint code lives only in the paint variant; it replaces Cook-Torrance, keeps one light function", () => {
    const plain = buildWgsl(key());
    expect(plain).not.toContain("augengine_brush");
    expect(plain).not.toContain("@paint");
    const paint = buildWgsl(key({ paint: true }));
    expect(paint).toContain("augengine_brush");
    expect(paint).toContain("augengine_paint_jit = augengine_brush(in.worldPos, N) * u_draw.color.a;");
    expect(paint).toContain("augengine_paint_finish(lit)");
    expect(paint).not.toContain("distribution_ggx(NdotH, roughness);\n  let G");
    expect(paint.match(/fn augengine_pbr_light\(/g)?.length).toBe(1);
    expect(paint.match(/let amb = /g)?.length).toBe(1);
    // No marker survives specialisation.
    expect(paint).not.toMatch(/@!?paint-(begin|end)/);
  });

  it("works with textures, instancing, natural light and alongside a cel style (paint wins on that material)", () => {
    for (const k of [key({ paint: true, hasPbrBaseColorTexture: true, vertexStride: 8, hasVertexColors: false }), key({ paint: true, instanced: true, hasVertexColors: false }), key({ paint: true, natural: true, pcss: true }), key({ paint: true, toon: true })]) {
      const w = buildWgsl(k);
      expect(w.match(/fn augengine_pbr_light\(/g)?.length, pipelineKeyString(k)).toBe(1);
      expect(w).toContain("augengine_brush");
    }
  });

  it("cache keys separate the variants; without paint / ink the numeric key is master's", () => {
    expect(pipelineKeyString(key())).not.toContain("paint");
    expect(pipelineKeyString(key({ paint: true }))).toContain("|paint");
    const a = fastPipelineKey("pbr", 6, 1, true, false, false, false, false, false, false, false, false, false, false, false);
    expect(fastPipelineKey("pbr", 6, 1, true, false, false, false, false, false, false, false, false, false, false, false, false, false)).toBe(a);
    expect(fastPipelineKey("pbr", 6, 1, true, false, false, false, false, false, false, false, false, false, false, false, true)).not.toBe(a);
    expect(fastPipelineKey("outline", 6, 1, false, false, false, false, false, false, false, false, false, false, false, false, false, true)).not.toBe(fastPipelineKey("outline", 6, 1, false, false, false, false, false, false, false, false, false, false));
  });

  it("strength rides in color.a of the draw record (1 = the default record)", () => {
    const rec = new Float32Array(DRAW_RECORD_FLOATS);
    packDrawRecord(rec, 0, new Float32Array(16), [1, 1, 1], [0, 0.5, 0, 0], [0, 0, 0]);
    expect(rec[19]).toBe(1);
    packDrawRecord(rec, 0, new Float32Array(16), [1, 1, 1], [0, 0.5, 0, 0], [0, 0, 0], 0, 0.6);
    expect(rec[19]).toBeCloseTo(0.6, 6);
    expect(paintOf({})).toBe(0);
    expect(paintOf({ paint: 3 })).toBe(1);
    expect(paintOf({ paint: -1 })).toBe(0);
  });
});

describe("ink hull (material ink)", () => {
  it("the ink outline is a world-space, distance-scaled hull; the default outline shader is untouched", () => {
    const ink = buildWgsl({ materialKind: "outline", vertexStride: 6, sampleCount: 1, ink: true });
    expect(ink).toContain("clamp(dist * u_draw.params.x, u_draw.params.y, u_draw.params.z)");
    expect(ink).toContain("@builtin(vertex_index) vi: u32");
    expect(ink).toContain("augengine_fog_factor(p)");
    const outline = buildWgsl({ materialKind: "outline", vertexStride: 6, sampleCount: 1 });
    expect(outline).not.toContain("u_draw.params.z)");
    expect(outline).toContain("in.position + in.normal * u_draw.params.x");
    expect(() => buildWgsl({ materialKind: "outline", vertexStride: 6, sampleCount: 1, ink: true, hasMorphTargets: true })).toThrow(/morph/);
    expect(inkOf({})).toBe(0);
    expect(inkOf({ ink: 0.003 })).toBe(0.003);
  });
});
