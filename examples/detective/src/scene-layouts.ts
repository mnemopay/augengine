/**
 * Per-case set dressing: how each room is finished (scanned surfaces and
 * tints, window, fireplace, rug, lamps), where each clue object sits
 * (relative to its room's centre; the table top is at y≈0.76, z≈-1.0), and
 * the primitive furniture that is not a glTF prop (props.ts has those).
 * Pure data plus small builders, so a new case only adds a layout.
 */
import type { Entity, Vec3 } from "@mnemopay/augengine";
import { bookRows, box, slab } from "./scene.js";
import { plain, surface, type SurfaceName } from "./surfaces.js";

export type Shape = "box" | "cylinder" | "sphere";

export interface ObjectLayout {
  at: Vec3;
  scale: Vec3;
  color: Vec3;
  shape?: Shape;
  metallic?: number;
}

export interface WindowSpec {
  /** Centre of the opening, relative to the room's centre x. */
  dx: number;
  w: number;
  h: number;
  /** Height of the sill above the floor. */
  sill: number;
  cols?: number;
  rows?: number;
  /** Emissive tint of the pane (moonlit sky). */
  glow?: Vec3;
}

export interface RoomDressing {
  floor: SurfaceName;
  floorTint: Vec3;
  floorRoughness?: number;
  wall: SurfaceName;
  wallTint: Vec3;
  ceilingTint: Vec3;
  /** Skirting, window and door frames. */
  trim: Vec3;
  cornice?: Vec3;
  /** Colour of the room's lamps. */
  lamp: Vec3;
  window: WindowSpec | null;
  curtains?: Vec3;
  fireplace?: { dx: number; width?: number; height?: number; tint?: Vec3; lit?: boolean; intensity?: number };
  door?: "left" | "right" | "none";
  doorZ?: number;
  doorColor?: Vec3;
  rug?: { surface?: SurfaceName; tint: Vec3; at: [number, number]; size: [number, number] };
  pendant?: { at: Vec3; intensity?: number; range?: number; shade?: number };
  /** false when a chandelier prop hangs there instead of the built cord + shade. */
  pendantFixture?: boolean;
  shadeColor?: Vec3;
  lamps?: Array<{ at: Vec3; color?: Vec3; intensity?: number; range?: number; shade?: number }>;
}

export interface CaseLayout {
  rooms: Record<string, RoomDressing>;
  objects: Record<string, ObjectLayout>;
  /** Tint of the table in searchable rooms. */
  table?: Vec3;
  /** Tint of the portrait plinths. */
  plinth?: Vec3;
  /** Intensity of each portrait's picture light. */
  pictureLight?: number;
  /** Extra furniture for a room whose centre is at x. */
  furniture: (room: string, x: number) => Entity[];
  /** The night outside: the shadow-casting directional light. `dir` is the direction it travels. */
  skyLight: { name: string; color: Vec3; intensity: number; dir: Vec3 };
  clearColor: Vec3;
  /** Frame ambient (what the IBL proxy contributes everywhere). */
  ambient: Vec3;
}

const Q0: [number, number, number, number] = [0, 0, 0, 1];
const MOON: Vec3 = [0.3, -0.72, 0.62];
const WARM: Vec3 = [1.0, 0.8, 0.58];
const DARK_OAK: Vec3 = [0.16, 0.11, 0.07];

const WRENFIELD: CaseLayout = {
  rooms: {
    parlour: {
      floor: "parquet",
      floorTint: [0.78, 0.66, 0.52],
      wall: "plaster",
      wallTint: [0.5, 0.36, 0.3],
      ceilingTint: [0.68, 0.62, 0.55],
      trim: DARK_OAK,
      lamp: WARM,
      window: { dx: -3.0, w: 1.8, h: 1.9, sill: 0.8, cols: 3, rows: 3 },
      curtains: [0.36, 0.1, 0.09],
      fireplace: { dx: 3.1, width: 1.1, height: 0.95, intensity: 3.4 },
      door: "right",
      doorZ: 1.6,
      rug: { tint: [0.5, 0.24, 0.2], at: [0, 0.5], size: [5.6, 3.4] },
      pendant: { at: [0, 2.95, -0.4], intensity: 6, range: 9, shade: 0.1 },
      pendantFixture: false,
      lamps: [{ at: [-4.25, 1.02, -2.95], intensity: 4.5, range: 5.5, shade: 0.09 }],
    },
    dome: {
      floor: "stone",
      floorTint: [0.62, 0.64, 0.7],
      wall: "plaster",
      wallTint: [0.4, 0.44, 0.54],
      ceilingTint: [0.42, 0.45, 0.52],
      trim: [0.2, 0.2, 0.22],
      cornice: [0.5, 0.52, 0.58],
      lamp: [1.0, 0.86, 0.66],
      window: { dx: 0.4, w: 3.2, h: 2.2, sill: 0.95, cols: 4, rows: 3, glow: [0.02, 0.03, 0.07] },
      door: "left",
      pendant: { at: [-1.5, 2.9, -0.6], intensity: 4.2, range: 8, shade: 0.1 },
      lamps: [{ at: [-2.4, 0.95, -1.3], intensity: 2.6, range: 4.5, shade: 0.08 }],
    },
    library: {
      floor: "wood_floor",
      floorTint: [0.72, 0.58, 0.44],
      wall: "panelling",
      wallTint: [0.62, 0.5, 0.38],
      ceilingTint: [0.62, 0.58, 0.5],
      trim: [0.14, 0.09, 0.06],
      lamp: [1.0, 0.74, 0.46],
      window: { dx: 3.5, w: 1.4, h: 1.9, sill: 0.8, cols: 2, rows: 3 },
      curtains: [0.18, 0.2, 0.12],
      fireplace: { dx: -2.8, width: 1.5, height: 1.1, tint: [0.7, 0.62, 0.58], lit: false },
      door: "right",
      rug: { tint: [0.3, 0.26, 0.22], at: [0.2, 0.3], size: [4.0, 2.6] },
      pendant: { at: [0.4, 2.95, -0.2], intensity: 4.8, range: 8, shade: 0.1 },
      pendantFixture: false,
      lamps: [{ at: [1.0, 1.52, -1.1], intensity: 2.4, range: 4, shade: 0.05 }],
    },
    kitchen: {
      floor: "kitchen_tiles",
      floorTint: [0.8, 0.78, 0.74],
      wall: "plaster",
      wallTint: [0.74, 0.7, 0.58],
      ceilingTint: [0.78, 0.76, 0.7],
      trim: [0.32, 0.28, 0.24],
      lamp: [1.0, 0.9, 0.7],
      window: { dx: 2.6, w: 1.6, h: 1.3, sill: 1.25, cols: 2, rows: 2 },
      door: "left",
      doorZ: 0.4,
      pendant: { at: [0, 2.55, -0.9], intensity: 4.2, range: 8, shade: 0.08 },
      shadeColor: [0.14, 0.2, 0.18],
    },
    conservatory: {
      floor: "terracotta",
      floorTint: [0.8, 0.7, 0.62],
      wall: "plaster",
      wallTint: [0.55, 0.62, 0.58],
      ceilingTint: [0.4, 0.46, 0.5],
      trim: [0.85, 0.84, 0.78],
      cornice: [0.85, 0.84, 0.78],
      lamp: [0.9, 0.95, 0.85],
      window: { dx: 0, w: 8.6, h: 2.7, sill: 0.55, cols: 8, rows: 3, glow: [0.008, 0.016, 0.035] },
      door: "left",
      pendant: { at: [0, 2.8, -0.6], intensity: 3.6, range: 8, shade: 0.09 },
      lamps: [{ at: [3.2, 0.5, 1.9], color: [1.0, 0.75, 0.45], intensity: 1.8, range: 4, shade: 0.07 }],
    },
  },
  table: [0.5, 0.36, 0.25],
  plinth: [0.34, 0.24, 0.17],
  pictureLight: 3.4,
  objects: {
    "dome.flask": { at: [0.7, 0.98, -0.9], scale: [0.09, 0.18, 0.09], color: [0.7, 0.72, 0.75], shape: "cylinder", metallic: 0.9 },
    "dome.log": { at: [-0.9, 0.83, -1.1], scale: [0.42, 0.05, 0.3], color: [0.45, 0.32, 0.2] },
    "dome.desk": { at: [-0.2, 0.82, -0.8], scale: [0.22, 0.03, 0.16], color: [0.9, 0.88, 0.8] },
    "dome.telescope": { at: [2.6, 1.6, -2.4], scale: [0.16, 1.2, 0.16], color: [0.75, 0.55, 0.25], shape: "cylinder", metallic: 0.85 },
    "library.drawer": { at: [-0.7, 0.86, -1.0], scale: [0.5, 0.1, 0.3], color: [0.3, 0.18, 0.1] },
    "library.coat": { at: [2.2, 0.78, -0.3], scale: [0.42, 0.62, 0.16], color: [0.2, 0.07, 0.09] },
    "library.fire": { at: [-2.8, 0.26, -3.2], scale: [0.9, 0.3, 0.3], color: [0.4, 0.14, 0.05], metallic: 0 },
    "kitchen.cabinet": { at: [-2.2, 1.6, -3.3], scale: [0.9, 0.9, 0.35], color: [0.38, 0.28, 0.18] },
    "kitchen.note": { at: [0.1, 0.82, -0.8], scale: [0.2, 0.02, 0.14], color: [0.95, 0.93, 0.86] },
    "kitchen.kettle": { at: [0.9, 0.93, -1.1], scale: [0.16, 0.13, 0.16], color: [0.72, 0.42, 0.26], shape: "sphere", metallic: 0.8 },
    "conservatory.planter": { at: [-1.9, 0.35, -0.4], scale: [0.45, 0.35, 0.45], color: [0.35, 0.22, 0.14], shape: "cylinder" },
    "conservatory.orchids": { at: [0.6, 0.98, -1.1], scale: [0.2, 0.2, 0.2], color: [0.85, 0.5, 0.75], shape: "sphere" },
  },
  furniture(room, x) {
    const out: Entity[] = [];
    if (room === "dome") {
      // Telescope mount: a brass column on a stone base under the clue tube.
      out.push(slab("room.dome.mount", "telescope mount", [x + 2.6, 0.5, -2.4], [0.5, 1.0, 0.5], surface("stone", { tint: [0.5, 0.5, 0.54], size: [0.5, 1.0] })));
      out.push(box("room.dome.axis", "telescope axis", [x + 2.6, 1.08, -2.4], [0.08, 0.3, 0.08], [0.7, 0.52, 0.24], 0.35, 0.9, Q0, "cylinder"));
      // A star chart pinned by the window.
      out.push(box("room.dome.chart", "star chart", [x - 3.4, 2.0, -3.44], [1.2, 0.9, 0.02], [0.1, 0.12, 0.22], 0.9));
      out.push(box("room.dome.chart.frame", "star chart frame", [x - 3.4, 2.0, -3.46], [1.28, 0.98, 0.02], [0.2, 0.14, 0.08], 0.6));
    }
    if (room === "library") {
      // Fire tools and a log basket beside the hearth.
      out.push(box("room.library.poker", "poker", [x - 1.75, 0.45, -3.1], [0.03, 0.9, 0.03], [0.12, 0.12, 0.12], 0.4, 0.8, Q0, "cylinder"));
      out.push(box("room.library.basket", "log basket", [x - 3.9, 0.2, -3.0], [0.2, 0.2, 0.2], [0.4, 0.28, 0.14], 0.9, 0, Q0, "cylinder"));
      // The bookshelf props are empty units; fill them.
      const shelfRows = [0.34, 0.76, 1.18, 1.6];
      out.push(...bookRows("room.library.books.a", [x - 0.3, 0, -3.3], shelfRows, 1.2, false, 3));
      out.push(...bookRows("room.library.books.b", [x + 1.5, 0, -3.3], shelfRows, 1.2, false, 7));
      out.push(...bookRows("room.library.books.c", [x - 4.55, 0, -1.2], shelfRows, 1.2, true, 11));
    }
    if (room === "kitchen") {
      // Worktop under the wall cabinet, a copper pan rail, a bread crock.
      out.push(slab("room.kitchen.worktop", "worktop", [x - 2.2, 0.45, -3.1], [2.0, 0.9, 0.6], surface("wood_table", { tint: [0.6, 0.5, 0.38], size: [2.0, 0.9] })));
      out.push(box("room.kitchen.rail", "pan rail", [x + 1.6, 2.3, -3.42], [1.8, 0.03, 0.03], [0.65, 0.45, 0.28], 0.3, 0.9, Q0, "cylinder"));
      for (let i = 0; i < 3; i++) out.push(box(`room.kitchen.pan${i}`, "copper pan", [x + 1.0 + i * 0.55, 2.02, -3.38], [0.14, 0.03, 0.14], [0.6, 0.32, 0.2], 0.3, 0.9, [Math.SQRT1_2, 0, 0, Math.SQRT1_2], "cylinder"));
      out.push(box("room.kitchen.crock", "bread crock", [x - 2.8, 1.02, -3.1], [0.16, 0.24, 0.16], [0.85, 0.82, 0.74], 0.5, 0, Q0, "cylinder"));
    }
    if (room === "conservatory") {
      // Iron glazing bars overhead and a tiled planter bed under the glass.
      for (let i = 0; i < 5; i++) out.push(box(`room.conservatory.rafter${i}`, "glazing bar", [x - 4 + i * 2, 3.52, -1.0], [0.06, 0.08, 5.2], [0.85, 0.84, 0.78], 0.6, 0.1));
      out.push(slab("room.conservatory.bed", "planter bed", [x - 3.2, 0.25, -2.9], [2.8, 0.5, 1.0], surface("brick", { tint: [0.8, 0.72, 0.66], size: [2.8, 0.5] })));
      out.push(box("room.conservatory.soil", "soil", [x - 3.2, 0.5, -2.9], [2.7, 0.02, 0.9], [0.14, 0.1, 0.07], 1));
    }
    return out;
  },
  skyLight: { name: "moonlight", color: [0.62, 0.72, 1.0], intensity: 1.5, dir: MOON },
  clearColor: [0.02, 0.025, 0.04],
  ambient: [0.12, 0.112, 0.12],
};

/** Lagos, 1957: terrazzo, louvred windows, painted plaster, valve glow. */
const DEAD_AIR: CaseLayout = {
  rooms: {
    lobby: {
      floor: "terrazzo",
      floorTint: [0.92, 0.88, 0.8],
      wall: "plaster",
      wallTint: [0.48, 0.62, 0.54],
      ceilingTint: [0.82, 0.82, 0.78],
      trim: [0.3, 0.22, 0.14],
      cornice: [0.86, 0.86, 0.82],
      lamp: [1.0, 0.84, 0.6],
      window: { dx: 3.1, w: 2.2, h: 1.5, sill: 1.0, cols: 2, rows: 6, glow: [0.04, 0.05, 0.09] },
      door: "left",
      doorZ: 1.4,
      doorColor: [0.3, 0.2, 0.12],
      rug: { surface: "carpet", tint: [0.55, 0.32, 0.16], at: [0, 0.5], size: [5.6, 3.0] },
      pendant: { at: [0, 2.85, -0.4], intensity: 6, range: 9, shade: 0.1 },
      lamps: [{ at: [2.35, 1.9, -2.35], intensity: 2.2, range: 4, shade: 0.05 }],
    },
    studio: {
      floor: "carpet",
      floorTint: [0.42, 0.38, 0.36],
      wall: "plaster",
      wallTint: [0.46, 0.36, 0.3],
      ceilingTint: [0.42, 0.4, 0.38],
      trim: [0.24, 0.17, 0.12],
      lamp: [1.0, 0.7, 0.44],
      window: null,
      door: "right",
      pendant: { at: [0, 2.6, -0.8], intensity: 4.5, range: 7, shade: 0.09 },
      lamps: [{ at: [0.95, 1.52, -1.1], intensity: 2.2, range: 3.5, shade: 0.05 }],
    },
    bandroom: {
      floor: "dark_planks",
      floorTint: [0.85, 0.75, 0.62],
      wall: "plaster",
      wallTint: [0.72, 0.58, 0.36],
      ceilingTint: [0.66, 0.62, 0.55],
      trim: [0.24, 0.16, 0.1],
      lamp: [1.0, 0.76, 0.46],
      window: { dx: -1.6, w: 1.6, h: 1.2, sill: 1.4, cols: 2, rows: 4, glow: [0.07, 0.1, 0.18] },
      door: "left",
      pendant: { at: [0.6, 2.8, -0.6], intensity: 5.2, range: 8, shade: 0.1 },
      lamps: [{ at: [1.4, 1.7, -2.6], color: [1.0, 0.8, 0.5], intensity: 1.8, range: 3.5, shade: 0.05 }],
    },
    engineering: {
      floor: "terrazzo",
      floorTint: [0.58, 0.58, 0.6],
      wall: "plaster",
      wallTint: [0.42, 0.5, 0.54],
      ceilingTint: [0.48, 0.48, 0.48],
      trim: [0.22, 0.22, 0.22],
      cornice: [0.5, 0.5, 0.5],
      lamp: [0.86, 0.92, 1.0],
      window: { dx: 3.4, w: 1.2, h: 1.0, sill: 1.7, cols: 1, rows: 4 },
      door: "right",
      pendant: { at: [0, 2.7, -0.9], intensity: 4.2, range: 8, shade: 0.1 },
    },
    office: {
      floor: "wood_floor",
      floorTint: [0.7, 0.56, 0.42],
      wall: "plaster",
      wallTint: [0.74, 0.68, 0.52],
      ceilingTint: [0.78, 0.76, 0.7],
      trim: [0.3, 0.2, 0.12],
      lamp: [1.0, 0.88, 0.62],
      window: { dx: 3.2, w: 1.8, h: 1.5, sill: 0.9, cols: 2, rows: 5, glow: [0.04, 0.05, 0.09] },
      door: "left",
      doorZ: 2.0,
      pendant: { at: [-0.8, 2.75, -0.3], intensity: 5, range: 8, shade: 0.1 },
      lamps: [{ at: [0.95, 1.52, -1.1], intensity: 2.2, range: 3.5, shade: 0.05 }],
    },
  },
  table: [0.46, 0.3, 0.18],
  plinth: [0.42, 0.3, 0.18],
  pictureLight: 3.0,
  objects: {
    "studio.mic": { at: [0.2, 1.15, -0.75], scale: [0.03, 0.42, 0.03], color: [0.82, 0.82, 0.85], shape: "cylinder", metallic: 0.95 },
    "studio.runsheet": { at: [-0.55, 0.78, -0.85], scale: [0.24, 0.01, 0.32], color: [0.93, 0.9, 0.8] },
    "studio.jacket": { at: [2.2, 0.75, -0.3], scale: [0.42, 0.66, 0.14], color: [0.8, 0.74, 0.58] },
    "studio.turntable": { at: [0.85, 0.8, -1.05], scale: [0.2, 0.02, 0.2], color: [0.08, 0.08, 0.09], shape: "cylinder", metallic: 0.3 },
    "engineering.bench": { at: [-0.4, 0.85, -1.1], scale: [0.8, 0.18, 0.4], color: [0.36, 0.3, 0.22] },
    "engineering.rack": { at: [2.6, 1.2, -3.1], scale: [1.0, 2.4, 0.6], color: [0.22, 0.24, 0.26], metallic: 0.6 },
    "engineering.ladder": { at: [-3.6, 1.6, -2.8], scale: [0.5, 3.2, 0.08], color: [0.45, 0.32, 0.2] },
    "office.ledger": { at: [-0.7, 0.8, -1.0], scale: [0.36, 0.06, 0.26], color: [0.26, 0.18, 0.32] },
    "office.memo": { at: [0.85, 0.77, -0.85], scale: [0.2, 0.01, 0.28], color: [0.95, 0.94, 0.88] },
    "office.basket": { at: [1.9, 0.18, -0.6], scale: [0.18, 0.18, 0.18], color: [0.55, 0.42, 0.24], shape: "cylinder" },
    "office.typewriter": { at: [0.1, 0.84, -1.05], scale: [0.4, 0.14, 0.3], color: [0.12, 0.12, 0.13], metallic: 0.5 },
    "bandroom.case": { at: [-1.9, 0.22, -0.4], scale: [0.6, 0.22, 0.38], color: [0.42, 0.2, 0.12] },
    "bandroom.piano": { at: [1.4, 1.42, -3.15], scale: [0.5, 0.04, 0.3], color: [0.92, 0.88, 0.78] },
    "bandroom.window": { at: [-1.6, 2.0, -3.5], scale: [1.56, 1.16, 0.03], color: [0.05, 0.07, 0.13], metallic: 0.2 },
  },
  furniture(room, x) {
    const out: Entity[] = [];
    if (room === "lobby") {
      out.push(slab("lobby.counter", "front desk", [x + 3.2, 0.55, -2.4], [2.4, 1.1, 0.7], surface("wood_table", { tint: [0.5, 0.34, 0.2], size: [2.4, 1.1] })));
      out.push(box("lobby.counter.top", "front desk top", [x + 3.2, 1.11, -2.4], [2.5, 0.03, 0.8], [0.08, 0.07, 0.07], 0.35, 0.1));
      out.push(box("lobby.sign", "station sign", [x - 1.0, 2.6, -3.44], [2.6, 0.5, 0.03], [0.12, 0.1, 0.08], 0.6));
      out.push(box("lobby.sign.letters", "station sign", [x - 1.0, 2.6, -3.42], [2.2, 0.2, 0.01], [0.78, 0.62, 0.3], 0.35, 0.85));
    }
    if (room === "studio") {
      out.push(box("studio.felt", "felt panels", [x, 1.9, -3.45], [8.0, 2.4, 0.08], [0.22, 0.16, 0.12], 0.98));
      for (let i = 0; i < 6; i++) out.push(box(`studio.felt.rib${i}`, "felt panel rib", [x - 3.6 + i * 1.44, 1.9, -3.4], [0.05, 2.3, 0.03], [0.1, 0.08, 0.07], 0.9));
      out.push(box("studio.onair", "ON AIR lamp", [x - 2.0, 2.9, -3.35], [0.5, 0.18, 0.06], [0.5, 0.06, 0.04], 0.4, 0, Q0, "box", [1.4, 0.12, 0.05]));
      out.push(box("studio.glass", "control-room glass", [x + 4.78, 1.7, -0.6], [0.04, 1.2, 2.6], [0.1, 0.14, 0.18], 0.05, 0.1, Q0, "box", [0.02, 0.03, 0.05]));
    }
    if (room === "bandroom") {
      out.push(box("bandroom.upright", "upright piano", [x + 1.4, 0.7, -3.1], [1.5, 1.4, 0.55], [0.1, 0.06, 0.04], 0.3, 0.05));
      out.push(box("bandroom.keys", "piano keys", [x + 1.4, 0.78, -2.8], [1.2, 0.03, 0.14], [0.92, 0.9, 0.84], 0.4));
      out.push(box("bandroom.drum", "conga drum", [x - 0.2, 0.42, 1.4], [0.22, 0.42, 0.22], [0.5, 0.3, 0.14], 0.6, 0, Q0, "cylinder"));
      out.push(box("bandroom.drum2", "conga drum", [x + 0.3, 0.38, 1.6], [0.2, 0.38, 0.2], [0.46, 0.26, 0.12], 0.6, 0, Q0, "cylinder"));
    }
    if (room === "engineering") {
      for (let i = 0; i < 3; i++) out.push(box(`engineering.valve${i}`, "valve", [x + 2.3 + i * 0.3, 2.0, -2.75], [0.06, 0.12, 0.06], [0.6, 0.35, 0.2], 0.3, 0.2, Q0, "cylinder", [1.4, 0.55, 0.12]));
      out.push(slab("engineering.hookboard", "hook board", [x - 0.4, 1.8, -3.45], [1.4, 0.8, 0.05], surface("panelling", { tint: [0.6, 0.5, 0.36], size: [1.4, 0.8] })));
      out.push(box("engineering.conduit", "conduit", [x, 3.3, -3.4], [9.6, 0.05, 0.05], [0.4, 0.4, 0.42], 0.4, 0.8, Q0, "cylinder"));
    }
    if (room === "office") {
      out.push(box("office.letters", "pile of letters", [x - 2.8, 0.82, 0.6], [0.6, 0.1, 0.4], [0.9, 0.88, 0.8], 0.9));
      out.push(box("office.painting", "painting of the lagoon", [x - 0.5, 2.2, -3.45], [1.6, 0.9, 0.04], [0.36, 0.5, 0.56], 0.8));
      out.push(box("office.painting.frame", "painting frame", [x - 0.5, 2.2, -3.47], [1.72, 1.02, 0.03], [0.5, 0.36, 0.14], 0.4, 0.6));
    }
    return out;
  },
  skyLight: { name: "night over the lagoon", color: [0.62, 0.66, 0.9], intensity: 1.3, dir: MOON },
  clearColor: [0.03, 0.028, 0.04],
  ambient: [0.11, 0.105, 0.11],
};

const LAYOUTS: Record<string, CaseLayout> = { wrenfield: WRENFIELD, deadair: DEAD_AIR };

export function layoutFor(caseId: string): CaseLayout {
  return LAYOUTS[caseId] ?? WRENFIELD;
}
