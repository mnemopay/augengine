/**
 * Post-pass for clips retargeted (with `retargetClip`) onto rigs whose feet are NOT children of
 * the shins - e.g. Quaternius' older "CharacterArmature" / "HumanArmature" rigs, where the feet
 * hang off the root bone (they were IK targets in Blender) and the legs hang off a `Body` bone
 * beside the hips.
 *
 * `retargetClip` writes bone rotations plus a hips translation. On such a rig that leaves the feet
 * at their rest spots while the shins swing, and moves the pelvis without the legs. This pass,
 * per frame:
 *   1. moves the hips' world travel onto the legs' parent (the hips keep their rest offset), and
 *   2. translates each foot to the end of its shin, keeping the rest offset between the two.
 * Bones are found through the canonical humanoid names (works for any supported naming).
 * Opt-in: nothing calls it unless you do.
 */
import type { AugEngineAnimationFromGltf, AugEngineAnimationTrack } from "../scene/loaders/gltf.js";
import { sampleGltfAnimationTrack } from "../scene/loaders/gltf-instance.js";
import { humanoidBoneOf } from "./humanoid.js";
import type { RigNode } from "./retarget-clip.js";
import { mFromTRS, mInvert, mMul, mPos, mTransformPoint, type M, type Q, type V } from "./rig-math.js";

type Local = Map<number, { t?: V; r?: Q }>;

function restTRS(n: RigNode): { t: V; r: Q; s: V } {
  return { t: (n.translation ?? [0, 0, 0]) as V, r: (n.rotation ?? [0, 0, 0, 1]) as Q, s: (n.scale ?? [1, 1, 1]) as V };
}

function parentsOf(nodes: readonly RigNode[]): number[] {
  const p = new Array<number>(nodes.length).fill(-1);
  nodes.forEach((n, i) => (n.children ?? []).forEach((c) => { p[c] = i; }));
  return p;
}

function worldOf(nodes: readonly RigNode[], parent: readonly number[], local: Local): M[] {
  const out = new Array<M>(nodes.length);
  const visit = (i: number): M => {
    const done = out[i];
    if (done) return done;
    const rest = restTRS(nodes[i]!);
    const o = local.get(i);
    const m = mFromTRS(o?.t ?? rest.t, o?.r ?? rest.r, rest.s);
    const p = parent[i]!;
    const w = p >= 0 ? mMul(visit(p), m) : m;
    out[i] = w;
    return w;
  };
  for (let i = 0; i < nodes.length; i++) visit(i);
  return out;
}

function sampleLocal(clip: AugEngineAnimationFromGltf, t: number): Local {
  const out: Local = new Map();
  for (const tr of clip.tracks) {
    const v = sampleGltfAnimationTrack(tr, t);
    if (!v) continue;
    const cur = out.get(tr.node) ?? {};
    if (tr.path === "translation") cur.t = [v[0]!, v[1]!, v[2]!];
    else if (tr.path === "rotation") cur.r = [v[0]!, v[1]!, v[2]!, v[3]!];
    out.set(tr.node, cur);
  }
  return out;
}

export interface DetachedFeetLayout {
  hips: number;
  /** Parent of the upper legs (receives the hips travel). */
  legsParent: number;
  legs: Array<{ foot: number; footParent: number; shin: number; shinEnd: number | null }>;
}

/** Find the layout on a rig, or null when its feet are ordinary children of the shins. */
export function detachedFeetLayout(nodes: readonly RigNode[]): DetachedFeetLayout | null {
  const parent = parentsOf(nodes);
  const find = (b: string) => nodes.findIndex((n) => n.name !== undefined && humanoidBoneOf(n.name) === b);
  const hips = find("hips");
  if (hips < 0) return null;
  const legs: DetachedFeetLayout["legs"] = [];
  let legsParent = -1;
  for (const side of ["left", "right"] as const) {
    const foot = find(`${side}Foot`), shin = find(`${side}LowerLeg`), thigh = find(`${side}UpperLeg`);
    if (foot < 0 || shin < 0 || thigh < 0) return null;
    if (parent[foot] === shin) return null; // ordinary rig
    legsParent = parent[thigh]!;
    const endChild = (nodes[shin]!.children ?? []).find((c) => c !== foot);
    legs.push({ foot, footParent: parent[foot]!, shin, shinEnd: endChild ?? null });
  }
  return { hips, legsParent, legs };
}

/**
 * Apply the fix-up to one retargeted clip (see the file header). Returns a new clip; the input
 * is not modified. Returns the clip unchanged when the rig has ordinary (attached) feet.
 */
export function pinDetachedFeet(nodes: readonly RigNode[], clip: AugEngineAnimationFromGltf): AugEngineAnimationFromGltf {
  const L = detachedFeetLayout(nodes);
  if (!L) return clip;
  const parent = parentsOf(nodes);
  const restWorld = worldOf(nodes, parent, new Map());
  const anklePos = (w: M[], leg: DetachedFeetLayout["legs"][number]): V => (leg.shinEnd !== null ? mPos(w[leg.shinEnd]!) : mPos(w[leg.shin]!));
  // Rest offset from ankle to foot bone (world).
  const footOffset = L.legs.map((leg) => {
    const a = anklePos(restWorld, leg), f = mPos(restWorld[leg.foot]!);
    return [f[0] - a[0], f[1] - a[1], f[2] - a[2]] as V;
  });
  const hipsTrack = clip.tracks.find((t) => t.node === L.hips && t.path === "translation");
  const times = clip.tracks[0]?.times ?? new Float32Array([0]);
  const parentT = new Float32Array(times.length * 3);
  const footT = L.legs.map(() => new Float32Array(times.length * 3));
  const hipsRestT = restTRS(nodes[L.hips]!).t;
  const lp = L.legsParent;
  const lpParent = parent[lp]!;
  for (let f = 0; f < times.length; f++) {
    const local = sampleLocal(clip, times[f]!);
    const w0 = worldOf(nodes, parent, local);
    const l1: Local = new Map(local);
    let w1 = w0;
    if (hipsTrack && parent[L.hips] === lp) {
      // Where the retarget put the hips; the legs' parent goes there instead (hips keep their rest offset).
      const hipsWorld = mPos(w0[L.hips]!);
      l1.set(L.hips, { ...(local.get(L.hips) ?? {}), t: hipsRestT });
      const wTmp = worldOf(nodes, parent, l1);
      const hipsAtRestOffset = mPos(wTmp[L.hips]!);
      const lpWorld = mPos(wTmp[lp]!);
      const want: V = [lpWorld[0] + hipsWorld[0] - hipsAtRestOffset[0], lpWorld[1] + hipsWorld[1] - hipsAtRestOffset[1], lpWorld[2] + hipsWorld[2] - hipsAtRestOffset[2]];
      const lt = lpParent >= 0 ? mTransformPoint(mInvert(wTmp[lpParent]!), want) : want;
      l1.set(lp, { ...(local.get(lp) ?? {}), t: lt });
      parentT.set(lt, f * 3);
      w1 = worldOf(nodes, parent, l1);
    } else {
      const lt = local.get(lp)?.t ?? restTRS(nodes[lp]!).t;
      parentT.set(lt, f * 3);
    }
    L.legs.forEach((leg, k) => {
      const a = anklePos(w1, leg);
      const off = footOffset[k]!;
      const want: V = [a[0] + off[0], a[1] + off[1], a[2] + off[2]];
      footT[k]!.set(leg.footParent >= 0 ? mTransformPoint(mInvert(w1[leg.footParent]!), want) : want, f * 3);
    });
  }
  const tracks: AugEngineAnimationTrack[] = clip.tracks.filter((t) => t !== hipsTrack && !(t.path === "translation" && (t.node === lp || L.legs.some((l) => l.foot === t.node))));
  if (hipsTrack && parent[L.hips] === lp) tracks.push({ node: lp, path: "translation", times, values: parentT, interpolation: "LINEAR" });
  else if (hipsTrack) tracks.push(hipsTrack);
  L.legs.forEach((leg, k) => tracks.push({ node: leg.foot, path: "translation", times, values: footT[k]!, interpolation: "LINEAR" }));
  return { ...clip, tracks };
}
