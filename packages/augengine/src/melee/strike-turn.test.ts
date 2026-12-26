import { describe, expect, it } from "vitest";
import { strikeTurn } from "./time-remap.js";

describe("strike body turn (AttackDef.turn view hint)", () => {
  const ph = { startup: 0.22, active: 0.07, recovery: 0.32 };
  const T = Math.PI * 0.85;
  it("is complete by contact, held through the active frames, unwound by the end of recovery", () => {
    expect(strikeTurn(0, ph, T)).toBe(0);
    expect(strikeTurn(ph.startup, ph, T)).toBeCloseTo(T, 6);
    expect(strikeTurn(ph.startup + ph.active * 0.5, ph, T)).toBeCloseTo(T, 6);
    expect(strikeTurn(ph.startup + ph.active + ph.recovery, ph, T)).toBeCloseTo(0, 6);
    expect(strikeTurn(0.1, ph, 0)).toBe(0);
  });
  it("turns fast first (snappy: past halfway by 40% of the startup) and never overshoots", () => {
    expect(strikeTurn(ph.startup * 0.4, ph, T)).toBeGreaterThan(T * 0.5);
    let prev = 0;
    for (let t = 0; t <= ph.startup; t += 0.005) { const v = strikeTurn(t, ph, T); expect(v).toBeGreaterThanOrEqual(prev - 1e-9); expect(v).toBeLessThanOrEqual(T + 1e-9); prev = v; }
    let last = T;
    for (let t = ph.startup + ph.active; t <= 1; t += 0.005) { const v = strikeTurn(t, ph, T); expect(v).toBeLessThanOrEqual(last + 1e-9); last = v; }
  });
});
