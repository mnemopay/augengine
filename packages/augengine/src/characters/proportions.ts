/**
 * Body proportions for skinned characters: thicken or slim body regions of a mesh in its bind
 * pose, per humanoid bone, without touching the skeleton. Each vertex moves away from (or toward)
 * the bone segments it is skinned to, blended by its skin weights, so a stock CC0 body can be given
 * broader shoulders, a deeper chest and thicker limbs while every animation, retarget and IK target
 * keeps working (the joints do not move; only the flesh around them does).
 *
 *   const skel = skinSkeleton(loaded);
 *   bulkMesh(merged, skel, { chest: [1.3, 1, 1.25], leftUpperArm: 1.45, rightUpperArm: 1.45 });
 *
 * A factor is radial: `k` scales the vertex's offset from the closest point on its bone segment
 * (bone head -> the child that continues the chain). A number scales all three axes; a triple
 * [width, height, depth] scales them separately in the BODY's own frame (left-right, feet-head,
 * back-front, found from the skeleton by bodyFrame()), whatever axes the mesh was authored in -
 * e.g. widen the chest more than deepen it. (Many exported characters keep their vertices Z-up
 * with a 100x node scale; the body frame makes the rules independent of that.) Bones not in
 * the rules do not move their vertices, so a vertex shared with an unlisted bone (a wrist, the
 * neck) is moved only by its listed share and the change tapers off smoothly. Normals are
 * corrected for the anisotropic scale and renormalised.
 */
import type { LoadedGlb } from "../scene/loaders/gltf.js";
import { resolveHumanoidRig, type HumanoidBone } from "./humanoid.js";

export type BulkFactor = number | readonly [number, number, number];
export type ProportionRules = Partial<Record<HumanoidBone, BulkFactor>>;

/** A skin's bind-pose skeleton in mesh space, indexed like the vertex joint attribute. */
export interface SkinSkeleton {
  names: string[];
  /** Nearest ancestor that is also a skin joint (-1 = none). */
  parent: Int32Array;
  /** Bind-pose joint positions in mesh space, xyz per joint. */
  positions: Float32Array;
}

/** The vertex data this edits: position + normal interleaved (stride 6 or more), 4 joints / weights per vertex. */
export interface BulkableMesh {
  vertices: Float32Array;
  joints: Uint16Array;
  weights: Float32Array;
  vertexCount: number;
}

/** Translation of the inverse of a column-major affine 4x4 (the joint's bind position). */
export function bindPositionFromInverseBind(m: ArrayLike<number>, o = 0): [number, number, number] {
  // M = [A t; 0 1] (column-major: A columns at 0,4,8; t at 12). inverse translation = -A^-1 t.
  const a00 = m[o]!, a10 = m[o + 1]!, a20 = m[o + 2]!;
  const a01 = m[o + 4]!, a11 = m[o + 5]!, a21 = m[o + 6]!;
  const a02 = m[o + 8]!, a12 = m[o + 9]!, a22 = m[o + 10]!;
  const tx = m[o + 12]!, ty = m[o + 13]!, tz = m[o + 14]!;
  const c00 = a11 * a22 - a12 * a21, c01 = a02 * a21 - a01 * a22, c02 = a01 * a12 - a02 * a11;
  const c10 = a12 * a20 - a10 * a22, c11 = a00 * a22 - a02 * a20, c12 = a02 * a10 - a00 * a12;
  const c20 = a10 * a21 - a11 * a20, c21 = a01 * a20 - a00 * a21, c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c10 + a02 * c20;
  if (Math.abs(det) < 1e-12) return [0, 0, 0];
  const inv = 1 / det;
  return [
    -(c00 * tx + c01 * ty + c02 * tz) * inv,
    -(c10 * tx + c11 * ty + c12 * tz) * inv,
    -(c20 * tx + c21 * ty + c22 * tz) * inv,
  ];
}

/** Bind-pose skeleton of the first skin of a loaded glTF (mesh space). */
export function skinSkeleton(loaded: Pick<LoadedGlb, "skins" | "parsed">): SkinSkeleton {
  const skin = loaded.skins[0];
  if (!skin) throw new Error("proportions: character has no skin");
  const nodes = (loaded.parsed.root.nodes ?? []) as Array<{ name?: string; children?: number[] }>;
  const nodeParent = new Map<number, number>();
  nodes.forEach((n, i) => { for (const c of n.children ?? []) nodeParent.set(c, i); });
  const jointOfNode = new Map<number, number>();
  skin.joints.forEach((n, j) => jointOfNode.set(n, j));
  const count = skin.joints.length;
  const parent = new Int32Array(count).fill(-1);
  const positions = new Float32Array(count * 3);
  const names: string[] = [];
  skin.joints.forEach((node, j) => {
    names.push(nodes[node]?.name ?? `joint${j}`);
    let p = nodeParent.get(node);
    for (let guard = 0; p !== undefined && guard < 256; guard++) {
      const pj = jointOfNode.get(p);
      if (pj !== undefined) { parent[j] = pj; break; }
      p = nodeParent.get(p);
    }
    const t = bindPositionFromInverseBind(skin.inverseBindMatrices, j * 16);
    positions[j * 3] = t[0]; positions[j * 3 + 1] = t[1]; positions[j * 3 + 2] = t[2];
  });
  return { names, parent, positions };
}

const vec = (f: BulkFactor): [number, number, number] => (typeof f === "number" ? [f, f, f] : [f[0], f[1], f[2]]);

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The body's own axes in mesh space: right (left-right), up (feet-head), forward (back-front). */
export interface BodyFrame { right: V3; up: V3; forward: V3 }

/**
 * Body frame from a humanoid skeleton: up = hips -> head (or neck), right = right -> left upper arm
 * (or shoulders, or upper legs), made orthogonal. Falls back to mesh X / Y / Z when the bones are
 * missing.
 */
export function bodyFrame(sk: SkinSkeleton): BodyFrame {
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  const at = (role: HumanoidBone): V3 | null => {
    for (const [j, r] of roles) if (r === role) return [sk.positions[j * 3]!, sk.positions[j * 3 + 1]!, sk.positions[j * 3 + 2]!];
    return null;
  };
  const hips = at("hips"), top = at("head") ?? at("neck");
  let up: V3 = hips && top && Math.hypot(...sub(top, hips)) > 1e-9 ? norm(sub(top, hips)) : [0, 1, 0];
  let side: V3 | null = null;
  for (const [l, r] of [["leftUpperArm", "rightUpperArm"], ["leftShoulder", "rightShoulder"], ["leftUpperLeg", "rightUpperLeg"]] as const) {
    const a = at(l), b = at(r);
    if (a && b && Math.hypot(...sub(a, b)) > 1e-9) { side = sub(a, b); break; }
  }
  if (!side) side = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const d = dot(side, up);
  let right = norm([side[0] - up[0] * d, side[1] - up[1] * d, side[2] - up[2] * d]);
  const forward = norm(cross(right, up));
  right = norm(cross(up, forward));
  up = norm(up);
  return { right, up, forward };
}

/**
 * Segment end of each joint: the child that continues the parent -> joint direction (an elbow for
 * an upper arm, the neck for the chest), the average child for a root, or the joint itself (a leaf).
 */
function segmentEnds(sk: SkinSkeleton): Float32Array {
  const n = sk.parent.length;
  const P = sk.positions;
  const ends = new Float32Array(P);
  const kids: number[][] = Array.from({ length: n }, () => []);
  for (let j = 0; j < n; j++) if (sk.parent[j]! >= 0) kids[sk.parent[j]!]!.push(j);
  for (let j = 0; j < n; j++) {
    const ch = kids[j]!;
    if (ch.length === 0) continue;
    const p = sk.parent[j]!;
    let pick = -1;
    if (p >= 0) {
      const dx = P[j * 3]! - P[p * 3]!, dy = P[j * 3 + 1]! - P[p * 3 + 1]!, dz = P[j * 3 + 2]! - P[p * 3 + 2]!;
      const dl = Math.hypot(dx, dy, dz) || 1;
      let best = -Infinity;
      for (const c of ch) {
        const cx = P[c * 3]! - P[j * 3]!, cy = P[c * 3 + 1]! - P[j * 3 + 1]!, cz = P[c * 3 + 2]! - P[j * 3 + 2]!;
        const cl = Math.hypot(cx, cy, cz);
        if (cl < 1e-6) continue;
        const dot = (dx * cx + dy * cy + dz * cz) / (dl * cl);
        if (dot > best) { best = dot; pick = c; }
      }
    }
    if (pick >= 0) {
      ends[j * 3] = P[pick * 3]!; ends[j * 3 + 1] = P[pick * 3 + 1]!; ends[j * 3 + 2] = P[pick * 3 + 2]!;
    } else {
      let x = 0, y = 0, z = 0;
      for (const c of ch) { x += P[c * 3]!; y += P[c * 3 + 1]!; z += P[c * 3 + 2]!; }
      ends[j * 3] = x / ch.length; ends[j * 3 + 1] = y / ch.length; ends[j * 3 + 2] = z / ch.length;
    }
  }
  return ends;
}

/** Per skin joint: its factor from the rules (by humanoid role), or null. */
export function jointFactors(sk: SkinSkeleton, rules: ProportionRules): Array<[number, number, number] | null> {
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  return sk.names.map((_, j) => {
    const role = roles.get(j);
    const f = role ? rules[role] : undefined;
    return f === undefined ? null : vec(f);
  });
}

/**
 * Thicken / slim the mesh in place (bind pose). Returns how many vertices moved. `stride` is the
 * vertex stride in floats (position at 0, normal at 3); the merged characters use 6.
 */
export function bulkMesh(mesh: BulkableMesh, sk: SkinSkeleton, rules: ProportionRules, stride = 6): number {
  const factors = jointFactors(sk, rules);
  if (factors.every((f) => f === null)) return 0;
  const { right: R, up: U, forward: F } = bodyFrame(sk);
  const A = sk.positions;
  const B = segmentEnds(sk);
  let moved = 0;
  for (let i = 0; i < mesh.vertexCount; i++) {
    const o = i * stride;
    const vx = mesh.vertices[o]!, vy = mesh.vertices[o + 1]!, vz = mesh.vertices[o + 2]!;
    let dx = 0, dy = 0, dz = 0, kx = 0, ky = 0, kz = 0, wsum = 0;
    for (let k = 0; k < 4; k++) {
      const w = mesh.weights[i * 4 + k]!;
      if (w <= 0) continue;
      const j = mesh.joints[i * 4 + k]!;
      const f = factors[j];
      wsum += w;
      if (!f) { kx += w; ky += w; kz += w; continue; }
      // Closest point on the bone segment A_j -> B_j.
      const ax = A[j * 3]!, ay = A[j * 3 + 1]!, az = A[j * 3 + 2]!;
      const sx = B[j * 3]! - ax, sy = B[j * 3 + 1]! - ay, sz = B[j * 3 + 2]! - az;
      const ss = sx * sx + sy * sy + sz * sz;
      const t = ss > 1e-12 ? Math.max(0, Math.min(1, ((vx - ax) * sx + (vy - ay) * sy + (vz - az) * sz) / ss)) : 0;
      const r: V3 = [vx - (ax + sx * t), vy - (ay + sy * t), vz - (az + sz * t)];
      // Offset in the body frame, scaled per body axis, back to mesh space.
      const cr = dot(r, R) * (f[0] - 1), cu = dot(r, U) * (f[1] - 1), cf = dot(r, F) * (f[2] - 1);
      dx += w * (R[0] * cr + U[0] * cu + F[0] * cf);
      dy += w * (R[1] * cr + U[1] * cu + F[1] * cf);
      dz += w * (R[2] * cr + U[2] * cu + F[2] * cf);
      kx += w * f[0]; ky += w * f[1]; kz += w * f[2];
    }
    if (dx === 0 && dy === 0 && dz === 0) continue;
    moved++;
    mesh.vertices[o] = vx + dx; mesh.vertices[o + 1] = vy + dy; mesh.vertices[o + 2] = vz + dz;
    if (stride >= 6 && wsum > 0) {
      // Normals under a (local, blended) scale k transform by 1/k, per body axis.
      const n: V3 = [mesh.vertices[o + 3]!, mesh.vertices[o + 4]!, mesh.vertices[o + 5]!];
      const nr = dot(n, R) / (kx / wsum), nu = dot(n, U) / (ky / wsum), nf = dot(n, F) / (kz / wsum);
      const out = norm([R[0] * nr + U[0] * nu + F[0] * nf, R[1] * nr + U[1] * nu + F[1] * nf, R[2] * nr + U[2] * nu + F[2] * nf]);
      mesh.vertices[o + 3] = out[0]; mesh.vertices[o + 4] = out[1]; mesh.vertices[o + 5] = out[2];
    }
  }
  return moved;
}

/** Humanoid bone -> factor on the bone's rest offset from its parent joint (1.3 = 30% longer). */
export type BoneLengthRules = Partial<Record<HumanoidBone, number>>;

/**
 * Lengthen (or shorten) bones in the skeleton itself: the bone's rest offset from its parent joint
 * is scaled by k, so the joint and everything under it moves by delta = (k - 1) x (joint - parent)
 * in the bind pose. Applied consistently to the three places a skinned character keeps that:
 *   - the node's rest translation (so the animation rig and every clip without a translation
 *     key for it - rotation-only clips - follow);
 *   - the inverse-bind matrices of the joint and its whole subtree, in every skin;
 *   - the vertices, each moved by delta x (its total skin weight on that subtree), so the flesh
 *     stretches smoothly across the joint instead of tearing.
 * Use it for broader shoulders (leftUpperArm / rightUpperArm: the clavicle's length), a longer
 * neck, etc. Do not use it on bones a clip translates (hips with root motion, detached IK feet):
 * the clip would overwrite the edit. Edits `loaded` and `mesh` in place; returns the joints moved.
 */
export function lengthenBones(loaded: Pick<LoadedGlb, "skins" | "parsed">, mesh: BulkableMesh, rules: BoneLengthRules, stride = 6): number {
  const sk = skinSkeleton(loaded);
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  const skin0 = loaded.skins[0]!;
  const nodes = (loaded.parsed.root.nodes ?? []) as Array<{ translation?: number[] }>;
  const n = sk.parent.length;
  const children: number[][] = Array.from({ length: n }, () => []);
  for (let j = 0; j < n; j++) if (sk.parent[j]! >= 0) children[sk.parent[j]!]!.push(j);
  let moved = 0;
  for (const [j, role] of roles) {
    const k = rules[role];
    const p = sk.parent[j]!;
    if (k === undefined || k === 1 || p < 0) continue;
    const P = sk.positions;
    const delta: V3 = [(k - 1) * (P[j * 3]! - P[p * 3]!), (k - 1) * (P[j * 3 + 1]! - P[p * 3 + 1]!), (k - 1) * (P[j * 3 + 2]! - P[p * 3 + 2]!)];
    // 1. The node's rest translation (local to its parent node).
    const node = nodes[skin0.joints[j]!];
    if (node?.translation) node.translation = node.translation.map((v) => v * k);
    // 2. Subtree joints: new bind = translate(delta) * bind, so IBM' = IBM * translate(-delta).
    const sub = new Set<number>();
    const stack = [j];
    while (stack.length) { const q = stack.pop()!; sub.add(q); stack.push(...children[q]!); }
    for (const skin of loaded.skins) {
      const M = skin.inverseBindMatrices;
      for (const q of sub) {
        const o = q * 16;
        for (let r = 0; r < 3; r++) M[o + 12 + r] = M[o + 12 + r]! - (M[o + r]! * delta[0] + M[o + 4 + r]! * delta[1] + M[o + 8 + r]! * delta[2]);
      }
    }
    for (const q of sub) for (let a = 0; a < 3; a++) P[q * 3 + a] = P[q * 3 + a]! + delta[a]!;
    // 3. Vertices, by their weight on the moved subtree.
    for (let i = 0; i < mesh.vertexCount; i++) {
      let w = 0;
      for (let c = 0; c < 4; c++) if (sub.has(mesh.joints[i * 4 + c]!)) w += mesh.weights[i * 4 + c]!;
      if (w <= 0) continue;
      const o = i * stride;
      mesh.vertices[o] = mesh.vertices[o]! + delta[0] * w;
      mesh.vertices[o + 1] = mesh.vertices[o + 1]! + delta[1] * w;
      mesh.vertices[o + 2] = mesh.vertices[o + 2]! + delta[2] * w;
    }
    moved += sub.size;
  }
  return moved;
}

/** Axis-aligned bounds of the mesh positions (for before / after measurements). */
export function meshBounds(mesh: Pick<BulkableMesh, "vertices" | "vertexCount">, stride = 6): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.vertexCount; i++) for (let a = 0; a < 3; a++) {
    const v = mesh.vertices[i * stride + a]!;
    if (v < min[a]!) min[a] = v;
    if (v > max[a]!) max[a] = v;
  }
  return { min, max };
}
