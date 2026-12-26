/**
 * Button presses wait up to `window` seconds to be used, so a press made during a move's startup
 * (or a hit-stop freeze) still comes out when the fighter can act. Presses are stamped with
 * simulation time, so buffering is deterministic.
 */
export type MeleeButton = "light" | "heavy" | "counter" | "grab" | "dodge";
export const MELEE_BUTTONS: readonly MeleeButton[] = ["light", "heavy", "counter", "grab", "dodge"];

export class InputBuffer<B extends string = MeleeButton> {
  private readonly at = new Map<B, number>();

  constructor(readonly window = 0.15) {}

  press(b: B, now: number): void {
    this.at.set(b, now);
  }

  /** Was `b` pressed in the last `window` seconds (and not used yet)? */
  peek(b: B, now: number): boolean {
    const t = this.at.get(b);
    return t !== undefined && now - t <= this.window + 1e-9;
  }

  /** Use the press: true if it was waiting (within `window` seconds; default the buffer's own). */
  consume(b: B, now: number, window = this.window): boolean {
    const t = this.at.get(b);
    const ok = t !== undefined && now - t <= window + 1e-9;
    this.at.delete(b);
    return ok;
  }

  clear(b?: B): void {
    if (b) this.at.delete(b);
    else this.at.clear();
  }
}
