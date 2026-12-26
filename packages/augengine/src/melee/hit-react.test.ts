/** Directional hit reactions (feel pass, opt-in): where a blow came from and how hard, as pure math. */
import { describe, expect, it } from "vitest";
import { HitReactor, classifyHit } from "./reactions.js";

describe("classifyHit", () => {
  // A body facing +Z (yaw 0): forward (0, 1), right (-1, 0) in the engine's convention.
  it("a push backward is a hit from the front, forward from behind, sideways from the side it leaves", () => {
    expect(classifyHit(0, 0, -1, 0.3).side).toBe("front");
    expect(classifyHit(0, 0, 1, 0.3).side).toBe("back");
    // Pushed toward its right (-X): the blow came from its left.
    expect(classifyHit(0, -1, 0, 0.3).side).toBe("left");
    expect(classifyHit(0, 1, 0, 0.3).side).toBe("right");
    // Facing -X (yaw -PI/2): a push toward +X is backward -> front.
    expect(classifyHit(-Math.PI / 2, 1, 0, 0.3).side).toBe("front");
  });

  it("weight: heavy from the flag or from a strong blow; strength clamped to 0-1", () => {
    expect(classifyHit(0, 0, -1, 0.2).heavy).toBe(false);
    expect(classifyHit(0, 0, -1, 0.2, true).heavy).toBe(true);
    expect(classifyHit(0, 0, -1, 0.7).heavy).toBe(true);
    expect(classifyHit(0, 0, -1, 4).strength).toBe(1);
  });
});

describe("HitReactor", () => {
  const settle = (r: HitReactor, s: number) => { for (let i = 0; i < s * 60; i++) r.update(1 / 60); };
  const peak = (r: HitReactor, f: (r: HitReactor) => number) => { let m = 0; for (let i = 0; i < 30; i++) { r.update(1 / 60); m = Math.max(m, Math.abs(f(r))); } return m; };

  it("a light jab to the face whips the head along the blow, no knee sag, no fold; the whole front clip plays", () => {
    const r = new HitReactor();
    r.kick(classifyHit(0, 0, -1, 0.2), 0, -1, "head");
    expect(r.clipScale()).toBe(1);
    r.update(1 / 60);
    expect(r.head.z).toBeLessThan(0); // along the push
    expect(r.hips.z).toBeLessThan(0);
    expect(peak(r, (x) => x.dip)).toBe(0);
    expect(r.bend).toBe(0);
  });

  it("a heavy blow sags the knees and shoves the pelvis further than a light one", () => {
    const hit = (s: number) => { const r = new HitReactor(); r.kick(classifyHit(0, 0, -1, s), 0, -1, "body"); return r; };
    expect(peak(hit(0.8), (x) => x.dip)).toBeGreaterThan(0.03);
    expect(peak(hit(0.2), (x) => x.dip)).toBe(0);
    const pl = peak(hit(0.2), (x) => x.hips.angle), ph = peak(hit(0.8), (x) => x.hips.angle);
    expect(ph).toBeGreaterThan(pl * 1.5);
    expect(ph).toBeLessThanOrEqual(0.2 + 1e-9);
  });

  it("from behind: the spine folds forward and the front clip barely plays; from the side, part of it", () => {
    const back = new HitReactor();
    back.kick(classifyHit(0, 0, 1, 0.5), 0, 1, "body");
    expect(back.clipScale()).toBeLessThan(0.3);
    expect(peak(back, (x) => x.bend)).toBeGreaterThan(0.12);
    const side = new HitReactor();
    side.kick(classifyHit(0, 1, 0, 0.5), 1, 0, "head");
    expect(side.clipScale()).toBeGreaterThan(0.3);
    expect(side.clipScale()).toBeLessThan(1);
    expect(peak(side, (x) => x.bend)).toBe(0);
  });

  it("everything settles (nothing left to apply a second later) and reset clears it", () => {
    const r = new HitReactor();
    r.kick(classifyHit(0, 0, 1, 1, true), 0, 1, "head");
    settle(r, 1.5);
    expect(r.active).toBe(false);
    r.kick(classifyHit(0, 0, 1, 1, true), 0, 1, "head");
    r.reset();
    expect(r.active).toBe(false);
    expect(r.last).toBeNull();
  });
});
