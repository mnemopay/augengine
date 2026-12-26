/**
 * Crowd attack-token director: the rule that makes a 1-vs-6 street fight readable.
 *
 * An enemy may only wind up or swing while it holds a token. Each step, enemies that are ready
 * to attack call `want()`; after every enemy has thought, `resolve()` hands out tokens:
 *
 *   - at most `maxTokens` token units are out at once (a heavy costs 2, so it attacks alone);
 *   - grants are spaced by `minGrantGap`, so two attackers arrive one after the other instead of
 *     on the same frame (each telegraph can be read and countered);
 *   - among the waiting, the highest score wins (the caller scores proximity and time waited);
 *     ties break on id, so the result is deterministic;
 *   - a token not used within `tokenTimeout` is taken back (the holder got stuck behind a crate).
 *
 * Everyone else circles at their standoff distance. This is a generic genre technique (melee
 * crowd games have used token/ticket systems for a long time); nothing here is specific to any one game.
 */

export interface DirectorOptions {
  maxTokens: number;
  minGrantGap: number;
  tokenTimeout: number;
}

interface Holder {
  cost: number;
  /** Seconds since the grant. */
  age: number;
  /** The holder has started its attack (the timeout no longer applies). */
  used: boolean;
}

export class AttackTokenDirector {
  private readonly holders = new Map<string, Holder>();
  private wants: Array<{ id: string; cost: number; score: number }> = [];
  private sinceGrant = Infinity;
  /** Tokens granted so far (tests, HUD). */
  grants = 0;
  /** Tokens taken back by the timeout. */
  timeouts = 0;

  constructor(readonly opts: DirectorOptions) {}

  /** Token units out right now. */
  get used(): number {
    let n = 0;
    for (const h of this.holders.values()) n += h.cost;
    return n;
  }

  has(id: string): boolean {
    return this.holders.has(id);
  }

  holderIds(): string[] {
    return [...this.holders.keys()];
  }

  /** Ask for a token this step. `score`: higher goes first. */
  want(id: string, cost: number, score: number): void {
    if (this.holders.has(id)) return;
    this.wants.push({ id, cost: Math.max(1, Math.min(cost, this.opts.maxTokens)), score });
  }

  /** The holder has begun its wind-up: it keeps the token until `release()`. */
  markUsed(id: string): void {
    const h = this.holders.get(id);
    if (h) h.used = true;
  }

  release(id: string): void {
    this.holders.delete(id);
  }

  /** Advance timers and grant tokens. Call once per step after every enemy has called `want()`. */
  resolve(dt: number): string[] {
    this.sinceGrant += dt;
    for (const [id, h] of this.holders) {
      h.age += dt;
      if (!h.used && h.age > this.opts.tokenTimeout) {
        this.holders.delete(id);
        this.timeouts++;
      }
    }
    const granted: string[] = [];
    if (this.wants.length > 0 && this.sinceGrant >= this.opts.minGrantGap) {
      this.wants.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      // One grant per gap: the best candidate that fits. If the best one does not fit (a heavy
      // waiting for the floor to clear) nobody smaller jumps the queue for long: it still gets
      // the next free slot because its score keeps growing while it waits.
      const best = this.wants[0]!;
      if (this.used + best.cost <= this.opts.maxTokens) {
        this.holders.set(best.id, { cost: best.cost, age: 0, used: false });
        granted.push(best.id);
        this.grants++;
        this.sinceGrant = 0;
      } else {
        const fit = this.wants.find((w) => this.used + w.cost <= this.opts.maxTokens && best.score - w.score < 1.5);
        if (fit) {
          this.holders.set(fit.id, { cost: fit.cost, age: 0, used: false });
          granted.push(fit.id);
          this.grants++;
          this.sinceGrant = 0;
        }
      }
    }
    this.wants = [];
    return granted;
  }

  reset(): void {
    this.holders.clear();
    this.wants = [];
    this.sinceGrant = Infinity;
  }
}
