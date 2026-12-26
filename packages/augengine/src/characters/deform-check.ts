/**
 * Skinning QA: pose a skinned glTF with a clip on the CPU (linear blend skinning, exactly what the
 * renderer does) and measure how badly the surface deforms. Used by the brawler's character
 * pipeline to check every clip on every auto-rigged fighter, and usable on any skinned model.
 *
 * Per sampled frame, over every triangle edge: posed length / bind length.
 *  - stretch > `tearRatio` (default 2.5) AND longer by more than `minTear` (default 0.02 model
 *    units, 2 cm for metre-scale characters): an edge torn long - exploding vertices, webs between
 *    a hand and a hip, cloth ripped by the wrong bone. The absolute floor matters on scanned /
 *    generated meshes, whose sliver edges are a fraction of a millimetre: any smooth weight
 *    gradient multiplies those without anything visible happening.
 *  - stretch < `crushRatio` (default 0.25), shorter by more than `minTear`: an edge crushed -
 *    candy-wrapping at a twisted joint, a collapsing elbow / armpit
 * A clip's score is its worst frame. Thresholds are deliberately loose: short edges around a
 * bending joint legitimately compress and stretch.
 */
import type { AugEngineAnimationFromGltf, LoadedGlb } from "../scene/loaders/gltf.js";
import { sampleGltfAnimationTrack } from "../scene/loaders/gltf-instance.js";
import type { Quat, Vec3 } from "../scene/types.js";
import { mFromTRS, mMul, type M } from "./rig-math.js";
import { DQ_FLOATS_PER_JOINT, skinVertexDQ, writeDualQuat } from "./skinning.js";

export interface DeformFrameStats {
  time: number;
  /** Largest posed / bind edge length ratio. */
  maxStretch: number;
  /** Smallest posed / bind edge length ratio. */
  minStretch: number;
  /** Fraction of edges stretched past tearRatio. */
  torn: number;
  /** Fraction of edges crushed under crushRatio. */
  crushed: number;
}

export interface DeformClipReport {
  clip: string;
  /** The worst sampled frame (by torn + crushed fraction, then max stretch). */
  worst: DeformFrameStats;
  frames: number;
}

export interface DeformCheckOptions {
  /** Samples per clip, spread evenly over its duration (default 12). */
  samples?: number;
  tearRatio?: number;
  crushRatio?: number;
  /** Minimum absolute lengthening (model units) for an edge to count as torn (default 0.02). */
  minTear?: number;
  /**
   * Skinning the check poses with: "linear" (default, linear blend skinning - the renderer's
   * default) or "dualQuat" (the renderer's opt-in dual-quaternion pass, SkinComponent.dualQuat).
   */
  skinning?: "linear" | "dualQuat";
}

interface RestNode { t: Vec3; r: Quat; s: Vec3; children: number[] }

function restNodes(loaded: Pick<LoadedGlb, "parsed">): RestNode[] {
  const nodes = (loaded.parsed.root.nodes ?? []) as Array<{ translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[]; children?: number[] }>;
  return nodes.map((n) => {
    if (n.matrix) throw new Error("deform-check: matrix-form nodes are not supported");
    return {
      t: (n.translation ?? [0, 0, 0]) as unknown as Vec3,
      r: (n.rotation ?? [0, 0, 0, 1]) as unknown as Quat,
      s: (n.scale ?? [1, 1, 1]) as unknown as Vec3,
      children: n.children ?? [],
    };
  });
}

/** World matrices of every node, with the clip (if any) applied at `time`. */
export function poseWorldMatrices(loaded: Pick<LoadedGlb, "parsed">, clip: AugEngineAnimationFromGltf | null, time: number): M[] {
  const rest = restNodes(loaded);
  const local = rest.map((n) => ({ t: n.t, r: n.r, s: n.s }));
  if (clip) {
    for (const tr of clip.tracks) {
      const v = sampleGltfAnimationTrack(tr, time);
      const l = local[tr.node];
      if (!v || !l) continue;
      if (tr.path === "translation") l.t = v as Vec3;
      else if (tr.path === "rotation") l.r = v as Quat;
      else l.s = v as Vec3;
    }
  }
  const isChild = new Set<number>();
  rest.forEach((n) => n.children.forEach((c) => isChild.add(c)));
  const world: M[] = new Array(rest.length);
  const visit = (i: number, parent: M | null) => {
    const l = local[i]!;
    const m = mFromTRS(l.t, l.r, l.s);
    world[i] = parent ? mMul(parent, m) : m;
    for (const c of rest[i]!.children) visit(c, world[i]!);
  };
  rest.forEach((_, i) => { if (!isChild.has(i)) visit(i, null); });
  return world;
}

/**
 * Skinned positions of every primitive of the first skin (xyz per vertex, concatenated): linear
 * blend skinning by default, dual-quaternion skinning with `mode` "dualQuat".
 */
export function skinPositions(loaded: LoadedGlb, world: M[], mode: "linear" | "dualQuat" = "linear"): Float32Array {
  const skin = loaded.skins[0];
  if (!skin) throw new Error("deform-check: model has no skin");
  const bones: M[] = skin.joints.map((node, j) => mMul(world[node]!, Array.from(skin.inverseBindMatrices.subarray(j * 16, j * 16 + 16)) as unknown as M));
  let total = 0;
  for (const p of loaded.primitives) total += p.mesh.vertexCount;
  const out = new Float32Array(total * 3);
  let o = 0;
  let dqs: Float32Array | null = null;
  if (mode === "dualQuat") {
    dqs = new Float32Array(bones.length * DQ_FLOATS_PER_JOINT);
    bones.forEach((b, j) => writeDualQuat(b, 0, dqs!, j * DQ_FLOATS_PER_JOINT));
  }
  const pos = new Float32Array(3);
  for (const p of loaded.primitives) {
    const m = p.mesh;
    if (!m.joints || !m.weights) throw new Error("deform-check: primitive is not skinned");
    if (dqs) {
      for (let i = 0; i < m.vertexCount; i++) {
        pos[0] = m.vertices[i * m.vertexStride]!; pos[1] = m.vertices[i * m.vertexStride + 1]!; pos[2] = m.vertices[i * m.vertexStride + 2]!;
        const q = skinVertexDQ(pos, m.joints.subarray(i * 4, i * 4 + 4), m.weights.subarray(i * 4, i * 4 + 4), dqs);
        out[(o + i) * 3] = q[0]; out[(o + i) * 3 + 1] = q[1]; out[(o + i) * 3 + 2] = q[2];
      }
      o += m.vertexCount;
      continue;
    }
    for (let i = 0; i < m.vertexCount; i++) {
      const x = m.vertices[i * m.vertexStride]!, y = m.vertices[i * m.vertexStride + 1]!, z = m.vertices[i * m.vertexStride + 2]!;
      let px = 0, py = 0, pz = 0;
      for (let k = 0; k < 4; k++) {
        const w = m.weights[i * 4 + k]!;
        if (w === 0) continue;
        const b = bones[m.joints[i * 4 + k]!]!;
        px += w * (b[0]! * x + b[4]! * y + b[8]! * z + b[12]!);
        py += w * (b[1]! * x + b[5]! * y + b[9]! * z + b[13]!);
        pz += w * (b[2]! * x + b[6]! * y + b[10]! * z + b[14]!);
      }
      out[(o + i) * 3] = px; out[(o + i) * 3 + 1] = py; out[(o + i) * 3 + 2] = pz;
    }
    o += m.vertexCount;
  }
  return out;
}

/** Unique triangle edges as vertex-index pairs over the concatenated primitives. */
export function meshEdges(loaded: LoadedGlb): Uint32Array {
  const seen = new Set<number>();
  const pairs: number[] = [];
  let o = 0;
  for (const p of loaded.primitives) {
    const idx = p.mesh.indices;
    for (let t = 0; t + 2 < p.mesh.indexCount; t += 3) {
      for (let e = 0; e < 3; e++) {
        let a = idx[t + e]! + o, b = idx[t + ((e + 1) % 3)]! + o;
        if (a > b) [a, b] = [b, a];
        const key = a * 4194304 + b;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push(a, b);
      }
    }
    o += p.mesh.vertexCount;
  }
  return Uint32Array.from(pairs);
}

export function frameStats(rest: Float32Array, posed: Float32Array, edges: Uint32Array, time: number, tearRatio = 2.5, crushRatio = 0.25, minTear = 0.02): DeformFrameStats {
  let maxS = 0, minS = Infinity, torn = 0, crushed = 0, n = 0;
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e]! * 3, b = edges[e + 1]! * 3;
    const r = Math.hypot(rest[a]! - rest[b]!, rest[a + 1]! - rest[b + 1]!, rest[a + 2]! - rest[b + 2]!);
    if (r < 1e-6) continue;
    const l = Math.hypot(posed[a]! - posed[b]!, posed[a + 1]! - posed[b + 1]!, posed[a + 2]! - posed[b + 2]!);
    const s = l / r;
    n++;
    if (s > maxS) maxS = s;
    if (s < minS) minS = s;
    if (s > tearRatio && l - r > minTear) torn++;
    if (s < crushRatio && r - l > minTear) crushed++;
  }
  return { time, maxStretch: maxS, minStretch: n ? minS : 1, torn: n ? torn / n : 0, crushed: n ? crushed / n : 0 };
}

/** Pose `loaded` with each clip at evenly spaced times and report each clip's worst frame. */
export function deformationReport(loaded: LoadedGlb, clips: readonly AugEngineAnimationFromGltf[], opts: DeformCheckOptions = {}): DeformClipReport[] {
  const samples = Math.max(1, opts.samples ?? 12);
  const edges = meshEdges(loaded);
  const mode = opts.skinning ?? "linear";
  const rest = skinPositions(loaded, poseWorldMatrices(loaded, null, 0), mode);
  return clips.map((clip) => {
    let worst: DeformFrameStats | null = null;
    for (let i = 0; i < samples; i++) {
      const t = samples === 1 ? 0 : (clip.duration * i) / (samples - 1);
      const f = frameStats(rest, skinPositions(loaded, poseWorldMatrices(loaded, clip, t), mode), edges, t, opts.tearRatio, opts.crushRatio, opts.minTear);
      const bad = (x: DeformFrameStats) => x.torn + x.crushed;
      if (!worst || bad(f) > bad(worst) || (bad(f) === bad(worst) && f.maxStretch > worst.maxStretch)) worst = f;
    }
    return { clip: clip.name, worst: worst!, frames: samples };
  });
}
