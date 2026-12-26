/**
 * Clip files keyed by bone NAME (not node index): one compact JSON of clips that binds to every
 * character file sharing a skeleton naming. `serializeClipFile` writes one (constant tracks
 * collapsed, rest-equal tracks dropped, values rounded); `bindClipFile` turns it back into
 * glTF-style clips for a given file's node list (AnimGraph input).
 */
import type { AugEngineAnimationFromGltf, AugEngineAnimationTrack } from "../scene/loaders/gltf.js";

export interface ClipFile {
  clips: Array<{ name: string; duration: number; times: number[][]; tracks: Array<{ b: string; p: "t" | "r" | "s"; ti: number; v: number[] }> }>;
}

const PATH = { t: "translation", r: "rotation", s: "scale" } as const;

/** Turn the JSON into glTF-style clips addressed by node index of a character file. */
export function bindClipFile(file: ClipFile, nodeNames: readonly (string | undefined)[]): AugEngineAnimationFromGltf[] {
  const index = new Map<string, number>();
  nodeNames.forEach((n, i) => { if (n !== undefined && !index.has(n)) index.set(n, i); });
  return file.clips.map((c) => {
    const times = c.times.map((t) => Float32Array.from(t));
    const tracks: AugEngineAnimationTrack[] = [];
    for (const tr of c.tracks) {
      const node = index.get(tr.b);
      if (node === undefined) continue;
      tracks.push({ node, path: PATH[tr.p], times: times[tr.ti]!, values: Float32Array.from(tr.v), interpolation: "LINEAR" });
    }
    return { name: c.name, duration: c.duration, tracks };
  });
}

const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Node fields serialisation needs (names + rest TRS, to drop tracks that equal the rest pose). */
export interface ClipFileNode {
  name?: string;
  translation?: readonly number[];
  rotation?: readonly number[];
  scale?: readonly number[];
}

/** One clip in clip-file form (see bindClipFile). */
export function serializeClip(nodes: readonly ClipFileNode[], clip: AugEngineAnimationFromGltf, name = clip.name): ClipFile["clips"][number] {
  const times: number[][] = [];
  const timeKey = new Map<string, number>();
  const tracks: ClipFile["clips"][number]["tracks"] = [];
  for (const tr of clip.tracks) {
    const node = nodes[tr.node];
    const bone = node?.name;
    if (!bone) continue;
    const stride = tr.path === "rotation" ? 4 : 3;
    const vals = [...tr.values].map(r4);
    const constant = vals.every((v, i) => Math.abs(v - vals[i % stride]!) < 2e-4);
    if (constant) {
      const rest = tr.path === "translation" ? node.translation ?? [0, 0, 0] : tr.path === "rotation" ? node.rotation ?? [0, 0, 0, 1] : node.scale ?? [1, 1, 1];
      const same = vals.slice(0, stride).every((v, i) => Math.abs(v - rest[i]!) < 2e-4) || (stride === 4 && vals.slice(0, 4).every((v, i) => Math.abs(v + rest[i]!) < 2e-4));
      if (same) continue;
    }
    const t = constant ? [0] : [...tr.times].map(r5);
    const v = constant ? vals.slice(0, stride) : vals;
    const k = t.join(",");
    let ti = timeKey.get(k);
    if (ti === undefined) { ti = times.length; times.push(t); timeKey.set(k, ti); }
    tracks.push({ b: bone, p: tr.path === "translation" ? "t" : tr.path === "rotation" ? "r" : "s", ti, v });
  }
  return { name, duration: r5(clip.duration), times, tracks };
}
