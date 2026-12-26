import { describe, expect, it } from "vitest";
import { Scene } from "../../scene/scene.js";
import type { EntityId } from "../../scene/types.js";
import { FramePacer, FrameTimeWindow, QualityController, QualityGovernor, initialTier, lowerTier, sceneSignature, type DeviceSignals } from "./mobile.js";

const signals = (over: Partial<DeviceSignals> = {}): DeviceSignals => ({
  devicePixelRatio: 3, screenLong: 956, screenShort: 440, hardwareConcurrency: 6, deviceMemoryGB: null, jsHeapReadable: false,
  adapter: { vendor: "apple", architecture: "", device: "", description: "", isFallbackAdapter: false, maxBufferSize: null },
  ...over,
});

describe("FrameTimeWindow", () => {
  it("reports fps, median, p95 over the last 3 s and long frames over 10 s", () => {
    const w = new FrameTimeWindow(4096);
    let t = 0;
    // 8 s of 60 Hz with a 50 ms hitch every second, then 3 s of clean frames.
    for (let i = 0; i < 480; i++) { const dt = i % 60 === 30 ? 50 : 16.67; t += dt; w.push(t, dt); }
    for (let i = 0; i < 180; i++) { t += 16.67; w.push(t, 16.67); }
    const s = w.stats();
    expect(s.p50).toBeCloseTo(16.67, 2);
    expect(s.p95).toBeCloseTo(16.67, 2);
    expect(s.fps).toBeCloseTo(60, 0);
    // Hitches in the last 10 s: the ones from t > (end - 10 s).
    expect(s.longFrames).toBeGreaterThanOrEqual(6);
    expect(s.longFrames).toBeLessThanOrEqual(8);
    expect(s.rendered).toBe(s.frames);
  });

  it("counts skipped frames separately", () => {
    const w = new FrameTimeWindow();
    for (let i = 1; i <= 120; i++) w.push(i * 16.67, 16.67, i % 4 === 0);
    const s = w.stats();
    expect(s.rendered).toBe(30);
  });
});

describe("quality tiers", () => {
  it("starts high, low on a software adapter, and reuses a measured tier", () => {
    expect(initialTier(signals(), null).tier).toBe("high");
    expect(initialTier(signals({ adapter: { vendor: "Google", architecture: "", device: "", description: "SwiftShader", isFallbackAdapter: false, maxBufferSize: null } }), null).tier).toBe("low");
    expect(initialTier(signals(), "medium")).toEqual({ tier: "medium", reason: "measured last session" });
    expect(lowerTier("high")).toBe("medium");
    expect(lowerTier("high", 2)).toBe("low");
    expect(lowerTier("low")).toBe("low");
  });

  const run = (dt: (i: number) => number, tier: "high" | "medium" | "low" = "high", gpu?: number) => {
    const g = new QualityGovernor();
    let t = 0;
    for (let i = 0; i < 2000; i++) {
      const d = dt(i);
      t += d;
      if (gpu !== undefined) g.gpuSample(gpu);
      const v = g.frame(t, d, tier);
      if (v) return v;
    }
    return null;
  };

  it("keeps the tier when frames hold 60 Hz", () => {
    const v = run(() => 16.67)!;
    expect(v.tier).toBe("high");
    expect(v.reason).toBe("kept up");
  });

  it("drops one tier for a device at 30-45 fps, two when it is far off", () => {
    expect(run((i) => (i % 2 ? 16.67 : 33.3))!.tier).toBe("medium");
    expect(run(() => 33.3)!.tier).toBe("low");
    expect(run(() => 33.3, "medium")!.tier).toBe("low");
  });

  it("uses GPU time when the frame clock hides it, and ignores the warm-up", () => {
    expect(run(() => 16.67, "high", 15.5)!.tier).toBe("medium");
    // Terrible first second (compiles), fine afterwards: no downgrade.
    let first = true;
    const v = run((i) => (i < 30 ? 50 : 16.67));
    first = false;
    expect(first).toBe(false);
    expect(v!.tier).toBe("high");
  });

  it("is not fooled by multi-second boot frames (pipeline compiles)", () => {
    // Four 3.5 s stalls, then a device holding 60 Hz: keep the tier.
    const v = run((i) => (i < 4 ? 3500 : 16.67));
    expect(v!.tier).toBe("high");
    // The same stalls on a device at 30 fps: drop to low on the real frames, not the stalls.
    const slow = run((i) => (i < 4 ? 3500 : 33.3))!;
    expect(slow.tier).toBe("low");
    expect(slow.meanMs).toBeLessThan(40);
  });

  it("drops to low when nearly every frame is a stall (1-2 fps), not only on compiles", () => {
    const v = run(() => 700)!;
    expect(v.tier).toBe("low");
    expect(v.reason).toMatch(/frames over 500 ms/);
  });

  it("decides once", () => {
    const g = new QualityGovernor();
    let t = 0, verdicts = 0;
    for (let i = 0; i < 3000; i++) { t += 40; if (g.frame(t, 40, "high")) verdicts++; }
    expect(verdicts).toBe(1);
  });
});

describe("FramePacer", () => {
  it("renders while continuous, settles, then idles until something changes", () => {
    const p = new FramePacer({ settleFrames: 5, idleRefreshMs: 1000 });
    p.continuous = false;
    let t = 0;
    const tick = (sig?: number) => p.shouldRender((t += 16.67), sig);
    const first = Array.from({ length: 8 }, () => tick(1));
    expect(first.filter(Boolean)).toHaveLength(5);
    expect(p.idle).toBe(true);
    // A changed signature wakes it for another settle window.
    expect(tick(2)).toBe(true);
    for (let i = 0; i < 4; i++) tick(2);
    expect(tick(2)).toBe(false);
    p.invalidate(2);
    expect(tick(2)).toBe(true);
    expect(tick(2)).toBe(true);
    expect(tick(2)).toBe(false);
    // Safety refresh once a second while idle.
    let refreshed = 0;
    for (let i = 0; i < 120; i++) if (tick(2)) refreshed++;
    expect(refreshed).toBe(2);
    p.continuous = true;
    expect(tick(2)).toBe(true);
  });
});

describe("sceneSignature", () => {
  it("changes when anything moves or the camera changes, not otherwise", () => {
    const scene = new Scene({
      schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [
        { id: "a" as EntityId, name: "a", components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null } } },
        { id: "cam1" as EntityId, name: "c", components: { transform: { position: [0, 1, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, camera: { fovY: 1, near: 0.1, far: 50, active: true } } },
        { id: "cam2" as EntityId, name: "c", components: { transform: { position: [0, 1, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, camera: { fovY: 1, near: 0.1, far: 50, active: false } } },
      ],
    });
    scene.activeCamera = "cam1" as EntityId;
    const s0 = sceneSignature(scene);
    expect(sceneSignature(scene)).toBe(s0);
    scene.setLocalTransform("a" as EntityId, [0, 0, 0.001], [0, 0, 0, 1], [1, 1, 1]);
    const s1 = sceneSignature(scene);
    expect(s1).not.toBe(s0);
    scene.activeCamera = "cam2" as EntityId;
    expect(sceneSignature(scene)).not.toBe(s1);
    scene.activeCamera = "cam1" as EntityId;
    expect(sceneSignature(scene)).toBe(s1);
    scene.get("cam1" as EntityId)!.components.camera!.fovY = 1.2;
    expect(sceneSignature(scene)).not.toBe(s1);
    expect(sceneSignature(scene, 1)).not.toBe(sceneSignature(scene, 2));
  });
});

describe("QualityController", () => {
  const sig = () => signals();
  it("takes the setting from the host's own settings and applies changes without storing one", () => {
    const applied: string[] = [];
    let hostSetting: "auto" | "high" | "medium" | "low" = "medium";
    const q = new QualityController({ storageKey: "t", externalSetting: () => hostSetting, apply: (t) => applied.push(t), signals: sig, measure: false });
    expect(q.start()).toBe("medium");
    hostSetting = "low";
    q.select(hostSetting);
    expect(q.tier).toBe("low");
    q.select("auto");
    expect(q.tier).toBe("high");
    expect(applied).toEqual(["medium", "low", "high"]);
  });

  it("a ?quality override holds for the page load", () => {
    const applied: string[] = [];
    const q = new QualityController({ storageKey: "t", urlOverride: "high", externalSetting: () => "low", apply: (t) => applied.push(t), signals: sig });
    expect(q.start()).toBe("high");
    q.select("low");
    expect(q.tier).toBe("high");
    expect(q.measuring).toBe(false);
  });

  it("auto measures once and lowers the tier", () => {
    const applied: string[] = [];
    const q = new QualityController({ storageKey: "t", apply: (t) => applied.push(t), signals: sig });
    q.start();
    expect(q.measuring).toBe(true);
    let t = 0;
    for (let i = 0; i < 400 && q.measuring; i++) { t += 33.3; q.frame(t, 33.3); }
    expect(q.measuring).toBe(false);
    expect(q.tier).toBe("low");
    expect(applied).toEqual(["high", "low"]);
  });
});
