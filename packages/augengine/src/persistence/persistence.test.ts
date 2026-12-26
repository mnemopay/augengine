/**
 * Phase 8 round-trip tests. Pure data, no GPU/audio APIs.
 */

import { describe, it, expect } from "vitest";
import {
  Scene,
  Tag,
  type EntityId,
  type SceneSpec,
} from "../scene/index.js";
import {
  ArtifactManifest,
  artifactKey,
  fnv1a64,
  captureSnapshot,
  restoreSnapshot,
  canonicalize,
  worldStateHash,
  diffEntities,
  save,
  load,
  serialize,
  deserialize,
} from "./index.js";
import { loadGlb } from "../scene/loaders/gltf.js";
import { buildGltfSceneInstance } from "../scene/loaders/gltf-instance.js";
import { buildBoneMatricesGltf } from "../runtime/live/webgpu/skinning.js";
import { buildSkinnedCubeGlb } from "../runtime/live/webgpu/skinned-cube-fixture.js";

function buildScene(): Scene {
  const spec: SceneSpec = {
    schemaVersion: 1,
    source: { kind: "authored", path: "test" },
    entities: [
      {
        id: "cube" as EntityId,
        name: "Hero Cube",
        components: {
          [Tag.Transform]: {
            position: [0, 1, 0],
            rotation: [0, 0, 0, 1],
            scale: [1, 1, 1],
            parent: null,
          },
          [Tag.Persona]: {
            traits: ["curious"],
            voice: null,
            memoryId: "memory-cube",
            goals: [],
            mood: 0,
          },
        },
      },
    ],
  };
  return new Scene(spec);
}

describe("augengine / persistence — manifest", () => {
  it("fnv1a64 is deterministic across calls", () => {
    expect(fnv1a64("hello")).toBe(fnv1a64("hello"));
    expect(fnv1a64("hello")).not.toBe(fnv1a64("Hello"));
  });

  it("artifactKey composes inputs into a stable hash", () => {
    const k1 = artifactKey({
      personaId: "p1",
      promptHash: "abc",
      worldStateHash: "ws1",
    });
    const k2 = artifactKey({
      personaId: "p1",
      promptHash: "abc",
      worldStateHash: "ws1",
    });
    expect(k1).toBe(k2);
    const k3 = artifactKey({
      personaId: "p1",
      promptHash: "abc",
      worldStateHash: "ws2",
    });
    expect(k3).not.toBe(k1);
  });

  it("ArtifactManifest add/get/has roundtrip", () => {
    const m = new ArtifactManifest("ws-aaa");
    const ref = {
      hash: "h1",
      kind: "text" as const,
      url: "blob://1",
      generatedAt: "2026-05-08T00:00:00Z",
    };
    m.add(ref);
    expect(m.has("h1")).toBe(true);
    expect(m.get("h1")).toEqual(ref);
    const j = m.toJson();
    expect(j.artifacts).toHaveLength(1);
    expect(j.worldStateHash).toBe("ws-aaa");
    const m2 = ArtifactManifest.fromJson(j);
    expect(m2.get("h1")).toEqual(ref);
  });
});

describe("augengine / persistence — snapshot", () => {
  it("captures and restores entity state", () => {
    const scene = buildScene();
    const snap = captureSnapshot(scene, { rngSeed: 42 });
    expect(snap.rngSeed).toBe(42);
    expect(snap.spec.entities[0]?.id).toBe("cube");

    const restored = restoreSnapshot(snap);
    expect(restored.size()).toBe(1);
    expect(restored.get("cube" as EntityId)?.name).toBe("Hero Cube");
  });

  it("canonicalize is order-stable across property insertion order", () => {
    const a = {
      schemaVersion: 1,
      capturedAt: "ignored",
      rngSeed: 0,
      spec: { schemaVersion: 1, source: { kind: "authored", path: "x" }, entities: [] },
    };
    const b = {
      capturedAt: "different",
      schemaVersion: 1,
      spec: { entities: [], source: { path: "x", kind: "authored" }, schemaVersion: 1 },
      rngSeed: 0,
    };
    expect(canonicalize(a as never)).toBe(canonicalize(b as never));
  });

  it("worldStateHash returns deterministic hex", async () => {
    const scene = buildScene();
    const snap = captureSnapshot(scene);
    const h1 = await worldStateHash(snap);
    const h2 = await worldStateHash(snap);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
  });

  it("diffEntities finds added + removed", () => {
    const sceneA = buildScene();
    const snapA = captureSnapshot(sceneA);
    const sceneB = buildScene();
    sceneB.add({
      id: "cube2" as EntityId,
      name: "Sidekick",
      components: {},
    });
    const snapB = captureSnapshot(sceneB);
    const d = diffEntities(snapA, snapB);
    expect(d.added).toEqual(["cube2"]);
    expect(d.removed).toEqual([]);
  });
});

describe("augengine / persistence — save/load", () => {
  it("round-trips a Scene through save → bytes → load", async () => {
    const scene = buildScene();
    const m = new ArtifactManifest();
    m.add({
      hash: "art-1",
      kind: "text",
      url: "blob://art-1",
      generatedAt: "2026-05-08T00:00:00Z",
    });
    const file = await save(scene, { rngSeed: 7, manifest: m });
    expect(file.version).toBe(1);
    expect(file.worldStateHash).toMatch(/^[0-9a-f]{64}$/);

    const bytes = serialize(file);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBeGreaterThan(0);

    const restored = await load(deserialize(bytes));
    expect(restored.scene.size()).toBe(1);
    expect(restored.rngSeed).toBe(7);
    expect(restored.manifest.size()).toBe(1);
    expect(restored.manifest.get("art-1")?.url).toBe("blob://art-1");
  });

  it("rejects tampered save files", async () => {
    const scene = buildScene();
    const file = await save(scene);
    file.worldStateHash = "0".repeat(64); // tamper
    await expect(load(file)).rejects.toThrow(/hash mismatch/);
  });
});

/**
 * A saved game with skinned characters. The snapshot flattens the skin's
 * Float32Array inverse-bind matrices into plain JSON numbers (it has to — JSON
 * has no typed arrays); loading must turn them back, or the live WebGPU
 * renderer's per-frame `buildBoneMatricesGltf` call (`.subarray` on a plain
 * array) throws on the first frame after load.
 */
describe("augengine / persistence — skinned characters survive save → load", () => {
  function skinnedScene(): { scene: Scene; meshId: EntityId } {
    const loaded = loadGlb(buildSkinnedCubeGlb().bytes);
    const instance = buildGltfSceneInstance(loaded, { idPrefix: "hero", url: "test://hero.glb" });
    const scene = new Scene({
      schemaVersion: 1,
      source: { kind: "authored", path: "test" },
      entities: instance.entities,
    });
    return { scene, meshId: "hero_node_0" as EntityId };
  }

  it("the skin's inverse-bind matrices come back as a Float32Array the renderer can skin with", async () => {
    const { scene, meshId } = skinnedScene();
    const before = scene.get(meshId)!.components[Tag.Skin]!;
    const expected = buildBoneMatricesGltf({
      scene,
      jointEntityIds: before.jointEntities,
      inverseBindMatrices: before.inverseBindMatrices,
    });

    // Through the real wire format: JSON bytes, not an in-memory object.
    const file = await save(scene, { rngSeed: 3 });
    const restored = await load(deserialize(serialize(file)));

    const skin = restored.scene.get(meshId)!.components[Tag.Skin]!;

    // Exactly what the WebGPU renderer runs each frame for a skinned entity
    // (before the fix: TypeError, inverseBindMatrices.subarray is not a function).
    const after = buildBoneMatricesGltf({
      scene: restored.scene,
      jointEntityIds: skin.jointEntities,
      inverseBindMatrices: skin.inverseBindMatrices,
    });
    expect(Array.from(after)).toEqual(Array.from(expected));

    expect(skin.inverseBindMatrices).toBeInstanceOf(Float32Array);
    expect(skin.inverseBindMatrices.length).toBe(skin.jointEntities.length * 16);
    expect(skin.jointEntities).toEqual(before.jointEntities);
    expect(skin.rootEntity).toBe(before.rootEntity);
  });

  it("restoreSnapshot alone (no hash check) also revives the typed array", () => {
    const { scene, meshId } = skinnedScene();
    const snap = JSON.parse(JSON.stringify(captureSnapshot(scene))) as ReturnType<typeof captureSnapshot>;
    const restored = restoreSnapshot(snap);
    expect(restored.get(meshId)!.components[Tag.Skin]!.inverseBindMatrices).toBeInstanceOf(Float32Array);
  });

  it("a skin with fewer matrices than joints (truncated save) is refused with a clear error, not a GPU crash", () => {
    const { scene, meshId } = skinnedScene();
    const snap = JSON.parse(JSON.stringify(captureSnapshot(scene))) as ReturnType<typeof captureSnapshot>;
    const entity = snap.spec.entities.find((e) => e.id === meshId)!;
    (entity.components[Tag.Skin] as unknown as { inverseBindMatrices: number[] }).inverseBindMatrices.pop();
    expect(() => restoreSnapshot(snap)).toThrow(/inverseBindMatrices/);
  });

  it("Scene.fromJson revives skins in authored scene JSON the same way", () => {
    const { scene, meshId } = skinnedScene();
    const json = JSON.parse(JSON.stringify(captureSnapshot(scene).spec)) as unknown;
    const fromJson = Scene.fromJson(json);
    expect(fromJson.get(meshId)!.components[Tag.Skin]!.inverseBindMatrices).toBeInstanceOf(Float32Array);
  });
});
