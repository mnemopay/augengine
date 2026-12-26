/**
 * Brawl camera: third person, auto-framing, for crowd fights. It follows a point between the player and the
 * crowd's centre, pulls back as the crowd spreads, keeps the player in the lower-middle of the
 * frame, and takes "punches": trauma shake (engine CameraShake), a push along the hit direction
 * and a short FOV kick. Finishers cut to a low side angle for a moment.
 *
 * Two framings:
 *  - "classic" (the default, unchanged): high and wide, the whole crowd in view.
 *  - "cinematic" (opt-in, `new BrawlCamera(scene, id, { mode: "cinematic" })`): in a fight, a close,
 *    low 3/4 over-the-shoulder two-shot of the player and their current opponent (`engage()`),
 *    sized so the fighters fill a set share of the screen height (`fill`), the pivot dropped so the
 *    hero looms; out of a fight, a closer chase camera with a shoulder offset. The action is
 *    shifted sideways off on-screen controls (`biasX`); it pulls back as more attackers close in,
 *    pushes in on counters / finishers (`pushIn()`), and picks a side / swings round so walls and
 *    props never come between the lens and the fight (the eye never leaves the arena). Shake is
 *    trauma-squared, small, and mostly turns the aim instead of moving the eye.
 *
 * Opt-in on top of "cinematic" (`frameClear: true`, the feel pass): the view is also rejected when a
 * near wall / crate / bus face would fill a share of the frame in front of the fight (`clutter()`, a
 * grid of view rays), when either fighter is hidden behind a prop or behind another body, and
 * `chase()` frames a fleeing enemy and the player together (side-on, the runner never behind the
 * player's back). `spotlight(..., { cut })` hard-cuts to the side-on two-shot and pushes in with a
 * FOV squeeze; `finisherCut(..., { auto })` picks the clear side of the slam.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";
import { CameraShake } from "../gameplay/combat.js";


/** Camera rotation looking from eye to target (-Z forward, +Y up), as the live renderer expects. */
function lookAt(eye: Vec3, target: Vec3): [number, number, number, number] {
  let fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2];
  const l = Math.hypot(fx, fy, fz) || 1;
  fx /= l; fy /= l; fz /= l;
  const z = [-fx, -fy, -fz];
  let x = [1 * z[2]! - 0 * z[1]!, 0 * z[0]! - 0 * z[2]!, 0 * z[1]! - 1 * z[0]!];
  const xl = Math.hypot(x[0]!, x[1]!, x[2]!);
  x = xl > 0 ? [x[0]! / xl, x[1]! / xl, x[2]! / xl] : [1, 0, 0];
  const y = [z[1]! * x[2]! - z[2]! * x[1]!, z[2]! * x[0]! - z[0]! * x[2]!, z[0]! * x[1]! - z[1]! * x[0]!];
  const r00 = x[0]!, r10 = x[1]!, r20 = x[2]!, r01 = y[0]!, r11 = y[1]!, r21 = y[2]!, r02 = z[0]!, r12 = z[1]!, r22 = z[2]!;
  const tr = r00 + r11 + r22;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return [(r21 - r12) / s, (r02 - r20) / s, (r10 - r01) / s, 0.25 * s]; }
  if (r00 > r11 && r00 > r22) { const s = Math.sqrt(1 + r00 - r11 - r22) * 2; return [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s]; }
  if (r11 > r22) { const s = Math.sqrt(1 + r11 - r00 - r22) * 2; return [(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s]; }
  const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
  return [(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s];
}

export const BASE_FOV = Math.PI / 3.1;

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export interface CinematicCameraOptions {
  mode?: "classic" | "cinematic";
  /** Share of the screen height the engaged fighters fill in a one-on-one (default 0.41). */
  fill?: number;
  /** Fighter height used for framing, metres (default 1.8). */
  subjectHeight?: number;
  /** Shoulder angle off the player-opponent line in a fight, radians (default 0.95: a 3/4 view that shows the exchange). */
  shoulder?: number;
  /** Sideways shift of the action, as a fraction of the half screen width; positive moves it left (default 0.16). */
  biasX?: number;
  /** Fight: pivot height (default 1.2 m, low so the hero looms) and pitch (default -0.03 rad, about level). */
  lookHeight?: number;
  pitch?: number;
  /** Fight vertical FOV, radians (default 62 degrees). */
  fightFov?: number;
  /** Free roam: distance (default 3.2 m), pivot (1.35 m), pitch (-0.17 rad), shoulder offset right (0.55 m), FOV (57 degrees). */
  exploreDistance?: number;
  exploreHeight?: number;
  explorePitch?: number;
  exploreShoulder?: number;
  exploreFov?: number;
  /** Closest and furthest camera distance (defaults 2.2 m, 7.5 m). */
  minDistance?: number;
  maxDistance?: number;
  /**
   * Feel pass (opt-in, default off = the phase-5 behaviour): also keep big flat faces out of the
   * foreground (at most `clutterLimit` of a 7 x 4 grid of view rays may hit a blocker nearer than
   * `clutterNear` x the distance to the fight, i.e. in front of the fighters or beside them; defaults
   * 0.18 and 1.0), keep BOTH fighters visible
   * (not behind a prop or another body), and allow `chase()`.
   */
  frameClear?: boolean;
  clutterLimit?: number;
  clutterNear?: number;
}

/** Spotlight options (counters): a hard cut instead of a swing, a FOV squeeze, a lower eye. */
export interface SpotlightOptions {
  /** Jump to the side-on framing on the first frame (a cut) instead of swinging there. */
  cut?: boolean;
  /** FOV squeeze at the peak, a fraction of the FOV (0.12 = 12 % tighter); default 0. */
  fovPunch?: number;
  /** Raise the pitch (radians) at the peak: the eye drops and looks up at the pair (heroic); default 0. */
  low?: number;
}

/** One end of a scripted camera move. */
export interface ShotKey { eye: Vec3; target: Vec3; fov: number }
export interface CameraShot { from: ShotKey; to: ShotKey; dur: number; hold?: number }

/** A box the camera must not see through or stand in (walls, pillars, buses...). */
export interface CameraBlocker { x: number; z: number; hw: number; hd: number; h: number }

/** Distance along a ray (origin o, unit dir d) to an axis-aligned box, or null (slab test). */
function rayBox(o: readonly number[], d: readonly number[], min: readonly number[], max: readonly number[]): number | null {
  let t0 = 0, t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    const dk = d[k]!, ok = o[k]!;
    if (Math.abs(dk) < 1e-8) { if (ok < min[k]! || ok > max[k]!) return null; continue; }
    let a = (min[k]! - ok) / dk, b = (max[k]! - ok) / dk;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0 > 0 ? t0 : null;
}

/** rayBox plus the axis of the face the ray enters through (0 x, 1 y, 2 z), or null. */
function rayBoxFace(o: readonly number[], d: readonly number[], min: readonly number[], max: readonly number[]): { t: number; axis: number } | null {
  let t0 = 0, t1 = Infinity, axis = -1;
  for (let k = 0; k < 3; k++) {
    const dk = d[k]!, ok = o[k]!;
    if (Math.abs(dk) < 1e-8) { if (ok < min[k]! || ok > max[k]!) return null; continue; }
    let a = (min[k]! - ok) / dk, b = (max[k]! - ok) / dk;
    if (a > b) [a, b] = [b, a];
    if (a > t0) { t0 = a; axis = k; }
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0 > 0 && axis >= 0 ? { t: t0, axis } : null;
}

export class BrawlCamera {
  yaw = Math.PI; // behind a player facing +Z
  pitch = -0.42;
  distance = 6.2;
  /** Player is user-steering the camera (mouse / keys): auto yaw backs off. */
  manualFor = 0;
  readonly shake = new CameraShake(7);
  private target: [number, number, number] = [0, 1, 0];
  private eye: [number, number, number] = [0, 3, 6];
  private push: [number, number, number] = [0, 0, 0];
  private fovKick = 0;
  private cut: { t: number; dur: number; yaw: number; pitch: number; distance: number; focus: Vec3; auto?: boolean; picked?: boolean } | null = null;
  fov = BASE_FOV;
  /** Viewport width / height (set by the game on resize; the cinematic framing uses it). */
  aspect = 16 / 9;
  readonly mode: "classic" | "cinematic";
  private readonly cine: Required<Omit<CinematicCameraOptions, "mode">>;
  private engaged: Vec3 | null = null;
  private side = 1;
  private push_: { t: number; dur: number; amount: number } | null = null;
  private lastPlayer: Vec3 | null = null;
  private heading = Math.PI;
  private fightK = 0;
  private baseFov = BASE_FOV;
  /** Cinematic: the current opponent's feet (null out of a fight), for tests and HUD. */
  opponent: Vec3 | null = null;
  /** Cinematic free roam: the player's facing (yaw, forward = (sin, cos)); when standing still the camera settles behind it. */
  facing: number | null = null;

  constructor(private readonly scene: Scene, readonly id: EntityId, opts: CinematicCameraOptions = {}) {
    this.mode = opts.mode ?? "classic";
    const deg = Math.PI / 180;
    this.cine = {
      fill: opts.fill ?? 0.41,
      subjectHeight: opts.subjectHeight ?? 1.8,
      shoulder: opts.shoulder ?? 0.95,
      biasX: opts.biasX ?? 0.16,
      lookHeight: opts.lookHeight ?? 1.2,
      pitch: opts.pitch ?? -0.03,
      fightFov: opts.fightFov ?? 62 * deg,
      exploreDistance: opts.exploreDistance ?? 3.2,
      exploreHeight: opts.exploreHeight ?? 1.35,
      explorePitch: opts.explorePitch ?? -0.17,
      exploreShoulder: opts.exploreShoulder ?? 0.55,
      exploreFov: opts.exploreFov ?? 57 * deg,
      minDistance: opts.minDistance ?? 2.2,
      maxDistance: opts.maxDistance ?? 7.5,
      frameClear: opts.frameClear ?? false,
      clutterLimit: opts.clutterLimit ?? 0.18,
      clutterNear: opts.clutterNear ?? 1.0,
    };
    if (this.mode === "cinematic") {
      this.pitch = this.cine.explorePitch;
      this.distance = this.cine.exploreDistance;
      this.baseFov = this.cine.exploreFov;
      this.fov = this.baseFov;
      // Trauma-squared shake (CameraShake already squares it), small and smooth: ~4 cm at full trauma.
      this.shake.maxOffset = 0.04;
      this.shake.decay = 1.5;
      this.shake.frequency = 18;
    }
  }

  private shot: { t: number; s: CameraShot } | null = null;

  /**
   * A scripted move (intros, victory close-ups): eye / target / FOV ease from `from` to `to` over
   * `dur` s, then hold for `hold` s, then normal framing resumes. Works in both modes.
   */
  playShot(s: CameraShot): void {
    this.shot = { t: 0, s };
  }

  get shotPlaying(): boolean {
    return this.shot !== null;
  }

  /** Cinematic: the opponent the player is fighting (feet), or null. */
  engage(target: Vec3 | null): void {
    this.engaged = target ? [target[0], target[1], target[2]] : null;
  }

  private spot: { t: number; dur: number; push: number; cut: boolean; fov: number; low: number; cutDone: boolean } | null = null;
  private chaseTarget: Vec3 | null = null;

  /**
   * Cinematic + `frameClear` (feel pass): a target to keep in frame with the player when nobody is in
   * fighting range - a fleeing / cowering enemy. The camera frames both from the side of the run so
   * the runner is never hidden behind the player's back. null ends it.
   */
  chase(target: Vec3 | null): void {
    this.chaseTarget = target ? [target[0], target[1], target[2]] : null;
  }

  /**
   * Cinematic (phase 5): hold BOTH fighters in frame for `dur` s, side-on, through a counter or a
   * launch: the eye swings to ~90 degrees off the player-opponent line (whichever side is nearer),
   * aims at their midpoint, and stays far enough back for both of them as the opponent is knocked
   * away, with a gentle push-in. Keep calling `engage()` with that opponent (even while they fall);
   * the crowd does not pull the frame back meanwhile.
   */
  spotlight(dur = 1.1, push = 0.1, o: SpotlightOptions = {}): void {
    this.spot = { t: 0, dur: Math.max(0.2, dur), push: Math.max(0, Math.min(0.45, push)), cut: !!o.cut, fov: Math.max(0, Math.min(0.3, o.fovPunch ?? 0)), low: Math.max(0, Math.min(0.2, o.low ?? 0)), cutDone: false };
  }

  /** Spotlight envelope 0-1 (ramps in over the first quarter, out over the last 30 %); 0 without one. */
  private spotW(): number {
    const s = this.spot;
    if (!s) return 0;
    const u = s.t / s.dur;
    return s.cut ? (u > 0.7 ? Math.max(0, (1 - u) / 0.3) : Math.min(1, u / 0.12)) : u < 0.25 ? u / 0.25 : u > 0.7 ? Math.max(0, (1 - u) / 0.3) : 1;
  }

  /** A spotlight is running (tests, HUD). */
  get spotlit(): boolean {
    return this.spot !== null;
  }

  /**
   * Cinematic: push in for `dur` seconds (counters, finishers, the last enemy of a wave). `amount`
   * 0-1 is the share of the distance taken off at the peak (capped at 0.45).
   */
  pushIn(amount: number, dur = 0.6): void {
    const a = Math.max(0, Math.min(0.45, amount));
    if (this.push_ && this.push_.amount > a && this.push_.t < this.push_.dur * 0.6) return;
    this.push_ = { t: 0, dur: Math.max(0.1, dur), amount: a };
  }

  /** Current push-in (0 = none). */
  get pushAmount(): number {
    const p = this.push_;
    if (!p) return 0;
    const u = p.t / p.dur;
    const w = u < 0.18 ? u / 0.18 : u > 0.65 ? Math.max(0, (1 - u) / 0.35) : 1;
    return p.amount * w * w * (3 - 2 * w);
  }

  /** The look-at point (tests, probes). */
  get lookAt(): Vec3 {
    return [this.target[0], this.target[1], this.target[2]];
  }

  static entity(id: EntityId) {
    return {
      id,
      name: "camera",
      components: {
        [Tag.Transform]: { position: [0, 3, 6] as Vec3, rotation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as Vec3, parent: null },
        [Tag.Camera]: { fovY: BASE_FOV, near: 0.1, far: 120, active: true },
      },
    };
  }

  /** Horizontal forward of the view (where "up" on the stick walks). */
  get forward(): Vec3 {
    return [-Math.sin(this.yaw), 0, -Math.cos(this.yaw)];
  }
  get right(): Vec3 {
    return [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
  }
  get position(): Vec3 {
    return this.eye;
  }

  /** A hit: trauma, a push along the blow, a FOV kick. */
  punch(trauma: number, dirX: number, dirZ: number, fovPunch?: number): void {
    this.shake.add(trauma);
    const pushK = this.mode === "cinematic" ? 0.12 : 0.35;
    this.push[0] += dirX * trauma * pushK;
    this.push[2] += dirZ * trauma * pushK;
    this.fovKick = Math.max(this.fovKick, fovPunch ?? trauma * 0.09);
  }

  private pinned: { eye: Vec3; target: Vec3 } | null = null;

  /** Hold the camera at a fixed eye / target (cutscenes, screenshots) until `unpin()`. Shake still applies. */
  pin(eye: Vec3, target: Vec3): void {
    this.pinned = { eye, target };
  }

  unpin(): void {
    this.pinned = null;
  }

  /**
   * Cut to a low side angle on `focus` (finishers). Opt-in `o`: a closer / lower framing
   * (`distance`, `pitch`) and `auto` - try the given side, then the opposite one and a few angles
   * between, and take the first the walls and props leave clear (cinematic only).
   */
  finisherCut(focus: Vec3, sideYaw: number, dur = 1.0, o: { distance?: number; pitch?: number; auto?: boolean } = {}): void {
    this.cut = { t: 0, dur, yaw: sideYaw, pitch: o.pitch ?? -0.12, distance: o.distance ?? 3.6, focus, auto: !!o.auto };
  }

  /**
   * `player`: feet. `crowd`: feet of enemies still fighting. `dt`: real (unscaled) frame time.
   */
  update(player: Vec3, crowd: Vec3[], dt: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, occluders: ReadonlyArray<{ x: number; z: number; hw: number; hd: number; h: number }> = []): void {
    if (this.shot) {
      const sh = this.shot;
      sh.t += dt;
      const S = sh.s;
      const u = Math.min(1, sh.t / Math.max(1e-3, S.dur));
      const e = u * u * (3 - 2 * u);
      const L = (a: Vec3, b: Vec3): [number, number, number] => [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
      this.eye = L(S.from.eye, S.to.eye);
      const tg = L(S.from.target, S.to.target);
      this.target[0] = tg[0]; this.target[1] = tg[1]; this.target[2] = tg[2];
      this.baseFov = S.from.fov + (S.to.fov - S.from.fov) * e;
      if (sh.t >= S.dur + (S.hold ?? 0)) {
        this.shot = null;
        // Hand back without a jump: start the framing from where the shot ended.
        const dx = this.eye[0] - this.target[0], dz = this.eye[2] - this.target[2];
        this.yaw = Math.atan2(dx, dz);
        this.distance = Math.hypot(dx, this.eye[1] - this.target[1], dz);
        if (this.mode === "classic") this.baseFov = BASE_FOV;
      }
      this.writeCamera(dt, this.mode === "cinematic" ? 2.5 : 0.5);
      return;
    }
    if (this.mode === "cinematic") { this.updateCinematic(player, crowd, dt, bounds, occluders); return; }
    this.manualFor = Math.max(0, this.manualFor - dt);
    // Framing: centre of the nearby crowd, weighted toward the player.
    let cx = 0, cz = 0, k = 0, spread = 0;
    for (const c of crowd) {
      const d = Math.hypot(c[0] - player[0], c[2] - player[2]);
      if (d > 9) continue;
      const w = 1 / (1 + d * 0.3);
      cx += c[0] * w; cz += c[2] * w; k += w;
      spread = Math.max(spread, d);
    }
    const fx = k > 0 ? player[0] * 0.6 + (cx / k) * 0.4 : player[0];
    const fz = k > 0 ? player[2] * 0.6 + (cz / k) * 0.4 : player[2];
    const wantDist = 5.6 + Math.min(3, spread * 0.32);
    this.distance += (wantDist - this.distance) * (1 - Math.exp(-2.5 * dt));
    // Auto yaw: keep the alley's long axis in view (look along it from behind the player),
    // gently, unless the player is steering the camera.
    if (this.manualFor <= 0 && k > 0) {
      const toCrowd = Math.atan2(-(cx / k - player[0]), -(cz / k - player[2]));
      let d = toCrowd - this.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.yaw += d * (1 - Math.exp(-0.6 * dt));
    }
    let yaw = this.yaw, pitch = this.pitch, distance = this.distance;
    let focus: Vec3 = [fx, player[1] + 1.15, fz];
    if (this.cut) {
      this.cut.t += dt;
      const u = this.cut.t / this.cut.dur;
      const w = u < 0.15 ? u / 0.15 : u > 0.75 ? Math.max(0, (1 - u) / 0.25) : 1;
      const e = w * w * (3 - 2 * w);
      let dy = this.cut.yaw - yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      yaw += dy * e;
      pitch += (this.cut.pitch - pitch) * e;
      distance += (this.cut.distance - distance) * e;
      focus = [focus[0] + (this.cut.focus[0] - focus[0]) * e, focus[1] + (1.0 - focus[1]) * e * 0.5, focus[2] + (this.cut.focus[2] - focus[2]) * e];
      if (u >= 1) this.cut = null;
    }
    const kk = 1 - Math.exp(-9 * dt);
    const t = this.target;
    t[0] += (focus[0] - t[0]) * kk;
    t[1] += (focus[1] - t[1]) * kk;
    t[2] += (focus[2] - t[2]) * kk;
    const cp = Math.cos(pitch);
    const dir: [number, number, number] = [Math.sin(yaw) * cp, -Math.sin(pitch), Math.cos(yaw) * cp];
    // Pull in in front of any prop (pillar, crates, generator) between the fight and the lens.
    for (const o of occluders) {
      const hit = rayBox(t, dir, [o.x - o.hw - 0.15, 0, o.z - o.hd - 0.15], [o.x + o.hw + 0.15, o.h, o.z + o.hd + 0.15]);
      if (hit !== null && hit < distance) distance = Math.max(1.4, hit - 0.25);
    }
    let eye: [number, number, number] = [t[0] + dir[0] * distance, t[1] + dir[1] * distance, t[2] + dir[2] * distance];
    if (this.pinned) {
      eye = [...this.pinned.eye] as [number, number, number];
      t[0] = this.pinned.target[0]; t[1] = this.pinned.target[1]; t[2] = this.pinned.target[2];
    }
    // Stay inside the alley walls (a cheap camera collision for a box-shaped arena).
    if (!this.pinned) {
    eye[0] = Math.max(bounds.minX + 0.4, Math.min(bounds.maxX - 0.4, eye[0]));
    eye[2] = Math.max(bounds.minZ - 1.5, Math.min(bounds.maxZ + 1.5, eye[2]));
    eye[1] = Math.max(0.6, Math.min(6.6, eye[1]));
    }
    this.eye = eye;
    this.writeCamera(dt, 0.5);
  }

  /** Punch (decaying push + trauma shake), FOV kick and the scene write. `aimShare`: how much of the shake also moves the aim point. */
  private writeCamera(dt: number, aimShare: number): void {
    const eye = this.eye, t = this.target;
    const s = this.shake.update(dt);
    const pd = Math.exp(-14 * dt);
    this.push[0] *= pd; this.push[2] *= pd;
    const px = this.push[0] + s[0], py = s[1], pz = this.push[2] + s[2];
    const pos: Vec3 = [eye[0] + px, eye[1] + py, eye[2] + pz];
    this.scene.setLocalTransform(this.id, pos, lookAt(pos, [t[0] + px * aimShare, t[1] + py * aimShare, t[2] + pz * aimShare]), [1, 1, 1]);
    this.fovKick *= Math.exp(-10 * dt);
    this.fov = this.baseFov * (1 - this.fovKick);
    const cam = this.scene.get(this.id)?.components[Tag.Camera];
    if (cam) cam.fovY = this.fov;
  }

  // -- cinematic ------------------------------------------------------------------------------

  /** People the lens must not sit in or look through (phase 5): set per update from the crowd minus the opponent. */
  private people: ReadonlyArray<Vec3> = [];
  /** frameClear: points that must be visible from the eye (the player's and the opponent's chests), and every body that can hide them. */
  private subjects: Vec3[] = [];
  private bodies: Vec3[] = [];

  /**
   * Share (0-1) of a 7 x 4 grid of view rays from `eye` toward `look` that hit a blocker nearer than
   * `near` metres (default `clutterNear` x the distance to `look`): how much of the frame a wall, a
   * crate stack or a bus side fills in FRONT of / beside the fight. A face the ray only grazes (a wall
   * receding along the view) counts out to 1.6x that: it smears across the frame however far it is.
   * A backdrop square to the view behind the fighters does not count. The floor is not a blocker.
   * Pure geometry (boxes from the ground to their height).
   */
  clutter(eye: Vec3, look: Vec3, blockers: ReadonlyArray<CameraBlocker>, near?: number, fovY = this.baseFov): number {
    let fx = look[0] - eye[0], fy = look[1] - eye[1], fz = look[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    const lim = near ?? fl * this.cine.clutterNear;
    // right = f x up, up' = right x f
    let rx = -fz, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
    const th = Math.tan(fovY / 2), tw = th * this.aspect;
    let hits = 0;
    const COLS = 7, ROWS = 4;
    for (let i = 0; i < COLS; i++) {
      const sx = (-1 + (2 * i + 1) / COLS) * tw;
      for (let j = 0; j < ROWS; j++) {
        const sy = (-1 + (2 * j + 1) / ROWS) * th;
        const dx = fx + rx * sx + ux * sy, dy = fy + uy * sy, dz = fz + rz * sx + uz * sy;
        const dl = Math.hypot(dx, dy, dz) || 1;
        const d = [dx / dl, dy / dl, dz / dl];
        for (const o of blockers) {
          const h = rayBoxFace(eye, d, [o.x - o.hw, 0, o.z - o.hd], [o.x + o.hw, o.h, o.z + o.hd]);
          if (h !== null && (h.t < lim || (h.t < lim * 1.6 && Math.abs(d[h.axis]!) < 0.5))) { hits++; break; }
        }
      }
    }
    return hits / (COLS * ROWS);
  }

  /** frameClear: every subject point is visible from `eye` (no prop face, no other body in the way). */
  private subjectsVisible(eye: Vec3, blockers: ReadonlyArray<CameraBlocker>): boolean {
    for (const s of this.subjects) {
      const dx = s[0] - eye[0], dy = s[1] - eye[1], dz = s[2] - eye[2];
      const L = Math.hypot(dx, dy, dz) || 1;
      const d = [dx / L, dy / L, dz / L];
      for (const o of blockers) {
        const hit = rayBox(eye, d, [o.x - o.hw, 0, o.z - o.hd], [o.x + o.hw, o.h, o.z + o.hd]);
        if (hit !== null && hit < L - 0.25) return false;
      }
      const sl2 = dx * dx + dz * dz;
      if (sl2 < 1e-6) continue;
      for (const b of this.bodies) {
        if (Math.hypot(b[0] - s[0], b[2] - s[2]) < 0.3) continue; // the subject's own body
        const u = ((b[0] - eye[0]) * dx + (b[2] - eye[2]) * dz) / sl2;
        if (u < 0.05 || u > 0.92) continue;
        const px = eye[0] + dx * u - b[0], pz = eye[2] + dz * u - b[2];
        if (px * px + pz * pz < 0.34 * 0.34) return false;
      }
    }
    return true;
  }

  /** True if an eye at `eye` looking at `at` is inside the arena and nothing blocks the view (`strict`: and the frameClear checks pass). */
  private clearView(at: Vec3, eye: Vec3, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, blockers: ReadonlyArray<CameraBlocker>, strict = false): boolean {
    const m = 0.35;
    if (eye[0] < bounds.minX + m || eye[0] > bounds.maxX - m || eye[2] < bounds.minZ - 1.5 || eye[2] > bounds.maxZ + 1.5) return false;
    // Not hugging a pillar / bus / stall (it would fill a third of the frame), except long walls
    // (the arena's own sides are kept out by the bounds check above).
    for (const o of blockers) {
      if (o.hd > 4 || o.hw > 4) continue;
      const dx = Math.max(Math.abs(eye[0] - o.x) - o.hw, 0), dz = Math.max(Math.abs(eye[2] - o.z) - o.hd, 0);
      if (dx * dx + dz * dz < 0.75 * 0.75) return false;
    }
    // Not inside the crowd, and nobody standing between the lens and the fight (a face filling the frame).
    for (const c of this.people) {
      const ex = eye[0] - c[0], ez = eye[2] - c[2];
      if (ex * ex + ez * ez < 0.9 * 0.9) return false;
      const sx = at[0] - eye[0], sz = at[2] - eye[2], sl2 = sx * sx + sz * sz;
      if (sl2 < 1e-6) continue;
      const u = Math.max(0, Math.min(1, ((c[0] - eye[0]) * sx + (c[2] - eye[2]) * sz) / sl2));
      if (u > 0.85) continue; // beyond the look point: background, fine
      const px = eye[0] + sx * u - c[0], pz = eye[2] + sz * u - c[2];
      if (px * px + pz * pz < 0.45 * 0.45) return false;
    }
    for (const yOff of [0, -0.7]) {
      const o0 = [at[0], at[1] + yOff, at[2]];
      const dx = eye[0] - o0[0]!, dy = eye[1] - o0[1]!, dz = eye[2] - o0[2]!;
      const L = Math.hypot(dx, dy, dz) || 1;
      const d = [dx / L, dy / L, dz / L];
      for (const o of blockers) {
        const hit = rayBox(o0, d, [o.x - o.hw - 0.2, 0, o.z - o.hd - 0.2], [o.x + o.hw + 0.2, o.h, o.z + o.hd + 0.2]);
        if (hit !== null && hit < L) return false;
      }
    }
    if (strict && this.cine.frameClear) {
      if (!this.subjectsVisible(eye, blockers)) return false;
      if (this.clutter(eye, at, blockers) > this.cine.clutterLimit) return false;
    }
    return true;
  }

  private updateCinematic(player: Vec3, crowd: Vec3[], dt: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, blockers: ReadonlyArray<CameraBlocker>): void {
    const C = this.cine;
    this.manualFor = Math.max(0, this.manualFor - dt);
    if (this.push_) { this.push_.t += dt; if (this.push_.t >= this.push_.dur) this.push_ = null; }
    if (this.spot) { this.spot.t += dt; if (this.spot.t >= this.spot.dur) this.spot = null; }
    const spot = this.spot;
    // Who we are fighting: the engaged opponent if close, else the nearest of the crowd.
    let opp: Vec3 | null = this.engaged && Math.hypot(this.engaged[0] - player[0], this.engaged[2] - player[2]) < (spot ? 10 : 6.5) ? this.engaged : null;
    if (!opp) {
      let bd = 4.5;
      for (const c of crowd) { const d = Math.hypot(c[0] - player[0], c[2] - player[2]); if (d < bd) { bd = d; opp = c; } }
    }
    this.opponent = opp ? [opp[0], opp[1], opp[2]] : null;
    this.people = crowd.filter((c) => !opp || Math.hypot(c[0] - opp[0], c[2] - opp[2]) > 0.3);
    // frameClear: a fleeing enemy out of fighting range is framed with the player (chase()).
    const chase = C.frameClear && !opp && this.chaseTarget && Math.hypot(this.chaseTarget[0] - player[0], this.chaseTarget[2] - player[2]) < 16 ? this.chaseTarget : null;
    const other = opp ?? chase;
    this.subjects = C.frameClear && other ? [[player[0], player[1] + 1.15, player[2]], [other[0], other[1] + 1.15, other[2]]] : [];
    this.bodies = C.frameClear ? [player, ...crowd, ...(chase ? [chase] : [])] : [];
    // Blend explore <-> fight over ~0.5 s (pivot, pitch, FOV).
    this.fightK += ((other ? 1 : 0) - this.fightK) * (1 - Math.exp(-5 * dt));
    const fk = this.fightK;
    this.baseFov = C.exploreFov + (C.fightFov - C.exploreFov) * fk;
    // Spotlight FOV squeeze (opt-in): the lens tightens with the push-in.
    const sw = this.spotW();
    if (spot && opp) this.baseFov *= 1 - spot.fov * sw;
    const tanH = Math.tan(this.baseFov / 2);
    // Heading from motion, for the free-roam chase framing.
    if (this.lastPlayer && dt > 0) {
      const vx = (player[0] - this.lastPlayer[0]) / dt, vz = (player[2] - this.lastPlayer[2]) / dt;
      if (Math.hypot(vx, vz) > 0.6) this.heading = Math.atan2(-vx, -vz);
      else if (this.facing !== null) this.heading = this.facing + Math.PI;
    }
    this.lastPlayer = [player[0], player[1], player[2]];
    const push = this.pushAmount;
    let wantYaw = this.yaw, wantDist: number, look: Vec3, pitch: number;
    if (opp && spot) {
      // Spotlight: side-on two-shot of the player and the opponent, both kept in frame.
      const ax = opp[0] - player[0], az = opp[2] - player[2];
      const sep = Math.hypot(ax, az) || 1;
      const back = Math.atan2(-ax / sep, -az / sep);
      look = [player[0] + ax * 0.5, player[1] + C.lookHeight * 0.92 - spot.low * sw * 1.2, player[2] + az * 0.5];
      pitch = C.pitch + spot.low * sw;
      wantDist = C.subjectHeight / (2 * tanH * C.fill * 0.92);
      // Both fighters plus a margin across the frame (the frame is shifted off the buttons by biasX).
      const fit = (sep * 0.5 + 0.75) / (tanH * this.aspect * (0.8 - C.biasX));
      // A cut spotlight pushes in on the pair and only widens again as far as both need; the
      // swinging one (phase 5) scales the whole framing.
      if (spot.cut) wantDist = Math.max(wantDist * (1 - spot.push * sw), fit);
      else wantDist = Math.max(wantDist, fit) * (1 - spot.push * sw);
      if (this.manualFor <= 0) {
        // The side-on angle nearer to where the lens is, unless the crowd / a prop blocks it.
        const a0 = back + Math.PI / 2, a1 = back - Math.PI / 2;
        const near0 = Math.abs(wrapAngle(a0 - this.yaw)) <= Math.abs(wrapAngle(a1 - this.yaw));
        const cp = Math.cos(pitch);
        const eyeFor = (y: number): Vec3 => [look[0] + Math.sin(y) * cp * wantDist, look[1] - Math.sin(pitch) * wantDist, look[2] + Math.cos(y) * cp * wantDist];
        const first = near0 ? a0 : a1, second = near0 ? a1 : a0;
        wantYaw = this.clearView(look, eyeFor(first), bounds, blockers, true) || !this.clearView(look, eyeFor(second), bounds, blockers, true) ? first : second;
      }
    } else if (chase) {
      // Chase (frameClear): the player and the runner from the side of the run, both in frame,
      // the eye a little higher so the runner reads over the player's shoulder.
      const ax = chase[0] - player[0], az = chase[2] - player[2];
      const sep = Math.hypot(ax, az) || 1;
      const back = Math.atan2(-ax / sep, -az / sep);
      look = [player[0] + ax * 0.45, player[1] + C.lookHeight * 0.95, player[2] + az * 0.45];
      pitch = C.pitch - 0.1;
      wantDist = Math.max(C.subjectHeight / (2 * tanH * C.fill), (sep * 0.5 + 0.9) / (tanH * this.aspect * (0.8 - C.biasX)));
      if (this.manualFor <= 0) {
        const a0 = back + this.side * 0.75, a1 = back - this.side * 0.75;
        if (Math.abs(wrapAngle(a1 - this.yaw)) + 0.35 < Math.abs(wrapAngle(a0 - this.yaw))) this.side = -this.side;
        wantYaw = back + this.side * 0.75;
      }
    } else if (opp) {
      const ax = opp[0] - player[0], az = opp[2] - player[2];
      const sep = Math.hypot(ax, az) || 1;
      const back = Math.atan2(-ax / sep, -az / sep);
      look = [player[0] + ax * 0.4, player[1] + C.lookHeight, player[2] + az * 0.4];
      pitch = C.pitch;
      // Distance that makes the pair fill C.fill of the screen height (measured at the look point).
      wantDist = C.subjectHeight / (2 * tanH * C.fill);
      // Pull back for the group: everyone within 6 m of the player should fit across the frame.
      let reach = sep * 0.6, near = 0;
      for (const c of crowd) {
        const d = Math.hypot(c[0] - player[0], c[2] - player[2]);
        if (d > 6) continue;
        near++;
        reach = Math.max(reach, Math.hypot(c[0] - look[0], c[2] - look[2]));
      }
      wantDist = Math.max(wantDist, (reach + 0.5) / (tanH * this.aspect * 0.85), wantDist * (1 + 0.1 * Math.max(0, near - 1)));
      if (this.manualFor <= 0) {
        // Shoulder side: stay on the current one unless the other is clearly closer to where we are.
        const a0 = back + this.side * C.shoulder, a1 = back - this.side * C.shoulder;
        if (Math.abs(wrapAngle(a1 - this.yaw)) + 0.35 < Math.abs(wrapAngle(a0 - this.yaw))) this.side = -this.side;
        wantYaw = back + this.side * C.shoulder;
      }
    } else {
      // Free roam: behind the player's heading, the pivot over the right shoulder.
      const rx0 = Math.cos(this.yaw), rz0 = -Math.sin(this.yaw);
      look = [player[0] + rx0 * C.exploreShoulder, player[1] + C.exploreHeight, player[2] + rz0 * C.exploreShoulder];
      wantDist = C.exploreDistance;
      pitch = C.explorePitch;
      if (this.manualFor <= 0) wantYaw = this.heading;
    }
    wantDist *= 1 - push;
    pitch += (0.04 - pitch) * Math.min(1, push * 2.5);
    look = [look[0], look[1] - 0.2 * (push / 0.45), look[2]];
    wantDist = Math.max(C.minDistance, Math.min(chase ? C.maxDistance + 2 : C.maxDistance, wantDist));
    // Walls and props: if the wanted view is blocked, swing round (nearest clear yaw), else pull in.
    // frameClear: first look for a view that also keeps big faces out of the foreground and both
    // fighters visible; only if none exists fall back to the plain clearance (phase 5).
    const eyeAt = (yaw: number, dist: number, p: number): Vec3 => {
      const cp = Math.cos(p);
      return [look[0] + Math.sin(yaw) * cp * dist, look[1] - Math.sin(p) * dist, look[2] + Math.cos(yaw) * cp * dist];
    };
    // frameClear judges the view the lens will really have: aimed off the buttons by biasX.
    const strictOk = (yaw: number, dist: number): boolean => {
      const sh = C.biasX * dist * tanH * this.aspect * Math.max(fk, other ? 1 : 0);
      const at: Vec3 = [look[0] + Math.cos(yaw) * sh, look[1], look[2] - Math.sin(yaw) * sh];
      const cp = Math.cos(pitch);
      return this.clearView(at, [at[0] + Math.sin(yaw) * cp * dist, at[1] - Math.sin(pitch) * dist, at[2] + Math.cos(yaw) * cp * dist], bounds, blockers, true);
    };
    const STEPS = [0.2, -0.2, 0.4, -0.4, 0.65, -0.65, 0.9, -0.9, 1.2, -1.2, 1.6, -1.6, 2.1, -2.1, 2.6, -2.6, Math.PI];
    if (this.manualFor <= 0 && C.frameClear && !strictOk(wantYaw, wantDist)) {
      let found = false;
      // The current view first (no swing for a marginal case; never during a spotlight, which must
      // get to its side-on angle), then the nearest clear yaw, then pulled in.
      if (!(spot && opp) && Math.abs(wrapAngle(this.yaw - wantYaw)) < 1.3 && strictOk(this.yaw, wantDist)) { wantYaw = this.yaw; found = true; }
      for (const step of STEPS) {
        if (found) break;
        const y = wantYaw + step * this.side;
        if (strictOk(y, wantDist)) { wantYaw = y; found = true; }
      }
      for (let d = wantDist - 0.4; !found && d >= C.minDistance; d -= 0.4) {
        for (const step of [0, ...STEPS.slice(0, 8)]) {
          const y = wantYaw + step * this.side;
          if (strictOk(y, d)) { wantYaw = y; wantDist = d; found = true; break; }
        }
      }
    }
    if (this.manualFor <= 0 && !this.clearView(look, eyeAt(wantYaw, wantDist, pitch), bounds, blockers)) {
      let found = false;
      for (const step of STEPS) {
        const y = wantYaw + step * this.side;
        if (this.clearView(look, eyeAt(y, wantDist, pitch), bounds, blockers)) { wantYaw = y; found = true; break; }
      }
      if (!found) {
        for (let d = wantDist; d >= C.minDistance; d -= 0.25) if (this.clearView(look, eyeAt(wantYaw, d, pitch), bounds, blockers)) { wantDist = d; break; }
      }
    }
    // Smooth toward the wanted framing (a cut spotlight jumps there on its first frame).
    const cutNow = !!(spot && opp && spot.cut && !spot.cutDone);
    if (spot && opp && spot.cut) spot.cutDone = true;
    const kYaw = cutNow ? 1 : 1 - Math.exp(-(spot && opp ? 7 : other ? 4 : 2.4) * dt), kD = cutNow ? 1 : 1 - Math.exp(-(push > 0 || spot ? 10 : 3.2) * dt), kL = cutNow ? 1 : 1 - Math.exp(-(spot ? 12 : 8) * dt);
    this.yaw += wrapAngle(wantYaw - this.yaw) * kYaw;
    this.distance += (wantDist - this.distance) * kD;
    this.pitch += (pitch - this.pitch) * kD;
    // Shift the aim sideways so the action sits off the on-screen controls.
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const shift = C.biasX * this.distance * tanH * this.aspect * fk;
    const want: Vec3 = [look[0] + rx * shift, look[1], look[2] + rz * shift];
    let focus = want, yaw = this.yaw, pt = this.pitch, distance = this.distance;
    if (this.cut?.auto && !this.cut.picked) {
      // Finisher (auto): the first side the walls and props leave clear.
      const f = this.cut.focus, at: Vec3 = [f[0], 1.0, f[2]];
      const cpp = Math.cos(this.cut.pitch);
      for (const dy of [0, Math.PI, 0.5, -0.5, Math.PI + 0.5, Math.PI - 0.5, 1.0, -1.0]) {
        const y = this.cut.yaw + dy;
        const e: Vec3 = [at[0] + Math.sin(y) * cpp * this.cut.distance, at[1] - Math.sin(this.cut.pitch) * this.cut.distance, at[2] + Math.cos(y) * cpp * this.cut.distance];
        if (this.clearView(at, e, bounds, blockers, true)) { this.cut.yaw = y; break; }
      }
      this.cut.picked = true;
    }
    if (this.cut) {
      this.cut.t += dt;
      const u = this.cut.t / this.cut.dur;
      const w = u < 0.15 ? u / 0.15 : u > 0.75 ? Math.max(0, (1 - u) / 0.25) : 1;
      const e = w * w * (3 - 2 * w);
      yaw += wrapAngle(this.cut.yaw - yaw) * e;
      pt += (this.cut.pitch - pt) * e;
      distance += (this.cut.distance - distance) * e;
      focus = [want[0] + (this.cut.focus[0] - want[0]) * e, want[1] + (1.0 - want[1]) * e * 0.5, want[2] + (this.cut.focus[2] - want[2]) * e];
      if (u >= 1) this.cut = null;
    }
    const t = this.target;
    t[0] += (focus[0] - t[0]) * kL;
    t[1] += (focus[1] - t[1]) * kL;
    t[2] += (focus[2] - t[2]) * kL;
    const cp = Math.cos(pt);
    const dir: [number, number, number] = [Math.sin(yaw) * cp, -Math.sin(pt), Math.cos(yaw) * cp];
    // Hard guarantee: never inside a blocker or past a wall (shorten along the ray).
    for (const o of blockers) {
      const hit = rayBox(t, dir, [o.x - o.hw - 0.15, 0, o.z - o.hd - 0.15], [o.x + o.hw + 0.15, o.h, o.z + o.hd + 0.15]);
      if (hit !== null && hit < distance) distance = Math.max(1.2, hit - 0.2);
    }
    const lim = (lo: number, hi: number, o: number, d: number): number => (d > 1e-6 ? (hi - o) / d : d < -1e-6 ? (lo - o) / d : Infinity);
    distance = Math.max(0.8, Math.min(distance, lim(bounds.minX + 0.3, bounds.maxX - 0.3, t[0], dir[0]), lim(bounds.minZ - 1.5, bounds.maxZ + 1.5, t[2], dir[2])));
    let eye: [number, number, number] = [t[0] + dir[0] * distance, t[1] + dir[1] * distance, t[2] + dir[2] * distance];
    if (this.pinned) {
      eye = [...this.pinned.eye] as [number, number, number];
      t[0] = this.pinned.target[0]; t[1] = this.pinned.target[1]; t[2] = this.pinned.target[2];
    }
    eye[1] = Math.max(0.5, Math.min(6.6, eye[1]));
    this.eye = eye;
    // Close up, positional shake reads as wobble: the shake mostly turns the aim (~1.5 degrees at full trauma).
    this.writeCamera(dt, 2.5);
  }

  /**
   * Off-screen indicator for a world point: null when it is on screen (inside `margin` px);
   * otherwise where on the screen edge to draw a chevron and the angle (radians, 0 = pointing
   * right, clockwise, screen space) it should point.
   */
  offscreen(p: Vec3, width: number, height: number, margin = 28): { x: number; y: number; angle: number } | null {
    const eye = this.eye, t = this.target;
    const fx = t[0] - eye[0], fy = t[1] - eye[1], fz = t[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const f = [fx / fl, fy / fl, fz / fl];
    let rx = -f[2]!, rz = f[0]!;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2];
    const z = dx * f[0]! + dy * f[1]! + dz * f[2]!;
    const pr = this.project(p, width, height);
    if (pr && z > 0.1 && pr[0] >= margin && pr[0] <= width - margin && pr[1] >= margin && pr[1] <= height - margin) return null;
    // Direction on the ground plane relative to the view: x = right, y = forward (screen up).
    const sx = dx * rx + dz * rz, sy = dx * f[0]! + dz * f[2]!;
    const ang = Math.atan2(-sy, sx);
    const cx = width / 2, cy = height / 2;
    const ux = Math.cos(ang), uy = Math.sin(ang);
    const kx = ux !== 0 ? (cx - margin) / Math.abs(ux) : Infinity, ky = uy !== 0 ? (cy - margin) / Math.abs(uy) : Infinity;
    const k = Math.min(kx, ky);
    return { x: cx + ux * k, y: cy + uy * k, angle: ang };
  }

  /** Project a world point to CSS pixels (null when behind the camera). */
  project(p: Vec3, width: number, height: number): [number, number] | null {
    const eye = this.eye, t = this.target;
    const fx = t[0] - eye[0], fy = t[1] - eye[1], fz = t[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    const f = [fx / fl, fy / fl, fz / fl];
    // right = f x up, up' = right x f
    let rx = f[1]! * 0 - f[2]! * 1, ry = f[2]! * 0 - f[0]! * 0, rz = f[0]! * 1 - f[1]! * 0;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;
    const ux = ry * f[2]! - rz * f[1]!, uy = rz * f[0]! - rx * f[2]!, uz = rx * f[1]! - ry * f[0]!;
    const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2];
    const z = dx * f[0]! + dy * f[1]! + dz * f[2]!;
    if (z < 0.1) return null;
    const g = 1 / Math.tan(this.fov / 2);
    const x = ((dx * rx + dy * ry + dz * rz) * g) / (z * (width / height));
    const y = ((dx * ux + dy * uy + dz * uz) * g) / z;
    return [(x * 0.5 + 0.5) * width, (-y * 0.5 + 0.5) * height];
  }
}
