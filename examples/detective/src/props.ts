/**
 * glTF furniture and props (CC0, Poly Haven; packed by scripts/fetch-assets.mjs
 * into public/props/<model>.glb). Each case lists where its pieces stand,
 * relative to the room's centre on the floor. Models are fetched once per
 * page and uploaded to the renderer under `gltf:<url>#<n>` keys; placing a
 * case then only instantiates entities into the current scene, so switching
 * cases or restarting is free.
 */
import { buildGltfSceneInstance, type Entity, type LoadedGlb, type Scene, type Vec3 } from "@mnemopay/augengine";
import { loadGltfIntoRenderer, type LiveRenderer } from "@mnemopay/augengine/runtime/live";
import type { CaseDef } from "@mnemopay/augengine-detective";
import { assetUrl } from "./asset-url.js";
import { roomX, yawQuat } from "./scene.js";

export interface PropPlacement {
  model: string;
  room: string;
  /** Position relative to the room's centre; y is the floor unless the piece sits on something. */
  at: Vec3;
  /** Rotation about +y in radians (0 = the model's own front faces +z). */
  yaw?: number;
  scale?: number;
}

const D = Math.PI / 180;

/** Where every prop stands, per case. Models sit on their origin (Poly Haven packs them floor-centred). */
export const PROPS: Record<string, PropPlacement[]> = {
  wrenfield: [
    // Parlour: a sitting room arranged around the fire, the suspects' portraits on their plinths in the middle.
    { model: "sofa_03", room: "parlour", at: [-2.9, 0, -2.45], yaw: 10 * D },
    { model: "gothic_coffee_table", room: "parlour", at: [-2.8, 0, -0.9], yaw: 0 },
    { model: "Rockingchair_01", room: "parlour", at: [3.9, 0, -1.6], yaw: -125 * D },
    { model: "side_table_tall_01", room: "parlour", at: [-4.25, 0, -2.95] },
    { model: "vintage_oil_lamp", room: "parlour", at: [-4.25, 0.74, -2.95], yaw: 30 * D },
    { model: "mantel_clock_01", room: "parlour", at: [2.6, 1.39, -3.28] },
    { model: "brass_candleholders", room: "parlour", at: [3.55, 1.39, -3.3], yaw: 10 * D },
    { model: "Chandelier_01", room: "parlour", at: [0, 3.6, -0.4] },
    { model: "potted_plant_04", room: "parlour", at: [-4.1, 0, 2.6], scale: 2.6 },
    // Observatory dome.
    { model: "round_wooden_table_02", room: "dome", at: [-2.5, 0, -1.3] },
    { model: "vintage_oil_lamp", room: "dome", at: [-2.4, 0.75, -1.3], yaw: -20 * D },
    { model: "painted_wooden_chair_01", room: "dome", at: [1.9, 0, -1.7], yaw: 40 * D },
    // Library.
    { model: "wooden_bookshelf_worn", room: "library", at: [-0.3, 0, -3.25] },
    { model: "wooden_bookshelf_worn", room: "library", at: [1.5, 0, -3.25] },
    { model: "wooden_bookshelf_worn", room: "library", at: [-4.5, 0, -1.2], yaw: 90 * D },
    { model: "desk_lamp_arm_01", room: "library", at: [1.05, 0.85, -1.25], yaw: 200 * D },
    { model: "Rockingchair_01", room: "library", at: [3.6, 0, -0.6], yaw: -150 * D },
    { model: "painted_wooden_chair_01", room: "library", at: [2.2, 0, -0.35], yaw: 180 * D },
    { model: "Chandelier_01", room: "library", at: [0.4, 3.6, -0.2] },
    // Kitchen.
    { model: "painted_wooden_cabinet", room: "kitchen", at: [3.6, 0, -3.1] },
    { model: "painted_wooden_chair_01", room: "kitchen", at: [-1.1, 0, 0.1], yaw: 170 * D },
    { model: "painted_wooden_chair_01", room: "kitchen", at: [1.3, 0, 0.3], yaw: 200 * D },
    { model: "vintage_electric_kettle", room: "kitchen", at: [-1.6, 0.9, -3.1], yaw: 30 * D },
    { model: "wall_clock", room: "kitchen", at: [0.2, 2.5, -3.49] },
    { model: "potted_plant_04", room: "kitchen", at: [3.3, 1.19, -3.1] },
    // Conservatory.
    { model: "painted_wooden_bench", room: "conservatory", at: [2.6, 0, 1.4], yaw: 180 * D },
    { model: "potted_plant_04", room: "conservatory", at: [3.9, 0, -2.6], scale: 3 },
    { model: "potted_plant_04", room: "conservatory", at: [-3.6, 0.5, -2.9] },
    { model: "fern_02", room: "conservatory", at: [-2.6, 0.5, -2.8], scale: 0.8 },
    { model: "fern_02", room: "conservatory", at: [-3.9, 0.5, -3.1], yaw: 70 * D, scale: 0.7 },
    { model: "potted_plant_04", room: "conservatory", at: [-4.0, 0, 1.8] },
  ],
  deadair: [
    // Lobby.
    { model: "painted_wooden_bench", room: "lobby", at: [-3.2, 0, -2.75] },
    { model: "ceiling_fan", room: "lobby", at: [0, 3.6, 0.2] },
    { model: "wall_clock", room: "lobby", at: [-3.0, 2.45, -3.49] },
    { model: "vintage_radio_transceiver", room: "lobby", at: [3.4, 1.13, -2.45], yaw: 10 * D },
    { model: "desk_lamp_arm_01", room: "lobby", at: [2.4, 1.22, -2.5], yaw: 210 * D },
    { model: "potted_plant_04", room: "lobby", at: [4.3, 0, -3.0] },
    { model: "dining_chair_02", room: "lobby", at: [1.4, 0, -2.9], yaw: 20 * D },
    { model: "dining_chair_02", room: "lobby", at: [2.0, 0, -2.95], yaw: -10 * D },
    // Studio B.
    { model: "dining_chair_02", room: "studio", at: [0.3, 0, 0.1], yaw: 180 * D },
    { model: "desk_lamp_arm_01", room: "studio", at: [1.0, 0.85, -1.25], yaw: 200 * D },
    { model: "wall_clock", room: "studio", at: [3.2, 2.5, -3.49] },
    // Band room.
    { model: "dining_chair_02", room: "bandroom", at: [1.4, 0, -2.3], yaw: 180 * D },
    { model: "metal_stool_01", room: "bandroom", at: [-0.6, 0, 0.9], yaw: 30 * D },
    { model: "wooden_stool_02", room: "bandroom", at: [3.6, 0, -1.0], yaw: -40 * D },
    // Engineering.
    { model: "steel_frame_shelves_01", room: "engineering", at: [-2.4, 0, -3.1], scale: 0.1 }, // this scan is in centimetres
    { model: "metal_stool_01", room: "engineering", at: [0.6, 0, 0.1], yaw: 160 * D },
    { model: "hanging_industrial_lamp", room: "engineering", at: [0, 3.6, -0.9] },
    { model: "industrial_wall_sconce", room: "engineering", at: [-4.75, 2.3, -1.6], yaw: 90 * D },
    // Station office.
    { model: "metal_office_desk", room: "office", at: [-2.8, 0, 0.6], yaw: 180 * D },
    { model: "drawer_cabinet", room: "office", at: [3.6, 0, -3.1] },
    { model: "desk_lamp_arm_01", room: "office", at: [1.0, 0.85, -1.25], yaw: 200 * D },
    { model: "dining_chair_02", room: "office", at: [0.2, 0, 0.2], yaw: 180 * D },
    { model: "dining_chair_02", room: "office", at: [-2.8, 0, 1.4], yaw: 0 },
    { model: "ceiling_fan", room: "office", at: [-0.8, 3.6, -0.3] },
  ],
};

const loaded = new Map<string, Promise<LoadedGlb | null>>();

function propUrl(model: string): string {
  return assetUrl(`/props/${model}.glb`);
}

/** Fetch + upload a model once per page (null when the file is missing, so one bad asset never blocks the rest). */
function ensureModel(renderer: Pick<LiveRenderer, "uploadMesh" | "uploadPbrTextures">, model: string): Promise<LoadedGlb | null> {
  let p = loaded.get(model);
  if (!p) {
    p = loadGltfIntoRenderer(renderer, null, propUrl(model))
      .then((r) => r.loaded)
      .catch((err: Error) => {
        console.warn(`[detective] prop ${model}: ${err.message}`);
        return null;
      });
    loaded.set(model, p);
  }
  return p;
}

/** Entity ids of every prop placed into `scene`, so they can be told apart from the authored set. */
export function isPropEntity(id: string): boolean {
  return id.startsWith("prop.");
}

/**
 * Place the case's props into `scene`. Resolves when every model has been
 * tried. `stillCurrent` lets the caller drop late arrivals after a scene swap.
 */
export async function placeProps(
  renderer: Pick<LiveRenderer, "uploadMesh" | "uploadPbrTextures">,
  scene: Pick<Scene, "add">,
  c: CaseDef,
  stillCurrent: () => boolean = () => true,
): Promise<number> {
  const list = PROPS[c.id] ?? [];
  const rooms = new Set(c.rooms.map((r) => r.id as string));
  let placed = 0;
  await Promise.all(
    list.map(async (p, i) => {
      if (!rooms.has(p.room)) return;
      const glb = await ensureModel(renderer, p.model);
      if (!glb || !stillCurrent()) return;
      const s = p.scale ?? 1;
      const inst = buildGltfSceneInstance(glb, {
        idPrefix: `prop.${c.id}.${i}.${p.model}`,
        url: propUrl(p.model),
        position: [roomX(c, p.room as never) + p.at[0], p.at[1], p.at[2]],
        rotation: yawQuat(p.yaw ?? 0),
        scale: [s, s, s],
      });
      for (const e of inst.entities as Entity[]) scene.add(e);
      placed++;
    }),
  );
  return placed;
}
