/**
 * Phase-4 presentation kit: impact plan, world pause, shiver, pooled impact particles, the stance
 * layer's clock, bystanders, spring chains, outfit painting + silhouette metrics, the night-market
 * kit's wet reflections. All opt-in modules; these are their contracts.
 */
import { describe, expect, it } from "vitest";
import { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";
import { HIT_STOP_CAP, HitPause, ImpactFx, RING_SEGMENTS, SCORCH_SPOKES, Shiver, impactPlan } from "./impact.js";
import { StanceLayer } from "./stance.js";
import { Bystanders } from "./bystanders.js";
import { SpringChain, quatYTo } from "../characters/spring-chain.js";
import { paintRegions, silhouetteMetrics } from "../characters/outfit.js";
import { skinSkeleton } from "../characters/proportions.js";
import { StageKit, WetReflections, bakeGeometry, marketStall, bulbString, puddle } from "../scenes/night-market.js";
import { cubeMesh } from "../runtime/live/webgpu/primitives.js";

const mkScene = () => new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });

describe("impactPlan", () => {
  it("heavier blows sell more: trauma, sparks and shiver grow with weight; lights stay small", () => {
    const light = impactPlan({ weight: 0.18, simHitStop: 0.05 });
    const heavy = impactPlan({ weight: 0.5, heavy: true, simHitStop: 0.12, knockdown: true });
    expect(light.trauma).toBeCloseTo(0.1, 5);
    expect(heavy.trauma).toBeGreaterThanOrEqual(0.25);
    expect(heavy.sparks).toBeGreaterThan(light.sparks);
    expect(heavy.shiver.amp).toBeGreaterThan(light.shiver.amp);
    expect(light.fovPunch).toBe(0);
    expect(heavy.fovPunch).toBeGreaterThan(0.05);
    expect(light.worldPause).toBe(0);
    expect(heavy.chroma).toBeGreaterThan(0);
    expect(light.chroma).toBe(0);
  });

  it("one-on-one moments stop longer, never past the 250 ms cap; crowd hits add no pause", () => {
    const perfect = impactPlan({ weight: 0.6, counter: "perfect", simHitStop: 0.14 });
    expect(perfect.worldPause).toBeGreaterThan(0.05);
    expect(perfect.worldPause + 0.14).toBeLessThanOrEqual(HIT_STOP_CAP + 1e-9);
    const last = impactPlan({ weight: 0.5, lastEnemy: true, simHitStop: 0.2 });
    expect(last.worldPause + 0.2).toBeLessThanOrEqual(HIT_STOP_CAP + 1e-9);
    expect(last.slowmo).toEqual({ scale: 0.25, dur: 0.35 });
    expect(last.pushIn).not.toBeNull();
    const crowd = impactPlan({ weight: 0.3, crowdNear: 4, simHitStop: 0.06 });
    expect(crowd.worldPause).toBe(0);
    expect(crowd.trauma).toBeLessThan(impactPlan({ weight: 0.3, simHitStop: 0.06 }).trauma);
  });

  it("face hits throw spray, body hits do not; finishers and wall slams throw dust and debris and a ring", () => {
    expect(impactPlan({ weight: 0.3, aim: "head" }).spray).toBeGreaterThan(0);
    expect(impactPlan({ weight: 0.3, aim: "body" }).spray).toBe(0);
    const f = impactPlan({ weight: 0.85, finisher: true, simHitStop: 0.16 });
    expect(f.dust).toBeGreaterThan(0);
    expect(f.debris).toBeGreaterThan(0);
    expect(f.ring).toBe(true);
    expect(f.trauma).toBeCloseTo(0.45, 5);
    expect(f.haptic).toBe("heavy");
  });
});

describe("HitPause and Shiver", () => {
  it("HitPause eats real time until it is spent, capped", () => {
    const h = new HitPause();
    h.trigger(0.04);
    expect(h.scale(1 / 60)).toBe(0);
    expect(h.scale(1 / 60)).toBe(0);
    const rest = h.scale(1 / 60);
    expect(rest).toBeGreaterThan(0);
    expect(rest).toBeLessThan(1 / 60);
    expect(h.scale(1 / 60)).toBeCloseTo(1 / 60, 9);
    h.trigger(5);
    let frozen = 0;
    while (h.active) frozen += 1 / 120 - h.scale(1 / 120);
    expect(frozen).toBeLessThanOrEqual(HIT_STOP_CAP + 1e-6);
  });

  it("Shiver vibrates along the blow and decays to zero by its end", () => {
    const s = new Shiver();
    s.start(0.02, 0.1, 1, 0);
    let peak = 0, last: [number, number] = [0, 0];
    for (let i = 0; i < 6; i++) { last = s.update(1 / 120); peak = Math.max(peak, Math.abs(last[0])); }
    expect(peak).toBeGreaterThan(0.005);
    expect(peak).toBeLessThanOrEqual(0.02 * 1.1);
    for (let i = 0; i < 30; i++) last = s.update(1 / 120);
    expect(last).toEqual([0, 0]);
    expect(s.active).toBe(false);
  });
});

describe("ImpactFx shockwave + scorch (phase 5)", () => {
  it("the slam ring is a ring of lit dust segments that races out along the floor and thins away (not a disc)", () => {
    const scene = mkScene();
    const fx = new ImpactFx(scene, {}, 3);
    fx.burst("ring", [2, 0.02, 1], [0, 1, 0], 1, 1);
    expect(fx.live("ring").length).toBe(RING_SEGMENTS);
    fx.update(0.1);
    const segs = fx.live("ring");
    const r = segs.map((q) => Math.hypot(q.p[0] - 2, q.p[2] - 1));
    // All at about the same radius (a ring), already well out from the centre, all on the floor.
    expect(Math.min(...r)).toBeGreaterThan(0.35);
    expect(Math.max(...r) - Math.min(...r)).toBeLessThan(0.25);
    for (const q of segs) expect(q.p[1]).toBeLessThan(0.06);
    // Lit (it takes the lamps) and flat: a box squashed to a few centimetres.
    const m = scene.get("fx_ring_0" as EntityId)!.components[Tag.Mesh]!;
    expect(m.material.kind).toBe("pbr");
    const sc = scene.get("fx_ring_0" as EntityId)!.components[Tag.Transform]!.scale;
    expect(sc[1]).toBeLessThan(0.05);
    for (let i = 0; i < 40; i++) fx.update(1 / 60);
    expect(fx.live("ring").length).toBe(0);
  });

  it("the scorch decal is a dark crack star that lies on the floor and lingers for seconds", () => {
    const scene = mkScene();
    const fx = new ImpactFx(scene, {}, 3);
    fx.burst("scorch", [0, 0.5, 0], [0, 1, 0], 1, 1);
    expect(fx.live("scorch").length).toBe(SCORCH_SPOKES);
    for (let i = 0; i < 120; i++) fx.update(1 / 60);
    expect(fx.live("scorch").length).toBe(SCORCH_SPOKES);
    const t = scene.get("fx_scorch_0" as EntityId)!.components[Tag.Transform]!;
    expect(t.position[1]).toBeLessThan(0.02);
    expect(t.scale[1]).toBeLessThan(0.01);
    expect(impactPlan({ weight: 0.8, wall: true }).scorch).toBe(true);
    expect(impactPlan({ weight: 0.8, heavy: true }).scorch).toBe(false);
  });
});

describe("night-market kit (phase 5 additions)", () => {
  it("a detailed stall adds a cloth skirt, hanging goods and a basin; the default stall is unchanged", () => {
    const kit = new StageKit(mkScene(), "t");
    const plain = marketStall(kit, [0, 0, 0], { goods: "pepper" });
    const rich = marketStall(kit, [5, 0, 0], { goods: "pepper", detail: true });
    // The phase-4 stall: table + cloth, 5x2 heaps, 2 crates, 4 poles, 3 tarp pieces, bulb + wire.
    expect(plain.length).toBe(2 + 10 + 2 + 4 + 3 + 2);
    expect(rich.length).toBeGreaterThan(plain.length + 15);
  });
});

describe("ImpactFx", () => {
  it("bursts are pooled (no growth), deterministic per seed, and die out", () => {
    const run = (seed: number) => {
      const fx = new ImpactFx(null, { spark: 8 }, seed);
      fx.burst("spark", [0, 1.5, 0], [1, 0, 0], 20, 0.8);
      fx.update(1 / 60);
      return fx;
    };
    const a = run(5), b = run(5);
    expect(a.live("spark")).toEqual(b.live("spark"));
    expect(a.live("spark").length).toBe(8);
    expect(a.stats().spawned).toBe(20);
    for (let i = 0; i < 120; i++) a.update(1 / 60);
    expect(a.stats().alive).toBe(0);
  });

  it("sparks fly along the blow; dust rises; particles are scene entities that hide when idle", () => {
    const scene = mkScene();
    const fx = new ImpactFx(scene, { spark: 6, dust: 4 }, 2);
    fx.burst("spark", [0, 1.5, 0], [0, 0, 1], 6, 1);
    fx.burst("dust", [0, 0.1, 0], [0, 1, 0], 4, 1);
    fx.update(1 / 30);
    const sparks = fx.live("spark");
    expect(sparks.filter((p) => p.p[2] > 0).length).toBeGreaterThanOrEqual(5);
    const id = "fx_spark_0" as EntityId;
    expect(scene.get(id)?.components[Tag.Mesh]?.visible).toBe(true);
    for (let i = 0; i < 60; i++) fx.update(1 / 30);
    expect(scene.get(id)?.components[Tag.Mesh]?.visible).toBe(false);
  });
});

describe("StanceLayer", () => {
  it("held poses: with a step rate the layer's motion only changes on steps", () => {
    const s = new StanceLayer({ bob: { period: 1.5, amp: 0.03 }, stepRate: 12 });
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) { s.update(1 / 60); seen.add(Math.round(s.offsets().bob * 1e6)); }
    // 60 frames at 60 fps = 1 s = 12 steps -> at most ~13 distinct values.
    expect(seen.size).toBeLessThanOrEqual(13);
    const smooth = new StanceLayer({ bob: { period: 1.5, amp: 0.03 } });
    const seen2 = new Set<number>();
    for (let i = 0; i < 60; i++) { smooth.update(1 / 60); seen2.add(Math.round(smooth.offsets().bob * 1e6)); }
    expect(seen2.size).toBeGreaterThan(40);
  });

  it("breath cycles on its period; fidgets come every [min, max] seconds and last under a second", () => {
    const s = new StanceLayer({ breath: { period: 3, amp: 0.05 }, fidget: { every: [4, 8], kind: "neckRoll" } }, "ngozi");
    let starts = 0, was = false, maxB = 0;
    for (let i = 0; i < 60 * 30; i++) {
      s.update(1 / 60);
      maxB = Math.max(maxB, s.offsets().breath);
      if (s.fidgeting && !was) starts++;
      was = s.fidgeting;
    }
    expect(maxB).toBeCloseTo(0.05, 2);
    expect(starts).toBeGreaterThanOrEqual(30 / 8 - 1);
    expect(starts).toBeLessThanOrEqual(30 / 4 + 1);
  });
});

describe("Bystanders", () => {
  it("face the fight, flinch back from a heavy hit nearby, cheer on a knock-out", () => {
    const scene = mkScene();
    const b = new Bystanders(scene, [{ x: 5, z: 0 }, { x: -5, z: 0 }, { x: 0, z: 12 }], { seed: 1, phones: 0 });
    for (let i = 0; i < 120; i++) b.update(1 / 60, [0, 0, 0]);
    const p0 = b.people[0]!;
    expect(Math.abs(p0.yaw - Math.atan2(-5, 0))).toBeLessThan(0.05);
    b.react([4, 0, 0], "heavy");
    for (let i = 0; i < 10; i++) b.update(1 / 60, [0, 0, 0]);
    expect(p0.mood).toBe("flinch");
    expect(p0.back).toBeGreaterThan(0.1);
    expect(b.people[2]!.mood).toBe("watch"); // 12 m away: did not flinch
    for (let i = 0; i < 120; i++) b.update(1 / 60, [0, 0, 0]);
    b.react([0, 0, 0], "ko");
    expect(b.people.some((p) => p.mood === "cheer")).toBe(true);
    b.dispose();
    expect(scene.get("bys_0_0" as EntityId)).toBeUndefined();
  });
});

describe("SpringChain", () => {
  it("hangs at its rest length and swings behind a moving anchor (follow-through)", () => {
    const c = new SpringChain({ segments: 4, length: 0.1 }, [0, 1, 0]);
    for (let i = 0; i < 240; i++) c.step(1 / 60, [0, 1, 0]);
    const tip = c.pos[4]!;
    expect(tip[1]).toBeCloseTo(0.6, 1);
    for (let i = 0; i < 6; i++) c.step(1 / 60, [0.05 * (i + 1), 1, 0]);
    expect(c.pos[4]![0]).toBeLessThan(0.3);
    for (let i = 1; i <= 4; i++) expect(Math.hypot(...c.pos[i]!.map((v, k) => v - c.pos[i - 1]![k]!))).toBeCloseTo(0.1, 2);
    const q = quatYTo([1, 0, 0]);
    // +Y rotated by q points along +X.
    const [x, y, z, w] = q;
    const vy = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
    expect(vy[0]).toBeCloseTo(1, 5);
  });
});

/** IBM of a joint at p with no rotation. */
const ibm = (p: [number, number, number]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1];
const NODES = [
  { name: "Armature", children: [1] }, { name: "Hips", children: [2, 8, 9] }, { name: "Spine", children: [3] }, { name: "Chest", children: [4, 6, 7] },
  { name: "Neck", children: [5] }, { name: "Head" }, { name: "LeftArm" }, { name: "RightArm" }, { name: "LeftUpLeg" }, { name: "RightUpLeg" },
];
const POS: Array<[number, number, number]> = [[0, 1, 0], [0, 1.2, 0], [0, 1.4, 0], [0, 1.6, 0], [0, 1.7, 0], [0.2, 1.5, 0], [-0.2, 1.5, 0], [0.1, 0.95, 0], [-0.1, 0.95, 0]];
const LOADED = { parsed: { root: { nodes: NODES } }, skins: [{ joints: [1, 2, 3, 4, 5, 6, 7, 8, 9], inverseBindMatrices: new Float32Array(POS.flatMap(ibm)) }] } as unknown as Parameters<typeof skinSkeleton>[0];

describe("outfit painting + silhouette metrics", () => {
  const body = () => {
    // Vertices: two thigh points (joints 7, 8), a chest point (2), a head-top point (4), feet at 0.
    const pts: Array<{ p: [number, number, number]; j: number }> = [
      { p: [0.1, 0.0, 0], j: 7 }, { p: [-0.1, 0.0, 0], j: 8 },
      { p: [0.12, 0.7, 0], j: 7 }, { p: [-0.12, 0.7, 0], j: 8 },
      { p: [0.13, 0.95, 0], j: 0 }, { p: [-0.13, 0.95, 0], j: 0 },
      { p: [0.25, 1.4, 0], j: 2 }, { p: [-0.25, 1.4, 0], j: 2 },
      { p: [0.08, 1.75, 0], j: 4 }, { p: [-0.08, 1.75, 0], j: 4 }, { p: [0, 1.8, 0], j: 4 },
    ];
    const n = pts.length;
    const vertices = new Float32Array(n * 6), joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4), colors = new Float32Array(n * 4).fill(0.5);
    pts.forEach((v, i) => { vertices.set([...v.p, 1, 0, 0], i * 6); joints[i * 4] = v.j; weights[i * 4] = 1; });
    return { vertices, joints, weights, colors, vertexCount: n };
  };

  it("paints by bone, by height band and by side, and only the colour asked for with `from`", () => {
    const sk = skinSkeleton(LOADED);
    const m = body();
    const n = paintRegions(m, sk, [
      { bones: ["leftUpperLeg", "rightUpperLeg"], color: [1, 0, 0], band: [0.3, 0.6] },
      { bones: ["head"], color: [0, 0, 1], side: "left" },
      { color: [0, 1, 0], from: [0.9, 0.9, 0.9] }, // matches nothing
    ]);
    expect(n).toBe(2 + 2);
    const col = (i: number) => Array.from(m.colors.slice(i * 4, i * 4 + 3));
    expect(col(2)).toEqual([1, 0, 0]);
    expect(col(0)).toEqual([0.5, 0.5, 0.5]); // the feet are below the band
    const heads = [8, 9].map(col);
    expect(heads.filter((c) => c[2] === 1).length).toBe(1);
  });

  it("measures shoulder / hip width and their ratio along the body frame", () => {
    const sk = skinSkeleton(LOADED);
    const m = silhouetteMetrics(body(), sk);
    expect(m.height).toBeCloseTo(1.8, 5);
    expect(m.shoulderWidth).toBeGreaterThan(0);
    expect(m.hipWidth).toBeGreaterThan(0);
    expect(m.shoulderHip).toBeCloseTo(m.shoulderWidth / m.hipWidth, 6);
  });
});

describe("night-market kit", () => {
  it("StageKit tracks and clears everything it made; a stall is a few dozen primitives", () => {
    const scene = mkScene();
    const kit = new StageKit(scene, "k");
    const ids = marketStall(kit, [0, 0, 0], { goods: "pepper", yaw: 0.5 });
    bulbString(kit, [-3, 3, 0], [3, 3, 0], 6);
    kit.light([0, 3, 0], [1, 0.6, 0.3], 8, 10);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.length).toBeLessThan(40);
    expect(kit.lights).toBe(1);
    kit.clear();
    expect(scene.get(ids[0]!)).toBeUndefined();
    expect(kit.ids.length).toBe(0);
  });

  it("wet reflections stretch from under the light toward the camera, longer when the view is grazing", () => {
    const scene = mkScene();
    const kit = new StageKit(scene, "w");
    const wet = new WetReflections(kit, [{ at: [0, 4, 0], color: [1, 0.3, 0.8] }]);
    const far = (cam: Vec3) => {
      wet.update(cam);
      const last = scene.get(kit.ids[2]!)!.components[Tag.Transform]!;
      return { z: last.position[2], len: last.scale[2] };
    };
    const high = far([0, 6, 8]), low = far([0, 1.2, 8]);
    expect(high.z).toBeGreaterThan(0);
    expect(low.z).toBeGreaterThan(high.z);
  });
});

describe("StageKit.bake (static batching)", () => {
  /** Sign of (e1 x e2) . vertex normal for every triangle: the winding convention. */
  const windings = (v: ArrayLike<number>, idx: ArrayLike<number>, stride: number) => {
    const out = new Set<number>();
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t]! * stride, b = idx[t + 1]! * stride, c = idx[t + 2]! * stride;
      const e1 = [v[b]! - v[a]!, v[b + 1]! - v[a + 1]!, v[b + 2]! - v[a + 2]!], e2 = [v[c]! - v[a]!, v[c + 1]! - v[a + 1]!, v[c + 2]! - v[a + 2]!];
      const cr = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      const d = cr[0]! * v[a + 3]! + cr[1]! * v[a + 4]! + cr[2]! * v[a + 5]!;
      if (Math.abs(d) > 1e-9) out.add(Math.sign(d));
    }
    return out;
  };

  it("baked boxes, cylinders and spheres wind like the engine's own primitives (front faces out)", () => {
    const cube = cubeMesh();
    const engine = windings(cube.vertices, cube.indices, 8);
    expect(engine.size).toBe(1);
    for (const shape of ["box", "cylinder", "sphere"] as const) {
      const g = bakeGeometry(shape);
      expect(windings(g.v, g.i, 6), shape).toEqual(engine);
    }
  });

  it("merges the matte static pieces into one entity, keeps glossy / glowing ones, and clears everything", () => {
    const scene = mkScene();
    const kit = new StageKit(scene, "b");
    marketStall(kit, [0, 0, 0], { goods: "produce" });
    const pud = puddle(kit, [2, 0, 0], 1, 1);
    const before = kit.ids.length;
    const uploads: string[] = [], released: string[] = [];
    const r = kit.bake({ uploadMesh: (n) => { uploads.push(n); }, releaseMesh: (n) => { released.push(n); } });
    expect(r.merged).toBeGreaterThan(10);
    expect(kit.ids.length).toBe(before - r.merged + 2);
    expect(scene.get(pud)).toBeDefined(); // glossy: kept
    expect(uploads.length).toBe(2); // the matte mesh and the glow mesh (the stall's bulb)
    expect(r.triangles).toBeLessThan(r.merged * 130);
    kit.clear();
    expect(released).toEqual(uploads);
    expect(scene.get(pud)).toBeUndefined();
  });
});
