/**
 * Opt-in look features for action games (phase-4 brawler): the PBR rim light (material `rim`,
 * `rimColor`) and the composite pass's chromatic aberration / vignette. Each is off unless asked
 * for, and off means the draw / pass is exactly what it was: these tests pin the defaults.
 */
import { describe, expect, it } from "vitest";
import { buildWgsl, type PipelineKey } from "./pipeline-factory.js";
import { rimOf, rimTintOf, writeMaterialParams } from "./renderer.js";
import { packDrawRecord, DRAW_RECORD_FLOATS } from "./instanced-draws.js";
import { COMPOSITE_TONEMAP_PASS, impactCompositeShader, stylizedCompositeShader } from "./post-processing.js";
import { fastPipelineKey } from "./renderer.js";

const key = (over: Partial<PipelineKey> = {}): PipelineKey => ({
  materialKind: "pbr",
  vertexStride: 16,
  sampleCount: 1,
  hasVertexColors: true,
  hasMorphTargets: false,
  hasPbrBaseColorTexture: false,
  hasPbrMetallicRoughnessTexture: false,
  hasPbrNormalTexture: false,
  ...over,
} as PipelineKey);

describe("PBR rim light (opt-in)", () => {
  it("a material without rim packs 0 into params.z, exactly as before", () => {
    const out = [9, 9, 9, 9];
    writeMaterialParams(out, 0, "pbr", { metallic: 0.2, roughness: 0.6 });
    expect(out).toEqual([0.2, 0.6, 0, 0]);
    expect(rimOf({})).toBe(0);
    expect(rimOf({ rim: -1 })).toBe(0);
    expect(rimOf({ rim: Number.NaN })).toBe(0);
  });

  it("rim strength rides in params.z", () => {
    const out = [0, 0, 0, 0];
    writeMaterialParams(out, 0, "pbr", { metallic: 0, roughness: 0.8, rim: 1.4 });
    expect(out[2]).toBe(1.4);
  });

  it("rim colour packs exactly into one f32 (0 = none) and round-trips through the draw record", () => {
    expect(rimTintOf({})).toBe(0);
    const v = rimTintOf({ rimColor: [1, 0.5, 0] });
    expect(v).toBe(1 + 255 * 65536 + 128 * 256 + 0);
    expect(Math.fround(v)).toBe(v);
    expect(rimTintOf({ rimColor: [1, 1, 1] })).toBeLessThanOrEqual(2 ** 24);
    const rec = new Float32Array(DRAW_RECORD_FLOATS);
    packDrawRecord(rec, 0, new Float32Array(16), [1, 1, 1], [0, 0.5, 1, 0], [0, 0, 0], v);
    const bits = rec[27]! - 1;
    expect([(bits >> 16) & 255, (bits >> 8) & 255, bits & 255]).toEqual([255, 128, 0]);
    // The default argument keeps the old record (emissive.a = 0).
    packDrawRecord(rec, 0, new Float32Array(16), [1, 1, 1], [0, 0.5, 0, 0], [0, 0, 0]);
    expect(rec[27]).toBe(0);
  });

  it("rim code lives only in the rim variant (never alpha-masked); the tint is read only when untextured", () => {
    expect(buildWgsl(key())).not.toContain("rimK");
    const rim = buildWgsl(key({ rim: true }));
    expect(rim).toContain("let rimK = u_draw.params.z;");
    expect(rim).toContain("if (rimK > 0.0)");
    expect(rim).toContain("rimPk");
    const textured = buildWgsl(key({ hasPbrBaseColorTexture: true, vertexStride: 8, hasVertexColors: false, rim: true }));
    expect(textured).toContain("rimK");
    expect(textured).not.toContain("rimPk");
    const masked = buildWgsl(key({ hasPbrBaseColorTexture: true, vertexStride: 8, hasVertexColors: false, alphaMask: true, rim: true }));
    expect(masked).not.toContain("rimK");
    // The numeric cache key separates the variants; without rim it is master's number.
    const a = fastPipelineKey("pbr", 16, 1, true, false, false, false, false, false, false, false, false, false);
    expect(fastPipelineKey("pbr", 16, 1, true, false, false, false, false, false, false, false, false, false, false, true)).not.toBe(a);
    expect(fastPipelineKey("pbr", 16, 1, true, false, false, false, false, false, false, false, false, false, false, false)).toBe(a);
  });
});

describe("composite chromatic aberration + vignette (opt-in)", () => {
  it("live only in the impact variant (the default composite is untouched), in the spare uniform slot, gated on > 0", () => {
    expect(COMPOSITE_TONEMAP_PASS.shader).not.toContain("u._p.x");
    expect(COMPOSITE_TONEMAP_PASS.uniforms!.size).toBe(64);
    const s = impactCompositeShader();
    expect(s).toContain("if (u._p.x > 0.0)");
    expect(s).toContain("if (u._p.y > 0.0)");
  });

  it("splices into the stylized composite too (both anchors survive the style splice)", () => {
    const s = impactCompositeShader(stylizedCompositeShader());
    expect(s).toContain("style_apply");
    expect(s).toContain("u._p.x");
    expect(s).toContain("u._p.y");
  });
});
