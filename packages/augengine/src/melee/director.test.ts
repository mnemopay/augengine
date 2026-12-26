import { describe, expect, it } from "vitest";
import { mulberry32 } from "../gameplay/triggers.js";
import { AttackTokenDirector } from "./director.js";

const STEP = 1 / 120;

const opts = { maxTokens: 2, minGrantGap: 0.35, tokenTimeout: 2.5 };

describe("AttackTokenDirector", () => {
  it("never has more than maxTokens out under random churn", () => {
    const d = new AttackTokenDirector(opts);
    const rng = mulberry32(3);
    let peak = 0;
    for (let i = 0; i < 20_000; i++) {
      for (let k = 0; k < 6; k++) if (rng() < 0.5) d.want(`e${k}`, rng() < 0.2 ? 2 : 1, rng());
      d.resolve(STEP);
      for (const id of d.holderIds()) if (rng() < 0.01) d.release(id);
      peak = Math.max(peak, d.used);
      expect(d.used).toBeLessThanOrEqual(2);
    }
    expect(peak).toBe(2);
    expect(d.grants).toBeGreaterThan(100);
  });

  it("spaces grants by minGrantGap so attacks arrive one after another", () => {
    const d = new AttackTokenDirector(opts);
    const grantedAt: number[] = [];
    for (let i = 0; i < 120; i++) {
      d.want("a", 1, 1);
      d.want("b", 1, 1);
      if (d.resolve(STEP).length) grantedAt.push(i * STEP);
    }
    expect(grantedAt.length).toBe(2);
    expect(grantedAt[1]! - grantedAt[0]!).toBeGreaterThanOrEqual(0.35 - 1e-9);
  });

  it("a heavy (cost 2) attacks alone; ties break by id deterministically", () => {
    const d = new AttackTokenDirector(opts);
    d.want("heavy", 2, 5);
    d.want("brawler", 1, 1);
    expect(d.resolve(STEP)).toEqual(["heavy"]);
    for (let i = 0; i < 100; i++) { d.want("brawler", 1, 1); d.resolve(STEP); }
    expect(d.has("brawler")).toBe(false);
    d.release("heavy");
    d.want("zed", 1, 1);
    d.want("abe", 1, 1);
    expect(d.resolve(STEP)).toEqual(["abe"]);
  });

  it("takes back a token that is not used in time, but not one in use", () => {
    const d = new AttackTokenDirector(opts);
    d.want("idle", 1, 1);
    d.resolve(STEP);
    for (let i = 0; i < 400 && !d.has("busy"); i++) { d.want("busy", 1, 0); d.resolve(STEP); }
    d.markUsed("busy");
    for (let i = 0; i < 400; i++) d.resolve(STEP);
    expect(d.has("idle")).toBe(false);
    expect(d.has("busy")).toBe(true);
    expect(d.timeouts).toBe(1);
  });
});
