/**
 * Double taps on a phone. The UI redraws between the two taps of a double tap
 * (offline answers arrive in the same tick), so the second tap lands on
 * whatever was just drawn under the finger: a second question, a piece of
 * evidence after "Show evidence", a spot on the card the first tap opened.
 * A second tap at the same place this soon is the same tap: drop it.
 */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 24;

export class TapGuard {
  private last = { t: Number.NEGATIVE_INFINITY, x: 0, y: 0, armed: false };
  /**
   * True when this tap repeats the last armed tap (same place, too soon) and
   * should be ignored. Only taps that start a turn or open something arm the
   * guard (`arm`): elsewhere (the board's word bank, notebook picks) quick taps
   * at one spot are deliberate.
   */
  repeat(t: number, x: number, y: number, arm = true): boolean {
    const same = this.last.armed && t - this.last.t < DOUBLE_TAP_MS && Math.hypot(x - this.last.x, y - this.last.y) < DOUBLE_TAP_PX;
    // A dropped repeat doesn't extend the window: a third, deliberate tap later still counts.
    if (!same) this.last = { t, x, y, armed: arm };
    return same;
  }
}
