/** BrawlCamera "cinematic" framing (opt-in); the classic default is pinned too. */
import { describe, expect, it } from "vitest";
import { Scene } from "../scene/scene.js";
import type { EntityId, Vec3 } from "../scene/types.js";
import { BrawlCamera, BASE_FOV, type CameraBlocker } from "./brawl-camera.js";

const ID = "cam" as EntityId;
const mk = (opts?: ConstructorParameters<typeof BrawlCamera>[2]) => {
  const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [BrawlCamera.entity(ID)], defaultCamera: ID });
  return new BrawlCamera(scene, ID, opts);
};
const ALLEY = { minX: -6, maxX: 6, minZ: -13, maxZ: 13 };
const WALLS: CameraBlocker[] = [
  { x: -6.5, z: 0, hw: 0.5, hd: 13, h: 5 },
  { x: 6.5, z: 0, hw: 0.5, hd: 13, h: 5 },
];

/** Run the camera `secs` at 60 fps on a static scene. */
function settle(cam: BrawlCamera, player: Vec3, crowd: Vec3[], blockers: CameraBlocker[] = WALLS, secs = 4): void {
  for (let i = 0; i < secs * 60; i++) cam.update(player, crowd, 1 / 60, ALLEY, blockers);
}

/** Share of the screen height a 1.8 m figure standing at `at` covers. */
function share(cam: BrawlCamera, at: Vec3, W: number, H: number): number {
  const top = cam.project([at[0], 1.8, at[2]], W, H), feet = cam.project([at[0], 0, at[2]], W, H);
  if (!top || !feet) return 0;
  return (feet[1] - top[1]) / H;
}

describe("BrawlCamera spotlight (phase 5): counters keep both fighters in frame", () => {
  for (const [W, H] of [[844, 390], [932, 430]] as const) {
    it(`a perfect counter knocks the opponent 2 m away: both stay on screen, the view turns side-on (${W}x${H})`, () => {
      const cam = mk({ mode: "cinematic" });
      cam.aspect = W / H;
      const P: Vec3 = [0, 0, 0];
      let E: Vec3 = [0, 0, 1.4];
      cam.engage(E);
      settle(cam, P, [E]);
      cam.spotlight(1.3, 0.1);
      // Knockback like MeleeSim's: 6 m/s decaying (the body flies off along +Z).
      let v = 6;
      let worst = 1;
      for (let i = 0; i < 80; i++) {
        E = [E[0], 0, E[2] + (v * 1) / 60];
        v *= Math.exp(-3 / 60);
        cam.engage(E);
        cam.update(P, [], 1 / 60, ALLEY, WALLS);
        if (i < 10) continue; // let it swing
        for (const at of [P, E]) for (const y of [0.1, 1.6]) {
          const c = cam.project([at[0], y, at[2]], W, H);
          expect(c, `frame ${i}`).not.toBeNull();
          const m = Math.min(c![0], W - c![0], c![1], H - c![1]);
          worst = Math.min(worst, m / W);
        }
      }
      expect(worst).toBeGreaterThan(0);
      expect(E[2]).toBeGreaterThan(3.3);
      // Side-on: the view direction is roughly perpendicular to the player -> opponent line.
      const look = cam.lookAt, eye = cam.position;
      const vx = look[0] - eye[0], vz = look[2] - eye[2];
      const cos = Math.abs(vz) / (Math.hypot(vx, vz) || 1);
      expect(cos).toBeLessThan(0.55);
      // Both stay left of the touch buttons (right ~38 %).
      for (const at of [P, E]) expect(cam.project([at[0], 0.9, at[2]], W, H)![0]).toBeLessThan(W * 0.66);
    });
  }

});

describe("BrawlCamera clearance (phase 5)", () => {
  it("the lens is never parked inside the crowd or hugging a pillar during a counter spotlight", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 932 / 430;
    const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
    // A Tollman standing exactly where the nearer side-on eye would go, a pillar on the other side.
    const crowd: Vec3[] = [E, [3.2, 0, 0.9]];
    const pillar: CameraBlocker = { x: -3.4, z: 0.7, hw: 0.55, hd: 0.55, h: 6 };
    cam.engage(E);
    settle(cam, P, crowd, [...WALLS, pillar], 2);
    cam.spotlight(1.4);
    for (let i = 0; i < 80; i++) cam.update(P, crowd, 1 / 60, ALLEY, [...WALLS, pillar]);
    const eye = cam.position;
    expect(Math.hypot(eye[0] - 3.2, eye[2] - 0.9)).toBeGreaterThan(0.85);
    const dx = Math.max(Math.abs(eye[0] - pillar.x) - pillar.hw, 0), dz = Math.max(Math.abs(eye[2] - pillar.z) - pillar.hd, 0);
    expect(Math.hypot(dx, dz)).toBeGreaterThan(0.6);
    for (const at of [P, E]) expect(cam.project([at[0], 1.0, at[2]], 932, 430)).not.toBeNull();
  });
});

describe("BrawlCamera cinematic framing", () => {
  for (const [W, H] of [[844, 390], [932, 430], [956, 440]] as const) {
    it(`one-on-one at ${W}x${H}: the player fills 40-50 % of the screen height, the opponent 30 %+, both on screen, left of the controls`, () => {
      const cam = mk({ mode: "cinematic" });
      cam.aspect = W / H;
      const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
      cam.engage(E);
      settle(cam, P, [E]);
      const sp = share(cam, P, W, H), se = share(cam, E, W, H);
      expect(sp).toBeGreaterThanOrEqual(0.4);
      expect(sp).toBeLessThanOrEqual(0.5);
      expect(se).toBeGreaterThanOrEqual(0.3);
      for (const at of [P, E]) {
        const c = cam.project([at[0], 0.9, at[2]], W, H)!;
        expect(c[0]).toBeGreaterThan(W * 0.08);
        // The touch buttons take the right ~38 % of a landscape phone: the fighters stay left of it.
        expect(c[0]).toBeLessThan(W * 0.62);
        expect(c[1]).toBeGreaterThan(0);
        expect(c[1]).toBeLessThan(H);
      }
      // Low: the eye is at most a little above head height.
      expect(cam.position[1]).toBeLessThan(2.4);
    });
  }

  it("a fight across the alley next to a wall: the eye stays inside the walls and the view is clear", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 932 / 430;
    // Player with his back to the east wall, opponent toward the middle: the "behind the shoulder"
    // spot is inside the wall, so the camera must swing round.
    const P: Vec3 = [5.2, 0, 0], E: Vec3 = [3.6, 0, 0];
    cam.engage(E);
    for (let i = 0; i < 240; i++) {
      cam.update(P, [E], 1 / 60, ALLEY, WALLS);
      expect(cam.position[0]).toBeLessThan(ALLEY.maxX);
      expect(cam.position[0]).toBeGreaterThan(ALLEY.minX);
    }
    expect(share(cam, P, 932, 430)).toBeGreaterThan(0.3);
  });

  it("a pillar between the default spot and the fight: the camera picks another angle", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 2.1;
    const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
    const pillar: CameraBlocker = { x: 0, z: -2.6, hw: 1.4, hd: 0.5, h: 6 };
    cam.engage(E);
    settle(cam, P, [E], [...WALLS, pillar]);
    const eye = cam.position;
    // Not inside the pillar and not behind it.
    const inside = Math.abs(eye[0] - pillar.x) < pillar.hw && Math.abs(eye[2] - pillar.z) < pillar.hd;
    expect(inside).toBe(false);
    expect(eye[2] > pillar.z + pillar.hd || Math.abs(eye[0]) > pillar.hw).toBe(true);
  });

  it("more attackers close in: it pulls back so they fit", () => {
    const one = mk({ mode: "cinematic" }), group = mk({ mode: "cinematic" });
    one.aspect = group.aspect = 2.1;
    const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
    one.engage(E); group.engage(E);
    settle(one, P, [E]);
    const crowd: Vec3[] = [E, [2.6, 0, 1.2], [-2.8, 0, 0.6], [1.5, 0, 3.2]];
    settle(group, P, crowd);
    const d1 = Math.hypot(one.position[0], one.position[2]), d2 = Math.hypot(group.position[0], group.position[2]);
    expect(d2).toBeGreaterThan(d1 + 0.5);
  });

  it("push-in on a counter moves the camera in, then back", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 2.1;
    const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
    cam.engage(E);
    settle(cam, P, [E]);
    const d0 = Math.hypot(cam.position[0] - P[0], cam.position[2] - P[2]);
    cam.pushIn(0.35, 0.7);
    let dmin = d0;
    for (let i = 0; i < 30; i++) { cam.update(P, [E], 1 / 60, ALLEY, WALLS); dmin = Math.min(dmin, Math.hypot(cam.position[0], cam.position[2])); }
    expect(dmin).toBeLessThan(d0 * 0.85);
    settle(cam, P, [E], WALLS, 3);
    expect(Math.hypot(cam.position[0], cam.position[2])).toBeCloseTo(d0, 1);
  });

  it("shake is trauma-squared and small: a light hit barely moves the eye", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 2.1;
    const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
    cam.engage(E);
    settle(cam, P, [E]);
    cam.shake.add(0.1);
    const o = cam.shake.update(1 / 60);
    expect(Math.hypot(...o)).toBeLessThan(0.002);
  });

  it("a scripted shot eases from one key to the other, holds, then hands back to the framing", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 2.1;
    cam.playShot({ from: { eye: [0, 0.4, 1], target: [0, 0.3, 0], fov: 0.5 }, to: { eye: [0, 1.0, 4], target: [0, 1.1, 0], fov: 0.55 }, dur: 1, hold: 0.8 });
    cam.update([0, 0, 0], [], 1 / 60, ALLEY, WALLS);
    expect(cam.position[2]).toBeLessThan(1.2);
    for (let i = 0; i < 60; i++) cam.update([0, 0, 0], [], 1 / 60, ALLEY, WALLS);
    expect(cam.position[2]).toBeCloseTo(4, 1);
    expect(cam.shotPlaying).toBe(true);
    for (let i = 0; i < 60; i++) cam.update([0, 0, 0], [], 1 / 60, ALLEY, WALLS);
    expect(cam.shotPlaying).toBe(false);
  });

  it("off-screen threats get an edge chevron pointing their way; on-screen ones do not", () => {
    const cam = mk({ mode: "cinematic" });
    cam.aspect = 932 / 430;
    const P: Vec3 = [0, 0, 0], E: Vec3 = [0, 0, 1.6];
    cam.engage(E);
    settle(cam, P, [E]);
    expect(cam.offscreen([E[0], 1, E[2]], 932, 430)).toBeNull();
    // Behind the camera.
    const eye = cam.position;
    const behind: Vec3 = [eye[0] + (eye[0] - P[0]) * 2, 1, eye[2] + (eye[2] - P[2]) * 2];
    const c = cam.offscreen(behind, 932, 430)!;
    expect(c).not.toBeNull();
    expect(c.y).toBeGreaterThan(430 / 2); // behind = bottom edge
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.x).toBeLessThanOrEqual(932);
  });

  it("classic (the default) keeps its old numbers", () => {
    const cam = mk();
    expect(cam.mode).toBe("classic");
    expect(cam.distance).toBe(6.2);
    expect(cam.pitch).toBe(-0.42);
    expect(cam.fov).toBe(BASE_FOV);
    expect(cam.shake.maxOffset).toBe(0.22);
  });
});

describe("BrawlCamera frameClear (feel pass, opt-in)", () => {
  const W = 932, H = 430;
  const onScreen = (cam: BrawlCamera, p: Vec3): boolean => {
    const c = cam.project(p, W, H);
    return !!c && c[0] > 0 && c[0] < W && c[1] > 0 && c[1] < H;
  };

  it("a fight along a wall: the wall becomes the backdrop, not a face filling the side of the frame", () => {
    const P: Vec3 = [-5.4, 0, -8.5], E: Vec3 = [-5.3, 0, -6.9];
    const settled = (frameClear: boolean) => {
      const cam = mk({ mode: "cinematic", frameClear });
      cam.aspect = W / H;
      cam.engage(E);
      settle(cam, P, [E]);
      return cam;
    };
    const before = settled(false), after = settled(true);
    expect(before.clutter(before.position, before.lookAt, WALLS)).toBeGreaterThan(0.3);
    expect(after.clutter(after.position, after.lookAt, WALLS)).toBeLessThanOrEqual(0.18);
    for (const at of [P, E]) expect(onScreen(after, [at[0], 1.0, at[2]])).toBe(true);
  });

  it("clutter: an eye hugging a long wall, looking along it, sees mostly wall; the middle of the alley does not", () => {
    const cam = mk({ mode: "cinematic", frameClear: true });
    cam.aspect = W / H;
    const hug = cam.clutter([-5.7, 1.3, -4], [-4.2, 1.2, 0], WALLS);
    const mid = cam.clutter([0, 1.3, -4], [0, 1.2, 0], WALLS);
    expect(hug).toBeGreaterThan(0.25);
    expect(mid).toBe(0);
  });

  it("a fight beside a parked bus: the settled view keeps the bus side out of the foreground (phase 5 does not)", () => {
    const bus: CameraBlocker = { x: 4.75, z: 4.5, hw: 1.05, hd: 2.7, h: 2.5 };
    // The player has his back to the bus, the Tollman toward the middle of the lane.
    const P: Vec3 = [3.2, 0, 4.5], E: Vec3 = [1.6, 0, 4.5];
    const run = (frameClear: boolean) => {
      const cam = mk({ mode: "cinematic", frameClear });
      cam.aspect = W / H;
      cam.engage(E);
      settle(cam, P, [E], [...WALLS, bus], 4);
      return { clutter: cam.clutter(cam.position, cam.lookAt, [...WALLS, bus]), cam };
    };
    const before = run(false), after = run(true);
    expect(before.clutter).toBeGreaterThan(0.25);
    expect(after.clutter).toBeLessThanOrEqual(0.18);
    for (const at of [P, E]) expect(onScreen(after.cam, [at[0], 1.0, at[2]])).toBe(true);
  });

  it("chase: a runner 7 m ahead of the player stays on screen and is not hidden behind the player", () => {
    const cam = mk({ mode: "cinematic", frameClear: true });
    cam.aspect = W / H;
    const P: Vec3 = [0, 0, -2];
    let R: Vec3 = [0, 0, 3];
    for (let i = 0; i < 240; i++) {
      R = [R[0], 0, Math.min(9, R[2] + 2 / 60)];
      const p: Vec3 = [P[0], 0, P[2] + i / 120];
      cam.engage(null);
      cam.chase(R);
      cam.update(p, [], 1 / 60, ALLEY, WALLS);
    }
    const p: Vec3 = [0, 0, 0];
    const rc = cam.project([R[0], 1.0, R[2]], W, H)!, pc = cam.project([p[0], 1.0, p[2]], W, H)!;
    expect(onScreen(cam, [R[0], 1.0, R[2]])).toBe(true);
    expect(onScreen(cam, [p[0], 1.0, p[2]])).toBe(true);
    expect(Math.abs(rc[0] - pc[0])).toBeGreaterThan(W * 0.08);
  });

  it("a cut spotlight is side-on on its first frame and pushes in closer than the swinging one, both fighters kept in frame", () => {
    const P: Vec3 = [0, 0, 0];
    const run = (cut: boolean) => {
      const cam = mk({ mode: "cinematic", frameClear: true });
      cam.aspect = W / H;
      let E: Vec3 = [0, 0, 1.4];
      cam.engage(E);
      settle(cam, P, [E]);
      cam.spotlight(1.4, cut ? 0.3 : 0.12, cut ? { cut: true, fovPunch: 0.12, low: 0.06 } : {});
      cam.update(P, [E], 1 / 60, ALLEY, WALLS);
      const eye0 = cam.position, look0 = cam.lookAt;
      const cos0 = Math.abs(look0[2] - eye0[2]) / (Math.hypot(look0[0] - eye0[0], look0[2] - eye0[2]) || 1);
      let v = 6, dmin = Infinity, inFrame = true;
      for (let i = 0; i < 70; i++) {
        E = [0, 0, E[2] + v / 60];
        v *= Math.exp(-3 / 60);
        cam.engage(E);
        cam.update(P, [], 1 / 60, ALLEY, WALLS);
        dmin = Math.min(dmin, Math.hypot(cam.position[0] - cam.lookAt[0], cam.position[2] - cam.lookAt[2]));
        if (i > 3) for (const at of [P, E]) inFrame = inFrame && onScreen(cam, [at[0], 1.0, at[2]]);
      }
      return { cos0, dmin, inFrame };
    };
    const swing = run(false), cut = run(true);
    expect(cut.cos0).toBeLessThan(0.4);
    expect(swing.cos0).toBeGreaterThan(cut.cos0);
    expect(cut.inFrame).toBe(true);
    expect(cut.dmin).toBeLessThan(swing.dmin);
  });

  it("a finisher cut toward the wall it slams into picks the clear side instead", () => {
    const cam = mk({ mode: "cinematic", frameClear: true });
    cam.aspect = W / H;
    const P: Vec3 = [-4.6, 0, 0], E: Vec3 = [-5.4, 0, 0];
    cam.engage(E);
    settle(cam, P, [E], WALLS, 2);
    // sideYaw = -PI/2 puts the eye at -x: inside the west wall.
    cam.finisherCut([-5.0, 0, 0], -Math.PI / 2, 1.0, { auto: true, distance: 2.9, pitch: 0.02 });
    for (let i = 0; i < 30; i++) cam.update(P, [E], 1 / 60, ALLEY, WALLS);
    expect(cam.position[0]).toBeGreaterThan(-5.6);
    for (const at of [P, E]) expect(onScreen(cam, [at[0], 1.0, at[2]])).toBe(true);
  });
});
