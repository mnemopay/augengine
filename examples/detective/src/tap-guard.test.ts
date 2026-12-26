import { describe, expect, it } from "vitest";
import { DOUBLE_TAP_MS, TapGuard } from "./tap-guard.js";

describe("double taps", () => {
  it("drop the second tap at the same place, keep taps elsewhere or later", () => {
    const g = new TapGuard();
    expect(g.repeat(0, 100, 100)).toBe(false);
    expect(g.repeat(80, 104, 98)).toBe(true); // the second half of a double tap
    expect(g.repeat(120, 260, 400)).toBe(false); // a different button right away is a new tap
    expect(g.repeat(120 + DOUBLE_TAP_MS + 1, 260, 400)).toBe(false); // the same button, later, is deliberate
    // A dropped repeat doesn't keep the window open: a triple tap drops only the immediate repeat.
    const h = new TapGuard();
    expect(h.repeat(0, 10, 10)).toBe(false);
    expect(h.repeat(200, 10, 10)).toBe(true);
    expect(h.repeat(400, 10, 10)).toBe(false);
  });

  it("only taps that start a turn or open something arm the guard", () => {
    const g = new TapGuard();
    // Two quick taps on the board's word bank at one spot are two choices.
    expect(g.repeat(0, 50, 50, false)).toBe(false);
    expect(g.repeat(60, 52, 50, false)).toBe(false);
    // A chip tap arms it; whatever lands next at that spot is dropped.
    expect(g.repeat(1000, 50, 50, true)).toBe(false);
    expect(g.repeat(1060, 52, 50, false)).toBe(true);
  });
});
