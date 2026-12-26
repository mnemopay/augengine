/**
 * Snappy / stylised strike timing. Gameplay owns WHEN a hit lands (the sim's startup / active /
 * recovery); this maps sim time onto a clip's time so that any source clip (CC0 pack, mocap,
 * hand-keyed) reads punchy on a phone screen:
 *
 *   anticipation  most of the startup shows the clip's wind-up, eased OUT - the cocked pose is
 *                 reached early and held (readable), instead of a slow linear drift
 *   strike        the last slice of the startup plays the rest of the way to contact FAST
 *   hold          the contact pose is held a few frames after impact (on top of hit-stop)
 *   recovery      the clip's follow-through plays over the remaining recovery, eased out: a
 *                 quick snap back, then settle
 *
 * Enemy profiles keep a longer, smoother anticipation: their wind-up is the counter telegraph.
 * Pure function of time: deterministic, testable, rate-independent.
 */

export interface StrikePhases {
  /** Sim startup (wind-up until the hit lands). */
  startup: number;
  active: number;
  recovery: number;
}

export interface RemapProfile {
  /** Share of the sim startup spent on the clip's anticipation (the rest is the fast strike). */
  anticipationShare: number;
  /** How far into the clip (fraction of the contact time) the anticipation reaches. */
  anticipationReach: number;
  /** Ease of the anticipation: "out" snaps into the cocked pose, "inOut" builds it smoothly. */
  anticipationEase: "out" | "inOut";
  /** Seconds the contact pose is held after impact. */
  hold: number;
  /** Fraction of the clip's own follow-through (contact -> end) that the recovery plays. */
  recoveryReach: number;
  /** Exponent of the recovery ease-out (higher = snappier return). */
  recoveryEase: number;
}

/** Frame targets at 60 fps: anticipation ~ (share x startup), strike 2-4 frames, hold 2-6 frames. */
export const SNAPPY: Record<"light" | "heavy" | "kick" | "grapple" | "enemy" | "enemyHeavy", RemapProfile> = {
  light: { anticipationShare: 0.6, anticipationReach: 0.4, anticipationEase: "out", hold: 0.033, recoveryReach: 0.7, recoveryEase: 2.6 },
  heavy: { anticipationShare: 0.7, anticipationReach: 0.45, anticipationEase: "out", hold: 0.066, recoveryReach: 0.8, recoveryEase: 2.2 },
  kick: { anticipationShare: 0.65, anticipationReach: 0.45, anticipationEase: "out", hold: 0.066, recoveryReach: 0.75, recoveryEase: 2.4 },
  grapple: { anticipationShare: 0.6, anticipationReach: 0.45, anticipationEase: "out", hold: 0.1, recoveryReach: 0.85, recoveryEase: 2 },
  enemy: { anticipationShare: 0.8, anticipationReach: 0.6, anticipationEase: "inOut", hold: 0.05, recoveryReach: 0.75, recoveryEase: 2 },
  enemyHeavy: { anticipationShare: 0.85, anticipationReach: 0.65, anticipationEase: "inOut", hold: 0.08, recoveryReach: 0.8, recoveryEase: 1.8 },
};

const easeOut = (u: number, k = 2) => 1 - Math.pow(1 - u, k);
const easeInOut = (u: number) => u * u * (3 - 2 * u);
const clamp01 = (u: number) => (u < 0 ? 0 : u > 1 ? 1 : u);

/**
 * Clip time for sim time `t` (seconds since the move started).
 * `impact`: the clip's contact time; `duration`: the clip's length.
 * At t = startup the clip is exactly at `impact`.
 */
export function remapStrikeTime(t: number, phases: StrikePhases, impact: number, duration: number, p: RemapProfile): number {
  const S = Math.max(1e-4, phases.startup);
  if (t <= 0) return 0;
  if (t < S) {
    const a = S * p.anticipationShare;
    const reach = impact * p.anticipationReach;
    if (t < a) {
      const u = clamp01(t / a);
      return reach * (p.anticipationEase === "out" ? easeOut(u, 2.2) : easeInOut(u));
    }
    const u = clamp01((t - a) / Math.max(1e-4, S - a));
    return reach + (impact - reach) * u; // fast, linear: the strike
  }
  const after = t - S;
  if (after <= p.hold) return impact;
  const rest = Math.max(1e-4, phases.active + phases.recovery - p.hold);
  const u = clamp01((after - p.hold) / rest);
  const end = impact + Math.max(0, duration - impact) * p.recoveryReach;
  return impact + (end - impact) * easeOut(u, p.recoveryEase);
}

/** Pick the profile for a move from its shape (light / heavy / kick). */
export function profileFor(move: { light: boolean; limb?: string; startup: number }, enemy = false): RemapProfile {
  if (enemy) return move.light ? SNAPPY.enemy : SNAPPY.enemyHeavy;
  if (move.limb === "footL" || move.limb === "footR") return SNAPPY.kick;
  return move.light ? SNAPPY.light : SNAPPY.heavy;
}

/**
 * Body turn during a strike (radians), for moves that turn away from the target - a back kick
 * turns its back to them and the striking foot goes BEHIND the body (the view's contact IK pulls
 * it onto the target). Snappy like the rest: the turn is complete by contact (eased out over the
 * startup), held through the active frames, and unwound over the recovery (ease in-out).
 */
export function strikeTurn(t: number, phases: StrikePhases, turn: number): number {
  if (!turn || t <= 0) return 0;
  const S = Math.max(1e-4, phases.startup);
  if (t < S) return turn * easeOut(clamp01(t / S), 2.4);
  const after = t - S;
  if (after <= phases.active) return turn;
  const u = clamp01((after - phases.active) / Math.max(1e-4, phases.recovery));
  return turn * (1 - easeInOut(u));
}
