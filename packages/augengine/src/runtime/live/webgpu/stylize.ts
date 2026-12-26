/**
 * Opt-in stylization for the live renderer: a display-space colour grade
 * (3D LUT), ink outlines, a halftone screen in the shadows, and cel (toon)
 * lighting. Everything here is off by default; with `setStylize(null)` the
 * renderer draws through exactly the passes and pipelines it always had.
 *
 * Where each piece runs, and why:
 *
 *  - Grade, ink and halftone run in STYLIZED VARIANTS of the two passes that
 *    already tonemap (the non-TAA composite, post-processing.ts, and the
 *    fused TAA resolve, temporal.ts). A grade after the tonemap costs one 3D
 *    texture fetch in a pass that runs anyway; a separate full-screen pass
 *    would cost a full-resolution write + read (~2 ms at 3x on Intel UHD).
 *    The variants are separate pipelines built on first use, so a game that
 *    never stylizes never compiles them.
 *  - Ink is a depth-only edge detect. In view space a plane's 1/z is an
 *    affine function of screen position, so the second difference of 1/z is
 *    exactly zero on every plane, however steeply it is seen. Non-zero second
 *    differences are creases (a change of surface normal) or silhouettes (a
 *    depth discontinuity), which is what a normal + depth edge detect finds,
 *    without a normal buffer. Normal-mapped detail (water ripples) has no
 *    depth, so it is never outlined. Silhouettes are inked on the near side
 *    only, so a line is one width wide on either kind of edge.
 *  - Under TAA the depth is jittered each frame, so a line computed from it
 *    would crawl by a pixel. The TAA variant accumulates the ink coverage in
 *    the history's alpha (free while SSAO is off), which averages the jitter
 *    into an anti-aliased line, the same way TAA anti-aliases geometry.
 *  - Cel lighting is a `toon` pipeline variant of the PBR shader
 *    (pipeline-factory.ts): the key/fill/local diffuse goes through 2-3
 *    smoothstepped bands, shadows get a hard edge, the ambient is flattened
 *    toward its up-facing value, and highlights become hard shapes. Doing
 *    this in the lit shader quantises LIGHT, not albedo; a post pass that
 *    posterises the final image would also posterise textures, the sky and
 *    the HUD-free UI colours, which reads as banding, not as a comic.
 *
 * The CPU functions below (gradeColor, buildGradeLut, sampleLut, toonBand,
 * inkLineStep) mirror the shaders and are what the unit tests check.
 */

import type { Vec3 } from "../../../scene/types.js";

// ─── Public options ──────────────────────────────────────────────────

export interface StylizeGrade {
  /** RGBA8 3D LUT, size³ texels, red fastest then green then blue (buildGradeLut). */
  lut: Uint8Array;
  /** Edge length of the LUT (2-64). */
  size: number;
  /** Blend of graded over ungraded colour, 0-1 (default 1). */
  amount?: number;
}

export interface StylizeInk {
  /** Line width in device pixels at full resolution (the renderer scales it under TAA). */
  widthPx: number;
  /** Opacity of the line, 0-1 (default 1). */
  strength?: number;
  /** Ink colour in display space (default near-black indigo). */
  color?: Vec3;
  /** Silhouette threshold: relative step in 1/z (default 0.12). */
  silhouette?: number;
  /** Crease threshold in 1/m: change of 1/z slope per pixel × focal length (default 0.35). */
  crease?: number;
  /** View distance (m) where lines start to fade, and where they are gone (defaults 80, 200). */
  fadeStart?: number;
  fadeEnd?: number;
}

export interface StylizeHalftone {
  /** Dot cell size in device pixels. */
  cellPx: number;
  /** How dark the dots are, 0-1. */
  strength: number;
  /** Display luma below which dots appear (default 0.33). */
  threshold?: number;
}

export interface StylizeCel {
  /** 2 (lit / shadow) or 3 (adds a mid tone). */
  bands: 2 | 3;
  /** Half-width of each band step in N·L units (default 0.04). */
  softness?: number;
  /** How far the ambient is flattened toward its up-facing value, 0-1 (default 0.6). */
  flatten?: number;
}

export interface StylizeOptions {
  grade?: StylizeGrade | null;
  ink?: StylizeInk | null;
  halftone?: StylizeHalftone | null;
  cel?: StylizeCel | null;
}

/** Fully resolved stylize state (what the renderer and passes read). */
export interface ResolvedStylize {
  grade: { lut: Uint8Array; size: number; amount: number } | null;
  ink: { widthPx: number; strength: number; color: Vec3; silhouette: number; crease: number; fadeStart: number; fadeEnd: number } | null;
  halftone: { cellPx: number; strength: number; threshold: number } | null;
  cel: { bands: 2 | 3; softness: number; flatten: number } | null;
}

const fin = (v: number | undefined, d: number) => (v !== undefined && Number.isFinite(v) ? v : d);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Validate and fill defaults. Null (or every part null) = stylization off. */
export function resolveStylize(o: StylizeOptions | null | undefined): ResolvedStylize | null {
  if (!o) return null;
  let grade: ResolvedStylize["grade"] = null;
  if (o.grade) {
    const size = Math.round(o.grade.size);
    if (!(size >= 2 && size <= 64)) throw new Error(`stylize: LUT size ${o.grade.size} out of range 2-64`);
    if (o.grade.lut.length !== size * size * size * 4) throw new Error(`stylize: LUT has ${o.grade.lut.length} bytes, expected ${size ** 3 * 4}`);
    const amount = clamp01(fin(o.grade.amount, 1));
    if (amount > 0) grade = { lut: o.grade.lut, size, amount };
  }
  let ink: ResolvedStylize["ink"] = null;
  if (o.ink && fin(o.ink.widthPx, 0) > 0 && fin(o.ink.strength, 1) > 0) {
    const fadeStart = Math.max(0, fin(o.ink.fadeStart, 80));
    ink = {
      widthPx: o.ink.widthPx,
      strength: clamp01(fin(o.ink.strength, 1)),
      color: o.ink.color ?? [0.05, 0.04, 0.1],
      silhouette: Math.max(1e-4, fin(o.ink.silhouette, 0.12)),
      crease: Math.max(1e-4, fin(o.ink.crease, 0.35)),
      fadeStart,
      fadeEnd: Math.max(fadeStart + 1e-3, fin(o.ink.fadeEnd, 200)),
    };
  }
  let halftone: ResolvedStylize["halftone"] = null;
  if (o.halftone && fin(o.halftone.strength, 0) > 0 && fin(o.halftone.cellPx, 0) >= 2) {
    halftone = { cellPx: o.halftone.cellPx, strength: clamp01(o.halftone.strength), threshold: clamp01(fin(o.halftone.threshold, 0.33)) };
  }
  let cel: ResolvedStylize["cel"] = null;
  if (o.cel) {
    cel = { bands: o.cel.bands === 2 ? 2 : 3, softness: Math.min(0.2, Math.max(0.002, fin(o.cel.softness, 0.04))), flatten: clamp01(fin(o.cel.flatten, 0.6)) };
  }
  if (!grade && !ink && !halftone && !cel) return null;
  return { grade, ink, halftone, cel };
}

/** True when the post side (grade, ink or halftone) has work: the stylized pass variants run. */
export function stylizePostActive(s: ResolvedStylize | null): boolean {
  return !!s && (!!s.grade || !!s.ink || !!s.halftone);
}

// ─── Colour grade (CPU; baked into the LUT) ──────────────────────────

/** A hue-selective push: hues near `hue` move toward `toHue` and gain saturation. */
export interface HueShift {
  /** Centre of the affected hue range, degrees. */
  hue: number;
  /** Half-width of the range, degrees: the weight is a smooth bell from 1 at the centre to 0 here. */
  width: number;
  /** Target hue, degrees. */
  toHue: number;
  /** Fraction of the centre-to-target rotation applied, 0-1 (the whole range turns together). */
  amount: number;
  /** Saturation multiplier inside the range (default 1). */
  saturation?: number;
}

/**
 * A display-space grade (all colours gamma-encoded, 0-1). Applied in this
 * order: saturation, hue shifts, split toning (shadow / highlight tints by
 * luma, weaker on saturated colours), a sigmoid contrast about mid-grey, then lift. Skin hues (orange-red, low to
 * medium saturation) are protected: the graded colour is blended back
 * toward the original there by `skinProtect`.
 */
export interface GradeParams {
  /** Saturation multiplier about luma (1 = unchanged). */
  saturation?: number;
  /** Contrast about mid-grey (1 = unchanged). */
  contrast?: number;
  /** Shadow tint colour and how strongly it replaces dark tones (0-1). */
  shadowTint?: Vec3;
  shadowAmount?: number;
  /** Highlight tint and strength (0-1). */
  highlightTint?: Vec3;
  highlightAmount?: number;
  /** Raises the black point toward this colour (0 = none). */
  lift?: Vec3;
  hueShifts?: HueShift[];
  /** 0-1: how fully skin tones keep their original colour. */
  skinProtect?: number;
}

export const LUMA: Vec3 = [0.2126, 0.7152, 0.0722];
const luma = (c: readonly number[]) => c[0]! * LUMA[0] + c[1]! * LUMA[1] + c[2]! * LUMA[2];
const smooth = (e0: number, e1: number, x: number) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

/** RGB (0-1) to hue (degrees, 0-360), saturation (HSV, 0-1), value. */
export function rgbToHsv(c: readonly number[]): [number, number, number] {
  const r = c[0]!, g = c[1]!, b = c[2]!;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-9) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx > 1e-9 ? d / mx : 0, mx];
}

export function hsvToRgb(h: number, s: number, v: number): Vec3 {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = v * s, x = c * (1 - Math.abs((hh % 2) - 1)), m = v - c;
  const [r, g, b] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

/** Signed shortest angle from a to b, degrees (-180..180]. */
export function hueDelta(a: number, b: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/**
 * How much a colour reads as skin, 0-1: hue 8-50° (fading out by 0° / 62°),
 * saturation 0.15-0.65, and not near black. Wide on purpose: the protection
 * only blends back toward the original colour, so a false positive just
 * grades a warm colour less.
 */
export function skinWeight(c: readonly number[]): number {
  const [h, s, v] = rgbToHsv(c);
  const hw = h <= 50 ? smooth(0, 8, h) : 1 - smooth(50, 62, h);
  const hueOk = h > 300 ? 0 : hw;
  const sw = smooth(0.08, 0.18, s) * (1 - smooth(0.62, 0.78, s));
  return hueOk * sw * smooth(0.12, 0.3, v);
}

/** Contrast curve used by the grade: x^k / (x^k + (1 - x)^k) on 0-1. */
export function sigmoidContrast(x: number, k: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const a = Math.pow(x, k), b = Math.pow(1 - x, k);
  return a / (a + b);
}

/** Apply a grade to one display-space colour. Pure; mirrors what the LUT stores. */
export function gradeColor(input: readonly number[], p: GradeParams): Vec3 {
  const c0: Vec3 = [clamp01(input[0]!), clamp01(input[1]!), clamp01(input[2]!)];
  let c: Vec3 = [c0[0], c0[1], c0[2]];
  // Saturation about luma.
  const sat = fin(p.saturation, 1);
  if (sat !== 1) {
    const l = luma(c);
    c = [l + (c[0] - l) * sat, l + (c[1] - l) * sat, l + (c[2] - l) * sat];
    c = [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])];
  }
  // Hue-selective pushes (value kept).
  if (p.hueShifts?.length) {
    let [h, s, v] = rgbToHsv(c);
    let dh = 0, sm = 1;
    for (const hs of p.hueShifts) {
      // A bell over the whole half-width (not flat then a short ramp): the gentlest slope for a
      // given rotation, so a gradient through the edge of the range does not band.
      const w = (1 - smooth(0, hs.width, Math.abs(hueDelta(hs.hue, h)))) * smooth(0.04, 0.16, s);
      if (w <= 0) continue;
      // A rotation of the whole range by a fixed (weighted) offset, not a pull toward the target
      // from each hue: the latter yanks the range's edges hardest where the weight falls off,
      // which stretches a smooth gradient (a sky) into a visible band.
      dh += hueDelta(hs.hue, hs.toHue) * hs.amount * w;
      sm *= 1 + (fin(hs.saturation, 1) - 1) * w;
    }
    if (dh !== 0 || sm !== 1) {
      h += dh;
      s = clamp01(s * sm);
      c = hsvToRgb(h, s, v);
      void v;
    }
  }
  // Split toning: tint dark tones toward shadowTint, bright tones toward highlightTint,
  // keeping each colour's luma (the tint changes hue, not brightness).
  const l = luma(c);
  const sa = fin(p.shadowAmount, 0), ha = fin(p.highlightAmount, 0);
  if ((sa > 0 && p.shadowTint) || (ha > 0 && p.highlightTint)) {
    // Saturated colours (a red kerb, a neon sign) keep their hue: the tint is for neutrals and darks.
    const keepSat = 1 - 0.7 * rgbToHsv(c)[1];
    const ws = sa > 0 && p.shadowTint ? sa * (1 - smooth(0.0, 0.55, l)) * keepSat : 0;
    const wh = ha > 0 && p.highlightTint ? ha * smooth(0.45, 1.0, l) * keepSat : 0;
    const tint = (t: Vec3) => { const lt = Math.max(luma(t), 1e-4); return [t[0] * l / lt, t[1] * l / lt, t[2] * l / lt] as Vec3; };
    if (ws > 0) { const t = tint(p.shadowTint!); c = [c[0] + (t[0] - c[0]) * ws, c[1] + (t[1] - c[1]) * ws, c[2] + (t[2] - c[2]) * ws]; }
    if (wh > 0) { const t = tint(p.highlightTint!); c = [c[0] + (t[0] - c[0]) * wh, c[1] + (t[1] - c[1]) * wh, c[2] + (t[2] - c[2]) * wh]; }
  }
  // Contrast about mid-grey as a sigmoid (x^k / (x^k + (1 - x)^k)): slope k at 0.5, 0 and 1
  // fixed, strictly monotonic, so it never clips the darkest shadow detail to flat black the way
  // a linear (x - 0.5) * k + 0.5 does. Then lift.
  const k = fin(p.contrast, 1);
  c = [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])];
  if (k !== 1) c = [sigmoidContrast(c[0], k), sigmoidContrast(c[1], k), sigmoidContrast(c[2], k)];
  if (p.lift) c = [c[0] + p.lift[0] * (1 - c[0]), c[1] + p.lift[1] * (1 - c[1]), c[2] + p.lift[2] * (1 - c[2])];
  // Skin keeps (most of) its own colour.
  const sp = clamp01(fin(p.skinProtect, 0));
  if (sp > 0) {
    const w = sp * skinWeight(c0);
    if (w > 0) c = [c[0] + (c0[0] - c[0]) * w, c[1] + (c0[1] - c[1]) * w, c[2] + (c0[2] - c[2]) * w];
  }
  return c;
}

/**
 * Bake a grade into an RGBA8 3D LUT of `size`³ texels (red index fastest,
 * then green, then blue: the layout queue.writeTexture expects for a 3D
 * texture with bytesPerRow = size × 4 and rowsPerImage = size). Texel (i, j, k)
 * holds grade(i, j, k / (size − 1)).
 */
export function buildGradeLut(size: number, grade: (c: Vec3) => readonly number[]): Uint8Array {
  const n = Math.round(size);
  if (!(n >= 2 && n <= 64)) throw new Error(`LUT size ${size} out of range 2-64`);
  const out = new Uint8Array(n * n * n * 4);
  const inv = 1 / (n - 1);
  let o = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const c = grade([r * inv, g * inv, b * inv]);
    out[o++] = Math.round(clamp01(c[0]!) * 255);
    out[o++] = Math.round(clamp01(c[1]!) * 255);
    out[o++] = Math.round(clamp01(c[2]!) * 255);
    out[o++] = 255;
  }
  return out;
}

/** The identity LUT (every texel holds its own coordinate). */
export function identityLut(size: number): Uint8Array {
  return buildGradeLut(size, (c) => c);
}

/**
 * Trilinear LUT lookup, the CPU mirror of the shader: the colour is mapped
 * to texel centres (c × (n − 1) / n + 0.5 / n) and filtered across the
 * eight nearest texels.
 */
export function sampleLut(lut: Uint8Array, size: number, c: readonly number[]): Vec3 {
  const n = size;
  const f = (x: number) => clamp01(x) * (n - 1);
  const x = f(c[0]!), y = f(c[1]!), z = f(c[2]!);
  const x0 = Math.min(n - 2, Math.floor(x)), y0 = Math.min(n - 2, Math.floor(y)), z0 = Math.min(n - 2, Math.floor(z));
  const tx = x - x0, ty = y - y0, tz = z - z0;
  const at = (i: number, j: number, k: number, ch: number) => lut[((k * n + j) * n + i) * 4 + ch]! / 255;
  const out: [number, number, number] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = at(x0, y0, z0, ch) * (1 - tx) + at(x0 + 1, y0, z0, ch) * tx;
    const c10 = at(x0, y0 + 1, z0, ch) * (1 - tx) + at(x0 + 1, y0 + 1, z0, ch) * tx;
    const c01 = at(x0, y0, z0 + 1, ch) * (1 - tx) + at(x0 + 1, y0, z0 + 1, ch) * tx;
    const c11 = at(x0, y0 + 1, z0 + 1, ch) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1, ch) * tx;
    out[ch] = (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
  }
  return out;
}

// ─── Cel bands and ink width (CPU mirrors of the shaders) ────────────

/** N·L thresholds of the toon bands (pipeline-factory augengine_toon_band). */
export const TOON_LIT_THRESHOLD = 0.1;
export const TOON_FULL_THRESHOLD = 0.42;
/** Brightness of the mid band (3-band mode) relative to full light. */
export const TOON_MID_LEVEL = 0.6;

const smoothstepW = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Banded diffuse response to N·L (× shadow), 0-1. Mirrors augengine_toon_band. */
export function toonBand(x: number, bands: 2 | 3, softness: number): number {
  const w = Math.max(softness, 1e-3);
  const lit = smoothstepW(TOON_LIT_THRESHOLD - w, TOON_LIT_THRESHOLD + w, x);
  if (bands < 2.5) return lit;
  const full = smoothstepW(TOON_FULL_THRESHOLD - w, TOON_FULL_THRESHOLD + w, x);
  return lit * (TOON_MID_LEVEL + (1 - TOON_MID_LEVEL) * full);
}

/**
 * The ink pass's neighbour step in pixels of the depth buffer it reads: the
 * requested line width scaled by the depth/output resolution ratio (TAA
 * render scale), rounded, at least one pixel.
 */
export function inkLineStep(widthPx: number, depthPerOutput: number): number {
  return Math.max(1, Math.round(widthPx * depthPerOutput));
}

// ─── Style uniform (shared by the composite and TAA variants) ────────

/** Floats in the style uniform (5 × vec4). */
export const STYLE_UNIFORM_FLOATS = 20;

/**
 * Fill the style uniform. Layout (WGSL struct StyleU in styleWgsl):
 *   grade: x LUT amount (0 = off), y LUT size, z halftone strength (0 = off), w halftone cell (px)
 *   ink:   x strength (0 = off), y neighbour step (depth px), z silhouette threshold, w crease threshold
 *   ink2:  x fade start (m), y fade end (m), z projection P[10], w projection P[14]
 *   ink3:  rgb ink colour (display), a halftone luma threshold
 *   dims:  xy depth size (px), z depth px per output px, w focal length (depth px)
 * Returns true when any value changed (the caller skips the queue write otherwise).
 */
export function packStyleUniform(
  out: Float32Array,
  s: ResolvedStylize,
  depthW: number,
  depthH: number,
  depthPerOutput: number,
  p10: number,
  p14: number,
  p5: number,
  inkAvailable: boolean,
): boolean {
  let changed = false;
  // Compare as float32 (what the array stores), or every double would look changed.
  const put = (i: number, v: number) => { const f = Math.fround(v); if (out[i] !== f) { out[i] = f; changed = true; } };
  const g = s.grade, ink = inkAvailable ? s.ink : null, h = s.halftone;
  put(0, g ? g.amount : 0); put(1, g ? g.size : 0);
  // Halftone cells follow the output pixel grid: no scale.
  put(2, h ? h.strength : 0); put(3, h ? h.cellPx : 0);
  put(4, ink ? ink.strength : 0); put(5, ink ? inkLineStep(ink.widthPx, depthPerOutput) : 1);
  put(6, ink ? ink.silhouette : 0); put(7, ink ? ink.crease : 0);
  put(8, ink ? ink.fadeStart : 0); put(9, ink ? ink.fadeEnd : 1); put(10, p10); put(11, p14);
  const col = ink ? ink.color : [0, 0, 0];
  put(12, col[0]!); put(13, col[1]!); put(14, col[2]!); put(15, h ? h.threshold : 0);
  put(16, depthW); put(17, depthH); put(18, depthPerOutput); put(19, (p5 * depthH) / 2);
  return changed;
}

/** Which stylization features a pass variant compiles. */
export interface StyleFeatures {
  grade: boolean;
  ink: boolean;
  halftone: boolean;
}

/** The features a resolved style needs (ink only when a sampleable depth buffer exists). */
export function styleFeatures(s: ResolvedStylize | null, inkAvailable = true): StyleFeatures {
  return { grade: !!s?.grade, ink: !!s?.ink && inkAvailable, halftone: !!s?.halftone };
}

/** A small integer per feature set (pipeline cache key): grade 1, ink 2, halftone 4. */
export function styleFeatureMask(f: StyleFeatures): number {
  return (f.grade ? 1 : 0) | (f.ink ? 2 : 0) | (f.halftone ? 4 : 0);
}

/**
 * WGSL for the stylized variants: the style uniform, and only the features
 * this variant uses (the LUT, the ink edge detect, the halftone), so a Neon
 * grade compiles to one LUT fetch and carries no depth reads. (Measured on
 * Intel UHD: most of a variant's fixed cost was binding the scene depth for
 * a shader read, about 2.4 ms at 2868x1320 per frame for the driver's depth
 * transition; the renderer now binds the real depth only while ink runs.)
 * `depth` names the depth texture the variant reads; `sampler` a linear
 * clamp sampler already declared in the module.
 */
export function styleWgsl(o: { lutBinding: number; uniformBinding: number; depthBinding?: number; depth: string; sampler: string }, f: StyleFeatures): string {
  const lut = f.grade ? `@group(0) @binding(${o.lutBinding}) var t_style_lut: texture_3d<f32>;` : "";
  const depthDecl = f.ink && o.depthBinding !== undefined ? `@group(0) @binding(${o.depthBinding}) var ${o.depth}: texture_depth_2d;` : "";
  const ink = f.ink ? /* wgsl */ `
// 1 / view distance of a depth texel (affine in screen space on any plane).
fn style_w(p: vec2<i32>) -> f32 {
  let m = vec2<i32>(u_style.dims.xy) - vec2<i32>(1);
  let d = textureLoad(${o.depth}, clamp(p, vec2<i32>(0), m), 0);
  return (d + u_style.ink2.z) / u_style.ink2.w;
}
// Ink coverage at a depth texel, 0-1. Silhouettes: a neighbour much farther
// (a large negative second difference of 1/z) inks the near side only.
// Creases: a small second difference relative to the focal length (a change
// of slope); suppressed where the step is a silhouette's (its far side).
fn style_ink_at(pc: vec2<i32>) -> f32 {
  if (u_style.ink.x <= 0.0) { return 0.0; }
  let m = vec2<i32>(u_style.dims.xy) - vec2<i32>(1);
  let dc = textureLoad(${o.depth}, clamp(pc, vec2<i32>(0), m), 0);
  if (dc >= 1.0) { return 0.0; }
  let wc = (dc + u_style.ink2.z) / u_style.ink2.w;
  if (wc <= 0.0) { return 0.0; }
  let dist = 1.0 / wc;
  let fade = 1.0 - smoothstep(u_style.ink2.x, u_style.ink2.y, dist);
  if (fade <= 0.0) { return 0.0; }
  let s = i32(u_style.ink.y);
  let lx = style_w(pc + vec2<i32>(s, 0)) + style_w(pc - vec2<i32>(s, 0)) - 2.0 * wc;
  let ly = style_w(pc + vec2<i32>(0, s)) + style_w(pc - vec2<i32>(0, s)) - 2.0 * wc;
  let rel = vec2<f32>(lx, ly) / wc;
  let t = u_style.ink.z;
  let sil = smoothstep(t, 2.0 * t, max(-rel.x, -rel.y));
  let a = max(abs(rel.x), abs(rel.y));
  let creaseM = max(abs(lx), abs(ly)) * u_style.dims.w / f32(s);
  let tc = u_style.ink.w;
  let crease = smoothstep(tc, 2.0 * tc, creaseM) * (1.0 - smoothstep(0.5 * t, t, a));
  return max(sil, crease) * fade;
}` : "";
  const grade = f.grade ? /* wgsl */ `
  let n = u_style.grade.y;
  let uvw = clamp(o, vec3<f32>(0.0), vec3<f32>(1.0)) * ((n - 1.0) / n) + vec3<f32>(0.5 / n);
  o = mix(o, textureSampleLevel(t_style_lut, ${o.sampler}, uvw, 0.0).rgb, u_style.grade.x);` : "";
  const halftone = f.halftone ? /* wgsl */ `
  {
    let cell = u_style.grade.w;
    let p = vec2<f32>(frag.x + frag.y, frag.x - frag.y) * (0.70710678 / cell);
    let fr = fract(p) - vec2<f32>(0.5);
    let l = dot(o, vec3<f32>(0.2126, 0.7152, 0.0722));
    let dark = clamp((u_style.ink3.a - l) / max(u_style.ink3.a, 1e-3), 0.0, 1.0);
    let r = sqrt(dark) * 0.6;
    let aa = 0.75 / cell;
    let dotMask = 1.0 - smoothstep(r - aa, r + aa, length(fr));
    o = o * (1.0 - u_style.grade.z * dotMask * smoothstep(0.0, 0.15, dark));
  }` : "";
  const inkMix = f.ink ? `
  o = mix(o, u_style.ink3.rgb, clamp(ink, 0.0, 1.0) * u_style.ink.x);` : "";
  return /* wgsl */ `
struct StyleU { grade: vec4<f32>, ink: vec4<f32>, ink2: vec4<f32>, ink3: vec4<f32>, dims: vec4<f32>, };
${lut}
@group(0) @binding(${o.uniformBinding}) var<uniform> u_style: StyleU;
${depthDecl}
${ink}
// Grade (LUT), halftone in the shadows, then ink, on a display-space colour.
fn style_apply(c: vec3<f32>, frag: vec2<f32>, ink: f32) -> vec3<f32> {
  var o = c;${grade}${halftone}${inkMix}
  return o;
}
`;
}

/**
 * Splice stylization into a shader at named anchors. Every anchor must
 * occur exactly once (a missing anchor means the base shader changed and
 * the variant would silently miss a step).
 */
export function spliceWgsl(src: string, edits: Array<{ anchor: string; before?: string; after?: string; replace?: string }>): string {
  let out = src;
  for (const e of edits) {
    const i = out.indexOf(e.anchor);
    if (i < 0 || out.indexOf(e.anchor, i + 1) >= 0) throw new Error(`stylize: anchor ${JSON.stringify(e.anchor.slice(0, 60))} must occur exactly once`);
    const body = e.replace ?? e.anchor;
    out = out.slice(0, i) + (e.before ?? "") + body + (e.after ?? "") + out.slice(i + e.anchor.length);
  }
  return out;
}
