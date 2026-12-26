/**
 * MeleeSim: a crowd street-fight as pure, deterministic logic (no renderer, no physics engine).
 * One `step()` = `rules.step` seconds. A browser game and headless tests drive the same class.
 *
 * Data in: `MeleeRules` (enemies, reactions, director, weapons, difficulty) and one `FighterDef`
 * (the playable fighter's moves and style). Built on the engine's gameplay kit: health with poise
 * and invulnerability (`createHealth` / `applyDamage` / `tickHealth`), per-actor hit-stop
 * (`HitStop`), target picking (`pickLockTarget`, used as attack magnetism), the behaviour-tree
 * builders for the enemy decision layer, and the seeded RNG (`mulberry32`).
 *
 * Why strikes resolve by range + arc and not with `CombatWorld` bone hurtboxes: those need Rapier
 * colliders driven by the rendered skeleton, so the outcome would depend on frame rate and the
 * renderer; a crowd brawler needs every hit readable and the sim reproducible headless.
 *
 * Order per step: buffer inputs -> fighter -> enemies (decide, act, hit checks) -> director grants
 * tokens -> movement, separation, arena collision -> health timers -> stats.
 */
import {
  BehaviorTree,
  action,
  condition,
  selector,
  sequence,
} from "../gameplay/behavior-tree.js";
import { HitStop, applyDamage, createHealth, pickLockTarget, tickHealth, type Health } from "../gameplay/combat.js";
import { mulberry32 } from "../gameplay/triggers.js";
import { boxDistance, collide, finisherPropFor, type ArenaDef, type Prop } from "./arena.js";
import { AttackTokenDirector } from "./director.js";
import { InputBuffer, MELEE_BUTTONS, type MeleeButton } from "./input-buffer.js";
import { moveOf, type Archetype, type ArchetypeAI, type AttackDef, type FighterDef, type MeleeRules, type Reaction } from "./rules.js";

// -- Types --------------------------------------------------------------------------------

export interface PlayerInput {
  /** World-space XZ move direction, magnitude 0..1. */
  mx: number;
  mz: number;
  light?: boolean;
  heavy?: boolean;
  counter?: boolean;
  grab?: boolean;
  dodge?: boolean;
}

export type PlayerState =
  | "idle" | "move" | "attack" | "counter" | "counterWhiff" | "dodge" | "grabReach" | "grabWhiff"
  | "hold" | "knee" | "throw" | "finisher" | "pickup" | "hitstun" | "knockdown" | "getup" | "defeated"
  /** Mechanics pass (opt-in rules): closing on a far target before a strike (feel.dash); held by an enemy (an enemy grab). */
  | "dash" | "seized";

export type EnemyState =
  | "approach" | "circle" | "close" | "windup" | "active" | "recover" | "block" | "hitstun"
  | "stagger" | "knockdown" | "getup" | "grabbed" | "thrown" | "slammed" | "ko"
  /** Morale (MeleeRules.morale): backing off after a finisher, running away, cowering. */
  | "hesitate" | "flee" | "cower"
  /** Crowd tactics (MeleeRules.tactics): covering up, taunting, holding the fighter, walking to / picking up a floor weapon. */
  | "guard" | "taunt" | "grapple" | "fetch" | "pickupItem";

/** A blunt weapon lying on the floor or in the fighter's hands. */
export interface WeaponItem {
  id: string;
  kind: string;
  x: number;
  z: number;
  yaw: number;
  durability: number;
  /** Actor id holding it, or null when it lies on the floor. */
  holder: string | null;
  /** Broken: no longer in the fight. */
  gone: boolean;
}

export interface Actor {
  id: string;
  team: "player" | "enemy";
  arch: Archetype | null;
  x: number;
  z: number;
  yaw: number;
  /** Self-propelled velocity. */
  vx: number;
  vz: number;
  /** Knockback velocity (decays). */
  kx: number;
  kz: number;
  radius: number;
  health: Health;
  state: PlayerState | EnemyState;
  /** Seconds in the current state. */
  t: number;
  /** Length of the current timed state. */
  dur: number;
  move: AttackDef | null;
  moveTarget: string | null;
  hitSet: Set<string>;
  /** Player: the enemy being held (or the weapon being picked up). Enemy: the player holding it. */
  link: string | null;
  // player only
  holdT: number;
  knees: number;
  finisher: { prop: Prop; cx: number; cz: number } | null;
  dodgeX: number;
  dodgeZ: number;
  dodgeCd: number;
  impacted: boolean;
  /** Sim time a dodge last made an attack miss (evade counters), or -Infinity. */
  evadedAt: number;
  armed: string | null;
  // enemy only
  cooldown: number;
  slot: number;
  strafe: number;
  waited: number;
  weapon: boolean;
  koFor: number;
  removed: boolean;
  stomped: boolean;
  /** Recent hits taken (break-away counting) and when the count started. */
  comboHits: number;
  comboStart: number;
  /** Sim time until which a wake-up wind-up is armoured (see MeleeRules.wakeUp). */
  wakeUntil: number;
  /** Seconds left as a flying body (MeleeRules.launch); 0 = not flying. */
  flyT: number;
  /** Morale broken: flees / cowers, never attacks again (MeleeRules.morale). */
  broken: boolean;
  // -- mechanics pass (opt-in rules) --
  /** Player: the enemy holding them (seized), escape presses so far, the last whiff, the last counter. */
  heldBy: string | null;
  escape: number;
  whiffAt: number;
  counterAt: number;
  counterTarget: string | null;
  /** Player: the move a dash is closing in for, and its target. Throw: the distance the throw must carry (throwAim), or 0. */
  dashMove: AttackDef | null;
  throwDist: number;
  /** Enemy: a floor weapon it carries (picked up), or is walking to. */
  armedItem: string | null;
  fetchItem: string | null;
  /** Enemy (tactics): where its slot should go round the fighter, its ring phase, guard blocks, next attack is a punish. */
  slotGoal: number;
  ringPh: number;
  guardBlocks: number;
  lightStreak: number;
  punishNext: boolean;
}

export type SimEvent =
  | { kind: "attack"; actor: string; move: string }
  | { kind: "telegraph"; actor: string; move: string; counterable: boolean; impactIn: number; grab?: boolean }
  | { kind: "hit"; attacker: string; target: string; move: string; damage: number; reaction: Reaction | "armor" | "held"; x: number; z: number; dirX: number; dirZ: number; ko: boolean; heavy: boolean; shake: number; hitStop: number }
  | { kind: "block"; attacker: string; target: string; x: number; z: number }
  | { kind: "guardBreak"; attacker: string; target: string }
  | { kind: "counter"; target: string; perfect: boolean; x: number; z: number; damage: number; ko: boolean; second?: boolean }
  | { kind: "counterWhiff" }
  | { kind: "dodge" }
  | { kind: "evade"; attacker: string }
  | { kind: "grab"; target: string; caught: boolean }
  | { kind: "grabWhiff" }
  | { kind: "breakFree"; target: string }
  | { kind: "throw"; target: string }
  | { kind: "bowl"; target: string; by: string }
  /** A flying body smashed a breakable prop (it left the arena). */
  | { kind: "propBreak"; prop: string; propKind: string; by: string; x: number; z: number; dirX: number; dirZ: number; speed: number }
  /** Morale: an enemy hesitates after a finisher nearby / breaks and runs / cowers. */
  | { kind: "shaken"; target: string }
  | { kind: "flee"; target: string }
  | { kind: "cower"; target: string }
  | { kind: "wallSplat"; target: string; x: number; z: number }
  | { kind: "finisher"; target: string; prop: string }
  | { kind: "finisherImpact"; target: string; prop: string; propKind: string; x: number; z: number; ko: boolean }
  | { kind: "slowmo"; scale: number; duration: number }
  | { kind: "ko"; target: string }
  | { kind: "disarm"; target: string }
  | { kind: "breakAway"; target: string }
  | { kind: "spawn"; target: string; arch: string }
  /** `from`: who let go of it (the fighter, a disarmed or downed enemy). */
  | { kind: "weaponDrop"; item: string; weapon: string; x: number; z: number; from?: string }
  | { kind: "pickup"; item: string; weapon: string }
  | { kind: "weaponBreak"; item: string; weapon: string; x: number; z: number }
  | { kind: "playerDown" }
  /** Mechanics pass (opt-in rules): a dash strike, guards / parries, taunts, enemy grabs and escapes, enemy weapon pickups, whiff punishes. */
  | { kind: "dash"; target: string }
  | { kind: "guard"; target: string }
  | { kind: "parry"; target: string }
  | { kind: "taunt"; actor: string }
  | { kind: "enemyGrab"; actor: string }
  | { kind: "escape"; actor: string; reversal: boolean }
  | { kind: "grabThrow"; actor: string }
  | { kind: "enemyPickup"; actor: string; item: string; weapon: string }
  | { kind: "punish"; actor: string }
  | { kind: "waveClear"; time: number };

export interface Threat {
  attacker: string;
  move: string;
  /** Seconds until the hit lands (<= 0 while the swing is live). */
  impactIn: number;
  counterable: boolean;
  inWindow: boolean;
  distance: number;
  /** An enemy grab attempt (AttackDef.grab). */
  grab?: boolean;
}

export interface SimStats {
  steps: number;
  maxSimultaneousAttackers: number;
  /** Steps that had 0, 1, 2, 3+ attackers. */
  attackerHistogram: [number, number, number, number];
  damageTaken: number;
  damageDealt: number;
  hitsLanded: number;
  hitsTaken: number;
  counters: number;
  perfectCounters: number;
  counterWhiffs: number;
  blocked: number;
  dodges: number;
  evades: number;
  evadeCounters: number;
  grabs: number;
  catches: number;
  throws: number;
  finishers: number;
  kos: number;
  knockdownsTaken: number;
  stomps: number;
  pickups: number;
  weaponHits: number;
  weaponBreaks: number;
  /** Phase 5 (opt-in rules): bodies knocked down by flying bodies, props smashed, enemies shaken / broken. */
  bowls: number;
  propsBroken: number;
  shaken: number;
  fled: number;
  /** Mechanics pass (opt-in rules). */
  dashes: number;
  guards: number;
  parries: number;
  taunts: number;
  enemyGrabs: number;
  escapes: number;
  grabThrows: number;
  enemyPickups: number;
  punishes: number;
  clearedAt: number | null;
}

export interface EnemySpawn {
  arch: string;
  x: number;
  z: number;
}

export interface WeaponSpawn {
  kind: string;
  x: number;
  z: number;
  yaw?: number;
}

export interface MeleeSimOptions {
  rules: MeleeRules;
  fighter: FighterDef;
  arena: ArenaDef;
  seed?: number;
  /** Enemies in order; up to `maxAlive` are on the floor at once, the rest walk in as others drop. */
  enemies: EnemySpawn[];
  maxAlive?: number;
  /** Difficulty preset name (rules.difficulty key). Default rules.defaultDifficulty. */
  difficulty?: string;
  /** Overrides the difficulty's token count. */
  maxTokens?: number;
  /** Overrides the fighter's HP. */
  playerHp?: number;
  weapons?: WeaponSpawn[];
  /** Tests / tutorials: force an archetype's attack choice. */
  attackOverride?: Record<string, string>;
}

// -- Helpers ------------------------------------------------------------------------------

const ENEMY_FREE: ReadonlySet<string> = new Set(["approach", "circle", "close", "taunt", "fetch"]);
const ENEMY_ATTACKING: ReadonlySet<string> = new Set(["windup", "active"]);
/** Enemy states in which it cannot be struck. */
const ENEMY_UNTOUCHABLE: ReadonlySet<string> = new Set(["knockdown", "grabbed", "thrown", "slammed", "ko"]);
const REACTION_RANK: Record<Reaction, number> = { flinch: 0, stagger: 1, knockdown: 2 };

function wrap(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
const yawTo = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.atan2(b.x - a.x, b.z - a.z);
const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(b.x - a.x, b.z - a.z);

/** Is `b` inside `a`'s strike: within `range` of its body edge and `arcDeg` of its facing? */
function inStrike(a: Actor, b: Actor, range: number, arcDeg: number): boolean {
  const d = dist(a, b);
  if (d - b.radius > range) return false;
  if (d < 1e-4) return true;
  return Math.abs(wrap(yawTo(a, b) - a.yaw)) <= ((arcDeg / 2) * Math.PI) / 180;
}

function newActor(id: string, team: Actor["team"], arch: Archetype | null, x: number, z: number, hp: number, poise: number, radius: number): Actor {
  return {
    id, team, arch, x, z, yaw: 0, vx: 0, vz: 0, kx: 0, kz: 0, radius,
    health: createHealth(hp, { poise, poiseRegen: poise * 0.5, poiseDelay: 1.2 }),
    state: team === "player" ? "idle" : "approach", t: 0, dur: 0, move: null, moveTarget: null, hitSet: new Set(), link: null,
    holdT: 0, knees: 0, finisher: null, dodgeX: 0, dodgeZ: 0, dodgeCd: 0, impacted: false, evadedAt: -Infinity, armed: null,
    cooldown: 0, slot: 0, strafe: 1, waited: 0, weapon: arch?.weapon ?? false, koFor: 0, removed: false, stomped: false,
    comboHits: 0, comboStart: 0, wakeUntil: -Infinity, flyT: 0, broken: false,
    heldBy: null, escape: 0, whiffAt: -Infinity, counterAt: -Infinity, counterTarget: null, dashMove: null, throwDist: 0,
    armedItem: null, fetchItem: null, slotGoal: 0, ringPh: 0, guardBlocks: 0, lightStreak: 0, punishNext: false,
  };
}

interface EnemyBB {
  sim: MeleeSim;
  e: Actor;
  dt: number;
  d: number;
}

// -- Simulation ---------------------------------------------------------------------------

export class MeleeSim {
  readonly rules: MeleeRules;
  readonly fighter: FighterDef;
  readonly arena: ArenaDef;
  readonly player: Actor;
  readonly enemies: Actor[] = [];
  readonly weapons: WeaponItem[] = [];
  readonly director: AttackTokenDirector;
  readonly hitStop = new HitStop();

  /** Crowd hit-stop scale for the player's ordinary strikes (rules.crowdHitStop; 1 when unset). */
  crowdStopScale(p: Actor): number {
    const c = this.rules.crowdHitStop;
    if (!c) return 1;
    let n = 0;
    for (const e of this.enemies) if (!e.removed && e.state !== "ko" && e.state !== "knockdown" && Math.hypot(e.x - p.x, e.z - p.z) <= c.radius) n++;
    return n >= c.count ? c.scale : 1;
  }
  readonly buffer: InputBuffer<MeleeButton>;
  readonly stats: SimStats = {
    steps: 0, maxSimultaneousAttackers: 0, attackerHistogram: [0, 0, 0, 0], damageTaken: 0, damageDealt: 0, hitsLanded: 0, hitsTaken: 0,
    counters: 0, perfectCounters: 0, counterWhiffs: 0, blocked: 0, dodges: 0, evades: 0, evadeCounters: 0, grabs: 0, catches: 0, throws: 0,
    finishers: 0, kos: 0, knockdownsTaken: 0, stomps: 0, pickups: 0, weaponHits: 0, weaponBreaks: 0,
    bowls: 0, propsBroken: 0, shaken: 0, fled: 0,
    dashes: 0, guards: 0, parries: 0, taunts: 0, enemyGrabs: 0, escapes: 0, grabThrows: 0, enemyPickups: 0, punishes: 0, clearedAt: null,
  };
  readonly difficulty: string;
  readonly counterWindow: number;
  readonly perfectWindow: number;
  readonly aggression: number;
  time = 0;
  private readonly rng: () => number;
  private readonly queue: EnemySpawn[];
  private maxAlive: number;
  private spawned = 0;
  private weaponSeq = 0;
  private events: SimEvent[] = [];
  private readonly brain: BehaviorTree<EnemyBB>;
  private cleared = false;
  private readonly attackOverride: Record<string, string>;
  private readonly pendingAttack = new Map<string, AttackDef>();
  /** Moves on the HEAVY button (starters, heavy branches, heavy evade counters): only these launch bodies (MeleeRules.launch). */
  private readonly heavyMoves = new Set<string>();
  /** False while a light-button strike resolves (it never launches a body). */
  private strikeLaunch = true;
  /** Morale: enemies spawned in the current wave (since the last enqueue), and whether it has broken. */
  private waveSize = 0;
  private waveBroken = false;
  /** Tactics: next surround re-plan, the fighter's recent hits (rage), until when the crowd backs off, whether the current whiff gets punished. */
  private replanAt = 0;
  private readonly recentHits: number[] = [];
  private rageUntil = -Infinity;
  private whiffPunish = false;

  constructor(opts: MeleeSimOptions) {
    const { rules, fighter } = opts;
    this.rules = rules;
    this.fighter = fighter;
    // Own copy of the props: breakable ones leave the collision when smashed (MeleeRules.launch).
    this.arena = { ...opts.arena, props: opts.arena.props.map((p) => ({ ...p })) };
    this.rng = mulberry32(opts.seed ?? 1);
    this.attackOverride = opts.attackOverride ?? {};
    this.difficulty = opts.difficulty ?? rules.defaultDifficulty;
    const diff = rules.difficulty[this.difficulty];
    if (!diff) throw new Error(`melee: unknown difficulty "${this.difficulty}"`);
    this.counterWindow = diff.counterWindow;
    this.perfectWindow = diff.perfectWindow;
    this.aggression = diff.aggression;
    this.buffer = new InputBuffer<MeleeButton>(rules.inputBuffer);
    this.director = new AttackTokenDirector({ ...rules.director, maxTokens: opts.maxTokens ?? diff.tokens });
    const [px, pz] = opts.arena.playerSpawn;
    this.player = newActor("player", "player", null, px, pz, opts.playerHp ?? fighter.hp, 1e9, fighter.radius);
    for (const w of opts.weapons ?? []) this.addWeapon(w.kind, w.x, w.z, w.yaw ?? 0);
    this.queue = [...opts.enemies];
    this.maxAlive = opts.maxAlive ?? opts.enemies.length;
    for (const id of [fighter.heavyStart, fighter.weaponStart.heavy, fighter.groundMoves.heavy, fighter.dodge.counter?.heavy]) if (id) this.heavyMoves.add(id);
    for (const m of Object.values(fighter.moves)) if (m.next?.heavy) this.heavyMoves.add(m.next.heavy);
    this.brain = this.buildBrain();
    this.fillFloor();
    this.events = [];
  }

  // -- Queries (HUD, view, bots) -----------------------------------------------------------

  get alive(): Actor[] {
    return this.enemies.filter((e) => e.state !== "ko");
  }

  get attackersNow(): number {
    let n = 0;
    for (const e of this.enemies) if (ENEMY_ATTACKING.has(e.state)) n++;
    return n;
  }

  get remaining(): number {
    return this.alive.length + this.queue.length;
  }

  get isCleared(): boolean {
    return this.cleared;
  }

  enemy(id: string): Actor | undefined {
    return this.enemies.find((e) => e.id === id);
  }

  /** Enemy attacks aimed at the player that have not landed yet, most urgent first. */
  threats(): Threat[] {
    const p = this.player;
    const out: Threat[] = [];
    for (const e of this.enemies) {
      if (!e.move || !ENEMY_ATTACKING.has(e.state) || e.hitSet.has(p.id)) continue;
      const impactIn = e.state === "windup" ? e.move.startup - e.t : -e.t;
      if (e.state === "active" && e.t > e.move.active) continue;
      const counterable = e.move.counterable !== false;
      const d = dist(p, e);
      out.push({ attacker: e.id, move: e.move.id, impactIn, counterable, distance: d, inWindow: counterable && impactIn <= this.counterWindow && d <= this.fighter.counter.reach + e.move.lunge, ...(e.move.grab ? { grab: true } : {}) });
    }
    out.sort((a, b) => a.impactIn - b.impactIn || (a.attacker < b.attacker ? -1 : 1));
    return out;
  }

  /**
   * The prop a held enemy could be slammed into right now (for the SLAM prompt). With
   * `rules.feel.finisher` the reach and arc are the assisted ones, measured round the stick
   * direction when one is given (a stick pushed away from the prop means a throw instead).
   */
  finisherAvailable(dirX = 0, dirZ = 0, mag = 0): { prop: Prop; cx: number; cz: number } | null {
    const p = this.player;
    if (p.state !== "hold" || !p.link) return null;
    const e = this.enemy(p.link);
    if (!e) return null;
    const f = this.fighter.envFinisher;
    const A = this.rules.feel?.finisher;
    if (!A) return finisherPropFor(this.arena, p.x, p.z, p.yaw, e.x, e.z, f.reach, f.arcDeg);
    const yaw = mag > 0.3 ? Math.atan2(dirX, dirZ) : p.yaw;
    return finisherPropFor(this.arena, p.x, p.z, yaw, e.x, e.z, Math.max(f.reach, A.reach), Math.max(f.arcDeg, A.arcDeg));
  }

  /** Whether `id` holds an attack token right now (debug views, HUD). */
  holdsToken(id: string): boolean {
    return this.director.has(id);
  }

  get playerWeapon(): WeaponItem | null {
    const id = this.player.armed;
    return id ? this.weapons.find((w) => w.id === id) ?? null : null;
  }

  /** A floor weapon the fighter could pick up right now (GRAB), or null. */
  weaponInReach(): WeaponItem | null {
    const p = this.player;
    let best: WeaponItem | null = null, bd = this.rules.pickupRange;
    for (const w of this.weapons) {
      if (w.gone || w.holder) continue;
      const d = Math.hypot(w.x - p.x, w.z - p.z);
      if (d <= bd) { bd = d; best = w; }
    }
    return best;
  }

  /** The knocked-down enemy a strike would hit on the ground right now, or null. */
  downedInReach(dirX = Math.sin(this.player.yaw), dirZ = Math.cos(this.player.yaw)): Actor | null {
    const p = this.player;
    let best: Actor | null = null, bd = 1.9;
    for (const e of this.enemies) {
      if (e.state !== "knockdown" || e.stomped) continue;
      const d = dist(p, e);
      if (d > bd) continue;
      const ang = Math.abs(wrap(Math.atan2(e.x - p.x, e.z - p.z) - Math.atan2(dirX, dirZ)));
      if (ang > (110 * Math.PI) / 180) continue;
      bd = d;
      best = e;
    }
    return best;
  }

  /** An evade counter is primed (a dodge just made an attack miss). */
  get evadeCounterReady(): boolean {
    const c = this.fighter.dodge.counter;
    return !!c && this.time - this.player.evadedAt <= c.window;
  }

  /** Cheap state hash for determinism tests. */
  hash(): string {
    let h = 2166136261;
    const mix = (v: number) => {
      h ^= Math.round(v * 1e4) | 0;
      h = Math.imul(h, 16777619);
    };
    for (const a of [this.player, ...this.enemies]) {
      mix(a.x); mix(a.z); mix(a.yaw); mix(a.health.hp); mix(a.t);
      for (const c of a.state) mix(c.charCodeAt(0));
    }
    mix(this.time);
    return (h >>> 0).toString(16);
  }

  // -- Step ---------------------------------------------------------------------------------

  step(input: PlayerInput): SimEvent[] {
    const dt = this.rules.step;
    this.events = [];
    this.time += dt;
    this.stats.steps++;
    for (const b of MELEE_BUTTONS) if (input[b]) this.buffer.press(b, this.time);
    this.hitStop.step(dt);

    const p = this.player;
    if (this.rules.tactics) this.tacticsTick(dt);
    // A counter is honoured even during the fighter's own hit-stop freeze: the freeze is feel, not a lockout.
    if (!this.tryCounter(p) && !this.hitStop.frozen(p.id)) this.updatePlayer(p, input, dt);

    for (const e of this.enemies) {
      if (e.removed) continue;
      if (e.state === "ko") {
        e.koFor += dt;
        if (e.koFor > this.rules.koLinger) e.removed = true;
        continue;
      }
      if (this.hitStop.frozen(e.id)) continue;
      this.updateEnemy(e, dt);
    }
    for (const id of this.director.resolve(dt)) {
      const e = this.enemy(id);
      if (e) e.waited = 0;
    }

    this.integrate(dt);
    tickHealth(p.health, dt);
    for (const e of this.enemies) if (e.state !== "ko") tickHealth(e.health, dt);

    const n = this.attackersNow;
    this.stats.maxSimultaneousAttackers = Math.max(this.stats.maxSimultaneousAttackers, n);
    this.stats.attackerHistogram[Math.min(3, n)]!++;

    this.fillFloor();
    if (this.rules.morale) this.checkMorale();
    if (!this.cleared && this.remaining === 0) {
      this.cleared = true;
      this.stats.clearedAt = this.time;
      this.emit({ kind: "waveClear", time: this.time });
    }
    return this.events;
  }

  /** Run `seconds` with a per-step input function (tests, bots). */
  run(seconds: number, input: (sim: MeleeSim) => PlayerInput, onStep?: (ev: SimEvent[]) => void): void {
    const n = Math.round(seconds / this.rules.step);
    for (let i = 0; i < n; i++) {
      const ev = this.step(input(this));
      onStep?.(ev);
      if (this.player.state === "defeated" || this.cleared) return;
    }
  }

  /**
   * Add enemies to the queue mid-fight (scripted waves, reinforcements). They walk in as the floor
   * allows (`maxAlive`, which this can change). If the fight was already cleared it is reopened, so
   * another `waveClear` fires when these are beaten. Additive: a sim that never calls it behaves
   * exactly as before.
   */
  enqueue(spawns: readonly EnemySpawn[], maxAlive?: number): void {
    if (maxAlive !== undefined) this.maxAlive = Math.max(1, maxAlive);
    if (spawns.length === 0) return;
    this.queue.push(...spawns);
    // A new wave: morale counts afresh.
    this.waveSize = this.alive.length;
    this.waveBroken = false;
    if (this.cleared) {
      this.cleared = false;
      this.stats.clearedAt = null;
    }
    // They appear on the next step (so their "spawn" events arrive with that step's events).
  }

  // -- Spawning -------------------------------------------------------------------------------

  private fillFloor(): void {
    while (this.queue.length > 0 && this.alive.length < this.maxAlive) {
      const s = this.queue.shift()!;
      const a = this.rules.archetypes[s.arch];
      if (!a) throw new Error(`melee: unknown archetype "${s.arch}"`);
      const e = newActor(`${s.arch}-${++this.spawned}`, "enemy", a, s.x, s.z, a.hp, a.poise, a.radius);
      e.yaw = yawTo(e, this.player);
      e.slot = Math.atan2(s.x - this.player.x, s.z - this.player.z);
      e.strafe = this.rng() < 0.5 ? -1 : 1;
      e.cooldown = 0.6 + this.rng() * 1.2;
      e.slotGoal = e.slot;
      if (this.rules.tactics) e.ringPh = this.rng() * Math.PI * 2;
      this.enemies.push(e);
      this.waveSize++;
      this.emit({ kind: "spawn", target: e.id, arch: s.arch });
    }
  }

  private emit(ev: SimEvent): void {
    this.events.push(ev);
  }

  private setState(a: Actor, state: Actor["state"], dur = 0): void {
    a.state = state;
    a.t = 0;
    a.dur = dur;
  }

  // -- Fighter --------------------------------------------------------------------------------

  private updatePlayer(p: Actor, input: PlayerInput, dt: number): void {
    const F = this.fighter;
    p.t += dt;
    p.dodgeCd = Math.max(0, p.dodgeCd - dt);
    const now = this.time;
    const buf = this.buffer;
    const mag = Math.min(1, Math.hypot(input.mx, input.mz));
    const dirX = mag > 1e-3 ? input.mx / mag : 0, dirZ = mag > 1e-3 ? input.mz / mag : 0;
    let wantVX = 0, wantVZ = 0;

    switch (p.state) {
      case "defeated":
        break;
      case "idle":
      case "move": {
        if (this.tryDodge(p, dirX, dirZ, mag)) return;
        if (buf.consume("grab", now)) { this.grabOrPickUp(p, dirX, dirZ, mag); return; }
        if (buf.consume("light", now)) { this.startStrike(p, "light", dirX, dirZ, mag); return; }
        if (buf.consume("heavy", now)) { this.startStrike(p, "heavy", dirX, dirZ, mag); return; }
        const speed = mag > 0.6 ? F.run : F.walk * (mag / 0.6);
        wantVX = dirX * speed * (mag > 1e-3 ? 1 : 0);
        wantVZ = dirZ * speed * (mag > 1e-3 ? 1 : 0);
        if (mag > 0.1) p.yaw = this.turnToward(p.yaw, Math.atan2(dirX, dirZ), 14 * dt);
        const next = mag > 0.1 ? "move" : "idle";
        if (p.state !== next) p.state = next;
        break;
      }
      case "attack": {
        const m = p.move!;
        const feel = this.rules.feel;
        const total = m.startup + m.active + m.recovery + p.dur;
        // Mechanics pass: a dodge can cancel the startup too (the blow has not landed yet).
        if (feel?.dodgeCancel && p.t <= m.startup && this.tryDodge(p, dirX, dirZ, mag)) return;
        if (p.t <= m.startup) this.lunge(p, m, dt);
        if (p.t > m.startup && p.t <= m.startup + m.active + 1e-9) this.playerStrike(p, m);
        const afterActive = p.t > m.startup + m.active;
        // A strike whose hit frames passed without touching anyone is a whiff (crowd tactics punish it).
        if (afterActive && !p.impacted) {
          p.impacted = true;
          if (p.hitSet.size === 0 && !this.isGroundMove(m)) this.noteWhiff();
        }
        if (afterActive && this.tryDodge(p, dirX, dirZ, mag)) return;
        if (m.chainFrom !== undefined && p.t >= m.chainFrom && p.dur === 0) {
          const win = feel?.chainBuffer ?? buf.window;
          if (m.next?.light && buf.consume("light", now, win)) { this.startAttack(p, moveOf(F, m.next.light), dirX, dirZ, mag); return; }
          if (m.next?.heavy && buf.consume("heavy", now, win)) { this.startAttack(p, moveOf(F, m.next.heavy), dirX, dirZ, mag); return; }
        }
        // Feel: late in the recovery a HEAVY press with no chain to take starts at once (lights wait:
        // cancelling light strings into light strings rewards mashing - tested in the game's bots).
        if (feel?.recoveryCancel !== undefined && afterActive && p.dur === 0 && !m.next?.heavy && p.t >= m.startup + m.active + m.recovery * feel.recoveryCancel) {
          if (buf.consume("heavy", now)) { this.startStrike(p, "heavy", dirX, dirZ, mag); return; }
        }
        if (afterActive && p.t > m.startup + m.active + 0.1 && buf.consume("grab", now)) { this.grabOrPickUp(p, dirX, dirZ, mag); return; }
        // Mechanics pass: late in the recovery, pushing the stick walks out of it (no dead frames).
        if (feel?.moveCancel !== undefined && afterActive && p.dur === 0 && mag > 0.5 && p.t >= m.startup + m.active + m.recovery * feel.moveCancel) {
          p.move = null;
          this.setState(p, "move");
          const speed = mag > 0.6 ? F.run : F.walk * (mag / 0.6);
          wantVX = dirX * speed;
          wantVZ = dirZ * speed;
          p.yaw = this.turnToward(p.yaw, Math.atan2(dirX, dirZ), 14 * dt);
          break;
        }
        if (p.t >= total) {
          p.move = null;
          this.setState(p, "idle");
        }
        break;
      }
      case "dash": {
        // Freeflow reach (feel.dash): run at the target, then strike once the move's own lunge covers the rest.
        const m = p.dashMove;
        const e = p.moveTarget ? this.enemy(p.moveTarget) : undefined;
        if (!m) { this.setState(p, "idle"); break; }
        if (!e || e.state === "ko" || ENEMY_UNTOUCHABLE.has(e.state)) { p.dashMove = null; this.startAttack(p, m, dirX, dirZ, mag); return; }
        if (this.tryDodge(p, dirX, dirZ, mag)) return;
        p.yaw = yawTo(p, e);
        const D = this.rules.feel!.dash!;
        const left = dist(p, e) - this.strikeReach(m, e) + 0.3;
        if (left <= 0 || p.t >= p.dur) { p.dashMove = null; this.startAttack(p, m, dirX, dirZ, mag, e); return; }
        const v = Math.min(D.speed, left / dt);
        wantVX = Math.sin(p.yaw) * v;
        wantVZ = Math.cos(p.yaw) * v;
        p.vx = wantVX;
        p.vz = wantVZ;
        break;
      }
      case "seized": {
        // Held by an enemy (AttackDef.grab): GRAB / DODGE presses fill the escape; a COUNTER in the first moments is a reversal.
        const g = p.heldBy ? this.enemy(p.heldBy) : undefined;
        if (!g || g.state !== "grapple" || !g.move?.grab) { p.heldBy = null; this.setState(p, "idle"); break; }
        const DT = this.rules.difficulty[this.difficulty]?.tactics;
        const need = DT?.escape ?? 4;
        if (p.t <= g.move.grab.reversal && buf.consume("counter", now)) { this.escapeGrip(p, g, true); break; }
        for (const b of DT?.escapeAny ? MELEE_BUTTONS : (["grab", "dodge", "counter"] as const)) if (buf.consume(b, now)) p.escape++;
        if (p.escape >= need) this.escapeGrip(p, g, false);
        p.vx = 0;
        p.vz = 0;
        break;
      }
      case "counter": {
        if (p.t >= F.counter.free) {
          if (this.tryDodge(p, dirX, dirZ, mag)) return;
          if (buf.consume("light", now)) { this.startStrike(p, "light", dirX, dirZ, mag); return; }
          if (buf.consume("heavy", now)) { this.startStrike(p, "heavy", dirX, dirZ, mag); return; }
          if (buf.consume("grab", now)) { this.grabOrPickUp(p, dirX, dirZ, mag); return; }
        }
        if (p.t >= F.counter.duration) this.setState(p, "idle");
        break;
      }
      case "dodge": {
        const D = F.dodge;
        // Evade counter: strike out of a dodge that just made an attack miss.
        if (this.evadeCounterReady && p.t > D.iframes * 0.4) {
          if (buf.consume("light", now)) { this.startStrike(p, "light", dirX, dirZ, mag); return; }
          if (buf.consume("heavy", now)) { this.startStrike(p, "heavy", dirX, dirZ, mag); return; }
        }
        const k = Math.max(0, 1 - p.t / D.duration);
        wantVX = p.dodgeX * D.speed * (0.35 + 0.65 * k);
        wantVZ = p.dodgeZ * D.speed * (0.35 + 0.65 * k);
        p.vx = wantVX;
        p.vz = wantVZ;
        if (p.t >= D.duration) { p.dodgeCd = D.cooldown; this.setState(p, "idle"); }
        break;
      }
      case "counterWhiff":
      case "grabWhiff":
      case "hitstun":
        if (p.t >= p.dur) this.setState(p, "idle");
        break;
      case "pickup": {
        const w = p.link ? this.weapons.find((x) => x.id === p.link) : undefined;
        if (p.t >= this.rules.pickupTime * 0.6 && w && !w.holder && !w.gone && !p.armed) {
          w.holder = p.id;
          p.armed = w.id;
          p.link = null;
          this.stats.pickups++;
          this.emit({ kind: "pickup", item: w.id, weapon: w.kind });
        }
        if (p.t >= p.dur) { p.link = null; this.setState(p, "idle"); }
        break;
      }
      case "knockdown":
        if (p.t >= p.dur) { this.setState(p, "getup", F.getup); p.health.invulnerable = Math.max(p.health.invulnerable, F.getupIframes); }
        break;
      case "getup":
        if (p.t >= p.dur) this.setState(p, "idle");
        break;
      case "grabReach": {
        const e = p.link ? this.enemy(p.link) : undefined;
        if (!e || e.state === "ko" || ENEMY_UNTOUCHABLE.has(e.state)) { p.link = null; this.setState(p, "grabWhiff", F.grab.whiff); this.emit({ kind: "grabWhiff" }); break; }
        p.yaw = yawTo(p, e);
        // Grab snap (feel.grabSnap): step in to an enemy just beyond the grab range during the reach.
        const gap = dist(p, e) - e.radius - p.radius - F.grab.range * 0.6;
        if (this.rules.feel?.grabSnap && gap > 0) {
          const st = Math.min(gap, ((F.grab.range + this.rules.feel.grabSnap) / Math.max(0.05, F.grab.reachTime)) * dt);
          p.x += Math.sin(p.yaw) * st;
          p.z += Math.cos(p.yaw) * st;
        }
        if (p.t >= Math.max(F.grab.reachTime, p.dur)) this.seize(p, e);
        break;
      }
      case "hold": {
        const e = p.link ? this.enemy(p.link) : undefined;
        if (!e) { this.setState(p, "idle"); break; }
        p.holdT += dt;
        if (p.holdT >= e.arch!.breakFree * F.grab.grip) {
          // Breaks free and shoves the fighter off.
          p.link = null;
          e.link = null;
          this.setState(e, "circle");
          e.cooldown = Math.max(e.cooldown, 0.5);
          this.setState(p, "hitstun", 0.25);
          const dx = Math.sin(p.yaw), dz = Math.cos(p.yaw);
          p.kx -= dx * 3; p.kz -= dz * 3;
          this.emit({ kind: "breakFree", target: e.id });
          break;
        }
        if (this.tryDodge(p, dirX, dirZ, mag, true)) return;
        if (buf.consume("grab", now)) { this.releaseHeld(p, "stagger"); this.setState(p, "idle"); break; }
        if (buf.consume("light", now)) { this.setState(p, "knee", F.knee.duration); p.impacted = false; break; }
        if (buf.consume("heavy", now)) {
          const f = this.finisherAvailable(dirX, dirZ, mag);
          if (f) {
            p.finisher = f;
            p.impacted = false;
            this.setState(p, "finisher", F.envFinisher.duration);
            p.health.invulnerable = Math.max(p.health.invulnerable, F.envFinisher.duration);
            this.setState(e, "slammed");
            this.emit({ kind: "finisher", target: e.id, prop: f.prop.id });
          } else {
            if (mag > 0.3) p.yaw = Math.atan2(dirX, dirZ);
            p.throwDist = 0;
            const ta = this.rules.feel?.throwAim;
            if (ta) {
              const t = this.throwTarget(p, e, p.yaw, ta.coneDeg, ta.range);
              if (t) { p.yaw = Math.atan2(t.x - p.x, t.z - p.z); p.throwDist = t.d; }
            }
            p.impacted = false;
            this.setState(p, "throw", F.throw.duration);
          }
          break;
        }
        wantVX = dirX * F.grab.holdWalk * mag;
        wantVZ = dirZ * F.grab.holdWalk * mag;
        if (mag > 0.1) p.yaw = this.turnToward(p.yaw, Math.atan2(dirX, dirZ), (this.rules.feel?.holdTurn ?? 5) * dt);
        break;
      }
      case "knee": {
        const K = F.knee;
        const e = p.link ? this.enemy(p.link) : undefined;
        if (!e) { this.setState(p, "idle"); break; }
        if (!p.impacted && p.t >= K.impact) {
          p.impacted = true;
          p.knees++;
          const last = p.knees >= K.max;
          const r = this.damageEnemy(e, K.damage, K.poise);
          this.hitStop.add([p.id, e.id], K.hitStop);
          this.emit({ kind: "hit", attacker: p.id, target: e.id, move: "knee", damage: r.applied, reaction: r.killed ? "knockdown" : last ? "knockdown" : "held", x: e.x, z: e.z, dirX: Math.sin(p.yaw), dirZ: Math.cos(p.yaw), ko: r.killed, heavy: last, shake: K.shake, hitStop: K.hitStop });
          if (r.killed) { p.link = null; this.knockOut(e, Math.sin(p.yaw), Math.cos(p.yaw), 3); }
          else if (last) { p.link = null; e.link = null; this.react(e, "knockdown", Math.sin(p.yaw), Math.cos(p.yaw), 4); }
        }
        if (p.t >= p.dur) this.setState(p, p.link ? "hold" : "idle");
        if (p.link) p.holdT += dt;
        break;
      }
      case "throw": {
        const T = F.throw;
        const e = p.link ? this.enemy(p.link) : undefined;
        if (!p.impacted && p.t >= T.release && e) {
          p.impacted = true;
          p.link = null;
          e.link = null;
          const dx = Math.sin(p.yaw), dz = Math.cos(p.yaw);
          const r = this.damageEnemy(e, T.damage, 50);
          this.hitStop.add([p.id], T.hitStop);
          this.stats.throws++;
          this.emit({ kind: "throw", target: e.id });
          this.emit({ kind: "hit", attacker: p.id, target: e.id, move: "throw", damage: r.applied, reaction: "knockdown", x: e.x, z: e.z, dirX: dx, dirZ: dz, ko: r.killed, heavy: true, shake: 0.35, hitStop: T.hitStop });
          // Throw aim (feel.throwAim): thrown hard enough to carry to the target (at most 1.8x, a little longer in the air).
          let speed = T.speed, flight = T.flight;
          if (p.throwDist > 0) {
            const L = this.rules.launch;
            const k = L ? L.drag ?? 3 : 7;
            flight = T.flight + 0.15;
            const need = (p.throwDist * k) / (1 - Math.exp(-k * flight));
            speed = Math.min(T.speed * 1.8, Math.max(T.speed * 1.2, need));
            p.throwDist = 0;
          }
          if (r.killed) this.knockOut(e, dx, dz, speed);
          else {
            this.setState(e, "thrown", flight);
            e.kx = dx * speed;
            e.kz = dz * speed;
            e.hitSet.clear();
          }
        }
        if (p.t >= p.dur) this.setState(p, "idle");
        break;
      }
      case "finisher": {
        const EF = F.envFinisher;
        const e = p.link ? this.enemy(p.link) : undefined;
        const f = p.finisher!;
        if (e && !p.impacted) {
          // Haul the enemy to the contact point on the prop.
          const k = Math.min(1, p.t / EF.impact);
          const ax = f.cx - p.x, az = f.cz - p.z;
          const al = Math.hypot(ax, az) || 1;
          const ex = f.cx - (ax / al) * e.radius, ez = f.cz - (az / al) * e.radius;
          e.x += (ex - e.x) * Math.min(1, k * 0.5 + 0.08);
          e.z += (ez - e.z) * Math.min(1, k * 0.5 + 0.08);
          p.yaw = yawTo(p, { x: f.cx, z: f.cz });
          const want = F.grab.holdDistance;
          const dx = e.x - p.x, dz = e.z - p.z;
          const d = Math.hypot(dx, dz);
          if (d > want) { p.x += (dx / d) * (d - want) * 0.25; p.z += (dz / d) * (d - want) * 0.25; }
        }
        if (e && !p.impacted && p.t >= EF.impact) {
          p.impacted = true;
          p.link = null;
          e.link = null;
          const r = this.damageEnemy(e, EF.damage, 999, true);
          this.stats.finishers++;
          this.hitStop.add([p.id, e.id], EF.hitStop);
          const dx = Math.sin(p.yaw), dz = Math.cos(p.yaw);
          this.emit({ kind: "finisherImpact", target: e.id, prop: f.prop.id, propKind: f.prop.kind, x: f.cx, z: f.cz, ko: r.killed });
          this.emit({ kind: "hit", attacker: p.id, target: e.id, move: "finisher", damage: r.applied, reaction: "knockdown", x: f.cx, z: f.cz, dirX: dx, dirZ: dz, ko: r.killed, heavy: true, shake: EF.shake, hitStop: EF.hitStop });
          this.emit({ kind: "slowmo", scale: EF.slowmo, duration: EF.slowmoFor });
          // A breakable prop used as the finisher (a stall) is smashed by it.
          const bi = f.prop.breakable ? this.arena.props.indexOf(f.prop) : -1;
          if (bi >= 0) {
            this.arena.props.splice(bi, 1);
            this.stats.propsBroken++;
            this.emit({ kind: "propBreak", prop: f.prop.id, propKind: f.prop.kind, by: e.id, x: f.prop.x, z: f.prop.z, dirX: dx, dirZ: dz, speed: 6 });
          }
          if (r.killed) this.knockOut(e, 0, 0, 0);
          else this.react(e, "knockdown", 0, 0, 0, 2);
          if (this.rules.morale) this.shake(f.cx, f.cz, e.id);
        }
        if (p.t >= p.dur) { p.finisher = null; this.setState(p, "idle"); }
        break;
      }
    }

    if (p.state === "idle" || p.state === "move" || p.state === "hold") {
      const k = 1 - Math.exp(-F.accel * dt);
      p.vx += (wantVX - p.vx) * k;
      p.vz += (wantVZ - p.vz) * k;
    } else if (p.state !== "dodge" && p.state !== "dash") {
      p.vx *= Math.exp(-18 * dt);
      p.vz *= Math.exp(-18 * dt);
    }
    // Keep the held enemy in front.
    if ((p.state === "hold" || p.state === "knee" || p.state === "throw") && p.link) {
      const e = this.enemy(p.link);
      if (e) {
        e.x = p.x + Math.sin(p.yaw) * F.grab.holdDistance;
        e.z = p.z + Math.cos(p.yaw) * F.grab.holdDistance;
        e.yaw = wrap(p.yaw + Math.PI);
      }
    }
  }

  /** Counter input: cancels almost anything. Returns true when it consumed the step. */
  private tryCounter(p: Actor): boolean {
    const now = this.time;
    const buf = this.buffer;
    const canCounter =
      p.state === "idle" || p.state === "move" || p.state === "attack" || p.state === "hold" || p.state === "knee" ||
      p.state === "throw" || p.state === "grabReach" || p.state === "dash" || (p.state === "counter" && p.t >= this.fighter.counter.recounter);
    if (!canCounter || !buf.peek("counter", now)) return false;
    const threats = this.threats();
    const target = threats.find((t) => t.inWindow);
    if (target) {
      buf.consume("counter", now);
      p.dashMove = null;
      this.doCounter(p, target);
      // Multi-counter (feel.multiCounter): one press also answers a second swing already in the window.
      if (this.rules.feel?.multiCounter) {
        const second = this.threats().find((t) => t.inWindow && t.attacker !== target.attacker);
        if (second) { const e2 = this.enemy(second.attacker)!; this.counterHit(p, e2, false, true, Math.sin(yawTo(p, e2)), Math.cos(yawTo(p, e2))); }
      }
      return true;
    }
    if (threats.length > 0) {
      // Too early (or an unblockable): committed and open.
      buf.consume("counter", now);
      this.releaseHeld(p, "stagger");
      this.setState(p, "counterWhiff", this.fighter.counter.whiffLock);
      p.move = null;
      p.dashMove = null;
      this.stats.counterWhiffs++;
      this.noteWhiff();
      this.emit({ kind: "counterWhiff" });
      return true;
    }
    return false;
  }

  private turnToward(yaw: number, want: number, maxStep: number): number {
    const d = wrap(want - yaw);
    return wrap(yaw + Math.sign(d) * Math.min(Math.abs(d), maxStep));
  }

  private tryDodge(p: Actor, dirX: number, dirZ: number, mag: number, fromHold = false): boolean {
    if (p.dodgeCd > 0 || !this.buffer.consume("dodge", this.time)) return false;
    if (fromHold) this.releaseHeld(p, "stagger");
    const dx = mag > 0.2 ? dirX : -Math.sin(p.yaw), dz = mag > 0.2 ? dirZ : -Math.cos(p.yaw);
    p.dodgeX = dx;
    p.dodgeZ = dz;
    p.move = null;
    p.dashMove = null;
    p.evadedAt = -Infinity;
    this.setState(p, "dodge", this.fighter.dodge.duration);
    p.health.invulnerable = Math.max(p.health.invulnerable, this.fighter.dodge.iframes);
    this.stats.dodges++;
    this.emit({ kind: "dodge" });
    return true;
  }

  /** Attack magnetism: the enemy the fighter means, from stick direction (or facing). `ok` filters candidates. */
  private pickTarget(p: Actor, dirX: number, dirZ: number, mag: number, maxDistance: number, ok?: (e: Actor) => boolean): Actor | null {
    const fx = mag > 0.3 ? dirX : Math.sin(p.yaw), fz = mag > 0.3 ? dirZ : Math.cos(p.yaw);
    const cands = this.enemies
      .filter((e) => !e.removed && e.state !== "ko" && !ENEMY_UNTOUCHABLE.has(e.state) && (!ok || ok(e)))
      .map((e) => ({ id: e.id, position: [e.x, 0, e.z] as [number, number, number] }));
    const id = pickLockTarget([p.x, 0, p.z], [fx, 0, fz], cands, { maxDistance, maxAngle: ((mag > 0.3 ? 75 : 110) * Math.PI) / 180 });
    return id ? this.enemy(id) ?? null : null;
  }

  /**
   * STRIKE / HEAVY from neutral: an evade counter right after a dodge made an attack miss; a
   * ground move on a knocked-down enemy when no standing one is close; a weapon swing when armed;
   * otherwise the fighter's string starter.
   */
  private startStrike(p: Actor, button: "light" | "heavy", dirX: number, dirZ: number, mag: number): void {
    const F = this.fighter;
    const ec = F.dodge.counter;
    if (ec && this.evadeCounterReady && ec[button]) {
      p.evadedAt = -Infinity;
      this.stats.evadeCounters++;
      this.startAttack(p, moveOf(F, ec[button]!), dirX, dirZ, mag);
      return;
    }
    const standing = this.pickTarget(p, dirX, dirZ, mag, 2.4);
    const fx = mag > 0.3 ? dirX : Math.sin(p.yaw), fz = mag > 0.3 ? dirZ : Math.cos(p.yaw);
    const downed = standing ? null : this.downedInReach(fx, fz);
    if (downed) {
      const m = moveOf(F, F.groundMoves[button]);
      p.move = m;
      p.moveTarget = downed.id;
      p.hitSet.clear();
      this.setState(p, "attack", 0);
      p.yaw = yawTo(p, downed);
      p.vx = 0;
      p.vz = 0;
      this.emit({ kind: "attack", actor: p.id, move: m.id });
      return;
    }
    if (p.armed) { this.startAttack(p, moveOf(F, F.weaponStart[button]), dirX, dirZ, mag); return; }
    this.startAttack(p, moveOf(F, button === "light" ? F.lightStart : F.heavyStart), dirX, dirZ, mag);
  }

  /** The enemy a GRAB means: with feel.grabSnap only grabbable enemies count, up to the snap distance beyond the range. */
  private grabTarget(p: Actor, dirX: number, dirZ: number, mag: number): Actor | null {
    const G = this.fighter.grab;
    const snap = this.rules.feel?.grabSnap;
    if (!snap) return this.pickTarget(p, dirX, dirZ, mag, G.range + 1.2);
    return this.pickTarget(p, dirX, dirZ, mag, G.range + snap + 1.3, (e) => this.grabbable(e) && dist(p, e) - e.radius - p.radius <= G.range + snap);
  }

  /** GRAB: grab an enemy in reach; with none, pick up a weapon in reach; armed, drop the weapon first. */
  private grabOrPickUp(p: Actor, dirX: number, dirZ: number, mag: number): void {
    if (p.armed) this.dropWeapon(p);
    const e = this.grabTarget(p, dirX, dirZ, mag);
    const enemyOk = !!e && dist(p, e) - e.radius - p.radius <= this.fighter.grab.range + (this.rules.feel?.grabSnap ?? 0) && this.grabbable(e);
    const w = enemyOk ? null : this.weaponInReach();
    if (w) {
      p.link = w.id;
      p.yaw = Math.atan2(w.x - p.x, w.z - p.z);
      p.move = null;
      this.setState(p, "pickup", this.rules.pickupTime);
      return;
    }
    this.startGrab(p, dirX, dirZ, mag);
  }

  private addWeapon(kind: string, x: number, z: number, yaw: number): WeaponItem {
    const def = this.rules.weapons[kind];
    if (!def) throw new Error(`melee: unknown weapon "${kind}"`);
    const w: WeaponItem = { id: `${kind}-${++this.weaponSeq}`, kind, x, z, yaw, durability: def.durability, holder: null, gone: false };
    this.weapons.push(w);
    return w;
  }

  /** The fighter lets go of the weapon: it lands at their feet. */
  private dropWeapon(p: Actor): void {
    const w = this.playerWeapon;
    p.armed = null;
    if (!w) return;
    w.holder = null;
    w.x = p.x + Math.sin(p.yaw + 1.2) * 0.5;
    w.z = p.z + Math.cos(p.yaw + 1.2) * 0.5;
    w.yaw = p.yaw + 1.2;
    collide(this.arena, w, 0.2);
    this.emit({ kind: "weaponDrop", item: w.id, weapon: w.kind, x: w.x, z: w.z, from: p.id });
  }

  /** Farthest centre distance at which `m` still lands on `e` after its lunge. */
  private strikeReach(m: AttackDef, e: Actor): number {
    return e.radius + m.range + m.lunge - 0.1;
  }

  private startAttack(p: Actor, m: AttackDef, dirX: number, dirZ: number, mag: number, forced?: Actor): void {
    const D = this.rules.feel?.dash;
    let target: Actor | null = forced ?? null;
    // Counter follow-up (feel.counterFollow): the next strike goes to the countered enemy unless the stick points well away.
    const cf = this.rules.feel?.counterFollow;
    if (!target && cf && this.time - p.counterAt <= cf && p.counterTarget) {
      const c = this.enemy(p.counterTarget);
      const away = c && mag > 0.3 && Math.abs(wrap(Math.atan2(dirX, dirZ) - yawTo(p, c))) > (75 * Math.PI) / 180;
      if (c && !away && c.state !== "ko" && !ENEMY_UNTOUCHABLE.has(c.state) && dist(p, c) <= this.strikeReach(m, c) + (D?.reach ?? 0)) target = c;
    }
    // Freeflow reach (feel.dash): only a target the strike (plus a dash) can actually reach.
    if (!target) target = D ? this.pickTarget(p, dirX, dirZ, mag, m.range + m.lunge + 0.6 + D.reach, (e) => dist(p, e) <= this.strikeReach(m, e) + D.reach) : this.pickTarget(p, dirX, dirZ, mag, 4.5);
    p.move = m;
    p.moveTarget = target?.id ?? null;
    p.hitSet.clear();
    p.impacted = false;
    if (target) p.yaw = yawTo(p, target);
    else if (mag > 0.3) p.yaw = Math.atan2(dirX, dirZ);
    if (D && target && !forced && dist(p, target) > this.strikeReach(m, target)) {
      // Too far for the lunge: dash in first (counter / dodge still work), then strike.
      p.dashMove = m;
      this.setState(p, "dash", (dist(p, target) - this.strikeReach(m, target) + 0.3) / D.speed + 0.12);
      this.stats.dashes++;
      this.emit({ kind: "dash", target: target.id });
      return;
    }
    this.setState(p, "attack", 0);
    p.vx = 0;
    p.vz = 0;
    this.emit({ kind: "attack", actor: p.id, move: m.id });
  }

  /** Close distance toward the move's target during startup. */
  private lunge(a: Actor, m: AttackDef, dt: number): void {
    const t = a.moveTarget ? (a.team === "player" ? this.enemy(a.moveTarget) : this.player) : undefined;
    const ground = a.team === "player" && this.isGroundMove(m) && t?.state === "knockdown";
    if (!t || (t.team === "enemy" && ENEMY_UNTOUCHABLE.has(t.state) && !ground)) return;
    a.yaw = this.turnToward(a.yaw, yawTo(a, t), (a.team === "player" ? 20 : 6) * dt);
    const d = dist(a, t);
    // Ground moves step right up to the downed body; strikes stop at striking distance.
    const stopAt = ground ? t.radius * 0.5 + 0.3 : t.radius + a.radius * 0.5 + m.range * 0.45;
    if (d <= stopAt) return;
    const speed = m.lunge / Math.max(m.startup, this.rules.step);
    const stepLen = Math.min(speed * dt, d - stopAt);
    a.x += Math.sin(a.yaw) * stepLen;
    a.z += Math.cos(a.yaw) * stepLen;
  }

  private isGroundMove(m: AttackDef): boolean {
    const g = this.fighter.groundMoves;
    return m.id === g.light || m.id === g.heavy;
  }

  private isWeaponMove(m: AttackDef): boolean {
    const F = this.fighter;
    const starts = [F.weaponStart.light, F.weaponStart.heavy];
    if (starts.includes(m.id)) return true;
    // Anything chained from a weapon starter is a weapon move too.
    const seen = new Set<string>();
    const walk = (id: string): boolean => {
      if (seen.has(id)) return false;
      seen.add(id);
      if (id === m.id) return true;
      const n = F.moves[id]?.next;
      return (!!n?.light && walk(n.light)) || (!!n?.heavy && walk(n.heavy));
    };
    return starts.some((s) => walk(s));
  }

  private playerStrike(p: Actor, m: AttackDef): void {
    if (this.isGroundMove(m)) {
      const e = p.moveTarget ? this.enemy(p.moveTarget) : undefined;
      if (!e || p.hitSet.has(e.id) || e.state !== "knockdown" || e.stomped || dist(p, e) - e.radius > m.range) return;
      p.hitSet.add(e.id);
      e.stomped = true;
      const r = this.damageEnemy(e, m.damage, 0);
      this.stats.stomps++;
      this.hitStop.add([p.id, e.id], m.hitStop);
      this.emit({ kind: "hit", attacker: p.id, target: e.id, move: m.id, damage: r.applied, reaction: "knockdown", x: e.x, z: e.z, dirX: Math.sin(p.yaw), dirZ: Math.cos(p.yaw), ko: r.killed, heavy: true, shake: m.shake, hitStop: m.hitStop });
      if (r.killed) this.knockOut(e, 0, 0, 0);
      else e.t = Math.max(0, e.t - 0.35); // pinned down a moment longer
      return;
    }
    for (const e of this.enemies) {
      if (p.hitSet.has(e.id) || e.state === "ko" || ENEMY_UNTOUCHABLE.has(e.state)) continue;
      if (!inStrike(p, e, m.range, m.arcDeg)) continue;
      p.hitSet.add(e.id);
      // Light strings never launch a body (mashing must not bowl the crowd over); heavies do.
      this.strikeLaunch = this.heavyMoves.has(m.id);
      this.strikeEnemy(p, e, m);
      this.strikeLaunch = true;
    }
  }

  private strikeEnemy(p: Actor, e: Actor, m0: AttackDef): void {
    const a = e.arch!;
    // Weapon swings: damage per weapon kind and fighter style, and every connecting swing wears it.
    const w = this.isWeaponMove(m0) ? this.playerWeapon : null;
    const m = w ? { ...m0, damage: Math.round(m0.damage * (this.rules.weapons[w.kind]?.damage ?? 1) * this.fighter.weaponPower) } : m0;
    if (w) {
      this.stats.weaponHits++;
      w.durability--;
      if (w.durability <= 0) {
        w.gone = true;
        w.holder = null;
        p.armed = null;
        this.stats.weaponBreaks++;
        this.emit({ kind: "weaponBreak", item: w.id, weapon: w.kind, x: e.x, z: e.z });
      }
    }
    const dirX = Math.sin(yawTo(p, e)), dirZ = Math.cos(yawTo(p, e));
    const facing = Math.abs(wrap(yawTo(e, p) - e.yaw)) <= Math.PI / 3;
    const R = this.rules;
    // Crowd tactics: an enemy that covered up (ArchetypeAI.guard) blocks lights from the front like a blocker.
    const guarding = e.state === "guard";
    if ((a.blocksLights || guarding) && m.light && !m.guardBreak && facing && (ENEMY_FREE.has(e.state) || e.state === "recover" || e.state === "block" || guarding)) {
      if (guarding) e.dur = Math.max(e.dur, e.t + 0.6); // each blocked light keeps the guard up
      else this.setState(e, "block", R.blockTime);
      e.yaw = yawTo(e, p);
      p.dur += R.blockBounce; // bounce: longer recovery and the chain is broken (dur > 0 closes it)
      this.stats.blocked++;
      this.hitStop.add([p.id, e.id], 0.04);
      this.emit({ kind: "block", attacker: p.id, target: e.id, x: (p.x + e.x) / 2, z: (p.z + e.z) / 2 });
      // Enough blocked lights in a row and it answers at once (a parry): first in line for a token, fast attack.
      const g = R.tactics ? a.ai?.guard : undefined;
      if (g && ++e.guardBlocks >= g.parry) {
        e.guardBlocks = 0;
        this.director.release(e.id);
        this.pendingAttack.delete(e.id);
        this.setState(e, "circle");
        e.cooldown = 0;
        e.punishNext = true;
        e.waited += 6;
        this.stats.parries++;
        this.emit({ kind: "parry", target: e.id });
      }
      return;
    }
    if ((a.blocksLights || guarding) && m.guardBreak && facing && (ENEMY_FREE.has(e.state) || e.state === "block" || e.state === "recover" || guarding)) {
      this.emit({ kind: "guardBreak", attacker: p.id, target: e.id });
      const r = this.damageEnemy(e, m.damage, m.poise);
      this.hitStop.add([p.id, e.id], m.hitStop);
      this.emit({ kind: "hit", attacker: p.id, target: e.id, move: m.id, damage: r.applied, reaction: "stagger", x: e.x, z: e.z, dirX, dirZ, ko: r.killed, heavy: true, shake: m.shake, hitStop: m.hitStop });
      if (r.killed) this.knockOut(e, dirX, dirZ, m.knockback);
      else this.react(e, "stagger", dirX, dirZ, m.knockback, R.guardBreakTime);
      return;
    }
    const committed = e.state === "active" || (e.state === "windup" && !!e.move && e.move.startup - e.t <= R.commitTime);
    const wakeArmor = e.state === "windup" && this.time <= e.wakeUntil;
    const heavyArmor = (a.armored || wakeArmor) && m.light && ENEMY_ATTACKING.has(e.state);
    const armored = heavyArmor || (m.light && committed);
    const r = this.damageEnemy(e, heavyArmor ? m.damage * 0.5 : m.damage, m.poise);
    const hs = m.hitStop * this.crowdStopScale(p);
    this.hitStop.add([p.id, e.id], armored ? hs * 0.5 : hs);
    let reaction: Reaction = m.reaction;
    if (r.staggered && REACTION_RANK[reaction] < REACTION_RANK.stagger) reaction = "stagger";
    const shown: Reaction | "armor" = armored && !r.staggered && !r.killed ? "armor" : reaction;
    this.emit({ kind: "hit", attacker: p.id, target: e.id, move: m.id, damage: r.applied, reaction: shown, x: e.x, z: e.z, dirX, dirZ, ko: r.killed, heavy: !m.light, shake: m.shake, hitStop: hs });
    if (r.killed) { this.knockOut(e, dirX, dirZ, m.knockback); return; }
    if (shown === "armor") return;
    if (reaction !== "knockdown" && this.breaksAway(e)) {
      // Covers up and hops back out of the string; swings again soon.
      this.cancelEnemyAttack(e);
      this.setState(e, "circle");
      e.health.invulnerable = Math.max(e.health.invulnerable, 0.35);
      e.kx += dirX * 4.5;
      e.kz += dirZ * 4.5;
      e.slot = wrap(yawTo(p, e));
      e.cooldown = Math.min(e.cooldown, 0.25);
      this.emit({ kind: "breakAway", target: e.id });
      return;
    }
    // Crowd tactics: a few light hits in a row and a guarding archetype may cover up (mashing stops working).
    if (R.tactics) {
      e.lightStreak = m.light && reaction !== "knockdown" ? e.lightStreak + 1 : 0;
      const g = a.ai?.guard;
      if (g && m.light && reaction !== "knockdown" && e.lightStreak >= g.after) {
        this.react(e, reaction, dirX, dirZ, m.knockback * 0.6);
        if (this.maybeGuard(e, true)) e.lightStreak = 0;
        return;
      }
    }
    this.react(e, reaction, dirX, dirZ, m.knockback);
  }

  /** Count a hit toward the archetype's break-away; true when it breaks away now. */
  private breaksAway(e: Actor): boolean {
    const b = e.arch!.breakAway;
    if (!b) return false;
    if (this.time - e.comboStart > b.window) { e.comboStart = this.time; e.comboHits = 0; }
    e.comboHits++;
    if (e.comboHits < b.hits) return false;
    e.comboHits = 0;
    return true;
  }

  private damageEnemy(e: Actor, amount: number, poise: number, ignoreIframes = false): { applied: number; killed: boolean; staggered: boolean } {
    if (ignoreIframes) e.health.invulnerable = 0;
    const r = applyDamage(e.health, amount, { poiseDamage: poise });
    this.stats.damageDealt += r.applied;
    if (r.applied > 0) this.stats.hitsLanded++;
    return r;
  }

  /** Put an enemy into a hit reaction; an attack in progress is lost (and its token returned). */
  private react(e: Actor, reaction: Reaction, dirX: number, dirZ: number, knock: number, dur?: number): void {
    this.cancelEnemyAttack(e);
    e.link = null;
    const state: EnemyState = reaction === "flinch" ? "hitstun" : reaction;
    if (state === "knockdown") e.stomped = false;
    this.setState(e, state, dur ?? this.rules.reactionTime[reaction]);
    e.kx += dirX * knock;
    e.kz += dirZ * knock;
    e.cooldown = Math.max(e.cooldown, 0.8);
    if (state === "knockdown") { this.dropEnemyItem(e); this.maybeLaunch(e); if (this.rules.tactics && this.strikeLaunch) this.recentHits.push(this.time); }
  }

  /** A body knocked down / out fast enough flies (MeleeRules.launch): bigger, and it bowls others over. */
  private maybeLaunch(e: Actor): void {
    const L = this.rules.launch;
    if (!L || !this.strikeLaunch || Math.hypot(e.kx, e.kz) < L.speed) return;
    e.flyT = L.maxTime;
    e.hitSet.clear();
  }

  private knockOut(e: Actor, dirX: number, dirZ: number, knock: number): void {
    this.cancelEnemyAttack(e);
    e.link = null;
    if (this.player.link === e.id) this.player.link = null;
    this.setState(e, "ko");
    this.dropEnemyItem(e);
    // Rage counts the brutal put-downs (heavies, counters, throws, slams), not a light string's ender.
    if (this.rules.tactics && this.strikeLaunch) this.recentHits.push(this.time);
    e.koFor = 0;
    e.kx += dirX * knock;
    e.kz += dirZ * knock;
    this.stats.kos++;
    this.emit({ kind: "ko", target: e.id });
    this.maybeLaunch(e);
  }

  private cancelEnemyAttack(e: Actor): void {
    e.move = null;
    this.director.release(e.id);
  }

  private doCounter(p: Actor, th: Threat): void {
    const C = this.fighter.counter;
    const e = this.enemy(th.attacker)!;
    const perfect = th.impactIn <= this.perfectWindow;
    this.releaseHeld(p, "stagger");
    p.move = null;
    this.setState(p, "counter", C.duration);
    p.health.invulnerable = Math.max(p.health.invulnerable, Math.min(C.duration, this.rules.feel?.counterIframes ?? C.duration));
    // Snap to striking distance of the attacker.
    p.yaw = yawTo(p, e);
    const d = dist(p, e);
    const want = p.radius + e.radius + 0.35;
    if (d > want) {
      p.x += Math.sin(p.yaw) * (d - want);
      p.z += Math.cos(p.yaw) * (d - want);
    }
    p.counterAt = this.time;
    p.counterTarget = e.id;
    this.counterHit(p, e, perfect, false, Math.sin(p.yaw), Math.cos(p.yaw));
  }

  /** A counter's blow on `e` (the main one, or a multi-counter's second). */
  private counterHit(p: Actor, e: Actor, perfect: boolean, second: boolean, dirX: number, dirZ: number): void {
    const C = this.fighter.counter;
    const wasArmed = e.weapon;
    const dmg = perfect ? C.perfectDamage : C.damage;
    const r = this.damageEnemy(e, dmg, perfect ? 999 : 30, true);
    this.stats.counters++;
    if (perfect) this.stats.perfectCounters++;
    const hs = perfect ? 0.14 : 0.11;
    this.hitStop.add([p.id, e.id], hs);
    const reaction: Reaction = perfect ? "knockdown" : C.reaction;
    this.emit({ kind: "counter", target: e.id, perfect, x: e.x, z: e.z, damage: r.applied, ko: r.killed, ...(second ? { second: true } : {}) });
    this.emit({ kind: "hit", attacker: p.id, target: e.id, move: perfect ? "perfectCounter" : "counter", damage: r.applied, reaction, x: e.x, z: e.z, dirX, dirZ, ko: r.killed, heavy: true, shake: perfect ? 0.6 : 0.42, hitStop: hs });
    if (perfect) this.emit({ kind: "slowmo", scale: C.perfectSlowmo.scale, duration: C.perfectSlowmo.duration });
    if (wasArmed) {
      e.weapon = false;
      this.emit({ kind: "disarm", target: e.id });
      // The weapon clatters to the floor beside them: the fighter can pick it up.
      const side = yawTo(p, e) + Math.PI / 2;
      const carried = e.armedItem ? this.weapons.find((w) => w.id === e.armedItem) : undefined;
      e.armedItem = null;
      const item = carried ?? this.addWeapon(this.rules.disarmDrop, 0, 0, side);
      item.holder = null;
      item.x = e.x + Math.sin(side) * 0.9;
      item.z = e.z + Math.cos(side) * 0.9;
      item.yaw = side;
      collide(this.arena, item, 0.2);
      this.emit({ kind: "weaponDrop", item: item.id, weapon: item.kind, x: item.x, z: item.z, from: e.id });
    }
    if (r.killed) this.knockOut(e, dirX, dirZ, C.knockback + 1.5);
    else this.react(e, reaction, dirX, dirZ, perfect ? C.knockback + 1.5 : C.knockback);
    if (perfect && r.killed && this.rules.morale) this.shake(e.x, e.z, e.id);
  }

  private startGrab(p: Actor, dirX: number, dirZ: number, mag: number): void {
    const G = this.fighter.grab;
    const snap = this.rules.feel?.grabSnap ?? 0;
    const e = this.grabTarget(p, dirX, dirZ, mag);
    const gap = e ? dist(p, e) - e.radius - p.radius : Infinity;
    const ok = e && gap <= G.range + snap && this.grabbable(e);
    if (!e || !ok) {
      this.setState(p, "grabWhiff", G.whiff);
      this.noteWhiff();
      this.emit({ kind: "grabWhiff" });
      return;
    }
    p.link = e.id;
    p.yaw = yawTo(p, e);
    // A snap grab takes a little longer: the fighter covers the extra distance during the reach.
    const extra = Math.max(0, gap - G.range);
    this.setState(p, "grabReach", G.reachTime + extra / 7);
  }

  private grabbable(e: Actor): boolean {
    if (e.state === "ko" || ENEMY_UNTOUCHABLE.has(e.state) || e.state === "active") return false;
    // Only a catch-grappler can take someone mid-wind-up (out of their attack).
    if (e.state === "windup" && !this.fighter.grab.catchWindup) return false;
    if (e.arch!.grab === "staggered") return e.state === "stagger" || e.state === "getup" || (this.fighter.grab.catchWindup && e.state === "windup" && e.move?.counterable !== false);
    return true;
  }

  private seize(p: Actor, e: Actor): void {
    if (!this.grabbable(e)) { p.link = null; this.setState(p, "grabWhiff", this.fighter.grab.whiff); this.noteWhiff(); this.emit({ kind: "grabWhiff" }); return; }
    const caught = e.state === "windup";
    if (caught) this.stats.catches++;
    this.cancelEnemyAttack(e);
    this.dropEnemyItem(e);
    e.link = p.id;
    this.setState(e, "grabbed");
    p.holdT = 0;
    p.knees = 0;
    this.setState(p, "hold");
    this.stats.grabs++;
    this.emit({ kind: "grab", target: e.id, caught });
  }

  private releaseHeld(p: Actor, reaction: Reaction): void {
    if (!p.link) return;
    const e = this.enemy(p.link);
    p.link = null;
    if (!e) return;
    e.link = null;
    if (e.state === "grabbed" || e.state === "slammed") this.react(e, reaction, Math.sin(p.yaw), Math.cos(p.yaw), 2, 0.4);
  }

  // -- Enemies --------------------------------------------------------------------------------

  private buildBrain(): BehaviorTree<EnemyBB> {
    // Decision layer for enemies that are free to choose (approach / circle / close). Reaction,
    // attack and grapple states are timed and handled in updateEnemy before this runs.
    return new BehaviorTree<EnemyBB>(selector("free",
      sequence("attack",
        condition("hasToken", (bb) => bb.sim.director.has(bb.e.id)),
        action("closeAndStrike", (bb) => bb.sim.closeIn(bb.e, bb.d, bb.dt))),
      sequence("ask",
        condition("ready", (bb) => bb.e.cooldown <= 0 && bb.d <= bb.e.arch!.standoff + 1.6 && bb.sim.player.state !== "defeated"),
        action("requestToken", (bb) => {
          bb.e.waited += bb.dt;
          bb.sim.director.want(bb.e.id, bb.e.arch!.tokenCost, bb.e.waited + 2 / Math.max(0.5, bb.d));
          return "failure"; // keep going: circle while waiting
        })),
      sequence("hold", condition("nearSlot", (bb) => bb.sim.nearSlot(bb.e)), action("circle", (bb) => bb.sim.circle(bb.e, bb.dt))),
      action("approach", (bb) => bb.sim.approach(bb.e, bb.dt)),
    ));
  }

  private slotPoint(e: Actor): { x: number; z: number } {
    const p = this.player;
    const r = this.rules.tactics ? this.ringRadius(e) : e.arch!.standoff;
    return { x: p.x + Math.sin(e.slot) * r, z: p.z + Math.cos(e.slot) * r };
  }

  /** @internal behaviour-tree leaf */
  nearSlot(e: Actor): boolean {
    const s = this.slotPoint(e);
    return Math.hypot(s.x - e.x, s.z - e.z) <= this.rules.slotArrive * (e.state === "circle" ? 2.5 : 1);
  }

  private steer(e: Actor, tx: number, tz: number, speed: number, dt: number): void {
    const dx = tx - e.x, dz = tz - e.z;
    const l = Math.hypot(dx, dz);
    const s = l > 1e-3 ? Math.min(speed, l * 4) : 0;
    const wx = l > 1e-3 ? (dx / l) * s : 0, wz = l > 1e-3 ? (dz / l) * s : 0;
    const k = 1 - Math.exp(-10 * dt);
    e.vx += (wx - e.vx) * k;
    e.vz += (wz - e.vz) * k;
  }

  /** @internal behaviour-tree leaf */
  approach(e: Actor, dt: number): "running" {
    if (e.state !== "approach") this.setState(e, "approach");
    const T = this.rules.tactics;
    if (T) { const diff = wrap(e.slotGoal - e.slot); e.slot = wrap(e.slot + Math.sign(diff) * Math.min(Math.abs(diff), T.surround.drift * 2 * dt)); }
    const s = this.slotPoint(e);
    this.steer(e, s.x, s.z, e.arch!.speed, dt);
    e.yaw = this.turnToward(e.yaw, Math.atan2(e.vx, e.vz), 8 * dt);
    return "running";
  }

  /** @internal behaviour-tree leaf */
  circle(e: Actor, dt: number): "running" {
    if (e.state !== "circle") this.setState(e, "circle");
    const T = this.rules.tactics;
    if (T) {
      // Surround: slide the slot toward the planned one (replanSlots), with a little strafe of its own.
      const diff = wrap(e.slotGoal - e.slot);
      e.slot = wrap(e.slot + Math.sign(diff) * Math.min(Math.abs(diff), T.surround.drift * dt) + e.strafe * 0.06 * dt);
    } else {
      e.slot = wrap(e.slot + e.strafe * 0.22 * dt);
      if (this.rng() < dt * 0.25) e.strafe = -e.strafe;
    }
    const s = this.slotPoint(e);
    this.steer(e, s.x, s.z, T ? Math.min(e.arch!.speed * 0.8, 2.8) : 1.3, dt);
    e.yaw = this.turnToward(e.yaw, yawTo(e, this.player), 8 * dt);
    return "running";
  }

  /** @internal behaviour-tree leaf: token held, move into range and start the wind-up. */
  closeIn(e: Actor, d: number, dt: number): "running" {
    const atk = this.chooseAttack(e);
    const p = this.player;
    // An unblockable CHARGE (a long lunge) starts from afar; everything else closes to striking range first.
    if (d - p.radius <= atk.range * 0.85 || (atk.counterable === false && atk.lunge >= 3 && d <= 5.5)) {
      this.startEnemyAttack(e, atk);
      return "running";
    }
    if (e.state !== "close") this.setState(e, "close");
    this.steer(e, p.x, p.z, e.arch!.speed * 1.1, dt);
    e.yaw = this.turnToward(e.yaw, yawTo(e, p), 10 * dt);
    return "running";
  }

  private chooseAttack(e: Actor): AttackDef {
    let a = this.pendingAttack.get(e.id);
    if (a) return a;
    const R = this.rules;
    const ai = R.tactics ? e.arch!.ai : undefined;
    // Tactics: a punish (whiff / parry) is the archetype's fast attack; a picked-up weapon swings its weapon attack.
    const special = e.punishNext && ai?.punish ? ai.punish.attack : e.armedItem && ai?.pickup && !e.arch!.weapon ? ai.pickup.attack : null;
    if (special) {
      a = R.enemyAttacks[special];
      if (!a) throw new Error(`melee: unknown enemy attack "${special}"`);
      this.pendingAttack.set(e.id, a);
      return a;
    }
    const forced = this.attackOverride[e.arch!.id];
    if (forced && (e.weapon || !e.arch!.weapon)) {
      a = R.enemyAttacks[forced]!;
      this.pendingAttack.set(e.id, a);
      return a;
    }
    const list = e.weapon || !e.arch!.weapon ? e.arch!.attacks : [{ id: R.disarmedAttack, weight: 1 }];
    const total = list.reduce((s, x) => s + x.weight, 0);
    let r = this.rng() * total;
    let pick = list[0]!.id;
    for (const x of list) { r -= x.weight; if (r <= 0) { pick = x.id; break; } }
    a = R.enemyAttacks[pick];
    if (!a) throw new Error(`melee: unknown enemy attack "${pick}"`);
    this.pendingAttack.set(e.id, a);
    return a;
  }

  private startEnemyAttack(e: Actor, atk: AttackDef): void {
    this.pendingAttack.delete(e.id);
    e.move = atk;
    e.moveTarget = this.player.id;
    e.hitSet.clear();
    this.setState(e, "windup", atk.startup);
    e.vx = 0;
    e.vz = 0;
    e.yaw = yawTo(e, this.player);
    this.director.markUsed(e.id);
    if (e.punishNext) {
      e.punishNext = false;
      this.stats.punishes++;
      this.emit({ kind: "punish", actor: e.id });
    }
    this.emit({ kind: "telegraph", actor: e.id, move: atk.id, counterable: atk.counterable !== false, impactIn: atk.startup, ...(atk.grab ? { grab: true } : {}) });
  }

  private updateEnemy(e: Actor, dt: number): void {
    e.t += dt;
    e.cooldown = Math.max(0, e.cooldown - dt);
    const p = this.player;
    const d = dist(e, p);
    switch (e.state) {
      case "approach":
      case "circle":
      case "close":
        if (this.rules.tactics) this.tactic(e, dt, d);
        else this.brain.tick({ sim: this, e, dt, d }, dt);
        break;
      case "taunt":
        // Stands and beckons; a fighter coming close ends it.
        e.yaw = this.turnToward(e.yaw, yawTo(e, p), 6 * dt);
        if (this.director.has(e.id) || e.t >= e.dur || d < 1.6) this.setState(e, "circle");
        break;
      case "guard":
        e.yaw = this.turnToward(e.yaw, yawTo(e, p), 8 * dt);
        if (e.t >= e.dur) this.setState(e, "circle");
        break;
      case "fetch": {
        const w = e.fetchItem ? this.weapons.find((x) => x.id === e.fetchItem) : undefined;
        if (!w || w.gone || w.holder || this.director.has(e.id)) { e.fetchItem = null; this.setState(e, "circle"); break; }
        this.steer(e, w.x, w.z, e.arch!.speed, dt);
        if (Math.hypot(e.vx, e.vz) > 0.3) e.yaw = this.turnToward(e.yaw, Math.atan2(e.vx, e.vz), 10 * dt);
        if (Math.hypot(w.x - e.x, w.z - e.z) < 0.55) this.setState(e, "pickupItem", this.rules.pickupTime);
        break;
      }
      case "pickupItem": {
        const w = e.fetchItem ? this.weapons.find((x) => x.id === e.fetchItem) : undefined;
        if (w && !w.gone && !w.holder && !e.armedItem && e.t >= e.dur * 0.6) {
          w.holder = e.id;
          e.armedItem = w.id;
          e.weapon = true;
          e.fetchItem = null;
          this.stats.enemyPickups++;
          this.emit({ kind: "enemyPickup", actor: e.id, item: w.id, weapon: w.kind });
        }
        if (e.t >= e.dur) { e.fetchItem = null; this.setState(e, "circle"); }
        break;
      }
      case "grapple": {
        // Holding the fighter (an enemy grab): keep them in front; when the hold runs out, throw them.
        const G = e.move?.grab;
        if (!G || p.heldBy !== e.id || p.state !== "seized") { this.cancelEnemyAttack(e); this.setState(e, "recover", 0.35); break; }
        const D = this.rules.tactics?.seizedDistance ?? 0.75;
        p.x = e.x + Math.sin(e.yaw) * D;
        p.z = e.z + Math.cos(e.yaw) * D;
        p.yaw = wrap(e.yaw + Math.PI);
        if (e.t >= e.dur) this.grabThrowPlayer(e);
        break;
      }
      case "windup": {
        const m = e.move!;
        if (m.counterable === false) e.yaw = this.turnToward(e.yaw, yawTo(e, p), 3 * dt); // a charge aims, then commits
        else this.lunge(e, m, dt);
        if (e.t >= m.startup) this.setState(e, "active", m.active);
        break;
      }
      case "active": {
        const m = e.move!;
        if (m.counterable === false) {
          const v = m.lunge / m.active;
          e.vx = Math.sin(e.yaw) * v;
          e.vz = Math.cos(e.yaw) * v;
        }
        if (!e.hitSet.has(p.id) && p.state !== "defeated" && inStrike(e, p, m.range, m.arcDeg)) {
          if (p.health.invulnerable <= 0) {
            e.hitSet.add(p.id);
            if (m.grab) {
              if (this.grabPlayer(e, m)) break;
            } else this.hitPlayer(e, m);
          } else if (p.state === "dodge") {
            // The dodge made it miss: primes the fighter's evade counter (once per swing).
            e.hitSet.add(p.id);
            p.evadedAt = this.time;
            this.stats.evades++;
            this.emit({ kind: "evade", attacker: e.id });
          }
        }
        if (e.t >= m.active) {
          e.vx = 0;
          e.vz = 0;
          this.setState(e, "recover", m.recovery);
        }
        break;
      }
      case "recover": {
        const m = e.move;
        if (e.t >= e.dur) {
          const follow = m?.followUp ? this.rules.enemyAttacks[m.followUp] : undefined;
          if (follow && d - p.radius <= follow.range + 0.6 && p.state !== "defeated" && this.director.has(e.id)) {
            this.startEnemyAttack(e, follow);
            break;
          }
          this.cancelEnemyAttack(e);
          const [lo, hi] = e.arch!.cooldown;
          e.cooldown = (lo + this.rng() * (hi - lo)) / this.aggression;
          if (e.arch!.hopBack) e.slot = wrap(yawTo(p, e));
          this.setState(e, "circle");
        }
        break;
      }
      case "block":
      case "hitstun":
      case "stagger":
        e.yaw = this.turnToward(e.yaw, yawTo(e, p), 4 * dt);
        if (e.t >= e.dur) this.setState(e, e.broken ? "cower" : "circle");
        break;
      case "hesitate": {
        // Shaken: back away from the fighter for the first part, then hold, watching.
        const M = this.rules.morale!;
        const backFor = M.backOff / 1.4;
        const ax = e.x - p.x, az = e.z - p.z, al = Math.hypot(ax, az) || 1;
        const sp = e.t < backFor ? 1.4 : 0;
        const k = 1 - Math.exp(-10 * dt);
        e.vx += ((ax / al) * sp - e.vx) * k;
        e.vz += ((az / al) * sp - e.vz) * k;
        e.yaw = this.turnToward(e.yaw, yawTo(e, p), 6 * dt);
        if (e.t >= e.dur) this.setState(e, "circle");
        break;
      }
      case "flee": {
        // Broken: run for the corner furthest from the fighter; cower when there or after a while.
        const M = this.rules.morale!;
        const A = this.arena, m = 1.2;
        let tx = 0, tz = 0, best = -Infinity;
        for (const [cx, cz] of [[A.minX + m, A.minZ + m], [A.maxX - m, A.minZ + m], [A.minX + m, A.maxZ - m], [A.maxX - m, A.maxZ - m]] as const) {
          // Far from the fighter, but not past them: weigh the corner's distance from the fighter
          // against how far this one has to run to it.
          const d = Math.hypot(cx - p.x, cz - p.z) - 0.7 * Math.hypot(cx - e.x, cz - e.z);
          if (d > best) { best = d; tx = cx; tz = cz; }
        }
        this.steer(e, tx, tz, e.arch!.speed * 1.05, dt);
        if (Math.hypot(e.vx, e.vz) > 0.3) e.yaw = this.turnToward(e.yaw, Math.atan2(e.vx, e.vz), 10 * dt);
        if (e.t >= M.fleeTime || Math.hypot(tx - e.x, tz - e.z) < 0.9) { this.setState(e, "cower"); this.emit({ kind: "cower", target: e.id }); }
        break;
      }
      case "cower": {
        e.vx *= Math.exp(-12 * dt);
        e.vz *= Math.exp(-12 * dt);
        e.yaw = this.turnToward(e.yaw, yawTo(e, p), 3 * dt);
        break;
      }
      case "knockdown":
        if (e.t >= e.dur) this.setState(e, "getup", this.rules.getupTime);
        break;
      case "getup":
        if (e.t >= e.dur) {
          const w = this.rules.wakeUp;
          if (w && p.state !== "defeated") {
            // Comes up swinging: first in line for a token, and the wind-up shrugs off light hits.
            e.cooldown = 0;
            e.waited += w.priority;
            e.wakeUntil = this.time + w.window;
          } else e.cooldown = Math.max(e.cooldown, 0.6);
          this.setState(e, e.broken ? "cower" : "circle");
        }
        break;
      case "thrown": {
        const T = this.fighter.throw;
        const L = this.rules.launch;
        for (const o of this.enemies) {
          if (o === e || o.state === "ko" || ENEMY_UNTOUCHABLE.has(o.state) || e.hitSet.has(o.id)) continue;
          if (dist(o, e) <= o.radius + e.radius * (L ? L.radiusScale : 1) + 0.15) {
            e.hitSet.add(o.id);
            const r = this.damageEnemy(o, T.bowlDamage, 99);
            const [dx, dz] = this.bowlDir(e, o, Math.sin(yawTo(e, o)), Math.cos(yawTo(e, o)));
            // With flying bodies on, the bowled enemy takes the thrown body's momentum (and can fly on).
            const knock = L ? Math.max(3, Math.hypot(e.kx, e.kz) * L.transfer) : 3;
            this.stats.bowls++;
            this.emit({ kind: "bowl", target: o.id, by: e.id });
            this.emit({ kind: "hit", attacker: p.id, target: o.id, move: "bowl", damage: r.applied, reaction: "knockdown", x: o.x, z: o.z, dirX: dx, dirZ: dz, ko: r.killed, heavy: true, shake: 0.3, hitStop: 0.05 });
            if (r.killed) this.knockOut(o, dx, dz, knock);
            else this.react(o, "knockdown", dx, dz, knock);
            if (L) { e.kx *= L.keep; e.kz *= L.keep; }
          }
        }
        if (e.t >= e.dur) this.react(e, "knockdown", 0, 0, 0);
        break;
      }
      case "grabbed":
      case "slammed":
        break;
    }
  }

  // -- Crowd tactics and the mechanics pass (opt-in rules: MeleeRules.tactics / feel) ----------------

  /** Once per step before the enemies think: the rage back-off and the surround re-plan. */
  private tacticsTick(dt: number): void {
    const T = this.rules.tactics!;
    void dt;
    if (T.rage) {
      while (this.recentHits.length && this.time - this.recentHits[0]! > T.rage.window) this.recentHits.shift();
      if (this.recentHits.length >= T.rage.hits && this.time > this.rageUntil) {
        // The fighter is on a tear: the ones waiting nearby give ground and hold their swing.
        this.rageUntil = this.time + 1.4;
        this.recentHits.length = 0;
        for (const e of this.enemies) {
          if (e.removed || e.arch?.fearless || !ENEMY_FREE.has(e.state) || this.director.has(e.id) || dist(e, this.player) > 5) continue;
          e.cooldown = Math.max(e.cooldown, T.rage.delay);
        }
      }
    }
    if (this.time >= this.replanAt) {
      this.replanAt = this.time + T.surround.replan;
      this.replanSlots();
    }
  }

  /** The fighter is hurt enough that the crowd presses (tactics.hurt). */
  private hurt(): boolean {
    const h = this.rules.tactics?.hurt;
    return !!h && this.player.health.hp < this.player.health.max * h.below;
  }

  /** How far from the fighter this enemy waits right now: its ring band, breathing in and out (feints), wider in a rage, tighter when the fighter is hurt. */
  private ringRadius(e: Actor): number {
    const T = this.rules.tactics!;
    const a = e.arch!;
    const [lo, hi] = a.ai?.ring ?? [a.standoff, a.standoff];
    let r = (lo + hi) / 2 + ((hi - lo) / 2) * Math.sin(e.ringPh);
    if (T.rage && this.time < this.rageUntil && !a.fearless) r += T.rage.backOff;
    if (this.hurt()) r -= 0.6;
    return Math.max(1.6, r);
  }

  /**
   * Surround: spread the waiting enemies evenly round the fighter, keeping their current order (no
   * crossing paths), rotated to move them least - flankers pulled toward the fighter's back.
   */
  private replanSlots(): void {
    const p = this.player;
    const W = this.enemies.filter((e) => !e.removed && !e.broken && (e.state === "approach" || e.state === "circle" || e.state === "taunt" || e.state === "guard" || e.state === "hesitate") && !this.director.has(e.id));
    const n = W.length;
    if (n === 0) return;
    const cur = W.map((e) => Math.atan2(e.x - p.x, e.z - p.z));
    const order = W.map((_, i) => i).sort((i, j) => cur[i]! - cur[j]! || (W[i]!.id < W[j]!.id ? -1 : 1));
    const back = p.yaw + Math.PI;
    let best = 0, bestCost = Infinity;
    for (let k = 0; k < 36; k++) {
      const th0 = (k / 36) * Math.PI * 2;
      let cost = 0;
      order.forEach((idx, r) => {
        const t = th0 + (r * Math.PI * 2) / n;
        const dd = wrap(cur[idx]! - t);
        cost += dd * dd;
        const fl = W[idx]!.arch!.ai?.flank ?? 0;
        if (fl) cost -= fl * 2 * ((1 + Math.cos(wrap(t - back))) / 2);
      });
      if (cost < bestCost - 1e-9) { bestCost = cost; best = th0; }
    }
    order.forEach((idx, r) => { W[idx]!.slotGoal = wrap(best + (r * Math.PI * 2) / n); });
  }

  /** The tactics brain for a free enemy (replaces the phase-5 behaviour tree when MeleeRules.tactics is set). */
  private tactic(e: Actor, dt: number, d: number): void {
    const T = this.rules.tactics!;
    const a = e.arch!;
    const ai: ArchetypeAI = a.ai ?? {};
    const p = this.player;
    if (T.hurt && this.hurt()) e.cooldown = Math.max(0, e.cooldown - dt * (T.hurt.pressure - 1));
    e.ringPh += dt * 0.9;
    if (this.director.has(e.id)) { this.closeIn(e, d, dt); return; }
    // A floor weapon within reach and none in hand: go and get it.
    if (ai.pickup && !e.weapon && p.state !== "defeated") {
      const w = this.weaponFor(e, ai.pickup.range);
      if (w) { e.fetchItem = w.id; this.setState(e, "fetch"); return; }
    }
    // The fighter just whiffed close by: punish it (first in line for a token, the fast attack).
    if (ai.punish && this.whiffPunish && this.time - p.whiffAt <= T.punishWindow && d <= ai.punish.range && !e.punishNext && p.state !== "defeated") {
      e.punishNext = true;
      e.cooldown = 0;
      this.pendingAttack.delete(e.id);
    }
    const ringMax = ai.ring?.[1] ?? a.standoff;
    if (e.cooldown <= 0 && d <= ringMax + 1.6 && p.state !== "defeated") {
      e.waited += dt;
      this.director.want(e.id, a.tokenCost, e.waited + 2 / Math.max(0.5, d) + (e.punishNext ? 10 : 0));
    }
    if (ai.taunt && e.state === "circle" && d > 1.8 && d < 6.5 && p.state !== "defeated" && this.rng() < ai.taunt * dt) {
      this.setState(e, "taunt", T.taunt);
      this.stats.taunts++;
      this.emit({ kind: "taunt", actor: e.id });
      return;
    }
    if (this.nearSlot(e)) this.circle(e, dt);
    else this.approach(e, dt);
  }

  /** The nearest free floor weapon within `range` of `e` that nobody else is fetching and the fighter is not standing on. */
  private weaponFor(e: Actor, range: number): WeaponItem | null {
    let best: WeaponItem | null = null, bd = range;
    for (const w of this.weapons) {
      if (w.gone || w.holder) continue;
      if (this.enemies.some((o) => o !== e && o.fetchItem === w.id)) continue;
      if (Math.hypot(w.x - this.player.x, w.z - this.player.z) < 1.2) continue;
      const d = Math.hypot(w.x - e.x, w.z - e.z);
      if (d <= bd) { bd = d; best = w; }
    }
    return best;
  }

  /** Cover up (ArchetypeAI.guard) after a run of light hits, if the dice and the difficulty say so. */
  private maybeGuard(e: Actor, streak: boolean): boolean {
    const g = e.arch?.ai?.guard;
    if (!g || e.broken) return false;
    if (!(ENEMY_FREE.has(e.state) || e.state === "recover" || (streak && e.state === "hitstun"))) return false;
    const scale = this.rules.difficulty[this.difficulty]?.tactics?.guard ?? 1;
    if (this.rng() >= g.chance * scale) return false;
    if (e.state === "recover") this.cancelEnemyAttack(e);
    else this.director.release(e.id);
    this.setState(e, "guard", g.time);
    e.yaw = yawTo(e, this.player);
    e.vx = 0;
    e.vz = 0;
    e.guardBlocks = 0;
    this.stats.guards++;
    this.emit({ kind: "guard", target: e.id });
    return true;
  }

  /** The fighter just whiffed (a strike that touched nobody, a missed counter or grab): punishable for a moment. */
  private noteWhiff(): void {
    this.player.whiffAt = this.time;
    if (!this.rules.tactics) return;
    this.whiffPunish = this.rng() < (this.rules.difficulty[this.difficulty]?.tactics?.punish ?? 1);
  }

  /** An enemy lets go of a picked-up weapon (knocked down, out, grabbed): it lands at its feet. */
  private dropEnemyItem(e: Actor): void {
    if (!e.armedItem) return;
    const w = this.weapons.find((x) => x.id === e.armedItem);
    e.armedItem = null;
    e.weapon = false;
    if (!w || w.gone) return;
    w.holder = null;
    w.x = e.x + Math.sin(e.yaw + 1.2) * 0.5;
    w.z = e.z + Math.cos(e.yaw + 1.2) * 0.5;
    w.yaw = e.yaw + 1.2;
    collide(this.arena, w, 0.2);
    this.emit({ kind: "weaponDrop", item: w.id, weapon: w.kind, x: w.x, z: w.z, from: e.id });
  }

  /**
   * Throw aim (feel.throwAim): the best target within `coneDeg` of `aimYaw` - a breakable prop, a
   * standing enemy, or a finisher prop (walls rank last) - and how far the body must carry to reach it.
   */
  private throwTarget(p: Actor, held: Actor, aimYaw: number, coneDeg: number, range: number): { x: number; z: number; d: number } | null {
    const half = ((coneDeg / 2) * Math.PI) / 180;
    const hold = this.fighter.grab.holdDistance;
    const R = held.radius * (this.rules.launch?.radiusScale ?? 1);
    let best: { x: number; z: number; d: number } | null = null, bestScore = Infinity;
    // The cone is checked where the target is now (what the player aims at); the throw goes where it will be.
    const consider = (x: number, z: number, margin: number, bias: number, ax = x, az = z) => {
      const ang = Math.abs(wrap(Math.atan2(x - p.x, z - p.z) - aimYaw));
      if (ang > half) return;
      const travel = Math.hypot(ax - p.x, az - p.z) - hold - margin;
      if (travel > range || travel < -0.2) return;
      const score = ang / half + (Math.max(0, travel) / range) * 0.6 + bias;
      if (score < bestScore) { bestScore = score; best = { x: ax, z: az, d: Math.max(0.3, travel + 0.35) }; }
    };
    for (const e of this.enemies) {
      if (e === held || e.removed || e.state === "ko" || ENEMY_UNTOUCHABLE.has(e.state)) continue;
      // Lead a moving target by about the time the throw takes to reach it (release + a short flight).
      const lead = this.fighter.throw.release + 0.15;
      consider(e.x, e.z, e.radius + R, 0, e.x + e.vx * lead, e.z + e.vz * lead);
    }
    for (const pr of this.arena.props) {
      if (!pr.breakable && !pr.finisher) continue;
      const cx = Math.max(pr.x - pr.hw, Math.min(pr.x + pr.hw, p.x));
      const cz = Math.max(pr.z - pr.hd, Math.min(pr.z + pr.hd, p.z));
      consider(cx, cz, pr.breakable ? R : held.radius, pr.breakable ? -0.15 : 0.35);
    }
    return best;
  }

  /** An enemy grab connects (AttackDef.grab): the fighter is seized unless they cannot be. */
  private grabPlayer(e: Actor, m: AttackDef): boolean {
    const p = this.player;
    const G = m.grab!;
    if (p.state === "seized" || p.state === "knockdown" || p.state === "getup" || p.state === "defeated") return false;
    this.releaseHeld(p, "stagger");
    p.move = null;
    p.dashMove = null;
    p.finisher = null;
    if (p.armed) this.dropWeapon(p);
    this.buffer.clear();
    this.setState(p, "seized", G.hold);
    p.heldBy = e.id;
    p.escape = 0;
    p.vx = p.vz = p.kx = p.kz = 0;
    this.setState(e, "grapple", G.hold);
    e.vx = e.vz = 0;
    e.yaw = yawTo(e, p);
    this.stats.enemyGrabs++;
    this.emit({ kind: "enemyGrab", actor: e.id });
    return true;
  }

  /** The fighter broke an enemy's grip: a reversal knocks the grabber down, a plain escape staggers him (grab him back). */
  private escapeGrip(p: Actor, g: Actor, reversal: boolean): void {
    p.heldBy = null;
    p.escape = 0;
    this.setState(p, "idle");
    p.health.invulnerable = Math.max(p.health.invulnerable, 0.35);
    this.cancelEnemyAttack(g);
    const dx = Math.sin(yawTo(p, g)), dz = Math.cos(yawTo(p, g));
    this.stats.escapes++;
    this.emit({ kind: "escape", actor: g.id, reversal });
    if (reversal) {
      const C = this.fighter.counter;
      const r = this.damageEnemy(g, C.damage, 30, true);
      this.hitStop.add([p.id, g.id], 0.11);
      this.emit({ kind: "hit", attacker: p.id, target: g.id, move: "reversal", damage: r.applied, reaction: "knockdown", x: g.x, z: g.z, dirX: dx, dirZ: dz, ko: r.killed, heavy: true, shake: 0.42, hitStop: 0.11 });
      if (r.killed) this.knockOut(g, dx, dz, C.knockback);
      else this.react(g, "knockdown", dx, dz, C.knockback);
    } else this.react(g, "stagger", dx, dz, 2.5);
  }

  /** The hold ran out: the grabber throws the fighter down. */
  private grabThrowPlayer(e: Actor): void {
    const p = this.player;
    const m = e.move!;
    const G = m.grab!;
    p.heldBy = null;
    this.setState(p, "idle");
    this.stats.grabThrows++;
    this.emit({ kind: "grabThrow", actor: e.id });
    this.hitPlayer(e, { ...m, damage: G.damage, reaction: "knockdown", knockback: 5, hitStop: 0.1, shake: 0.55 });
    this.cancelEnemyAttack(e);
    this.setState(e, "recover", 0.45);
  }

  // -- Flying bodies, breakable props, morale (phase 5, opt-in rules) ------------------------------

  /**
   * Flying bodies (MeleeRules.launch): a launched body knocks down the standing enemies it hits
   * (they can fly on: chain reactions) and smashes breakable props in its way.
   */
  private flyingBodies(dt: number): void {
    const L = this.rules.launch!;
    for (const f of this.enemies) {
      if (f.removed) continue;
      const thrown = f.state === "thrown";
      if (!thrown) {
        if (f.flyT <= 0) continue;
        f.flyT -= dt;
        if (f.state !== "knockdown" && f.state !== "ko") { f.flyT = 0; continue; }
      }
      const sp = Math.hypot(f.kx, f.kz);
      if (!thrown && sp < L.speed * 0.5) { f.flyT = 0; continue; }
      const dx = sp > 1e-4 ? f.kx / sp : 0, dz = sp > 1e-4 ? f.kz / sp : 0;
      const R = f.radius * L.radiusScale;
      // Breakable props in the way.
      for (let i = this.arena.props.length - 1; i >= 0; i--) {
        const pr = this.arena.props[i]!;
        if (!pr.breakable) continue;
        const bd = boxDistance(pr, f.x, f.z);
        if (bd.d >= R) continue;
        this.arena.props.splice(i, 1);
        this.stats.propsBroken++;
        this.emit({ kind: "propBreak", prop: pr.id, propKind: pr.kind, by: f.id, x: pr.x, z: pr.z, dirX: dx, dirZ: dz, speed: sp });
        f.kx *= 0.75; f.kz *= 0.75;
      }
      if (thrown) continue; // the thrown case in updateEnemy does its own bowling
      for (const o of this.enemies) {
        if (o === f || o.removed || o.state === "ko" || ENEMY_UNTOUCHABLE.has(o.state) || f.hitSet.has(o.id)) continue;
        if (dist(o, f) > o.radius + R) continue;
        f.hitSet.add(o.id);
        const r = this.damageEnemy(o, L.damage, 99);
        // Mostly along the flight, a little away from the flyer's centre (scatter: off to the side).
        const sx = o.x - f.x, sz = o.z - f.z, sl = Math.hypot(sx, sz) || 1;
        let hx = dx * 0.75 + (sx / sl) * 0.25, hz = dz * 0.75 + (sz / sl) * 0.25;
        const hl = Math.hypot(hx, hz) || 1;
        [hx, hz] = this.bowlDir(f, o, hx / hl, hz / hl);
        const knock = Math.max(2.5, sp * L.transfer);
        this.stats.bowls++;
        this.emit({ kind: "bowl", target: o.id, by: f.id });
        this.emit({ kind: "hit", attacker: this.player.id, target: o.id, move: "bowl", damage: r.applied, reaction: "knockdown", x: o.x, z: o.z, dirX: hx, dirZ: hz, ko: r.killed, heavy: true, shake: 0.3, hitStop: 0.05 });
        if (r.killed) this.knockOut(o, hx, hz, knock);
        else this.react(o, "knockdown", hx, hz, knock);
        f.kx *= L.keep; f.kz *= L.keep;
      }
    }
  }

  /**
   * Where a bowled body goes (MeleeRules.launch.scatter): `dir` turned toward the side of the
   * flyer's flight line the body stood on, so pins split away from the ball; deterministic (a body
   * dead on the line goes to the flyer's right / left by id parity). Scatter 0 returns `dir`.
   */
  private bowlDir(f: Actor, o: Actor, dirX: number, dirZ: number): [number, number] {
    const s = Math.max(0, Math.min(0.8, this.rules.launch?.scatter ?? 0));
    if (s <= 0) return [dirX, dirZ];
    const sp = Math.hypot(f.kx, f.kz);
    const fx = sp > 1e-3 ? f.kx / sp : dirX, fz = sp > 1e-3 ? f.kz / sp : dirZ;
    // Which side of the line: the cross product's sign (right of the flight = negative).
    const cross = fx * (o.z - f.z) - fz * (o.x - f.x);
    const side = Math.abs(cross) > 0.05 ? Math.sign(cross) : (o.id.charCodeAt(o.id.length - 1) & 1 ? 1 : -1);
    // Left normal of the flight: (-fz, fx) for this cross convention.
    const lx = -fz * side, lz = fx * side;
    const hx = fx * (1 - s) + lx * s, hz = fz * (1 - s) + lz * s;
    const hl = Math.hypot(hx, hz) || 1;
    return [hx / hl, hz / hl];
  }

  /** A brutal moment at (x, z): free enemies nearby hesitate and back off (MeleeRules.morale). */
  private shake(x: number, z: number, except: string): void {
    const M = this.rules.morale!;
    for (const e of this.enemies) {
      if (e.removed || e.id === except || e.broken || e.arch?.fearless) continue;
      if (!ENEMY_FREE.has(e.state) && e.state !== "recover") continue;
      if (Math.hypot(e.x - x, e.z - z) > M.radius) continue;
      const dur = M.hesitate[0] + this.rng() * (M.hesitate[1] - M.hesitate[0]);
      if (e.state === "recover") this.cancelEnemyAttack(e);
      else this.director.release(e.id);
      this.pendingAttack.delete(e.id);
      this.setState(e, "hesitate", dur);
      e.cooldown = Math.max(e.cooldown, dur + 0.4);
      this.stats.shaken++;
      this.emit({ kind: "shaken", target: e.id });
    }
  }

  /** When a wave is nearly beaten, some of the rest break and run (MeleeRules.morale). */
  private checkMorale(): void {
    const M = this.rules.morale!;
    if (this.waveBroken || this.waveSize < 2) return;
    const standing = this.alive;
    const left = standing.length + this.queue.length;
    if (left === 0 || left > Math.max(1, Math.round(this.waveSize * M.breakAt))) return;
    const able = standing.filter((e) => !e.arch?.fearless && !e.broken);
    if (able.length === 0) { this.waveBroken = true; return; }
    // Only someone free to turn and run breaks (not mid-swing or reeling); wait for them.
    const cands = able.filter((e) => ENEMY_FREE.has(e.state) || e.state === "hesitate");
    if (cands.length === 0) return;
    this.waveBroken = true;
    const n = Math.max(1, Math.round(cands.length * M.fleeShare));
    // The most beaten-up break first (ties by id: deterministic).
    cands.sort((a, b) => a.health.hp / a.health.max - b.health.hp / b.health.max || (a.id < b.id ? -1 : 1));
    for (const e of cands.slice(0, n)) {
      e.broken = true;
      this.director.release(e.id);
      this.pendingAttack.delete(e.id);
      this.setState(e, "flee");
      this.stats.fled++;
      this.emit({ kind: "flee", target: e.id });
    }
  }

  private hitPlayer(e: Actor, m: AttackDef): void {
    const p = this.player;
    const F = this.fighter;
    const dirX = Math.sin(yawTo(e, p)), dirZ = Math.cos(yawTo(e, p));
    const down = m.reaction === "knockdown";
    const r = applyDamage(p.health, m.damage, { poiseDamage: 0, iFrames: down ? F.knockdown + F.getupIframes : 0 });
    if (r.ignored) return;
    this.stats.damageTaken += r.applied;
    this.stats.hitsTaken++;
    this.hitStop.add([p.id, e.id], m.hitStop);
    // An enemy carrying a picked-up weapon wears it like the fighter does.
    if (e.armedItem) {
      const w = this.weapons.find((x) => x.id === e.armedItem);
      if (w && --w.durability <= 0) {
        w.gone = true;
        w.holder = null;
        e.armedItem = null;
        e.weapon = false;
        this.emit({ kind: "weaponBreak", item: w.id, weapon: w.kind, x: p.x, z: p.z });
      }
    }
    // Seized (an enemy grab): the others get free hits; only a knockdown (or a KO) breaks the grip.
    if (p.state === "seized") {
      if (!down && !r.killed) {
        this.emit({ kind: "hit", attacker: e.id, target: p.id, move: m.id, damage: r.applied, reaction: m.reaction, x: p.x, z: p.z, dirX, dirZ, ko: false, heavy: false, shake: m.shake, hitStop: m.hitStop });
        return;
      }
      const g = p.heldBy ? this.enemy(p.heldBy) : undefined;
      p.heldBy = null;
      if (g && g.state === "grapple") { this.cancelEnemyAttack(g); this.setState(g, "recover", 0.4); }
    }
    this.releaseHeld(p, "stagger");
    p.move = null;
    p.finisher = null;
    p.kx += dirX * m.knockback;
    p.kz += dirZ * m.knockback;
    p.yaw = yawTo(p, e);
    this.buffer.clear();
    this.emit({ kind: "hit", attacker: e.id, target: p.id, move: m.id, damage: r.applied, reaction: m.reaction, x: p.x, z: p.z, dirX, dirZ, ko: r.killed, heavy: down, shake: m.shake, hitStop: m.hitStop });
    if (r.killed) {
      this.setState(p, "defeated");
      this.emit({ kind: "playerDown" });
      return;
    }
    if (down) {
      this.stats.knockdownsTaken++;
      if (p.armed) this.dropWeapon(p);
      this.setState(p, "knockdown", F.knockdown);
    } else this.setState(p, "hitstun", F.hitstun);
  }

  // -- Movement -------------------------------------------------------------------------------

  private integrate(dt: number): void {
    const kd = Math.exp(-7 * dt);
    // Flying bodies are airborne: their knockback fades slower (MeleeRules.launch.drag).
    const L = this.rules.launch;
    const kdFly = L ? Math.exp(-(L.drag ?? 3) * dt) : kd;
    const all = [this.player, ...this.enemies];
    for (const a of all) {
      if (a.removed) continue;
      const held = a.state === "grabbed" || a.state === "slammed";
      if (!held && !this.hitStop.frozen(a.id)) {
        const still = a.team === "enemy" && (a.state === "ko" || a.state === "knockdown" || a.state === "getup" || a.state === "hitstun" || a.state === "stagger" || a.state === "block" || a.state === "recover" || a.state === "windup" || a.state === "guard" || a.state === "taunt" || a.state === "grapple" || a.state === "pickupItem");
        if (still && !(a.state === "windup" && a.move?.counterable === false)) { a.vx *= Math.exp(-20 * dt); a.vz *= Math.exp(-20 * dt); }
        a.x += (a.vx + a.kx) * dt;
        a.z += (a.vz + a.kz) * dt;
      }
      const fly = L && a.team === "enemy" && (a.flyT > 0 || a.state === "thrown");
      a.kx *= fly ? kdFly : kd;
      a.kz *= fly ? kdFly : kd;
    }
    if (this.rules.launch) this.flyingBodies(dt);
    // Separation: bodies do not overlap (KO'd and held bodies are skipped).
    const solid = all.filter((a) => !a.removed && a.state !== "ko" && a.state !== "grabbed" && a.state !== "slammed" && a.state !== "knockdown" && a.state !== "thrown" && a.state !== "seized");
    // Mechanics pass (feel.bodies): slimmer bodies between fighters, and the crowd gives way to the fighter.
    const B = this.rules.feel?.bodies;
    for (let i = 0; i < solid.length; i++) {
      for (let j = i + 1; j < solid.length; j++) {
        const a = solid[i]!, b = solid[j]!;
        const dx = b.x - a.x, dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        const min = (a.radius + b.radius) * (B?.scale ?? 1);
        if (d >= min) continue;
        const nx = d > 1e-5 ? dx / d : 1, nz = d > 1e-5 ? dz / d : 0;
        const push = min - d;
        // The fighter is heavier in the push so the crowd cannot shove them around.
        const pw = B ? B.playerShare / (1 - B.playerShare) * 0.5 : 0.15;
        const wa = a.team === "player" ? pw : 0.5, wb = b.team === "player" ? pw : 0.5;
        const s = wa + wb;
        a.x -= nx * push * (wa / s);
        a.z -= nz * push * (wa / s);
        b.x += nx * push * (wb / s);
        b.z += nz * push * (wb / s);
      }
    }
    for (const a of all) {
      if (a.removed) continue;
      const touched = collide(this.arena, a, a.radius);
      if (touched && a.state === "thrown" && !a.hitSet.has("__wall")) {
        a.hitSet.add("__wall");
        const r = this.damageEnemy(a, this.fighter.throw.wallDamage, 99);
        this.emit({ kind: "wallSplat", target: a.id, x: a.x, z: a.z });
        this.emit({ kind: "hit", attacker: this.player.id, target: a.id, move: "wallSplat", damage: r.applied, reaction: "knockdown", x: a.x, z: a.z, dirX: 0, dirZ: 0, ko: r.killed, heavy: true, shake: 0.45, hitStop: 0.08 });
        a.kx = 0;
        a.kz = 0;
        if (r.killed) this.knockOut(a, 0, 0, 0);
        else this.react(a, "knockdown", 0, 0, 0);
      }
    }
    // Slots that ended up outside the walkable rectangle slide back along the ring.
    for (const e of this.enemies) {
      if (e.state !== "circle" && e.state !== "approach") continue;
      const s = this.slotPoint(e);
      const r = e.radius + 0.2;
      if (s.x < this.arena.minX + r || s.x > this.arena.maxX - r || s.z < this.arena.minZ + r || s.z > this.arena.maxZ - r) e.slot = wrap(e.slot + e.strafe * 0.04);
    }
  }
}
