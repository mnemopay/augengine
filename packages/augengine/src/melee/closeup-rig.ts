/**
 * Close-up presentation for detailed characters (fight intros, victory poses, select screens): a
 * camera framing and a three-point light rig that flatter a detailed face and body, opt-in.
 *
 *  - Framing by shot size ("face" / "bust" / "waist" / "full") at a long-lens field of view
 *    (85 mm equivalent by default): long lenses flatten features the way portrait photographers
 *    want, and keep the background small and soft behind the subject.
 *  - Three lights placed relative to the subject AND the camera, so they follow every shot: a key
 *    40 degrees off the lens and 30 degrees up (shape and modelling on the face), a fill low on the
 *    other side at a quarter of the key (keeps the shadow side readable on a phone), and a rim from
 *    behind on the shadow side (separates the silhouette from a dark set; tinted per character).
 *  - Background separation instead of depth-of-field: the rig suggests a denser, darker fog for
 *    the shot. A depth-of-field post pass would need the depth buffer, which on the iPhone default
 *    (4x MSAA) is multisampled and would need an extra resolve every frame of the close-up - not
 *    cheap on the target device. Distance haze behind a lit subject reads as depth for free.
 *
 * Pure placement maths (`closeUpShot`, `threePointLights`) plus `CloseUpRig`, which owns the three
 * light entities in a scene. The renderer keeps the 8 point lights nearest the camera, so during a
 * close-up these three always make the cut.
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId, type Vec3 } from "../scene/types.js";
import type { ShotKey } from "./brawl-camera.js";

export type ShotSize = "face" | "bust" | "waist" | "full";

export interface CloseUpSubject {
  /** Head joint (world). */
  head: readonly number[];
  /** Feet / root on the ground (world); framing uses it for "full" and for the subject's height. */
  root: readonly number[];
  /** The way the subject faces (yaw, radians; forward = (sin, cos)). */
  facing: number;
}

export interface CloseUpOptions {
  size?: ShotSize;
  /** Lens focal length in mm (35 mm equivalent, default 85). */
  focalMm?: number;
  /** Which side of the face the camera favours: +1 the subject's left, -1 their right (default +1). */
  side?: 1 | -1;
  /** Camera angle off the subject's facing, degrees (default 25: a three-quarter view). */
  angleDeg?: number;
  /** Camera height relative to the eyes, metres (default -0.04: a touch low, heroic). */
  eyeLevel?: number;
  /** Screen aspect (width / height) - landscape phones are ~2.17. Default 2.17. */
  aspect?: number;
}

/** Vertical field of view (radians) of a 35 mm-equivalent focal length. */
export function fovForFocal(mm: number): number {
  return 2 * Math.atan(24 / (2 * Math.max(1, mm)));
}

/** How much of the subject a shot size shows, from the top of the head down (metres of a 1.8 m person, scaled). */
const SIZE_SPAN: Record<ShotSize, number> = { face: 0.42, bust: 0.72, waist: 1.12, full: 2.05 };

/**
 * The camera for a close-up: eye position, look target and vertical fov, so that the shot size
 * fills the frame height with headroom (eyes about a third down from the top).
 */
export function closeUpShot(s: CloseUpSubject, o: CloseUpOptions = {}): ShotKey {
  const size = o.size ?? "bust";
  const fov = fovForFocal(o.focalMm ?? 85);
  const height = Math.max(0.5, s.head[1]! - s.root[1]! + 0.12);
  const span = SIZE_SPAN[size] * (height / 1.8);
  // Frame `span` metres vertically (plus 12 % headroom): distance from the fov.
  const dist = (span * 1.12) / (2 * Math.tan(fov / 2));
  const side = o.side ?? 1;
  const ang = s.facing + side * ((o.angleDeg ?? 25) * Math.PI) / 180;
  const topY = s.head[1]! + 0.12 * (height / 1.8);
  const midY = topY - span * 0.5 + span * 0.06;
  const target: Vec3 = [s.head[0]!, size === "full" ? (s.root[1]! + topY) / 2 : midY, s.head[2]!];
  const eyeY = size === "full" ? target[1] - 0.15 : s.head[1]! + (o.eyeLevel ?? -0.04);
  const eye: Vec3 = [target[0] + Math.sin(ang) * dist, eyeY, target[2] + Math.cos(ang) * dist];
  return { eye, target, fov };
}

export interface RigLight { role: "key" | "fill" | "rim"; position: Vec3; color: Vec3; intensity: number; range: number }

export interface ThreePointOptions {
  /** Key intensity (renderer point-light units; default 9). */
  key?: number;
  /** Fill as a fraction of the key (default 0.25). */
  fillRatio?: number;
  /** Rim intensity as a fraction of the key (default 1.4: rims want to be hot). */
  rimRatio?: number;
  keyColor?: Vec3;
  fillColor?: Vec3;
  /** Rim colour (per character: the fighters warm, a boss red). */
  rimColor?: Vec3;
}

/**
 * Key / fill / rim around a subject for a given camera eye. The key sits on the camera's side the
 * shot favours (so the lit side of the face is the side we see more of - "broad" lighting reads
 * better small on a phone than "short" lighting), the rim behind on the far side.
 */
export function threePointLights(s: CloseUpSubject, eye: readonly number[], o: ThreePointOptions = {}): RigLight[] {
  const h: Vec3 = [s.head[0]!, s.head[1]!, s.head[2]!];
  // Camera direction around the subject (horizontal).
  let cx = eye[0]! - h[0], cz = eye[2]! - h[2];
  const cl = Math.hypot(cx, cz) || 1;
  cx /= cl; cz /= cl;
  const rot = (deg: number): [number, number] => { const a = (deg * Math.PI) / 180; return [cx * Math.cos(a) - cz * Math.sin(a), cx * Math.sin(a) + cz * Math.cos(a)]; };
  const at = (deg: number, dist: number, up: number): Vec3 => { const [x, z] = rot(deg); return [h[0] + x * dist, h[1] + up, h[2] + z * dist]; };
  const key = o.key ?? 9;
  return [
    { role: "key", position: at(40, 1.25, 0.65), color: o.keyColor ?? [1, 0.9, 0.78], intensity: key, range: 5 },
    { role: "fill", position: at(-55, 1.6, -0.1), color: o.fillColor ?? [0.62, 0.72, 1], intensity: key * (o.fillRatio ?? 0.25), range: 5 },
    { role: "rim", position: at(-150, 1.1, 0.55), color: o.rimColor ?? [1, 0.6, 0.3], intensity: key * (o.rimRatio ?? 1.4), range: 4 },
  ];
}

/** Fog for background separation during a close-up: denser and darker than the set's own. */
export function separationFog(base: { fogColor: readonly number[]; fogDensity: number }, amount = 1): { fogColor: Vec3; fogDensity: number } {
  const k = Math.max(0, Math.min(1, amount));
  return {
    fogColor: [base.fogColor[0]! * (1 - 0.45 * k), base.fogColor[1]! * (1 - 0.45 * k), base.fogColor[2]! * (1 - 0.45 * k)],
    fogDensity: base.fogDensity * (1 + 1.6 * k),
  };
}

/** Owns the rig's three point-light entities: they exist only while a close-up is showing. */
export class CloseUpRig {
  private readonly ids: EntityId[];
  private on = false;

  constructor(private readonly scene: Scene, prefix = "closeup") {
    this.ids = (["key", "fill", "rim"] as const).map((r) => `${prefix}_${r}` as EntityId);
  }

  get active(): boolean {
    return this.on;
  }

  /** Place (or move) the lights for this subject and camera eye. */
  show(s: CloseUpSubject, eye: readonly number[], o: ThreePointOptions = {}): RigLight[] {
    const lights = threePointLights(s, eye, o);
    lights.forEach((l, i) => {
      const id = this.ids[i]!;
      if (!this.scene.get(id)) {
        this.scene.add({ id, name: id, components: {
          [Tag.Transform]: { position: [...l.position] as Vec3, rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
          [Tag.Light]: { kind: "point", color: [...l.color] as Vec3, intensity: l.intensity, range: l.range },
        } });
        return;
      }
      this.scene.setLocalTransform(id, l.position, [0, 0, 0, 1], [1, 1, 1]);
      const c = this.scene.get(id)?.components[Tag.Light];
      if (c) { c.color = [...l.color] as Vec3; c.intensity = l.intensity; c.range = l.range; }
    });
    this.on = true;
    return lights;
  }

  /** Remove the lights (the set's own lights are back to all eight slots). */
  hide(): void {
    for (const id of this.ids) if (this.scene.get(id)) this.scene.remove(id);
    this.on = false;
  }
}
