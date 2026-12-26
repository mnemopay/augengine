/**
 * Asset intake checks and clip tools for delivered characters and mocap - the engine half of the
 * "drop a professional character in" pipeline (the brawler's scripts/pro/intake.ts drives it; the
 * owner's freelancer spec is examples/brawler/ART-SPEC.md, whose numbers are these).
 *
 *  - `checkCharacter`: budgets (triangles, bones, influences, materials, textures), the humanoid
 *    bones the animation system needs, scale (metres, feet on the ground), facing (+Z), rest pose
 *    (T or A), skin weights (normalised, nothing unweighted).
 *  - `checkClips`: the required animation list covered or not, frame rates, loops that close,
 *    root motion present or not.
 *  - `contactTime` / `retimeContact` / `trimClip`: find when a strike lands (the striking hand or
 *    foot at its furthest from the chest) and move that moment to the time the game's tables use.
 *
 * All checks return plain records (id, level, ok, message, value) so a report is just JSON.
 */
import type { AugEngineAnimationFromGltf, AugEngineAnimationTrack, LoadedGlb } from "../scene/loaders/gltf.js";
import { sampleGltfAnimationTrack } from "../scene/loaders/gltf-instance.js";
import { missingHumanoidBones, resolveHumanoidRig, type HumanoidBone } from "./humanoid.js";
import { skinSkeleton } from "./proportions.js";
import { poseWorldMatrices } from "./deform-check.js";

export interface IntakeBudget {
  /** Triangles of the full-detail (LOD0) mesh. */
  tris: number;
  /** Triangles of LOD1 (about 40 % of LOD0). */
  lod1Tris: number;
  /** Skin joints. */
  bones: number;
  /** Joint influences per vertex (the engine skins with 4). */
  influences: number;
  /** Largest texture side (px). */
  texture: number;
  /** Materials (texture sets) on the body; hair cards may add one cut-out set. */
  materials: number;
  /** Standing height range (m). */
  height: readonly [number, number];
}

/** Hero characters (the four fighters, a boss) on an iPhone: see ART-SPEC.md "Budgets". */
export const HERO_BUDGET: IntakeBudget = { tris: 40_000, lod1Tris: 16_000, bones: 100, influences: 4, texture: 2048, materials: 2, height: [1.4, 2.5] };
/** Crowd characters (the Tollmen, bystanders). */
export const CROWD_BUDGET: IntakeBudget = { tris: 15_000, lod1Tris: 6_000, bones: 70, influences: 4, texture: 1024, materials: 1, height: [1.4, 2.4] };

export type CheckLevel = "error" | "warn" | "info";
export interface IntakeCheck { id: string; level: CheckLevel; ok: boolean; message: string; value?: unknown }

export interface CharacterFacts {
  tris: number;
  vertices: number;
  materials: number;
  bones: number;
  maxInfluences: number;
  unweighted: number;
  badWeightSums: number;
  height: number;
  minY: number;
  /** Unit forward of the rig in its bind pose (from the legs / arms), glTF axes. */
  forward: [number, number, number];
  /** Upper-arm angle below horizontal in the bind pose (deg): ~0 T-pose, ~35-50 A-pose. */
  armAngle: number | null;
  humanoid: Partial<Record<HumanoidBone, string>>;
}

/** Bones the animation system needs (retargeting, IK contacts, ragdolls). */
export const RECOMMENDED_BONES: readonly HumanoidBone[] = [
  "hips", "spine", "chest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
  "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
];

/** Facts about a loaded skinned character (glTF axes: +Y up, metres). */
export function characterFacts(loaded: LoadedGlb): CharacterFacts {
  let tris = 0, vertices = 0, maxInf = 0, unweighted = 0, badSums = 0, minY = Infinity, maxY = -Infinity;
  const root = loaded.parsed.root as { meshes?: Array<{ primitives: Array<{ material?: number }> }> };
  const mats = new Set<number | undefined>();
  for (const p of loaded.primitives) {
    const m = p.mesh;
    tris += m.indexCount / 3;
    vertices += m.vertexCount;
    mats.add(root.meshes?.[p.meshIndex]?.primitives[p.meshPrimitiveIndex]?.material);
    for (let i = 0; i < m.vertexCount; i++) {
      const y = m.vertices[i * m.vertexStride + 1]!;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (!m.weights) continue;
      let n = 0, sum = 0;
      for (let k = 0; k < 4; k++) { const w = m.weights[i * 4 + k]!; if (w > 1e-4) n++; sum += w; }
      if (n > maxInf) maxInf = n;
      if (sum < 1e-4) unweighted++;
      else if (Math.abs(sum - 1) > 0.01) badSums++;
    }
  }
  const sk = loaded.skins[0] ? skinSkeleton(loaded) : null;
  const humanoid: Partial<Record<HumanoidBone, string>> = {};
  let forward: [number, number, number] = [0, 0, 1];
  let armAngle: number | null = null;
  if (sk) {
    const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
    for (const [j, b] of roles) humanoid[b] = sk.names[j]!;
    const pos = (b: HumanoidBone): [number, number, number] | null => {
      const j = [...roles.entries()].find(([, r]) => r === b)?.[0];
      return j === undefined ? null : [sk.positions[j * 3]!, sk.positions[j * 3 + 1]!, sk.positions[j * 3 + 2]!];
    };
    const lL = pos("leftUpperLeg") ?? pos("leftUpperArm"), rL = pos("rightUpperLeg") ?? pos("rightUpperArm");
    if (lL && rL) {
      // The character's left, flattened; forward = left x up (a character facing +Z has its left at +X).
      const lx = lL[0] - rL[0], lz = lL[2] - rL[2], l = Math.hypot(lx, lz) || 1;
      forward = [-lz / l, 0, lx / l];
    }
    const ua = pos("leftUpperArm"), la = pos("leftLowerArm");
    if (ua && la) {
      const dx = la[0] - ua[0], dy = la[1] - ua[1], dz = la[2] - ua[2];
      armAngle = (Math.atan2(-dy, Math.hypot(dx, dz)) * 180) / Math.PI;
    }
  }
  return {
    tris, vertices, materials: mats.size, bones: loaded.skins[0]?.joints.length ?? 0, maxInfluences: maxInf, unweighted, badWeightSums: badSums,
    height: Number.isFinite(maxY - minY) ? maxY - minY : 0, minY: Number.isFinite(minY) ? minY : 0, forward, armAngle, humanoid,
  };
}

/** Every check of a delivered character against a budget (+ optional texture sizes in px from the converter). */
export function checkCharacter(loaded: LoadedGlb, budget: IntakeBudget, extra: { textures?: Record<string, [number, number]>; lod1Tris?: number } = {}): { facts: CharacterFacts; checks: IntakeCheck[] } {
  const f = characterFacts(loaded);
  const checks: IntakeCheck[] = [];
  const add = (id: string, level: CheckLevel, ok: boolean, message: string, value?: unknown) => checks.push({ id, level, ok, message, ...(value !== undefined ? { value } : {}) });
  add("skin", "error", !!loaded.skins[0], loaded.skins[0] ? "skinned to a skeleton" : "no skin: the mesh is not bound to a skeleton");
  add("tris", "error", f.tris <= budget.tris, `${Math.round(f.tris)} triangles (budget ${budget.tris})`, f.tris);
  if (extra.lod1Tris !== undefined) add("lod1", "warn", extra.lod1Tris <= budget.lod1Tris, `LOD1 ${Math.round(extra.lod1Tris)} triangles (budget ${budget.lod1Tris})`, extra.lod1Tris);
  add("materials", "error", f.materials <= budget.materials, `${f.materials} material(s) after packing (budget ${budget.materials}: body atlas + optional hair cards)`, f.materials);
  add("bones", "error", f.bones <= budget.bones, `${f.bones} skin joints (budget ${budget.bones})`, f.bones);
  add("influences", "error", f.maxInfluences <= budget.influences, `at most ${f.maxInfluences} joint influences per vertex (engine skins with ${budget.influences})`, f.maxInfluences);
  add("unweighted", "error", f.unweighted === 0, f.unweighted ? `${f.unweighted} vertices have no skin weight (they would stay behind when the body moves)` : "every vertex is weighted", f.unweighted);
  add("weightSums", "warn", f.badWeightSums === 0, f.badWeightSums ? `${f.badWeightSums} vertices' weights do not add up to 1 (normalise them)` : "weights normalised", f.badWeightSums);
  const missing = missingHumanoidBones(Object.values(f.humanoid) as string[]);
  add("requiredBones", "error", missing.length === 0, missing.length ? `missing humanoid bones: ${missing.join(", ")}` : "all required humanoid bones found", missing);
  const recMissing = RECOMMENDED_BONES.filter((b) => !f.humanoid[b]);
  add("recommendedBones", "warn", recMissing.length === 0, recMissing.length ? `missing recommended bones: ${recMissing.join(", ")}` : "all recommended humanoid bones found", recMissing);
  add("height", "error", f.height >= budget.height[0] && f.height <= budget.height[1], `standing height ${f.height.toFixed(3)} m (expected ${budget.height[0]}-${budget.height[1]} m: is the file in metres?)`, f.height);
  add("ground", "warn", Math.abs(f.minY) <= 0.03, `lowest point at y = ${f.minY.toFixed(3)} m (feet should be on y = 0)`, f.minY);
  const fwdOk = f.forward[2] > 0.9;
  add("facing", "error", fwdOk, fwdOk ? "faces +Z (glTF forward)" : `faces (${f.forward.map((v) => v.toFixed(2)).join(", ")}), expected +Z`, f.forward);
  if (f.armAngle !== null) add("restPose", "info", f.armAngle < 55, `rest pose: upper arms ${f.armAngle.toFixed(0)} deg below horizontal (${f.armAngle < 12 ? "T-pose" : f.armAngle < 55 ? "A-pose" : "arms down - retargeting still works, but T/A is the standard"})`, f.armAngle);
  for (const [name, [w, h]] of Object.entries(extra.textures ?? {})) {
    add(`texture:${name}`, "warn", Math.max(w, h) <= budget.texture && isPow2(w) && isPow2(h), `${name} ${w}x${h} (budget ${budget.texture}, power of two)`, [w, h]);
  }
  return { facts: f, checks };
}

const isPow2 = (n: number) => n > 0 && (n & (n - 1)) === 0;

/** A clip the game asks for: its spec name, whether it loops, and how much the game needs it. */
export interface ClipSpec { name: string; loop: boolean; need: "required" | "wanted" | "optional"; group: string; note: string }

/**
 * The fighter animation list (ART-SPEC.md "Animation list"). Names are the delivery names; the
 * game maps them to its roles. "required" = the game cannot show the fighter without it.
 */
export const FIGHTER_CLIPS: readonly ClipSpec[] = [
  { name: "idle_guard", loop: true, need: "required", group: "locomotion", note: "fighting stance, 2-4 s loop" },
  { name: "idle_relaxed", loop: true, need: "wanted", group: "locomotion", note: "out of combat (district)" },
  { name: "walk_fwd", loop: true, need: "required", group: "locomotion", note: "guard up, about 1.3 m/s" },
  { name: "walk_back", loop: true, need: "required", group: "locomotion", note: "" },
  { name: "walk_left", loop: true, need: "required", group: "locomotion", note: "strafe" },
  { name: "walk_right", loop: true, need: "required", group: "locomotion", note: "strafe" },
  { name: "run_fwd", loop: true, need: "required", group: "locomotion", note: "about 3.6 m/s" },
  { name: "dodge_back", loop: false, need: "required", group: "defence", note: "" },
  { name: "dodge_left", loop: false, need: "wanted", group: "defence", note: "" },
  { name: "dodge_right", loop: false, need: "wanted", group: "defence", note: "" },
  { name: "slip_left", loop: false, need: "wanted", group: "defence", note: "boxer" },
  { name: "slip_right", loop: false, need: "wanted", group: "defence", note: "boxer" },
  { name: "block", loop: false, need: "required", group: "defence", note: "guard absorbing a blow" },
  { name: "strike_light_1", loop: false, need: "required", group: "strikes", note: "string opener (jab / palm / oi-zuki)" },
  { name: "strike_light_2", loop: false, need: "required", group: "strikes", note: "" },
  { name: "strike_light_3", loop: false, need: "required", group: "strikes", note: "" },
  { name: "strike_light_4", loop: false, need: "required", group: "strikes", note: "string ender (knockdown)" },
  { name: "strike_heavy", loop: false, need: "required", group: "heavies", note: "guard break" },
  { name: "strike_heavy_alt", loop: false, need: "wanted", group: "heavies", note: "branch heavies" },
  { name: "counter", loop: false, need: "required", group: "counters", note: "catch + strike, 0.45 s" },
  { name: "counter_victim", loop: false, need: "wanted", group: "counters", note: "the countered side" },
  { name: "grab_reach", loop: false, need: "required", group: "grapples", note: "" },
  { name: "grab_hold", loop: true, need: "required", group: "grapples", note: "holding someone" },
  { name: "held", loop: true, need: "required", group: "grapples", note: "being held" },
  { name: "hold_strike", loop: false, need: "required", group: "grapples", note: "knee / short punch in a hold" },
  { name: "throw", loop: false, need: "required", group: "grapples", note: "thrower" },
  { name: "thrown", loop: false, need: "required", group: "grapples", note: "the thrown side (paired with throw)" },
  { name: "slam_wall", loop: false, need: "required", group: "grapples", note: "environmental finisher, thrower" },
  { name: "slammed_wall", loop: false, need: "required", group: "grapples", note: "the slammed side" },
  { name: "escape_grab", loop: false, need: "wanted", group: "grapples", note: "breaking free" },
  { name: "hit_front_light", loop: false, need: "required", group: "hit reactions", note: "head snap" },
  { name: "hit_front_heavy", loop: false, need: "required", group: "hit reactions", note: "" },
  { name: "hit_body_light", loop: false, need: "required", group: "hit reactions", note: "" },
  { name: "hit_body_heavy", loop: false, need: "wanted", group: "hit reactions", note: "" },
  { name: "hit_left_light", loop: false, need: "wanted", group: "hit reactions", note: "struck on the left side" },
  { name: "hit_left_heavy", loop: false, need: "wanted", group: "hit reactions", note: "" },
  { name: "hit_right_light", loop: false, need: "wanted", group: "hit reactions", note: "" },
  { name: "hit_right_heavy", loop: false, need: "wanted", group: "hit reactions", note: "" },
  { name: "hit_back_light", loop: false, need: "wanted", group: "hit reactions", note: "struck from behind" },
  { name: "hit_back_heavy", loop: false, need: "wanted", group: "hit reactions", note: "" },
  { name: "stagger", loop: false, need: "required", group: "hit reactions", note: "0.6 s" },
  { name: "guard_break", loop: false, need: "wanted", group: "hit reactions", note: "" },
  { name: "knockdown_back", loop: false, need: "required", group: "knockdowns", note: "fall onto the back" },
  { name: "knockdown_front", loop: false, need: "wanted", group: "knockdowns", note: "fall onto the front" },
  { name: "knockdown_side", loop: false, need: "optional", group: "knockdowns", note: "" },
  { name: "getup_back", loop: false, need: "required", group: "knockdowns", note: "from lying on the back" },
  { name: "getup_front", loop: false, need: "wanted", group: "knockdowns", note: "" },
  { name: "ground_strike", loop: false, need: "wanted", group: "ground", note: "stomp / ground punch" },
  { name: "weapon_swing_1", loop: false, need: "wanted", group: "weapons", note: "pipe / plank forehand" },
  { name: "weapon_swing_2", loop: false, need: "wanted", group: "weapons", note: "backhand" },
  { name: "weapon_overhead", loop: false, need: "wanted", group: "weapons", note: "" },
  { name: "pickup", loop: false, need: "wanted", group: "weapons", note: "pick a weapon off the floor" },
  { name: "taunt_1", loop: false, need: "optional", group: "presentation", note: "" },
  { name: "intro", loop: false, need: "wanted", group: "presentation", note: "fight intro, 2-3 s, ends in idle_guard" },
  { name: "victory", loop: false, need: "wanted", group: "presentation", note: "2-3 s, ends on a hold" },
];

export interface ClipFacts { name: string; duration: number; fps: number; frames: number; rootTravel: number; loopError: number | null }

/** Rotation tracks' mean angular difference (degrees) between the first and last key. */
function loopError(clip: AugEngineAnimationFromGltf): number {
  let sum = 0, n = 0;
  for (const tr of clip.tracks) {
    if (tr.path !== "rotation" || tr.values.length < 8) continue;
    const a = tr.values.subarray(0, 4), b = tr.values.subarray(tr.values.length - 4);
    const d = Math.min(1, Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!));
    sum += (2 * Math.acos(d) * 180) / Math.PI;
    n++;
  }
  return n ? sum / n : 0;
}

/** Facts per clip: duration, key rate, horizontal root (first translation track) travel, loop closure. */
export function clipFacts(clip: AugEngineAnimationFromGltf, loop: boolean): ClipFacts {
  const longest = clip.tracks.reduce<AugEngineAnimationTrack | null>((m, t) => (!m || t.times.length > m.times.length ? t : m), null);
  const frames = longest?.times.length ?? 0;
  const fps = frames > 1 && clip.duration > 0 ? (frames - 1) / clip.duration : 0;
  const tt = clip.tracks.find((t) => t.path === "translation");
  let travel = 0;
  if (tt && tt.values.length >= 6) {
    const e = tt.values.length - 3;
    travel = Math.hypot(tt.values[e]! - tt.values[0]!, tt.values[e + 2]! - tt.values[2]!);
  }
  return { name: clip.name, duration: clip.duration, fps, frames, rootTravel: travel, loopError: loop ? loopError(clip) : null };
}

/** The animation list vs what was delivered: per spec clip present / missing, loop closure, frame rate. */
export function checkClips(clips: readonly AugEngineAnimationFromGltf[], spec: readonly ClipSpec[] = FIGHTER_CLIPS): { checks: IntakeCheck[]; facts: ClipFacts[]; coverage: Record<"required" | "wanted" | "optional", { have: number; of: number }> } {
  const byName = new Map(clips.map((c) => [c.name, c]));
  const checks: IntakeCheck[] = [];
  const facts: ClipFacts[] = [];
  const coverage = { required: { have: 0, of: 0 }, wanted: { have: 0, of: 0 }, optional: { have: 0, of: 0 } };
  for (const s of spec) {
    coverage[s.need].of++;
    const c = byName.get(s.name);
    if (!c) {
      checks.push({ id: `clip:${s.name}`, level: s.need === "required" ? "error" : s.need === "wanted" ? "warn" : "info", ok: false, message: `${s.name} missing (${s.need}; ${s.group}${s.note ? `: ${s.note}` : ""})` });
      continue;
    }
    coverage[s.need].have++;
    const f = clipFacts(c, s.loop);
    facts.push(f);
    const loopOk = !s.loop || (f.loopError ?? 0) < 4;
    checks.push({ id: `clip:${s.name}`, level: loopOk ? "info" : "warn", ok: loopOk, message: `${s.name}: ${f.duration.toFixed(2)} s at ${f.fps.toFixed(0)} keys/s${s.loop ? `, loop closes within ${f.loopError!.toFixed(1)} deg` : ""}${f.rootTravel > 0.05 ? `, root travels ${f.rootTravel.toFixed(2)} m` : ""}`, value: f });
  }
  for (const c of clips) if (!spec.some((s) => s.name === c.name)) facts.push(clipFacts(c, false));
  return { checks, facts, coverage };
}

// -- clip tools ----------------------------------------------------------------------------------

/** Cut [from, to] seconds out of a clip (keys resampled at the cut points), starting at 0. */
export function trimClip(clip: AugEngineAnimationFromGltf, from: number, to: number, name = clip.name): AugEngineAnimationFromGltf {
  const a = Math.max(0, from), b = Math.min(clip.duration, to);
  if (!(b > a)) throw new Error(`trimClip: empty range ${from}-${to} of ${clip.duration}`);
  const tracks = clip.tracks.map((tr) => {
    const inner = Array.from(tr.times).filter((t) => t > a + 1e-6 && t < b - 1e-6);
    const ts = [a, ...inner, b];
    const stride = tr.path === "rotation" ? 4 : 3;
    const values = new Float32Array(ts.length * stride);
    ts.forEach((t, i) => { const v = sampleGltfAnimationTrack(tr, t); if (v) values.set(v as ArrayLike<number>, i * stride); });
    return { ...tr, times: Float32Array.from(ts.map((t) => t - a)), values };
  });
  return { name, duration: b - a, tracks };
}

/**
 * Move a clip's contact moment from `measured` to `target` seconds by a piecewise-linear time
 * warp (before contact squeezed / stretched to fit, after contact shifted), so a delivered strike
 * lands when the game's timing table says. Duration changes by (target - measured).
 */
export function retimeContact(clip: AugEngineAnimationFromGltf, measured: number, target: number, name = clip.name): AugEngineAnimationFromGltf {
  if (!(measured > 0) || !(target > 0) || measured >= clip.duration) throw new Error("retimeContact: contact must be inside the clip");
  const k = target / measured;
  const warp = (t: number) => (t <= measured ? t * k : target + (t - measured));
  const tracks = clip.tracks.map((tr) => ({ ...tr, times: Float32Array.from(tr.times, warp) }));
  return { name, duration: warp(clip.duration), tracks };
}

/**
 * When a strike lands: the time the effector joint (e.g. "leftHand") is furthest from the chest,
 * sampled at `fps`. Works on any rig the humanoid resolver reads. Returns null when the bones are
 * missing.
 */
export function contactTime(loaded: Pick<LoadedGlb, "parsed" | "skins">, clip: AugEngineAnimationFromGltf, effector: HumanoidBone, fps = 120): { time: number; reach: number } | null {
  const sk = skinSkeleton(loaded);
  const roles = resolveHumanoidRig(sk.names.map((name, i) => ({ name, parent: sk.parent[i]! })));
  const jointOf = (b: HumanoidBone) => [...roles.entries()].find(([, r]) => r === b)?.[0];
  const e = jointOf(effector), c = jointOf("chest") ?? jointOf("spine");
  if (e === undefined || c === undefined) return null;
  const skin = loaded.skins[0]!;
  const en = skin.joints[e]!, cn = skin.joints[c]!;
  let best = { time: 0, reach: -1 };
  const n = Math.max(2, Math.round(clip.duration * fps) + 1);
  for (let i = 0; i < n; i++) {
    const t = (clip.duration * i) / (n - 1);
    const w = poseWorldMatrices(loaded, clip, t);
    const E = w[en]!, C = w[cn]!;
    const d = Math.hypot(E[12]! - C[12]!, E[13]! - C[13]!, E[14]! - C[14]!);
    if (d > best.reach) best = { time: t, reach: d };
  }
  return best;
}
