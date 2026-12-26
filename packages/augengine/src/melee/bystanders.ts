/**
 * Bystanders (opt-in): a ring of cheap people-shaped silhouettes at the edges of a street fight
 * that watch and react. Each is five instanced primitives (legs, torso, head, two arms), dark and
 * rim-lit so they read as shapes against the lights. Some hold up a phone (a small glowing screen)
 * to film. They turn toward the fight, sway, flinch back from heavy hits near them and throw their
 * arms up on knock-outs and finishers. Deterministic for a given seed.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";

export interface BystanderSpot { x: number; z: number; /** Height scale (default 1). */ h?: number }

export interface BystanderOptions {
  seed?: number;
  /** Body colours (dark); picked per person. */
  palette?: ReadonlyArray<readonly [number, number, number]>;
  /** Share that film on a phone (default 0.3). */
  phones?: number;
  /** Rim on the silhouettes (renderer material rim; default 1.2) and its colour. */
  rim?: number;
  rimColor?: readonly [number, number, number];
  prefix?: string;
}

type Mood = "watch" | "flinch" | "cheer";

interface Person {
  x: number; z: number; h: number;
  yaw: number; phase: number; phone: boolean;
  ids: EntityId[];
  mood: Mood; moodT: number; back: number; arms: number;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const quatY = (yaw: number): [number, number, number, number] => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
/** q = qy(yaw) * qx(pitch). */
const quatYX = (yaw: number, pitch: number): [number, number, number, number] => {
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2);
  return [cy * sx, sy * cx, -sy * sx, cy * cx];
};

export class Bystanders {
  readonly people: Person[] = [];
  private time = 0;

  constructor(private readonly scene: Scene, spots: readonly BystanderSpot[], o: BystanderOptions = {}) {
    const R = rng(o.seed ?? 3);
    const pal = o.palette ?? [[0.06, 0.06, 0.07], [0.09, 0.07, 0.06], [0.05, 0.06, 0.09], [0.1, 0.09, 0.08], [0.08, 0.04, 0.05]];
    const prefix = o.prefix ?? "bys";
    spots.forEach((s, i) => {
      const c = pal[Math.floor(R() * pal.length)]!;
      const phone = R() < (o.phones ?? 0.3);
      const ids: EntityId[] = [];
      const parts: Array<["box" | "sphere", readonly [number, number, number]]> = [["box", c], ["box", c], ["sphere", [c[0] * 0.8, c[1] * 0.7, c[2] * 0.6]], ["box", c], ["box", c]];
      parts.forEach(([shape, col], k) => {
        const id = `${prefix}_${i}_${k}` as EntityId;
        ids.push(id);
        scene.add({ id, name: id, components: {
          [Tag.Transform]: { position: [s.x, 1, s.z], rotation: [0, 0, 0, 1], scale: [0.3, 0.3, 0.3], parent: null },
          [Tag.Mesh]: { geometry: { kind: "primitive", shape }, material: { kind: "pbr", baseColor: [...col] as Vec3, metallic: 0, roughness: 0.9, rim: o.rim ?? 1.2, ...(o.rimColor ? { rimColor: [...o.rimColor] as Vec3 } : {}) }, visible: true },
        } });
      });
      if (phone) {
        const id = `${prefix}_${i}_phone` as EntityId;
        ids.push(id);
        scene.add({ id, name: id, components: {
          [Tag.Transform]: { position: [s.x, 1.5, s.z], rotation: [0, 0, 0, 1], scale: [0.07, 0.13, 0.01], parent: null },
          [Tag.Mesh]: { geometry: { kind: "primitive", shape: "box" }, material: { kind: "pbr", baseColor: [0.02, 0.02, 0.02], metallic: 0, roughness: 0.3, emissive: [0.9, 1.1, 1.4] }, visible: true },
        } });
      }
      this.people.push({ x: s.x, z: s.z, h: (s.h ?? 1) * (0.92 + R() * 0.16), yaw: 0, phase: R() * Math.PI * 2, phone, ids, mood: "watch", moodT: 0, back: 0, arms: phone ? 1 : 0 });
    });
  }

  /** A blow at `at`: heavy ones make people within 6 m flinch back; KOs / finishers make some cheer. */
  react(at: Vec3, kind: "hit" | "heavy" | "ko" | "finisher"): void {
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i]!;
      const d = Math.hypot(p.x - at[0], p.z - at[2]);
      if (kind === "heavy" && d < 6) { p.mood = "flinch"; p.moodT = 0.6; }
      else if ((kind === "ko" || kind === "finisher") && d < 14) {
        const cheer = ((i * 7 + Math.floor(this.time * 10)) % 3) !== 0;
        if (d < 4 && kind === "finisher") { p.mood = "flinch"; p.moodT = 0.7; }
        else if (cheer) { p.mood = "cheer"; p.moodT = 1.1 + (i % 3) * 0.2; }
      }
    }
  }

  /** Advance: everyone faces `focus` (the fight) and moves. */
  update(dt: number, focus: Vec3): void {
    this.time += dt;
    for (const p of this.people) {
      p.moodT -= dt;
      if (p.moodT <= 0 && p.mood !== "watch") p.mood = "watch";
      const wantYaw = Math.atan2(focus[0] - p.x, focus[2] - p.z);
      let dy = wantYaw - p.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      p.yaw += dy * (1 - Math.exp(-3 * dt));
      const wantBack = p.mood === "flinch" ? 0.35 : 0;
      p.back += (wantBack - p.back) * (1 - Math.exp(-(p.mood === "flinch" ? 14 : 2.5) * dt));
      const wantArms = p.mood === "cheer" ? 2 : p.phone ? 1 : 0;
      p.arms += (wantArms - p.arms) * (1 - Math.exp(-9 * dt));
      this.pose(p);
    }
  }

  private pose(p: Person): void {
    const S = this.scene;
    const H = p.h;
    const sway = Math.sin(this.time * 1.3 + p.phase) * 0.03;
    const bounce = p.mood === "cheer" ? Math.abs(Math.sin(this.time * 9 + p.phase)) * 0.06 : 0;
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw), rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    const bx = p.x - fx * p.back * 0.5, bz = p.z - fz * p.back * 0.5;
    const lean = -p.back * 0.5 + (p.mood === "watch" ? 0.06 : 0);
    const q = quatYX(p.yaw, lean);
    // legs, torso, head
    S.setLocalTransform(p.ids[0]!, [bx, 0.42 * H + bounce, bz], quatY(p.yaw), [0.3 * H, 0.84 * H, 0.18 * H]);
    const ty = 1.12 * H + bounce;
    S.setLocalTransform(p.ids[1]!, [bx + fx * lean * 0.3 + rx * sway, ty, bz + fz * lean * 0.3 + rz * sway], q, [0.4 * H, 0.58 * H, 0.22 * H]);
    const hy = 1.56 * H + bounce;
    // (The sphere primitive is radius 1: these are half extents.)
    S.setLocalTransform(p.ids[2]!, [bx + fx * lean * 0.55 + rx * sway * 1.4, hy, bz + fz * lean * 0.55 + rz * sway * 1.4], q, [0.1 * H, 0.12 * H, 0.105 * H]);
    // Arms: hanging (0) -> phone up in front of the face (1) -> both up (2).
    const a = p.arms;
    for (const side of [-1, 1]) {
      const id = p.ids[side < 0 ? 3 : 4]!;
      const up = a <= 1 ? (side > 0 ? a * 0.6 : 0) : 0.6 + (a - 1) * 0.4 * (side > 0 ? 1 : 1);
      const ang = side > 0 ? up * 2.6 : (a > 1 ? (a - 1) * 2.6 : 0);
      const sx = bx + rx * side * 0.26 * H, sz = bz + rz * side * 0.26 * H, sy = 1.36 * H + bounce;
      // Hang straight down, rotate forward/up by `ang` about the side axis.
      const len = 0.62 * H;
      const dirY = -Math.cos(ang), dirF = Math.sin(ang);
      S.setLocalTransform(id, [sx + fx * dirF * len * 0.5, sy + dirY * len * 0.5, sz + fz * dirF * len * 0.5], quatYX(p.yaw, -ang), [0.1 * H, len, 0.1 * H]);
    }
    if (p.phone) {
      const ph = p.ids[5]!;
      const vis = S.get(ph)?.components[Tag.Mesh];
      if (vis) vis.visible = p.arms > 0.5 && p.arms < 1.6;
      S.setLocalTransform(ph, [bx + fx * 0.42 * H + rx * 0.1 * H, 1.52 * H + bounce, bz + fz * 0.42 * H + rz * 0.1 * H], quatY(p.yaw), [0.07, 0.13, 0.012]);
    }
  }

  dispose(): void {
    for (const p of this.people) for (const id of p.ids) this.scene.remove(id);
    this.people.length = 0;
  }
}
