/**
 * Night-market stage kit (opt-in): set dressing for a neon-lit street at night, built from engine
 * primitives so it costs a handful of instanced draws. Generic pieces any street game can use:
 *
 *   StageKit            creates and tracks entities (boxes, cylinders, spheres, point lights) so
 *                       a level can be cleared in one call; bake() merges every static matte
 *                       piece into ONE vertex-coloured mesh (low-poly spheres / cylinders) - a
 *                       few hundred entities become one draw and far fewer triangles
 *   marketStall()       table, crates of goods, poles, a sagging two-panel tarp, a hanging bulb
 *   bulbString()        festoon bulbs strung between two points with a catenary sag
 *   crateStack(), puddle(), neonSign() (emissive frame + text texture if given)
 *   WetReflections      emissive streaks on the wet ground under each light / sign, re-aimed at the
 *                       camera every frame (a reflection stretches toward the viewer) - the cheap
 *                       version of screen-space reflections on wet asphalt
 *   steamSpec()         particle-emitter options (renderer addParticleEmitter, SMOKE base) for
 *                       grill smoke / drain steam
 *   lightPool(), halo(), lightCone()   (opt-in, world pass) soft ADDITIVE glow: a pool of lamp
 *                       light on the ground, a glow on a wall behind a sign, a haze cone under a
 *                       lamp - vertex-coloured falloff, merged by bake() into ONE additive mesh, so
 *                       a street can show far more lamps than the renderer's 8 real lights
 *   bakeTexturedBatch() (opt-in) many placed copies of textured meshes that share ONE texture (an
 *                       atlas of image-to-3D props, or painted cut-out cards) as one mesh, one draw
 *   flatCard()          a standing textured quad (a painted cut-out) as a bakeTexturedBatch source
 *
 * Colours are linear RGB. Nothing here names a real business or place.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";

type Rgb = readonly [number, number, number];

export interface KitBoxOpts { metallic?: number; roughness?: number; emissive?: Rgb | undefined; rotY?: number; rotX?: number; rotZ?: number; texture?: string; unlit?: boolean }

const qYXZ = (y: number, x: number, z: number): [number, number, number, number] => {
  // q = qy * qx * qz
  const cy = Math.cos(y / 2), sy = Math.sin(y / 2), cx = Math.cos(x / 2), sx = Math.sin(x / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2);
  const a: [number, number, number, number] = [cy * sx, sy * cx, -sy * sx, cy * cx];
  return [a[0] * cz + a[1] * sz, a[1] * cz - a[0] * sz, a[2] * cz + a[3] * sz, a[3] * cz - a[2] * sz];
};

interface KitPiece { id: EntityId; shape: "box" | "cylinder" | "sphere"; at: Vec3; size: Vec3; rot: [number, number, number, number]; color: Rgb; o: KitBoxOpts }

/** A soft additive glow piece (lightPool / halo / lightCone): world-space triangles + RGB per vertex. */
interface GlowPiece { v: number[]; c: number[]; i: number[] }

/** Ring falloff of the glow discs: (1 - r^2)^2 at r = 0, 1/3, 2/3, 1 (smooth centre, zero edge). */
const GLOW_RINGS = [0, 1 / 3, 2 / 3, 1].map((r) => [r, (1 - r * r) ** 2] as const);
const GLOW_SEGS = 16;

/** What bake() needs from a renderer (LiveRenderer satisfies it). */
export interface BakeTarget {
  uploadMesh(name: string, data: { vertices: Float32Array; indices: Uint32Array; vertexCount: number; indexCount: number; colors?: Float32Array }, vertexStride?: 6 | 8 | 16): void;
  releaseMesh?(name: string): void;
}

let bakeSerial = 0;

/** Low-poly unit primitives (position + normal, stride 6) matching the engine primitives' extents: box 1, cylinder / sphere radius 1. */
export function bakeGeometry(shape: "box" | "cylinder" | "sphere"): { v: number[]; i: number[] } {
  const v: number[] = [], i: number[] = [];
  if (shape === "box") {
    const F: Array<[number[], number[], number[]]> = [
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
      [[0, -1, 0], [0, 0, 1], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, a, b] of F) {
      const o = v.length / 6;
      for (const [sa, sb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        v.push(n[0]! * 0.5 + a[0]! * 0.5 * sa + b[0]! * 0.5 * sb, n[1]! * 0.5 + a[1]! * 0.5 * sa + b[1]! * 0.5 * sb, n[2]! * 0.5 + a[2]! * 0.5 * sa + b[2]! * 0.5 * sb, n[0]!, n[1]!, n[2]!);
      }
      // Counter-clockwise seen from outside (along n).
      const c = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
      if (c[0]! * n[0]! + c[1]! * n[1]! + c[2]! * n[2]! > 0) i.push(o, o + 1, o + 2, o, o + 2, o + 3);
      else i.push(o, o + 2, o + 1, o, o + 3, o + 2);
    }
    return { v, i };
  }
  if (shape === "cylinder") {
    const N = 10;
    for (let k = 0; k <= N; k++) { const a = (k / N) * Math.PI * 2, x = Math.cos(a), z = Math.sin(a); v.push(x, -1, z, x, 0, z, x, 1, z, x, 0, z); }
    for (let k = 0; k < N; k++) { const a = k * 2, b = (k + 1) * 2; i.push(a, b + 1, b, a, a + 1, b + 1); }
    for (const y of [-1, 1]) {
      const c = v.length / 6;
      v.push(0, y, 0, 0, y, 0);
      for (let k = 0; k <= N; k++) { const a = (k / N) * Math.PI * 2; v.push(Math.cos(a), y, Math.sin(a), 0, y, 0); }
      for (let k = 0; k < N; k++) { if (y > 0) i.push(c, c + 2 + k, c + 1 + k); else i.push(c, c + 1 + k, c + 2 + k); }
    }
    return { v, i };
  }
  const LON = 8, LAT = 6;
  for (let a = 0; a <= LAT; a++) {
    const th = (a / LAT) * Math.PI, y = Math.cos(th), r = Math.sin(th);
    for (let b = 0; b <= LON; b++) { const ph = (b / LON) * Math.PI * 2, x = r * Math.cos(ph), z = r * Math.sin(ph); v.push(x, y, z, x, y, z); }
  }
  for (let a = 0; a < LAT; a++) for (let b = 0; b < LON; b++) {
    const p = a * (LON + 1) + b, q = p + LON + 1;
    i.push(p, p + 1, q, p + 1, q + 1, q);
  }
  return { v, i };
}

function qrotate(q: readonly number[], x: number, y: number, z: number): [number, number, number] {
  const qx = q[0]!, qy = q[1]!, qz = q[2]!, qw = q[3]!;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
}

export class StageKit {
  readonly ids: EntityId[] = [];
  private n = 0;
  lights = 0;
  private readonly pieces = new Map<EntityId, KitPiece>();
  private readonly baked: Array<{ key: string; target: BakeTarget }> = [];
  private readonly glows: GlowPiece[] = [];
  constructor(readonly scene: Scene, readonly prefix = "kit") {}

  /**
   * Merge every static, matte, untextured, non-glowing piece made so far into one vertex-coloured
   * lit mesh, and every glowing piece (emissive or unlit: bulbs, neon tubes, grill coals) into one
   * vertex-coloured UNLIT mesh whose colours carry the glow (HDR, so bloom still catches it) - one
   * entity and one draw each; spheres 96 triangles, cylinders 60. Glossy pieces (puddles, metal)
   * and textured ones (signs) stay separate. Call it once a level is built; later pieces stay
   * separate. Returns how many pieces were merged and the triangles they now cost.
   */
  bake(target: BakeTarget): { merged: number; triangles: number; ids: EntityId[] } {
    const all = [...this.pieces.values()];
    const matte = all.filter((p) => !p.o.emissive && !p.o.texture && !p.o.unlit && (p.o.roughness ?? 0.85) >= 0.5 && (p.o.metallic ?? 0) <= 0.35);
    const glow = all.filter((p) => (p.o.emissive || p.o.unlit) && !p.o.texture);
    const a = this.bakeGroup(target, matte, false), b = this.bakeGroup(target, glow, true);
    const c = this.bakeGlows(target);
    return { merged: a.merged + b.merged + c.merged, triangles: a.triangles + b.triangles + c.triangles, ids: [...a.ids, ...b.ids, ...c.ids] };
  }

  /** The additive glow pieces (lightPool / halo / lightCone) as one additive unlit mesh (none made: nothing). */
  private bakeGlows(target: BakeTarget): { merged: number; triangles: number; ids: EntityId[] } {
    if (this.glows.length === 0) return { merged: 0, triangles: 0, ids: [] };
    let vc = 0, ic = 0;
    for (const g of this.glows) { vc += g.v.length / 3; ic += g.i.length; }
    const vertices = new Float32Array(vc * 6), colors = new Float32Array(vc * 4), indices = new Uint32Array(ic);
    let vo = 0, io = 0;
    for (const g of this.glows) {
      const n = g.v.length / 3;
      for (let k = 0; k < n; k++) {
        const o = (vo + k) * 6, q = (vo + k) * 4;
        vertices[o] = g.v[k * 3]!; vertices[o + 1] = g.v[k * 3 + 1]!; vertices[o + 2] = g.v[k * 3 + 2]!;
        vertices[o + 4] = 1;
        colors[q] = g.c[k * 3]!; colors[q + 1] = g.c[k * 3 + 1]!; colors[q + 2] = g.c[k * 3 + 2]!; colors[q + 3] = 1;
      }
      for (let k = 0; k < g.i.length; k++) indices[io + k] = g.i[k]! + vo;
      vo += n; io += g.i.length;
    }
    const merged = this.glows.length;
    this.glows.length = 0;
    const url = this.prefix + "_glow_" + String(bakeSerial++);
    const key = "gltf:" + url + "#0";
    target.uploadMesh(key, { vertices, indices, vertexCount: vc, indexCount: ic, colors }, 6);
    const id = url as EntityId;
    this.scene.add({ id, name: id, components: {
      [Tag.Transform]: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
      [Tag.Mesh]: { geometry: { kind: "gltf", url, primitiveIndex: 0 }, material: { kind: "unlit", color: [1, 1, 1], blend: "add" }, visible: true },
    } });
    this.ids.push(id);
    this.baked.push({ key, target });
    return { merged, triangles: ic / 3, ids: [id] };
  }

  /** Rings of a glow disc in the plane of unit axes ax / ay around `at` (half-sizes rx, ry). */
  private glowDisc(at: Vec3, ax: Vec3, ay: Vec3, rx: number, ry: number, color: Rgb): void {
    const v: number[] = [at[0], at[1], at[2]], c: number[] = [color[0], color[1], color[2]], i: number[] = [];
    for (let r = 1; r < GLOW_RINGS.length; r++) {
      const [rr, f] = GLOW_RINGS[r]!;
      for (let k = 0; k < GLOW_SEGS; k++) {
        const a = (k / GLOW_SEGS) * Math.PI * 2, x = Math.cos(a) * rx * rr, y = Math.sin(a) * ry * rr;
        v.push(at[0] + ax[0] * x + ay[0] * y, at[1] + ax[1] * x + ay[1] * y, at[2] + ax[2] * x + ay[2] * y);
        c.push(color[0] * f, color[1] * f, color[2] * f);
      }
    }
    for (let k = 0; k < GLOW_SEGS; k++) i.push(0, 1 + k, 1 + ((k + 1) % GLOW_SEGS));
    for (let r = 1; r < GLOW_RINGS.length - 1; r++) {
      const a0 = 1 + (r - 1) * GLOW_SEGS, b0 = 1 + r * GLOW_SEGS;
      for (let k = 0; k < GLOW_SEGS; k++) {
        const k1 = (k + 1) % GLOW_SEGS;
        i.push(a0 + k, b0 + k, b0 + k1, a0 + k, b0 + k1, a0 + k1);
      }
    }
    this.glows.push({ v, c, i });
  }

  /**
   * A pool of lamp light on the ground (additive, opt-in): an ellipse `radius` wide (x `squash` along
   * its local z, turned by `yaw`) whose glow falls smoothly to nothing at the rim. `color` is the
   * centre's added radiance (HDR, linear): 0.05-0.3 reads as lamplight on wet asphalt.
   */
  lightPool(at: Vec3, radius: number, color: Rgb, o: { squash?: number; yaw?: number } = {}): void {
    const yaw = o.yaw ?? 0, c = Math.cos(yaw), s = Math.sin(yaw);
    this.glowDisc([at[0], at[1] + 0.012, at[2]], [c, 0, -s], [s, 0, c], radius, radius * (o.squash ?? 1), color);
  }

  /** A glow on a wall (additive, opt-in): a vertical ellipse w x h facing local +Z turned by `yaw` (behind a neon sign). */
  halo(at: Vec3, w: number, h: number, yaw: number, color: Rgb): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    this.glowDisc(at, [c, 0, -s], [0, 1, 0], w / 2, h / 2, color);
  }

  /**
   * A haze cone under a lamp (additive, opt-in): open-ended, from a `topRadius` ring at `apex` down
   * `height` metres to a `radius` ring, its glow fading out toward the bottom (and in just under the
   * lamp, so the lamp head is not ringed). Keep `color` low (0.02-0.08): both walls of it add up.
   */
  lightCone(apex: Vec3, height: number, radius: number, color: Rgb, o: { topRadius?: number } = {}): void {
    const top = o.topRadius ?? 0.12;
    const T = [0, 0.12, 0.4, 0.7, 1];
    const v: number[] = [], c: number[] = [], i: number[] = [];
    for (const t of T) {
      const r = top + (radius - top) * t, f = (t < 0.12 ? 0.35 + (t / 0.12) * 0.65 : 1) * (1 - t) ** 1.6;
      for (let k = 0; k < GLOW_SEGS; k++) {
        const a = (k / GLOW_SEGS) * Math.PI * 2;
        v.push(apex[0] + Math.cos(a) * r, apex[1] - height * t, apex[2] + Math.sin(a) * r);
        c.push(color[0] * f, color[1] * f, color[2] * f);
      }
    }
    for (let r = 0; r < T.length - 1; r++) {
      const a0 = r * GLOW_SEGS, b0 = (r + 1) * GLOW_SEGS;
      for (let k = 0; k < GLOW_SEGS; k++) {
        const k1 = (k + 1) % GLOW_SEGS;
        i.push(a0 + k, b0 + k, b0 + k1, a0 + k, b0 + k1, a0 + k1);
      }
    }
    this.glows.push({ v, c, i });
  }

  private bakeGroup(target: BakeTarget, take: KitPiece[], glow: boolean): { merged: number; triangles: number; ids: EntityId[] } {
    if (take.length === 0) return { merged: 0, triangles: 0, ids: [] };
    const geo = { box: bakeGeometry("box"), cylinder: bakeGeometry("cylinder"), sphere: bakeGeometry("sphere") };
    let vc = 0, ic = 0;
    for (const p of take) { vc += geo[p.shape].v.length / 6; ic += geo[p.shape].i.length; }
    const vertices = new Float32Array(vc * 6), colors = new Float32Array(vc * 4), indices = new Uint32Array(ic);
    let vo = 0, io = 0;
    for (const p of take) {
      const g = geo[p.shape];
      const s = p.size;
      const n = g.v.length / 6;
      for (let k = 0; k < n; k++) {
        const w = qrotate(p.rot, g.v[k * 6]! * s[0], g.v[k * 6 + 1]! * s[1], g.v[k * 6 + 2]! * s[2]);
        const ux = g.v[k * 6 + 3]! / (s[0] || 1), uy = g.v[k * 6 + 4]! / (s[1] || 1), uz = g.v[k * 6 + 5]! / (s[2] || 1);
        const nl = Math.hypot(ux, uy, uz) || 1;
        const nn = qrotate(p.rot, ux / nl, uy / nl, uz / nl);
        const o = (vo + k) * 6;
        vertices[o] = w[0] + p.at[0]; vertices[o + 1] = w[1] + p.at[1]; vertices[o + 2] = w[2] + p.at[2];
        vertices[o + 3] = nn[0]; vertices[o + 4] = nn[1]; vertices[o + 5] = nn[2];
        const c = (vo + k) * 4;
        // Glow pieces: the emissive colour (plus a little of the base) is the unlit vertex colour.
        const e = glow ? (p.o.emissive ?? [0, 0, 0]) : null;
        const base = glow && !p.o.unlit ? 0.12 : 1;
        colors[c] = p.color[0] * base + (e ? e[0] : 0); colors[c + 1] = p.color[1] * base + (e ? e[1] : 0); colors[c + 2] = p.color[2] * base + (e ? e[2] : 0); colors[c + 3] = 1;
      }
      for (let k = 0; k < g.i.length; k++) indices[io + k] = g.i[k]! + vo;
      vo += n; io += g.i.length;
      this.scene.remove(p.id);
      this.pieces.delete(p.id);
      const at = this.ids.indexOf(p.id);
      if (at >= 0) this.ids.splice(at, 1);
    }
    const url = this.prefix + "_baked_" + String(bakeSerial++);
    const key = "gltf:" + url + "#0";
    target.uploadMesh(key, { vertices, indices, vertexCount: vc, indexCount: ic, colors }, 6);
    const id = url as EntityId;
    this.scene.add({ id, name: id, components: {
      [Tag.Transform]: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
      [Tag.Mesh]: { geometry: { kind: "gltf", url, primitiveIndex: 0 }, material: glow ? { kind: "unlit", color: [1, 1, 1] } : { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: 0.85 }, visible: true },
    } });
    this.ids.push(id);
    this.baked.push({ key, target });
    return { merged: take.length, triangles: ic / 3, ids: [id] };
  }

  private add(shape: "box" | "cylinder" | "sphere", at: Vec3, size: Vec3, color: Rgb, o: KitBoxOpts = {}): EntityId {
    const id = `${this.prefix}_${this.n++}` as EntityId;
    this.ids.push(id);
    const material = o.unlit
      ? { kind: "unlit" as const, color: [...color] as Vec3 }
      : { kind: "pbr" as const, baseColor: [...color] as Vec3, metallic: o.metallic ?? 0, roughness: o.roughness ?? 0.85, ...(o.emissive ? { emissive: [...o.emissive] as Vec3 } : {}), ...(o.texture ? { baseColorTexture: o.texture } : {}) };
    // Sizes are full extents for every shape (the engine's sphere / cylinder primitives are radius 1, height 2).
    const k = shape === "box" ? 1 : 0.5;
    const rot = qYXZ(o.rotY ?? 0, o.rotX ?? 0, o.rotZ ?? 0);
    const scale: Vec3 = [size[0] * k, size[1] * k, size[2] * k];
    this.pieces.set(id, { id, shape, at: [...at] as Vec3, size: scale, rot, color, o });
    this.scene.add({ id, name: id, components: {
      [Tag.Transform]: { position: [...at] as Vec3, rotation: rot, scale, parent: null },
      [Tag.Mesh]: { geometry: { kind: "primitive", shape }, material, visible: true },
    } });
    return id;
  }

  box(at: Vec3, size: Vec3, color: Rgb, o?: KitBoxOpts): EntityId { return this.add("box", at, size, color, o); }
  cylinder(at: Vec3, size: Vec3, color: Rgb, o?: KitBoxOpts): EntityId { return this.add("cylinder", at, size, color, o); }
  sphere(at: Vec3, size: Vec3, color: Rgb, o?: KitBoxOpts): EntityId { return this.add("sphere", at, size, color, o); }

  /** A point light (the live renderer draws up to 8 at once). */
  light(at: Vec3, color: Rgb, intensity: number, range: number): EntityId {
    const id = `${this.prefix}_light_${this.n++}` as EntityId;
    this.ids.push(id);
    this.lights++;
    this.scene.add({ id, name: id, components: {
      [Tag.Transform]: { position: [...at] as Vec3, rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
      [Tag.Light]: { kind: "point", color: [...color] as Vec3, intensity, range },
    } });
    return id;
  }

  /** Take ownership of an entity (and the mesh it uploaded) made outside the kit, so clear() removes it. */
  adopt(id: EntityId, mesh?: { key: string; target: BakeTarget }): void {
    this.ids.push(id);
    if (mesh) this.baked.push(mesh);
  }

  clear(): void {
    for (const id of this.ids) this.scene.remove(id);
    this.ids.length = 0;
    this.pieces.clear();
    this.glows.length = 0;
    for (const b of this.baked) b.target.releaseMesh?.(b.key);
    this.baked.length = 0;
    this.lights = 0;
  }
}

/** A renderer that can also attach a base-colour texture to an uploaded mesh (LiveRenderer does). */
export interface TexturedBakeTarget extends BakeTarget {
  uploadPbrTextures(meshName: string, sources: { baseColor?: { uri?: string; bytes?: Uint8Array; mimeType?: string } }): Promise<boolean>;
}

/** One painted board for bakeSignAtlas: a quad at `at` (centre), w x h metres, facing local +Z turned by `yaw`. */
export interface AtlasSign {
  at: Vec3;
  w: number;
  h: number;
  yaw: number;
  /** Paint the board into its atlas cell (w x h pixels, origin top-left). */
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  /** Pixels per metre (default 150, capped so a board is at most 640 px wide). */
  density?: number;
}

/**
 * Many painted boards (shop signs, wall murals, price boards) as ONE textured mesh: each board is
 * drawn into a cell of a single canvas atlas (shelf-packed) and becomes a quad mapped to its cell,
 * so a level's signage costs one draw and one texture instead of one of each per sign. Browser
 * only (needs a canvas); returns null without a DOM. The entity is added to the kit (cleared with it).
 */
export function bakeSignAtlas(kit: StageKit, target: TexturedBakeTarget, signs: readonly AtlasSign[], o: { emissive?: Rgb; roughness?: number; atlasWidth?: number } = {}): EntityId | null {
  if (signs.length === 0 || typeof document === "undefined") return null;
  const W = o.atlasWidth ?? 2048;
  // Shelf packing (tallest first) with a 2 px gutter.
  const cells = signs.map((s, i) => {
    const d = s.density ?? 150;
    let pw = Math.round(s.w * d), ph = Math.round(s.h * d);
    const k = Math.min(1, 640 / pw, (W - 4) / pw);
    pw = Math.max(8, Math.round(pw * k)); ph = Math.max(8, Math.round(ph * k));
    return { i, pw, ph, x: 0, y: 0 };
  });
  const order = [...cells].sort((a, b) => b.ph - a.ph);
  let x = 2, y = 2, row = 0;
  for (const c of order) {
    if (x + c.pw + 2 > W) { x = 2; y += row + 2; row = 0; }
    c.x = x; c.y = y;
    x += c.pw + 2;
    row = Math.max(row, c.ph);
  }
  let H = 64;
  while (H < y + row + 2) H *= 2;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const vertices = new Float32Array(signs.length * 4 * 8);
  const indices = new Uint32Array(signs.length * 6);
  for (const c of cells) {
    const s = signs[c.i]!;
    ctx.save();
    ctx.beginPath();
    ctx.rect(c.x, c.y, c.pw, c.ph);
    ctx.clip();
    ctx.translate(c.x, c.y);
    s.draw(ctx, c.pw, c.ph);
    ctx.restore();
    // Quad corners in board space (x right, y up), normal +Z, turned by yaw (the kit's rotY convention).
    const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
    const nx = sy, nz = cy;
    const corners: Array<[number, number, number, number]> = [[-0.5, 0.5, 0, 0], [0.5, 0.5, 1, 0], [0.5, -0.5, 1, 1], [-0.5, -0.5, 0, 1]];
    corners.forEach(([bx, by, u, v], k) => {
      const lx = bx * s.w, ly = by * s.h;
      const o8 = (c.i * 4 + k) * 8;
      vertices[o8] = s.at[0] + lx * cy; vertices[o8 + 1] = s.at[1] + ly; vertices[o8 + 2] = s.at[2] - lx * sy;
      vertices[o8 + 3] = nx; vertices[o8 + 4] = 0; vertices[o8 + 5] = nz;
      vertices[o8 + 6] = (c.x + u * c.pw) / W; vertices[o8 + 7] = (c.y + v * c.ph) / H;
    });
    const b = c.i * 4, io = c.i * 6;
    indices[io] = b; indices[io + 1] = b + 2; indices[io + 2] = b + 1; indices[io + 3] = b; indices[io + 4] = b + 3; indices[io + 5] = b + 2;
  }
  const url = `${kit.prefix}_signs_${bakeSerial++}`;
  const key = `gltf:${url}#0`;
  target.uploadMesh(key, { vertices, indices, vertexCount: signs.length * 4, indexCount: indices.length }, 8);
  void target.uploadPbrTextures(key, { baseColor: { uri: canvas.toDataURL("image/png") } });
  const id = url as EntityId;
  kit.scene.add({ id, name: id, components: {
    [Tag.Transform]: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
    [Tag.Mesh]: { geometry: { kind: "gltf", url, primitiveIndex: 0 }, material: { kind: "pbr", baseColor: [1, 1, 1], metallic: 0, roughness: o.roughness ?? 0.72, ...(o.emissive ? { emissive: [...o.emissive] as Vec3 } : {}) }, visible: true },
  } });
  kit.adopt(id, { key, target });
  return id;
}

/** Rotate a local (x, z) offset by yaw. */
const rot = (yaw: number, x: number, z: number): [number, number] => [x * Math.cos(yaw) + z * Math.sin(yaw), -x * Math.sin(yaw) + z * Math.cos(yaw)];

export type GoodsKind = "produce" | "pepper" | "fabric" | "phones" | "parts" | "grill";

export interface StallOptions {
  width?: number;
  depth?: number;
  tarp?: Rgb;
  goods?: GoodsKind;
  /** A warm bulb hanging under the tarp (emissive only; add a kit light separately if it should light). */
  bulb?: Rgb | null;
  /** Rotation of the stall (its front faces local +Z). */
  yaw?: number;
  /**
   * Phase 5 (opt-in; default off = the phase-4 stall): a stall that holds up at a close camera - a
   * two-tone cloth skirt on the front, produce in two-tier heaps, strings of goods hanging from the
   * tarp's front edge, a basin and a stool out front.
   */
  detail?: boolean;
}

const GOODS: Record<GoodsKind, Rgb[]> = {
  produce: [[0.55, 0.06, 0.03], [0.62, 0.42, 0.04], [0.16, 0.38, 0.06], [0.6, 0.22, 0.03]],
  pepper: [[0.62, 0.05, 0.02], [0.7, 0.18, 0.02], [0.45, 0.03, 0.02], [0.66, 0.4, 0.03]],
  fabric: [[0.05, 0.2, 0.55], [0.6, 0.35, 0.03], [0.45, 0.04, 0.3], [0.05, 0.4, 0.3]],
  phones: [[0.04, 0.04, 0.05], [0.12, 0.12, 0.14], [0.05, 0.05, 0.06], [0.2, 0.2, 0.22]],
  parts: [[0.25, 0.22, 0.18], [0.4, 0.3, 0.08], [0.18, 0.18, 0.2], [0.3, 0.1, 0.05]],
  grill: [[0.08, 0.06, 0.05], [0.12, 0.08, 0.06], [0.1, 0.07, 0.05], [0.09, 0.07, 0.05]],
};

/** A market stall at `at` (ground centre). Returns the entity ids it made (for shaking / removal). */
export function marketStall(kit: StageKit, at: Vec3, o: StallOptions = {}): EntityId[] {
  const W = o.width ?? 2.2, D = o.depth ?? 1.2, yaw = o.yaw ?? 0;
  const ids: EntityId[] = [];
  const P = (x: number, y: number, z: number): Vec3 => { const [dx, dz] = rot(yaw, x, z); return [at[0] + dx, at[1] + y, at[2] + dz]; };
  // Table + cloth skirt.
  ids.push(kit.box(P(0, 0.42, 0), [W, 0.84, D], [0.22, 0.14, 0.08], { rotY: yaw }));
  ids.push(kit.box(P(0, 0.86, 0), [W + 0.06, 0.04, D + 0.06], [0.3, 0.2, 0.11], { rotY: yaw, roughness: 0.7 }));
  // Goods: rows of little heaps / boxes / bolts.
  const goods = o.goods ?? "produce";
  const cols = GOODS[goods];
  const nx = Math.max(2, Math.round(W / 0.42)), nz = 2;
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const x = -W / 2 + (i + 0.5) * (W / nx), z = -D / 2 + (j + 0.5) * (D / nz) * 0.9;
    const c = cols[(i + j * 2) % cols.length]!;
    if (goods === "fabric") ids.push(kit.cylinder(P(x, 0.98, z), [0.16, W / nx * 0.9, 0.16], c, { rotY: yaw, rotZ: Math.PI / 2, roughness: 0.95 }));
    else if (goods === "phones") ids.push(kit.box(P(x, 0.9, z), [0.07, 0.01, 0.14], c, { rotY: yaw, metallic: 0.4, roughness: 0.25, emissive: (i + j) % 3 === 0 ? [0.25, 0.5, 0.7] : undefined }));
    else if (goods === "grill") ids.push(kit.box(P(x, 0.92, z), [W / nx * 0.8, 0.05, 0.3], c, { rotY: yaw, metallic: 0.6, roughness: 0.4, emissive: j === 0 ? [0.9, 0.25, 0.05] : undefined }));
    else ids.push(kit.sphere(P(x, 0.96, z), [0.3, 0.2, 0.3], c, { roughness: 0.6 }));
  }
  // Crates under / beside.
  ids.push(kit.box(P(W / 2 + 0.35, 0.25, 0.1), [0.5, 0.5, 0.5], [0.36, 0.25, 0.13], { rotY: yaw + 0.2 }));
  ids.push(kit.box(P(W / 2 + 0.3, 0.68, 0.05), [0.42, 0.36, 0.42], [0.4, 0.28, 0.14], { rotY: yaw - 0.15 }));
  // Poles + a sagging two-panel tarp.
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) ids.push(kit.box(P(sx * W / 2, 1.15, sz * D / 2), [0.05, 2.3, 0.05], [0.16, 0.16, 0.17], { rotY: yaw, metallic: 0.5 }));
  const tarp = o.tarp ?? [0.5, 0.1, 0.05];
  const dark: Rgb = [tarp[0] * 0.7, tarp[1] * 0.7, tarp[2] * 0.7];
  ids.push(kit.box(P(0, 2.32, -D * 0.27), [W + 0.3, 0.03, D * 0.6], tarp, { rotY: yaw, rotX: -0.16, roughness: 0.95 }));
  ids.push(kit.box(P(0, 2.32, D * 0.27), [W + 0.3, 0.03, D * 0.6], dark, { rotY: yaw, rotX: 0.16, roughness: 0.95 }));
  ids.push(kit.box(P(0, 2.12, D * 0.58), [W + 0.3, 0.3, 0.02], tarp, { rotY: yaw, roughness: 0.95 }));
  if (o.bulb !== null) {
    const b = o.bulb ?? [3, 2, 0.9];
    ids.push(kit.box(P(0, 2.05, 0), [0.01, 0.3, 0.01], [0.05, 0.05, 0.05], { rotY: yaw }));
    ids.push(kit.sphere(P(0, 1.86, 0), [0.11, 0.13, 0.11], [0.3, 0.25, 0.1], { emissive: b }));
  }
  if (o.detail) {
    // Cloth skirt down the front in alternating panels of the tarp colour and a cream.
    const np = Math.max(3, Math.round(W / 0.45));
    for (let i = 0; i < np; i++) {
      const c: Rgb = i % 2 === 0 ? [tarp[0] * 0.9, tarp[1] * 0.9, tarp[2] * 0.9] : [0.62, 0.55, 0.42];
      ids.push(kit.box(P(-W / 2 + (i + 0.5) * (W / np), 0.5, D / 2 + 0.012), [W / np, 0.62, 0.02], c, { rotY: yaw, roughness: 0.95 }));
    }
    // Second tier on the heaps.
    if (goods === "produce" || goods === "pepper") {
      for (let i = 0; i < nx; i++) {
        const x = -W / 2 + (i + 0.5) * (W / nx), z = -D / 2 + 0.5 * (D / nz) * 0.9;
        ids.push(kit.sphere(P(x, 1.08, z), [0.18, 0.14, 0.18], cols[(i + 1) % cols.length]!, { roughness: 0.6 }));
      }
    }
    // Strings of goods hanging from the tarp's front edge.
    const ns = Math.max(2, Math.round(W / 0.55));
    for (let i = 0; i < ns; i++) {
      const x = -W / 2 + (i + 0.5) * (W / ns);
      const len = 0.35 + ((i * 37) % 5) * 0.06;
      ids.push(kit.box(P(x, 2.2 - len / 2, D / 2 + 0.04), [0.008, len, 0.008], [0.05, 0.05, 0.05], { rotY: yaw }));
      const c = cols[(i * 3) % cols.length]!;
      if (goods === "fabric") ids.push(kit.box(P(x, 2.2 - len - 0.18, D / 2 + 0.04), [0.2, 0.36, 0.02], c, { rotY: yaw, roughness: 0.95 }));
      else if (goods === "phones" || goods === "parts") ids.push(kit.box(P(x, 2.2 - len - 0.08, D / 2 + 0.04), [0.12, 0.16, 0.05], c, { rotY: yaw, roughness: 0.6 }));
      else for (let k = 0; k < 3; k++) ids.push(kit.sphere(P(x + (k - 1) * 0.04, 2.2 - len - 0.06 - k * 0.09, D / 2 + 0.04), [0.08, 0.09, 0.08], c, { roughness: 0.6 }));
    }
    // A basin of produce and a stool out front.
    ids.push(kit.cylinder(P(-W / 2 + 0.3, 0.12, D / 2 + 0.45), [0.5, 0.24, 0.5], [0.2, 0.3, 0.42], { rotY: yaw, roughness: 0.6 }));
    ids.push(kit.sphere(P(-W / 2 + 0.3, 0.26, D / 2 + 0.45), [0.36, 0.14, 0.36], cols[2 % cols.length]!, { roughness: 0.6 }));
    ids.push(kit.box(P(W / 2 - 0.35, 0.22, D / 2 + 0.4), [0.3, 0.04, 0.3], [0.28, 0.18, 0.09], { rotY: yaw }));
    for (const sx of [-1, 1]) ids.push(kit.box(P(W / 2 - 0.35 + sx * 0.11, 0.1, D / 2 + 0.4), [0.04, 0.2, 0.26], [0.2, 0.12, 0.06], { rotY: yaw }));
  }
  return ids;
}

/** Festoon bulbs from `a` to `b` with `n` bulbs and `sag` metres of droop at the middle. */
export function bulbString(kit: StageKit, a: Vec3, b: Vec3, n: number, sag = 0.35, colors: Rgb[] = [[3, 2, 0.9]]): EntityId[] {
  const ids: EntityId[] = [];
  const seg = 10;
  const pt = (u: number): Vec3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u - sag * 4 * u * (1 - u), a[2] + (b[2] - a[2]) * u];
  for (let i = 0; i < seg; i++) {
    const p = pt(i / seg), q = pt((i + 1) / seg);
    const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    const len = Math.hypot(dx, dy, dz);
    const yaw = Math.atan2(dx, dz), pitch = -Math.asin(dy / (len || 1));
    ids.push(kit.box([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], [0.012, 0.012, len], [0.04, 0.04, 0.04], { rotY: yaw, rotX: pitch }));
  }
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n;
    const p = pt(u);
    ids.push(kit.sphere([p[0], p[1] - 0.07, p[2]], [0.075, 0.09, 0.075], [0.3, 0.25, 0.1], { emissive: colors[i % colors.length]! }));
  }
  return ids;
}

export function crateStack(kit: StageKit, at: Vec3, count = 3, yaw = 0): EntityId[] {
  const ids: EntityId[] = [];
  const cols: Rgb[] = [[0.36, 0.25, 0.13], [0.3, 0.2, 0.1], [0.12, 0.22, 0.32]];
  for (let i = 0; i < count; i++) {
    const s = 0.55 - i * 0.06;
    ids.push(kit.box([at[0] + (i % 2) * 0.08, at[1] + 0.275 + i * 0.52, at[2] - (i % 2) * 0.05], [s, 0.5, s], cols[i % cols.length]!, { rotY: yaw + i * 0.25 }));
  }
  return ids;
}

/** A glossy puddle (near-black, mirror-smooth: it catches every lamp's highlight). */
export function puddle(kit: StageKit, at: Vec3, w: number, d: number, yaw = 0): EntityId {
  return kit.box([at[0], at[1] + 0.004, at[2]], [w, 0.008, d], [0.012, 0.014, 0.02], { rotY: yaw, roughness: 0.03, metallic: 0.6 });
}

/**
 * A neon tube frame (emissive bars) around a sign face; pass `texture` for its text. `face: false`
 * (opt-in) draws the tubes only - a frame around a board painted elsewhere, which the default face
 * would cover.
 */
export function neonSign(kit: StageKit, at: Vec3, w: number, h: number, yaw: number, glow: Rgb, texture?: string, o: { face?: boolean } = {}): EntityId[] {
  const ids: EntityId[] = [];
  const t = 0.04;
  const [fx, fz] = rot(yaw, 0, 0.03);
  if (o.face !== false) ids.push(kit.box(at, [w, h, 0.03], [1, 1, 1], { rotY: yaw, roughness: 0.6, emissive: [glow[0] * 0.08, glow[1] * 0.08, glow[2] * 0.08], ...(texture ? { texture } : {}) }));
  for (const [ox, oy, sw, sh] of [[0, h / 2, w + t, t], [0, -h / 2, w + t, t], [-w / 2, 0, t, h], [w / 2, 0, t, h]] as const) {
    const [dx, dz] = rot(yaw, ox, 0);
    ids.push(kit.box([at[0] + dx + fx, at[1] + oy, at[2] + dz + fz], [sw, sh, t], [0.1, 0.1, 0.1], { rotY: yaw, emissive: glow }));
  }
  return ids;
}

/** One light source whose reflection lies on the wet ground. */
export interface WetSource { at: Vec3; color: Rgb; strength?: number; width?: number }

/**
 * Reflections on wet asphalt: under each source, a streak of three emissive segments (bright to
 * dim) lying on the ground and stretched toward the camera, longer the more grazing the view (a
 * reflection of a light on a wet road stretches toward the viewer). Call update() each frame.
 */
export class WetReflections {
  private readonly segs: Array<{ src: WetSource; ids: EntityId[] }> = [];
  constructor(private readonly kit: StageKit, sources: readonly WetSource[], private readonly groundY = 0) {
    for (const src of sources) {
      const ids: EntityId[] = [];
      for (let k = 0; k < 3; k++) {
        const f = (src.strength ?? 1) * [0.07, 0.04, 0.018][k]!;
        ids.push(kit.box([src.at[0], groundY + 0.006 + k * 0.0005, src.at[2]], [0.3, 0.004, 0.5], [0.01, 0.01, 0.012], { roughness: 0.1, emissive: [src.color[0] * f, src.color[1] * f, src.color[2] * f] }));
      }
      this.segs.push({ src, ids });
    }
  }

  update(camera: Vec3): void {
    const sc = this.kit.scene;
    for (const { src, ids } of this.segs) {
      const gx = src.at[0], gz = src.at[2];
      const dx = camera[0] - gx, dz = camera[2] - gz;
      const horiz = Math.hypot(dx, dz) || 1;
      const ux = dx / horiz, uz = dz / horiz;
      // Mirror image of the source sits src.y below the ground; its streak runs toward the camera
      // for a length that grows as the view gets more grazing.
      const h = Math.max(0.3, src.at[1] - this.groundY);
      const camH = Math.max(0.3, camera[1] - this.groundY);
      const reach = Math.min(horiz * 0.85, h * horiz / (camH + h) + 0.6 * h);
      const yaw = Math.atan2(ux, uz);
      const w = src.width ?? 0.16;
      for (let k = 0; k < 3; k++) {
        const a = (reach * k) / 3, b = (reach * (k + 1)) / 3;
        const mid = (a + b) / 2;
        const tr = sc.get(ids[k]!)?.components[Tag.Transform];
        if (!tr) continue;
        sc.setLocalTransform(ids[k]!, [gx + ux * mid, this.groundY + 0.006 + k * 0.0005, gz + uz * mid], [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], [w * (1 - k * 0.18), 0.004, Math.max(0.05, b - a)]);
      }
    }
  }
}

/** Particle options for a grill-smoke / drain-steam plume (renderer.addParticleEmitter(id, steamSpec(at), SMOKE_PRESET)). */
export function steamSpec(at: Vec3, o: { warm?: boolean; rate?: number; scale?: number } = {}): Record<string, unknown> {
  const s = o.scale ?? 1;
  return {
    capacity: 160,
    emissionRate: o.rate ?? 22,
    origin: [at[0], at[1], at[2]],
    spawnExtent: [0.25 * s, 0.04, 0.25 * s],
    velocityMin: [-0.08, 0.35, -0.08],
    velocityMax: [0.08, 0.7, 0.08],
    lifetime: [2.2, 3.6],
    sizeRange: [0.25 * s, 0.5 * s],
    growth: 2.2,
    tint: o.warm ? [0.5, 0.42, 0.36] : [0.42, 0.45, 0.5],
    alphaScale: 0.07,
    turbulence: 0.6,
    wind: [0.12, 0, 0.05],
  };
}

/** One mesh for bakeTexturedBatch: position, normal and UV0 (floats 6, 7) per vertex. */
export interface BatchSource {
  vertices: Float32Array;
  /** Floats per vertex: 8 (position, normal, uv) or 16 (the skinned layout; uv still at 6, 7). */
  stride: 8 | 16;
  indices: Uint32Array;
}

/** One placed copy: which source, where its origin goes, turned by `yaw` (local +Z = its front), scaled. */
export interface BatchPlacement {
  source: string;
  at: Vec3;
  yaw?: number;
  /** Uniform or per-axis (x, y, z) scale of the source; default 1. */
  scale?: number | Vec3;
}

/**
 * Many placed copies of textured meshes that share ONE texture (an atlas) as ONE static mesh: one
 * draw and one texture for a street's worth of image-to-3D props or painted cut-outs, instead of one
 * of each per copy. Vertices go to world space at bake time (rotation about y, scale, translation;
 * normals by the inverse scale). `alphaCutoff` makes it a cut-out (texture alpha below it is
 * discarded, and the shadow pass alpha-tests it, like glTF MASK); `doubleSided` draws back faces.
 * The entity's material is PBR, white times the texture, plus `material` (roughness, paint, ...);
 * with alphaCutoff / doubleSided the mesh's own factors (white, metallic 0, that roughness) stand
 * in for the colour, as for any glTF mesh. The entity joins the kit (cleared with it; its mesh and
 * texture are released). Returns id null when nothing is placed.
 */
export function bakeTexturedBatch(
  kit: StageKit,
  target: TexturedBakeTarget,
  sources: Readonly<Record<string, BatchSource>>,
  placements: readonly BatchPlacement[],
  texture: { bytes?: Uint8Array; mimeType?: string; uri?: string },
  o: { material?: Record<string, unknown>; alphaCutoff?: number; doubleSided?: boolean; name?: string } = {},
): { id: EntityId | null; triangles: number; copies: number } {
  let vc = 0, ic = 0, copies = 0;
  for (const p of placements) {
    const src = sources[p.source];
    if (!src) continue;
    vc += src.vertices.length / src.stride;
    ic += src.indices.length;
    copies++;
  }
  if (copies === 0) return { id: null, triangles: 0, copies: 0 };
  const vertices = new Float32Array(vc * 8), indices = new Uint32Array(ic);
  let vo = 0, io = 0;
  for (const p of placements) {
    const src = sources[p.source];
    if (!src) continue;
    const yaw = p.yaw ?? 0, c = Math.cos(yaw), s = Math.sin(yaw);
    const sc: Vec3 = typeof p.scale === "number" ? [p.scale, p.scale, p.scale] : p.scale ?? [1, 1, 1];
    const n = src.vertices.length / src.stride;
    for (let k = 0; k < n; k++) {
      const b = k * src.stride, w = (vo + k) * 8;
      const x = src.vertices[b]! * sc[0], y = src.vertices[b + 1]! * sc[1], z = src.vertices[b + 2]! * sc[2];
      vertices[w] = p.at[0] + x * c + z * s;
      vertices[w + 1] = p.at[1] + y;
      vertices[w + 2] = p.at[2] - x * s + z * c;
      let nx = src.vertices[b + 3]! / sc[0], ny = src.vertices[b + 4]! / sc[1], nz = src.vertices[b + 5]! / sc[2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      vertices[w + 3] = nx * c + nz * s;
      vertices[w + 4] = ny;
      vertices[w + 5] = -nx * s + nz * c;
      vertices[w + 6] = src.vertices[b + 6]!;
      vertices[w + 7] = src.vertices[b + 7]!;
    }
    for (let k = 0; k < src.indices.length; k++) indices[io + k] = src.indices[k]! + vo;
    vo += n;
    io += src.indices.length;
  }
  const url = `${kit.prefix}_${o.name ?? "batch"}_${bakeSerial++}`;
  const key = `gltf:${url}#0`;
  const roughness = Number(o.material?.roughness ?? 0.8);
  const own = o.alphaCutoff !== undefined || o.doubleSided === true;
  const pbrMaterial = own
    ? { baseColor: [1, 1, 1] as const, metallic: 0, roughness, ...(o.alphaCutoff !== undefined ? { alphaCutoff: o.alphaCutoff, baseColorAlpha: 1 } : {}), ...(o.doubleSided ? { doubleSided: true } : {}) }
    : undefined;
  // BakeTarget's uploadMesh takes MeshData; the glTF-style factors ride along like a loaded glTF mesh's.
  (target.uploadMesh as (name: string, data: unknown, stride: 8) => void)(key, { vertices, indices, vertexCount: vc, indexCount: ic, ...(pbrMaterial ? { pbrMaterial } : {}) }, 8);
  void target.uploadPbrTextures(key, { baseColor: texture });
  const id = url as EntityId;
  const material = { kind: "pbr" as const, baseColor: [1, 1, 1] as Vec3, metallic: 0, roughness, ...(o.material ?? {}) };
  kit.scene.add({ id, name: id, components: {
    [Tag.Transform]: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
    [Tag.Mesh]: { geometry: { kind: "gltf", url, primitiveIndex: 0 }, material: material as never, visible: true },
  } });
  kit.adopt(id, { key, target });
  return { id, triangles: ic / 3, copies };
}

/**
 * A standing painted cut-out as a bakeTexturedBatch source: a quad `w` x `h` metres, bottom edge on
 * y = 0 centred on x = 0, facing +Z, mapped to the texture rectangle [u0, v0, u1, v1] (v down, as
 * the image is stored: v0 is the top edge).
 */
export function flatCard(w: number, h: number, uv: readonly [number, number, number, number]): BatchSource {
  const [u0, v0, u1, v1] = uv;
  const vertices = new Float32Array([
    -w / 2, h, 0, 0, 0, 1, u0, v0,
    w / 2, h, 0, 0, 0, 1, u1, v0,
    w / 2, 0, 0, 0, 0, 1, u1, v1,
    -w / 2, 0, 0, 0, 0, 1, u0, v1,
  ]);
  return { vertices, stride: 8, indices: new Uint32Array([0, 2, 1, 0, 3, 2]) };
}
