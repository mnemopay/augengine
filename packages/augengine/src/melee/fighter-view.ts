/**
 * MeleeFighterView: one skinned character on screen, driven by a MeleeSim actor. The sim decides;
 * this only shows. Per frame, in three passes over all fighters:
 *
 *   animate(actor, dt)   sim state -> animation state; strikes, counters, throws and slams are
 *                        clip-timed by the snappy remap (time-remap.ts) from the SIM's clock, so a
 *                        fist arrives exactly when the hit-stop fires and freezes with it
 *   solve(ctx)           procedural layer on the pose: guard hands, strike-contact assist (the
 *                        fist / foot is pulled onto the target's head or body at impact), paired
 *                        contacts for grabs / clinch knees / throws / slams / counters / ground moves,
 *                        lean springs, physics-timed falls with a landing bounce
 *   commit()             write the pose and the root transform to the scene
 *
 * What a game provides is data: which clip plays each role (`AnimSet`), the contact time of each
 * strike clip, a guard and throw style, attachments (weapons, arm bands). Everything rig-specific
 * goes through canonical humanoid bones.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";
import type { AugEngineAnimationFromGltf, LoadedGlb } from "../scene/loaders/gltf.js";
import { AnimGraph, createAnimRig, type AnimGraphSpec, type StateSpec } from "../gameplay/anim-graph.js";
import { PoseSolver, qaxis, qmul, type Q4, type RootXform } from "../characters/pose-solver.js";
import { buildCharacterInstance, type CharacterInstance } from "../characters/merged-character.js";
import { SpringChain, quatYTo } from "../characters/spring-chain.js";
import { bell, bendToward, bodyBones, bodyPoint, envelope, reachFoot, reachHand, type BodyBones } from "./paired.js";
import { HitReactor, LeanSpring, Topple, classifyHit, fallCurve } from "./reactions.js";
import { Shiver } from "./impact.js";
import { StanceLayer, type StanceStyle } from "./stance.js";
import { HumanoidRagdoll, blendPose, type RagdollPool } from "./ragdoll-ko.js";
import { SNAPPY, profileFor, remapStrikeTime, strikeTurn, type RemapProfile } from "./time-remap.js";
import type { Actor } from "./sim.js";
import type { AttackDef, FighterDef } from "./rules.js";
import type { HeroShading } from "../runtime/live/webgpu/hero-shading.js";

/** Which clip plays each role. Clip names as in the clip set the graph is built from. */
export interface AnimSet {
  idle: string;
  /** Fighting stance idle (player). */
  guard: string;
  walk: string;
  run: string;
  /** Ground speed (m/s at the character's scale) implied by walk / run at rate 1. */
  walkSpeed: number;
  runSpeed: number;
  strafeL: string;
  strafeR: string;
  back: string;
  hitHead: string;
  hitBody: string;
  stagger: string;
  block: string;
  /** A fall from standing to lying (knockdowns, KOs). */
  fall: string;
  /** Lying -> standing. `getupFrom`: fraction of the clip to start from (skip the lying still). */
  getup: string;
  getupFrom: number;
  /** Airborne pose of a thrown body. */
  flung: string;
  dodge: Record<"roll" | "slip" | "step", { clip: string; from: number; to: number }>;
  reach: string;
  /** Holding someone (frozen at `holdAt`). */
  hold: string;
  holdAt: number;
  /** Being held (frozen at `grabbedAt`). */
  grabbed: string;
  grabbedAt: number;
  pickup: string;
  knee: string;
  kneeImpact: number;
  throw: string;
  throwRelease: number;
  slam: string;
  slamImpact: number;
  whiff: string;
}

export interface GuardStyle {
  /** Fists in front of the face (m forward of the head), height below the head top (m), half-width (m). */
  forward: number;
  drop: number;
  width: number;
  /** The lead hand is further forward by this much (m); "L" or "R" leads. */
  lead: "L" | "R";
  leadReach: number;
  weight: number;
}

export interface MeleeViewOptions {
  id: string;
  /** Mesh key root (the merged character mesh is uploaded at `gltf:<url>#0`). */
  url: string;
  loaded: LoadedGlb;
  clips: readonly AugEngineAnimationFromGltf[];
  anims: AnimSet;
  /** Contact time (s) of each strike clip at rate 1. */
  impacts: Readonly<Record<string, number>>;
  /** Uniform scale of the model (metres per model unit) and the build (width, height, depth). */
  scale: number;
  build: readonly [number, number, number];
  /** The playable fighter's data (for its counter / knee / throw / finisher timings), if this is the player. */
  fighter?: FighterDef;
  guard?: GuardStyle | null;
  /** Throw choreography: "toss" (overhead push), "hip" (hip throw), "suplex" (backward arch). */
  throwStyle?: "toss" | "hip" | "suplex";
  /** Clinch: knees are thrown with both hands behind the victim's neck. */
  clinch?: boolean;
  /**
   * Opt-in presence (phase 4; all default off = the phase-3 view):
   *  rim / rimColor   material rim light on the body and attachments (renderer `rim`, `rimColor`)
   *  stance           procedural stance + idle layer (melee/stance.ts) while standing free
   *  impactPose       hit polish: victim shiver + pain-pose blend during the freeze, attacker creep,
   *                   directional twist, striking hand enlarged ~1.2x on contact, smear stretch
   */
  rim?: number;
  rimColor?: readonly [number, number, number];
  stance?: StanceStyle;
  impactPose?: boolean;
  /**
   * Opt-in ragdoll knock-outs (phase 5; off = the physics-timed authored falls). An enemy that is
   * knocked out, thrown, or knocked down at `launchSpeed` m/s or more (default 3.2) blends from the
   * pose on screen into an engine ragdoll that keeps the blow's momentum, collides with the
   * ground and the pool's arena boxes, settles and sleeps, and (if it was not a KO) blends back
   * into the get-up clip. `pool` caps how many simulate at once; over the cap the authored fall plays.
   */
  ragdoll?: { pool: RagdollPool; launchSpeed?: number; height?: number };
  /**
   * Opt-in render style for the body (phase 5): the renderer's signboard `paint` (strength 0-1) on
   * the body and its attachments / tails, and an `ink` outline hull on the body (width per metre of
   * camera distance, `inkColor`, clamped to [inkMin, inkMax] m). Material fields only, so it works
   * the same on any mesh the renderer draws (merged vertex-coloured or textured characters).
   */
  surface?: { paint?: number; ink?: number; inkColor?: readonly [number, number, number]; inkMin?: number; inkMax?: number };
  /**
   * Opt-in directional hit reactions (feel pass; off = the phase-5 reactions): the hit clip plays in
   * full only for blows from the front (part of it from the side, little from behind), and the
   * engine's HitReactor layers a head whip, a pelvis shove with the feet planted, a knee sag on heavy
   * blows and a forward fold for blows from behind. A knockdown falls AWAY from the blow (the root
   * turns so the authored backward fall goes the way the body was pushed; a fall from behind turns
   * the body over, a side blow drops it sideways), and turns back to the sim's facing while it gets up.
   */
  hitReact?: boolean;
  /** Opt-in character light on the body and its attachments (renderer material `fill`: a camera-side key; with it `rimColor` also tints textured bodies). */
  fill?: number;
  /**
   * Opt-in hero shading on the body (renderer material `hero`; textured bodies only - the renderer
   * ignores it on untextured ones): ORM / skin / better specular / capsule self-shadowing / hair
   * cards (runtime/live/webgpu/hero-shading.ts). rim / fill still apply, through the hero shader.
   */
  hero?: HeroShading;
  /** Opt-in dual-quaternion skinning on the body (no candy-wrapper collapse at twisting joints; SkinComponent.dualQuat). */
  dualQuat?: boolean;
}

export interface Attachment {
  /** Canonical humanoid bone. */
  bone: Parameters<PoseSolver["humanoid"]>[0];
  shape: "box" | "cylinder" | "sphere";
  color: readonly [number, number, number];
  metallic?: number;
  roughness?: number;
  /** Offset along the bone (metres from the bone head along its +Y), size in metres. */
  along: number;
  size: readonly [number, number, number];
  /** Extra rotation in bone space. */
  rotation?: Q4;
  /** Extra offset in bone space (metres: x, y along the bone, z), added to `along` (opt-in). */
  offset?: readonly [number, number, number];
  /** Shading: "unlit" for glowing bits (neon trims); default lit PBR. */
  unlit?: boolean;
  /** Emissive colour (lit PBR). */
  emissive?: readonly [number, number, number];
}

/**
 * A trailing cloth strip (belt tail, armband ribbon, head-tie tail) on a spring chain. The anchor
 * is a bone's world position plus an offset in the BODY's frame (metres: right, up, forward), so
 * it does not depend on a rig's bone axes. It swings with follow-through as the body moves.
 */
export interface TailSpec {
  bone: Parameters<PoseSolver["humanoid"]>[0];
  /** Body-frame offset from the bone (right, up, forward), metres. */
  at: readonly [number, number, number];
  segments: number;
  /** Segment length (m), strip width and thickness (m). */
  length: number;
  width: number;
  thickness?: number;
  color: readonly [number, number, number];
  /** Rest direction in the body frame (default straight down, a little back). */
  rest?: readonly [number, number, number];
  /** Keep out of a sphere around the hips (radius m), so a belt tail swings round the body. */
  avoidHips?: number;
}

/** What `solve` needs to know about the others on screen. */
export interface SolveContext {
  /** Look up another fighter's view + actor by actor id. */
  other(id: string): { view: MeleeFighterView; actor: Actor } | undefined;
}

const yawQuat = (yaw: number): Q4 => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
function wrap(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

const SEEK = (c: string) => `s:${c}`;
const LOOP = (c: string) => `c:${c}`;

/** The graph: every clip as a seekable one-shot ("s:") and a looping state ("c:"), plus locomotion. */
export function meleeGraphSpec(clipNames: readonly string[], anims: AnimSet): AnimGraphSpec {
  const states: StateSpec[] = [
    {
      name: "move",
      motion: { blend1d: { param: "speed", children: [{ clip: anims.idle, at: 0 }, { clip: anims.walk, at: anims.walkSpeed }, { clip: anims.run, at: anims.runSpeed }] }, speedParam: "rate" },
    },
    {
      name: "guardMove",
      motion: { blend1d: { param: "speed", children: [{ clip: anims.guard, at: 0 }, { clip: anims.walk, at: anims.walkSpeed }, { clip: anims.run, at: anims.runSpeed }] }, speedParam: "rate" },
    },
  ];
  for (const c of clipNames) {
    states.push({ name: SEEK(c), motion: { clip: c, speed: 0, loop: false } });
    states.push({ name: LOOP(c), motion: { clip: c } });
  }
  return { states, transitions: [], entry: "move" };
}

export class MeleeFighterView {
  readonly graph: AnimGraph;
  readonly solver: PoseSolver;
  readonly bones: BodyBones;
  readonly instance: CharacterInstance;
  readonly lean = new LeanSpring();
  readonly topple = new Topple();
  /** Lift (m) and tilt applied by a partner (being thrown). Reset every frame by the thrower. */
  liftY = 0;
  tilt: Q4 | null = null;
  visible = true;
  private key = "";
  private lastT = 0;
  private lastState = "";
  private x = 0;
  private z = 0;
  private yaw = 0;
  /** Extra body turn of the current strike (AttackDef.turn), view only. */
  private turnOff = 0;
  private sinkY = 0;
  private hitAim: "head" | "body" = "head";
  private readonly fall: (p: number) => number;
  private readonly attachIds: EntityId[] = [];
  private readonly hiddenAttach = new Set<EntityId>();
  private readonly falling = new Set(["knockdown", "ko", "defeated"]);
  /** Decaying vibration during a hit freeze (impactPose). */
  readonly shiver = new Shiver();
  private shiverXZ: [number, number] = [0, 0];
  private creep = 0;
  private frozenNow = false;
  private freezeT = 0;
  private twist = 0;
  private twistV = 0;
  private wasLanded = false;
  private landing: number | null = null;
  readonly stance: StanceLayer | null;
  private readonly tails: Array<{ spec: TailSpec; chain: SpringChain; ids: EntityId[] }> = [];
  private lastDt = 0;
  /** World point the head tracks while standing (stance layer); set by the game. */
  lookTarget: Vec3 | null = null;
  // -- ragdoll (opt-in) --
  private readonly rag: HumanoidRagdoll | null = null;
  /** "off" | blending in | simulating | blending back into the get-up clip. */
  private ragMode: "off" | "in" | "on" | "out" = "off";
  private ragT = 0;
  private ragPending: { knock: [number, number]; pop: number } | null = null;
  /** Held / thrown / slammed this frame (a partner drives the pose). */
  private pairedNow = false;
  private ragLast: Float64Array | null = null;
  private ragLastDt = 0;
  private ragSnap: { t: Float32Array; r: Float32Array } | null = null;
  private ragFrozen: { t: Float32Array; r: Float32Array } | null = null;
  private ragOutDur = 0.6;
  private getupYawOff = 0;
  private getupPos: [number, number] = [0, 0];
  private getupOff0 = { yaw: 0, x: 0, z: 0 };
  /** Model-space lying pose of the get-up clip's first frame (hips xz at the character's scale, hips -> head direction). */
  private readonly getupLie: { hips: [number, number]; axis: [number, number] } | null = null;
  /** Hardest ragdoll landing this frame (dust puffs), read by takeLanding. */
  private ragLanding = 0;
  // -- directional hit reactions (opt-in) --
  readonly reactor: HitReactor | null = null;
  /** Push direction of the last blow and seconds since it (fall direction, yaw hold). */
  private lastPush: [number, number] = [0, 0];
  private sinceHit = 99;
  /** Root turn (radians, view only) that makes a knockdown fall away from the blow; decays during the get-up. */
  private fallSpin = 0;
  private fallSpinTo = 0;

  constructor(private readonly scene: Scene, readonly opts: MeleeViewOptions, at: Vec3, yaw: number) {
    const s = opts.scale;
    this.instance = buildCharacterInstance(opts.loaded, {
      idPrefix: opts.id,
      url: opts.url,
      position: at,
      rotation: yawQuat(yaw),
      scale: [s * opts.build[0], s * opts.build[1], s * opts.build[2]],
    });
    for (const e of this.instance.entities) scene.add(e);
    this.x = at[0];
    this.z = at[2];
    this.yaw = yaw;
    const nodes = opts.loaded.parsed.root.nodes ?? [];
    const rig = createAnimRig(nodes);
    this.graph = new AnimGraph(rig, opts.clips, meleeGraphSpec(opts.clips.map((c) => c.name), opts.anims));
    this.solver = new PoseSolver(rig);
    this.bones = bodyBones(this.solver);
    // Measure the fall clip once: head height over time -> fall progress curve.
    const probe = new AnimGraph(rig, opts.clips, { states: [{ name: "f", motion: { clip: opts.anims.fall, speed: 0, loop: false } }], transitions: [] });
    const dur = probe.stateDuration("f");
    this.fall = fallCurve((t) => {
      probe.seek(t);
      probe.update(0);
      this.solver.bind(probe.pose, { x: 0, y: 0, z: 0, yaw: 0, sx: 1, sy: 1, sz: 1 });
      return this.solver.modelPos(this.bones.head)[1];
    }, dur);
    this.graph.update(0);
    this.graph.applyToScene(scene, this.instance.nodeToEntity);
    this.stance = opts.stance ? new StanceLayer(opts.stance, opts.id) : null;
    if (opts.hitReact) this.reactor = new HitReactor();
    if (opts.rim || opts.rimColor || opts.fill) this.applyRim(this.instance.meshEntityId);
    if (opts.surface) this.applySurface(this.instance.meshEntityId, true);
    if (opts.hero || opts.dualQuat) {
      const body = this.scene.get(this.instance.meshEntityId)?.components;
      const mat = body?.[Tag.Mesh]?.material;
      if (opts.hero && mat && mat.kind === "pbr") mat.hero = opts.hero;
      const skin = body?.[Tag.Skin];
      if (opts.dualQuat && skin) skin.dualQuat = true;
    }
    if (opts.ragdoll) {
      this.rag = new HumanoidRagdoll(this.solver, this.bones, opts.ragdoll.height ?? 1.8);
      // Measure how the get-up clip starts lying (model space): its hips and its hips -> head direction.
      const gp = new AnimGraph(rig, opts.clips, { states: [{ name: "g", motion: { clip: opts.anims.getup, speed: 0, loop: false } }], transitions: [] });
      gp.seek(gp.stateDuration("g") * opts.anims.getupFrom);
      gp.update(0);
      this.solver.bind(gp.pose, { x: 0, y: 0, z: 0, yaw: 0, sx: 1, sy: 1, sz: 1 });
      const h = this.solver.modelPos(this.bones.hips), hd = this.solver.modelPos(this.bones.head);
      const ax = hd[0] - h[0], az = hd[2] - h[2], l = Math.hypot(ax, az) || 1;
      this.getupLie = { hips: [h[0] * s * opts.build[0], h[2] * s * opts.build[2]], axis: [ax / l, az / l] };
      this.solver.bind(this.graph.pose, this.rootXform());
    }
  }

  /** The ragdoll state (tests, probes): off / blending in / simulating / blending out, and whether it sleeps. */
  get ragdollState(): { mode: "off" | "in" | "on" | "out"; sleeping: boolean; t: number; hips?: Vec3; head?: Vec3; hipsBone?: Vec3; headBone?: Vec3 } {
    const r = this.rag?.ragdoll;
    const st: { mode: "off" | "in" | "on" | "out"; sleeping: boolean; t: number; hips?: Vec3; head?: Vec3; hipsBone?: Vec3; headBone?: Vec3 } = { mode: this.ragMode, sleeping: !!this.rag?.sleeping, t: this.ragT };
    if (r) { st.hips = r.position(0); st.head = r.position(3); st.hipsBone = this.solver.worldPos(this.bones.hips); st.headBone = this.solver.worldPos(this.bones.head); }
    return st;
  }

  private applyRim(id: EntityId): void {
    const m = this.scene.get(id)?.components[Tag.Mesh];
    if (!m || m.material.kind !== "pbr") return;
    if (this.opts.rim) m.material.rim = this.opts.rim;
    if (this.opts.rimColor) m.material.rimColor = [...this.opts.rimColor] as Vec3;
    if (this.opts.fill) m.material.fill = this.opts.fill;
  }

  /** The signboard style on a mesh entity of this character (paint always; ink only on the body). */
  private applySurface(id: EntityId, body: boolean): void {
    const m = this.scene.get(id)?.components[Tag.Mesh];
    const f = this.opts.surface;
    if (!m || !f || m.material.kind !== "pbr") return;
    if (f.paint) m.material.paint = f.paint;
    if (body && f.ink) {
      m.material.ink = f.ink;
      if (f.inkColor) m.material.inkColor = [...f.inkColor] as Vec3;
      if (f.inkMin !== undefined) m.material.inkMin = f.inkMin;
      if (f.inkMax !== undefined) m.material.inkMax = f.inkMax;
    }
  }

  // -- attachments ------------------------------------------------------------------------

  /** Parent a small mesh (weapon, arm band, hand wraps) to a bone. Returns its entity id. */
  attach(a: Attachment, visible = true): EntityId {
    const slot = this.solver.humanoid(a.bone);
    if (slot < 0) throw new Error(`melee: no ${a.bone} to attach to`);
    const joint = this.instance.nodeToEntity.get(this.graph.rig.nodes[slot]!);
    if (!joint) throw new Error("melee: joint entity missing");
    // Bone-space units: the bone's model scale x the character scale (non-uniform build ignored).
    this.solver.bind(this.graph.pose, this.rootXform());
    const u = 1 / (this.solver.modelScale(slot) * this.opts.scale);
    const id = `${this.opts.id}_att_${this.attachIds.length}` as EntityId;
    this.scene.add({
      id,
      name: `${a.bone} attachment`,
      components: {
        [Tag.Transform]: { position: a.offset ? [a.offset[0] * u, (a.along + a.offset[1]) * u, a.offset[2] * u] : [0, a.along * u, 0], rotation: a.rotation ?? [0, 0, 0, 1], scale: [a.size[0] * u, a.size[1] * u, a.size[2] * u], parent: joint },
        [Tag.Mesh]: { geometry: { kind: "primitive", shape: a.shape }, material: a.unlit ? { kind: "unlit", color: [...a.color] as [number, number, number] } : { kind: "pbr", baseColor: [...a.color] as [number, number, number], metallic: a.metallic ?? 0, roughness: a.roughness ?? 0.7, ...(a.emissive ? { emissive: [...a.emissive] as [number, number, number] } : {}) }, visible },
      },
    });
    this.attachIds.push(id);
    if (!visible) this.hiddenAttach.add(id);
    if (this.opts.rim || this.opts.rimColor || this.opts.fill) this.applyRim(id);
    if (this.opts.surface) this.applySurface(id, false);
    return id;
  }

  /** Add a trailing strip (see TailSpec). Returns its segment entity ids. */
  addTail(spec: TailSpec): EntityId[] {
    const ids: EntityId[] = [];
    const n = this.tails.length;
    for (let i = 0; i < spec.segments; i++) {
      const id = `${this.opts.id}_tail_${n}_${i}` as EntityId;
      ids.push(id);
      this.scene.add({ id, name: id, components: {
        [Tag.Transform]: { position: [this.x, 1, this.z], rotation: [0, 0, 0, 1], scale: [spec.width, spec.length, spec.thickness ?? 0.012], parent: null },
        [Tag.Mesh]: { geometry: { kind: "primitive", shape: "box" }, material: { kind: "pbr", baseColor: [...spec.color] as [number, number, number], metallic: 0, roughness: 0.8, ...(this.opts.rim ? { rim: this.opts.rim } : {}), ...(this.opts.rimColor ? { rimColor: [...this.opts.rimColor] as Vec3 } : {}), ...(this.opts.fill ? { fill: this.opts.fill } : {}), ...(this.opts.surface?.paint ? { paint: this.opts.surface.paint } : {}) }, visible: this.visible },
      } });
    }
    const a = this.tailAnchor(spec);
    this.tails.push({ spec, chain: new SpringChain({ segments: spec.segments, length: spec.length, damping: 0.86, stiffness: 0.03 }, a, this.tailRest(spec)), ids });
    return ids;
  }

  private tailAnchor(spec: TailSpec): [number, number, number] {
    const slot = this.solver.humanoid(spec.bone);
    const p = slot >= 0 ? this.solver.worldPos(slot) : [this.x, 1, this.z];
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), rx = -Math.cos(this.yaw), rz = Math.sin(this.yaw);
    return [p[0]! + rx * spec.at[0] + fx * spec.at[2], p[1]! + spec.at[1], p[2]! + rz * spec.at[0] + fz * spec.at[2]];
  }

  private tailRest(spec: TailSpec): [number, number, number] {
    const r = spec.rest ?? [0, -1, -0.25];
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), rx = -Math.cos(this.yaw), rz = Math.sin(this.yaw);
    const v: [number, number, number] = [rx * r[0] + fx * r[2], r[1], rz * r[0] + fz * r[2]];
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  private updateTails(): void {
    if (this.tails.length === 0) return;
    const hip = this.solver.worldPos(this.bones.hips);
    for (const t of this.tails) {
      t.chain.step(this.lastDt, this.tailAnchor(t.spec), this.tailRest(t.spec), t.spec.avoidHips ? { c: [hip[0], hip[1], hip[2]], r: t.spec.avoidHips } : undefined);
      for (let i = 0; i < t.ids.length; i++) {
        const sg = t.chain.segment(i);
        this.scene.setLocalTransform(t.ids[i]!, sg.mid, quatYTo(sg.dir), [t.spec.width, sg.len, t.spec.thickness ?? 0.012]);
      }
    }
  }

  showAttachment(id: EntityId, on: boolean): void {
    const m = this.scene.get(id)?.components[Tag.Mesh];
    if (m) m.visible = on && this.visible;
    if (on) this.hiddenAttach.delete(id); else this.hiddenAttach.add(id);
  }

  setVisible(v: boolean): void {
    if (v === this.visible) return;
    this.visible = v;
    const m = this.scene.get(this.instance.meshEntityId)?.components[Tag.Mesh];
    if (m) m.visible = v;
    for (const id of this.attachIds) {
      const am = this.scene.get(id)?.components[Tag.Mesh];
      if (am) am.visible = v && !this.hiddenAttach.has(id);
    }
    for (const t of this.tails) for (const id of t.ids) { const m = this.scene.get(id)?.components[Tag.Mesh]; if (m) m.visible = v; }
  }

  // -- events from the sim ----------------------------------------------------------------

  /** A blow landed on this fighter (from a sim "hit" event). Strength ~ camera shake 0..1. */
  onHit(dirX: number, dirZ: number, strength: number, aim: "head" | "body" | "legs" | undefined, freeze = 0): void {
    this.hitAim = aim === "body" || aim === "legs" ? "body" : "head";
    // A blow on a body lying in the ragdoll (a stomp, a ground punch): push it, waking it if the budget allows.
    if (this.rag?.active && (this.ragMode === "on" || this.ragMode === "in") && this.opts.ragdoll) {
      if (!this.rag.sleeping || this.opts.ragdoll.pool.request(this.opts.id)) {
        this.ragFrozen = null;
        this.rag.impulse(this.point("hips", 0), [dirX * 0.6, -1, dirZ * 0.6], 1.2 + strength * 3);
      }
      return;
    }
    // Exaggerated on purpose: the upper body snaps along the blow.
    this.lean.kick(dirX, dirZ, 5 + strength * 14);
    if (this.reactor) {
      // Where it came from and how hard: head whip, pelvis shove, knee sag, a fold from behind.
      this.reactor.kick(classifyHit(this.yaw, dirX, dirZ, strength), dirX, dirZ, this.hitAim);
      this.lastPush = [dirX, dirZ];
      this.sinceHit = 0;
    }
    if (this.opts.impactPose) {
      // The blow's sideways part twists the shoulders and head away from it (a hook turns the head).
      const side = dirX * Math.cos(this.yaw) - dirZ * Math.sin(this.yaw);
      this.twistV += side * (4 + strength * 10) * (this.hitAim === "head" ? 1 : 0.6);
      this.shiver.start(0.01 + 0.02 * Math.min(1, strength), Math.max(0.05, freeze), dirX, dirZ);
      this.freezeT = 0;
    }
  }

  /** Presentation tick in REAL time (runs through hit-stop and world pauses): shiver, attacker creep. */
  present(realDt: number, a?: Actor): void {
    if (!this.opts.impactPose) return;
    this.shiverXZ = this.shiver.update(realDt);
    const striking = !!a && (a.state === "active" || a.state === "attack" || a.state === "recover" || a.state === "counter" || a.state === "knee");
    // Attacker creep: while frozen mid-strike, keep inching forward (the moment never looks dead).
    if (this.frozenNow && striking) this.creep = Math.min(0.035, this.creep + 0.3 * realDt);
    else this.creep *= Math.exp(-14 * realDt);
    if (this.frozenNow) this.freezeT += realDt;
  }

  /** Once per landing of a fall (knockdown / KO): the landing speed, else null (dust puffs). */
  takeLanding(): number | null {
    if (this.ragLanding > 2.2) { const v = this.ragLanding; this.ragLanding = 0; return v; }
    this.ragLanding = 0;
    const v = this.landing;
    this.landing = null;
    return v;
  }

  // -- pass 1: animation --------------------------------------------------------------------

  private play(key: string, fade: number, restart = false): void {
    if (key !== this.key || restart) {
      this.graph.crossFade(key, fade);
      this.key = key;
    }
  }

  /** Sim phases of the actor's current strike, and time into it. */
  private strikeClock(a: Actor): { m: AttackDef; t: number } | null {
    const m = a.move;
    if (!m) return null;
    if (a.state === "attack") return { m, t: a.t };
    if (a.state === "windup") return { m, t: a.t };
    if (a.state === "active") return { m, t: m.startup + a.t };
    if (a.state === "recover") return { m, t: m.startup + m.active + a.t };
    return null;
  }

  private seekStrike(clip: string, t: number, phases: { startup: number; active: number; recovery: number }, profile: RemapProfile, restart: boolean, fade = 0.05): void {
    const dur = this.graph.stateDuration(SEEK(clip));
    const impact = this.opts.impacts[clip] ?? dur * 0.4;
    this.play(SEEK(clip), fade, restart);
    this.graph.seek(remapStrikeTime(t, phases, impact, dur, profile));
  }

  private seekLinear(clip: string, u: number, from = 0, to = 1, fade = 0.08, restart = false): void {
    const dur = this.graph.stateDuration(SEEK(clip));
    this.play(SEEK(clip), fade, restart);
    this.graph.seek(dur * (from + (to - from) * Math.min(1, Math.max(0, u))));
  }

  animate(a: Actor, dt: number, frozen: boolean): void {
    const A = this.opts.anims;
    const F = this.opts.fighter;
    const s = a.state;
    const restart = s === this.lastState && a.t < this.lastT - 1e-6;
    const entered = s !== this.lastState;
    const speed = Math.hypot(a.vx, a.vz);
    this.graph.setParam("speed", speed);
    this.graph.setParam("rate", Math.max(1, speed / A.runSpeed));

    // Ragdoll (opt-in): a KO, a throw or a hard launch hands the body to the physics.
    const R = this.opts.ragdoll;
    if (R && this.rag && a.team === "enemy" && (entered || restart)) {
      const ks = Math.hypot(a.kx, a.kz);
      // The sim says it flies (MeleeRules.launch: flyT), or it is fast enough (rules without launch).
      const launch = s === "ko" || s === "thrown" || (s === "knockdown" && (a.flyT > 0 || ks >= (R.launchSpeed ?? 3.2)));
      if (launch && (this.ragMode === "off" || this.ragMode === "out") && R.pool.request(this.opts.id)) {
        this.ragPending = { knock: [a.kx, a.kz], pop: s === "thrown" ? 2.4 : Math.min(2.8, 0.6 + ks * 0.28) };
      }
    }
    const ragOn = this.ragMode === "in" || this.ragMode === "on" || this.ragPending !== null;
    this.pairedNow = s === "grabbed" || s === "slammed" || s === "thrown" || s === "seized";
    // Falls: start the topple when a fall begins (or a thrown body lands).
    if (!ragOn && this.falling.has(s) && (entered || restart) && !this.topple.running) {
      this.topple.start(2.2 + Math.hypot(a.kx, a.kz) * 0.9);
      // hitReact: fall away from the blow - turn the root so the clip's backward fall goes along
      // the push (relative to the sim's facing, which the view follows).
      if (this.reactor && this.sinceHit < 0.35 && Math.hypot(this.lastPush[0], this.lastPush[1]) > 1e-3) {
        this.fallSpinTo = wrap(Math.atan2(-this.lastPush[0], -this.lastPush[1]) - a.yaw);
      }
    }
    if (!this.falling.has(s) && s !== "thrown") this.topple.stop();

    switch (s) {
      case "idle": case "move":
        this.play(a.team === "player" ? "guardMove" : "move", 0.12);
        break;
      case "dash":
        // Freeflow reach (mechanics pass): a quick run at the target; the strike follows.
        this.play("guardMove", 0.06);
        break;
      case "approach": case "close": case "flee": case "fetch":
        this.play("move", 0.15);
        break;
      case "guard":
        // Covered up (crowd tactics): the block pose, held.
        this.seekLinear(A.block, Math.min(1, a.t / 0.12), 0.15, 0.5, 0.06, entered);
        break;
      case "taunt":
        // A beckon: reach out and draw the hand back.
        this.seekLinear(A.reach, Math.sin(Math.min(1, a.t / Math.max(0.05, a.dur)) * Math.PI), 0.05, 0.45, 0.12, entered);
        break;
      case "grapple":
        this.seekLinear(A.hold, A.holdAt, 0, 1, 0.1);
        break;
      case "seized":
        this.seekLinear(A.grabbed, A.grabbedAt, 0, 1, 0.08);
        break;
      case "pickupItem":
        this.seekLinear(A.pickup, a.t / Math.max(0.05, a.dur), 0, 0.9, 0.06, entered);
        break;
      case "hesitate": {
        // Shaken (morale): back-pedal, then hold.
        const sp = Math.hypot(a.vx, a.vz);
        this.play(sp > 0.4 ? LOOP(A.back) : "move", 0.2);
        break;
      }
      case "cower":
        // Broken (morale): arms up over the head, crouched (the crouch and lean are in solve).
        this.seekLinear(A.block, 0.45, 0, 1, 0.25);
        break;
      case "circle": {
        const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
        const side = a.vx * fz - a.vz * fx, fwd = a.vx * fx + a.vz * fz;
        if (Math.abs(side) > 0.35 && Math.abs(side) > Math.abs(fwd)) this.play(LOOP(side > 0 ? A.strafeL : A.strafeR), 0.2);
        else if (fwd < -0.35) this.play(LOOP(A.back), 0.2);
        else this.play("move", 0.2);
        break;
      }
      case "attack": case "windup": case "active": case "recover": {
        const c = this.strikeClock(a);
        if (!c) { this.play("move", 0.15); break; }
        const enemy = a.team === "enemy";
        const fresh = s === "attack" ? (restart || entered) : s === "windup" && (restart || entered);
        this.seekStrike(c.m.clip, c.t, c.m, profileFor(c.m, enemy), fresh, enemy ? 0.1 : 0.05);
        break;
      }
      case "counter": {
        const C = F?.counter;
        this.seekStrike(C?.clip ?? A.whiff, a.t, { startup: 0.08, active: 0.06, recovery: (C?.duration ?? 0.45) - 0.14 }, SNAPPY.heavy, entered || restart, 0.03);
        break;
      }
      case "counterWhiff":
        this.seekLinear(A.whiff, a.t / Math.max(0.05, a.dur), 0.05, 0.7, 0.06, entered);
        break;
      case "dodge": {
        const d = A.dodge[F?.dodge.kind ?? "roll"];
        this.seekLinear(d.clip, a.t / Math.max(0.05, a.dur), d.from, d.to, 0.05, entered || restart);
        break;
      }
      case "grabReach": case "grabWhiff":
        this.seekLinear(A.reach, a.t / Math.max(0.05, a.dur), 0.1, 0.5, 0.06, entered);
        break;
      case "hold":
        this.seekLinear(A.hold, A.holdAt, 0, 1, 0.12);
        break;
      case "knee": {
        const K = F?.knee;
        this.seekStrike(A.knee, a.t, { startup: K?.impact ?? 0.18, active: 0.05, recovery: (K?.duration ?? 0.4) - (K?.impact ?? 0.18) - 0.05 }, SNAPPY.kick, entered || restart, 0.05);
        break;
      }
      case "throw": {
        const T = F?.throw;
        this.seekStrike(A.throw, a.t, { startup: T?.release ?? 0.2, active: 0.05, recovery: (T?.duration ?? 0.5) - (T?.release ?? 0.2) - 0.05 }, SNAPPY.grapple, entered, 0.06);
        break;
      }
      case "finisher": {
        const E = F?.envFinisher;
        this.seekStrike(A.slam, a.t, { startup: E?.impact ?? 0.45, active: 0.08, recovery: (E?.duration ?? 1.1) - (E?.impact ?? 0.45) - 0.08 }, SNAPPY.grapple, entered, 0.08);
        break;
      }
      case "pickup":
        this.seekLinear(A.pickup, a.t / Math.max(0.05, a.dur), 0, 0.9, 0.06, entered);
        break;
      case "hitstun": {
        // impactPose: blend into the pain pose DURING the freeze (Sakurai), instead of holding frame 0.
        const painU = this.opts.impactPose && frozen ? Math.min(0.28, this.freezeT * 3.2) : 0;
        // hitReact: the (front) hit clip only as far as the blow's side allows; the reactor does the rest.
        const k = this.reactor ? this.reactor.clipScale() : 1;
        this.seekLinear(this.hitAim === "head" ? A.hitHead : A.hitBody, Math.max(painU, a.t / Math.max(0.05, a.dur)) * k, 0, 0.95, this.opts.impactPose ? 0 : 0.03, entered || restart);
        break;
      }
      case "stagger": {
        const k = this.reactor ? Math.max(0.35, this.reactor.clipScale()) : 1;
        this.seekLinear(A.stagger, (a.t / Math.max(0.05, a.dur)) * k, 0.1, 0.9, 0.04, entered || restart);
        break;
      }
      case "block":
        this.seekLinear(A.block, a.t / Math.max(0.05, a.dur), 0.15, 0.55, 0.04, entered || restart);
        break;
      case "grabbed": case "slammed":
        this.seekLinear(A.grabbed, A.grabbedAt, 0, 1, 0.08);
        break;
      case "thrown":
        this.seekLinear(A.flung, a.t / Math.max(0.05, a.dur), 0.1, 0.6, 0.06, entered);
        break;
      case "knockdown": case "ko": case "defeated":
        this.play(SEEK(A.fall), 0.06);
        this.graph.seek(this.fall(this.topple.progress));
        break;
      case "getup":
        this.seekLinear(A.getup, a.t / Math.max(0.05, a.dur), A.getupFrom, 1, 0.18, entered);
        break;
    }
    this.lastT = a.t;
    this.lastState = s;
    this.frozenNow = frozen;
    this.lastDt = frozen ? 0 : dt;
    if (!frozen) {
      this.lean.update(dt);
      this.topple.update(dt);
      this.freezeT = 0;
      if (this.reactor) {
        this.reactor.update(dt);
        this.sinceHit += dt;
        // The fall turn eases in fast as the body goes over, and back to the sim's facing as it gets up.
        if (!this.falling.has(s) && s !== "getup") this.fallSpinTo = 0;
        const target = s === "getup" ? 0 : this.fallSpinTo;
        const rate = s === "getup" ? 3.2 / Math.max(0.3, a.dur) : this.falling.has(s) ? 16 : 10;
        this.fallSpin += wrap(target - this.fallSpin) * (1 - Math.exp(-rate * dt));
        if (s === "getup" && Math.abs(this.fallSpin) < 1e-3) this.fallSpinTo = 0;
      }
    }
    if (this.topple.landed && !this.wasLanded) this.landing = this.topple.landSpeed;
    this.wasLanded = this.topple.landed;
    if (this.opts.impactPose && !frozen) {
      // Twist spring (critically damped-ish, a little overshoot).
      this.twistV += (-60 * this.twist - 9 * this.twistV) * dt;
      this.twist += this.twistV * dt;
    }
    this.stance?.update(frozen ? 0 : dt);
    this.graph.update(frozen ? 0 : dt);

    // Root: follow the sim; big jumps (a counter snap) are smoothed over a few frames.
    const jump = Math.hypot(a.x - this.x, a.z - this.z);
    const k = jump > 0.25 ? 1 - Math.exp(-28 * dt) : 1;
    this.x += (a.x - this.x) * k;
    this.z += (a.z - this.z) * k;
    // hitReact: a blow from the side or behind is shown before the body turns to the attacker.
    const holdYaw = this.reactor && this.sinceHit < 0.3 && this.reactor.last && this.reactor.last.side !== "front" && (s === "hitstun" || s === "stagger");
    this.yaw = wrap(this.yaw + wrap(a.yaw - this.yaw) * (1 - Math.exp(-(holdYaw ? 4 : 30) * dt)));
    const sc = this.strikeClock(a);
    this.turnOff = sc?.m.turn ? strikeTurn(sc.t, sc.m, sc.m.turn) : 0;
    this.sinkY = a.state === "ko" && a.koFor > 3 ? Math.min(0.6, (a.koFor - 3) * 0.6) : 0;
    // A thrown body handed to the ragdoll keeps the thrower's last lift / turn on that frame (the
    // thrower lets go before this pass), so the ragdoll starts from the pose that was on screen.
    if (!(this.ragPending && s === "thrown")) { this.liftY = 0; this.tilt = null; }
    this.solver.bind(this.graph.pose, this.rootXform());
    if (this.rag) this.ragAnimate(a, frozen ? 0 : dt);
  }

  /** Ragdoll bookkeeping after the animation pass: start, step, anchor, hand back to the get-up clip. */
  private ragAnimate(a: Actor, dt: number): void {
    const rag = this.rag!, R = this.opts.ragdoll!;
    // A pending start waits for solve(): the pose must include a thrower's lift / turn first.
    if (this.ragPending) { this.topple.stop(); return; }
    if (this.ragMode === "in" || this.ragMode === "on") {
      if (a.state === "getup" || a.state === "idle" || a.state === "circle" || a.state === "approach") { this.ragBeginGetup(a); return; }
      this.ragT += dt;
      if (this.ragMode === "in" && this.ragT >= 0.1) this.ragMode = "on";
      if (!rag.sleeping) {
        rag.anchorTo(a.x, a.z, a.kx + a.vx, a.kz + a.vz);
        rag.step(dt);
        this.ragLanding = Math.max(this.ragLanding, rag.ragdoll!.takeLanding());
        if (rag.sleeping) R.pool.release(this.opts.id);
      }
      return;
    }
    if (this.ragMode === "out") {
      this.ragT += dt;
      if (this.ragT >= this.ragOutDur) { this.ragMode = "off"; this.getupYawOff = 0; this.getupPos = [0, 0]; this.ragSnap = null; }
      else {
        const u = Math.min(1, this.ragT / this.ragOutDur), e = 1 - u * u * (3 - 2 * u);
        this.getupYawOff = this.getupOff0.yaw * e;
        this.getupPos = [this.getupOff0.x * e, this.getupOff0.z * e];
      }
      this.solver.bind(this.graph.pose, this.rootXform());
    }
  }

  /** Start the ragdoll from the pose as it will be shown this frame (after paired contacts). */
  private ragStart(a: Actor): void {
    const rag = this.rag!, R = this.opts.ragdoll!, pend = this.ragPending!;
    let v: Float64Array | undefined = this.ragLast && this.ragLastDt > 0 ? this.ragVelocities() : undefined;
    if (!v) { v = new Float64Array(16 * 3); for (let i = 0; i < 16; i++) { v[i * 3] = a.vx; v[i * 3 + 2] = a.vz; } }
    rag.begin({ knock: pend.knock, pop: pend.pop, velocities: v }, R.pool.boxes, this.yaw + this.turnOff, a.x, a.z);
    this.ragPending = null;
    this.ragMode = "in";
    this.ragT = 0;
    this.ragFrozen = null;
    this.topple.stop();
  }

  /** Velocities of the ragdoll points over the last frame (the pose shown then vs now). */
  private ragVelocities(): Float64Array {
    const now = this.rag!.measure();
    const v = new Float64Array(now.length);
    for (let i = 0; i < now.length; i++) v[i] = (now[i]! - this.ragLast![i]!) / this.ragLastDt;
    return v;
  }

  /**
   * Lying -> the get-up clip: turn and move the root so the clip's first (lying) frame lines up with
   * where the ragdoll lies, write the ragdoll under that root (the same body on screen), then blend
   * into the clip while the root offset decays back to the sim's position and facing.
   */
  private ragBeginGetup(a: Actor): void {
    const rag = this.rag!, lie = rag.lying(), clip = this.getupLie;
    this.opts.ragdoll!.pool.release(this.opts.id);
    if (lie && clip) {
      const want = Math.atan2(lie.axis[0], lie.axis[1]) - Math.atan2(clip.axis[0], clip.axis[1]);
      const yawOff = wrap(want - (this.yaw + this.turnOff));
      const Y = this.yaw + this.turnOff + yawOff, c = Math.cos(Y), sn = Math.sin(Y);
      const hx = clip.hips[0] * c + clip.hips[1] * sn, hz = -clip.hips[0] * sn + clip.hips[1] * c;
      this.getupOff0 = { yaw: yawOff, x: lie.hips[0] - hx - this.x, z: lie.hips[2] - hz - this.z };
      this.getupYawOff = this.getupOff0.yaw;
      this.getupPos = [this.getupOff0.x, this.getupOff0.z];
    }
    // The same body under the new root, kept as the blend's start pose.
    const anim = rag.snapshot(this.graph.pose);
    this.solver.bind(this.graph.pose, this.rootXform());
    rag.write(this.sinkY);
    this.ragSnap = rag.snapshot(this.graph.pose);
    this.graph.pose.t.set(anim.t);
    this.graph.pose.r.set(anim.r);
    this.solver.invalidate();
    rag.end();
    this.ragMode = "out";
    this.ragT = 0;
    this.ragOutDur = Math.max(0.3, a.state === "getup" ? a.dur : 0.4);
    this.ragFrozen = null;
  }

  private rootXform(): RootXform {
    const s = this.opts.scale, b = this.opts.build;
    const fx = Math.sin(this.yaw) * this.creep, fz = Math.cos(this.yaw) * this.creep;
    const r: RootXform = { x: this.x + this.shiverXZ[0] + fx + this.getupPos[0], y: this.liftY - this.sinkY + this.topple.bounce, z: this.z + this.shiverXZ[1] + fz + this.getupPos[1], yaw: this.yaw + this.turnOff + this.getupYawOff + (this.ragMode === "off" ? this.fallSpin : 0), sx: s * b[0], sy: s * b[1], sz: s * b[2] };
    if (this.tilt) r.tilt = this.tilt;
    return r;
  }

  /** Re-bind after a partner changed this body's lift / tilt. */
  rebind(): void {
    this.solver.bind(this.graph.pose, this.rootXform());
  }

  /** Facing used for contact points. */
  get facing(): number {
    return this.yaw;
  }

  /** World position of a canonical body point (after the procedural pass). */
  point(where: Parameters<typeof bodyPoint>[2], depth = 0.1): [number, number, number] {
    return bodyPoint(this.solver, this.bones, where, this.yaw, depth);
  }

  /** Hips height in the world (sparks, rings). */
  get chest(): Vec3 {
    const p = this.solver.worldPos(this.bones.chest);
    return [p[0], p[1], p[2]];
  }

  // -- pass 2: procedural ---------------------------------------------------------------------

  solve(a: Actor, ctx: SolveContext): void {
    const S = this.solver, B = this.bones;
    const F = this.opts.fighter;

    // Ragdoll: the physics owns the pose (blended in over 0.1 s, out over the get-up).
    if (this.rag && this.ragPending) this.ragStart(a);
    if (this.rag && this.ragMode !== "off") {
      const P = this.graph.pose;
      if (this.ragMode === "out") {
        if (this.ragSnap) { const w = Math.min(1, this.ragT / Math.min(0.3, this.ragOutDur * 0.6)); blendPose(P, this.ragSnap, { t: P.t, r: P.r }, w); S.invalidate(); }
        return;
      }
      if (this.ragFrozen) { P.t.set(this.ragFrozen.t); P.r.set(this.ragFrozen.r); S.invalidate(); return; }
      const anim = this.ragMode === "in" ? this.rag.snapshot(P) : null;
      this.rag.write(this.sinkY);
      if (anim) { const rp = this.rag.snapshot(P); blendPose(P, anim, rp, Math.min(1, this.ragT / 0.1)); S.invalidate(); }
      if (this.rag.sleeping && this.ragMode === "on") this.ragFrozen = this.rag.snapshot(P);
      return;
    }

    // Lean spring: upper body along the last blow.
    const ang = this.lean.angle;
    if (ang > 1e-3 && !this.falling.has(a.state)) {
      const ax = this.lean.axis;
      S.rotateWorldAxis(B.spine, ax, ang * 0.35);
      S.rotateWorldAxis(B.chest, ax, ang * 0.4);
      S.rotateWorldAxis(B.head, ax, ang * 0.55);
    }

    // Directional twist (impactPose): shoulders and head turn away from a sideways blow.
    if (this.opts.impactPose && Math.abs(this.twist) > 1e-3 && !this.falling.has(a.state)) {
      S.rotateWorldAxis(B.chest, [0, 1, 0], this.twist * 0.35);
      S.rotateWorldAxis(B.head, [0, 1, 0], this.twist * 0.6);
    }

    // Cowering (morale): crouch low and turn the shoulders away from the fighter.
    if (a.state === "cower") {
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      bendToward(S, B, fx, fz, 0.55);
      // Drop the hips and keep the feet planted (leg IK bends the knees).
      const fl = S.worldPos(B.lFoot), fr = S.worldPos(B.rFoot);
      const hp = S.modelPos(B.hips);
      S.setModelPos(B.hips, [hp[0], hp[1] - 0.2 / Math.max(1e-3, this.opts.scale * this.opts.build[1]), hp[2]]);
      reachFoot(S, B, "L", fl, 1, [fl[0] + fx, fl[1] + 0.5, fl[2] + fz]);
      reachFoot(S, B, "R", fr, 1, [fr[0] + fx, fr[1] + 0.5, fr[2] + fz]);
    }
    // Stance + idle layer (crouch, planted wide feet, breathing, bob / sway, chin down, head tracking, fidgets).
    const free = a.state === "idle" || a.state === "move" || a.state === "circle" || a.state === "approach";
    if (this.stance && !this.falling.has(a.state)) this.stance.apply(S, B, this.yaw, free ? Math.max(0, 1 - Math.hypot(a.vx, a.vz) / 2.5) : 0, this.lookTarget);

    // Directional hit reaction (hitReact): fold from behind, head whip, pelvis shove + knee sag with the feet planted.
    const HR = this.reactor;
    if (HR && HR.active && !this.falling.has(a.state) && !this.pairedNow && a.state !== "cower" && a.state !== "getup") {
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      if (Math.abs(HR.bend) > 1e-3) bendToward(S, B, fx, fz, HR.bend);
      if (HR.head.angle > 1e-3) {
        S.rotateWorldAxis(B.neck, HR.head.axis, HR.head.angle * 0.35);
        S.rotateWorldAxis(B.head, HR.head.axis, HR.head.angle * 0.65);
      }
      const sx = HR.hips.x, sz = HR.hips.z, dy = HR.dip;
      if (Math.abs(sx) + Math.abs(sz) + Math.abs(dy) > 2e-3) {
        const fl = S.worldPos(B.lFoot), fr = S.worldPos(B.rFoot);
        const hp = S.worldPos(B.hips);
        S.setModelPos(B.hips, S.toModel([hp[0] + sx, hp[1] + dy, hp[2] + sz]));
        reachFoot(S, B, "L", fl, 1, [fl[0] + fx, fl[1] + 0.5, fl[2] + fz]);
        reachFoot(S, B, "R", fr, 1, [fr[0] + fx, fr[1] + 0.5, fr[2] + fz]);
      }
    }

    // Guard hands (fighting stance), only while free.
    const g = this.opts.guard;
    if (g && (a.state === "idle" || a.state === "move")) {
      const head = S.worldPos(B.head);
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
      const hy = head[1] - g.drop;
      const runK = Math.max(0, 1 - Math.hypot(a.vx, a.vz) / 4);
      for (const side of ["L", "R"] as const) {
        const sgn = side === "L" ? 1 : -1;
        const fw = g.forward + (side === g.lead ? g.leadReach : 0);
        const goal = [head[0] + fx * fw + rx * g.width * sgn, hy - (side === g.lead ? 0 : 0.03), head[2] + fz * fw + rz * g.width * sgn];
        const elbowPole = [head[0] + rx * 0.5 * sgn - fx * 0.2, hy - 0.6, head[2] + rz * 0.5 * sgn - fz * 0.2];
        reachHand(S, B, side, goal, g.weight * runK, elbowPole);
      }
    }

    const target = a.moveTarget ? ctx.other(a.moveTarget) : undefined;
    const held = a.link ? ctx.other(a.link) : undefined;

    // Strike contact assist: pull the striking limb onto the target at impact.
    const c = this.strikeClock(a);
    if (c && c.m.limb && target && target.actor.state !== "ko") {
      const w = bell(c.t, c.m.startup + c.m.active * 0.5, Math.max(0.06, c.m.startup * 0.45)) * 0.85;
      if (w > 0.01) {
        const tv = target.view;
        const aim = c.m.aim ?? "head";
        const ground = target.actor.state === "knockdown";
        // On a downed body aim at whichever of its hips / chest is nearer (it lies along the fall).
        const me = S.worldPos(B.hips);
        const near = (p: [number, number, number], q: [number, number, number]) => (Math.hypot(p[0] - me[0], p[2] - me[2]) <= Math.hypot(q[0] - me[0], q[2] - me[2]) ? p : q);
        const goal = ground ? near(tv.point("hips", 0), tv.point("chest", 0)) : aim === "head" ? tv.point("face", 0.02) : aim === "legs" ? tv.point("hips", 0.12) : tv.point("belly", 0.12);
        const limb = c.m.limb;
        // A turned strike (back kick) points the clip's limb away from the target: the IK owns the
        // limb completely around contact so it lands behind the body.
        const footW = ground || c.m.turn ? Math.min(1, w * 1.2) : w * 0.8;
        if (this.opts.impactPose && c.m.limb) this.strikeScale(c.m.limb, c.t, c.m.startup, c.m.active);
        if (limb === "handL" || limb === "elbowL") reachHand(S, B, "L", goal, w);
        else if (limb === "handR" || limb === "elbowR" || limb === "weapon") reachHand(S, B, "R", goal, w);
        else if (limb === "footL" || limb === "kneeL") reachFoot(S, B, "L", goal, footW);
        else if (limb === "footR" || limb === "kneeR") reachFoot(S, B, "R", goal, footW);
      }
    }

    // Paired moves (the player holds the enemy, or is mid-grab).
    if (a.team === "player" && held && (a.state === "grabReach" || a.state === "hold" || a.state === "knee" || a.state === "throw" || a.state === "finisher")) {
      this.pairWith(a, held.view, held.actor, F);
    }
    // An enemy holding the fighter (an enemy grab): hands on the collar; the fighter leans back and grips the forearms.
    if (a.team === "enemy" && a.state === "grapple" && target) {
      const tv = target.view;
      reachHand(S, B, "L", tv.point("collarR", 0.05), 1);
      reachHand(S, B, "R", tv.point("collarL", 0.05), 1);
      const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
      bendToward(tv.solver, tv.bones, fx, fz, 0.18);
      reachHand(tv.solver, tv.bones, "L", S.worldPos(B.rLowerArm), 0.8);
      reachHand(tv.solver, tv.bones, "R", S.worldPos(B.lLowerArm), 0.8);
    }

    // Counter: the off hand catches the attacker's striking wrist, then the punch lands on the face.
    if (a.state === "counter" && a.team === "player") {
      const foe = this.nearestFoe(a, ctx);
      if (foe) {
        const catchW = envelope(a.t, 0, 0.14, 0.02, 0.1) * 0.9;
        reachHand(S, B, "L", foe.view.point("wristR"), catchW);
        reachHand(S, B, "R", foe.view.point("face", 0.03), bell(a.t, 0.1, 0.09) * 0.9);
      }
    }
  }

  /**
   * Smear + impact squash on the striking limb (pose scale): the forearm / shin stretches ~1.4x
   * along its length in the frame before contact, and the fist / foot is ~1.2x at contact.
   */
  private strikeScale(limb: string, t: number, startup: number, active: number): void {
    const P = this.graph.pose, B = this.bones;
    const pre = startup - t;
    const smear = pre > 0 && pre < 1 / 50 ? 1 : 0; // the last frame of the strike
    const hit = t >= startup && t < startup + Math.max(active, 0.05) ? 1 : 0;
    const left = limb.endsWith("L");
    const isLeg = limb.startsWith("foot") || limb.startsWith("knee");
    const fore = isLeg ? (left ? B.lLowerLeg : B.rLowerLeg) : (left ? B.lLowerArm : B.rLowerArm);
    const tip = isLeg ? (left ? B.lFoot : B.rFoot) : (left ? B.lHand : B.rHand);
    if (smear) { P.s[fore * 3 + 1] = P.s[fore * 3 + 1]! * 1.4; }
    if (hit && !limb.startsWith("elbow") && !limb.startsWith("knee")) { for (let k = 0; k < 3; k++) P.s[tip * 3 + k] = P.s[tip * 3 + k]! * 1.2; }
    if (smear || hit) this.solver.invalidate();
  }

  private nearestFoe(a: Actor, ctx: SolveContext): { view: MeleeFighterView; actor: Actor } | undefined {
    // The countered enemy is the one in a hit reaction closest in front.
    let best: { view: MeleeFighterView; actor: Actor } | undefined;
    let bd = 2.6;
    for (const id of this.knownFoes) {
      const o = ctx.other(id);
      if (!o) continue;
      const d = Math.hypot(o.actor.x - a.x, o.actor.z - a.z);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  /** Ids of the enemies on the floor (set by the game every frame for counters). */
  knownFoes: string[] = [];

  private pairWith(a: Actor, v: MeleeFighterView, e: Actor, F: FighterDef | undefined): void {
    const S = this.solver, B = this.bones;
    const VS = v.solver, VB = v.bones;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const style = this.opts.throwStyle ?? "toss";

    // The victim leans back in the grip and grabs the attacker's forearms.
    if (a.state !== "grabReach") {
      bendToward(VS, VB, fx, fz, 0.18);
      reachHand(VS, VB, "L", S.worldPos(B.rLowerArm), 0.8);
      reachHand(VS, VB, "R", S.worldPos(B.lLowerArm), 0.8);
    }

    if (a.state === "grabReach") {
      const w = Math.min(1, a.t / Math.max(0.05, a.dur));
      reachHand(S, B, "L", v.point("collarR", 0.06), w);
      reachHand(S, B, "R", v.point("collarL", 0.06), w);
      return;
    }
    if (a.state === "hold") {
      reachHand(S, B, "L", v.point("collarR", 0.05), 1);
      reachHand(S, B, "R", v.point("collarL", 0.05), 1);
      return;
    }
    if (a.state === "knee") {
      const K = F?.knee;
      const imp = K?.impact ?? 0.18;
      // Clinch: both hands behind the neck pull the head down onto the knee.
      if (this.opts.clinch) {
        const nb = v.point("neckBack", 0.06);
        reachHand(S, B, "L", [nb[0] + Math.cos(this.yaw) * 0.07, nb[1], nb[2] - Math.sin(this.yaw) * 0.07], 1);
        reachHand(S, B, "R", [nb[0] - Math.cos(this.yaw) * 0.07, nb[1], nb[2] + Math.sin(this.yaw) * 0.07], 1);
        bendToward(VS, VB, -fx, -fz, 0.55 * envelope(a.t, imp - 0.12, imp + 0.12, 0.08, 0.15));
      } else {
        reachHand(S, B, "L", v.point("collarR", 0.05), 1);
        reachHand(S, B, "R", v.point("collarL", 0.05), 1);
      }
      // The victim doubles over the knee at impact.
      bendToward(VS, VB, -fx, -fz, 0.7 * envelope(a.t, imp, imp + 0.08, 0.04, 0.2));
      const kneeGoal = v.point("belly", 0.18);
      reachFoot(S, B, "L", [kneeGoal[0] + fx * 0.25, kneeGoal[1] - 0.45, kneeGoal[2] + fz * 0.25], 0.6 * bell(a.t, imp, 0.12));
      return;
    }
    if (a.state === "throw") {
      const T = F?.throw;
      const rel = T?.release ?? 0.2;
      const u = Math.min(1, a.t / rel);
      if (a.t < rel + 0.05) {
        // Lift and turn the victim over the attacker's hip / shoulder / back.
        const lift = style === "suplex" ? 0.9 : style === "hip" ? 0.55 : 0.35;
        const turn = style === "suplex" ? -2.2 : style === "hip" ? 1.6 : 0.9;
        v.liftY = lift * Math.sin(u * Math.PI * 0.6);
        const axis = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
        v.tilt = qmul(qaxis(v.solver.dirToModel(axis), turn * u * u), [0, 0, 0, 1]);
        v.rebind();
        reachHand(S, B, "L", v.point(style === "suplex" ? "belly" : "collarR", 0.05), 1);
        reachHand(S, B, "R", v.point(style === "hip" ? "hips" : "collarL", 0.05), 1);
        if (style === "suplex") bendToward(S, B, -fx, -fz, 0.9 * u); // the thrower arches back
        if (style === "hip") bendToward(S, B, fx, fz, 0.6 * u); // and bends over the hip
      }
      return;
    }
    if (a.state === "finisher") {
      const E = F?.envFinisher;
      const imp = E?.impact ?? 0.45;
      // Drive them back-first into the prop: hands on the chest, the victim's head snaps back at impact.
      reachHand(S, B, "L", v.point("chest", -0.02), 1);
      reachHand(S, B, "R", v.point("collarL", 0.02), 1);
      bendToward(S, B, fx, fz, 0.35 * Math.min(1, a.t / imp));
      bendToward(VS, VB, fx, fz, 0.5 * envelope(a.t, imp, imp + 0.12, 0.06, 0.3));
      if (Math.abs(a.t - imp) < 0.02) v.lean.kick(fx, fz, 18);
    }
  }

  // -- pass 3: write ----------------------------------------------------------------------

  commit(): void {
    // Remember where the ragdoll points are shown (velocities when a ragdoll starts next frame) - only
    // while a thrower moves this body (its limbs then move far from its root); other bodies start
    // from their root's velocity (cheaper, and their limbs barely differ).
    if (this.rag && this.ragMode === "off") {
      if (this.pairedNow) { this.ragLast = this.rag.measure(this.ragLast ?? undefined); this.ragLastDt = this.lastDt; }
      else this.ragLastDt = 0;
    }
    const r = this.rootXform();
    let rot = yawQuat(r.yaw);
    if (r.tilt) rot = qmul(rot, r.tilt);
    this.scene.setLocalTransform(this.instance.rootEntityId, [r.x, r.y, r.z], rot, [r.sx, r.sy, r.sz]);
    this.graph.applyToScene(this.scene, this.instance.nodeToEntity);
    this.updateTails();
  }

  dispose(): void {
    this.opts.ragdoll?.pool.release(this.opts.id);
    for (const e of this.instance.entities) this.scene.remove(e.id);
    for (const id of this.attachIds) this.scene.remove(id);
    for (const t of this.tails) for (const id of t.ids) this.scene.remove(id);
  }
}
