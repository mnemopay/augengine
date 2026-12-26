/**
 * Stylization (stylize.ts): the grade and LUT maths, the toon bands, the ink step, the style
 * uniform, and the guarantee that matters most for every other game on the engine: with no
 * style, the shaders the renderer compiles are byte-for-byte the ones it compiled before
 * stylization existed (the digest below was taken from master at 4f518e0).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildWgsl, canInstance, pipelineKeyString, specializeWgsl, type PipelineKey } from "./pipeline-factory.js";
import { COMPOSITE_TONEMAP_PASS, FXAA_PASS, TONEMAP_WGSL, stylizedCompositeShader } from "./post-processing.js";
import { TAA_WGSL, stylizedTaaShader } from "./temporal.js";
import { particleBlendState, particleCoverageBlendState } from "./particle-pass.js";
import {
  LUMA, STYLE_UNIFORM_FLOATS, TOON_FULL_THRESHOLD, TOON_LIT_THRESHOLD, TOON_MID_LEVEL,
  buildGradeLut, gradeColor, hsvToRgb, identityLut, inkLineStep, packStyleUniform, resolveStylize,
  rgbToHsv, sampleLut, skinWeight, spliceWgsl, toonBand, type GradeParams, type ResolvedStylize,
} from "./stylize.js";

const h16 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const luma = (c: readonly number[]) => c[0]! * LUMA[0] + c[1]! * LUMA[1] + c[2]! * LUMA[2];

describe("default rendering is untouched", () => {
  it("every default pipeline variant and post shader is byte-identical to master's", () => {
    // Same enumeration as the baseline script run on master (4f518e0) before any change.
    const out: Record<string, string> = {};
    for (const kind of ["unlit", "pbr", "cel", "vrm-mtoon", "outline"] as const) for (const stride of [6, 8] as const) for (const natural of [false, true]) for (const pcss of [false, true]) for (const inst of [false, true]) {
      const key: PipelineKey = { materialKind: kind, vertexStride: stride, sampleCount: 1, hasVertexColors: stride === 6, natural, pcss, ...(inst ? { instanced: true } : {}) };
      if (inst && !canInstance(key)) continue;
      out[pipelineKeyString(key)] = h16(buildWgsl(key));
    }
    out["pbr-tex"] = h16(buildWgsl({ materialKind: "pbr", vertexStride: 8, sampleCount: 1, hasPbrBaseColorTexture: true, hasPbrMetallicRoughnessTexture: true, hasPbrNormalTexture: true, natural: true, pcss: true, alphaMask: true, doubleSided: true }));
    out.composite = h16(COMPOSITE_TONEMAP_PASS.shader);
    out.fxaa = h16(FXAA_PASS.shader);
    out.tonemap = h16(TONEMAP_WGSL);
    out.taa = h16(TAA_WGSL);
    expect(Object.keys(out).length).toBe(69);
    const digest = h16(Object.entries(out).map(([k, v]) => `${k}=${v}`).join("\n"));
    expect(digest).toBe("35ab94dc3c73ce95");
  });

  it("no style marker survives into any compiled shader", () => {
    for (const toon of [false, true]) for (const natural of [false, true]) for (const pcss of [false, true]) {
      const w = buildWgsl({ materialKind: "pbr", vertexStride: 8, sampleCount: 1, natural, pcss, toon });
      expect(w).not.toMatch(/@!?(toon|natural|pcss)-(begin|end)/);
      expect(w.includes("augengine_toon_band")).toBe(toon);
    }
  });

  it("the toon variant replaces the lit functions instead of adding a second copy", () => {
    const w = buildWgsl({ materialKind: "pbr", vertexStride: 8, sampleCount: 1, natural: true, pcss: true, toon: true });
    expect(w.match(/fn augengine_pbr_light\(/g)?.length).toBe(1);
    expect(w.match(/fn augengine_shadow\(/g)?.length).toBe(1);
    expect(w.match(/fn augengine_env_ibl\(/g)?.length).toBe(1);
    expect(w.match(/let amb = /g)?.length).toBe(1);
    expect(pipelineKeyString({ materialKind: "pbr", vertexStride: 8, sampleCount: 1, toon: true })).toMatch(/\|toon$/);
    expect(pipelineKeyString({ materialKind: "pbr", vertexStride: 8, sampleCount: 1 })).not.toMatch(/toon/);
  });

  it("negated feature blocks: kept (markers removed) when off, cut when on", () => {
    const src = "a\n  // @!toon-begin\nold\n  // @!toon-end\n// @toon-begin\nnew\n// @toon-end\nb\n";
    expect(specializeWgsl(src, { natural: false, pcss: false })).toBe("a\nold\nb\n");
    expect(specializeWgsl(src, { natural: false, pcss: false, toon: true })).toBe("a\nnew\nb\n");
  });

  it("the stylized pass variants splice in at every anchor", () => {
    const c = stylizedCompositeShader();
    expect(c).toContain("style_apply(outc");
    expect(c).toContain("@group(0) @binding(5) var t_style_depth: texture_depth_2d;");
    const t = stylizedTaaShader();
    expect(t).toContain("shown = style_apply(shown");
    expect(t).toContain("let inkNow = style_ink_at(ic) * inkCover * inkCover;");
    expect(c).toContain("* styleCover * styleCover");
    expect(t).toContain("* select(1.0, outAo, aoOn);");
    // The default composite and TAA keep their exact source.
    expect(COMPOSITE_TONEMAP_PASS.shader).not.toContain("style_");
    expect(TAA_WGSL).not.toContain("style_");
  });

  it("particles keep their blend; the coverage variant only changes alpha (dst.a *= 1 - src.a)", () => {
    expect(particleBlendState("alpha")).toEqual({
      color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    });
    for (const b of ["alpha", "additive"] as const) {
      const c = particleCoverageBlendState(b);
      expect(c.color).toEqual(particleBlendState(b).color);
      expect(c.alpha).toEqual({ srcFactor: "zero", dstFactor: "one-minus-src-alpha", operation: "add" });
    }
  });

  it("spliceWgsl refuses a missing or repeated anchor", () => {
    expect(() => spliceWgsl("abc", [{ anchor: "x", after: "y" }])).toThrow(/exactly once/);
    expect(() => spliceWgsl("aa", [{ anchor: "a", after: "y" }])).toThrow(/exactly once/);
    expect(spliceWgsl("abc", [{ anchor: "b", before: "<", after: ">" }])).toBe("a<b>c");
  });
});

describe("colour grade and LUT", () => {
  const grid = (n: number) => { const out: number[][] = []; for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) for (let k = 0; k <= n; k++) out.push([i / n, j / n, k / n]); return out; };

  it("an empty grade is the identity", () => {
    for (const c of grid(6)) {
      const g = gradeColor(c, {});
      for (let i = 0; i < 3; i++) expect(g[i]).toBeCloseTo(c[i]!, 12);
    }
  });

  it("HSV round-trips", () => {
    for (const c of grid(5)) {
      const [h, s, v] = rgbToHsv(c);
      const back = hsvToRgb(h, s, v);
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(c[i]!, 10);
    }
  });

  it("LUT layout: red fastest, then green, then blue; alpha 255", () => {
    const n = 4;
    const lut = identityLut(n);
    expect(lut.length).toBe(n * n * n * 4);
    const texel = (i: number, j: number, k: number) => Array.from(lut.slice(((k * n + j) * n + i) * 4, ((k * n + j) * n + i) * 4 + 4));
    expect(texel(3, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(texel(0, 3, 0)).toEqual([0, 255, 0, 255]);
    expect(texel(0, 0, 3)).toEqual([0, 0, 255, 255]);
    expect(texel(1, 2, 3)).toEqual([85, 170, 255, 255]);
  });

  it("trilinear sampling of the identity LUT returns the input (8-bit storage)", () => {
    for (const size of [2, 16, 32]) {
      const lut = identityLut(size);
      for (const c of grid(7)) {
        const s = sampleLut(lut, size, c);
        for (let i = 0; i < 3; i++) expect(Math.abs(s[i]! - c[i]!)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
      }
    }
  });

  it("a baked 32³ LUT reproduces the grade it was built from (within 8-bit + interpolation error)", () => {
    const p: GradeParams = { saturation: 1.15, contrast: 1.06, shadowTint: [0.3, 0.2, 0.55], shadowAmount: 0.5, lift: [0.02, 0.01, 0.05], hueShifts: [{ hue: 210, width: 50, toHue: 178, amount: 0.4 }], skinProtect: 0.8 };
    const lut = buildGradeLut(32, (c) => gradeColor(c, p));
    let worst = 0;
    for (const c of grid(9)) {
      const a = sampleLut(lut, 32, c), b = gradeColor(c, p);
      for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(a[i]! - b[i]!));
    }
    // Hue pushes bend the colour cube, so trilinear can miss by a little between texels.
    expect(worst).toBeLessThan(0.04);
  });

  it("split toning tints shadows without changing their luma, and leaves highlights alone", () => {
    const p: GradeParams = { shadowTint: [0.3, 0.2, 0.6], shadowAmount: 1 };
    const dark = gradeColor([0.12, 0.12, 0.12], p);
    expect(luma(dark)).toBeCloseTo(0.12, 6);
    expect(dark[2]).toBeGreaterThan(dark[0]); // toward indigo
    const white = gradeColor([1, 1, 1], p);
    expect(white).toEqual([1, 1, 1]);
  });

  it("a grey ramp stays monotonic under a contrast + tint + lift grade (no crushed steps)", () => {
    const p: GradeParams = { saturation: 1.2, contrast: 1.08, shadowTint: [0.3, 0.2, 0.6], shadowAmount: 0.6, highlightTint: [1, 0.85, 0.6], highlightAmount: 0.15, lift: [0.03, 0.015, 0.07] };
    let prev = -1;
    for (let i = 0; i <= 64; i++) {
      const l = luma(gradeColor([i / 64, i / 64, i / 64], p));
      expect(l).toBeGreaterThan(prev);
      prev = l;
    }
    // Lift: black is raised (readable night shadows), white stays white.
    expect(luma(gradeColor([0, 0, 0], p))).toBeGreaterThan(0.01);
    expect(luma(gradeColor([1, 1, 1], p))).toBeGreaterThan(0.97);
  });

  it("hue pushes move the targeted hue and leave others (and greys) alone", () => {
    const p: GradeParams = { hueShifts: [{ hue: 210, width: 40, toHue: 175, amount: 0.5 }] };
    const sky = gradeColor(hsvToRgb(210, 0.6, 0.8), p);
    expect(rgbToHsv(sky)[0]).toBeCloseTo(192.5, 0);
    const gold = hsvToRgb(40, 0.8, 0.9);
    expect(gradeColor(gold, p)).toEqual(gold.map((x) => expect.closeTo(x, 9)));
    expect(gradeColor([0.4, 0.4, 0.4], p)).toEqual([0.4, 0.4, 0.4].map((x) => expect.closeTo(x, 9)));
  });

  it("skin tones are recognised and protected", () => {
    const skins = [[0.87, 0.67, 0.55], [0.63, 0.43, 0.32], [0.42, 0.27, 0.19], [0.28, 0.17, 0.12]];
    const p: GradeParams = { saturation: 1.3, shadowTint: [0.3, 0.2, 0.6], shadowAmount: 0.7, hueShifts: [{ hue: 20, width: 40, toHue: 340, amount: 0.8 }], skinProtect: 0.9 };
    for (const s of skins) {
      expect(skinWeight(s)).toBeGreaterThan(0.8);
      const g = gradeColor(s, p), raw = gradeColor(s, { ...p, skinProtect: 0 });
      const d = (a: readonly number[]) => Math.hypot(a[0]! - s[0]!, a[1]! - s[1]!, a[2]! - s[2]!);
      expect(d(g)).toBeLessThan(d(raw) * 0.25);
    }
    for (const notSkin of [[0.1, 0.8, 0.75], [0.9, 0.15, 0.55], [0.5, 0.5, 0.5], [0.02, 0.02, 0.03]]) expect(skinWeight(notSkin)).toBeLessThan(0.05);
  });
});

describe("toon bands and ink width", () => {
  it("2 bands: dark below the lit threshold, full above it", () => {
    expect(toonBand(0, 2, 0.03)).toBe(0);
    expect(toonBand(TOON_LIT_THRESHOLD - 0.05, 2, 0.03)).toBe(0);
    expect(toonBand(TOON_LIT_THRESHOLD + 0.05, 2, 0.03)).toBe(1);
    expect(toonBand(1, 2, 0.03)).toBe(1);
  });

  it("3 bands: a flat mid tone between the thresholds, monotonic overall", () => {
    const mid = (TOON_LIT_THRESHOLD + TOON_FULL_THRESHOLD) / 2;
    expect(toonBand(mid, 3, 0.03)).toBeCloseTo(TOON_MID_LEVEL, 9);
    expect(toonBand(mid - 0.05, 3, 0.03)).toBeCloseTo(TOON_MID_LEVEL, 9);
    expect(toonBand(1, 3, 0.03)).toBe(1);
    let prev = -1;
    for (let i = 0; i <= 200; i++) { const b = toonBand(i / 200, 3, 0.03); expect(b).toBeGreaterThanOrEqual(prev); prev = b; }
  });

  it("the ink step is the width scaled to the depth buffer, rounded, at least 1", () => {
    expect(inkLineStep(4.8, 1)).toBe(5);
    expect(inkLineStep(4.8, 0.8)).toBe(4);
    expect(inkLineStep(1.6, 1)).toBe(2);
    expect(inkLineStep(0.3, 1)).toBe(1);
  });
});

describe("stylize options and the style uniform", () => {
  const lut = identityLut(4);

  it("null, empty, or all-off options mean no stylization", () => {
    expect(resolveStylize(null)).toBeNull();
    expect(resolveStylize({})).toBeNull();
    expect(resolveStylize({ grade: { lut, size: 4, amount: 0 }, ink: { widthPx: 0 }, halftone: { cellPx: 6, strength: 0 } })).toBeNull();
  });

  it("validates the LUT", () => {
    expect(() => resolveStylize({ grade: { lut, size: 5 } })).toThrow(/bytes/);
    expect(() => resolveStylize({ grade: { lut: new Uint8Array(4), size: 1 } })).toThrow(/range/);
  });

  it("fills defaults and clamps", () => {
    const s = resolveStylize({ grade: { lut, size: 4, amount: 3 }, ink: { widthPx: 3, fadeStart: 50, fadeEnd: 10 }, cel: { bands: 3, softness: 9 } })!;
    expect(s.grade!.amount).toBe(1);
    expect(s.ink!.fadeEnd).toBeGreaterThan(s.ink!.fadeStart);
    expect(s.cel).toEqual({ bands: 3, softness: 0.2, flatten: 0.6 });
  });

  it("packs the uniform, reports changes only when a value changed, and gates ink", () => {
    const s = resolveStylize({ grade: { lut, size: 4 }, ink: { widthPx: 4.8, strength: 0.9 }, halftone: { cellPx: 13.5, strength: 0.3 } }) as ResolvedStylize;
    const u = new Float32Array(STYLE_UNIFORM_FLOATS).fill(Number.NaN);
    expect(packStyleUniform(u, s, 1000, 500, 0.8, -1.0001, -0.2, 1.5, true)).toBe(true);
    expect(u[0]).toBe(1); expect(u[1]).toBe(4);
    expect(u[2]).toBeCloseTo(0.3); expect(u[3]).toBe(13.5);
    expect(u[4]).toBeCloseTo(0.9); expect(u[5]).toBe(4); // 4.8 px × 0.8 depth/output
    expect(u[19]).toBeCloseTo(375); // focal length in depth px: 1.5 × 500 / 2
    expect(packStyleUniform(u, s, 1000, 500, 0.8, -1.0001, -0.2, 1.5, true)).toBe(false);
    expect(packStyleUniform(u, s, 1000, 500, 0.8, -1.0001, -0.2, 1.5, false)).toBe(true);
    expect(u[4]).toBe(0); // no sampleable depth: no ink
  });
});
