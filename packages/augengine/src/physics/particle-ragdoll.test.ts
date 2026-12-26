/**
 * ParticleRagdoll (phase 5): falls under gravity, holds its bone lengths, stops on the ground and
 * against boxes, respects joint limits, follows its anchor, falls asleep, and is deterministic.
 */
import { describe, expect, it } from "vitest";
import { ParticleRagdoll } from "./ragdoll.js";

/** A stick figure standing at the origin: 0 hips, 1 chest, 2 head, 3/4 knees, 5/6 feet, 7/8 hips L/R. */
function figure(): ParticleRagdoll {
  const r = new ParticleRagdoll({
    particles: [
      { name: "hips", radius: 0.12 }, { name: "chest", radius: 0.13 }, { name: "head", radius: 0.1 },
      { name: "kneeL", radius: 0.06 }, { name: "kneeR", radius: 0.06 }, { name: "footL", radius: 0.06 }, { name: "footR", radius: 0.06 },
      { name: "hipL", radius: 0.08 }, { name: "hipR", radius: 0.08 },
    ],
    links: [
      { a: 0, b: 1 }, { a: 1, b: 2 }, { a: 7, b: 3 }, { a: 8, b: 4 }, { a: 3, b: 5 }, { a: 4, b: 6 },
      { a: 7, b: 8 }, { a: 0, b: 7 }, { a: 0, b: 8 }, { a: 1, b: 7 }, { a: 1, b: 8 },
      { a: 7, b: 5, kind: "min", length: 0.55 }, { a: 8, b: 6, kind: "min", length: 0.55 },
    ],
    // Knees bend forward (+Z): plane normal = cross(hipR - hips, chest - hips) points to +Z... sign picked by the test below.
    hinges: [
      { j: 3, a: 7, b: 5, o: 0, x: 8, y: 1, sign: 1 },
      { j: 4, a: 8, b: 6, o: 0, x: 8, y: 1, sign: 1 },
    ],
  });
  r.setPositions([
    0, 1.0, 0, 0, 1.45, 0, 0, 1.75, 0,
    -0.1, 0.55, 0.02, 0.1, 0.55, 0.02, -0.1, 0.08, 0, 0.1, 0.08, 0,
    -0.1, 0.95, 0, 0.1, 0.95, 0,
  ]);
  return r;
}

const len = (r: ParticleRagdoll, a: number, b: number) => {
  const p = r.position(a), q = r.position(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

describe("ParticleRagdoll", () => {
  it("a shoved figure topples, lands on the ground and keeps its bone lengths", () => {
    const r = figure();
    const spine0 = len(r, 0, 1), shin0 = len(r, 3, 5);
    // Shove the upper body backward (-Z).
    r.addVelocity(1, [0, 0.5, -3]);
    r.addVelocity(2, [0, 0.5, -4]);
    for (let i = 0; i < 180; i++) r.step(1 / 60);
    const head = r.position(2);
    expect(head[1]).toBeLessThan(0.35); // lying down
    expect(head[2]).toBeLessThan(-0.6); // fell the way it was shoved
    for (let i = 0; i < r.n; i++) expect(r.position(i)[1]).toBeGreaterThanOrEqual(r.radius[i]! - 1e-6); // nothing under the floor
    expect(Math.abs(len(r, 0, 1) - spine0)).toBeLessThan(0.03);
    expect(Math.abs(len(r, 3, 5) - shin0)).toBeLessThan(0.03);
  });

  it("stops against a box (a wall) instead of passing through", () => {
    const r = figure();
    r.boxes = [{ min: [-2, 0, -0.9], max: [2, 3, -0.7] }];
    r.addVelocityAll([0, 0.3, -5]);
    for (let i = 0; i < 120; i++) r.step(1 / 60);
    for (let i = 0; i < r.n; i++) expect(r.position(i)[2]).toBeGreaterThan(-0.7 - 1e-3 + 0); // stays on the near side of the wall face
  });

  it("knees only bend one way (the hinge holds under a fall)", () => {
    const r = figure();
    r.addVelocity(1, [0, 0, 3]);
    r.addVelocity(2, [0, 0, 3.5]);
    for (let i = 0; i < 120; i++) r.step(1 / 60);
    // Each knee stays on the allowed side of its hip-foot line (measured with the same frame).
    for (const [j, a, b] of [[3, 7, 5], [4, 8, 6]] as const) {
      const o = r.position(0), x = r.position(8), y = r.position(1);
      const u = [x[0] - o[0], x[1] - o[1], x[2] - o[2]], v = [y[0] - o[0], y[1] - o[1], y[2] - o[2]];
      const nrm = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const nl = Math.hypot(nrm[0]!, nrm[1]!, nrm[2]!);
      const pa = r.position(a), pb = r.position(b), pj = r.position(j);
      const m = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
      const s = ((pj[0] - m[0]!) * nrm[0]! + (pj[1] - m[1]!) * nrm[1]! + (pj[2] - m[2]!) * nrm[2]!) / nl;
      expect(s).toBeGreaterThan(-0.03);
    }
  });

  it("an anchor pulls the whole body along a path without deforming it", () => {
    const r = figure();
    r.anchor = { particle: 0, x: 2, z: 0, vx: 0, vz: 0, k: 40, c: 12 };
    const spine0 = len(r, 0, 1);
    for (let i = 0; i < 120; i++) r.step(1 / 60);
    expect(r.position(0)[0]).toBeGreaterThan(1.7);
    expect(Math.abs(len(r, 0, 1) - spine0)).toBeLessThan(0.03);
  });

  it("falls asleep once settled, wakes on an impulse, and is deterministic", () => {
    const a = figure(), b = figure();
    for (const r of [a, b]) { r.addVelocity(2, [0, 0, -3]); for (let i = 0; i < 400; i++) r.step(1 / 60); }
    expect(a.sleeping).toBe(true);
    expect(Array.from(a.pos)).toEqual(Array.from(b.pos));
    a.addVelocity(2, [0, 2, 0]);
    expect(a.sleeping).toBe(false);
    expect(a.step(1 / 60)).toBeGreaterThan(0);
  });

  it("frame-rate independent: 30 fps and 120 fps give the same result (fixed substeps)", () => {
    const a = figure(), b = figure();
    a.addVelocity(1, [0, 0, -3]); b.addVelocity(1, [0, 0, -3]);
    for (let i = 0; i < 60; i++) a.step(1 / 30);
    for (let i = 0; i < 240; i++) b.step(1 / 120);
    for (let i = 0; i < a.n * 3; i++) expect(a.pos[i]!).toBeCloseTo(b.pos[i]!, 6);
  });
});
