/**
 * Scripted players for headless tests, balance checks and in-game autopilots. They read only what a
 * human can see (telegraphs via sim.threats(), positions), never the RNG.
 *
 *  - `perfectBot`: reads the same telegraphs a human sees (sim.threats()), counters inside the
 *    perfect window, dodges unblockables, otherwise fights: strings on the nearest enemy, heavy
 *    into blockers, grabs and slams into props when it has one held.
 *  - `masherBot`: walks at the nearest enemy and mashes light attack. Never counters or dodges
 *    (and so never breaks an enemy's grip: only GRAB / DODGE presses do).
 * With crowd tactics on (MeleeRules.tactics) the perfect bot also reads a covered-up enemy (heavy or
 * grab it, like a blocker) and mashes GRAB to break out of an enemy grab.
 */
import type { MeleeSim, PlayerInput } from "./sim.js";

function nearest(sim: MeleeSim) {
  const p = sim.player;
  let best = null as null | (typeof sim.enemies)[number];
  let bd = Infinity;
  for (const e of sim.alive) {
    if (e.state === "thrown" || e.state === "grabbed" || e.state === "slammed") continue;
    const d = Math.hypot(e.x - p.x, e.z - p.z);
    if (d < bd) { bd = d; best = e; }
  }
  return best ? { e: best, d: bd } : null;
}

/** A plain brawler: no guard, no armour, no weapon, does not hop away (worth grabbing out of a flinch). */
function isPlainBrawler(a: { blocksLights: boolean; armored: boolean; weapon: boolean; hopBack?: boolean } | null): boolean {
  return !!a && !a.blocksLights && !a.armored && !a.weapon && !a.hopBack;
}

function toward(sim: MeleeSim, x: number, z: number): { mx: number; mz: number } {
  const p = sim.player;
  const dx = x - p.x, dz = z - p.z;
  const l = Math.hypot(dx, dz) || 1;
  return { mx: dx / l, mz: dz / l };
}

/**
 * Like toward(), but walks round a prop that stands between the fighter and the target (as a person
 * would) instead of pushing into it: heads for the nearer corner of the prop, grown by the body.
 */
function walkTo(sim: MeleeSim, x: number, z: number): { mx: number; mz: number } {
  const p = sim.player;
  const dx = x - p.x, dz = z - p.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-6) return { mx: 0, mz: 0 };
  const mx = dx / d, mz = dz / d;
  const A = sim.arena;
  for (const pr of A.props) {
    const cw = pr.hw + p.radius, ch = pr.hd + p.radius;
    // Does the straight line cross the prop's box (grown by the body)?
    let t0 = 0, t1 = d, miss = false;
    for (const [o, v, lo, hi] of [[p.x, mx, pr.x - cw, pr.x + cw], [p.z, mz, pr.z - ch, pr.z + ch]] as const) {
      if (Math.abs(v) < 1e-6) { if (o < lo || o > hi) miss = true; continue; }
      let a0 = (lo - o) / v, a1 = (hi - o) / v;
      if (a0 > a1) [a0, a1] = [a1, a0];
      t0 = Math.max(t0, a0); t1 = Math.min(t1, a1);
    }
    if (miss || t0 > t1 || t0 >= d - 0.2) continue;
    const m = p.radius + 0.45, hw = pr.hw + m, hd = pr.hd + m;
    let best: [number, number] | null = null, bd = Infinity;
    for (const [cx, cz] of [[pr.x - hw, pr.z - hd], [pr.x + hw, pr.z - hd], [pr.x - hw, pr.z + hd], [pr.x + hw, pr.z + hd]] as const) {
      const r = p.radius + 0.05;
      if (cx < A.minX + r || cx > A.maxX - r || cz < A.minZ + r || cz > A.maxZ - r) continue;
      // Only corners ahead (toward the target) and not underfoot, or it dithers at a corner behind it.
      if ((cx - p.x) * dx + (cz - p.z) * dz <= 0 || Math.hypot(cx - p.x, cz - p.z) < 0.3) continue;
      const c = Math.hypot(cx - p.x, cz - p.z) + Math.hypot(x - cx, z - cz);
      if (c < bd) { bd = c; best = [cx, cz]; }
    }
    if (best) return toward(sim, best[0], best[1]);
  }
  return { mx, mz };
}

/** Closest point on any finisher prop to the player. */
function nearestFinisherPoint(sim: MeleeSim): { x: number; z: number; d: number } | null {
  const p = sim.player;
  let best: { x: number; z: number; d: number } | null = null;
  for (const pr of sim.arena.props) {
    if (!pr.finisher) continue;
    const x = Math.max(pr.x - pr.hw, Math.min(pr.x + pr.hw, p.x));
    const z = Math.max(pr.z - pr.hd, Math.min(pr.z + pr.hd, p.z));
    const d = Math.hypot(x - p.x, z - p.z);
    if (!best || d < best.d) best = { x, z, d };
  }
  return best;
}

export interface BotOptions {
  /** Press counter this long (s) before impact. Default: inside the (difficulty) perfect window. */
  counterLead?: number;
  /** Use grabs and finishers. Default true. */
  grapple?: boolean;
}

export function perfectBot(opts: BotOptions = {}): (sim: MeleeSim) => PlayerInput {
  const grapple = opts.grapple ?? true;
  let tick = 0;
  return (sim) => {
    tick++;
    const p = sim.player;
    // 0. Seized by an enemy grab: mash GRAB to break the grip.
    if (p.state === "seized") return { mx: 0, mz: 0, grab: tick % 3 === 0 };
    const threats = sim.threats();
    const lead = opts.counterLead ?? sim.perfectWindow - 0.03;
    // 1. Counter what can be countered, at the last moment.
    const c = threats.find((t) => t.counterable && t.inWindow && t.impactIn <= lead);
    if (c && (p.state !== "counter" || p.t >= 0.16)) return { mx: 0, mz: 0, counter: true };
    // 2. Dodge an unblockable charge, sideways.
    const u = threats.find((t) => !t.counterable && t.impactIn <= 0.28 && t.distance < 6.5);
    if (u && p.state !== "dodge" && p.state !== "counter") {
      const a = sim.enemy(u.attacker)!;
      const sx = -(a.z - p.z), sz = a.x - p.x;
      const l = Math.hypot(sx, sz) || 1;
      return { mx: sx / l, mz: sz / l, dodge: true };
    }
    // 2b. A catch-grappler grabs an attacker out of its wind-up instead of waiting to counter.
    if (grapple && sim.fighter.grab.catchWindup && (p.state === "idle" || p.state === "move")) {
      const catchable = threats.find((t) => t.counterable && t.impactIn > 0.16 && t.distance <= sim.fighter.grab.range + 1.0);
      if (catchable) { const a = sim.enemy(catchable.attacker)!; return { ...toward(sim, a.x, a.z), grab: true }; }
    }
    // Don't start anything long while a counterable hit is about to land.
    const soon = threats.some((t) => t.counterable && t.impactIn < 0.35);
    // 3. Holding someone: slam if a prop is there; drag them to one if it is close; else knees and a throw.
    if (p.state === "hold") {
      if (sim.finisherAvailable()) return { mx: 0, mz: 0, heavy: true };
      const prop = grapple ? nearestFinisherPoint(sim) : null;
      const held = p.link ? sim.enemy(p.link) : undefined;
      // Walk there if the drag (1.5 m/s) fits in the time left before they break free.
      if (prop && held && (prop.d - 1.2) / sim.fighter.grab.holdWalk < held.arch!.breakFree * sim.fighter.grab.grip - p.holdT - 0.35) return { ...toward(sim, prop.x, prop.z) };
      if (p.knees < sim.fighter.knee.max - 1) return { mx: 0, mz: 0, light: tick % 4 === 0 };
      return { mx: 0, mz: 0, heavy: true };
    }
    const n = nearest(sim);
    if (!n) return { mx: 0, mz: 0 };
    const mv = n.d > 2.3 ? walkTo(sim, n.e.x, n.e.z) : toward(sim, n.e.x, n.e.z);
    // Pick up a weapon lying within reach when nobody is about to swing.
    if (grapple && !p.armed && !soon && (p.state === "idle" || p.state === "move") && sim.weaponInReach()) return { mx: 0, mz: 0, grab: tick % 3 === 0 };
    if (n.d > 2.3) return { ...mv };
    if (soon) return { mx: 0, mz: 0 };
    const busy = p.state !== "idle" && p.state !== "move" && p.state !== "attack";
    if (busy) return { mx: 0, mz: 0 };
    // Blockers: guard-break with heavy (or grab them).
    if ((n.e.arch?.blocksLights && (n.e.state === "circle" || n.e.state === "approach" || n.e.state === "block" || n.e.state === "close")) || n.e.state === "guard") {
      if (grapple && tick % 2 === 0) return { ...mv, grab: tick % 12 === 0 };
      return { ...mv, heavy: tick % 10 === 0 };
    }
    // Staggered heavy, or a lone enemy next to a prop: grab.
    if (grapple && (n.e.state === "stagger" || (isPlainBrawler(n.e.arch) && n.e.state === "hitstun")) && tick % 3 === 0) return { ...mv, grab: true };
    return { ...mv, light: tick % 9 === 0 };
  };
}

export function masherBot(every = 6): (sim: MeleeSim) => PlayerInput {
  let tick = 0;
  return (sim) => {
    tick++;
    const n = nearest(sim);
    if (!n) return { mx: 0, mz: 0 };
    const mv = n.d > 1.8 ? toward(sim, n.e.x, n.e.z) : { mx: 0, mz: 0 };
    return { ...mv, light: tick % every === 0 };
  };
}

/** Stands still and never presses anything (baseline for damage tests). */
export const idleBot = () => (): PlayerInput => ({ mx: 0, mz: 0 });
