/**
 * Stance + idle layer (opt-in, procedural): makes a stock idle clip read as a particular fighter.
 * Applied on top of the animated pose while the fighter stands free (weight 0..1 fades it out
 * when they move or act):
 *
 *   crouch / width   the hips drop and the feet are planted wider (leg IK keeps them on the ground)
 *   lean / chinDown  chest forward, chin tucked (5-10 degrees), eyes up
 *   headTrack        the head turns toward the opponent (a head that always tracks reads as predatory)
 *   breath           slow chest / shoulder rise (heavies: 2.5-3.5 s cycle)
 *   bob / sway       vertical bounce (boxer) or side-to-side weight rock (Muay Thai)
 *   stepRate         held poses: the layer's motion advances in steps (12-15 Hz reads "on twos")
 *   fidget           every few seconds a short threat gesture (neck roll, shoulder roll, chin lift)
 *
 * Deterministic (seeded per fighter id); no allocation per frame beyond small tuples.
 */
import type { PoseSolver } from "../characters/pose-solver.js";
import type { Vec3 } from "../scene/types.js";
import { reachFoot, type BodyBones } from "./paired.js";

export interface StanceStyle {
  /** Hips drop (m). */
  crouch?: number;
  /** Extra half-width between the feet (m), and how far the lead (left) foot sits forward (m). */
  width?: number;
  stagger?: number;
  /** Upper-body forward lean and chin-down tilt (rad). */
  lean?: number;
  chinDown?: number;
  /** 0-1: how strongly the head follows `lookTarget`. */
  headTrack?: number;
  /** Breathing: period (s) and chest pitch amplitude (rad). */
  breath?: { period: number; amp: number };
  /** Vertical bob: period (s) and amplitude (m). */
  bob?: { period: number; amp: number };
  /** Side-to-side weight shift: period (s), amplitude (m). */
  sway?: { period: number; amp: number };
  /** Held poses: the layer's clock advances in steps of 1 / stepRate s (0 = smooth). */
  stepRate?: number;
  /** A threat gesture every [min, max] seconds. */
  fidget?: { every: [number, number]; kind: "neckRoll" | "shoulderRoll" | "chinLift" };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class StanceLayer {
  /** Layer clock (continuous) and the stepped clock the motion reads. */
  time = 0;
  private stepped = 0;
  private nextFidget: number;
  private fidgetT = -1;
  private seed: number;
  /** Current blend weight (eases toward the requested weight). */
  weight = 0;

  constructor(readonly style: StanceStyle, id = "") {
    this.seed = hash(id);
    this.nextFidget = this.fidgetGap();
  }

  private fidgetGap(): number {
    const f = this.style.fidget;
    if (!f) return Infinity;
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return f.every[0] + (f.every[1] - f.every[0]) * (this.seed / 4294967296);
  }

  update(dt: number): void {
    this.time += dt;
    const r = this.style.stepRate ?? 0;
    this.stepped = r > 0 ? Math.floor(this.time * r) / r : this.time;
    if (this.style.fidget) {
      this.nextFidget -= dt;
      if (this.nextFidget <= 0) { this.fidgetT = 0; this.nextFidget = this.fidgetGap(); }
      if (this.fidgetT >= 0) { this.fidgetT += dt; if (this.fidgetT > 0.9) this.fidgetT = -1; }
    }
  }

  /** Is a fidget playing (tests / audio cues). */
  get fidgeting(): boolean {
    return this.fidgetT >= 0;
  }

  /** Offsets the layer wants right now (tests): hips drop, sideways sway, bob. */
  offsets(): { drop: number; sway: number; bob: number; breath: number } {
    const st = this.style, t = this.stepped;
    const bob = st.bob ? st.bob.amp * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / st.bob.period)) : 0;
    const sway = st.sway ? st.sway.amp * Math.sin((2 * Math.PI * t) / st.sway.period) : 0;
    const breath = st.breath ? st.breath.amp * Math.sin((2 * Math.PI * t) / st.breath.period) : 0;
    return { drop: (st.crouch ?? 0) + bob, sway, bob, breath };
  }

  /**
   * Apply to a bound pose. `facing`: body yaw. `want`: 0..1 (1 = standing free). `look`: world point
   * for the head (or null).
   */
  apply(S: PoseSolver, B: BodyBones, facing: number, want: number, look: Vec3 | null): void {
    this.weight += (want - this.weight) * 0.2;
    const w = this.weight;
    if (w < 0.01) return;
    const st = this.style;
    const fx = Math.sin(facing), fz = Math.cos(facing), rx = Math.cos(facing), rz = -Math.sin(facing);
    const o = this.offsets();
    // Feet: where the clip put them, pushed wider / staggered, kept on the ground.
    const lf = S.worldPos(B.lFoot), rf = S.worldPos(B.rFoot);
    const hip = S.worldPos(B.hips);
    const wd = (st.width ?? 0) * w, sg = (st.stagger ?? 0) * w;
    const lGoal: Vec3 = [lf[0] + rx * wd + fx * sg * 0.5, lf[1], lf[2] + rz * wd + fz * sg * 0.5];
    const rGoal: Vec3 = [rf[0] - rx * wd - fx * sg * 0.5, rf[1], rf[2] - rz * wd - fz * sg * 0.5];
    // Hips: drop, sway sideways (weight shift), all scaled by the weight.
    const drop = o.drop * w, sway = o.sway * w;
    S.setModelPos(B.hips, S.toModel([hip[0] + rx * sway, hip[1] - drop, hip[2] + rz * sway]));
    reachFoot(S, B, "L", lGoal, Math.min(1, w * 1.2));
    reachFoot(S, B, "R", rGoal, Math.min(1, w * 1.2));
    // Upper body: lean, breath (chest pitches back on the inhale), chin down.
    const side: Vec3 = [rx, 0, rz];
    const lean = (st.lean ?? 0) * w;
    if (lean) S.rotateWorldAxis(B.spine, side, lean);
    if (o.breath) S.rotateWorldAxis(B.chest, side, -o.breath * w);
    // Fidget: a slow threat gesture.
    if (this.fidgetT >= 0) {
      const u = this.fidgetT / 0.9;
      const env = Math.sin(Math.PI * u);
      const k = st.fidget!.kind;
      if (k === "neckRoll") { S.rotateWorldAxis(B.head, [0, 1, 0], Math.sin(u * Math.PI * 2) * 0.35 * env * w); S.rotateWorldAxis(B.head, side, 0.15 * env * w); }
      else if (k === "shoulderRoll") { S.rotateWorldAxis(B.chest, [fx, 0, fz], Math.sin(u * Math.PI * 2) * 0.12 * env * w); S.rotateWorldAxis(B.chest, side, -0.08 * env * w); }
      else { S.rotateWorldAxis(B.head, side, -0.25 * env * w); }
    }
    // Head: track the opponent, then tuck the chin.
    if (look && (st.headTrack ?? 0) > 0) {
      const h = S.worldPos(B.head);
      const dx = look[0] - h[0], dz = look[2] - h[2];
      if (Math.hypot(dx, dz) > 0.3) {
        let d = Math.atan2(dx, dz) - facing;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        const turn = Math.max(-1.1, Math.min(1.1, d)) * (st.headTrack ?? 0) * w;
        S.rotateWorldAxis(B.neck !== B.head ? B.neck : B.head, [0, 1, 0], turn * 0.4);
        S.rotateWorldAxis(B.head, [0, 1, 0], turn * 0.6);
      }
    }
    if (st.chinDown) S.rotateWorldAxis(B.head, side, st.chinDown * w);
  }
}
