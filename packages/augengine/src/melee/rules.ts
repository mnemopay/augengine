/**
 * The data contract of a crowd brawler. `MeleeSim` contains no numbers of its own:
 *
 *   MeleeRules  the world: enemy archetypes and their attacks, reactions, the attack-token
 *               director, weapons on the floor, difficulty presets, step size.
 *   FighterDef  one playable fighter: stats, move list (strings, heavies, ground moves, weapon
 *               style), dodge style (roll / slip / step, with an optional evade counter), counter,
 *               grapple set (holds, knees, throws, the environmental finisher).
 *
 * A new playable fighter is a new FighterDef (plus a character model and animation mapping in the
 * view); a new enemy is a new Archetype. Times are seconds, distances metres, speeds m/s. The sim
 * steps at `rules.step` (1/120 s recommended).
 */

export type Reaction = "flinch" | "stagger" | "knockdown";

export interface AttackDef {
  id: string;
  label: string;
  /** Wind-up before the hit (the telegraph for enemy attacks). */
  startup: number;
  /** Hit window after startup. */
  active: number;
  recovery: number;
  damage: number;
  poise: number;
  range: number;
  arcDeg: number;
  /** Max distance the attacker closes toward its target during startup (attack magnetism). */
  lunge: number;
  knockback: number;
  reaction: Reaction;
  hitStop: number;
  /** Camera trauma (0..1) on a connecting hit. */
  shake: number;
  /** A light (blockable) strike? */
  light: boolean;
  guardBreak?: boolean;
  /** Player strings: what light / heavy chains into, and when (s after the move starts) the chain opens. */
  next?: { light?: string; heavy?: string };
  chainFrom?: number;
  /** Enemy attacks: can be countered (false = unblockable, dodge it). */
  counterable?: boolean;
  /** Enemy attacks: performed right after this one if the target is still close. */
  followUp?: string;
  /** View hint: animation clip (and optional playback rate). The sim ignores it. */
  clip: string;
  clipRate?: number;
  /** View hint: which limb lands the blow (for contact IK / sparks). */
  limb?: "handL" | "handR" | "footL" | "footR" | "kneeL" | "kneeR" | "elbowL" | "elbowR" | "weapon";
  /** View hint: where it lands on the target. */
  aim?: "head" | "body" | "legs";
  /**
   * View hint: the body turns this far (radians) during the strike and back after it (a back kick
   * or spinning strike turns its back to the target; the contact IK then drives the limb behind).
   * The sim ignores it: range, arc and timing are the move's own.
   */
  turn?: number;
  /**
   * Enemy attacks (opt-in, mechanics pass): a GRAB attempt instead of a blow. On contact the fighter
   * is seized for `hold` s: GRAB / DODGE presses fill the escape (MeleeRules.tactics escape count;
   * a COUNTER press in the first `reversal` s throws the grabber off at once). Other attackers can
   * hit a seized fighter. If the hold runs out the grabber throws them: `damage` and a knockdown.
   * The wind-up is a normal telegraph (counterable unless `counterable: false`; a dodge avoids it).
   */
  grab?: { hold: number; damage: number; reversal: number };
}

/**
 * Per-archetype crowd behaviour (opt-in, mechanics pass; MeleeRules.tactics turns it on). Every
 * field is optional; an archetype without `ai` keeps the phase-5 behaviour inside the new rules.
 */
export interface ArchetypeAI {
  /** Distance band (m) it keeps while waiting for a token: it drifts in and out of it (feints) instead of parking on one radius. */
  ring?: [number, number];
  /** 0..1: how much it wants a slot on the fighter's flank or back (flankers). */
  flank?: number;
  /**
   * Guard: after `after` light hits in a row it covers up with chance `chance` (x the difficulty's
   * guard scale) for `time` s - no mind-reading: it reacts to being hit, not to a button press. A
   * covered-up enemy blocks light strikes from the front like a blocker (heavies break it, grabs
   * and blows from behind get through). After `parry` blocked lights it answers at once with its
   * punish attack (it is first in line for a token).
   */
  guard?: { chance: number; time: number; after: number; parry: number };
  /** Picks up a floor weapon within `range` m when it has none, and swings `attack` with it. */
  pickup?: { range: number; attack: string };
  /** Taunts (stands and beckons) while waiting, at about this many times per second. */
  taunt?: number;
  /** Punishes the fighter's whiffs (missed strike, missed counter, missed grab) within `range` m with `attack`. */
  punish?: { range: number; attack: string };
}

export interface Archetype {
  id: string;
  label: string;
  role: string;
  hp: number;
  poise: number;
  speed: number;
  radius: number;
  attacks: Array<{ id: string; weight: number }>;
  /** Blocks light strikes from the front while not attacking. */
  blocksLights: boolean;
  /** Light hits during its wind-up / swing do half damage and do not interrupt it. */
  armored: boolean;
  /** "staggered" = can only be grabbed while staggered / guard-broken / getting up. */
  grab: "always" | "staggered";
  /** Seconds of being held before it breaks free (before the fighter's grip bonus). */
  breakFree: number;
  /** Attack tokens it needs (2 = it attacks alone on a 2-token floor). */
  tokenCost: number;
  /** Preferred circling distance. */
  standoff: number;
  /** Seconds between its attacks (min, max), before difficulty aggression. */
  cooldown: [number, number];
  /** Starts with a weapon (countering it disarms it and drops `rules.disarmDrop`). */
  weapon: boolean;
  /** Hops back out to the ring after a string (fast strikers). */
  hopBack?: boolean;
  /** Never shaken, never flees (heavies, bosses); see MeleeRules.morale. */
  fearless?: boolean;
  /**
   * Break away: after taking `hits` hits within `window` seconds (without a knockdown), the enemy
   * covers up and hops back out of the string instead of reeling, and gets to swing sooner. Stops
   * endless mashing; a full string followed by a counter is unaffected when hits > string length.
   */
  breakAway?: { hits: number; window: number };
  /** Crowd behaviour (opt-in; read only when MeleeRules.tactics is set). */
  ai?: ArchetypeAI;
  /** View hints (ignored by the sim). */
  scale: number;
  tint: [number, number, number];
}

export interface DifficultyPreset {
  tokens: number;
  counterWindow: number;
  perfectWindow: number;
  aggression: number;
  /**
   * Crowd tactics per difficulty (opt-in; MeleeRules.tactics). `escape`: GRAB / DODGE / COUNTER
   * presses to break an enemy's grip (`escapeAny`: any button counts - a forgiving setting);
   * `guard`: multiplier on archetype guard chances; `punish`: share of the fighter's whiffs the
   * crowd answers (0..1).
   */
  tactics?: { escape: number; guard: number; punish: number; escapeAny?: boolean };
}

export interface WeaponDef {
  label: string;
  durability: number;
  /** Damage multiplier on weapon moves. */
  damage: number;
}

export interface FighterDef {
  id: string;
  name: string;
  /** Fighting style label (HUD, select screen). */
  style: string;
  hp: number;
  radius: number;
  walk: number;
  run: number;
  accel: number;
  hitstun: number;
  knockdown: number;
  getup: number;
  getupIframes: number;
  /** Every move this fighter can perform: strings, heavies, ground moves, weapon moves, evade counters. */
  moves: Record<string, AttackDef>;
  lightStart: string;
  heavyStart: string;
  /** Ground moves on a knocked-down enemy (one per knockdown). */
  groundMoves: { light: string; heavy: string };
  /** Weapon style: the starters when armed (chains come from the moves' `next`). */
  weaponStart: { light: string; heavy: string };
  /** Style multiplier on weapon damage. */
  weaponPower: number;
  dodge: {
    /** View hint: roll, slip (head movement) or step (footwork). */
    kind: "roll" | "slip" | "step";
    duration: number;
    iframes: number;
    speed: number;
    cooldown: number;
    /**
     * Evade counter: a strike pressed within `window` after a dodge that made an attack miss
     * fires these moves instead of the normal starters (the boxer's slip counter).
     */
    counter?: { light?: string; heavy?: string; window: number };
  };
  counter: {
    whiffLock: number;
    duration: number;
    recounter: number;
    free: number;
    damage: number;
    perfectDamage: number;
    reach: number;
    /** Reaction of a normal (not perfect) counter. Perfect is always a knockdown. */
    reaction: "stagger" | "knockdown";
    knockback: number;
    perfectSlowmo: { scale: number; duration: number };
    /** View hint: the counter's signature animation. */
    clip: string;
  };
  grab: {
    range: number;
    reachTime: number;
    whiff: number;
    holdDistance: number;
    holdWalk: number;
    /** Multiplies every archetype's break-free time (a stronger grip). */
    grip: number;
    /** Can seize an enemy in the middle of its wind-up (the grappler's catch). */
    catchWindup: boolean;
  };
  /** Held strikes (knees / clinch knees). */
  knee: { duration: number; impact: number; damage: number; poise: number; max: number; hitStop: number; shake: number };
  throw: { duration: number; release: number; damage: number; speed: number; flight: number; bowlDamage: number; wallDamage: number; hitStop: number; label: string };
  envFinisher: { duration: number; impact: number; damage: number; reach: number; arcDeg: number; hitStop: number; slowmo: number; slowmoFor: number; shake: number; label: string };
}

export interface MeleeRules {
  step: number;
  inputBuffer: number;
  reactionTime: Record<Reaction, number>;
  getupTime: number;
  guardBreakTime: number;
  blockTime: number;
  blockBounce: number;
  commitTime: number;
  weapons: Record<string, WeaponDef>;
  pickupRange: number;
  pickupTime: number;
  enemyAttacks: Record<string, AttackDef>;
  archetypes: Record<string, Archetype>;
  disarmedAttack: string;
  disarmDrop: string;
  director: { minGrantGap: number; tokenTimeout: number };
  slotArrive: number;
  koLinger: number;
  /**
   * Wake-up swing (optional): an enemy that gets up asks for a token first (priority bonus) and,
   * for `window` seconds, its wind-up shrugs off light hits like an armoured heavy. It stays
   * counterable, so a player who stands over a downed enemy mashing gets punished, while one who
   * counters is rewarded.
   */
  wakeUp?: { window: number; priority: number };
  /**
   * Crowd hit-stop (optional): the player's ordinary strikes freeze for `scale` x their hit-stop
   * while at least `count` standing enemies are within `radius` m (a long freeze in a crowd hands
   * the others free hits). Counters, throws, finishers and grapples are not scaled.
   */
  crowdHitStop?: { count: number; radius: number; scale: number };
  /**
   * Flying bodies (optional, phase 5): an enemy knocked down or out at `speed` m/s or more (and any
   * thrown body) flies for up to `maxTime` s with its collision radius x `radiusScale`. A standing
   * enemy it hits takes `damage` and is knocked down with `transfer` x the flyer's speed, so it can
   * fly on into the next one (chain reactions); the flyer keeps `keep` of its speed. A flying body
   * that hits a prop marked `breakable` (Prop.breakable) smashes it out of the arena. A flying (or
   * thrown) body's knockback fades at `drag` per second instead of the ground's 7. Unset = the
   * phase-4 rules (only thrown bodies bowl, nothing breaks).
   */
  launch?: {
    speed: number; radiusScale: number; damage: number; transfer: number; keep: number; maxTime: number;
    /** Knockback decay (1/s) while flying (default 3; on the ground it is 7). */
    drag?: number;
    /**
     * Bowling scatter (feel pass, default 0 = phase 5): a body knocked over by a flying / thrown one
     * is sent off to the side of the flight line it stood on, by this share (0-0.8), instead of
     * straight along it - the pins split like a strike instead of piling up with the ball.
     */
    scatter?: number;
  };
  /**
   * Feel (optional, the feel pass; unset = the phase-5 timing): `chainBuffer` - how long (s) a
   * light / heavy press made during a strike waits for that string's chain window (longer than
   * `inputBuffer`, so a press on the previous hit's contact still chains); `recoveryCancel` - share
   * of a strike's recovery after which a HEAVY press with no heavy branch to take starts at once (no
   * dead frames waiting for idle; lights still wait - light-into-light cancels reward mashing).
   * Block bounces never cancel.
   */
  feel?: {
    chainBuffer?: number;
    recoveryCancel?: number;
    /**
     * Mechanics pass (each optional; unset = feel-pass behaviour):
     *  dash          freeflow reach: magnetism only picks a target the strike can actually reach; one
     *                beyond the move's lunge but within `reach` m more is closed by a quick dash at
     *                `speed` m/s (player state "dash") and then struck - the blow lands where you
     *                aimed instead of sliding short and whiffing.
     *  dodgeCancel   a DODGE press cancels a strike's startup too (not only its recovery).
     *  moveCancel    share of a strike's recovery after which pushing the stick walks out of it.
     *  counterFollow seconds after a counter during which the next strike goes to the countered enemy.
     *  multiCounter  one COUNTER press answers every counterable swing already in the window (two at once).
     *  counterIframes  seconds a counter keeps the fighter untouchable (default: the whole counter,
     *                `counter.duration`). Shorter = a second swing landing later is NOT silently ignored:
     *                counter it too (re-counter) or take it - one press per swing, consistently.
     *  bodies        fighters push each other with `scale` x their radii (slimmer), the fighter taking
     *                `playerShare` of an overlap (the crowd gives way).
     *  grabSnap      a GRAB reaches an enemy up to this many m beyond the grab range (the fighter steps
     *                in during the reach); only enemies that can be grabbed are considered.
     *  throwAim      a throw snaps to the best target - a breakable prop, a finisher prop or a standing
     *                enemy - within `coneDeg` of the stick (or facing) and `range` m, and is thrown hard
     *                enough to get there.
     *  finisher      the slam prompt finds a finisher prop within `reach` m of the held enemy within
     *                `arcDeg` of the stick (or facing); the haul turns the fighter to it.
     *  holdTurn      turn rate (rad/s) while holding someone (default 5).
     */
    dash?: { reach: number; speed: number };
    dodgeCancel?: boolean;
    moveCancel?: number;
    counterFollow?: number;
    multiCounter?: boolean;
    counterIframes?: number;
    bodies?: { scale: number; playerShare: number };
    grabSnap?: number;
    throwAim?: { coneDeg: number; range: number };
    finisher?: { reach: number; arcDeg: number };
    holdTurn?: number;
  };
  /**
   * Morale (optional, phase 5): a finisher landing (or a perfect counter knocking someone out)
   * within `radius` m shakes the free enemies around it: they hesitate for `hesitate` s (min, max)
   * backing off `backOff` m, and swing later. When the enemies left of a wave (standing + queued)
   * drop to `breakAt` of the wave, `fleeShare` of those standing (at least one; never `fearless`
   * archetypes) break: they run for the far corner, then cower after `fleeTime` s or when cornered.
   * Broken enemies never take an attack token again; they can be chased and beaten. Unset = no morale.
   */
  morale?: { radius: number; hesitate: [number, number]; backOff: number; breakAt: number; fleeShare: number; fleeTime: number };
  /**
   * Crowd tactics (optional, mechanics pass; unset = the phase-5 crowd). The attack-token director
   * still decides who may swing; tactics decide what everyone else does with their time:
   *  surround   every `replan` s the waiting enemies are spread evenly round the fighter in their
   *             current order (no crossing paths), flankers (ArchetypeAI.flank) rotated toward the
   *             fighter's back; each slides its slot there at up to `drift` rad/s.
   *  punishWindow  seconds a whiff stays punishable (ArchetypeAI.punish).
   *  rage       the fighter put `hits` Tollmen down within `window` s with heavies, counters, throws,
   *             slams or flying bodies (not a light string's ender): waiting enemies within 5 m back off
   *             `backOff` m and hold their swing `delay` s (not fearless ones). So a button-masher does
   *             not buy himself breathing room.
   *  hurt       below this share of health the crowd presses: cooldowns run `pressure` x faster and
   *             the ring closes 0.6 m.
   *  taunt      seconds a taunt lasts.
   *  seizedDistance  how far in front of a grabbing enemy the seized fighter is held (m).
   */
  tactics?: {
    surround: { replan: number; drift: number };
    punishWindow: number;
    rage?: { hits: number; window: number; backOff: number; delay: number };
    hurt?: { below: number; pressure: number };
    taunt: number;
    seizedDistance: number;
  };
  difficulty: Record<string, DifficultyPreset>;
  defaultDifficulty: string;
}

/** Look a fighter's move up. */
export function moveOf(f: FighterDef, id: string): AttackDef {
  const m = f.moves[id];
  if (!m) throw new Error(`melee: fighter "${f.id}" has no move "${id}"`);
  return m;
}

/** Sanity-check a fighter's move graph (every referenced move exists). Throws with the list of problems. */
export function validateFighter(f: FighterDef): void {
  const errs: string[] = [];
  const need = (id: string | undefined, where: string) => { if (id !== undefined && !f.moves[id]) errs.push(`${where} -> "${id}"`); };
  need(f.lightStart, "lightStart");
  need(f.heavyStart, "heavyStart");
  need(f.groundMoves.light, "groundMoves.light");
  need(f.groundMoves.heavy, "groundMoves.heavy");
  need(f.weaponStart.light, "weaponStart.light");
  need(f.weaponStart.heavy, "weaponStart.heavy");
  need(f.dodge.counter?.light, "dodge.counter.light");
  need(f.dodge.counter?.heavy, "dodge.counter.heavy");
  for (const m of Object.values(f.moves)) {
    need(m.next?.light, `${m.id}.next.light`);
    need(m.next?.heavy, `${m.id}.next.heavy`);
  }
  if (errs.length) throw new Error(`melee: fighter "${f.id}" move graph broken: ${errs.join("; ")}`);
}
