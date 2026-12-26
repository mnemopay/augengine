/**
 * Hero character shading (opt-in material `hero`, PipelineKey.hero): the close-up quality tier for
 * a few detailed, textured, skinned characters at a time. Its own pipeline variant with its own
 * fragment shader, so every pipeline without it compiles exactly as before (stylize.test.ts pins
 * the default-variant digest).
 *
 * What it adds over the default PBR path, all cheap enough to budget on a phone (README "Hero
 * rendering" has the measurements):
 *  - ORM texture: occlusion (R) on the ambient and on the reflections (Lagarde's specular
 *    occlusion), roughness (G), metalness (B); its ALPHA can carry a skin mask (white = skin).
 *  - Skin: per-channel wrapped diffuse (light bleeds past the terminator, red furthest - the cheap
 *    stand-in for subsurface scattering / pre-integrated skin), a softened diffuse normal on skin
 *    (the bumps stay in the highlight, the shading stays soft), and a dual-lobe GGX highlight with
 *    skin's low reflectance (F0 0.028).
 *  - Better specular everywhere: height-correlated Smith visibility, specular anti-aliasing from
 *    the normal's screen-space variance (detailed normal maps do not sparkle when small on screen),
 *    horizon occlusion for normal-mapped reflections.
 *  - Self-shadowing and contact occlusion from capsules: up to HERO_MAX_CAPSULES bone capsules,
 *    refreshed every frame, soft-shadow the key light and the two local lights that matter most
 *    at the character, and darken the ambient where limbs meet the body (arms on ribs, chin on
 *    chest, thighs together).
 *  - Hair cards: alpha cut-out with a sharpened alpha for alpha-to-coverage under 4x MSAA (the
 *    iPhone default); a plain cut-out at 1x.
 *  - Rim and camera-side fill (the same looks as material rim / fill), with the rim colour as a
 *    real colour, not a packed float.
 *
 * The uniform (group 2, binding 0) is per draw; `packHeroUniform` fills it. The JS mirrors of the
 * shader maths below (`heroWrapDiffuse`, `capsuleVisibility`, `capsuleOcclusion`, `skinMaskOf`)
 * are what the tests check numerically.
 */
import type { Vec3 } from "../../../scene/types.js";
import type { LocalLightData } from "./lights.js";

/** Bone capsules per character the shader evaluates (self-shadow + contact occlusion). */
export const HERO_MAX_CAPSULES = 16;
/** Floats in the hero uniform: 5 vec4 of parameters + 2 vec4 per capsule. */
export const HERO_UNIFORM_FLOATS = (5 + 2 * HERO_MAX_CAPSULES) * 4;

/** Material options for the hero tier (MaterialRef pbr `hero`). Every field is optional. */
export interface HeroShading {
  /** Skin model strength (0-1) where the mask says skin. Default 1. */
  skin?: number;
  /**
   * Where the skin is: "orm-alpha" (the ORM texture's alpha, white = skin; the intake pipeline
   * writes it), "albedo" (skin tones detected in the base colour - for models without a mask),
   * "all" (the whole material is skin), "none". Default: "orm-alpha" when an ORM texture is bound,
   * else "albedo".
   */
  skinMask?: "orm-alpha" | "albedo" | "all" | "none";
  /** How far light wraps past the terminator on skin, 0-1. Default 0.5. */
  wrap?: number;
  /** Per-channel scatter: how far red / green / blue bleed past the terminator (0-1). Default [1, 0.42, 0.26]. */
  scatter?: Vec3;
  /** Multiplier on specular reflectance (default 1). */
  specular?: number;
  /** Strength of the ORM red channel as ambient occlusion, 0-1 (default 1; ignored without an ORM texture). */
  ao?: number;
  /**
   * Bone capsules for self-shadowing and contact occlusion: [jointA, jointB, radius] with joint
   * indices into the entity's skin joint list and the radius in model units (characters/
   * hero-capsules.ts `heroCapsules` derives them from a skinned mesh). `strength` scales the
   * shadows (default 0.85), `ao` the contact occlusion (default 0.8).
   */
  capsules?: { joints: ReadonlyArray<readonly [number, number, number]>; strength?: number; ao?: number };
}

export interface ResolvedHero {
  skin: number;
  /** 0 none, 1 all, 2 ORM alpha, 3 albedo detection. */
  maskMode: number;
  wrap: number;
  scatter: Vec3;
  specular: number;
  ao: number;
  capsules: ReadonlyArray<readonly [number, number, number]>;
  capStrength: number;
  capAo: number;
}

const fin = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The material's hero options, resolved (null when the material does not ask for the tier). */
export function heroOf(m: Record<string, unknown>, hasOrm: boolean): ResolvedHero | null {
  const h = m.hero as HeroShading | undefined | null;
  if (!h || typeof h !== "object") return null;
  const mask = h.skinMask ?? (hasOrm ? "orm-alpha" : "albedo");
  const maskMode = mask === "none" ? 0 : mask === "all" ? 1 : mask === "orm-alpha" ? (hasOrm ? 2 : 3) : 3;
  const sc = h.scatter;
  const caps = (h.capsules?.joints ?? []).slice(0, HERO_MAX_CAPSULES);
  return {
    skin: clamp01(fin(h.skin, 1)),
    maskMode,
    wrap: clamp01(fin(h.wrap, 0.5)),
    scatter: sc ? [clamp01(fin(sc[0], 1)), clamp01(fin(sc[1], 0.42)), clamp01(fin(sc[2], 0.26))] : [1, 0.42, 0.26],
    specular: Math.max(0, fin(h.specular, 1)),
    ao: hasOrm ? clamp01(fin(h.ao, 1)) : 0,
    capsules: caps,
    capStrength: clamp01(fin(h.capsules?.strength, 0.85)),
    capAo: clamp01(fin(h.capsules?.ao, 0.8)),
  };
}

/**
 * Fill the per-draw hero uniform. `capsWorld` holds the capsules already in world space
 * (ax, ay, az, r, bx, by, bz per capsule, `count` of them); `lightA` / `lightB` are the local
 * light slots that get capsule shadows (-1 = none).
 */
export function packHeroUniform(
  out: Float32Array, h: ResolvedHero,
  look: { rim: number; fill: number; cutoff: number; rimColor: Vec3 | null },
  capsWorld: Float32Array, count: number, lightA: number, lightB: number,
): void {
  out.fill(0);
  out[0] = h.skin; out[1] = h.wrap; out[2] = h.maskMode; out[3] = h.specular;
  out[4] = h.scatter[0]; out[5] = h.scatter[1]; out[6] = h.scatter[2]; out[7] = h.ao;
  out[8] = look.rim; out[9] = look.fill; out[10] = look.cutoff; out[11] = count;
  const rc = look.rimColor;
  if (rc) { out[12] = rc[0]; out[13] = rc[1]; out[14] = rc[2]; }
  out[15] = h.capStrength;
  out[16] = count > 0 ? 1 : 0; out[17] = lightA; out[18] = lightB; out[19] = h.capAo;
  const n = Math.min(count, HERO_MAX_CAPSULES);
  for (let i = 0; i < n; i++) {
    const o = 20 + i * 8, s = i * 7;
    out[o] = capsWorld[s]!; out[o + 1] = capsWorld[s + 1]!; out[o + 2] = capsWorld[s + 2]!; out[o + 3] = capsWorld[s + 3]!;
    out[o + 4] = capsWorld[s + 4]!; out[o + 5] = capsWorld[s + 5]!; out[o + 6] = capsWorld[s + 6]!;
  }
}

/**
 * The two local lights that light a character most at `at` (same falloff as the shader's
 * augengine_local_light, spot cones included), as slots into `lights` (-1 when fewer).
 */
export function pickCapsuleLights(lights: readonly LocalLightData[], at: readonly number[], out: [number, number]): [number, number] {
  let a = -1, b = -1, sa = 0, sb = 0;
  for (let i = 0; i < lights.length; i++) {
    const l = lights[i]!;
    const dx = l.position[0] - at[0]!, dy = l.position[1] - at[1]!, dz = l.position[2] - at[2]!;
    const dist = Math.hypot(dx, dy, dz);
    const range = Math.max(l.range, 1e-3);
    const x = clamp01(1 - Math.pow(dist / range, 4));
    let att = (x * x) / (dist * dist + 1);
    if (l.spotDir && l.cosOuter !== undefined && l.cosInner !== undefined) {
      const inv = 1 / Math.max(dist, 1e-4);
      const cd = -(dx * inv * l.spotDir[0] + dy * inv * l.spotDir[1] + dz * inv * l.spotDir[2]);
      const t = clamp01((cd - l.cosOuter) / Math.max(1e-4, l.cosInner - l.cosOuter));
      att *= t * t * (3 - 2 * t);
    }
    const s = att * (0.2126 * l.radiance[0] + 0.7152 * l.radiance[1] + 0.0722 * l.radiance[2]);
    if (s <= 0) continue;
    if (s > sa) { b = a; sb = sa; a = i; sa = s; } else if (s > sb) { b = i; sb = s; }
  }
  out[0] = a; out[1] = b;
  return out;
}

// -- JS mirrors of the shader maths (tested) ---------------------------------------------------

/**
 * Wrapped diffuse for one channel: (N.L + w) / (1 + w), clamped at 0 - the common game form. Full
 * light where the surface faces the light, light bleeding past the terminator. (Green's energy-
 * normalised (1 + w)^2 form was tried first: it darkened the lit side of skin under the night
 * set's lights by up to 30 %, so every face went murky next to the default shading.)
 */
export function heroWrapDiffuse(nDotL: number, w: number): number {
  return Math.max(0, (nDotL + w) / (1 + w));
}

/** Skin weight of a display-space colour (mirrors stylize.ts skinWeight; the shader's albedo mask). */
export function skinMaskOf(display: readonly number[]): number {
  const r = display[0]!, g = display[1]!, b = display[2]!;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-9) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = mx > 1e-9 ? d / mx : 0;
  const sm = (a: number, c: number, x: number) => { const t = clamp01((x - a) / (c - a)); return t * t * (3 - 2 * t); };
  const hw = h <= 50 ? sm(0, 8, h) : 1 - sm(50, 62, h);
  const hueOk = h > 300 ? 0 : hw;
  return hueOk * sm(0.08, 0.18, s) * (1 - sm(0.62, 0.78, s)) * sm(0.12, 0.3, mx);
}

/**
 * Soft visibility of a light along unit direction `l` from `p` (up to `maxT`) past one capsule
 * (segment a-b, radius r): 0 fully shadowed, 1 clear. The penumbra widens with distance along
 * the ray (`spread` per metre), like an area light.
 */
export function capsuleVisibility(p: readonly number[], l: readonly number[], maxT: number, a: readonly number[], b: readonly number[], r: number, spread = 0.06): number {
  const ba = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const oa = [p[0]! - a[0]!, p[1]! - a[1]!, p[2]! - a[2]!];
  const dot = (u: number[], v: readonly number[]) => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  const baba = Math.max(dot(ba, ba), 1e-8), bal = dot(ba, l), oaba = dot(oa, ba), oal = dot(oa, l);
  const den = baba - bal * bal;
  let s = den > 1e-6 ? clamp01((oaba - oal * bal) / den) : 0;
  const t = Math.min(maxT, Math.max(0, s * bal - oal));
  s = clamp01((oaba + t * bal) / baba);
  const d = Math.hypot(oa[0]! + t * l[0]! - s * ba[0]!, oa[1]! + t * l[1]! - s * ba[1]!, oa[2]! + t * l[2]! - s * ba[2]!);
  // Penumbra half-width grows with distance (a lamp ~7 degrees across), capped at the radius so
  // a capsule square in the ray always has a dark core.
  const w = Math.min(spread * t + 0.01, r);
  const x = clamp01((d - r + w) / (2 * w));
  return x * x * (3 - 2 * x);
}

/** Contact occlusion of a capsule on a surface point p with normal n (0 = none). */
export function capsuleOcclusion(p: readonly number[], n: readonly number[], a: readonly number[], b: readonly number[], r: number): number {
  const ba = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const pa = [p[0]! - a[0]!, p[1]! - a[1]!, p[2]! - a[2]!];
  const t = clamp01((pa[0]! * ba[0]! + pa[1]! * ba[1]! + pa[2]! * ba[2]!) / Math.max(ba[0]! * ba[0]! + ba[1]! * ba[1]! + ba[2]! * ba[2]!, 1e-8));
  const d = [a[0]! + ba[0]! * t - p[0]!, a[1]! + ba[1]! * t - p[1]!, a[2]! + ba[2]! * t - p[2]!];
  const l = Math.max(Math.hypot(d[0]!, d[1]!, d[2]!), r);
  const cosT = clamp01((n[0]! * d[0]! + n[1]! * d[1]! + n[2]! * d[2]!) / l);
  return clamp01(cosT * (r * r) / (l * l));
}

// -- WGSL ------------------------------------------------------------------------------------------

/** Group 2 of the hero variant: the per-draw hero uniform. */
export const HERO_PREAMBLE_WGSL = /* wgsl */ `// AUGENGINE_HERO
struct HeroUniforms {
  // x skin strength, y wrap, z mask mode (0 none, 1 all, 2 ORM alpha, 3 albedo), w specular scale
  skin: vec4<f32>,
  // rgb per-channel scatter (wrap scale), w ORM occlusion strength
  scatter: vec4<f32>,
  // x rim, y fill, z alpha cutoff (0 = opaque), w capsule count
  look: vec4<f32>,
  // rgb rim colour, w capsule shadow strength
  rimColor: vec4<f32>,
  // x key light capsule shadow (1/0), y / z local light slots with capsule shadows (-1 none), w capsule AO strength
  lights: vec4<f32>,
  // per capsule: (a.xyz, r), (b.xyz, 0)
  caps: array<vec4<f32>, ${2 * HERO_MAX_CAPSULES}>,
};
@group(2) @binding(0) var<uniform> u_hero: HeroUniforms;
`;

/**
 * Capsule visibility / occlusion (both stages: evaluated PER VERTEX - capsule shadows are soft and
 * low-frequency, and a full-screen close-up is ~10x more pixels than the body has vertices; per
 * pixel they cost ~6 ms on the laptop iGPU at 932x430, README "Hero rendering").
 */
const HERO_CAPSULE_WGSL = /* wgsl */ `
// Soft visibility past one capsule (see capsuleVisibility in hero-shading.ts).
fn hero_cap_vis(P: vec3<f32>, L: vec3<f32>, maxT: f32, a: vec3<f32>, b: vec3<f32>, r: f32) -> f32 {
  let ba = b - a;
  let oa = P - a;
  let baba = max(dot(ba, ba), 1e-8);
  let bal = dot(ba, L);
  let oaba = dot(oa, ba);
  let oal = dot(oa, L);
  let den = baba - bal * bal;
  var s = select(0.0, clamp((oaba - oal * bal) / den, 0.0, 1.0), den > 1e-6);
  let t = min(maxT, max(0.0, s * bal - oal));
  s = clamp((oaba + t * bal) / baba, 0.0, 1.0);
  let d = length(oa + L * t - ba * s);
  let w = min(0.06 * t + 0.01, r);
  return smoothstep(0.0, 1.0, clamp((d - r + w) / (2.0 * w), 0.0, 1.0));
}
// Every capsule's shadow on one light (strength-scaled).
fn hero_caps_shadow(P: vec3<f32>, L: vec3<f32>, maxT: f32) -> f32 {
  var vis = 1.0;
  let n = u32(u_hero.look.w);
  for (var i = 0u; i < n; i = i + 1u) {
    let ca = u_hero.caps[i * 2u];
    let cb = u_hero.caps[i * 2u + 1u];
    vis = vis * hero_cap_vis(P, L, maxT, ca.xyz, cb.xyz, ca.w);
  }
  return mix(1.0, vis, u_hero.rimColor.w);
}
// Contact occlusion of every capsule on the ambient.
fn hero_caps_ao(P: vec3<f32>, N: vec3<f32>) -> f32 {
  var vis = 1.0;
  let n = u32(u_hero.look.w);
  for (var i = 0u; i < n; i = i + 1u) {
    let ca = u_hero.caps[i * 2u];
    let cb = u_hero.caps[i * 2u + 1u];
    let ba = cb.xyz - ca.xyz;
    let t = clamp(dot(P - ca.xyz, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
    let d = ca.xyz + ba * t - P;
    let l = max(length(d), ca.w);
    let cosT = clamp(dot(N, d) / l, 0.0, 1.0);
    vis = vis * (1.0 - clamp(cosT * ca.w * ca.w / (l * l), 0.0, 1.0));
  }
  return mix(1.0, vis, u_hero.lights.w);
}
`;

/**
 * The hero variant's vertex stage additions: capsule shadows for the key and the two picked local
 * lights and the capsule contact occlusion, per vertex, as one varying (x key, y light A, z light B,
 * w occlusion). Spliced into the standard vertex shader by anchors (it throws if one is missing).
 */
export function heroVertexWgsl(vs: string): string {
  const outAnchor = "  @location(12) probeCov: f32,\n";
  const retAnchor = "  return out;\n}";
  if (!vs.includes(outAnchor) || !vs.includes(retAnchor) || !vs.includes("let world = u_draw.model * vec4<f32>(in.position, 1.0);")) throw new Error("hero vertex WGSL: missing anchor");
  return HERO_CAPSULE_WGSL + vs
    .replace(outAnchor, outAnchor + "  @location(13) heroVis: vec4<f32>,\n")
    .replace(retAnchor, `  // Hero: capsule self-shadowing and contact occlusion, per vertex.
  var hv = vec4<f32>(1.0);
  if (u_hero.look.w > 0.5) {
    let hN = out.worldNormal;
    let hP = world.xyz + hN * 0.02;
    if (u_hero.lights.x > 0.5) { hv.x = hero_caps_shadow(hP, normalize(-u_frame.lightDir.xyz), 4.0); }
    let nl = i32(u_frame.counts.y);
    let ia = i32(u_hero.lights.y);
    if (ia >= 0 && ia < nl) { let la = u_frame.localLights[ia].posRange.xyz - world.xyz; hv.y = hero_caps_shadow(hP, normalize(la), length(la)); }
    let ib = i32(u_hero.lights.z);
    if (ib >= 0 && ib < nl) { let lb = u_frame.localLights[ib].posRange.xyz - world.xyz; hv.z = hero_caps_shadow(hP, normalize(lb), length(lb)); }
    hv.w = hero_caps_ao(world.xyz, hN);
  }
  out.heroVis = hv;
` + retAnchor);
}

/** Lighting functions of the hero variant (spliced after the frame block). */
const HERO_FUNCS_WGSL = /* wgsl */ `
fn hero_ggx(NdotH: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-6);
}
// Height-correlated Smith visibility (Heitz 2014), already divided by 4 N.L N.V.
fn hero_vis(NdotV: f32, NdotL: f32, a: f32) -> f32 {
  let a2 = a * a;
  let gv = NdotL * sqrt(NdotV * NdotV * (1.0 - a2) + a2);
  let gl = NdotV * sqrt(NdotL * NdotL * (1.0 - a2) + a2);
  return 0.5 / max(gv + gl, 1e-5);
}
// One light along L: diffuse on the (softened) diffuse normal Nd, specular on the detail normal N.
// skin 0-1 blends Lambert into the per-channel wrapped (scattering) diffuse and adds the second lobe.
fn hero_light(N: vec3<f32>, Nd: vec3<f32>, V: vec3<f32>, L: vec3<f32>, albedo: vec3<f32>, metallic: f32, rough: f32, F0: vec3<f32>, skin: f32) -> vec3<f32> {
  let ndl = dot(Nd, L);
  let w = u_hero.scatter.rgb * (u_hero.skin.y * skin);
  let wrapped = max((vec3<f32>(ndl) + w) / (vec3<f32>(1.0) + w), vec3<f32>(0.0));
  let diff = mix(vec3<f32>(max(ndl, 0.0)), wrapped, skin);
  let NdotL = max(dot(N, L), 0.0);
  let H = normalize(V + L);
  let NdotV = max(dot(N, V), 1e-4);
  let NdotH = max(dot(N, H), 0.0);
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  let a = max(rough * rough, 0.002);
  var D = hero_ggx(NdotH, a);
  if (skin > 0.0) {
    // Dual-lobe skin highlight: a tight sheen over a broad one (Unreal-style lobe mix).
    let r1 = rough * 0.75;
    let r2 = min(rough * 1.3, 1.0);
    D = mix(D, hero_ggx(NdotH, max(r1 * r1, 0.002)) * 0.85 + hero_ggx(NdotH, max(r2 * r2, 0.002)) * 0.15, skin);
  }
  let spec = D * hero_vis(NdotV, NdotL, a) * F * NdotL;
  let kd = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  return kd * albedo * (diff / 3.14159265) + spec;
}
// Skin weight of a linear albedo (stylize.ts skinWeight on the display value).
fn hero_skin_detect(lin: vec3<f32>) -> f32 {
  let c = pow(max(lin, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  let mx = max(c.r, max(c.g, c.b));
  let mn = min(c.r, min(c.g, c.b));
  let d = mx - mn;
  var h = 0.0;
  if (d > 1e-5) {
    if (mx == c.r) { h = (c.g - c.b) / d; if (h < 0.0) { h = h + 6.0; } }
    else if (mx == c.g) { h = (c.b - c.r) / d + 2.0; }
    else { h = (c.r - c.g) / d + 4.0; }
    h = h * 60.0;
  }
  let s = select(0.0, d / mx, mx > 1e-5);
  let hw = select(1.0 - smoothstep(50.0, 62.0, h), smoothstep(0.0, 8.0, h), h <= 50.0);
  let hueOk = select(hw, 0.0, h > 300.0);
  return hueOk * smoothstep(0.08, 0.18, s) * (1.0 - smoothstep(0.62, 0.78, s)) * smoothstep(0.12, 0.3, mx);
}
`;

/**
 * The hero fragment stage. `hasOrm` / `hasNormal`: which optional textures the variant binds;
 * `cutout`: an alpha-masked material (hair cards); `a2c`: sharpened alpha out for
 * alpha-to-coverage (4x MSAA) instead of a hard discard.
 */
export function heroFragmentWgsl(o: { hasOrm: boolean; hasNormal: boolean; cutout: boolean; a2c: boolean }): string {
  return HERO_FUNCS_WGSL + /* wgsl */ `
@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let base = textureSample(t_base_color, s_pbr, uv);
  ${o.hasOrm ? "let orm = textureSample(t_metallic_roughness, s_pbr, uv);" : "let orm = vec4<f32>(1.0, 1.0, 1.0, 0.0);"}
  let Ng = normalize(in.worldNormal);
  var N = Ng;
  ${o.hasNormal ? "N = augengine_sample_normal(Ng, in.worldPos, uv);" : ""}
  // Specular anti-aliasing (Kaplanyan & Hoffman 2016): widen the lobe by the normal's variance
  // across the pixel, so dense normal detail does not sparkle when it is small on screen.
  let dNx = dpdx(N);
  let dNy = dpdy(N);
  let kernel = min(0.5 * (dot(dNx, dNx) + dot(dNy, dNy)), 0.18);
  ${o.cutout ? (o.a2c
    ? "// Hair cards: alpha sharpened to about one pixel for alpha-to-coverage (4x MSAA).\n  let aOut = clamp((base.a - u_hero.look.z) / max(fwidth(base.a), 1e-4) + 0.5, 0.0, 1.0);\n  if (aOut <= 0.0) { discard; }"
    : "// Hair cards: alpha cut-out.\n  let aOut = 1.0;\n  if (base.a < u_hero.look.z) { discard; }") : "let aOut = 1.0;"}
  let albedo = u_draw.color.rgb * base.rgb;
  let metallic = clamp(u_draw.params.x * orm.b, 0.0, 1.0);
  let rough = sqrt(clamp(u_draw.params.y * orm.g * u_draw.params.y * orm.g + kernel, 0.002, 1.0));
  let ao = mix(1.0, orm.r, u_hero.scatter.w);
  // Skin mask: ORM alpha, the albedo's hue, everywhere or nowhere (u_hero.skin.z).
  let mode = u_hero.skin.z;
  var mask = 0.0;
  if (mode > 2.5) { mask = hero_skin_detect(base.rgb); }
  else if (mode > 1.5) { mask = orm.a; }
  else if (mode > 0.5) { mask = 1.0; }
  let skin = clamp(mask * u_hero.skin.x, 0.0, 1.0) * (1.0 - metallic);
  // Skin diffuse uses a softened normal (the bumps stay in the highlight).
  let Nd = normalize(mix(N, Ng, 0.55 * skin));
  let V = normalize(u_frame.cameraPos.xyz - in.worldPos);
  let F0 = mix(vec3<f32>(mix(0.04, 0.028, skin)) * u_hero.skin.w, albedo, metallic);
  let Lkey = normalize(-u_frame.lightDir.xyz);
  // Capsule shadows / occlusion come per vertex (heroVertexWgsl): x key, y light A, z light B, w occlusion.
  let keyVis = augengine_shadow(in.worldPos, N, in.clipPos.xy) * in.heroVis.x;
  var lit = hero_light(N, Nd, V, Lkey, albedo, metallic, rough, F0, skin) * u_frame.lightColor.rgb * keyVis;
  for (var i = 0u; i < u32(u_frame.counts.x); i = i + 1u) {
    let d = u_frame.dirLights[i];
    lit = lit + hero_light(N, Nd, V, normalize(-d.dir.xyz), albedo, metallic, rough, F0, skin) * d.radiance.rgb;
  }
  for (var i = 0u; i < u32(u_frame.counts.y); i = i + 1u) {
    let la = augengine_local_light(i, in.worldPos);
    let fi = f32(i);
    let vis = select(select(1.0, in.heroVis.z, fi == u_hero.lights.z), in.heroVis.y, fi == u_hero.lights.y);
    lit = lit + hero_light(N, Nd, V, la.xyz, albedo, metallic, rough, F0, skin) * u_frame.localLights[i].radianceInner.rgb * (la.w * vis);
  }
  // Camera-side fill (material fill): diffuse only, so it never puts a highlight mid-surface.
  let fillK = u_hero.look.y;
  if (fillK > 0.0) {
    let fSide = cross(vec3<f32>(0.0, 1.0, 0.0), V);
    let fL = normalize(V + vec3<f32>(0.0, 0.55, 0.0) + fSide * (0.5 * inverseSqrt(max(dot(fSide, fSide), 1e-4))));
    lit = lit + hero_light(N, Nd, V, fL, albedo, metallic, 1.0, F0, skin) * (vec3<f32>(1.0, 0.9, 0.8) * fillK);
  }
  let occ = ao * in.heroVis.w;
  let amb = augengine_ambient(Nd, in.probeR, in.probeG, in.probeB, in.probeCov) * occ;
  // Specular occlusion (Lagarde 2014) from the same occlusion, and horizon occlusion for the mapped normal.
  let NdotV = clamp(dot(N, V), 0.0, 1.0);
  let specOcc = clamp(pow(NdotV + occ, exp2(-16.0 * rough - 1.0)) - 1.0 + occ, 0.0, 1.0);
  let R = reflect(-V, N);
  let horizon = min(1.0 + dot(R, Ng), 1.0);
  let reflOcc = specOcc * horizon * horizon;
  // @natural-begin
  if (u_frame.envParams.x > 0.5) {
    lit = lit + augengine_env_ibl(N, V, albedo, metallic, rough, F0, amb) * mix(1.0, reflOcc, 0.5);
  } else {
  // @natural-end
    let ambientW = select(1.0, 1.0 - metallic, u_frame.skySpecSH[0].a > 0.5);
    lit = lit + albedo * amb * ambientW;
    lit = lit + augengine_sky_specular(N, V, F0, rough) * reflOcc;
  // @natural-begin
  }
  // @natural-end
  // Rim (material rim / rimColor): the back-lit Fresnel edge, as in the default variant.
  let rimK = u_hero.look.x;
  if (rimK > 0.0) {
    let edge = 1.0 - clamp(dot(N, V), 0.0, 1.0);
    let fr = edge * edge * edge;
    var rimL = u_frame.fog.rgb * 0.6 + u_frame.lightColor.rgb * (0.05 + 0.4 * max(dot(-V, Lkey), 0.0)) * clamp(dot(N, Lkey) + 0.6, 0.0, 1.0);
    for (var ri = 0u; ri < u32(u_frame.counts.y); ri = ri + 1u) {
      let rl = augengine_local_light(ri, in.worldPos);
      rimL = rimL + u_frame.localLights[ri].radianceInner.rgb * rl.w * (0.04 + 0.35 * max(dot(-V, rl.xyz), 0.0)) * clamp(dot(N, rl.xyz) + 0.6, 0.0, 1.0);
    }
    rimL = rimL + u_hero.rimColor.rgb * 0.9;
    lit = lit + rimL * (fr * rimK * occ);
  }
  let fogged = augengine_fog_apply(lit, in.worldPos);
  return vec4<f32>(fogged * u_frame.exposure.rgb + u_draw.emissive.rgb * u_frame.exposure.a, aOut);
}
`;
}
