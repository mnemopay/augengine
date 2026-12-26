/**
 * Impact presentation for melee games (opt-in): how a landed blow is SOLD, separate from the sim
 * that decides it.
 *
 *   impactPlan(event)   pure table: one hit -> extra world pause, camera trauma / FOV punch /
 *                       push-in, slow motion, chromatic hit, flash, particle counts, victim
 *                       shiver, ambience duck and haptic strength, all scaled by the blow's
 *                       weight and context (counter, finisher, last enemy, crowd, boss)
 *   HitPause            whole-world presentation freeze (the fixed-step sim is simply fed no
 *                       time, so fights still replay exactly)
 *   Shiver              the victim's decaying vibration during the freeze (view offset only)
 *   ImpactFx            pooled CPU particles drawn as engine primitives (instanced, opaque,
 *                       emissive): spark streaks, sweat / spit spray, dust puffs, debris chips,
 *                       a ground shockwave (a ring of dust segments racing out along the floor and
 *                       thinning away; phase 5 - phase 4's was a flat pale disc) and a scorch
 *                       decal (a dark crack star that lingers); deterministic per seed and dt sequence
 *
 * Numbers follow the phase-4 research briefs (action brawlers: freeze sells contact, shake is
 * small and trauma-squared; fighting games: one-on-one moments get longer stops, hard cap
 * 250 ms). They are starting values to tune on a device, not measurements.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";

// -- the plan ------------------------------------------------------------------------------------

export interface ImpactEvent {
  /** Blow weight 0-1 (a sim hit's camera `shake`). */
  weight: number;
  /** The sim's own hit-stop for this hit (s); the plan's extra pause never takes the total past the cap. */
  simHitStop?: number;
  heavy?: boolean;
  ko?: boolean;
  /** The blow knocks the target down. */
  knockdown?: boolean;
  counter?: "none" | "counter" | "perfect";
  /** An environmental finisher's impact. */
  finisher?: boolean;
  /** This blow put down the last enemy of a wave / fight. */
  lastEnemy?: boolean;
  /** Body slammed into a wall / prop (not a finisher). */
  wall?: boolean;
  /** The player is the one hit. */
  toPlayer?: boolean;
  /** Where it landed. */
  aim?: "head" | "body" | "legs";
  /** Enemies within ~4 m of the player (crowd rule: shorter stops, less noise). */
  crowdNear?: number;
  /** A boss is the attacker or the target. */
  boss?: boolean;
  /** Blocked / armoured: a lighter version. */
  blocked?: boolean;
}

export interface ImpactPlan {
  /** Extra whole-world freeze on top of the sim's hit-stop (s). */
  worldPause: number;
  /** Camera trauma to add (squared by the shake). */
  trauma: number;
  /** FOV punch, fraction of the FOV (0.06 ~ 3.5 degrees at 60). */
  fovPunch: number;
  pushIn: { amount: number; dur: number } | null;
  slowmo: { scale: number; dur: number } | null;
  /** Chromatic aberration pulse (px at the frame edge) and its decay time (s). */
  chroma: number;
  /** White flash 0-1 (finishers, perfect counters). */
  flash: number;
  /** Vignette pulse 0-1. */
  vignette: number;
  sparks: number;
  spray: number;
  dust: number;
  debris: number;
  ring: boolean;
  /** A dark crack-star decal on the ground where a body was slammed (finishers, wall slams). */
  scorch: boolean;
  /** Contact flash size 0-1 (0 = none). */
  flashCore: number;
  /** Victim vibration amplitude (m) and how long (s, about the freeze). */
  shiver: { amp: number; dur: number };
  /** Ambience / music duck (dB) for ~300 ms. */
  duckDb: number;
  haptic: "light" | "medium" | "heavy";
}

/** Hard cap on sim hit-stop + extra pause (s). */
export const HIT_STOP_CAP = 0.25;

export function impactPlan(e: ImpactEvent): ImpactPlan {
  const w = Math.max(0, Math.min(1, e.weight));
  const counter = e.counter ?? "none";
  const big = !!(e.finisher || e.lastEnemy || counter === "perfect");
  const heavy = !!(e.heavy || e.ko || e.knockdown || big || counter === "counter" || w >= 0.4);
  const crowd = (e.crowdNear ?? 0) >= 3 && !big && counter === "none";
  const sim = Math.max(0, e.simHitStop ?? 0);
  // One-on-one moments get a longer stop (fighting-game values); crowd hits get none extra.
  let extra = 0;
  if (e.finisher) extra = 0.05;
  if (counter === "counter") extra = Math.max(extra, 0.05);
  if (counter === "perfect") extra = Math.max(extra, 0.09);
  if (e.lastEnemy) extra = Math.max(extra, 0.1);
  if (e.boss && heavy && !e.toPlayer) extra = Math.max(extra, 0.04);
  const worldPause = Math.max(0, Math.min(extra, HIT_STOP_CAP - sim));
  // Trauma: light 0.10, heavy 0.25, finisher / wall 0.45 (brief #1), the player's own pain a bit less.
  let trauma = e.finisher || e.wall ? 0.45 : heavy ? 0.25 + 0.1 * w : 0.1;
  if (counter === "perfect") trauma = Math.max(trauma, 0.35);
  if (e.lastEnemy) trauma = Math.max(trauma, 0.4);
  if (e.toPlayer) trauma = heavy ? 0.3 : 0.14;
  if (e.blocked) trauma *= 0.5;
  if (crowd) trauma *= 0.8;
  const fovPunch = heavy && !e.blocked ? (e.finisher || e.lastEnemy ? 0.1 : 0.06) : 0;
  const pushIn = e.finisher ? { amount: 0.2, dur: 1.0 }
    : e.lastEnemy ? { amount: 0.18, dur: 0.95 }
      : counter === "perfect" ? { amount: 0.16, dur: 0.6 }
        : counter === "counter" ? { amount: 0.1, dur: 0.45 }
          : (e.ko && !e.toPlayer) ? { amount: 0.08, dur: 0.5 } : null;
  const slowmo = e.lastEnemy || e.finisher ? { scale: 0.25, dur: 0.35 } : null;
  const chroma = e.blocked ? 0 : e.finisher ? 6 : e.lastEnemy ? 5 : counter === "perfect" ? 4 : (e.toPlayer && heavy) ? 3.5 : heavy ? 2 + 2 * w : 0;
  const flash = e.finisher ? 0.35 : counter === "perfect" ? 0.22 : e.lastEnemy ? 0.2 : 0;
  const vignette = e.toPlayer ? (heavy ? 0.45 : 0.25) : big ? 0.3 : 0;
  const face = (e.aim ?? "head") === "head";
  const sparks = e.blocked ? 3 : Math.round((heavy ? 6 : 3) + w * 4 + (big ? 6 : 0));
  const spray = e.blocked || !face ? 0 : Math.round(heavy ? 7 + w * 5 : 3);
  const dust = e.finisher || e.wall ? 14 : (e.knockdown || e.ko) ? 6 : 0;
  const debris = e.finisher || e.wall ? 8 : 0;
  const ring = !!(e.finisher || e.wall || e.lastEnemy);
  const scorch = !!(e.finisher || e.wall);
  const flashCore = e.blocked ? 0.35 : Math.min(1, 0.45 + w * 0.6 + (big ? 0.3 : 0));
  const shiver = { amp: e.blocked ? 0.006 : 0.01 + 0.018 * w + (big ? 0.01 : 0), dur: Math.max(0.05, sim + worldPause) };
  const duckDb = big ? 6 : heavy ? 4 : 0;
  const haptic = e.finisher || e.ko || e.lastEnemy ? "heavy" : heavy || e.toPlayer ? "medium" : "light";
  return { worldPause, trauma, fovPunch, pushIn, slowmo, chroma, flash, vignette, sparks, spray, dust, debris, ring, scorch, flashCore, shiver, duckDb, haptic };
}

// -- world pause ----------------------------------------------------------------------------------

/** Whole-world presentation freeze: `scale(dt)` returns the dt to feed the sim (0 while paused). */
export class HitPause {
  private left = 0;
  trigger(seconds: number): void {
    this.left = Math.max(this.left, Math.min(HIT_STOP_CAP, Math.max(0, seconds)));
  }
  get active(): boolean {
    return this.left > 0;
  }
  /** Consume real time; returns the share of `dt` the world gets. */
  scale(dt: number): number {
    if (this.left <= 0) return dt;
    const used = Math.min(this.left, dt);
    this.left -= used;
    return dt - used;
  }
}

/** Decaying horizontal vibration (view offset, metres) along / across a blow. */
export class Shiver {
  private t = 0;
  private dur = 0;
  private amp = 0;
  private dx = 1;
  private dz = 0;
  start(amp: number, dur: number, dirX: number, dirZ: number): void {
    const l = Math.hypot(dirX, dirZ) || 1;
    this.amp = amp; this.dur = Math.max(1e-3, dur); this.t = 0;
    this.dx = dirX / l; this.dz = dirZ / l;
  }
  /** Advance by REAL time (it plays during the freeze) and return the [x, z] offset. */
  update(dt: number): [number, number] {
    if (this.t >= this.dur) return [0, 0];
    this.t += dt;
    const k = Math.max(0, 1 - this.t / this.dur);
    // ~30 Hz alternating push along the blow (and a little across it), decaying linearly.
    const s = Math.sin(this.t * 2 * Math.PI * 30) * this.amp * k;
    return [this.dx * s - this.dz * s * 0.35, this.dz * s + this.dx * s * 0.35];
  }
  get active(): boolean {
    return this.t < this.dur;
  }
}

// -- particles ------------------------------------------------------------------------------------

export type FxKind = "spark" | "spray" | "dust" | "debris" | "ring" | "flash" | "scorch";

interface FxStyle {
  shape: "box" | "sphere" | "cylinder";
  unlit: boolean;
  color: Vec3;
  life: [number, number];
  speed: [number, number];
  size: [number, number];
  gravity: number;
  drag: number;
  /** Size multiplier over life: start -> end. */
  grow: [number, number];
  /** Streak: stretch along velocity by this x speed. */
  stretch: number;
  /** Spread cone around the blow direction (radians); Math.PI = all round. */
  cone: number;
  up: number;
}

/** Looks per kind; colours are HDR for the unlit ones so bloom catches them. */
export const FX_STYLES: Record<FxKind, FxStyle> = {
  spark: { shape: "box", unlit: true, color: [7, 4.8, 2], life: [0.12, 0.28], speed: [3.5, 8.5], size: [0.018, 0.032], gravity: 9, drag: 3, grow: [1, 0.3], stretch: 0.05, cone: 1.1, up: 0.4 },
  /** The contact flash: a hot core that swells and vanishes in ~80 ms (bloom does the glow). */
  flash: { shape: "sphere", unlit: true, color: [9, 7, 4.5], life: [0.07, 0.09], speed: [0, 0], size: [0.16, 0.2], gravity: 0, drag: 0, grow: [1.6, 0.15], stretch: 0, cone: 0, up: 0 },
  spray: { shape: "sphere", unlit: true, color: [1.4, 1.55, 1.7], life: [0.25, 0.45], speed: [1.8, 4.6], size: [0.02, 0.04], gravity: 9.8, drag: 1.2, grow: [1, 0.6], stretch: 0, cone: 0.7, up: 0.25 },
  dust: { shape: "sphere", unlit: false, color: [0.32, 0.29, 0.26], life: [0.5, 0.9], speed: [0.6, 1.8], size: [0.08, 0.16], gravity: -0.4, drag: 3.2, grow: [0.6, 2.2], stretch: 0, cone: Math.PI, up: 0.15 },
  debris: { shape: "box", unlit: false, color: [0.25, 0.24, 0.23], life: [0.5, 0.9], speed: [2, 5], size: [0.03, 0.06], gravity: 12, drag: 0.6, grow: [1, 1], stretch: 0, cone: 1.3, up: 0.6 },
  /**
   * Shockwave: one burst = RING_SEGMENTS flat dust segments laid round the impact, racing out along
   * the floor and slowing (drag), each stretched to close the ring as it widens and thinning away.
   * Lit and dusty (it takes the lamps), not a glowing disc. size = segment thickness.
   */
  ring: { shape: "box", unlit: false, color: [0.5, 0.45, 0.39], life: [0.36, 0.44], speed: [5.5, 6.8], size: [0.06, 0.08], gravity: 0, drag: 4.5, grow: [1, 0.12], stretch: 0, cone: 0, up: 0 },
  /** Scorch decal: one burst = SCORCH_SPOKES dark cracks radiating from the impact; it lingers, then sinks. size = crack length. */
  scorch: { shape: "box", unlit: false, color: [0.022, 0.02, 0.024], life: [2.6, 3.2], speed: [0, 0], size: [0.45, 0.9], gravity: 0, drag: 0, grow: [1, 1], stretch: 0, cone: 0, up: 0 },
};

/** Particles per shockwave ring / per scorch decal. */
export const RING_SEGMENTS = 18;
export const SCORCH_SPOKES = 7;

/** Deterministic RNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rotation taking +Y onto unit vector v. */
function alignY(v: Vec3): [number, number, number, number] {
  const [x, y, z] = v;
  const d = y; // dot(+Y, v)
  if (d < -0.9999) return [1, 0, 0, 0];
  // axis = Y x v = (z, 0, -x)
  const qx = z, qy = 0, qz = -x, qw = 1 + d;
  const l = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / l, qy / l, qz / l, qw / l];
}

interface Particle { kind: FxKind; life: number; max: number; p: [number, number, number]; v: [number, number, number]; size: number; spin: number; o: [number, number, number]; ang: number }

export interface FxStats { alive: number; spawned: number; capacity: number }

/**
 * Pooled impact particles. Every particle is a scene entity created once (hidden below the
 * ground when idle), so a burst allocates nothing and the renderer instances them (a few draws
 * for the whole pool).
 */
export class ImpactFx {
  private readonly pools = new Map<FxKind, { ids: EntityId[]; parts: Particle[]; next: number }>();
  private readonly rand: () => number;
  spawned = 0;
  /** Particle size scale (quality tiers). */
  sizeScale = 1;
  /** Ground height for dust / debris bounce. */
  groundY = 0;

  constructor(private readonly scene: Scene | null, capacity: Partial<Record<FxKind, number>> = {}, seed = 7, private readonly prefix = "fx") {
    this.rand = rng(seed);
    const caps: Record<FxKind, number> = { spark: 48, spray: 32, dust: 32, debris: 16, ring: RING_SEGMENTS * 2, flash: 4, scorch: SCORCH_SPOKES * 2, ...capacity };
    for (const kind of Object.keys(caps) as FxKind[]) {
      const st = FX_STYLES[kind];
      const ids: EntityId[] = [];
      const parts: Particle[] = [];
      for (let i = 0; i < caps[kind]; i++) {
        const id = `${prefix}_${kind}_${i}` as EntityId;
        ids.push(id);
        parts.push({ kind, life: 0, max: 1, p: [0, -50, 0], v: [0, 0, 0], size: 0, spin: 0, o: [0, 0, 0], ang: 0 });
        scene?.add({
          id, name: id, components: {
            [Tag.Transform]: { position: [0, -50, 0], rotation: [0, 0, 0, 1], scale: [0.001, 0.001, 0.001], parent: null },
            [Tag.Mesh]: { geometry: { kind: "primitive", shape: st.shape }, material: st.unlit ? { kind: "unlit", color: [...st.color] as Vec3 } : { kind: "pbr", baseColor: [...st.color] as Vec3, metallic: 0, roughness: 0.95 }, visible: false },
          },
        });
      }
      this.pools.set(kind, { ids, parts, next: 0 });
    }
  }

  /**
   * Spawn `n` particles of `kind` at `at`, thrown around direction `dir` (unit-ish, horizontal is
   * fine: the style adds lift). `power` 0-1 scales speed and size.
   */
  burst(kind: FxKind, at: Vec3, dir: Vec3, n: number, power = 0.6): void {
    const pool = this.pools.get(kind);
    if (!pool || n <= 0) return;
    const st = FX_STYLES[kind];
    const R = this.rand;
    if (kind === "ring" || kind === "scorch") {
      // `n` rings / decals, each laid out round the impact point on the floor.
      const seg = kind === "ring" ? RING_SEGMENTS : SCORCH_SPOKES;
      const lerp = (r: [number, number]) => r[0] + (r[1] - r[0]) * R();
      for (let r = 0; r < n; r++) {
        const base = R() * Math.PI * 2;
        for (let k = 0; k < seg; k++) {
          const part = pool.parts[pool.next % pool.parts.length]!;
          pool.next++;
          this.spawned++;
          const a = base + (k / seg) * Math.PI * 2 + (kind === "scorch" ? (R() - 0.5) * 0.7 : 0);
          const y = Math.max(this.groundY + (kind === "ring" ? 0.035 : 0.006 + k * 0.0004), kind === "ring" ? at[1] : this.groundY + 0.006);
          part.o = [at[0], y, at[2]];
          part.ang = a;
          const sp = lerp(st.speed) * (0.55 + 0.45 * power);
          // Rings start a body-width out (no bright clump at the centre); cracks start at the centre.
          const r0 = kind === "ring" ? 0.4 : 0.12;
          part.p = [at[0] + Math.cos(a) * r0, y, at[2] + Math.sin(a) * r0];
          part.v = [Math.cos(a) * sp, 0, Math.sin(a) * sp];
          part.max = lerp(st.life);
          part.life = part.max;
          part.size = lerp(st.size) * (0.7 + 0.6 * power) * this.sizeScale;
          part.spin = 0.035 + R() * 0.045; // scorch crack width
        }
      }
      return;
    }
    const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const d: Vec3 = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
    for (let k = 0; k < n; k++) {
      const part = pool.parts[pool.next % pool.parts.length]!;
      pool.next++;
      this.spawned++;
      const lerp = (r: [number, number]) => r[0] + (r[1] - r[0]) * R();
      // Random direction inside the cone around d (cone = PI: any horizontal direction).
      let vx: number, vy: number, vz: number;
      if (st.cone >= Math.PI - 1e-6) {
        const a = R() * Math.PI * 2;
        vx = Math.cos(a); vz = Math.sin(a); vy = st.up + R() * 0.3;
      } else {
        const a = R() * Math.PI * 2, c = (R() * 2 - 1) * st.cone;
        // Perpendiculars of d.
        const px = -d[2], pz = d[0];
        const pl = Math.hypot(px, pz) || 1;
        const ux = px / pl, uz = pz / pl;
        const s = Math.sin(c);
        vx = d[0] * Math.cos(c) + (ux * Math.cos(a)) * s;
        vz = d[2] * Math.cos(c) + (uz * Math.cos(a)) * s;
        vy = d[1] * Math.cos(c) + Math.sin(a) * s + st.up;
      }
      const vl = Math.hypot(vx, vy, vz) || 1;
      const sp = lerp(st.speed) * (0.55 + 0.45 * power);
      part.p = [at[0], at[1], at[2]];
      part.v = [(vx / vl) * sp, (vy / vl) * sp, (vz / vl) * sp];
      part.max = lerp(st.life);
      part.life = part.max;
      part.size = lerp(st.size) * (0.7 + 0.6 * power) * this.sizeScale;
      part.spin = R() * Math.PI * 2;
    }
  }

  /** Advance (pass game dt so hit-pause / slow motion freeze the particles too, or real dt to keep them alive). */
  update(dt: number): void {
    for (const pool of this.pools.values()) {
      for (let i = 0; i < pool.parts.length; i++) {
        const q = pool.parts[i]!;
        if (q.life <= 0) continue;
        const st = FX_STYLES[q.kind];
        const id = pool.ids[i]!;
        q.life -= dt;
        const mesh = this.scene?.get(id)?.components[Tag.Mesh];
        if (q.life <= 0) {
          if (mesh) mesh.visible = false;
          this.scene?.setLocalTransform(id, [0, -50, 0], [0, 0, 0, 1], [0.001, 0.001, 0.001]);
          continue;
        }
        const damp = Math.exp(-st.drag * dt);
        q.v[0] *= damp; q.v[2] *= damp; q.v[1] = q.v[1] * damp - st.gravity * dt;
        q.p[0] += q.v[0] * dt; q.p[1] += q.v[1] * dt; q.p[2] += q.v[2] * dt;
        if (q.p[1] < this.groundY + 0.01 && (q.kind === "debris" || q.kind === "spark" || q.kind === "spray")) {
          q.p[1] = this.groundY + 0.01;
          q.v[1] = Math.abs(q.v[1]) * (q.kind === "debris" ? 0.35 : 0.15);
          q.v[0] *= 0.6; q.v[2] *= 0.6;
          if (q.kind === "spray") q.life = Math.min(q.life, 0.06);
        }
        const u = 1 - q.life / q.max;
        // Sizes are full extents (sphere / cylinder primitives are radius 1, height 2).
        const s = q.size * (st.grow[0] + (st.grow[1] - st.grow[0]) * u) * (st.shape === "box" ? 1 : 0.5);
        if (!this.scene) continue;
        if (mesh) mesh.visible = true;
        if (q.kind === "spark") {
          const sp = Math.hypot(q.v[0], q.v[1], q.v[2]) || 1;
          const len = s + sp * st.stretch;
          this.scene.setLocalTransform(id, q.p, alignY([q.v[0] / sp, q.v[1] / sp, q.v[2] / sp]), [s, len, s]);
        } else if (q.kind === "ring") {
          // A segment of the widening ring: tangential, stretched to meet its neighbours, thinning.
          const rad = Math.hypot(q.p[0] - q.o[0], q.p[2] - q.o[2]);
          const len = ((2 * Math.PI * rad) / RING_SEGMENTS) * 1.2 + 0.04;
          const th = -q.ang - Math.PI / 2;
          this.scene.setLocalTransform(id, q.p, [0, Math.sin(th / 2), 0, Math.cos(th / 2)], [len, Math.max(0.004, s * 0.35), s * 2.4]);
          // Dust catching the lamps: a little glow that fades with the segment (night scenes are dark).
          if (mesh && mesh.material.kind === "pbr") { const k = q.life / q.max, g = Math.min(1, (1 - k) / 0.25) * Math.pow(Math.max(0, k), 1.2) * 0.42; mesh.material.emissive = [g, g * 0.84, g * 0.66]; }
        } else if (q.kind === "scorch") {
          // A crack lying on the floor, radiating from the impact; it sinks away over its last 0.6 s.
          const L = q.size, w = q.spin;
          const th = Math.PI / 2 - q.ang;
          const sink = Math.max(0, 0.6 - q.life) * 0.03;
          this.scene.setLocalTransform(id, [q.o[0] + Math.cos(q.ang) * L * 0.5, q.o[1] - sink, q.o[2] + Math.sin(q.ang) * L * 0.5], [0, Math.sin(th / 2), 0, Math.cos(th / 2)], [w * (1 - 0.5 * u), 0.004, L]);
        } else if (q.kind === "debris") {
          const a = q.spin + u * 9;
          this.scene.setLocalTransform(id, q.p, [Math.sin(a / 2) * 0.6, Math.sin(a / 2) * 0.5, Math.sin(a / 2) * 0.62, Math.cos(a / 2)], [s, s * 0.6, s * 1.3]);
        } else {
          this.scene.setLocalTransform(id, q.p, [0, 0, 0, 1], [s, s, s]);
        }
      }
    }
  }

  stats(): FxStats {
    let alive = 0, capacity = 0;
    for (const pool of this.pools.values()) { capacity += pool.parts.length; for (const q of pool.parts) if (q.life > 0) alive++; }
    return { alive, spawned: this.spawned, capacity };
  }

  /** Live particles of a kind (tests). */
  live(kind: FxKind): Array<{ p: Vec3; v: Vec3; life: number }> {
    return (this.pools.get(kind)?.parts ?? []).filter((q) => q.life > 0).map((q) => ({ p: [...q.p] as Vec3, v: [...q.v] as Vec3, life: q.life }));
  }

  /** Make every particle briefly visible once (pipeline warm-up so the first hit does not hitch). */
  prewarm(): void {
    for (const [kind, pool] of this.pools) {
      const n = Math.min(2, pool.parts.length);
      this.burst(kind, [0, -3, 0], [0, 1, 0], n, 0.1);
    }
  }

  dispose(): void {
    for (const pool of this.pools.values()) for (const id of pool.ids) this.scene?.remove(id);
  }
}
