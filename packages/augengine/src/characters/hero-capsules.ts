/**
 * Bone capsules for the hero shading tier's self-shadowing and contact occlusion (renderer material
 * `hero.capsules`, runtime/live/webgpu/hero-shading.ts). Model-agnostic: the humanoid bones are
 * found by name / structure (humanoid.ts), each capsule's radius is measured from the skinned mesh
 * itself (the vertices that bone mostly moves), so it works on any rig the intake pipeline accepts.
 *
 * The capsules sit INSIDE the limbs (radius = a low percentile of the surface distance x `inset`),
 * so a surface point is never inside its own capsule: the shader's rays start just off the surface
 * and only the OTHER body parts shadow it.
 */
import type { LoadedGlb } from "../scene/loaders/gltf.js";
import { resolveHumanoidRig, type HumanoidBone } from "./humanoid.js";
import { skinSkeleton, type BulkableMesh } from "./proportions.js";

/** [joint A, joint B, radius in model units] - the shape material `hero.capsules.joints` takes. */
export type HeroCapsule = [number, number, number];

/** The default chain: torso (two segments), neck to head, upper / lower arms, thighs, shins. */
const PAIRS: ReadonlyArray<readonly [HumanoidBone, readonly HumanoidBone[]]> = [
  ["hips", ["chest", "spine"]],
  ["chest", ["neck", "upperChest"]],
  ["neck", ["head"]],
  ["leftUpperArm", ["leftLowerArm"]], ["leftLowerArm", ["leftHand"]],
  ["rightUpperArm", ["rightLowerArm"]], ["rightLowerArm", ["rightHand"]],
  ["leftUpperLeg", ["leftLowerLeg"]], ["leftLowerLeg", ["leftFoot"]],
  ["rightUpperLeg", ["rightLowerLeg"]], ["rightLowerLeg", ["rightFoot"]],
];

export interface HeroCapsuleOptions {
  /** Fraction of the measured limb radius the capsule keeps (default 0.75: inside the surface). */
  inset?: number;
  /** Percentile of the surface distances used as the limb radius (default 0.3). */
  percentile?: number;
}

/**
 * Capsules for a skinned character: `mesh` is the merged / uploaded mesh (after any bulkMesh edits,
 * so the radii match what is drawn), with stride 6 or 8. Bones the rig lacks are skipped.
 */
export function heroCapsules(loaded: Pick<LoadedGlb, "skins" | "parsed">, mesh: BulkableMesh, stride: number, opts: HeroCapsuleOptions = {}): HeroCapsule[] {
  const sk = skinSkeleton(loaded);
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  const jointOf = new Map<HumanoidBone, number>();
  for (const [j, b] of roles) jointOf.set(b, j);
  const inset = opts.inset ?? 0.75;
  const pct = opts.percentile ?? 0.3;
  const P = (j: number): [number, number, number] => [sk.positions[j * 3]!, sk.positions[j * 3 + 1]!, sk.positions[j * 3 + 2]!];
  const out: HeroCapsule[] = [];
  for (const [from, tos] of PAIRS) {
    const a = jointOf.get(from);
    const b = tos.map((t) => jointOf.get(t)).find((x) => x !== undefined);
    if (a === undefined || b === undefined) continue;
    const pa = P(a), pb = P(b);
    const ba: [number, number, number] = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const len2 = ba[0] * ba[0] + ba[1] * ba[1] + ba[2] * ba[2];
    if (len2 < 1e-8) continue;
    // Surface distances of the vertices this bone mostly moves, along the inner 80 % of the segment.
    const d: number[] = [];
    for (let i = 0; i < mesh.vertexCount; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (mesh.joints[i * 4 + k] === a) w += mesh.weights[i * 4 + k]!;
      if (w < 0.5) continue;
      const vx = mesh.vertices[i * stride]! - pa[0], vy = mesh.vertices[i * stride + 1]! - pa[1], vz = mesh.vertices[i * stride + 2]! - pa[2];
      const t = (vx * ba[0] + vy * ba[1] + vz * ba[2]) / len2;
      if (t < 0.1 || t > 0.9) continue;
      d.push(Math.hypot(vx - ba[0] * t, vy - ba[1] * t, vz - ba[2] * t));
    }
    if (d.length < 8) continue;
    d.sort((x, y) => x - y);
    const r = d[Math.min(d.length - 1, Math.floor(d.length * pct))]! * inset;
    out.push([a, b, Math.round(r * 1e4) / 1e4]);
  }
  return out;
}
