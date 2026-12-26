/**
 * Mobile performance regressions for the live renderer's per-frame path.
 *
 * 1. After warm-up, a frame creates no GPU buffers, bind groups, textures or
 *    pipelines (a fake GPUDevice counts every create* call).
 * 2. The allocation-free replacements give exactly what the code they replaced
 *    gave: pipeline lookup keys, scene light collection, the GI box sort, the
 *    in-place particle patch and the memoized mesh key.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Scene } from "../../../scene/scene.js";
import type { Entity, EntityId } from "../../../scene/types.js";
import { WebGpuLiveRenderer, fastPipelineKey, mergeSortByD } from "./renderer.js";
import { pipelineKeyString, type PipelineKey } from "./pipeline-factory.js";
import { collectSceneLights, collectSceneLightsInto, createFrameLightsScratch } from "./lights.js";
import { FIRE_PRESET, cloneEmitterSpec, patchEmitterSpecInPlace, resolveEmitterSpec, type ParticleEmitterOptions } from "./particle-pass.js";
import { identityLut } from "./stylize.js";

// ─── A fake WebGPU device that counts what gets created ──────────────

type Counts = Record<string, number>;

/** Any property is a callable that returns another fake; `then` stays undefined so fakes are not thenables. */
function fakeObject(extra: Record<string, unknown> = {}): unknown {
  const target = Object.assign(function fake() { /* callable */ }, extra);
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return (t as unknown as Record<string | symbol, unknown>)[prop];
      if (prop === "then") return undefined;
      if (prop === Symbol.toPrimitive) return () => 0;
      const child = () => fakeObject();
      (t as unknown as Record<string | symbol, unknown>)[prop] = child;
      return child;
    },
    apply() {
      return fakeObject();
    },
  });
}

function fakeDevice(counts: Counts): GPUDevice {
  const bump = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };
  const queue = {
    writeBuffer: () => bump("writeBuffer"),
    submit: () => bump("submit"),
    copyExternalImageToTexture: () => undefined,
    writeTexture: () => bump("writeTexture"),
    onSubmittedWorkDone: async () => undefined,
  };
  const encoder = () => fakeObject({
    finish: () => fakeObject(),
    beginRenderPass: () => fakeObject({ end: () => undefined }),
    beginComputePass: () => fakeObject({ end: () => undefined }),
  });
  const texture = (d: GPUTextureDescriptor) => {
    bump("createTexture");
    const size = d.size as { width?: number; height?: number } | number[];
    const w = Array.isArray(size) ? size[0] ?? 1 : size.width ?? 1;
    const h = Array.isArray(size) ? size[1] ?? 1 : size.height ?? 1;
    return fakeObject({ width: w, height: h, createView: () => fakeObject(), destroy: () => undefined, format: d.format });
  };
  const buffer = (d: GPUBufferDescriptor) => {
    bump("createBuffer");
    return fakeObject({
      size: d.size,
      getMappedRange: () => new ArrayBuffer(d.size),
      unmap: () => undefined,
      destroy: () => undefined,
      mapAsync: async () => undefined,
    });
  };
  const device = {
    limits: { maxComputeWorkgroupSizeX: 256, maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 28, maxTextureDimension2D: 8192 },
    features: new Set<string>(),
    queue,
    addEventListener: () => undefined,
    createBuffer: buffer,
    createTexture: texture,
    createBindGroup: () => { bump("createBindGroup"); return fakeObject(); },
    createRenderPipeline: () => { bump("createRenderPipeline"); return fakeObject({ getBindGroupLayout: () => fakeObject() }); },
    createComputePipeline: () => { bump("createComputePipeline"); return fakeObject({ getBindGroupLayout: () => fakeObject() }); },
    createCommandEncoder: () => { bump("createCommandEncoder"); return encoder(); },
    createSampler: () => fakeObject(),
    createShaderModule: () => fakeObject(),
    createBindGroupLayout: () => fakeObject(),
    createPipelineLayout: () => fakeObject(),
    createQuerySet: () => fakeObject(),
  };
  return device as unknown as GPUDevice;
}

function stubWebGpu(counts: Counts): HTMLCanvasElement {
  vi.stubGlobal("GPUBufferUsage", { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 });
  vi.stubGlobal("GPUTextureUsage", { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 });
  vi.stubGlobal("GPUShaderStage", { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal("GPUMapMode", { READ: 1, WRITE: 2 });
  const device = fakeDevice(counts);
  vi.stubGlobal("navigator", {
    gpu: {
      requestAdapter: async () => ({
        features: new Set<string>(),
        limits: device.limits,
        info: { vendor: "test", architecture: "", device: "", description: "fake" },
        requestDevice: async () => device,
      }),
      getPreferredCanvasFormat: () => "bgra8unorm",
    },
  });
  const context = { configure: () => undefined, getCurrentTexture: () => fakeObject({ createView: () => fakeObject(), width: 320, height: 180 }) };
  return { clientWidth: 320, clientHeight: 180, width: 320, height: 180, getContext: () => context } as unknown as HTMLCanvasElement;
}

function box(id: string, x: number, material: Record<string, unknown>, shape: "box" | "sphere" = "box"): Entity {
  return {
    id: id as EntityId,
    name: id,
    components: {
      transform: { position: [x, 0.5, -4], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
      mesh: { geometry: { kind: "primitive", shape }, material: material as never, visible: true },
    },
  };
}

function testScene(): Scene {
  const entities: Entity[] = [];
  // Six of one mesh + material kind: an instanced group. Two spheres: per-entity draws.
  for (let i = 0; i < 6; i++) entities.push(box(`crate.${i}`, i - 3, { kind: "pbr", baseColor: [0.6, 0.5, 0.4], metallic: 0.1, roughness: 0.7 }));
  entities.push(box("ball.a", 0, { kind: "pbr", baseColor: [0.9, 0.2, 0.2], metallic: 0, roughness: 0.3, emissive: [0.2, 0, 0] }, "sphere"));
  entities.push(box("ball.b", 2, { kind: "unlit", color: [1, 1, 1] }, "sphere"));
  entities.push({ id: "sun" as EntityId, name: "sun", components: { transform: { position: [0, 10, 0], rotation: [-0.4, 0.2, 0.1, 0.89], scale: [1, 1, 1], parent: null }, light: { kind: "directional", color: [1, 0.95, 0.9], intensity: 1.2 } } });
  entities.push({ id: "lamp" as EntityId, name: "lamp", components: { transform: { position: [1, 2, -3], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, light: { kind: "point", color: [1, 0.8, 0.6], intensity: 2, range: 6 } } });
  entities.push({ id: "cam" as EntityId, name: "cam", components: { transform: { position: [0, 1.6, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, camera: { fovY: 1, near: 0.1, far: 100, active: true } } });
  const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "test" }, entities });
  scene.activeCamera = "cam" as EntityId;
  return scene;
}

describe("live renderer: per-frame GPU object creation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("creates no buffers, bind groups, textures or pipelines once warmed up", async () => {
    const counts: Counts = {};
    const canvas = stubWebGpu(counts);
    const r = new WebGpuLiveRenderer(canvas, { sampleCount: 1 });
    await r.init();
    r.setImageQuality({ taa: true, renderScale: 0.8, ao: true, skyAmbient: true, skySpecular: true });
    r.setShadowQuality("soft");
    r.setPostChain("full");
    r.addParticleEmitter("smoke", { capacity: 256 });
    const scene = testScene();
    let t = 0;
    const frame = () => {
      t += 1 / 60;
      // A moving entity, a patched emitter: the normal per-frame traffic of a game.
      scene.setLocalTransform("ball.a" as EntityId, [Math.sin(t), 0.5, -4], [0, 0, 0, 1], [1, 1, 1]);
      r.updateParticleEmitter("smoke", { origin: [Math.cos(t), 0, -4], alphaScale: 0.3 });
      r.render(scene, { dt: 1 / 60, clearColor: [0.2, 0.3, 0.4] });
    };
    for (let i = 0; i < 8; i++) frame();
    expect(r.getFrameStats().instancedDraws).toBe(1);
    const warm = { ...counts };
    for (let i = 0; i < 60; i++) frame();
    for (const k of ["createBuffer", "createBindGroup", "createTexture", "createRenderPipeline", "createComputePipeline"]) {
      expect(counts[k] ?? 0, `${k} after warm-up`).toBe(warm[k] ?? 0);
    }
    // One command encoder and one submit per frame, nothing more.
    expect((counts.createCommandEncoder ?? 0) - (warm.createCommandEncoder ?? 0)).toBe(60);
    expect((counts.submit ?? 0) - (warm.submit ?? 0)).toBe(60);
    // Pooled per-frame state: the same light record every frame.
    const lights = r.getFrameLights();
    frame();
    expect(r.getFrameLights()).toBe(lights);
    r.destroy();
  });

  it("a stylized frame (grade, ink, halftone, cel) creates nothing once warmed up, with and without TAA", async () => {
    const counts: Counts = {};
    const canvas = stubWebGpu(counts);
    const r = new WebGpuLiveRenderer(canvas, { sampleCount: 1 });
    await r.init();
    r.setShadowQuality("soft");
    r.setPostChain("full");
    r.setImageQuality({ taa: true, renderScale: 0.8 });
    const before = { ...counts };
    r.setStylize({
      grade: { lut: identityLut(8), size: 8 },
      ink: { widthPx: 3 },
      halftone: { cellPx: 9, strength: 0.3 },
      cel: { bands: 3 },
    });
    // The stylized composite + TAA resolve pipelines were built and the LUT uploaded (not a no-op).
    expect((counts.createRenderPipeline ?? 0) - (before.createRenderPipeline ?? 0)).toBe(2);
    expect((counts.writeTexture ?? 0) - (before.writeTexture ?? 0)).toBe(1);
    expect(r.getStylize()?.cel?.bands).toBe(3);
    const scene = testScene();
    let t = 0;
    const frame = () => {
      t += 1 / 60;
      scene.setLocalTransform("ball.a" as EntityId, [Math.sin(t), 0.5, -4], [0, 0, 0, 1], [1, 1, 1]);
      r.render(scene, { dt: 1 / 60, clearColor: [0.2, 0.3, 0.4] });
    };
    for (const taa of [true, false]) {
      r.setImageQuality({ taa, renderScale: 0.8 });
      for (let i = 0; i < 8; i++) frame();
      const warm = { ...counts };
      for (let i = 0; i < 60; i++) frame();
      for (const k of ["createBuffer", "createBindGroup", "createTexture", "createRenderPipeline", "createComputePipeline", "writeTexture"]) {
        expect(counts[k] ?? 0, `${k} after warm-up (taa ${taa})`).toBe(warm[k] ?? 0);
      }
    }
    // Turning the style off goes back to the default passes and builds nothing new.
    r.setStylize(null);
    for (let i = 0; i < 4; i++) frame();
    const off = { ...counts };
    for (let i = 0; i < 30; i++) frame();
    expect(counts.createBindGroup ?? 0).toBe(off.createBindGroup ?? 0);
    expect(r.getStylize()).toBeNull();
    r.destroy();
  });

  it("a lower pixel-ratio cap shrinks the canvas, the default keeps 3", async () => {
    const counts: Counts = {};
    const canvas = stubWebGpu(counts);
    vi.stubGlobal("window", { devicePixelRatio: 3 });
    const r = new WebGpuLiveRenderer(canvas, { sampleCount: 1 });
    expect(r.getMaxPixelRatio()).toBe(3);
    await r.init();
    expect(canvas.width).toBe(960);
    r.setMaxPixelRatio(2);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(360);
    r.destroy();
  });
});

// ─── Equivalence of the allocation-free replacements ─────────────────

describe("allocation-free helpers match what they replaced", () => {
  it("fastPipelineKey is one-to-one with pipelineKeyString", () => {
    const seen = new Map<number, string>();
    const kinds = ["unlit", "pbr", "cel", "outline", "vrm-mtoon"] as const;
    for (const kind of kinds) for (const stride of [6, 8, 16] as const) for (const samples of [1, 4] as const) {
      for (let bits = 0; bits < 1 << 10; bits++) {
        const b = (i: number) => (bits & (1 << i)) !== 0;
        const key: PipelineKey = {
          materialKind: kind, vertexStride: stride, sampleCount: samples,
          hasVertexColors: b(0), hasMorphTargets: b(1), hasPbrBaseColorTexture: b(2), hasPbrMetallicRoughnessTexture: b(3), hasPbrNormalTexture: b(4),
          ...(b(5) ? { instanced: true } : {}), ...(b(6) ? { alphaMask: true } : {}), ...(b(7) ? { doubleSided: true } : {}),
          ...(b(8) ? { natural: true } : {}), ...(b(9) ? { pcss: true } : {}),
        };
        const fast = fastPipelineKey(kind, stride, samples, b(0), b(1), b(2), b(3), b(4), b(5), b(6), b(7), b(8), b(9));
        const str = pipelineKeyString(key);
        const prev = seen.get(fast);
        if (prev !== undefined) expect(prev).toBe(str);
        seen.set(fast, str);
      }
    }
    expect(new Set(seen.values()).size).toBe(seen.size);
    expect(fastPipelineKey("splat", 8, 1, false, false, false, false, false, false, false, false, false, false)).toBe(-1);
  });

  it("collectSceneLightsInto gives what collectSceneLights gives, frame after frame", () => {
    const scene = testScene();
    scene.add({ id: "fill" as EntityId, name: "fill", components: { transform: { position: [-5, 5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, light: { kind: "directional", color: [0.3, 0.3, 0.4], intensity: 0.5 } } });
    scene.add({ id: "amb" as EntityId, name: "amb", components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, light: { kind: "ambient", color: [0.1, 0.1, 0.12], intensity: 1 } } });
    scene.add({ id: "amb2" as EntityId, name: "amb2", components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, light: { kind: "ambient", color: [0.05, 0.02, 0], intensity: 2 } } });
    for (let i = 0; i < 11; i++) {
      scene.add({ id: `spot.${i}` as EntityId, name: "s", components: { transform: { position: [i, 3, -i], rotation: i % 2 ? [0.3, 0, 0, 0.95] : [0, 0, 0, 1], scale: [1, 1, 1], parent: null }, light: { kind: i % 3 ? "spot" : "point", color: [1, 1, 1], intensity: i, range: i % 4, outerConeRad: 0.5 } } });
    }
    const sc = createFrameLightsScratch();
    const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, v) => (v instanceof Float32Array ? [...v] : v)));
    const strip = (l: ReturnType<typeof collectSceneLights>) => ({ ...l, local: l.local.map((x) => ({ position: x.position, range: x.range, radiance: x.radiance, spotDir: x.spotDir, cosInner: x.cosInner, cosOuter: x.cosOuter })) });
    for (const cam of [[0, 1, 0], [8, 2, -8], [3, 0, 3]] as const) {
      const a = collectSceneLights(scene, [0.2, -1, 0.1], [...cam]);
      const b = collectSceneLightsInto(scene, [0.2, -1, 0.1], [...cam], sc);
      expect(plain(strip(b))).toEqual(plain(strip(a)));
    }
    const empty = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "e" }, entities: [] });
    expect(plain(strip(collectSceneLightsInto(empty, [0.2, -0.4, 0.1], [0, 0, 0], sc)))).toEqual(plain(strip(collectSceneLights(empty, [0.2, -0.4, 0.1], [0, 0, 0]))));
  });

  it("mergeSortByD is a stable sort by distance", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const tmp: Array<{ d: number; id: number }> = [];
    for (const n of [0, 1, 2, 3, 17, 64, 300]) {
      const arr = Array.from({ length: n + 5 }, (_, id) => ({ d: Math.floor(rnd() * 20) / 4, id }));
      const ref = arr.slice(0, n).sort((a, b) => a.d - b.d).map((x) => x.id);
      mergeSortByD(arr, n, tmp);
      expect(arr.slice(0, n).map((x) => x.id)).toEqual(ref);
    }
  });

  it("an in-place particle patch equals resolveEmitterSpec over the merged options", () => {
    const patches: ParticleEmitterOptions[] = [
      { origin: [1, 2, 3], alphaScale: 0.4 },
      { origin: [Number.NaN, 5, Infinity], tint: [0.5, 0.6, 0.7], velocityMin: [-1, 0, -1], velocityMax: [1, 2, 1] },
      { alphaScale: 7, emissionRate: -3, drag: Number.NaN, lifetime: [2, 0.5], sizeRange: [0.5, Number.NaN] },
      { seed: 123.9, active: false, colorMode: "flat", softness: 0, intensity: 2 },
      { seed: Number.NaN, growth: 99, coolRate: 0, turbulence: 5, turbulenceFrequency: 2, buoyancy: -1, wind: [1, 0, 0], gravity: [0, -9.8, 0], spawnExtent: [0.1, 0.1, 0.1] },
    ];
    let spec = resolveEmitterSpec({ capacity: 128 }, FIRE_PRESET);
    const owned = cloneEmitterSpec(spec);
    for (const p of patches) {
      spec = resolveEmitterSpec({ ...spec, ...p }, spec);
      patchEmitterSpecInPlace(owned, p);
      expect(owned).toEqual(spec);
    }
  });

  it("the memoized default mesh key follows geometry and texture changes", () => {
    const r = new WebGpuLiveRenderer({ clientWidth: 1, clientHeight: 1, width: 1, height: 1 } as unknown as HTMLCanvasElement);
    const scene = testScene();
    const id = "crate.0";
    expect(r.meshKeyForEntity(id, scene)).toBe("primitive:box");
    const mesh = scene.get(id as EntityId)!.components.mesh!;
    (mesh.material as { baseColorTexture?: string }).baseColorTexture = "wood.png";
    expect(r.meshKeyForEntity(id, scene)).toBe("primitive:box:wood.png");
    mesh.geometry = { kind: "gltf", url: "car.glb", primitiveIndex: 2 };
    expect(r.meshKeyForEntity(id, scene)).toBe("gltf:car.glb#2");
    (mesh.geometry as { primitiveIndex?: number }).primitiveIndex = 3;
    expect(r.meshKeyForEntity(id, scene)).toBe("gltf:car.glb#3");
    mesh.geometry = { kind: "procedural", generator: "rock", seed: 4 };
    expect(r.meshKeyForEntity(id, scene)).toBe("proc:rock:4");
  });
});
