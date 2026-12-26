/**
 * Outfits on stock CC0 bodies, without new art: recolour regions of a merged character's mesh
 * by which bones its vertices follow and where they sit on the body, and measure the silhouette
 * so proportion work can be checked against targets (shoulder / hip ratio, height ladder).
 *
 *   paintRegions(mesh, skel, [
 *     { bones: ["leftUpperLeg", "rightUpperLeg"], color: RED, band: [0.38, 0.62] },   // shorts
 *     { bones: ["leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot"], color: SKIN }, // bare legs + feet
 *     { bones: ["leftHand", "rightHand"], color: WRAP, minWeight: 0.3 },              // hand wraps
 *   ]);
 *
 * Height bands are fractions of the body's own feet-to-head extent (0 = soles, 1 = top of head),
 * measured along the body frame (proportions.ts bodyFrame), so they work whatever axes the model
 * was authored in. Rules apply in order; a later rule paints over an earlier one.
 */
import { resolveHumanoidRig, type HumanoidBone } from "./humanoid.js";
import { bodyFrame, type SkinSkeleton } from "./proportions.js";

type Rgb = readonly [number, number, number];

export interface PaintRule {
  /** Paint vertices skinned to these bones (summed weight >= minWeight). Empty / absent = any bone. */
  bones?: readonly HumanoidBone[];
  color: Rgb;
  /** Minimum summed skin weight on `bones` (default 0.5). */
  minWeight?: number;
  /** Height band [lo, hi] as fractions of feet-to-head (default the whole body). */
  band?: readonly [number, number];
  /** Only the body's left or right half (by the body frame). */
  side?: "left" | "right";
  /** Front or back half only (by the body frame). */
  face?: "front" | "back";
  /** Only vertices whose current colour is within `tolerance` of this one (replace one palette colour). */
  from?: Rgb;
  tolerance?: number;
  /** Stripe: paint only where floor(height / period) is even (a band pattern), in metres of mesh units. */
  stripe?: number;
  /** Only where |sideways distance from the body's centre line| / height is within [lo, hi] (an open V, a centre seam). */
  lateral?: readonly [number, number];
  /**
   * A diagonal band (a sash, a strap): paint where |right * x + up * h - offset| <= halfWidth, x =
   * sideways distance from the centre / height (positive = the body's left), h = height fraction.
   */
  diagonal?: { right: number; up: number; offset: number; halfWidth: number };
}

export interface PaintableMesh {
  vertices: Float32Array;
  joints: Uint16Array;
  weights: Float32Array;
  colors: Float32Array;
  vertexCount: number;
}

/** Recolour regions in place. Returns how many vertices were painted (summed over rules). */
export function paintRegions(mesh: PaintableMesh, sk: SkinSkeleton, rules: readonly PaintRule[], stride = 6): number {
  if (rules.length === 0) return 0;
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  const roleOf: Array<HumanoidBone | undefined> = sk.names.map((_, j) => roles.get(j));
  const F = bodyFrame(sk);
  // Body extent along up, and the centre along right / forward.
  let lo = Infinity, hi = -Infinity, cr = 0, cf = 0;
  for (let i = 0; i < mesh.vertexCount; i++) {
    const o = i * stride;
    const x = mesh.vertices[o]!, y = mesh.vertices[o + 1]!, z = mesh.vertices[o + 2]!;
    const u = x * F.up[0] + y * F.up[1] + z * F.up[2];
    lo = Math.min(lo, u); hi = Math.max(hi, u);
    cr += x * F.right[0] + y * F.right[1] + z * F.right[2];
    cf += x * F.forward[0] + y * F.forward[1] + z * F.forward[2];
  }
  cr /= Math.max(1, mesh.vertexCount); cf /= Math.max(1, mesh.vertexCount);
  const span = Math.max(1e-9, hi - lo);
  let painted = 0;
  for (const rule of rules) {
    const want = rule.bones && rule.bones.length ? new Set(rule.bones) : null;
    const minW = rule.minWeight ?? 0.5;
    const tol = rule.tolerance ?? 0.04;
    for (let i = 0; i < mesh.vertexCount; i++) {
      const o = i * stride;
      const x = mesh.vertices[o]!, y = mesh.vertices[o + 1]!, z = mesh.vertices[o + 2]!;
      if (want) {
        let w = 0;
        for (let k = 0; k < 4; k++) {
          const r = roleOf[mesh.joints[i * 4 + k]!];
          if (r && want.has(r)) w += mesh.weights[i * 4 + k]!;
        }
        if (w < minW) continue;
      }
      const h = (x * F.up[0] + y * F.up[1] + z * F.up[2] - lo) / span;
      if (rule.band && (h < rule.band[0] || h > rule.band[1])) continue;
      if (rule.side) {
        const s = x * F.right[0] + y * F.right[1] + z * F.right[2] - cr;
        if (rule.side === "left" ? s < 0 : s > 0) continue;
      }
      if (rule.face) {
        const s = x * F.forward[0] + y * F.forward[1] + z * F.forward[2] - cf;
        if (rule.face === "front" ? s < 0 : s > 0) continue;
      }
      if (rule.stripe && Math.floor((h * span) / rule.stripe) % 2 !== 0) continue;
      if (rule.lateral || rule.diagonal) {
        const lat = (x * F.right[0] + y * F.right[1] + z * F.right[2] - cr) / span;
        if (rule.lateral && (Math.abs(lat) < rule.lateral[0] || Math.abs(lat) > rule.lateral[1])) continue;
        if (rule.diagonal && Math.abs(rule.diagonal.right * lat + rule.diagonal.up * h - rule.diagonal.offset) > rule.diagonal.halfWidth) continue;
      }
      const c = i * 4;
      if (rule.from) {
        const d = Math.abs(mesh.colors[c]! - rule.from[0]) + Math.abs(mesh.colors[c + 1]! - rule.from[1]) + Math.abs(mesh.colors[c + 2]! - rule.from[2]);
        if (d > tol * 3) continue;
      }
      mesh.colors[c] = rule.color[0]; mesh.colors[c + 1] = rule.color[1]; mesh.colors[c + 2] = rule.color[2];
      painted++;
    }
  }
  return painted;
}

export interface SilhouetteMetrics {
  /** Feet-to-head extent (mesh units). */
  height: number;
  /** Widest left-right extent in the shoulder band (0.72-0.84 of height) and hip band (0.46-0.56). */
  shoulderWidth: number;
  hipWidth: number;
  /** shoulderWidth / hipWidth. */
  shoulderHip: number;
  /** Head width (0.88-0.97 band) / height: smaller reads more heroic. */
  headRatio: number;
  /** Widest left-right extent overall (arms included). */
  span: number;
}

const ARM_BONES = new Set<HumanoidBone>(["leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand"]);

/**
 * Measure a bind-pose silhouette along the body frame. Shoulder / hip / head widths ignore
 * vertices skinned mostly (>= 50 %) to the arms, so an A- or T-pose does not count as shoulders.
 */
export function silhouetteMetrics(mesh: Pick<PaintableMesh, "vertices" | "vertexCount" | "joints" | "weights">, sk: SkinSkeleton, stride = 6): SilhouetteMetrics {
  const F = bodyFrame(sk);
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  const isArm = sk.names.map((_, j) => { const r = roles.get(j); return !!r && ARM_BONES.has(r); });
  let lo = Infinity, hi = -Infinity, smn = Infinity, smx = -Infinity;
  const up: number[] = [], rt: number[] = [], arm: boolean[] = [];
  for (let i = 0; i < mesh.vertexCount; i++) {
    const o = i * stride;
    const x = mesh.vertices[o]!, y = mesh.vertices[o + 1]!, z = mesh.vertices[o + 2]!;
    const u = x * F.up[0] + y * F.up[1] + z * F.up[2];
    const r = x * F.right[0] + y * F.right[1] + z * F.right[2];
    let aw = 0;
    for (let k = 0; k < 4; k++) if (isArm[mesh.joints[i * 4 + k]!]) aw += mesh.weights[i * 4 + k]!;
    up.push(u); rt.push(r); arm.push(aw >= 0.5);
    lo = Math.min(lo, u); hi = Math.max(hi, u); smn = Math.min(smn, r); smx = Math.max(smx, r);
  }
  const H = Math.max(1e-9, hi - lo);
  const widthIn = (a: number, b: number) => {
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < up.length; i++) {
      const h = (up[i]! - lo) / H;
      if (h < a || h > b || arm[i]) continue;
      mn = Math.min(mn, rt[i]!); mx = Math.max(mx, rt[i]!);
    }
    return mx > mn ? mx - mn : 0;
  };
  const shoulderWidth = widthIn(0.72, 0.84), hipWidth = widthIn(0.46, 0.56);
  return { height: H, shoulderWidth, hipWidth, shoulderHip: hipWidth > 0 ? shoulderWidth / hipWidth : 0, headRatio: widthIn(0.88, 0.97) / H, span: smx - smn };
}
