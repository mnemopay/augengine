/**
 * Soft contact shadows under characters: dark, blurred patches on the ground under the feet and
 * hips that fade and spread as the body lifts. Night scenes lit by point lights get no shadow map
 * from them, so without this a figure floats; with it a foot visibly plants. Each patch is one
 * small disc drawn with the renderer's opt-in multiply blend (unlit material `blend: "multiply"`),
 * after the opaque pass, at the cost of one tiny draw per patch.
 *
 *   const cs = new ContactShadows(scene, renderer);
 *   cs.update("dayo", [{ at: view.point("footL"), radius: 0.16 }, { at: view.point("hips"), radius: 0.42, strength: 0.5 }]);
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";

/** The renderer call this needs (LiveRenderer satisfies it). */
export interface ContactMeshUploader {
  uploadMesh(name: string, data: { vertices: Float32Array; indices: Uint32Array; vertexCount: number; indexCount: number; colors?: Float32Array }, vertexStride?: 6 | 8 | 16): void;
}

/** One patch: a body point above the ground, its patch radius when touching (m), its darkness 0-1. */
export interface ContactPoint { at: readonly number[]; radius: number; strength?: number }

export interface ContactShadowOptions {
  /** Ground height (default 0). */
  groundY?: number;
  /** Height (m) above the ground where a patch has faded out (default 0.9). */
  fadeHeight?: number;
  /** Darkness at contact, 0-1 (default 0.72). */
  strength?: number;
  /** Shadow colour at full strength (default a cool near-black). */
  color?: Vec3;
  /** Patch growth per metre of height (default 0.8: a lifted foot's patch is wider and fainter). */
  spread?: number;
}

const MESH = "proc:contact-blob:0";

/** Disc with a radial falloff in its vertex colours: 0 (full shadow) at the centre to 1 at the rim. */
export function contactBlobMesh(segments = 20): { vertices: Float32Array; indices: Uint32Array; colors: Float32Array; vertexCount: number; indexCount: number } {
  const rings = [0, 0.35, 0.7, 1];
  const shade = [0, 0.18, 0.62, 1];
  const vc = 1 + segments * (rings.length - 1);
  const vertices = new Float32Array(vc * 6);
  const colors = new Float32Array(vc * 4);
  vertices.set([0, 0, 0, 0, 1, 0], 0);
  colors.set([0, 0, 0, 1], 0);
  for (let r = 1; r < rings.length; r++) {
    for (let s = 0; s < segments; s++) {
      const a = (2 * Math.PI * s) / segments, v = 1 + (r - 1) * segments + s;
      vertices.set([Math.cos(a) * rings[r]!, 0, Math.sin(a) * rings[r]!, 0, 1, 0], v * 6);
      colors.set([shade[r]!, shade[r]!, shade[r]!, 1], v * 4);
    }
  }
  const idx: number[] = [];
  for (let s = 0; s < segments; s++) idx.push(0, 1 + ((s + 1) % segments), 1 + s);
  for (let r = 1; r < rings.length - 1; r++) {
    const a0 = 1 + (r - 1) * segments, b0 = 1 + r * segments;
    for (let s = 0; s < segments; s++) {
      const s1 = (s + 1) % segments;
      idx.push(a0 + s, a0 + s1, b0 + s, a0 + s1, b0 + s1, b0 + s);
    }
  }
  return { vertices, indices: Uint32Array.from(idx), colors, vertexCount: vc, indexCount: idx.length };
}

/** Where a patch goes and how it looks for a point `h` metres above the ground (pure; tested). */
export function contactPatch(h: number, radius: number, strength: number, o: Required<Pick<ContactShadowOptions, "fadeHeight" | "spread">>): { radius: number; opacity: number } {
  const lift = Math.max(0, h);
  const fade = Math.max(0, 1 - lift / o.fadeHeight);
  return { radius: radius * (1 + lift * o.spread), opacity: strength * fade * fade };
}

export class ContactShadows {
  private readonly opts: Required<ContactShadowOptions>;
  private readonly owned = new Map<string, EntityId[]>();

  constructor(private readonly scene: Scene, renderer: ContactMeshUploader, opts: ContactShadowOptions = {}) {
    this.opts = { groundY: opts.groundY ?? 0, fadeHeight: opts.fadeHeight ?? 0.9, strength: opts.strength ?? 0.72, color: opts.color ?? [0.02, 0.022, 0.03], spread: opts.spread ?? 0.8 };
    renderer.uploadMesh(MESH, contactBlobMesh(), 6);
  }

  /** Place this character's patches for the frame (creates or hides entities as the count changes). */
  update(id: string, points: readonly ContactPoint[]): void {
    let ids = this.owned.get(id);
    if (!ids) { ids = []; this.owned.set(id, ids); }
    const o = this.opts;
    for (let i = 0; i < Math.max(points.length, ids.length); i++) {
      const p = points[i];
      let eid = ids[i];
      if (!eid && p) {
        eid = `cshadow_${id}_${i}` as EntityId;
        this.scene.add({ id: eid, name: eid, components: {
          [Tag.Transform]: { position: [0, o.groundY, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
          [Tag.Mesh]: { geometry: { kind: "procedural", generator: "contact-blob", seed: 0 }, material: { kind: "unlit", color: [...o.color] as Vec3, opacity: 0, blend: "multiply" }, visible: true },
        } });
        ids.push(eid);
      }
      if (!eid) continue;
      const mesh = this.scene.get(eid)?.components[Tag.Mesh];
      if (!mesh) continue;
      if (!p) { mesh.visible = false; continue; }
      const patch = contactPatch(p.at[1]! - o.groundY, p.radius, p.strength ?? o.strength, o);
      mesh.visible = patch.opacity > 0.01;
      if (mesh.material.kind === "unlit") mesh.material.opacity = patch.opacity;
      this.scene.setLocalTransform(eid, [p.at[0]!, o.groundY + 0.012, p.at[2]!], [0, 0, 0, 1], [patch.radius, 1, patch.radius]);
    }
  }

  /** Hide a character's patches (e.g. while it is off screen). */
  hide(id: string): void {
    for (const eid of this.owned.get(id) ?? []) { const m = this.scene.get(eid)?.components[Tag.Mesh]; if (m) m.visible = false; }
  }

  remove(id: string): void {
    for (const eid of this.owned.get(id) ?? []) this.scene.remove(eid);
    this.owned.delete(id);
  }

  clear(): void {
    for (const id of [...this.owned.keys()]) this.remove(id);
  }
}
