/**
 * MeleeSim mechanisms on a generic fixture (one "brawler" archetype, a "heavy", one fighter).
 * Game balance lives in the games' own tests; these pin the engine's rules.
 */
import { describe, expect, it } from "vitest";
import type { ArenaDef } from "./arena.js";
import { masherBot, perfectBot } from "./bots.js";
import { validateFighter, type AttackDef, type FighterDef, type MeleeRules } from "./rules.js";
import { MeleeSim, type MeleeSimOptions, type PlayerInput, type SimEvent } from "./sim.js";

const atk = (a: Partial<AttackDef> & Pick<AttackDef, "id" | "startup" | "damage">): AttackDef => ({
  label: a.id, active: 0.06, recovery: 0.3, poise: 15, range: 1.5, arcDeg: 90, lunge: 1.2, knockback: 2, reaction: "flinch", hitStop: 0.05, shake: 0.2, light: true, clip: "x", ...a,
});

const RULES: MeleeRules = {
  step: 1 / 120,
  inputBuffer: 0.15,
  reactionTime: { flinch: 0.28, stagger: 0.6, knockdown: 1.2 },
  getupTime: 0.6,
  guardBreakTime: 0.8,
  blockTime: 0.3,
  blockBounce: 0.15,
  commitTime: 0.25,
  weapons: { stick: { label: "Stick", durability: 2, damage: 1 } },
  pickupRange: 1.1,
  pickupTime: 0.3,
  enemyAttacks: {
    swing: atk({ id: "swing", startup: 0.5, damage: 10 }),
    club: atk({ id: "club", startup: 0.5, damage: 15, range: 2, reaction: "knockdown" }),
    rush: atk({ id: "rush", startup: 0.6, damage: 20, counterable: false, lunge: 5, active: 0.3, range: 1.4, reaction: "knockdown" }),
  },
  archetypes: {
    brawler: { id: "brawler", label: "Brawler", role: "brawler", hp: 100, poise: 25, speed: 3, radius: 0.38, attacks: [{ id: "swing", weight: 1 }], blocksLights: false, armored: false, grab: "always", breakFree: 3, tokenCost: 1, standoff: 2.6, cooldown: [0.9, 1.6], weapon: false, breakAway: { hits: 3, window: 2 }, scale: 1, tint: [1, 1, 1] },
    armed: { id: "armed", label: "Armed", role: "armed", hp: 90, poise: 20, speed: 3, radius: 0.38, attacks: [{ id: "club", weight: 1 }], blocksLights: false, armored: false, grab: "always", breakFree: 3, tokenCost: 1, standoff: 3, cooldown: [1, 2], weapon: true, scale: 1, tint: [1, 1, 1] },
    heavy: { id: "heavy", label: "Heavy", role: "heavy", hp: 250, poise: 80, speed: 2.4, radius: 0.55, attacks: [{ id: "swing", weight: 1 }, { id: "rush", weight: 1 }], blocksLights: false, armored: true, grab: "staggered", breakFree: 2, tokenCost: 2, standoff: 3.5, cooldown: [1.8, 2.8], weapon: false, scale: 1, tint: [1, 1, 1] },
  },
  disarmedAttack: "swing",
  disarmDrop: "stick",
  director: { minGrantGap: 0.35, tokenTimeout: 2.5 },
  slotArrive: 0.6,
  koLinger: 4,
  wakeUp: { window: 1.4, priority: 3 },
  difficulty: { normal: { tokens: 2, counterWindow: 0.3, perfectWindow: 0.12, aggression: 1 }, hard: { tokens: 3, counterWindow: 0.22, perfectWindow: 0.09, aggression: 1.35 } },
  defaultDifficulty: "normal",
};

const FIGHTER: FighterDef = {
  id: "f", name: "Fixture", style: "Test", hp: 200, radius: 0.4, walk: 2.2, run: 4.6, accel: 22, hitstun: 0.32, knockdown: 0.9, getup: 0.5, getupIframes: 0.7,
  moves: Object.fromEntries([
    atk({ id: "a", startup: 0.08, damage: 8, next: { light: "b", heavy: "h" }, chainFrom: 0.14 }),
    atk({ id: "b", startup: 0.09, damage: 9, next: { light: "c" }, chainFrom: 0.15 }),
    atk({ id: "c", startup: 0.15, damage: 18, reaction: "knockdown", light: false, knockback: 5 }),
    atk({ id: "h", startup: 0.25, damage: 16, light: false, guardBreak: true, reaction: "stagger" }),
    atk({ id: "ec", startup: 0.07, damage: 15, light: false }),
    atk({ id: "g1", startup: 0.2, damage: 14, light: false, range: 1.2, reaction: "knockdown" }),
    atk({ id: "g2", startup: 0.3, damage: 25, light: false, range: 1.3, reaction: "knockdown" }),
    atk({ id: "w1", startup: 0.14, damage: 15, light: false, range: 1.9, next: { light: "w2" }, chainFrom: 0.2 }),
    atk({ id: "w2", startup: 0.15, damage: 17, light: false, range: 1.9 }),
  ].map((m) => [m.id, m])),
  lightStart: "a", heavyStart: "h", groundMoves: { light: "g1", heavy: "g2" }, weaponStart: { light: "w1", heavy: "w2" }, weaponPower: 1,
  dodge: { kind: "slip", duration: 0.4, iframes: 0.32, speed: 6, cooldown: 0.1, counter: { light: "ec", window: 0.5 } },
  counter: { whiffLock: 0.35, duration: 0.45, recounter: 0.15, free: 0.3, damage: 14, perfectDamage: 20, reach: 3, reaction: "stagger", knockback: 2.5, perfectSlowmo: { scale: 0.5, duration: 0.35 }, clip: "x" },
  grab: { range: 0.9, reachTime: 0.12, whiff: 0.35, holdDistance: 0.8, holdWalk: 1.5, grip: 1, catchWindup: false },
  knee: { duration: 0.4, impact: 0.18, damage: 7, poise: 10, max: 3, hitStop: 0.06, shake: 0.25 },
  throw: { duration: 0.5, release: 0.2, damage: 10, speed: 7.5, flight: 0.45, bowlDamage: 8, wallDamage: 10, hitStop: 0.08, label: "Throw" },
  envFinisher: { duration: 1.1, impact: 0.45, damage: 80, reach: 1.5, arcDeg: 150, hitStop: 0.16, slowmo: 0.35, slowmoFor: 0.5, shake: 0.85, label: "Slam" },
};

const ARENA: ArenaDef = { name: "t", minX: -15, maxX: 15, minZ: -15, maxZ: 15, props: [{ id: "wall", kind: "wall", x: 0, z: 6.3, hw: 4, hd: 0.3, h: 3, finisher: true }], playerSpawn: [0, 0], enemySpawns: [] };
const NONE: PlayerInput = { mx: 0, mz: 0 };
const STEP = RULES.step;

function sim(o: Partial<MeleeSimOptions> & { arch?: string; z?: number; aggressive?: boolean } = {}): MeleeSim {
  const s = new MeleeSim({ rules: RULES, fighter: FIGHTER, arena: ARENA, seed: 7, enemies: [{ arch: o.arch ?? "brawler", x: 0, z: o.z ?? 1.4 }], ...o });
  const e = s.enemies[0]!;
  e.cooldown = o.aggressive ? 0 : 1e9;
  e.yaw = Math.PI;
  return s;
}
const run = (s: MeleeSim, sec: number, inp: PlayerInput = NONE) => { const ev: SimEvent[] = []; for (let i = 0; i < Math.round(sec / STEP); i++) ev.push(...s.step(inp)); return ev; };
const press = (s: MeleeSim, b: keyof Omit<PlayerInput, "mx" | "mz">, mv: Partial<PlayerInput> = {}) => s.step({ ...NONE, ...mv, [b]: true });
const until = (s: MeleeSim, pred: (s: MeleeSim) => boolean, max = 10) => { const ev: SimEvent[] = []; for (let i = 0; i < max / STEP && !pred(s); i++) ev.push(...s.step(NONE)); if (!pred(s)) throw new Error("until"); return ev; };
const kinds = (ev: SimEvent[]) => ev.map((e) => e.kind);
const moves = (ev: SimEvent[]) => ev.flatMap((e) => (e.kind === "attack" && e.actor === "player" ? [e.move] : []));

describe("MeleeSim (engine fixture)", () => {
  it("crowd hit-stop (opt-in): with 3+ standing enemies close, ordinary strikes freeze shorter; unset = unchanged", () => {
    const enemies = [{ arch: "brawler", x: 0, z: 1.4 }, { arch: "brawler", x: 1.5, z: 0.5 }, { arch: "brawler", x: -1.5, z: 0.5 }];
    const firstHit = (rules: MeleeRules) => {
      const s = new MeleeSim({ rules, fighter: FIGHTER, arena: ARENA, seed: 7, enemies });
      for (const e of s.enemies) { e.cooldown = 1e9; }
      s.enemies[0]!.yaw = Math.PI;
      const ev = [...press(s, "light"), ...run(s, 0.3)];
      const h = ev.find((e) => e.kind === "hit");
      return h && h.kind === "hit" ? h.hitStop : -1;
    };
    expect(firstHit(RULES)).toBe(0.05);
    expect(firstHit({ ...RULES, crowdHitStop: { count: 3, radius: 4, scale: 0.6 } })).toBeCloseTo(0.03, 9);
    expect(firstHit({ ...RULES, crowdHitStop: { count: 4, radius: 4, scale: 0.6 } })).toBe(0.05);
  });

  it("the fixture fighter validates; a broken move graph is reported", () => {
    expect(() => validateFighter(FIGHTER)).not.toThrow();
    expect(() => validateFighter({ ...FIGHTER, lightStart: "nope" })).toThrow(/lightStart/);
  });

  it("strings chain from the fighter's data and the finisher knocks down", () => {
    const s = sim();
    const ev: SimEvent[] = [];
    for (let i = 0; i < 3; i++) { ev.push(...press(s, "light")); ev.push(...run(s, 0.17)); }
    ev.push(...run(s, 0.5));
    expect(moves(ev)).toEqual(["a", "b", "c"]);
    expect(ev.some((e) => e.kind === "hit" && e.move === "c" && e.reaction === "knockdown")).toBe(true);
  });

  it("counter windows come from the difficulty: 0.26 s early counters on normal, whiffs on hard", () => {
    for (const [d, ok] of [["normal", true], ["hard", false]] as const) {
      const s = sim({ aggressive: true, difficulty: d });
      const ev = until(s, (x) => x.threats().some((t) => t.impactIn <= 0.26));
      ev.push(...press(s, "counter"), ...run(s, 0.6));
      expect(kinds(ev).includes("counter"), d).toBe(ok);
    }
  });

  it("a dodge that makes an attack miss primes the evade counter", () => {
    const s = sim({ aggressive: true });
    until(s, (x) => x.threats().some((t) => t.impactIn <= 0.1));
    press(s, "dodge", { mx: 1, mz: 0 });
    const ev = run(s, 0.25);
    expect(kinds(ev)).toContain("evade");
    expect(s.evadeCounterReady).toBe(true);
    const ev2 = [...press(s, "light"), ...run(s, 0.3)];
    expect(moves(ev2)).toEqual(["ec"]);
    expect(s.stats.evadeCounters).toBe(1);
  });

  it("only a catch-grappler can grab an attacker out of its wind-up", () => {
    for (const [catchWindup, expectHold] of [[false, false], [true, true]] as const) {
      const s = new MeleeSim({ rules: RULES, fighter: { ...FIGHTER, grab: { ...FIGHTER.grab, catchWindup } }, arena: ARENA, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.3 }] });
      s.enemies[0]!.cooldown = 0;
      until(s, (x) => x.enemies[0]!.state === "windup");
      press(s, "grab");
      run(s, 0.15);
      expect(s.player.state === "hold", `catchWindup=${catchWindup}`).toBe(expectHold);
      if (expectHold) expect(s.stats.catches).toBe(1);
    }
  });

  it("break-away: past `hits` hits in the window the enemy covers up and hops back", () => {
    const s = sim();
    const ev: SimEvent[] = [];
    for (let i = 0; i < 6 && !kinds(ev).includes("breakAway"); i++) {
      // Jab, wait for recovery, jab again: never reaching the knockdown finisher.
      ev.push(...press(s, "light"), ...run(s, 0.7));
      const e = s.enemies[0]!;
      e.x = 0; e.z = 1.4; e.kx = e.kz = 0;
    }
    expect(kinds(ev)).toContain("breakAway");
    expect(ev.filter((e) => e.kind === "hit" && e.attacker === "player").length).toBe(3);
  });

  it("wake-up swing: after getting up, the next wind-up shrugs off light hits", () => {
    const s = sim({ aggressive: false });
    const e = s.enemies[0]!;
    e.state = "getup"; e.t = 0; e.dur = 0.05;
    until(s, (x) => x.enemies[0]!.state === "windup", 6);
    const ev = [...press(s, "light"), ...run(s, 0.12)];
    const hit = ev.find((x) => x.kind === "hit" && x.attacker === "player");
    expect(hit && hit.kind === "hit" && hit.reaction).toBe("armor");
  });

  it("weapons: disarm drops one, GRAB picks it up, swings wear it out and break it", () => {
    const s = sim({ arch: "armed", z: 1.6, aggressive: true });
    const ev = until(s, (x) => x.threats().some((t) => t.impactIn <= 0.2));
    ev.push(...press(s, "counter"), ...run(s, 0.5));
    expect(kinds(ev)).toEqual(expect.arrayContaining(["disarm", "weaponDrop"]));
    const w = s.weapons[0]!;
    s.enemies[0]!.cooldown = 1e9;
    s.player.x = w.x; s.player.z = w.z - 0.5;
    const e = s.enemies[0]!;
    e.x = 9; e.z = 9;
    press(s, "grab");
    run(s, 0.4);
    expect(s.playerWeapon?.kind).toBe("stick");
    const all: SimEvent[] = [];
    for (let i = 0; i < 4 && s.player.armed; i++) {
      e.state = "circle"; e.health.hp = 90; e.health.invulnerable = 0; e.x = s.player.x; e.z = s.player.z + 1.5; e.kx = e.kz = 0;
      s.player.yaw = 0;
      all.push(...press(s, "light"), ...run(s, 0.6));
    }
    expect(kinds(all)).toContain("weaponBreak");
    expect(s.stats.weaponHits).toBe(2);
  });

  it("ground moves hit a knocked-down enemy once per knockdown", () => {
    const s = sim();
    for (let i = 0; i < 3; i++) { press(s, "light"); run(s, 0.17); }
    until(s, (x) => x.enemies[0]!.state === "knockdown", 2);
    until(s, (x) => x.player.state === "idle", 2);
    const e = s.enemies[0]!;
    s.player.yaw = Math.atan2(e.x - s.player.x, e.z - s.player.z);
    const ev = [...press(s, "light"), ...run(s, 0.6), ...press(s, "heavy"), ...run(s, 0.6)];
    expect(moves(ev)).toContain("g1");
    expect(moves(ev)).not.toContain("g2"); // stomped already: HEAVY is a normal strike now
    expect(s.stats.stomps).toBe(1);
  });

  it("1 vs crowd: never more attackers than tokens; a counter player clears; a masher loses; deterministic", () => {
    const crowd = [{ arch: "brawler", x: -3, z: 5 }, { arch: "brawler", x: 3, z: 5 }, { arch: "armed", x: -3, z: -7 }, { arch: "heavy", x: 0, z: -9 }];
    const fight = (bot: (s: MeleeSim) => PlayerInput, seed: number) => {
      const s = new MeleeSim({ rules: RULES, fighter: FIGHTER, arena: { ...ARENA, props: [] }, seed, enemies: crowd });
      for (let i = 0; i < 150 / STEP && !s.isCleared && s.player.state !== "defeated"; i++) s.step(bot(s));
      return s;
    };
    const a = fight(perfectBot(), 3), b = fight(perfectBot(), 3);
    expect(a.isCleared).toBe(true);
    expect(a.stats.maxSimultaneousAttackers).toBeLessThanOrEqual(2);
    expect(a.hash()).toBe(b.hash());
    const m = fight(masherBot(), 3);
    expect(m.stats.damageTaken).toBeGreaterThan(a.stats.damageTaken * 2);
  }, 60_000);

  it("enqueue adds a scripted wave mid-fight: spawns arrive with the next step's events and a second waveClear fires", () => {
    const s = new MeleeSim({ rules: RULES, fighter: FIGHTER, arena: { ...ARENA, props: [] }, seed: 5, enemies: [] });
    const first = run(s, 0.05);
    expect(kinds(first).filter((k) => k === "waveClear")).toHaveLength(1);
    expect(s.isCleared).toBe(true);
    s.enqueue([{ arch: "brawler", x: 0, z: 4 }, { arch: "brawler", x: 2, z: 4 }, { arch: "brawler", x: -2, z: 4 }], 2);
    expect(s.isCleared).toBe(false);
    expect(s.remaining).toBe(3);
    const ev = s.step(NONE);
    expect(ev.filter((e) => e.kind === "spawn")).toHaveLength(2); // maxAlive 2
    expect(s.alive).toHaveLength(2);
    let clears = 0;
    const bot = perfectBot();
    for (let i = 0; i < 120 / STEP && !s.isCleared && s.player.state !== "defeated"; i++) for (const e of s.step(bot(s))) if (e.kind === "waveClear") clears++;
    expect(s.isCleared).toBe(true);
    expect(clears).toBe(1);
    expect(s.stats.kos).toBe(3);
  }, 60_000);
});

describe("MeleeSim phase 5 (opt-in): flying bodies, breakable props, morale", () => {
  const LAUNCH = { speed: 3.5, radiusScale: 1.5, damage: 6, transfer: 0.75, keep: 0.8, maxTime: 0.8 };
  const MORALE = { radius: 8, hesitate: [0.6, 1.0] as [number, number], backOff: 1.5, breakAt: 0.25, fleeShare: 0.3, fleeTime: 3.5 };
  /** The fixture fighter with a heavy that launches (knockback 8). */
  const LAUNCHER: FighterDef = { ...FIGHTER, moves: { ...FIGHTER.moves, h: atk({ id: "h", startup: 0.1, damage: 12, light: false, reaction: "knockdown", knockback: 8, range: 1.5 }) } };
  const line = (rules: MeleeRules, props: ArenaDef["props"] = []) => {
    const s = new MeleeSim({ rules, fighter: LAUNCHER, arena: { ...ARENA, props }, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.4 }, { arch: "brawler", x: 0.1, z: 2.7 }, { arch: "brawler", x: -0.1, z: 4.0 }] });
    for (const e of s.enemies) { e.cooldown = 1e9; e.yaw = Math.PI; }
    return s;
  };

  it("a launched body knocks down the Tollmen behind it, and they fly on into the next (chain reaction)", () => {
    const s = line({ ...RULES, launch: LAUNCH });
    const ev = [...press(s, "heavy"), ...run(s, 1.0)];
    const bowls = ev.filter((e) => e.kind === "bowl") as Array<Extract<SimEvent, { kind: "bowl" }>>;
    expect(bowls.map((b) => `${b.by}>${b.target}`)).toEqual(["brawler-1>brawler-2", "brawler-2>brawler-3"]);
    for (const e of s.enemies) expect(["knockdown", "ko"]).toContain(e.state);
    expect(s.stats.bowls).toBe(2);
  });

  it("without the launch rule only the one struck goes down (phase-4 behaviour)", () => {
    const s = line(RULES);
    const ev = [...press(s, "heavy"), ...run(s, 1.0)];
    expect(ev.filter((e) => e.kind === "bowl")).toHaveLength(0);
    expect(s.enemies.filter((e) => e.state === "knockdown")).toHaveLength(1);
  });

  it("a flying body smashes a breakable prop out of the arena (the arena data passed in is not changed)", () => {
    const crate = { id: "crate", kind: "crate", x: 0, z: 3.2, hw: 0.5, hd: 0.3, h: 0.9, finisher: false, breakable: true };
    const arena: ArenaDef = { ...ARENA, props: [crate] };
    const s = new MeleeSim({ rules: { ...RULES, launch: LAUNCH }, fighter: LAUNCHER, arena, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.4 }] });
    s.enemies[0]!.cooldown = 1e9; s.enemies[0]!.yaw = Math.PI;
    const ev = [...press(s, "heavy"), ...run(s, 1.0)];
    const br = ev.find((e) => e.kind === "propBreak");
    expect(br && br.kind === "propBreak" && br.prop).toBe("crate");
    expect(s.arena.props.some((p) => p.id === "crate")).toBe(false);
    expect(arena.props).toHaveLength(1);
    // The body carried on through where the crate's near face was (2.9): nothing stopped it.
    expect(s.enemies[0]!.z).toBeGreaterThan(2.9);
    expect(s.stats.propsBroken).toBe(1);
  });

  it("morale: a finisher shakes the free enemies nearby: they hesitate, back off and do not swing meanwhile", () => {
    const arena: ArenaDef = { ...ARENA, playerSpawn: [0, 4.2] };
    const s = new MeleeSim({ rules: { ...RULES, morale: MORALE }, fighter: FIGHTER, arena, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 5.3 }, { arch: "brawler", x: 3, z: 3.5 }, { arch: "brawler", x: -3, z: 3.5 }] });
    s.player.yaw = 0;
    for (const e of s.enemies) e.cooldown = 1e9;
    press(s, "grab");
    run(s, 0.3);
    expect(s.player.state).toBe("hold");
    expect(s.finisherAvailable()).not.toBeNull();
    for (const e of s.enemies.slice(1)) e.cooldown = 0; // ready to attack
    const ev = [...press(s, "heavy"), ...run(s, 0.5)];
    const shaken = ev.filter((e) => e.kind === "shaken").map((e) => (e as { target: string }).target);
    expect(shaken.sort()).toEqual(["brawler-2", "brawler-3"]);
    const d0 = s.enemies.slice(1).map((e) => Math.hypot(e.x - s.player.x, e.z - s.player.z));
    let attackers = 0;
    for (let i = 0; i < 0.5 / STEP; i++) { s.step(NONE); attackers = Math.max(attackers, s.attackersNow); }
    expect(attackers).toBe(0);
    const d1 = s.enemies.slice(1).map((e) => Math.hypot(e.x - s.player.x, e.z - s.player.z));
    expect(d1[0]!).toBeGreaterThan(d0[0]! - 0.05);
    expect(s.stats.shaken).toBe(2);
  });

  it("morale: with a quarter of the wave left, the most beaten-up runs for a far corner and cowers; it never attacks again; fearless heavies stay", () => {
    const s = new MeleeSim({ rules: { ...RULES, morale: MORALE }, fighter: FIGHTER, arena: { ...ARENA, props: [] }, seed: 7, enemies: [0, 1, 2, 3].map((i) => ({ arch: "brawler", x: -3 + i * 2, z: 4 })) });
    for (const [i, e] of s.enemies.entries()) { e.cooldown = 0; if (i < 3) { e.state = "ko"; e.health.hp = 0; } }
    const ev = run(s, 0.05);
    expect(kinds(ev)).toContain("flee");
    const e = s.enemies[3]!;
    expect(e.state).toBe("flee");
    let attackers = 0;
    const evs: SimEvent[] = [];
    for (let i = 0; i < 6 / STEP; i++) { evs.push(...s.step(NONE)); attackers = Math.max(attackers, s.attackersNow); }
    expect(attackers).toBe(0);
    expect(e.state).toBe("cower");
    expect(kinds(evs)).toContain("cower");
    // It ran away from the fighter (spawned 4.5 m away).
    expect(Math.hypot(e.x - s.player.x, e.z - s.player.z)).toBeGreaterThan(9);
    // Fearless archetypes never break.
    const brawler = RULES.archetypes.brawler!;
    const fearlessRules: MeleeRules = { ...RULES, morale: MORALE, archetypes: { ...RULES.archetypes, fearless: { ...brawler, id: "fearless", fearless: true } } };
    const h = new MeleeSim({ rules: fearlessRules, fighter: FIGHTER, arena: { ...ARENA, props: [] }, seed: 7, enemies: [{ arch: "brawler", x: -2, z: 4 }, { arch: "brawler", x: 0, z: 4 }, { arch: "brawler", x: 2, z: 4 }, { arch: "fearless", x: 4, z: 4 }] });
    for (const [i, x] of h.enemies.entries()) if (i < 3) { x.state = "ko"; x.health.hp = 0; }
    expect(kinds(run(h, 0.05))).not.toContain("flee");
  });

  it("with every phase-5 rule on, a counter player still clears the crowd, deterministically", () => {
    const crowd = [{ arch: "brawler", x: -3, z: 5 }, { arch: "brawler", x: 3, z: 5 }, { arch: "armed", x: -3, z: -7 }, { arch: "heavy", x: 0, z: -9 }, { arch: "brawler", x: 0, z: 8 }];
    const props = [{ id: "c1", kind: "crate", x: 4, z: 2, hw: 0.4, hd: 0.4, h: 0.9, finisher: false, breakable: true }];
    const rules: MeleeRules = { ...RULES, launch: LAUNCH, morale: MORALE, crowdHitStop: { count: 3, radius: 4, scale: 0.6 } };
    const fight = (seed: number) => {
      const s = new MeleeSim({ rules, fighter: FIGHTER, arena: { ...ARENA, props }, seed, enemies: crowd });
      const bot = perfectBot();
      for (let i = 0; i < 150 / STEP && !s.isCleared && s.player.state !== "defeated"; i++) s.step(bot(s));
      return s;
    };
    const a = fight(4), b = fight(4);
    expect(a.isCleared).toBe(true);
    expect(a.hash()).toBe(b.hash());
    expect(a.stats).toEqual(b.stats);
    expect(a.stats.maxSimultaneousAttackers).toBeLessThanOrEqual(2);
  }, 60_000);
});

describe("MeleeSim feel pass (opt-in): chain buffer, recovery cancel, bowling scatter", () => {
  it("chainBuffer: a press made early (on the previous hit) still chains; unset it is dropped (phase-5 timing)", () => {
    const chains = (rules: MeleeRules) => {
      const s = new MeleeSim({ rules, fighter: FIGHTER, arena: ARENA, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.4 }] });
      s.enemies[0]!.cooldown = 1e9; s.enemies[0]!.yaw = Math.PI;
      // "a" lands at 0.08 s, freezes 0.05 s (hit-stop), opens its chain at 0.14 s of its own clock:
      // ~0.2 s of sim time. A second press at 0.02 s is ~0.17 s old by then - past the 0.15 s buffer.
      const ev = [...press(s, "light"), ...run(s, 0.02 - STEP)];
      ev.push(...press(s, "light"), ...run(s, 0.6));
      return moves(ev);
    };
    expect(chains(RULES)).toEqual(["a"]);
    expect(chains({ ...RULES, feel: { chainBuffer: 0.25 } })).toEqual(["a", "b"]);
  });

  it("recoveryCancel: late in a recovery a heavy press starts at once; a light one still waits", () => {
    const restartAt = (rules: MeleeRules) => {
      const s = new MeleeSim({ rules, fighter: FIGHTER, arena: ARENA, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.4 }] });
      s.enemies[0]!.cooldown = 1e9; s.enemies[0]!.yaw = Math.PI;
      const t0 = s.time;
      press(s, "heavy"); // "h": no chains, recovery 0.3 s
      let n = 0;
      for (let i = 0; i < 0.8 / STEP; i++) {
        const late = s.player.move?.id === "h" && s.player.t > 0.31 + 0.3 * 0.55 && s.player.t < 0.31 + 0.3 * 0.55 + STEP * 1.5;
        const ev = s.step({ ...NONE, [button]: late });
        n += moves(ev).filter((m) => m === (button === "heavy" ? "h" : "a")).length;
        if (n > 0) return s.time - t0;
      }
      return Infinity;
    };
    let button: "heavy" | "light" = "heavy";
    const plain = restartAt(RULES), feel = restartAt({ ...RULES, feel: { recoveryCancel: 0.5 } });
    expect(feel).toBeLessThan(plain);
    expect(plain - feel).toBeGreaterThan(0.08);
    button = "light";
    expect(restartAt({ ...RULES, feel: { recoveryCancel: 0.5 } })).toBe(restartAt(RULES));
  });

  it("scatter: bowled bodies are sent off to their own side of the flight line, not along it", () => {
    const LAUNCH = { speed: 3.5, radiusScale: 1.5, damage: 6, transfer: 0.75, keep: 0.8, maxTime: 0.8 };
    const LAUNCHER: FighterDef = { ...FIGHTER, moves: { ...FIGHTER.moves, h: atk({ id: "h", startup: 0.1, damage: 12, light: false, reaction: "knockdown", knockback: 8, range: 1.5 }) } };
    const spread = (scatter: number) => {
      const s = new MeleeSim({ rules: { ...RULES, launch: { ...LAUNCH, scatter } }, fighter: LAUNCHER, arena: { ...ARENA, props: [] }, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.4 }, { arch: "brawler", x: 0.3, z: 3.0 }, { arch: "brawler", x: -0.3, z: 3.0 }] });
      for (const e of s.enemies) { e.cooldown = 1e9; e.yaw = Math.PI; }
      const ev = [...press(s, "heavy"), ...run(s, 1.2)];
      const [, b, c] = s.enemies;
      return { bowls: ev.filter((e) => e.kind === "bowl").length, gap: Math.abs(b!.x - c!.x), right: b!.x, left: c!.x };
    };
    const plain = spread(0), split = spread(0.5);
    expect(split.bowls).toBeGreaterThanOrEqual(2);
    expect(split.right).toBeGreaterThan(0.3);
    expect(split.left).toBeLessThan(-0.3);
    expect(split.gap).toBeGreaterThan(plain.gap + 0.8);
  });
});
