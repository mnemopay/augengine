/**
 * Wave script: escalating encounter waves as data. Generic over what a spawn is (an archetype id
 * and a position for a brawler, a squad for a shooter) and over a context the game passes in
 * (e.g. a boss's health) so a wave can start on "the floor is nearly clear" or on any condition.
 *
 *   const waves = new WaveScript<EnemySpawn, { bossHp: number }>([
 *     { id: "w1", spawns: [...] },
 *     { id: "w2", spawns: [...], startWhenRemaining: 1, delay: 1.5, card: "More coming!" },
 *     { id: "adds", spawns: [...], when: (c) => c.bossHp < 0.5 },
 *   ]);
 *   const started = waves.update(dt, sim.remaining, { bossHp });
 *   for (const w of started) sim.enqueue(w.spawns, w.maxAlive);
 *   if (waves.complete(sim.remaining)) missionWon();
 *
 * Waves start in order. A wave is "armed" when the previous one has started and its condition
 * holds (remaining enemies at or below `startWhenRemaining`, default 0, AND `when(ctx)` if given);
 * it then starts after `delay` seconds. Deterministic: time only moves through update(dt).
 */

export interface WaveDef<S, C = unknown> {
  id: string;
  spawns: S[];
  /** Start once the enemies still to beat (on the floor + queued) are at or below this. Default 0 (the floor is clear). */
  startWhenRemaining?: number;
  /** Extra condition (boss health, a timer, a door). */
  when?: (ctx: C) => boolean;
  /** Seconds between the condition holding and the wave starting (default 0). */
  delay?: number;
  /** How many of this wave may be on the floor at once (the game applies it). */
  maxAlive?: number;
  /** Optional text the game shows when the wave starts ("The lieutenant calls for help"). */
  card?: string;
}

export class WaveScript<S, C = unknown> {
  private next = 0;
  private wait: number | null = null;
  /** Ids of waves started so far, in order. */
  readonly started: string[] = [];

  constructor(readonly waves: ReadonlyArray<WaveDef<S, C>>) {
    if (waves.length === 0) throw new Error("WaveScript: no waves");
    const ids = new Set<string>();
    for (const w of waves) {
      if (ids.has(w.id)) throw new Error(`WaveScript: duplicate wave id "${w.id}"`);
      ids.add(w.id);
    }
  }

  /** Index of the next wave to start (waves.length when all have started). */
  get nextIndex(): number {
    return this.next;
  }

  get allStarted(): boolean {
    return this.next >= this.waves.length;
  }

  /**
   * Advance by dt seconds. `remaining` = enemies still to beat right now. Returns the waves that
   * start this call (usually zero or one; several if conditions and zero delays line up).
   */
  update(dt: number, remaining: number, ctx?: C): Array<WaveDef<S, C>> {
    const out: Array<WaveDef<S, C>> = [];
    let left = remaining;
    for (let guard = 0; guard < this.waves.length && this.next < this.waves.length; guard++) {
      const w = this.waves[this.next]!;
      if (this.wait === null) {
        const okCount = this.next === 0 ? true : left <= (w.startWhenRemaining ?? 0);
        const okWhen = w.when ? w.when(ctx as C) : true;
        if (!(okCount && okWhen)) break;
        this.wait = w.delay ?? 0;
      } else {
        this.wait -= Math.max(0, dt);
        dt = 0; // the time was spent on this wave's delay
      }
      if (this.wait > 0) break;
      this.wait = null;
      this.next++;
      this.started.push(w.id);
      left += w.spawns.length;
      out.push(w);
    }
    return out;
  }

  /** Every wave has started and nothing is left to beat. */
  complete(remaining: number): boolean {
    return this.allStarted && remaining <= 0;
  }
}
