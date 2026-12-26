import { describe, expect, it } from "vitest";
import { WaveScript } from "./wave-script.js";

describe("WaveScript (escalating waves)", () => {
  it("starts the first wave at once, later waves on remaining-count + delay, and a context condition", () => {
    const w = new WaveScript<string, { boss: number }>([
      { id: "w1", spawns: ["a", "a"] },
      { id: "w2", spawns: ["b", "b", "b"], startWhenRemaining: 1, delay: 1 },
      { id: "adds", spawns: ["c"], when: (c) => c.boss < 0.5 },
    ]);
    expect(w.update(0.1, 0, { boss: 1 }).map((x) => x.id)).toEqual(["w1"]);
    expect(w.update(0.1, 2, { boss: 1 })).toEqual([]);
    expect(w.update(0.1, 1, { boss: 1 })).toEqual([]); // armed, 1 s delay
    expect(w.update(0.6, 1, { boss: 1 })).toEqual([]);
    expect(w.update(0.5, 1, { boss: 1 }).map((x) => x.id)).toEqual(["w2"]);
    expect(w.update(0.1, 0, { boss: 0.8 })).toEqual([]); // remaining ok, condition not
    expect(w.complete(0)).toBe(false);
    expect(w.update(0.1, 2, { boss: 0.4 })).toEqual([]); // 2 > startWhenRemaining 0
    expect(w.update(0.1, 0, { boss: 0.4 }).map((x) => x.id)).toEqual(["adds"]);
    expect(w.allStarted).toBe(true);
    expect(w.complete(1)).toBe(false);
    expect(w.complete(0)).toBe(true);
    expect(w.started).toEqual(["w1", "w2", "adds"]);
  });

  it("zero-delay waves whose conditions already hold start together; duplicate ids rejected", () => {
    const w = new WaveScript<number>([
      { id: "a", spawns: [1] },
      { id: "b", spawns: [1], startWhenRemaining: 5 },
      { id: "c", spawns: [1, 1], startWhenRemaining: 2 },
    ]);
    // a starts (1 left) -> b (1 <= 5) starts (2 left) -> c (2 <= 2) starts.
    expect(w.update(0, 0).map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(() => new WaveScript([{ id: "x", spawns: [] }, { id: "x", spawns: [] }])).toThrow(/duplicate/);
  });
});
