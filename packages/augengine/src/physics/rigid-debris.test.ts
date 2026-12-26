/**
 * Rigid debris (phase 5): pieces fall, tumble and come to rest on a face, bounce off walls, sleep,
 * sink away when their life ends; a game-owned entity (a dropped weapon) tumbles then eases to the
 * position the game says it lies at. Deterministic.
 */
import { describe, expect, it } from "vitest";
import { Scene } from "../scene/scene.js";
import { Tag, type EntityId } from "../scene/types.js";
import { DebrisWorld } from "./rigid-debris.js";

const mkScene = () => new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });

/** World up axis of a body's local axes: which one points (nearly) straight up or down. */
function restingAxis(q: readonly number[]): number {
  const [x, y, z, w] = q as [number, number, number, number];
  // Columns of the rotation matrix: local X, Y, Z in world; their y components.
  const ys = [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)];
  return Math.max(...ys.map(Math.abs));
}

describe("DebrisWorld", () => {
  it("a spinning plank thrown up lands, tumbles and comes to rest flat on a face, then sleeps", () => {
    const sc = mkScene();
    const w = new DebrisWorld(sc, { capacity: { box: 2, sphere: 1, cylinder: 1 } });
    const id = w.spawn({ size: [0.9, 0.05, 0.18], at: [0, 1.2, 0], vel: [1.5, 2, 0.5], spin: [4, 7, -3], mass: 1.5 })!;
    for (let i = 0; i < 360; i++) w.update(1 / 60);
    const s = w.state(id)!;
    expect(s.asleep).toBe(true);
    // Lying on its broad face: its thin axis is vertical, and it sits on the ground (half thickness up).
    expect(restingAxis(s.q)).toBeGreaterThan(0.97);
    expect(s.p[1]).toBeGreaterThan(0.015);
    expect(s.p[1]).toBeLessThan(0.1);
    expect(s.p[0]).toBeGreaterThan(0.3); // it carried some of its throw
  });

  it("bounces off a wall instead of passing through it", () => {
    const w = new DebrisWorld(mkScene());
    w.boxes = [{ min: [1.0, 0, -3], max: [1.4, 3, 3] }];
    const id = w.spawn({ size: [0.2, 0.2, 0.2], at: [0, 0.6, 0], vel: [6, 1, 0] })!;
    let maxX = -Infinity;
    for (let i = 0; i < 240; i++) { w.update(1 / 60); maxX = Math.max(maxX, w.state(id)!.p[0]); }
    expect(maxX).toBeLessThan(1.0);
    expect(w.state(id)!.p[0]).toBeLessThan(0.95);
  });

  it("a game-owned entity tumbles, then eases onto the position the game gives it", () => {
    const sc = mkScene();
    const id = "wpn" as EntityId;
    sc.add({ id, name: id, components: { [Tag.Transform]: { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [0.05, 0.8, 0.05], parent: null } } });
    const w = new DebrisWorld(sc);
    const flat: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    w.launch(id, { size: [0.05, 0.8, 0.05], at: [0, 1.1, 0], vel: [1.2, 1.5, 0.3], spin: [6, 1, 3], mass: 1.2, settle: { at: [0.8, 0.04, 0.2], rot: flat } });
    expect(w.moving(id)).toBe(true);
    for (let i = 0; i < 480; i++) w.update(1 / 60);
    expect(w.moving(id)).toBe(false);
    const t = sc.get(id)!.components[Tag.Transform]!;
    expect(t.position[0]).toBeCloseTo(0.8, 2);
    expect(t.position[1]).toBeCloseTo(0.04, 2);
    expect(Math.abs(t.rotation[0])).toBeCloseTo(Math.SQRT1_2, 2);
    // The entity keeps its own scale.
    expect(t.scale[1]).toBeCloseTo(0.8, 6);
  });

  it("pooled pieces sink away after their life; the pool reuses the oldest; deterministic", () => {
    const run = () => {
      const w = new DebrisWorld(mkScene(), { capacity: { box: 3, sphere: 1, cylinder: 1 } });
      for (let i = 0; i < 5; i++) w.spawn({ size: [0.1, 0.1, 0.1], at: [i * 0.3, 1, 0], vel: [0, 1, 0], spin: [i, 0, 1], life: 1 });
      const live0 = w.live;
      for (let i = 0; i < 300; i++) w.update(1 / 60);
      return { w, live0 };
    };
    const a = run(), b = run();
    expect(a.live0).toBe(3); // 5 spawns into a pool of 3
    expect(a.w.live).toBe(0); // all sank away (life 1 s + 1.5 s)
    expect(a.w.spawned).toBe(b.w.spawned);
    const c = new DebrisWorld(mkScene()), d = new DebrisWorld(mkScene());
    const ic = c.spawn({ size: [0.3, 0.1, 0.2], at: [0, 1, 0], vel: [1, 0, 0], spin: [3, 2, 1] })!;
    const idd = d.spawn({ size: [0.3, 0.1, 0.2], at: [0, 1, 0], vel: [1, 0, 0], spin: [3, 2, 1] })!;
    for (let i = 0; i < 90; i++) { c.update(1 / 30); d.update(1 / 60); d.update(1 / 60); }
    expect(c.state(ic)!.p).toEqual(d.state(idd)!.p);
  });
});
