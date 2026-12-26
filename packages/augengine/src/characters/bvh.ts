/**
 * BVH motion capture (Biovision Hierarchy, the plain-text format the CMU library, Rokoko Studio,
 * Rokoko Vision and most capture tools export) as glTF-style rig nodes + one clip, so the engine's
 * retargeter (retarget-clip.ts) and clip files take it like any glTF animation.
 *
 *  - HIERARCHY: every JOINT (and the ROOT) becomes a node at its OFFSET; "End Site" blocks become
 *    leaf nodes named `<parent>_end` (they give the last bone of a chain - head, hands - a direction).
 *  - MOTION: each joint's rotation channels, multiplied in the order they are listed (BVH's
 *    convention: "Zrotation Yrotation Xrotation" means R = Rz * Ry * Rx), become one rotation track;
 *    position channels (the root's, or every joint's in files that animate all positions) become a
 *    translation track. Angles are degrees.
 *  - Units are left as in the file (`scale` multiplies offsets and positions); the retargeter scales
 *    root travel by hip height, so only the report cares (CMU is ~0.056 m per unit, Rokoko cm).
 *
 * The parser is strict about structure (it throws with the line number) and tolerant about
 * whitespace and line endings.
 */
import type { AugEngineAnimationFromGltf, AugEngineAnimationTrack } from "../scene/loaders/gltf.js";
import type { RigNode, RigSource } from "./retarget-clip.js";

export interface BvhJoint {
  name: string;
  parent: number;
  offset: [number, number, number];
  channels: string[];
  /** Node index in `nodes` (end sites have nodes but no joint entry). */
  node: number;
}

export interface BvhFile {
  joints: BvhJoint[];
  /** glTF-style nodes: joints and end sites, rest = offsets with identity rotations. */
  nodes: RigNode[];
  /** Skin joints for the retargeter (every BVH joint node). */
  rig: RigSource;
  frames: number;
  frameTime: number;
  /** All channel values, frame-major. */
  data: Float32Array;
  /** Channel count per frame. */
  channelCount: number;
  /** The scale offsets were read with (position channels are scaled by it too). */
  scale: number;
}

type Q = [number, number, number, number];
const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const axisQ = (axis: 0 | 1 | 2, deg: number): Q => {
  const h = (deg * Math.PI) / 360;
  const q: Q = [0, 0, 0, Math.cos(h)];
  q[axis] = Math.sin(h);
  return q;
};

/** Parse BVH text. `scale` multiplies offsets and position channels (default 1). */
export function parseBvh(text: string, scale = 1): BvhFile {
  const lines = text.split(/\r?\n/);
  let li = 0;
  const tokens = (): string[] => (lines[li] ?? "").trim().split(/\s+/).filter(Boolean);
  const fail = (msg: string): never => { throw new Error(`bvh line ${li + 1}: ${msg}`); };
  while (li < lines.length && !tokens().length) li++;
  if (tokens()[0]?.toUpperCase() !== "HIERARCHY") fail("expected HIERARCHY");
  li++;
  const joints: BvhJoint[] = [];
  const nodes: RigNode[] = [];
  const stack: number[] = []; // node indices of open blocks
  const jointOfNode = new Map<number, number>();
  let channelCount = 0;
  let pendingEnd = false;
  for (; li < lines.length; li++) {
    const t = tokens();
    if (!t.length) continue;
    const k = t[0]!.toUpperCase();
    if (k === "MOTION") break;
    if (k === "ROOT" || k === "JOINT") {
      const name = t.slice(1).join(" ") || fail("joint without a name");
      const node = nodes.length;
      nodes.push({ name, translation: [0, 0, 0], rotation: [0, 0, 0, 1], children: [] });
      const parentNode = stack.length ? stack[stack.length - 1]! : -1;
      if (parentNode >= 0) nodes[parentNode]!.children!.push(node);
      if (k === "ROOT" && parentNode >= 0) fail("ROOT inside another joint");
      const parentJoint = parentNode >= 0 ? jointOfNode.get(parentNode) ?? -1 : -1;
      jointOfNode.set(node, joints.length);
      joints.push({ name, parent: parentJoint, offset: [0, 0, 0], channels: [], node });
      pendingEnd = false;
      continue;
    }
    if (k === "END") {
      const parentNode = stack[stack.length - 1] ?? fail("End Site outside a joint");
      const node = nodes.length;
      nodes.push({ name: `${nodes[parentNode]!.name}_end`, translation: [0, 0, 0], rotation: [0, 0, 0, 1], children: [] });
      nodes[parentNode]!.children!.push(node);
      pendingEnd = true;
      continue;
    }
    if (k === "{") { stack.push(nodes.length - 1); continue; }
    if (k === "}") { if (!stack.length) fail("unbalanced }"); stack.pop(); continue; }
    if (k === "OFFSET") {
      const v = t.slice(1, 4).map(Number);
      if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) fail("bad OFFSET");
      const node = stack[stack.length - 1] ?? fail("OFFSET outside a block");
      nodes[node]!.translation = [v[0]! * scale, v[1]! * scale, v[2]! * scale];
      const j = jointOfNode.get(node);
      if (j !== undefined) joints[j]!.offset = [v[0]! * scale, v[1]! * scale, v[2]! * scale];
      continue;
    }
    if (k === "CHANNELS") {
      if (pendingEnd) fail("CHANNELS in an End Site");
      const n = Number(t[1]);
      const ch = t.slice(2);
      if (!Number.isInteger(n) || ch.length !== n) fail("bad CHANNELS");
      const node = stack[stack.length - 1] ?? fail("CHANNELS outside a block");
      const j = jointOfNode.get(node) ?? fail("CHANNELS outside a joint");
      joints[j]!.channels = ch.map((c) => c.toLowerCase());
      channelCount += n;
      continue;
    }
    fail(`unexpected "${t[0]}"`);
  }
  if (stack.length) fail("unclosed block");
  if (tokens()[0]?.toUpperCase() !== "MOTION") fail("expected MOTION");
  li++;
  const framesLine = tokens();
  if (framesLine[0]?.toLowerCase() !== "frames:") fail("expected Frames:");
  const frames = Number(framesLine[1]);
  li++;
  const ftLine = tokens();
  if (ftLine[0]?.toLowerCase() !== "frame" || ftLine[1]?.toLowerCase() !== "time:") fail("expected Frame Time:");
  const frameTime = Number(ftLine[2]);
  if (!Number.isInteger(frames) || frames < 1 || !(frameTime > 0)) fail("bad frame count / time");
  li++;
  const data = new Float32Array(frames * channelCount);
  let f = 0;
  for (; li < lines.length && f < frames; li++) {
    const t = tokens();
    if (!t.length) continue;
    if (t.length < channelCount) fail(`frame ${f} has ${t.length} values, expected ${channelCount}`);
    for (let c = 0; c < channelCount; c++) data[f * channelCount + c] = Number(t[c]);
    f++;
  }
  if (f < frames) fail(`only ${f} of ${frames} frames`);
  return { joints, nodes, rig: { nodes, joints: joints.map((j) => j.node) }, frames, frameTime, data, channelCount, scale };
}

/**
 * The BVH motion as a glTF-style clip on `bvh.nodes`: one rotation track per joint with rotation
 * channels, one translation track per joint with position channels (offset replaced, as BVH
 * means). `from` / `to` (seconds) cut a range; the cut clip starts at 0.
 */
export function bvhClip(bvh: BvhFile, name = "bvh", range?: { from?: number; to?: number }): AugEngineAnimationFromGltf {
  const scale = bvh.scale;
  const f0 = Math.max(0, Math.floor((range?.from ?? 0) / bvh.frameTime));
  const f1 = Math.min(bvh.frames - 1, range?.to !== undefined ? Math.ceil(range.to / bvh.frameTime) : bvh.frames - 1);
  const n = Math.max(1, f1 - f0 + 1);
  const times = new Float32Array(n);
  for (let i = 0; i < n; i++) times[i] = i * bvh.frameTime;
  const tracks: AugEngineAnimationTrack[] = [];
  let c0 = 0;
  for (const j of bvh.joints) {
    const rotCh: Array<[0 | 1 | 2, number]> = [];
    const posCh: Array<[0 | 1 | 2, number]> = [];
    j.channels.forEach((ch, i) => {
      const axis = (ch[0] === "x" ? 0 : ch[0] === "y" ? 1 : 2) as 0 | 1 | 2;
      if (ch.endsWith("rotation")) rotCh.push([axis, c0 + i]);
      else if (ch.endsWith("position")) posCh.push([axis, c0 + i]);
    });
    if (rotCh.length) {
      const values = new Float32Array(n * 4);
      let prev: Q | null = null;
      for (let i = 0; i < n; i++) {
        const row = (f0 + i) * bvh.channelCount;
        let q: Q = [0, 0, 0, 1];
        for (const [axis, c] of rotCh) q = qmul(q, axisQ(axis, bvh.data[row + c]!));
        // Keep the hemisphere continuous (linear interpolation between keys).
        if (prev && prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
        values.set(q, i * 4);
        prev = q;
      }
      tracks.push({ node: j.node, path: "rotation", times, values, interpolation: "LINEAR" });
    }
    if (posCh.length) {
      const values = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const row = (f0 + i) * bvh.channelCount;
        const p = [...j.offset] as [number, number, number];
        // BVH position channels replace the offset (most exporters write offset + motion there).
        for (const [axis, c] of posCh) p[axis] = bvh.data[row + c]! * scale;
        values.set(p, i * 3);
      }
      tracks.push({ node: j.node, path: "translation", times, values, interpolation: "LINEAR" });
    }
    c0 += j.channels.length;
  }
  return { name, duration: (n - 1) * bvh.frameTime, tracks };
}
