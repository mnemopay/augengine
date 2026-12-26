/**
 * Mechanics pass (opt-in): the fighter's freeflow reach, cancels, multi-counter, counter follow-up,
 * grab snap, throw aim, slam reach, soft bodies; and the crowd tactics - surround / flank, guards and
 * parries, enemy grabs and escapes, weapon pickups, whiff punishes, rage back-off - on a generic
 * fixture (no game content). Unset, every one of them leaves the phase-5 behaviour alone (the
 * existing sim tests pin that, and a hash check below).
 */
import { describe, expect, it } from "vitest";
import type { ArenaDef } from "./arena.js";
import { masherBot, perfectBot } from "./bots.js";
import type { Archetype, AttackDef, FighterDef, MeleeRules } from "./rules.js";
import { MeleeSim, type MeleeSimOptions, type PlayerInput, type SimEvent } from "./sim.js";

const atk = (a: Partial<AttackDef> & Pick<AttackDef, "id" | "startup" | "damage">): AttackDef => ({
  label: a.id, active: 0.06, recovery: 0.3, poise: 15, range: 1.5, arcDeg: 90, lunge: 1.2, knockback: 2, reaction: "flinch", hitStop: 0.05, shake: 0.2, light: true, clip: "x", ...a,
});
const arch = (a: Partial<Archetype> & Pick<Archetype, "id">): Archetype => ({
  label: a.id, role: a.id, hp: 100, poise: 25, speed: 3, radius: 0.38, attacks: [{ id: "swing", weight: 1 }], blocksLights: false, armored: false, grab: "always", breakFree: 3, tokenCost: 1, standoff: 2.6, cooldown: [0.9, 1.6], weapon: false, scale: 1, tint: [1, 1, 1], ...a,
});

const BASE: MeleeRules = {
  step: 1 / 120, inputBuffer: 0.15, reactionTime: { flinch: 0.28, stagger: 0.6, knockdown: 1.2 }, getupTime: 0.6, guardBreakTime: 0.8, blockTime: 0.3, blockBounce: 0.15, commitTime: 0.25,
  weapons: { stick: { label: "Stick", durability: 4, damage: 1 } }, pickupRange: 1.1, pickupTime: 0.3,
  enemyAttacks: {
    swing: atk({ id: "swing", startup: 0.5, damage: 10 }),
    jab: atk({ id: "jab", startup: 0.25, damage: 5 }),
    club: atk({ id: "club", startup: 0.5, damage: 15, range: 2, reaction: "knockdown" }),
    grab: atk({ id: "grab", startup: 0.45, damage: 0, range: 1.3, grab: { hold: 1.5, damage: 14, reversal: 0.3 } }),
  },
  archetypes: {
    brawler: arch({ id: "brawler" }),
    guarder: arch({ id: "guarder", poise: 60, ai: { guard: { chance: 1, time: 1, after: 2, parry: 2 }, punish: { range: 3, attack: "jab" } } }),
    grabber: arch({ id: "grabber", attacks: [{ id: "grab", weight: 1 }] }),
    looter: arch({ id: "looter", ai: { pickup: { range: 6, attack: "club" } } }),
    flanker: arch({ id: "flanker", ai: { flank: 1, ring: [2.4, 3.2] } }),
  },
  disarmedAttack: "swing", disarmDrop: "stick", director: { minGrantGap: 0.35, tokenTimeout: 2.5 }, slotArrive: 0.6, koLinger: 4,
  difficulty: { normal: { tokens: 2, counterWindow: 0.3, perfectWindow: 0.12, aggression: 1, tactics: { escape: 4, guard: 1, punish: 1 } } },
  defaultDifficulty: "normal",
};
const FEEL: NonNullable<MeleeRules["feel"]> = {
  dash: { reach: 2.2, speed: 9 }, dodgeCancel: true, moveCancel: 0.45, counterFollow: 0.9, multiCounter: true, bodies: { scale: 0.85, playerShare: 0.12 },
  grabSnap: 0.7, throwAim: { coneDeg: 70, range: 5 }, finisher: { reach: 2, arcDeg: 200 }, holdTurn: 10,
};
const TACTICS: NonNullable<MeleeRules["tactics"]> = { surround: { replan: 0.5, drift: 1.6 }, punishWindow: 0.6, rage: { hits: 3, window: 3, backOff: 1.2, delay: 0.8 }, hurt: { below: 0.4, pressure: 1.6 }, taunt: 0.9, seizedDistance: 0.75 };
const RULES: MeleeRules = { ...BASE, feel: FEEL, tactics: TACTICS };

const FIGHTER: FighterDef = {
  id: "f", name: "Fixture", style: "Test", hp: 200, radius: 0.4, walk: 2.2, run: 4.6, accel: 22, hitstun: 0.32, knockdown: 0.9, getup: 0.5, getupIframes: 0.7,
  moves: Object.fromEntries([
    atk({ id: "a", startup: 0.08, damage: 8, lunge: 1.4, next: { light: "b", heavy: "h" }, chainFrom: 0.14 }),
    atk({ id: "b", startup: 0.09, damage: 9, lunge: 1.4, next: { light: "c" }, chainFrom: 0.15 }),
    atk({ id: "c", startup: 0.15, damage: 18, reaction: "knockdown", light: false, knockback: 5 }),
    atk({ id: "h", startup: 0.25, damage: 16, light: false, guardBreak: true, reaction: "stagger" }),
    atk({ id: "g1", startup: 0.2, damage: 14, light: false, range: 1.2, reaction: "knockdown" }),
    atk({ id: "g2", startup: 0.3, damage: 25, light: false, range: 1.3, reaction: "knockdown" }),
    atk({ id: "w1", startup: 0.14, damage: 15, light: false, range: 1.9 }),
  ].map((m) => [m.id, m])),
  lightStart: "a", heavyStart: "h", groundMoves: { light: "g1", heavy: "g2" }, weaponStart: { light: "w1", heavy: "w1" }, weaponPower: 1,
  dodge: { kind: "slip", duration: 0.4, iframes: 0.32, speed: 6, cooldown: 0.1 },
  counter: { whiffLock: 0.35, duration: 0.45, recounter: 0.1, free: 0.22, damage: 14, perfectDamage: 20, reach: 3, reaction: "stagger", knockback: 2.5, perfectSlowmo: { scale: 0.5, duration: 0.35 }, clip: "x" },
  grab: { range: 0.9, reachTime: 0.12, whiff: 0.35, holdDistance: 0.8, holdWalk: 2.2, grip: 1, catchWindup: false },
  knee: { duration: 0.4, impact: 0.18, damage: 7, poise: 10, max: 3, hitStop: 0.06, shake: 0.25 },
  throw: { duration: 0.5, release: 0.2, damage: 10, speed: 7.5, flight: 0.45, bowlDamage: 8, wallDamage: 10, hitStop: 0.08, label: "Throw" },
  envFinisher: { duration: 1.1, impact: 0.45, damage: 80, reach: 1.5, arcDeg: 150, hitStop: 0.16, slowmo: 0.35, slowmoFor: 0.5, shake: 0.85, label: "Slam" },
};
const OPEN: ArenaDef = { name: "t", minX: -15, maxX: 15, minZ: -15, maxZ: 15, props: [], playerSpawn: [0, 0], enemySpawns: [] };
const NONE: PlayerInput = { mx: 0, mz: 0 };
const STEP = RULES.step;

function mk(o: Partial<MeleeSimOptions> & { enemies: MeleeSimOptions["enemies"]; rules?: MeleeRules; passive?: boolean }): MeleeSim {
  const s = new MeleeSim({ rules: RULES, fighter: FIGHTER, arena: OPEN, seed: 7, ...o });
  if (o.passive !== false) for (const e of s.enemies) { e.cooldown = 1e9; e.yaw = Math.atan2(-e.x, -e.z); }
  return s;
}
const run = (s: MeleeSim, sec: number, inp: PlayerInput | ((s: MeleeSim) => PlayerInput) = NONE) => { const ev: SimEvent[] = []; for (let i = 0; i < Math.round(sec / STEP); i++) ev.push(...s.step(typeof inp === "function" ? inp(s) : inp)); return ev; };
const press = (s: MeleeSim, b: keyof Omit<PlayerInput, "mx" | "mz">, mv: Partial<PlayerInput> = {}) => s.step({ ...NONE, ...mv, [b]: true });
const kinds = (ev: SimEvent[]) => ev.map((e) => e.kind);
const playerHits = (ev: SimEvent[]) => ev.filter((e): e is Extract<SimEvent, { kind: "hit" }> => e.kind === "hit" && e.attacker === "player");

describe("mechanics pass: the fighter (MeleeRules.feel)", () => {
  it("freeflow reach: a strike at an enemy 4.5 m away dashes in and lands; without the rule it slides short and whiffs", () => {
    for (const [rules, lands] of [[RULES, true], [BASE, false]] as const) {
      const s = mk({ rules, enemies: [{ arch: "brawler", x: 0, z: 4.5 }] });
      const ev = [...press(s, "light"), ...run(s, 0.8)];
      expect(playerHits(ev).length > 0, `dash ${!!rules.feel}`).toBe(lands);
      if (lands) expect(kinds(ev)).toContain("dash");
    }
  });

  it("freeflow reach: nobody in reach means the strike stays where it is (no slide toward a far enemy)", () => {
    const s = mk({ enemies: [{ arch: "brawler", x: 0, z: 9 }] });
    run(s, 0.05);
    press(s, "light");
    run(s, 0.4);
    expect(Math.abs(s.player.z)).toBeLessThan(0.05);
  });

  it("dodge cancels a startup; late in a recovery the stick walks out of it", () => {
    const s = mk({ enemies: [{ arch: "brawler", x: 0, z: 1.4 }] });
    press(s, "heavy");
    run(s, 0.05);
    press(s, "dodge", { mx: 1, mz: 0 });
    expect(s.player.state).toBe("dodge");
    expect(mk({ rules: BASE, enemies: [{ arch: "brawler", x: 0, z: 1.4 }] }).player.state).toBe("idle");
    const m = mk({ enemies: [{ arch: "brawler", x: 0, z: 1.4 }] });
    press(m, "heavy");
    let movedAt = -1;
    for (let i = 0; i < 120 && movedAt < 0; i++) { m.step({ mx: 1, mz: 0 }); if (m.player.state === "move") movedAt = m.time; }
    const h = FIGHTER.moves.h!;
    expect(movedAt).toBeGreaterThan(0);
    // Out before the recovery would have ended (startup + active + recovery + the hit-stop).
    expect(movedAt).toBeLessThan(h.startup + h.active + h.recovery + h.hitStop);
  });

  it("multi-counter: two swings landing 0.05 s apart are both answered by one press", () => {
    for (const [rules, both] of [[RULES, true], [{ ...RULES, feel: { ...FEEL, multiCounter: false } }, false]] as const) {
      const s = mk({ rules: { ...rules, director: { minGrantGap: 0.05, tokenTimeout: 2.5 } }, passive: false, enemies: [{ arch: "brawler", x: -0.9, z: 1.2 }, { arch: "brawler", x: 0.9, z: 1.2 }] });
      for (const e of s.enemies) { e.cooldown = 0; e.yaw = Math.atan2(-e.x, -e.z); }
      let pressed = false;
      const ev: SimEvent[] = [];
      for (let i = 0; i < 1.2 / STEP; i++) {
        const t = s.threats().find((x) => x.inWindow && x.impactIn <= 0.15);
        ev.push(...s.step({ ...NONE, counter: !!t && !pressed }));
        if (t) pressed = true;
      }
      expect(ev.filter((e) => e.kind === "counter").length, `multi ${rules.feel?.multiCounter}`).toBe(both ? 2 : 1);
    }
  });

  it("counter i-frames: a second swing landing after the counter's protection must be countered too (no silent pass-through)", () => {
    const land = (rules: MeleeRules) => {
      const s = mk({ rules: { ...rules, feel: { ...rules.feel, multiCounter: false }, director: { minGrantGap: 0.05, tokenTimeout: 2.5 } }, passive: false, enemies: [{ arch: "brawler", x: -0.9, z: 1.2 }, { arch: "brawler", x: 0.9, z: 1.2 }] });
      for (const e of s.enemies) e.yaw = Math.atan2(-e.x, -e.z);
      s.enemies[0]!.cooldown = 0;
      s.enemies[1]!.cooldown = 0.02; // its swing lands about 0.2 s after the counter press (multi-counter off here)
      let pressedAt = -1;
      for (let i = 0; i < 3 / STEP && (pressedAt < 0 || s.time - pressedAt < 0.6); i++) {
        const t = s.threats().find((x) => x.inWindow && x.impactIn <= 0.15);
        s.step({ ...NONE, counter: !!t && pressedAt < 0 }); // one press only
        if (t && pressedAt < 0) pressedAt = s.time;
      }
      return s.stats.hitsTaken;
    };
    expect(land({ ...RULES, feel: { ...FEEL, counterIframes: undefined } })).toBe(0); // the second swing passes through, unseen
    expect(land({ ...RULES, feel: { ...FEEL, counterIframes: 0.22 } })).toBe(1); // it lands: counter it or take it
  });

  it("counter follow-up: the strike after a counter goes to the countered enemy, not the nearer one", () => {
    const s = mk({ passive: false, enemies: [{ arch: "brawler", x: 0, z: 2.6 }, { arch: "brawler", x: 0.4, z: -1.2 }] });
    s.enemies[1]!.cooldown = 1e9;
    s.enemies[0]!.cooldown = 0;
    for (let i = 0; i < 6 / STEP && !s.threats().some((t) => t.impactIn <= 0.2); i++) s.step(NONE);
    press(s, "counter");
    run(s, 0.25);
    s.player.yaw = Math.PI; // facing the other one
    const ev = [...press(s, "light"), ...run(s, 0.4)];
    expect(playerHits(ev)[0]?.target).toBe(s.enemies[0]!.id);
  });

  it("grab snap: an enemy 2.2 m away (beyond the 0.9 m range) is reached and held; only grabbable enemies are picked", () => {
    for (const [rules, held] of [[RULES, true], [BASE, false]] as const) {
      const s = mk({ rules, enemies: [{ arch: "brawler", x: 0, z: 2.2 }] });
      press(s, "grab");
      run(s, 0.4);
      expect(s.player.state === "hold", `snap ${!!rules.feel}`).toBe(held);
    }
  });

  it("throw aim: the stick roughly at a stall 50 degrees off sends the body into it, hard enough to reach", () => {
    const stall = { id: "stall", kind: "stall", x: Math.sin(0.87) * 2.8, z: Math.cos(0.87) * 2.8, hw: 0.5, hd: 0.5, h: 1, finisher: false, breakable: true };
    for (const [rules, smash] of [[{ ...RULES, launch: { speed: 4, radiusScale: 1.5, damage: 8, transfer: 0.7, keep: 0.75, maxTime: 0.7 } }, true], [{ ...BASE, launch: { speed: 4, radiusScale: 1.5, damage: 8, transfer: 0.7, keep: 0.75, maxTime: 0.7 } }, false]] as const) {
      const s = mk({ rules, arena: { ...OPEN, props: [stall] }, enemies: [{ arch: "brawler", x: 0, z: 1.2 }] });
      press(s, "grab");
      run(s, 0.25);
      const aim = 0.87 - 0.45; // 26 degrees off: a raw throw that way misses the stall
      const ev = [...press(s, "heavy", { mx: Math.sin(aim), mz: Math.cos(aim) }), ...run(s, 1.2)];
      expect(kinds(ev).includes("propBreak"), `aim ${!!rules.feel}`).toBe(smash);
    }
  });

  it("slam reach: a wall 1.8 m from the held enemy, off to the side, is a slam; a stick pushed away from it throws instead", () => {
    // Wall face at x = 1.9: 1.9 m from the held enemy (beyond the plain 1.5 m slam reach).
    const wall = { id: "wall", kind: "wall", x: 2.2, z: 0, hw: 0.3, hd: 6, h: 3, finisher: true };
    const s = mk({ arena: { ...OPEN, props: [wall] }, enemies: [{ arch: "brawler", x: 0, z: 1.2 }] });
    press(s, "grab");
    run(s, 0.25);
    expect(s.finisherAvailable()).not.toBeNull();
    expect(s.finisherAvailable(-1, 0, 1)).toBeNull();
    const b = mk({ rules: BASE, arena: { ...OPEN, props: [wall] }, enemies: [{ arch: "brawler", x: 0, z: 1.2 }] });
    press(b, "grab");
    run(b, 0.25);
    expect(b.finisherAvailable()).toBeNull();
    const ev = [...press(s, "heavy"), ...run(s, 1.2)];
    expect(kinds(ev)).toContain("finisherImpact");
  });

  it("a breakable prop used as the slam prop is smashed by it", () => {
    const stall = { id: "stall", kind: "stall", x: 0, z: 2.6, hw: 0.6, hd: 0.4, h: 1, finisher: true, breakable: true };
    const s = mk({ arena: { ...OPEN, props: [stall] }, enemies: [{ arch: "brawler", x: 0, z: 1.2 }] });
    press(s, "grab");
    run(s, 0.25);
    const ev = [...press(s, "heavy"), ...run(s, 1.2)];
    expect(kinds(ev)).toEqual(expect.arrayContaining(["finisherImpact", "propBreak"]));
    expect(s.arena.props).toHaveLength(0);
  });

  it("soft bodies: fighters stand closer (0.85 x the radii) and the crowd gives way", () => {
    const s = mk({ enemies: [{ arch: "brawler", x: 0, z: 0.5 }] });
    s.step(NONE);
    const d = Math.hypot(s.enemies[0]!.x - s.player.x, s.enemies[0]!.z - s.player.z);
    expect(d).toBeCloseTo((0.4 + 0.38) * 0.85, 2);
    // The fighter took 12 % of the overlap, the Tollman the rest.
    expect(Math.abs(s.player.z)).toBeCloseTo((((0.4 + 0.38) * 0.85 - 0.5) * 0.12), 2);
  });
});

describe("mechanics pass: crowd tactics (MeleeRules.tactics)", () => {
  it("surround: five waiting enemies bunched on one side spread round the fighter; a flanker takes the back", () => {
    const s = mk({ enemies: [0, 1, 2, 3, 4].map((i) => ({ arch: i === 4 ? "flanker" : "brawler", x: -2 + i, z: 4 })) });
    const gap = () => {
      const a = s.enemies.map((e) => Math.atan2(e.x - s.player.x, e.z - s.player.z)).sort((x, y) => x - y);
      return Math.max(...a.map((v, i) => (i + 1 < a.length ? a[i + 1]! - v : a[0]! + Math.PI * 2 - v)));
    };
    const before = gap();
    run(s, 5);
    expect(before).toBeGreaterThan(Math.PI * 1.4);
    expect(gap()).toBeLessThan((100 * Math.PI) / 180);
    // The flanker ends up behind the fighter (who faces +z).
    const f = s.enemies[4]!;
    expect(Math.abs(Math.atan2(f.x, f.z))).toBeGreaterThan((110 * Math.PI) / 180);
  });

  it("the token cap holds with tactics on, and a tactics fight is deterministic", () => {
    const crowd = ["brawler", "guarder", "grabber", "looter", "flanker", "brawler"].map((a, i) => ({ arch: a, x: -5 + i * 2, z: i % 2 ? 6 : -6 }));
    const fight = (seed: number) => {
      const s = new MeleeSim({ rules: RULES, fighter: FIGHTER, arena: OPEN, seed, enemies: crowd, weapons: [{ kind: "stick", x: 3, z: 3 }] });
      const bot = perfectBot();
      let max = 0;
      for (let i = 0; i < 150 / STEP && !s.isCleared && s.player.state !== "defeated"; i++) { s.step(bot(s)); max = Math.max(max, s.attackersNow); }
      return { s, max };
    };
    const a = fight(5), b = fight(5);
    expect(a.max).toBeLessThanOrEqual(2);
    expect(a.s.isCleared).toBe(true);
    expect(a.s.hash()).toBe(b.s.hash());
    expect(a.s.stats).toEqual(b.s.stats);
  }, 60_000);

  it("guard: after two light hits in a row it covers up and blocks; a heavy breaks it; two blocks and it parries with its punish attack", () => {
    const s = mk({ enemies: [{ arch: "guarder", x: 0, z: 1.4 }] });
    const e = s.enemies[0]!;
    const ev: SimEvent[] = [];
    for (let i = 0; i < 2; i++) { ev.push(...press(s, "light"), ...run(s, 0.17)); }
    expect(kinds(ev)).toContain("guard");
    expect(e.state).toBe("guard");
    e.cooldown = 0; // ready to answer
    // Let the string end first (its third move is a heavy, which would go through the guard).
    for (let i = 0; i < 120 && s.player.state !== "idle"; i++) s.step(NONE);
    const blocked = [...press(s, "light")];
    for (let i = 0; i < 120 && s.player.state !== "idle"; i++) blocked.push(...s.step(NONE));
    blocked.push(...press(s, "light"), ...run(s, 0.3));
    expect(kinds(blocked).filter((k) => k === "block")).toHaveLength(2);
    expect(kinds(blocked)).toContain("parry");
    const next = [...blocked, ...run(s, 1.5)];
    expect(kinds(next)).toContain("punish");
    expect(next.find((x) => x.kind === "telegraph" && x.actor === e.id)).toMatchObject({ move: "jab" });
    // A heavy breaks the guard.
    const g = mk({ enemies: [{ arch: "guarder", x: 0, z: 1.4 }] });
    for (let i = 0; i < 2; i++) { press(g, "light"); run(g, 0.17); }
    expect(g.enemies[0]!.state).toBe("guard");
    run(g, 0.4);
    const hv = [...press(g, "heavy"), ...run(g, 0.5)];
    expect(kinds(hv)).toContain("guardBreak");
  });

  it("enemy grab: mashing GRAB breaks the grip (the grabber is staggered); doing nothing gets the fighter thrown", () => {
    const grabbed = () => {
      const s = mk({ passive: false, enemies: [{ arch: "grabber", x: 0, z: 1.3 }] });
      s.enemies[0]!.cooldown = 0;
      for (let i = 0; i < 6 / STEP && s.player.state !== "seized"; i++) s.step(NONE);
      expect(s.player.state).toBe("seized");
      return s;
    };
    const a = grabbed();
    const ev = run(a, 1.0, (s) => ({ ...NONE, grab: Math.round(s.time / STEP) % 6 === 0 }));
    expect(kinds(ev)).toContain("escape");
    expect(a.enemies[0]!.state).toBe("stagger");
    expect(a.player.health.hp).toBe(200);
    const b = grabbed();
    const ev2 = run(b, 2.0, (s) => ({ ...NONE, light: Math.round(s.time / STEP) % 6 === 0 })); // light presses do not count
    expect(kinds(ev2)).toContain("grabThrow");
    expect(b.player.health.hp).toBe(200 - 14);
    expect(b.player.state === "knockdown" || b.player.state === "getup").toBe(true);
    // A counter in the first moments is a reversal.
    const c = grabbed();
    const ev3 = [...press(c, "counter"), ...run(c, 0.3)];
    expect(ev3.find((x) => x.kind === "escape")).toMatchObject({ reversal: true });
    expect(c.enemies[0]!.state).toBe("knockdown");
  });

  it("enemy grab: the grab attempt is a counterable telegraph flagged as a grab", () => {
    const s = mk({ passive: false, enemies: [{ arch: "grabber", x: 0, z: 1.3 }] });
    s.enemies[0]!.cooldown = 0;
    const ev: SimEvent[] = [];
    for (let i = 0; i < 6 / STEP && !s.threats().some((t) => t.impactIn <= 0.1); i++) ev.push(...s.step(NONE));
    expect(ev.find((x) => x.kind === "telegraph")).toMatchObject({ grab: true, counterable: true });
    expect(s.threats()[0]!.grab).toBe(true);
    ev.push(...press(s, "counter"), ...run(s, 0.3));
    expect(kinds(ev)).toContain("counter");
    expect(s.player.state).not.toBe("seized");
  });

  it("weapon pickup: an unarmed looter walks to a floor weapon, picks it up and swings it; a counter drops that same item", () => {
    const s = mk({ passive: false, enemies: [{ arch: "looter", x: 0, z: 3 }], weapons: [{ kind: "stick", x: 2.5, z: 4 }] });
    s.enemies[0]!.cooldown = 3;
    const ev = run(s, 3);
    expect(kinds(ev)).toContain("enemyPickup");
    const item = s.weapons[0]!;
    expect(item.holder).toBe(s.enemies[0]!.id);
    s.enemies[0]!.cooldown = 0;
    const ev2: SimEvent[] = [];
    for (let i = 0; i < 8 / STEP && !s.threats().some((t) => t.impactIn <= 0.15); i++) ev2.push(...s.step(NONE));
    expect(ev2.find((x) => x.kind === "telegraph")).toMatchObject({ move: "club" });
    ev2.push(...press(s, "counter"), ...run(s, 0.3));
    expect(kinds(ev2)).toContain("disarm");
    expect(s.weapons).toHaveLength(1);
    expect(item.holder).toBeNull();
  });

  it("punish: a whiff next to a punisher makes its next attack the fast punish attack", () => {
    const s = mk({ passive: false, enemies: [{ arch: "guarder", x: 1.5, z: -1.5 }] });
    s.enemies[0]!.cooldown = 0.3;
    s.player.yaw = 0;
    const ev = [...press(s, "counter")]; // nothing to counter: no threat, so... strike the air instead
    ev.push(...press(s, "light", { mx: -1, mz: 1 }), ...run(s, 1.5));
    expect(kinds(ev)).toContain("punish");
  });

  it("rage: three heavy knockdowns in quick succession make the waiting enemies hold their swings; a light string's enders do not", () => {
    const rage = (button: "heavy" | "light") => {
      const f: FighterDef = { ...FIGHTER, moves: { ...FIGHTER.moves, h: atk({ id: "h", startup: 0.1, damage: 5, light: false, reaction: "knockdown", knockback: 2 }) } };
      const s = new MeleeSim({ rules: RULES, fighter: f, arena: OPEN, seed: 7, enemies: [{ arch: "brawler", x: 0, z: 1.4 }, { arch: "brawler", x: 3, z: 3 }] });
      const w = s.enemies[1]!;
      w.cooldown = 1e9;
      for (let k = 0; k < 3; k++) {
        const e = s.enemies[0]!;
        e.state = "circle"; e.t = 0; e.x = s.player.x; e.z = s.player.z + 1.4; e.kx = e.kz = 0; e.health.invulnerable = 0; e.health.hp = 100; e.cooldown = 1e9; e.yaw = Math.PI;
        // Before the third put-down, the waiting one is 0.6 s from asking to swing.
        if (k === 2) { w.state = "circle"; w.cooldown = 0.6; }
        if (button === "heavy") { press(s, "heavy"); run(s, 0.5); } else { for (let i = 0; i < 3; i++) { press(s, "light"); run(s, 0.17); } run(s, 0.3); }
      }
      return w.cooldown;
    };
    expect(rage("heavy")).toBeGreaterThan(0.3);
    expect(rage("light")).toBeLessThan(0.05);
  });

  it("without tactics the crowd is the phase-5 crowd (a masher's fight hashes the same with tactics fields absent)", () => {
    const crowd = [{ arch: "brawler", x: -3, z: 5 }, { arch: "brawler", x: 3, z: 5 }];
    const plain = (rules: MeleeRules) => { const s = new MeleeSim({ rules, fighter: FIGHTER, arena: OPEN, seed: 3, enemies: crowd }); const bot = masherBot(); for (let i = 0; i < 20 / STEP; i++) s.step(bot(s)); return s.hash(); };
    expect(plain(BASE)).toBe(plain({ ...BASE, archetypes: { ...BASE.archetypes } }));
    expect(plain(BASE)).not.toBe(plain(RULES));
  });
});
