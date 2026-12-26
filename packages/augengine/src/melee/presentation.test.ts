/** Time-remap, reaction springs / topple, haptics, phone limiter curve. */
import { describe, expect, it } from "vitest";
import { Haptics, type HapticsBackend } from "./haptics.js";
import { ceilingCurve } from "./impact-audio.js";
import { LeanSpring, Topple, fallCurve } from "./reactions.js";
import { SNAPPY, profileFor, remapStrikeTime } from "./time-remap.js";

describe("snappy strike time-remap", () => {
  const phases = { startup: 0.1, active: 0.05, recovery: 0.25 };
  const impact = 0.5, dur = 1;
  const f = (t: number, p = SNAPPY.light) => remapStrikeTime(t, phases, impact, dur, p);

  it("is monotonic, lands exactly on the clip's contact at the sim's impact, and stays inside the clip", () => {
    let prev = -1;
    for (let t = 0; t <= 0.5; t += 1 / 240) {
      const c = f(t);
      expect(c).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(c).toBeLessThanOrEqual(dur + 1e-9);
      prev = c;
    }
    expect(f(phases.startup)).toBeCloseTo(impact, 6);
  });

  it("holds the contact pose for the profile's hold time", () => {
    expect(f(phases.startup + SNAPPY.light.hold * 0.9)).toBeCloseTo(impact, 6);
    expect(f(phases.startup + SNAPPY.light.hold + 0.03)).toBeGreaterThan(impact);
  });

  it("the strike (end of startup) plays the clip faster than the anticipation", () => {
    const a = SNAPPY.light.anticipationShare * phases.startup;
    const anticipationRate = (f(a) - f(0)) / a;
    const strikeRate = (f(phases.startup) - f(a)) / (phases.startup - a);
    expect(strikeRate).toBeGreaterThan(anticipationRate);
  });

  it("enemy wind-ups get the longer, readable anticipation profile", () => {
    expect(profileFor({ light: true, startup: 0.4 }, true).anticipationShare).toBeGreaterThan(SNAPPY.light.anticipationShare);
    expect(profileFor({ light: false, limb: "footR", startup: 0.2 })).toBe(SNAPPY.kick);
  });
});

describe("reactions", () => {
  it("a lean spring kicks along the blow, overshoots, and settles back to upright", () => {
    const s = new LeanSpring();
    s.kick(1, 0, 10);
    let peak = 0, crossed = false;
    for (let i = 0; i < 120; i++) { s.update(1 / 60); peak = Math.max(peak, s.x); if (s.x < -0.005) crossed = true; }
    expect(peak).toBeGreaterThan(0.05);
    expect(crossed).toBe(true);
    expect(s.angle).toBeLessThan(0.01);
    expect(s.axis[1]).toBe(0);
  });

  it("topple: a harder blow lands sooner; it lands flat and bounces", () => {
    const timeToLand = (v: number) => { const t = new Topple(); t.start(v); let n = 0; while (!t.landed && n < 1000) { t.update(1 / 120); n++; } return n / 120; };
    expect(timeToLand(6)).toBeLessThan(timeToLand(2));
    const t = new Topple();
    t.start(4);
    for (let i = 0; i < 240; i++) t.update(1 / 120);
    expect(t.progress).toBeCloseTo(1, 2);
    expect(t.landSpeed).toBeGreaterThan(4);
  });

  it("fallCurve maps fall progress onto a clip's time, monotonically", () => {
    // Head drops from 1.6 m to 0.2 m between 0.2 s and 0.8 s of a 1 s clip.
    const h = (t: number) => (t < 0.2 ? 1.6 : t > 0.8 ? 0.2 : 1.6 - (1.4 * (t - 0.2)) / 0.6);
    const c = fallCurve(h, 1);
    expect(c(0)).toBeLessThanOrEqual(0.2);
    expect(c(0.5)).toBeCloseTo(0.5, 1);
    expect(c(1)).toBeCloseTo(0.8, 1);
    for (let p = 0; p < 1; p += 0.1) expect(c(p + 0.1)).toBeGreaterThanOrEqual(c(p));
  });
});

describe("haptics", () => {
  const recorder = () => {
    const log: string[] = [];
    const b: HapticsBackend = { impact: (s) => log.push(`impact:${s}`), notify: (k) => log.push(`notify:${k}`), selection: () => log.push("sel") };
    return { log, b };
  };

  it("rate-limits light / medium pulses but always lets heavy through", () => {
    const { log, b } = recorder();
    let now = 0;
    const h = new Haptics(b, 45, () => now);
    h.impact("light"); now += 10; h.impact("light"); now += 10; h.impact("heavy"); now += 50; h.impact("medium");
    expect(log).toEqual(["impact:light", "impact:heavy", "impact:medium"]);
  });

  it("with no backend (desktop) everything is a no-op; disabled sends nothing", () => {
    const h = new Haptics(null);
    expect(h.available).toBe(false);
    h.impact("heavy");
    expect(h.sent).toBe(0);
    const { log, b } = recorder();
    const h2 = new Haptics(b);
    h2.enabled = false;
    h2.impact("heavy");
    expect(log).toEqual([]);
  });
});

describe("phone limiter", () => {
  it("the soft-clip curve is linear in the middle and never exceeds the ceiling", () => {
    const c = ceilingCurve(0.84, 1001);
    expect(c[500]).toBeCloseTo(0, 6);
    expect(c[750]).toBeCloseTo(0.5, 2);
    for (const v of c) expect(Math.abs(v)).toBeLessThanOrEqual(0.84 + 1e-6);
  });
});
