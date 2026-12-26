/**
 * Skinning — per-joint world matrix → bone matrix array → vertex shader
 * (skin matrix = sum_j weight[j] * boneMatrix[j]).
 *
 * Phase 1 / 2: CPU-side matrix assembly producing a Float32Array suitable
 * for upload to a WebGPU storage buffer. Phase 9 swaps in a compute-shader
 * path for >100-character scenes.
 *
 * glTF 2.0 skin: { joints: nodeIndex[], inverseBindMatrices: mat4[] }.
 * Per joint j the bone matrix is:
 *   boneMatrix[j] = jointWorldMatrix[j] * inverseBindMatrix[j]
 */

import type { EntityId, SkinComponent } from "../scene/types.js";
import { m4Mul } from "../scene/math.js";
import { getWorldMatrix, type TransformWorldCache } from "../scene/transform.js";

/**
 * Build the bone matrix array for a skin in the order of its joints.
 * Returns a flat Float32Array (16 * jointCount). Allocation-free if `out`
 * provided.
 */
export function buildBoneMatrices(
  skin: SkinComponent,
  worldCache: TransformWorldCache,
  out?: Float32Array,
): Float32Array {
  const n = skin.jointEntities.length;
  const buf = out && out.length >= n * 16 ? out : new Float32Array(n * 16);
  const scratch = new Float32Array(16);
  for (let j = 0; j < n; j++) {
    const jointId = skin.jointEntities[j]! as EntityId;
    const worldMat = getWorldMatrix(worldCache, jointId);
    if (!worldMat) {
      // Fallback to identity bone (joint not present in transform cache).
      buf.set(IDENTITY16, j * 16);
      continue;
    }
    const ibm = skin.inverseBindMatrices.subarray(j * 16, j * 16 + 16);
    m4Mul(scratch, worldMat as unknown as Float32Array, ibm as unknown as Float32Array);
    buf.set(scratch, j * 16);
  }
  return buf;
}

const IDENTITY16 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/**
 * Linear-blend skinning of a single vertex by bone matrices + per-vertex
 * joints/weights. CPU reference path used by tests; the GPU path lives in
 * the WebGPU vertex shader and consumes the same bone matrix buffer.
 */
export function skinVertexLBS(
  position: Float32Array,
  jointIndices: Uint16Array,
  jointWeights: Float32Array,
  boneMatrices: Float32Array,
): [number, number, number] {
  const px = position[0]!, py = position[1]!, pz = position[2]!;
  let ox = 0, oy = 0, oz = 0;
  for (let k = 0; k < 4; k++) {
    const w = jointWeights[k] ?? 0;
    if (w <= 0) continue;
    const j = jointIndices[k]!;
    const bm = boneMatrices.subarray(j * 16, j * 16 + 16);
    const x = bm[0]! * px + bm[4]! * py + bm[8]! * pz + bm[12]!;
    const y = bm[1]! * px + bm[5]! * py + bm[9]! * pz + bm[13]!;
    const z = bm[2]! * px + bm[6]! * py + bm[10]! * pz + bm[14]!;
    ox += w * x;
    oy += w * y;
    oz += w * z;
  }
  return [ox, oy, oz];
}

/**
 * Dual-quaternion skinning (Kavan et al. 2007), the opt-in high-quality path: blending rotations
 * as dual quaternions keeps a twisting forearm or a bending elbow at full volume where linear
 * blend skinning collapses it ("candy wrapper"). Bone transforms must be rigid up to a UNIFORM
 * scale per bone (game skeletons are; a non-uniform character build is applied after skinning,
 * see the renderer's root factoring). Layout per joint: 12 floats = real quaternion (x, y, z, w),
 * dual quaternion (x, y, z, w), uniform scale, 0, 0, 0.
 */
export const DQ_FLOATS_PER_JOINT = 12;

/**
 * Bone matrices (column-major 4x4, 16 floats per joint, as buildBoneMatrices writes them) to
 * dual quaternions + uniform scale. Allocation-free when `out` is large enough.
 */
export function boneDualQuats(boneMatrices: ArrayLike<number>, jointCount: number, out?: Float32Array): Float32Array {
  const buf = out && out.length >= jointCount * DQ_FLOATS_PER_JOINT ? out : new Float32Array(jointCount * DQ_FLOATS_PER_JOINT);
  for (let j = 0; j < jointCount; j++) writeDualQuat(boneMatrices, j * 16, buf, j * DQ_FLOATS_PER_JOINT);
  return buf;
}

/** One column-major 4x4 (rigid x uniform scale) at m[o..o+16) -> real, dual, scale at out[p..p+12). */
export function writeDualQuat(m: ArrayLike<number>, o: number, out: { [i: number]: number }, p: number): void {
  const c0 = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!), c1 = Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!), c2 = Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!);
  const s = (c0 + c1 + c2) / 3 || 1;
  const r00 = m[o]! / c0, r10 = m[o + 1]! / c0, r20 = m[o + 2]! / c0;
  const r01 = m[o + 4]! / c1, r11 = m[o + 5]! / c1, r21 = m[o + 6]! / c1;
  const r02 = m[o + 8]! / c2, r12 = m[o + 9]! / c2, r22 = m[o + 10]! / c2;
  let qx: number, qy: number, qz: number, qw: number;
  const tr = r00 + r11 + r22;
  if (tr > 0) {
    const k = Math.sqrt(tr + 1) * 2;
    qw = 0.25 * k; qx = (r21 - r12) / k; qy = (r02 - r20) / k; qz = (r10 - r01) / k;
  } else if (r00 > r11 && r00 > r22) {
    const k = Math.sqrt(1 + r00 - r11 - r22) * 2;
    qw = (r21 - r12) / k; qx = 0.25 * k; qy = (r01 + r10) / k; qz = (r02 + r20) / k;
  } else if (r11 > r22) {
    const k = Math.sqrt(1 + r11 - r00 - r22) * 2;
    qw = (r02 - r20) / k; qx = (r01 + r10) / k; qy = 0.25 * k; qz = (r12 + r21) / k;
  } else {
    const k = Math.sqrt(1 + r22 - r00 - r11) * 2;
    qw = (r10 - r01) / k; qx = (r02 + r20) / k; qy = (r12 + r21) / k; qz = 0.25 * k;
  }
  const ql = Math.hypot(qx, qy, qz, qw) || 1;
  qx /= ql; qy /= ql; qz /= ql; qw /= ql;
  const tx = m[o + 12]!, ty = m[o + 13]!, tz = m[o + 14]!;
  // dual = 0.5 * (t, 0) * real
  out[p] = qx; out[p + 1] = qy; out[p + 2] = qz; out[p + 3] = qw;
  out[p + 4] = 0.5 * (tx * qw + ty * qz - tz * qy);
  out[p + 5] = 0.5 * (-tx * qz + ty * qw + tz * qx);
  out[p + 6] = 0.5 * (tx * qy - ty * qx + tz * qw);
  out[p + 7] = -0.5 * (tx * qx + ty * qy + tz * qz);
  out[p + 8] = s; out[p + 9] = 0; out[p + 10] = 0; out[p + 11] = 0;
}

/**
 * Dual-quaternion skinning of one vertex (CPU reference; the renderer's compute shader
 * SKINNING_COMPUTE_DQ_WGSL does the same maths). Rotations are sign-aligned to the first
 * influence (antipodality), the blend is normalised, the uniform scale blended linearly.
 */
export function skinVertexDQ(position: ArrayLike<number>, jointIndices: ArrayLike<number>, jointWeights: ArrayLike<number>, dqs: ArrayLike<number>): [number, number, number] {
  let rx = 0, ry = 0, rz = 0, rw = 0, dx = 0, dy = 0, dz = 0, dw = 0, sc = 0;
  let fx = 0, fy = 0, fz = 0, fw = 0, first = true;
  for (let k = 0; k < 4; k++) {
    const w = jointWeights[k] ?? 0;
    if (w <= 0) continue;
    const o = jointIndices[k]! * DQ_FLOATS_PER_JOINT;
    const qx = dqs[o]!, qy = dqs[o + 1]!, qz = dqs[o + 2]!, qw = dqs[o + 3]!;
    if (first) { fx = qx; fy = qy; fz = qz; fw = qw; first = false; }
    const sw = qx * fx + qy * fy + qz * fz + qw * fw < 0 ? -w : w;
    rx += qx * sw; ry += qy * sw; rz += qz * sw; rw += qw * sw;
    dx += dqs[o + 4]! * sw; dy += dqs[o + 5]! * sw; dz += dqs[o + 6]! * sw; dw += dqs[o + 7]! * sw;
    sc += dqs[o + 8]! * w;
  }
  if (first) return [position[0]!, position[1]!, position[2]!];
  const len = Math.hypot(rx, ry, rz, rw) || 1;
  rx /= len; ry /= len; rz /= len; rw /= len; dx /= len; dy /= len; dz /= len; dw /= len;
  const px = position[0]! * sc, py = position[1]! * sc, pz = position[2]! * sc;
  // rotate: v + 2 q x (q x v + w v)
  const cx = ry * pz - rz * py + rw * px, cy = rz * px - rx * pz + rw * py, cz = rx * py - ry * px + rw * pz;
  const ox = px + 2 * (ry * cz - rz * cy), oy = py + 2 * (rz * cx - rx * cz), oz = pz + 2 * (rx * cy - ry * cx);
  // translation: 2 (w_r d - w_d r + r x d)
  const tx = 2 * (rw * dx - dw * rx + (ry * dz - rz * dy));
  const ty = 2 * (rw * dy - dw * ry + (rz * dx - rx * dz));
  const tz = 2 * (rw * dz - dw * rz + (rx * dy - ry * dx));
  return [ox + tx, oy + ty, oz + tz];
}
