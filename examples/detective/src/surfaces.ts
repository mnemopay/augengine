/**
 * Textured PBR surfaces for the building. Each named set under
 * public/materials/<name>/ is a CC0 Poly Haven 1k scan packed by
 * scripts/fetch-assets.mjs: diff.webp (base colour), nor.webp (OpenGL normal)
 * and arm.webp (R = ambient occlusion, G = roughness, B = metallic — the glTF
 * metallic-roughness layout the renderer samples). The scalar factors multiply
 * the maps, so one plaster scan serves every room through its tint.
 *
 * `metres` is the real-world size of one texture repeat; `uvScale` comes from
 * the surface's dimensions so a 10 m floor tiles instead of stretching.
 */
import type { MaterialRef, Vec3 } from "@mnemopay/augengine";
import { assetUrl } from "./asset-url.js";

export type SurfaceName =
  | "parquet"
  | "wood_floor"
  | "plaster"
  | "ceiling"
  | "rug"
  | "panelling"
  | "wood_table"
  | "brick"
  | "stone"
  | "kitchen_tiles"
  | "terracotta"
  | "terrazzo"
  | "carpet"
  | "dark_planks";

/** How many metres one repeat of each scan covers (from the Poly Haven listing, rounded to taste). */
const REPEAT_METRES: Record<SurfaceName, number> = {
  parquet: 2.0,
  wood_floor: 2.5,
  plaster: 2.4,
  ceiling: 3.0,
  rug: 1.2,
  panelling: 2.0,
  wood_table: 1.6,
  brick: 1.5,
  stone: 2.0,
  kitchen_tiles: 1.6,
  terracotta: 1.6,
  terrazzo: 2.0,
  carpet: 2.0,
  dark_planks: 2.2,
};

export interface SurfaceOptions {
  /** Multiplies the base colour map (1,1,1 = the scan as shot). */
  tint?: Vec3;
  /** Multiplies the roughness map (default 1). */
  roughness?: number;
  /** Multiplies the metallic map (default 1; the scans are 0 there anyway). */
  metallic?: number;
  /** World size (u, v) of the face the texture lands on, in metres. Required for tiling. */
  size?: [number, number];
  /** Override the repeat length in metres. */
  metres?: number;
  emissive?: Vec3;
}

export function surface(name: SurfaceName, opts: SurfaceOptions = {}): MaterialRef {
  const rep = opts.metres ?? REPEAT_METRES[name];
  const size = opts.size ?? [rep, rep];
  const uv: [number, number] = [Math.max(0.05, size[0] / rep), Math.max(0.05, size[1] / rep)];
  const base = (file: string) => assetUrl(`/materials/${name}/${file}.webp`);
  return {
    kind: "pbr",
    baseColor: opts.tint ?? [1, 1, 1],
    metallic: opts.metallic ?? 1,
    roughness: opts.roughness ?? 1,
    baseColorTexture: base("diff"),
    normalTexture: base("nor"),
    metallicRoughnessTexture: base("arm"),
    uvScale: uv,
    ...(opts.emissive ? { emissive: opts.emissive } : {}),
  };
}

/** Plain (untextured) PBR material, for trim, metal and glass. */
export function plain(color: Vec3, roughness = 0.6, metallic = 0, emissive?: Vec3): MaterialRef {
  return { kind: "pbr", baseColor: color, metallic, roughness, ...(emissive ? { emissive } : {}) };
}
