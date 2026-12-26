/**
 * Merged skinned characters: one draw call per character. The Quaternius characters come as 4 skinned meshes (head, body,
 * legs, feet) split into 9-13 flat-coloured primitives; nine fighters would be ~100 draws before
 * shadows. All four meshes share one skeleton with identical joint lists and inverse-bind
 * matrices (checked by scripts/prep-assets.ts's author; asserted again here), so each character
 * is merged at load into ONE skinned primitive whose material colours become vertex colours.
 * That also makes per-archetype recolouring free: a variant is just a different colour buffer.
 */
import { buildGltfSceneInstance } from "../scene/loaders/gltf-instance.js";
import type { LoadedGlb } from "../scene/loaders/gltf.js";
import { Tag, type Entity, type EntityId, type Vec3 } from "../scene/types.js";
import { bulkMesh, lengthenBones, skinSkeleton, type BoneLengthRules, type ProportionRules } from "./proportions.js";
import { paintRegions, type PaintRule } from "./outfit.js";

/** The renderer call this needs (LiveRenderer satisfies it). */
export interface MeshUploader {
  uploadMesh(name: string, data: { vertices: Float32Array; indices: Uint32Array; vertexCount: number; indexCount: number; joints?: Uint16Array; weights?: Float32Array; colors?: Float32Array; pbrMaterial?: { baseColor: readonly [number, number, number]; metallic: number; roughness: number } }, vertexStride?: 6 | 8 | 16): void;
}

type Rgb = readonly [number, number, number];

/** Material name of each primitive (glTF JSON lookup). */
function materialNames(loaded: LoadedGlb): string[] {
  const root = loaded.parsed.root as { meshes?: Array<{ primitives: Array<{ material?: number }> }>; materials?: Array<{ name?: string }> };
  return loaded.primitives.map((p) => {
    const mi = root.meshes?.[p.meshIndex]?.primitives[p.meshPrimitiveIndex]?.material;
    return (mi !== undefined ? root.materials?.[mi]?.name : undefined) ?? "";
  });
}

export interface MergedMesh {
  vertices: Float32Array;
  indices: Uint32Array;
  joints: Uint16Array;
  weights: Float32Array;
  colors: Float32Array;
  vertexCount: number;
  indexCount: number;
}

/** Merge every primitive into one (position + normal, stride 6), colours from the palette. */
export function mergeCharacter(loaded: LoadedGlb, palette: Record<string, Rgb>): MergedMesh {
  const names = materialNames(loaded);
  let vc = 0, ic = 0;
  for (const p of loaded.primitives) { vc += p.mesh.vertexCount; ic += p.mesh.indexCount; }
  const vertices = new Float32Array(vc * 6);
  const indices = new Uint32Array(ic);
  const joints = new Uint16Array(vc * 4);
  const weights = new Float32Array(vc * 4);
  const colors = new Float32Array(vc * 4);
  let vo = 0, io = 0;
  loaded.primitives.forEach((p, k) => {
    const m = p.mesh;
    if (!m.joints || !m.weights) throw new Error("character primitive is not skinned");
    const c = palette[names[k]!] ?? m.pbrMaterial?.baseColor ?? [0.6, 0.6, 0.6];
    for (let i = 0; i < m.vertexCount; i++) {
      for (let a = 0; a < 6; a++) vertices[(vo + i) * 6 + a] = m.vertices[i * m.vertexStride + a]!;
      colors[(vo + i) * 4] = c[0]; colors[(vo + i) * 4 + 1] = c[1]; colors[(vo + i) * 4 + 2] = c[2]; colors[(vo + i) * 4 + 3] = 1;
    }
    joints.set(m.joints, vo * 4);
    weights.set(m.weights, vo * 4);
    for (let i = 0; i < m.indexCount; i++) indices[io + i] = m.indices[i]! + vo;
    vo += m.vertexCount;
    io += m.indexCount;
  });
  return { vertices, indices, joints, weights, colors, vertexCount: vc, indexCount: ic };
}

/** Throws if the character's meshes do not share one skeleton (the merge would be wrong). */
export function assertSharedSkin(loaded: LoadedGlb): void {
  const s0 = loaded.skins[0];
  if (!s0) throw new Error("character has no skin");
  for (const s of loaded.skins) {
    if (s.joints.length !== s0.joints.length || s.joints.some((j, i) => j !== s0.joints[i])) throw new Error("character meshes use different joint lists");
    for (let i = 0; i < s.inverseBindMatrices.length; i++) if (Math.abs(s.inverseBindMatrices[i]! - s0.inverseBindMatrices[i]!) > 1e-3) throw new Error("character meshes use different bind poses");
  }
}

export interface UploadCharacterOptions {
  /**
   * Lengthen bones in the skeleton (characters/proportions.ts lengthenBones), e.g. the clavicles
   * for broader shoulders. Edits `loaded` in place (rest pose + bind matrices), so build the
   * character's instances and animation rig from the same `loaded` afterwards.
   */
  boneLengths?: BoneLengthRules;
  /** Thicken / slim body regions in the bind pose (characters/proportions.ts bulkMesh) before upload. */
  proportions?: ProportionRules;
  /** Outfit: recolour mesh regions by bone and body height after the proportions (characters/outfit.ts). */
  paint?: readonly PaintRule[];
}

/** Upload the merged mesh under the key the instance's single mesh entity draws (`gltf:<url>#0`). */
export function uploadCharacter(renderer: MeshUploader, loaded: LoadedGlb, url: string, palette: Record<string, Rgb>, opts: UploadCharacterOptions = {}): MergedMesh {
  assertSharedSkin(loaded);
  const m = mergeCharacter(loaded, palette);
  if (opts.boneLengths) lengthenBones(loaded, m, opts.boneLengths, 6);
  if (opts.proportions) bulkMesh(m, skinSkeleton(loaded), opts.proportions, 6);
  if (opts.paint) paintRegions(m, skinSkeleton(loaded), opts.paint, 6);
  renderer.uploadMesh(`gltf:${url}#0`, {
    vertices: m.vertices, indices: m.indices, vertexCount: m.vertexCount, indexCount: m.indexCount,
    joints: m.joints, weights: m.weights, colors: m.colors,
    pbrMaterial: { baseColor: [1, 1, 1], metallic: 0, roughness: 0.78 },
  }, 6);
  return m;
}

/** The renderer calls a textured character needs (LiveRenderer satisfies it). */
export interface TexturedMeshUploader {
  uploadMesh(name: string, data: { vertices: Float32Array; indices: Uint32Array; vertexCount: number; indexCount: number; joints?: Uint16Array; weights?: Float32Array; pbrMaterial?: { baseColor: readonly [number, number, number]; metallic: number; roughness: number; alphaCutoff?: number; baseColorAlpha?: number; doubleSided?: boolean } }, vertexStride?: 6 | 8 | 16): void;
  uploadPbrTextures(name: string, sources: { baseColor?: { bytes?: Uint8Array; mimeType?: string; uri?: string }; metallicRoughness?: { bytes?: Uint8Array; mimeType?: string; uri?: string }; normal?: { bytes?: Uint8Array; mimeType?: string; uri?: string } }, opts?: { mipmaps?: boolean; raw?: boolean }): Promise<boolean>;
}

/**
 * Merge a TEXTURED character (one atlas material, e.g. the detailed MPFB-built fighters) into one
 * stride-8 skinned primitive (position, normal, UV). Unlike `mergeCharacter` nothing is
 * recoloured: the look lives in the texture. Every primitive must use the same material (one
 * atlas), otherwise one draw call cannot show it - this throws instead of drawing it wrong.
 */
export function mergeTexturedCharacter(loaded: LoadedGlb): MergedMesh & { material: NonNullable<LoadedGlb["primitives"][number]["mesh"]["pbrMaterial"]> } {
  const root = loaded.parsed.root as { meshes?: Array<{ primitives: Array<{ material?: number }> }> };
  const mats = new Set(loaded.primitives.map((p) => root.meshes?.[p.meshIndex]?.primitives[p.meshPrimitiveIndex]?.material));
  if (mats.size !== 1) throw new Error(`textured character must use exactly one material (atlas), found ${mats.size}`);
  const material = loaded.primitives[0]?.mesh.pbrMaterial;
  if (!material) throw new Error("textured character has no PBR material");
  let vc = 0, ic = 0;
  for (const p of loaded.primitives) {
    if (p.mesh.vertexStride < 8) throw new Error("textured character primitive has no UVs");
    vc += p.mesh.vertexCount;
    ic += p.mesh.indexCount;
  }
  const vertices = new Float32Array(vc * 8);
  const indices = new Uint32Array(ic);
  const joints = new Uint16Array(vc * 4);
  const weights = new Float32Array(vc * 4);
  let vo = 0, io = 0;
  for (const p of loaded.primitives) {
    const m = p.mesh;
    if (!m.joints || !m.weights) throw new Error("character primitive is not skinned");
    for (let i = 0; i < m.vertexCount; i++) for (let a = 0; a < 8; a++) vertices[(vo + i) * 8 + a] = m.vertices[i * m.vertexStride + a]!;
    joints.set(m.joints, vo * 4);
    weights.set(m.weights, vo * 4);
    for (let i = 0; i < m.indexCount; i++) indices[io + i] = m.indices[i]! + vo;
    vo += m.vertexCount;
    io += m.indexCount;
  }
  return { vertices, indices, joints, weights, colors: new Float32Array(0), vertexCount: vc, indexCount: ic, material };
}

/**
 * Upload a textured character under the same key `buildCharacterInstance` draws (`gltf:<url>#0`):
 * one skinned stride-8 primitive plus its atlas texture(s). Proportion / bone-length edits work as
 * in `uploadCharacter`. Resolves once the textures are on the GPU.
 */
export interface UploadTexturedOptions extends UploadCharacterOptions {
  /**
   * Multiplies the material's base-colour factor (and so the whole atlas): one textured model
   * drawn as several variants - e.g. a faction of henchmen - each under its own key. Default:
   * the file's own factor, unchanged.
   */
  tint?: readonly [number, number, number];
  /**
   * Hero quality textures (opt-in, for the renderer's material `hero` tier): full mip chains and
   * raw decoding (no premultiplied alpha, no colour conversion - an ORM texture's alpha carries
   * the skin mask). Default: the textures upload exactly as before.
   */
  heroTextures?: boolean;
}

export async function uploadTexturedCharacter(renderer: TexturedMeshUploader, loaded: LoadedGlb, url: string, opts: UploadTexturedOptions = {}): Promise<MergedMesh> {
  assertSharedSkin(loaded);
  const m = mergeTexturedCharacter(loaded);
  if (opts.boneLengths) lengthenBones(loaded, m, opts.boneLengths, 8);
  if (opts.proportions) bulkMesh(m, skinSkeleton(loaded), opts.proportions, 8);
  const key = `gltf:${url}#0`;
  const mat = m.material;
  renderer.uploadMesh(key, {
    vertices: m.vertices, indices: m.indices, vertexCount: m.vertexCount, indexCount: m.indexCount, joints: m.joints, weights: m.weights,
    pbrMaterial: {
      baseColor: opts.tint ? [mat.baseColor[0] * opts.tint[0], mat.baseColor[1] * opts.tint[1], mat.baseColor[2] * opts.tint[2]] : mat.baseColor, metallic: mat.metallic, roughness: mat.roughness,
      ...(mat.alphaCutoff !== undefined ? { alphaCutoff: mat.alphaCutoff, baseColorAlpha: mat.baseColorAlpha ?? 1 } : {}),
      ...(mat.doubleSided ? { doubleSided: true } : {}),
    },
  }, 8);
  const sources = {
    ...(mat.baseColorTexture ? { baseColor: mat.baseColorTexture } : {}),
    ...(mat.metallicRoughnessTexture ? { metallicRoughness: mat.metallicRoughnessTexture } : {}),
    ...(mat.normalTexture ? { normal: mat.normalTexture } : {}),
  };
  if (Object.keys(sources).length) {
    if (opts.heroTextures) await renderer.uploadPbrTextures(key, sources, { mipmaps: true, raw: true });
    else await renderer.uploadPbrTextures(key, sources);
  }
  return m;
}

export interface CharacterInstance {
  rootEntityId: EntityId;
  nodeToEntity: Map<number, EntityId>;
  meshEntityId: EntityId;
  entities: Entity[];
}

/** Joint hierarchy + exactly one skinned mesh entity (drawing the merged mesh). */
export function buildCharacterInstance(loaded: LoadedGlb, opts: { idPrefix: string; url: string; position: Vec3; rotation: [number, number, number, number]; scale: Vec3 }): CharacterInstance {
  const inst = buildGltfSceneInstance(loaded, opts);
  const keep = inst.meshEntityIds[0]!;
  const drop = new Set(inst.meshEntityIds.filter((id) => id !== keep));
  const entities = inst.entities.filter((e) => !(drop.has(e.id) && e.id.includes("_primitive_")));
  for (const e of entities) {
    if (drop.has(e.id)) { delete e.components[Tag.Mesh]; delete e.components[Tag.Skin]; }
  }
  const mesh = entities.find((e) => e.id === keep)!.components[Tag.Mesh]!;
  mesh.geometry = { kind: "gltf", url: opts.url, primitiveIndex: 0 };
  mesh.material = { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 0.78 };
  return { rootEntityId: inst.rootEntityId, nodeToEntity: inst.nodeToEntity, meshEntityId: keep, entities };
}
