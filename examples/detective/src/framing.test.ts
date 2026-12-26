import { describe, expect, it } from "vitest";
import { CASES, pick, type PickBox, type Q4, type V3 } from "@mnemopay/augengine-detective";
import { ROOM_LIMITS, fitPoints, fitRoom, project } from "./framing.js";
import { layoutFor } from "./scene-layouts.js";

/** lookAt rotation for a camera looking along `dir` (the engine's lookAtTransform, −Z forward, +Y up). */
function look(dir: V3): Q4 {
  const l = Math.hypot(...dir);
  const z: V3 = [-dir[0] / l, -dir[1] / l, -dir[2] / l];
  const xr: V3 = [z[2], 0, -z[0]]; // up × z with up = +Y
  const xl = Math.hypot(...xr);
  const x: V3 = [xr[0] / xl, xr[1] / xl, xr[2] / xl];
  const y: V3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const tr = x[0] + y[1] + z[2];
  const s = Math.sqrt(tr + 1) * 2; // trace > 0 for a camera looking mostly down −Z
  return [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, 0.25 * s];
}

const ROT = look([-0.05, -0.2, -1]);

/**
 * Free windows (client px: left, right, top, bottom) measured in the browser at
 * each size with the room list closed (e2e "picking"), turned into NDC with the
 * same margins main.ts uses.
 */
const MEASURED: Array<[string, number, number, [number, number, number, number]]> = [
  ["390x844 iPhone", 390, 844, [0, 390, 69.6, 760]],
  ["375x667 iPhone SE", 375, 667, [0, 375, 69.6, 583.2]],
  ["844x390 iPhone sideways", 844, 390, [0, 447.8, 69.6, 390]],
  ["466x678 Duo outer", 466, 678, [0, 466, 69.6, 594.4]],
  ["678x466 Duo outer sideways", 678, 466, [0, 358.3, 69.6, 466]],
  ["669x951 Duo inner", 669, 951, [0, 669, 69.6, 543.7]],
  ["951x669 Duo inner flat", 951, 669, [0, 505.6, 69.6, 669]],
];
const ndc = (W: number, H: number, [L, R, T, B]: [number, number, number, number]) => ({ l: (2 * L) / W - 1 + 0.1, r: (2 * R) / W - 1 - 0.1, t: 1 - (2 * T) / H - 0.12, b: 1 - (2 * B) / H + 0.12 });

describe("room framing", () => {
  it.each(MEASURED)("%s: every object of every room lands inside the free window, and a tap there picks it", (_label, W, H, px) => {
    const aspect = W / H;
    const win = ndc(W, H, px);
    for (const c of CASES) {
      const layout = layoutFor(c.id);
      for (const room of c.rooms.filter((r) => r.id !== c.interviewRoom)) {
        const objs = c.objects.filter((o) => o.room === room.id).map((o) => ({ id: o.id, l: layout.objects[o.id]! }));
        const pts: V3[] = objs.map(({ l }) => [l.at[0], l.at[1], l.at[2]]);
        const fit = fitRoom(pts, ROT, aspect, win, [0, 0.95, -1.4]);
        expect(fit.inside, `${c.id} ${room.id} (lens ${fit.fovY.toFixed(2)})`).toBe(pts.length);
        expect(fit.eye[2]).toBeLessThanOrEqual(ROOM_LIMITS.zMax + 1e-6);
        expect(fit.eye[1]).toBeGreaterThanOrEqual(ROOM_LIMITS.yMin - 1e-6);
        expect(fit.eye[1]).toBeLessThanOrEqual(ROOM_LIMITS.yMax + 1e-6);
        expect(fit.fovY).toBeLessThanOrEqual(aspect < 1 ? 1.5 : 1.25);
        // Hit-testing follows the framing: the projected centre picks the same object.
        const boxes: PickBox[] = objs.map(({ id, l }) => ({ id, center: [l.at[0], l.at[1], l.at[2]], rotation: [0, 0, 0, 1], half: [l.scale[0] / 2, l.scale[1] / 2, l.scale[2] / 2] }));
        for (const { id, l } of objs) {
          const n = project([l.at[0], l.at[1], l.at[2]], fit.eye, ROT, fit.fovY, aspect)!;
          expect(n, id).not.toBeNull();
          expect(pick({ position: fit.eye, rotation: ROT, fovY: fit.fovY, aspect }, n[0], n[1], boxes)?.id, `${c.id} ${id}`).toBe(id);
        }
      }
    }
  });

  it("the lens only widens when it has to", () => {
    const c = CASES[0]!;
    const layout = layoutFor(c.id);
    const pts: V3[] = c.objects.filter((o) => o.room === "kitchen").map((o) => layout.objects[o.id]!.at as V3);
    expect(fitRoom(pts, ROT, 1440 / 900, { l: -0.5, r: 0.5, b: -0.8, t: 0.8 }, [0, 0.95, -1.4]).fovY).toBe(0.95);
  });

  it("with no room to fit, the camera still stays inside the room", () => {
    const fit = fitPoints([[-4, 1, -3], [4, 1, -0.2]], ROT, 0.95, 0.3, { l: -0.1, r: 0.1, b: -0.1, t: 0.1 }, [0, 0.95, -1.4], ROOM_LIMITS);
    expect(fit.eye[2]).toBeLessThanOrEqual(ROOM_LIMITS.zMax + 1e-6);
    expect(fit.inside).toBeLessThan(2);
  });

  it("the test camera looks along its direction", () => {
    const n = project([-0.05, -0.2, -1], [0, 0, 0], ROT, 1, 1)!;
    expect(Math.abs(n[0])).toBeLessThan(1e-6);
    expect(Math.abs(n[1])).toBeLessThan(1e-6);
  });

  it("projection agrees with the picking ray", () => {
    const eye: V3 = [0.3, 1.7, 3];
    const p: V3 = [-0.5, 0.9, -1.2];
    const n = project(p, eye, ROT, 1, 1.5)!;
    expect(pick({ position: eye, rotation: ROT, fovY: 1, aspect: 1.5 }, n[0], n[1], [{ id: "x", center: p, rotation: [0, 0, 0, 1], half: [0.01, 0.01, 0.01] }])?.id).toBe("x");
  });
});
