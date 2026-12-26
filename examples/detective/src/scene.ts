/**
 * A case's building: its five rooms side by side along +X, one camera per
 * room, and the four suspects as framed painted portraits standing on plinths
 * in the interview room. Rooms are dressed from the case's layout
 * (scene-layouts.ts): scanned PBR surfaces on the floor, walls and ceiling,
 * a window cut into the back wall that the moonlight (the one shadow-casting
 * light) falls through, skirting and cornice, a door, optional fireplace and
 * rug, and warm lamps. glTF furniture is added separately by props.ts once the
 * renderer is up, because the scene graph only needs the entities.
 */
import { Tag, type Entity, type EntityId, type MaterialRef, type SceneSpec, type Vec3, type Quat } from "@mnemopay/augengine";
import { assetUrl } from "./asset-url.js";
import { lookAtTransform } from "@mnemopay/augengine/runtime/live";
import type { CaseDef, RoomId, SuspectId } from "@mnemopay/augengine-detective";
import { layoutFor, type RoomDressing, type Shape } from "./scene-layouts.js";
import { plain, surface } from "./surfaces.js";

export const ROOM_SPACING = 14;
/** Inside width (x) and the back wall's z of every room; rooms are open to the front. */
export const ROOM_W = 10;
export const BACK_Z = -3.6;
export const WALL_H = 3.6;
const WALL_T = 0.2;
/** The floor and ceiling run past the camera so a wide fit never shows their edge. */
const FLOOR_Z0 = -4;
const FLOOR_Z1 = 6;

const id = (s: string) => s as EntityId;
const Q0: Quat = [0, 0, 0, 1];

export function roomX(c: CaseDef, room: RoomId): number {
  return c.rooms.findIndex((r) => r.id === room) * ROOM_SPACING;
}

export const CLOSEUP_CAMERA = id("cam.closeup");

export function cameraId(room: RoomId): EntityId {
  return id(`cam.${room}`);
}

export function headId(s: SuspectId): EntityId {
  return id(`head.${s}`);
}

export function objectEntityId(objectId: string): EntityId {
  return id(`obj.${objectId}`);
}

export function yawQuat(yaw: number): Quat {
  return [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
}

/** Rotation that makes a light's local −Z travel along `dir` (lights.ts convention). */
export function aimQuat(from: Vec3, dir: Vec3): Quat {
  return lookAtTransform(from, [from[0] + dir[0], from[1] + dir[1], from[2] + dir[2]], Math.abs(dir[1]) > 0.98 ? [0, 0, -1] : [0, 1, 0]).rotation;
}

/** A primitive with an explicit material. */
export function slab(name: string, label: string, pos: Vec3, scale: Vec3, material: MaterialRef, rot: Quat = Q0, shape: Shape = "box"): Entity {
  return {
    id: id(name),
    name: label,
    components: {
      [Tag.Transform]: { position: pos, rotation: rot, scale, parent: null },
      [Tag.Mesh]: { geometry: { kind: "primitive", shape }, material, visible: true },
    },
  };
}

/** Flat-coloured primitive (clue objects, trim, metal). */
export function box(
  name: string,
  label: string,
  pos: Vec3,
  scale: Vec3,
  color: Vec3,
  roughness = 0.7,
  metallic = 0.02,
  rot: Quat = Q0,
  shape: Shape = "box",
  emissive?: Vec3,
): Entity {
  return slab(name, label, pos, scale, plain(color, roughness, metallic, emissive), rot, shape);
}

export function light(name: string, pos: Vec3, color: Vec3, intensity: number, range: number): Entity {
  return {
    id: id(name),
    name,
    components: {
      [Tag.Transform]: { position: pos, rotation: Q0, scale: [1, 1, 1], parent: null },
      [Tag.Light]: { kind: "point", color, intensity, range },
    },
  };
}

export function spot(name: string, pos: Vec3, target: Vec3, color: Vec3, intensity: number, range: number, innerConeRad = 0.35, outerConeRad = 0.6): Entity {
  const dir: Vec3 = [target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]];
  const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  return {
    id: id(name),
    name,
    components: {
      [Tag.Transform]: { position: pos, rotation: aimQuat(pos, [dir[0] / l, dir[1] / l, dir[2] / l]), scale: [1, 1, 1], parent: null },
      [Tag.Light]: { kind: "spot", color, intensity, range, innerConeRad, outerConeRad },
    },
  };
}

/** A lamp: a small glowing shade plus the point light inside it. */
export function lamp(name: string, pos: Vec3, color: Vec3, intensity: number, range: number, shadeRadius = 0.09): Entity[] {
  return [
    slab(`${name}.glow`, `${name} glow`, pos, [shadeRadius, shadeRadius, shadeRadius], plain([1, 0.92, 0.8], 0.6, 0, [color[0] * 3.2, color[1] * 3.2, color[2] * 3.2]), Q0, "sphere"),
    light(name, pos, color, intensity, range),
  ];
}

/**
 * Rows of books for an empty shelf unit: `rows` shelf heights, spines along
 * x (or along z when `alongZ`), varied colours and heights so they read as a
 * library rather than a bar chart.
 */
export function bookRows(prefix: string, centre: Vec3, rows: number[], span: number, alongZ = false, seed = 1): Entity[] {
  const palette: Vec3[] = [[0.42, 0.1, 0.08], [0.1, 0.22, 0.14], [0.1, 0.12, 0.3], [0.3, 0.18, 0.08], [0.55, 0.4, 0.12], [0.08, 0.07, 0.07], [0.7, 0.62, 0.48], [0.26, 0.08, 0.2]];
  const out: Entity[] = [];
  let n = seed;
  const rnd = () => ((n = (n * 9301 + 49297) % 233280) / 233280);
  rows.forEach((y, r) => {
    let u = -span / 2;
    let i = 0;
    while (u < span / 2 - 0.05) {
      const w = 0.04 + rnd() * 0.05;
      const h = 0.2 + rnd() * 0.1;
      const c = palette[Math.floor(rnd() * palette.length)]!;
      const pos: Vec3 = alongZ ? [centre[0], centre[1] + y + h / 2, centre[2] + u + w / 2] : [centre[0] + u + w / 2, centre[1] + y + h / 2, centre[2]];
      out.push(slab(`${prefix}.r${r}.b${i++}`, "books", pos, alongZ ? [0.2, h, w] : [w, h, 0.2], plain(c, 0.85)));
      u += w + 0.004;
    }
  });
  return out;
}

// ── room shell ───────────────────────────────────────────────────────────

function wallPiece(name: string, label: string, d: RoomDressing, cx: number, cy: number, w: number, h: number, z: number, rot: Quat = Q0, sideWall = false): Entity {
  // The visible face of a back wall maps u→x, v→y; a side wall's visible face maps u→z, v→y (cube UV layout).
  const mat = surface(d.wall, { tint: d.wallTint, size: [w, h] });
  const scale: Vec3 = sideWall ? [WALL_T, h, w] : [w, h, WALL_T];
  return slab(name, label, [cx, cy, z], scale, mat, rot);
}

/** Back wall with a window opening (four pieces), or one solid piece. */
function backWall(room: RoomId, x: number, d: RoomDressing): Entity[] {
  const out: Entity[] = [];
  const win = d.window;
  if (!win) {
    out.push(wallPiece(`room.${room}.back`, `${room} back wall`, d, x, WALL_H / 2, ROOM_W, WALL_H, BACK_Z));
    return out;
  }
  const wx = x + win.dx;
  const left = wx - win.w / 2;
  const right = wx + win.w / 2;
  const top = win.sill + win.h;
  const x0 = x - ROOM_W / 2;
  const x1 = x + ROOM_W / 2;
  out.push(wallPiece(`room.${room}.back.l`, `${room} back wall`, d, (x0 + left) / 2, WALL_H / 2, left - x0, WALL_H, BACK_Z));
  out.push(wallPiece(`room.${room}.back.r`, `${room} back wall`, d, (right + x1) / 2, WALL_H / 2, x1 - right, WALL_H, BACK_Z));
  out.push(wallPiece(`room.${room}.back.top`, `${room} back wall`, d, wx, (top + WALL_H) / 2, win.w, WALL_H - top, BACK_Z));
  out.push(wallPiece(`room.${room}.back.sill`, `${room} back wall`, d, wx, win.sill / 2, win.w, win.sill, BACK_Z));
  // Night outside: a dark pane with a hint of moonlit sky, so the opening never reads as a hole in the set.
  out.push(slab(`room.${room}.window.glass`, `${room} window`, [wx, win.sill + win.h / 2, BACK_Z - 0.06], [win.w, win.h, 0.02], plain([0.02, 0.03, 0.06], 0.55, 0, win.glow ?? [0.012, 0.02, 0.045])));
  // Frame, mullions and sill board in the room's trim colour.
  const trim = plain(d.trim, 0.55, 0.02);
  const f = 0.07;
  out.push(slab(`room.${room}.window.frame.l`, "window frame", [left - f / 2, win.sill + win.h / 2, BACK_Z + 0.04], [f, win.h + 2 * f, 0.1], trim));
  out.push(slab(`room.${room}.window.frame.r`, "window frame", [right + f / 2, win.sill + win.h / 2, BACK_Z + 0.04], [f, win.h + 2 * f, 0.1], trim));
  out.push(slab(`room.${room}.window.frame.t`, "window frame", [wx, top + f / 2, BACK_Z + 0.04], [win.w + 2 * f, f, 0.1], trim));
  out.push(slab(`room.${room}.window.sillboard`, "window sill", [wx, win.sill - 0.02, BACK_Z + 0.12], [win.w + 2 * f + 0.1, 0.05, 0.3], trim));
  const cols = win.cols ?? Math.max(1, Math.round(win.w / 0.6));
  const rows = win.rows ?? Math.max(1, Math.round(win.h / 0.6));
  for (let i = 1; i < cols; i++) out.push(slab(`room.${room}.window.mullion.v${i}`, "mullion", [left + (win.w * i) / cols, win.sill + win.h / 2, BACK_Z], [0.035, win.h, 0.06], trim));
  for (let j = 1; j < rows; j++) out.push(slab(`room.${room}.window.mullion.h${j}`, "mullion", [wx, win.sill + (win.h * j) / rows, BACK_Z], [win.w, 0.035, 0.06], trim));
  if (d.curtains) {
    const cm = plain(d.curtains, 0.95, 0);
    const ch = top + 0.25;
    out.push(slab(`room.${room}.curtain.l`, "curtain", [left - 0.3, ch / 2, BACK_Z + 0.22], [0.55, ch, 0.14], cm));
    out.push(slab(`room.${room}.curtain.r`, "curtain", [right + 0.3, ch / 2, BACK_Z + 0.22], [0.55, ch, 0.14], cm));
    out.push(slab(`room.${room}.pelmet`, "pelmet", [wx, ch + 0.08, BACK_Z + 0.22], [win.w + 1.3, 0.18, 0.16], cm));
  }
  return out;
}

function fireplace(room: RoomId, x: number, d: RoomDressing): Entity[] {
  const fp = d.fireplace;
  if (!fp) return [];
  const fx = x + fp.dx;
  const z = BACK_Z + WALL_T / 2 + 0.18; // surround stands proud of the wall
  const brick = surface("brick", { tint: fp.tint ?? [0.85, 0.75, 0.68], size: [0.5, 1.3] });
  const shelf = surface("wood_table", { tint: [0.45, 0.32, 0.22], size: [2.0, 0.4] });
  const hearth = surface("stone", { tint: [0.6, 0.58, 0.55], size: [2.0, 0.8] });
  const ow = fp.width ?? 1.1; // opening width
  const oh = fp.height ?? 0.95;
  const jamb = 0.32;
  return [
    slab(`room.${room}.fire.jamb.l`, "fireplace", [fx - ow / 2 - jamb / 2, oh / 2, z], [jamb, oh, 0.36], brick),
    slab(`room.${room}.fire.jamb.r`, "fireplace", [fx + ow / 2 + jamb / 2, oh / 2, z], [jamb, oh, 0.36], brick),
    slab(`room.${room}.fire.lintel`, "fireplace", [fx, oh + 0.18, z], [ow + 2 * jamb, 0.36, 0.36], brick),
    slab(`room.${room}.fire.back`, "firebox", [fx, oh / 2, BACK_Z + WALL_T / 2 - 0.02], [ow, oh, 0.04], plain([0.03, 0.025, 0.02], 0.95)),
    slab(`room.${room}.fire.mantel`, "mantelpiece", [fx, oh + 0.4, z + 0.05], [ow + 2 * jamb + 0.3, 0.08, 0.46], shelf),
    slab(`room.${room}.fire.hearth`, "hearth", [fx, 0.02, z + 0.45], [ow + 2 * jamb + 0.3, 0.04, 0.8], hearth),
    slab(`room.${room}.fire.grate`, "grate", [fx, 0.12, BACK_Z + 0.26], [ow - 0.3, 0.22, 0.24], plain([0.08, 0.07, 0.06], 0.6, 0.6)),
    ...(fp.lit === false
      ? []
      : [
          slab(`room.${room}.fire.flame`, "fire", [fx, 0.3, BACK_Z + 0.22], [ow - 0.6, 0.2, 0.1], plain([1, 0.45, 0.1], 1, 0, [3.2, 1.1, 0.2])),
          slab(`room.${room}.fire.embers`, "embers", [fx, 0.17, BACK_Z + 0.3], [ow - 0.4, 0.05, 0.18], plain([1, 0.3, 0.05], 1, 0, [2.0, 0.45, 0.06])),
          slab(`room.${room}.fire.log1`, "log", [fx - 0.12, 0.22, BACK_Z + 0.3], [0.07, 0.3, 0.07], plain([0.12, 0.08, 0.05], 0.9), [0, 0, Math.SQRT1_2, Math.SQRT1_2], "cylinder"),
          slab(`room.${room}.fire.log2`, "log", [fx + 0.1, 0.2, BACK_Z + 0.36], [0.06, 0.28, 0.06], plain([0.14, 0.09, 0.05], 0.9), [0, 0, Math.SQRT1_2, Math.SQRT1_2], "cylinder"),
          light(`room.${room}.fire.light`, [fx, 0.55, BACK_Z + 0.75], [1.0, 0.52, 0.22], fp.intensity ?? 3.2, 5.5),
        ]),
  ];
}

function doorway(room: RoomId, x: number, d: RoomDressing): Entity[] {
  const side = d.door ?? "left";
  if (side === "none") return [];
  const sx = side === "left" ? x - ROOM_W / 2 + WALL_T / 2 + 0.02 : x + ROOM_W / 2 - WALL_T / 2 - 0.02;
  const inward = side === "left" ? 1 : -1;
  const z = d.doorZ ?? 1.2;
  const w = 0.95;
  const h = 2.1;
  const trim = plain(d.trim, 0.5, 0.02);
  const panel = plain(d.doorColor ?? [0.16, 0.1, 0.06], 0.45, 0.02);
  return [
    slab(`room.${room}.door`, "door", [sx + inward * 0.03, h / 2, z], [0.06, h, w], panel),
    slab(`room.${room}.door.jamb.a`, "door frame", [sx + inward * 0.06, h / 2, z - w / 2 - 0.05], [0.12, h + 0.1, 0.1], trim),
    slab(`room.${room}.door.jamb.b`, "door frame", [sx + inward * 0.06, h / 2, z + w / 2 + 0.05], [0.12, h + 0.1, 0.1], trim),
    slab(`room.${room}.door.head`, "door frame", [sx + inward * 0.06, h + 0.05, z], [0.12, 0.1, w + 0.2], trim),
    slab(`room.${room}.door.knob`, "door knob", [sx + inward * 0.09, 1.0, z + w / 2 - 0.12], [0.05, 0.05, 0.05], plain([0.8, 0.65, 0.3], 0.3, 0.9), Q0, "sphere"),
  ];
}

function trimRuns(room: RoomId, x: number, d: RoomDressing): Entity[] {
  const skirt = plain(d.trim, 0.55, 0.02);
  const cornice = plain(d.cornice ?? [0.9, 0.87, 0.8], 0.8, 0);
  const inner = ROOM_W / 2 - WALL_T / 2;
  const depth = FLOOR_Z1 - BACK_Z;
  const zMid = (BACK_Z + FLOOR_Z1) / 2;
  return [
    slab(`room.${room}.skirting.back`, "skirting", [x, 0.08, BACK_Z + WALL_T / 2 + 0.02], [ROOM_W, 0.16, 0.04], skirt),
    slab(`room.${room}.skirting.l`, "skirting", [x - inner + 0.02, 0.08, zMid], [0.04, 0.16, depth], skirt),
    slab(`room.${room}.skirting.r`, "skirting", [x + inner - 0.02, 0.08, zMid], [0.04, 0.16, depth], skirt),
    slab(`room.${room}.cornice.back`, "cornice", [x, WALL_H - 0.07, BACK_Z + WALL_T / 2 + 0.035], [ROOM_W, 0.14, 0.07], cornice),
    slab(`room.${room}.cornice.l`, "cornice", [x - inner + 0.035, WALL_H - 0.07, zMid], [0.07, 0.14, depth], cornice),
    slab(`room.${room}.cornice.r`, "cornice", [x + inner - 0.035, WALL_H - 0.07, zMid], [0.07, 0.14, depth], cornice),
  ];
}

function buildRoom(c: CaseDef, room: RoomId): Entity[] {
  const layout = layoutFor(c.id);
  const x = roomX(c, room);
  const d = layout.rooms[room] ?? layout.rooms[c.interviewRoom]!;
  const depth = FLOOR_Z1 - FLOOR_Z0;
  const zc = (FLOOR_Z0 + FLOOR_Z1) / 2;
  const sideDepth = FLOOR_Z1 - BACK_Z;
  const sideZ = (BACK_Z + FLOOR_Z1) / 2;
  const out: Entity[] = [
    // Floor: the top face maps u→x, v→z. Ceiling: the underside maps the same way.
    slab(`room.${room}.floor`, `${room} floor`, [x, -0.05, zc], [ROOM_W, 0.1, depth], surface(d.floor, { tint: d.floorTint, size: [ROOM_W, depth], roughness: d.floorRoughness })),
    slab(`room.${room}.ceiling`, `${room} ceiling`, [x, WALL_H + 0.05, zc], [ROOM_W, 0.1, depth], surface("ceiling", { tint: d.ceilingTint, size: [ROOM_W, depth] })),
    ...backWall(room, x, d),
    wallPiece(`room.${room}.left`, `${room} left wall`, d, x - ROOM_W / 2 + WALL_T / 2, WALL_H / 2, sideDepth, WALL_H, sideZ, Q0, true),
    wallPiece(`room.${room}.right`, `${room} right wall`, d, x + ROOM_W / 2 - WALL_T / 2, WALL_H / 2, sideDepth, WALL_H, sideZ, Q0, true),
    ...trimRuns(room, x, d),
    ...doorway(room, x, d),
    ...fireplace(room, x, d),
  ];
  if (d.rug) {
    const r = d.rug;
    out.push(slab(`room.${room}.rug`, "rug", [x + r.at[0], 0.012, r.at[1]], [r.size[0], 0.024, r.size[1]], surface(r.surface ?? "rug", { tint: r.tint, size: r.size })));
  }
  // Ceiling light: the room's main warm source, hung from the centre.
  const pendant = d.pendant ?? { at: [0, 2.95, -0.5], intensity: 6, range: 9 };
  const px: Vec3 = [x + pendant.at[0], pendant.at[1], pendant.at[2]];
  out.push(...lamp(`room.${room}.pendant`, px, d.lamp, pendant.intensity ?? 6, pendant.range ?? 9, pendant.shade ?? 0.07));
  if (d.pendantFixture !== false) {
    // A cord from the ceiling and a dark shade over the bulb, so the light has a fixture (rooms with a chandelier prop skip this).
    const shadeTop = px[1] + 0.16;
    out.push(slab(`room.${room}.pendant.cord`, "cord", [px[0], (shadeTop + WALL_H) / 2, px[2]], [0.012, WALL_H - shadeTop, 0.012], plain([0.08, 0.07, 0.06], 0.8)));
    out.push(slab(`room.${room}.pendant.shade`, "shade", [px[0], px[1] + 0.09, px[2]], [0.22, 0.08, 0.22], plain(d.shadeColor ?? [0.16, 0.12, 0.09], 0.7, 0.1), Q0, "cylinder"));
  }
  for (const [i, l] of (d.lamps ?? []).entries()) out.push(...lamp(`room.${room}.lamp${i}`, [x + l.at[0], l.at[1], l.at[2]], l.color ?? d.lamp, l.intensity ?? 3, l.range ?? 5, l.shade ?? 0.08));
  // A table in every searchable room where the objects rest (desk, counter, bench...).
  if (room !== c.interviewRoom) {
    out.push(slab(`room.${room}.table`, `${room} table`, [x, 0.38, -1.0], [2.6, 0.76, 0.9], surface("wood_table", { tint: layout.table ?? [0.55, 0.4, 0.28], size: [2.6, 0.9] })));
  }
  out.push(...layout.furniture(room, x));
  for (const o of c.objects.filter((ob) => ob.room === room)) {
    const l = layout.objects[o.id];
    if (!l) continue;
    out.push(box(objectEntityId(o.id), o.name, [x + l.at[0], l.at[1], l.at[2]], l.scale, l.color, 0.5, l.metallic ?? 0.05, Q0, l.shape ?? "box"));
  }
  // Camera: standing in the doorway, looking at the table. The interview room's camera is refitted to the screen at runtime.
  const camPos: Vec3 = room === c.interviewRoom ? [x, 1.62, 2.3] : [x + 0.4, 1.65, 2.4];
  const target: Vec3 = room === c.interviewRoom ? [x, 1.2, -0.6] : [x - 0.1, 0.85, -1.3];
  out.push({
    id: cameraId(room),
    name: `${room} camera`,
    components: {
      [Tag.Transform]: { position: camPos, rotation: lookAtTransform(camPos, target, [0, 1, 0]).rotation, scale: [1, 1, 1], parent: null },
      [Tag.Camera]: { fovY: 0.95, near: 0.05, far: 80, active: room === c.interviewRoom },
    },
  });
  return out;
}

/**
 * Pseudo-URL of a suspect's canvas. Nothing is fetched from it: main.ts
 * builds the quad in code and registers it under the key this geometry
 * resolves to (see portraits.ts), then paints the portrait WebP onto it.
 */
export function canvasUrl(c: CaseDef, sid: SuspectId): string {
  return assetUrl(`/portraits/${c.assetPrefix}${sid}/canvas`);
}

/** Painted area of a portrait in metres (the portraits are 3:4). */
export const CANVAS_SIZE: [number, number] = [0.6, 0.8];
/** Half-extents of the unit canvas quad in its own units (scaled by CANVAS_SIZE on the entity). */
export const PORTRAIT_HALF: [number, number, number] = [0.5, 0.5, 0.02];
/** Frame border around the canvas: gilt lip, then dark wood. */
const LIP = 0.025;
const FRAME = 0.06;
const PLINTH_TOP = 1.0;
/** Distance between portrait centres. Tight enough that the whole row fits between the side panels. */
export const PORTRAIT_SPACING = 0.9;
/** Half the width of the portrait row, outer frame edges included (metres). */
export const PORTRAIT_ROW_HALF = 1.5 * PORTRAIT_SPACING + CANVAS_SIZE[0] / 2 + FRAME;
const PORTRAIT_Z = -0.9;
/** Centre height of the canvas: the frame's foot rests on the plinth. */
const PORTRAIT_Y = PLINTH_TOP + CANVAS_SIZE[1] / 2 + FRAME;

/** Centre of a suspect's portrait (the close-up camera frames this). */
export function headPosition(c: CaseDef, sid: SuspectId): Vec3 {
  const i = c.suspectOrder.indexOf(sid);
  return [roomX(c, c.interviewRoom) + (i - 1.5) * PORTRAIT_SPACING, PORTRAIT_Y, PORTRAIT_Z];
}

/** Centre of the portrait row, the point the interview camera frames. */
export function portraitRowCenter(c: CaseDef): Vec3 {
  return [roomX(c, c.interviewRoom), PORTRAIT_Y, PORTRAIT_Z];
}

/** Every entity that belongs to a suspect (canvas, frame, plinth, name plate) — used for click picking. */
export function suspectEntityIds(sid: SuspectId): EntityId[] {
  return [headId(sid), id(`portrait.${sid}.lip`), id(`portrait.${sid}.frame`), id(`portrait.${sid}.plinth`), id(`portrait.${sid}.plate`)];
}

/**
 * Each suspect is a framed painting standing on a plinth in the interview
 * room, turned toward the doorway, with its own brass picture light.
 * The canvas is the pickable "head".
 */
function buildSuspects(c: CaseDef): Entity[] {
  const x = roomX(c, c.interviewRoom);
  const layout = layoutFor(c.id);
  const out: Entity[] = [];
  for (const sid of c.suspectOrder) {
    const s = c.suspects[sid]!;
    const pos: Vec3 = headPosition(c, sid);
    const yaw = Math.atan2(x - pos[0], 3.2 - pos[2]) * 0.7;
    const rot = yawQuat(yaw);
    const fwd: Vec3 = [Math.sin(yaw), 0, Math.cos(yaw)];
    const back = (d: number): Vec3 => [pos[0] - fwd[0] * d, pos[1], pos[2] - fwd[2] * d];
    const [, accent] = s.palette;
    const [w, h] = CANVAS_SIZE;
    out.push({
      id: headId(sid),
      name: s.name,
      components: {
        [Tag.Transform]: { position: pos, rotation: rot, scale: [w, h, 1], parent: null },
        [Tag.Mesh]: {
          geometry: { kind: "gltf", url: canvasUrl(c, sid), primitiveIndex: 0 },
          material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 0.9 },
          visible: true,
        },
      },
    });
    // Gilt lip just behind the canvas, dark wood frame behind that (front faces stepped back so nothing z-fights).
    out.push(box(`portrait.${sid}.lip`, `${s.name} frame lip`, back(0.03), [w + 2 * LIP, h + 2 * LIP, 0.05], [0.72, 0.56, 0.26], 0.3, 0.85, rot));
    out.push(box(`portrait.${sid}.frame`, `${s.name} frame`, back(0.05), [w + 2 * FRAME, h + 2 * FRAME, 0.07], [0.11, 0.07, 0.045], 0.5, 0.05, rot));
    out.push(slab(`portrait.${sid}.plinth`, `${s.name} plinth`, [pos[0], PLINTH_TOP / 2, pos[2]], [0.46, PLINTH_TOP, 0.34], surface("wood_table", { tint: layout.plinth ?? [0.3, 0.22, 0.16], size: [0.46, 1.0] }), rot));
    out.push(box(`portrait.${sid}.plinth.cap`, `${s.name} plinth cap`, [pos[0], PLINTH_TOP + 0.015, pos[2]], [0.52, 0.03, 0.4], [0.2, 0.15, 0.1], 0.45, 0.05, rot));
    // Brass name plate in the suspect's accent colour on the plinth's face.
    out.push(box(`portrait.${sid}.plate`, `${s.name} plate`, [pos[0] + fwd[0] * 0.175, PLINTH_TOP - 0.16, pos[2] + fwd[2] * 0.175], [0.26, 0.06, 0.012], accent, 0.35, 0.7, rot));
    // Picture light: a brass hood on the frame's top edge and a warm spot washing down the canvas.
    const hoodPos: Vec3 = [pos[0] + fwd[0] * 0.12, pos[1] + h / 2 + FRAME + 0.08, pos[2] + fwd[2] * 0.12];
    // (unit cylinder is radius 1 × height 2, so this is a 0.32 m brass tube lying along the frame)
    out.push(box(`portrait.${sid}.hood`, `${s.name} picture light`, hoodPos, [0.3, 0.025, 0.05], [0.78, 0.62, 0.3], 0.3, 0.9, rot));
    const lightPos: Vec3 = [pos[0] + fwd[0] * 0.3, pos[1] + h / 2 + 0.02, pos[2] + fwd[2] * 0.3];
    out.push(spot(`portrait.${sid}.spot`, lightPos, [pos[0], pos[1] - h * 0.35, pos[2]], [1.0, 0.86, 0.66], layout.pictureLight ?? 3.2, 2.6, 0.5, 0.85));
  }
  return out;
}

export function buildCaseSpec(c: CaseDef): SceneSpec {
  const layout = layoutFor(c.id);
  const entities: Entity[] = [];
  for (const r of c.rooms) entities.push(...buildRoom(c, r.id));
  entities.push(...buildSuspects(c));
  entities.push({
    id: CLOSEUP_CAMERA,
    name: "dialogue close-up",
    components: {
      [Tag.Transform]: { position: [0, 1.6, 2], rotation: Q0, scale: [1, 1, 1], parent: null },
      [Tag.Camera]: { fovY: 0.6, near: 0.05, far: 60, active: false },
    },
  });
  // The night outside: one directional light through every window. It is the brightest directional, so it owns the shadow map.
  const sky = layout.skyLight;
  const skyPos: Vec3 = [0, 10, 5];
  entities.push({
    id: id("sky-light"),
    name: sky.name,
    components: {
      [Tag.Transform]: { position: skyPos, rotation: aimQuat(skyPos, sky.dir), scale: [1, 1, 1], parent: null },
      [Tag.Light]: { kind: "directional", color: sky.color, intensity: sky.intensity },
    },
  });
  return {
    schemaVersion: 1,
    source: { kind: "authored", path: `examples/detective/${c.id}` },
    entities,
    defaultCamera: cameraId(c.interviewRoom),
    environment: { kind: "color", color: layout.clearColor },
  };
}
