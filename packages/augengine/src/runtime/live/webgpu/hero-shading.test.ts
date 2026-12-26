/**
 * Hero character shading (opt-in material `hero`): where the code lives (its own variant, nothing
 * leaks into the default shaders - stylize.test.ts pins those byte for byte), how it is fed (the
 * per-draw uniform, the capsule lights), and the shader maths through their JS mirrors.
 */
import { describe, expect, it } from "vitest";
import { buildWgsl, canInstance, pipelineKeyString, type PipelineKey } from "./pipeline-factory.js";
import { fastPipelineKey, mipLevelCountFor } from "./renderer.js";
import {
  HERO_MAX_CAPSULES, HERO_UNIFORM_FLOATS, capsuleOcclusion, capsuleVisibility, heroOf, heroWrapDiffuse,
  packHeroUniform, pickCapsuleLights, skinMaskOf,
} from "./hero-shading.js";
import { skinWeight } from "./stylize.js";

const key = (over: Partial<PipelineKey> = {}): PipelineKey => ({
  materialKind: "pbr", vertexStride: 8, sampleCount: 1, hasVertexColors: false, hasMorphTargets: false,
  hasPbrBaseColorTexture: true, hasPbrMetallicRoughnessTexture: true, hasPbrNormalTexture: true, hero: true, ...over,
} as PipelineKey);

describe("hero variant: where the code lives", () => {
  it("only the hero variant compiles the hero code; its key says so", () => {
    for (const k of [key({ hero: false }), key({ hero: false, fill: true, rim: true }), key({ hero: false, alphaMask: true, natural: true, pcss: true })]) {
      expect(buildWgsl(k)).not.toContain("u_hero");
      expect(pipelineKeyString(k)).not.toContain("hero");
    }
    const w = buildWgsl(key());
    expect(pipelineKeyString(key())).toMatch(/\|hero$/);
    expect(w).toContain("@group(2) @binding(0) var<uniform> u_hero: HeroUniforms;");
    expect(w).toContain(`caps: array<vec4<f32>, ${2 * HERO_MAX_CAPSULES}>`);
    expect(w.match(/fn fs_main\(/g)?.length).toBe(1);
    // Capsule shadows per vertex (one varying), read by the fragment stage.
    expect(w).toContain("@location(13) heroVis: vec4<f32>,");
    expect(w).toContain("hv.x = hero_caps_shadow(hP, normalize(-u_frame.lightDir.xyz), 4.0);");
    expect(w).toContain("let keyVis = augengine_shadow(in.worldPos, N, in.clipPos.xy) * in.heroVis.x;");
    expect(w.match(/fn hero_caps_shadow\(/g)?.length).toBe(1);
    expect(w).toContain("augengine_sample_normal(Ng, in.worldPos, uv)");
    expect(w).toContain("let orm = textureSample(t_metallic_roughness, s_pbr, uv);");
    expect(w).not.toMatch(/@!?(natural|pcss|toon|paint)-(begin|end)/);
    expect(w).not.toContain("augengine_env_ibl(N, V, albedo");
    expect(buildWgsl(key({ natural: true }))).toContain("augengine_env_ibl(N, V, albedo, metallic, rough, F0, amb)");
  });

  it("without ORM / normal textures it compiles without sampling them", () => {
    const w = buildWgsl(key({ hasPbrMetallicRoughnessTexture: false, hasPbrNormalTexture: false }));
    expect(w).not.toContain("t_metallic_roughness");
    expect(w).not.toContain("t_normal");
    expect(w).toContain("let orm = vec4<f32>(1.0, 1.0, 1.0, 0.0);");
  });

  it("hair cards: a hard cut-out at 1x, a sharpened alpha for alpha-to-coverage at 4x", () => {
    const one = buildWgsl(key({ alphaMask: true }));
    expect(one).toContain("if (base.a < u_hero.look.z) { discard; }");
    expect(one).not.toContain("fwidth(base.a)");
    const four = buildWgsl(key({ alphaMask: true, sampleCount: 4 }));
    expect(four).toContain("fwidth(base.a)");
    expect(four).toContain("return vec4<f32>(fogged * u_frame.exposure.rgb + u_draw.emissive.rgb * u_frame.exposure.a, aOut);");
    expect(buildWgsl(key({ doubleSided: true }))).toContain("@builtin(front_facing) frontFacing: bool");
  });

  it("refuses what it cannot be: untextured, morph targets, toon / paint; never instanced", () => {
    expect(() => buildWgsl(key({ hasPbrBaseColorTexture: false }))).toThrow(/base-colour/);
    expect(() => buildWgsl(key({ hasMorphTargets: true }))).toThrow(/morph/);
    expect(() => buildWgsl(key({ paint: true }))).toThrow(/toon \/ paint/);
    expect(canInstance(key())).toBe(false);
  });

  it("the numeric cache key without hero is the old one; with it, a new one", () => {
    const old = fastPipelineKey("pbr", 8, 1, false, false, true, true, true, false, false, false, false, false, false, false, false, false, false, false);
    expect(fastPipelineKey("pbr", 8, 1, false, false, true, true, true, false, false, false, false, false, false, false, false, false, false, false, false)).toBe(old);
    expect(fastPipelineKey("pbr", 8, 1, false, false, true, true, true, false, false, false, false, false, false, false, false, false, false, false, true)).not.toBe(old);
  });

  it("mip chains go down to 1x1", () => {
    expect(mipLevelCountFor(2048, 2048)).toBe(12);
    expect(mipLevelCountFor(2048, 1024)).toBe(12);
    expect(mipLevelCountFor(1, 1)).toBe(1);
  });
});

describe("hero uniform", () => {
  it("absent = no hero; the mask follows the textures unless the material says", () => {
    expect(heroOf({}, true)).toBeNull();
    expect(heroOf({ hero: {} }, true)!.maskMode).toBe(2);
    expect(heroOf({ hero: {} }, false)!.maskMode).toBe(3);
    expect(heroOf({ hero: { skinMask: "orm-alpha" } }, false)!.maskMode).toBe(3);
    expect(heroOf({ hero: { skinMask: "none" } }, true)!.maskMode).toBe(0);
    expect(heroOf({ hero: { skinMask: "all" } }, false)!.maskMode).toBe(1);
    const h = heroOf({ hero: { skin: 3, wrap: -1, ao: 0.5, specular: Number.NaN } }, false)!;
    expect([h.skin, h.wrap, h.ao, h.specular]).toEqual([1, 0, 0, 1]);
    expect(heroOf({ hero: { capsules: { joints: Array.from({ length: 30 }, (_, i) => [i, i + 1, 0.05] as [number, number, number]) } } }, true)!.capsules.length).toBe(HERO_MAX_CAPSULES);
  });

  it("packs into the layout the shader reads", () => {
    const h = heroOf({ hero: { skin: 0.8, wrap: 0.6, scatter: [1, 0.5, 0.3], capsules: { joints: [[0, 1, 0.05]], strength: 0.7, ao: 0.6 } } }, true)!;
    const out = new Float32Array(HERO_UNIFORM_FLOATS);
    const caps = Float32Array.from([1, 2, 3, 0.04, 4, 5, 6]);
    packHeroUniform(out, h, { rim: 0.4, fill: 1.2, cutoff: 0.5, rimColor: [1, 0.5, 0.25] }, caps, 1, 3, -1);
    expect(Array.from(out.slice(0, 20)).map((v) => +v.toFixed(4))).toEqual([0.8, 0.6, 2, 1, 1, 0.5, 0.3, 1, 0.4, 1.2, 0.5, 1, 1, 0.5, 0.25, 0.7, 1, 3, -1, 0.6]);
    expect(Array.from(out.slice(20, 28)).map((v) => +v.toFixed(4))).toEqual([1, 2, 3, 0.04, 4, 5, 6, 0]);
    expect(out.length * 4).toBe((5 + 2 * HERO_MAX_CAPSULES) * 16);
  });

  it("capsule shadows go to the two lights that light the character most", () => {
    const L = (x: number, i: number, range = 10) => ({ position: [x, 2, 0] as [number, number, number], range, radiance: [i, i, i] as [number, number, number] });
    const out: [number, number] = [-1, -1];
    expect(pickCapsuleLights([L(10, 50), L(1, 2), L(-2, 3), L(0.5, 0.5, 0.2)], [0, 1.2, 0], out)).toEqual([1, 2]);
    expect(pickCapsuleLights([], [0, 0, 0], out)).toEqual([-1, -1]);
  });
});

describe("hero shading maths (JS mirrors of the WGSL)", () => {
  it("wrapped diffuse: w = 0 is Lambert; with wrap the terminator stays lit; red wraps furthest", () => {
    for (const x of [-0.5, 0, 0.3, 1]) expect(heroWrapDiffuse(x, 0)).toBeCloseTo(Math.max(0, x), 9);
    expect(heroWrapDiffuse(0, 0.5)).toBeGreaterThan(0);
    expect(heroWrapDiffuse(-0.2, 0.5 * 1)).toBeGreaterThan(heroWrapDiffuse(-0.2, 0.5 * 0.26));
    // Facing the light it is exactly Lambert's 1; the wrap adds at most (1 + w) / 2 x Lambert's total light.
    expect(heroWrapDiffuse(1, 0.5)).toBeCloseTo(1, 9);
    let lam = 0, wr = 0;
    for (let i = 0; i < 2000; i++) { const x = -1 + (2 * (i + 0.5)) / 2000; lam += Math.max(0, x); wr += heroWrapDiffuse(x, 0.5); }
    expect(wr).toBeLessThanOrEqual(lam * 1.5 * 1.0001);
    expect(wr).toBeGreaterThan(lam);
  });

  it("the albedo skin mask matches the grade's skin protection", () => {
    for (const c of [[0.87, 0.67, 0.55], [0.42, 0.27, 0.19], [0.1, 0.8, 0.75], [0.5, 0.5, 0.5], [0.9, 0.15, 0.55]]) expect(skinMaskOf(c)).toBeCloseTo(skinWeight(c), 9);
  });

  it("capsule visibility: blocked between, clear beside or behind, softer further away", () => {
    const a = [0, 1, -0.5], b = [0, 1, 0.5];
    expect(capsuleVisibility([0, 0, 0], [0, 1, 0], 10, a, b, 0.1)).toBeLessThan(0.01);
    expect(capsuleVisibility([0.5, 0, 0], [0, 1, 0], 10, a, b, 0.1)).toBeGreaterThan(0.99);
    expect(capsuleVisibility([0, 0, 0], [0, -1, 0], 10, a, b, 0.1)).toBeGreaterThan(0.99);
    // Stops at the light: a light closer than the capsule is not shadowed by it.
    expect(capsuleVisibility([0, 0, 0], [0, 1, 0], 0.5, a, b, 0.1)).toBeGreaterThan(0.99);
    // The same edge offset reads softer (more partial) from further away.
    const near = capsuleVisibility([0.12, 0.8, 0], [0, 1, 0], 10, a, b, 0.1);
    const far = capsuleVisibility([0.12, -2, 0], [0, 1, 0], 10, a, b, 0.1);
    expect(near).toBeGreaterThan(far);
  });

  it("capsule occlusion: a limb beside a surface darkens it; its own back side does not", () => {
    const a = [0, 0, 0], b = [0, 1, 0];
    expect(capsuleOcclusion([0.2, 0.5, 0], [-1, 0, 0], a, b, 0.08)).toBeGreaterThan(0.1);
    expect(capsuleOcclusion([0.2, 0.5, 0], [1, 0, 0], a, b, 0.08)).toBe(0);
    expect(capsuleOcclusion([1.5, 0.5, 0], [-1, 0, 0], a, b, 0.08)).toBeLessThan(0.01);
  });
});

describe("multiply variant (contact shadows)", () => {
  it("only materials that ask compile it; it multiplies, fades with fog and never instances", () => {
    const k = { materialKind: "unlit", vertexStride: 6, sampleCount: 1, hasVertexColors: true } as PipelineKey;
    expect(buildWgsl(k)).not.toContain("color.a);");
    expect(pipelineKeyString(k)).not.toContain("mul");
    const m = { ...k, multiply: true } as PipelineKey;
    expect(pipelineKeyString(m)).toMatch(/\|mul$/);
    expect(buildWgsl(m)).toContain("let m = mix(vec3<f32>(1.0), u_draw.color.rgb * in.color.rgb, u_draw.color.a);");
    expect(buildWgsl(m)).toContain("augengine_fog_factor(in.worldPos)");
    expect(canInstance(m)).toBe(false);
    expect(() => buildWgsl({ ...m, materialKind: "pbr" } as PipelineKey)).toThrow(/unlit/);
  });
});
