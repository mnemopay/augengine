/**
 * Level of detail for skinned characters: swap the mesh a character entity draws by how tall it is
 * on screen. Every level must share the skeleton (same joints, same bind pose) - the intake
 * pipeline's LODs do; the renderer re-creates the entity's skinning buffers on a swap, so levels
 * change with hysteresis (no flicker, no per-frame reallocation at a threshold).
 *
 *   const lod = new CharacterLod(scene, view.meshEntityId, [hero0Url, hero1Url], [0.32]);
 *   lod.update(camEye, camFov, characterFeet, 1.85);  // each frame
 */
import type { Scene } from "../scene/scene.js";
import { Tag, type EntityId } from "../scene/types.js";

/** Fraction of the screen height an object `height` metres tall fills at `distance` (vertical fov). */
export function screenHeightFraction(height: number, distance: number, fovY: number): number {
  return height / Math.max(1e-3, 2 * Math.max(1e-3, distance) * Math.tan(fovY / 2));
}

/**
 * Level for a screen-height fraction: thresholds[i] is the smallest fraction that still gets level i
 * (descending, so thresholds[0] gates the hero mesh). Moving to a coarser level needs the fraction
 * to drop `hysteresis` (relative) below the threshold; moving to a finer one, to rise above it.
 */
export function pickLod(frac: number, current: number, thresholds: readonly number[], hysteresis = 0.15): number {
  let want = thresholds.length;
  for (let i = 0; i < thresholds.length; i++) if (frac >= thresholds[i]!) { want = i; break; }
  if (want === current) return current;
  if (want > current) {
    // Coarser: only once clearly below the current level's gate.
    const gate = thresholds[current];
    return gate !== undefined && frac < gate * (1 - hysteresis) ? want : current;
  }
  // Finer: only once clearly above the target level's gate.
  return frac > thresholds[want]! * (1 + hysteresis) ? want : current;
}

export class CharacterLod {
  private level = 0;

  constructor(private readonly scene: Scene, private readonly meshEntity: EntityId, private readonly urls: readonly string[], private readonly thresholds: readonly number[], private readonly hysteresis = 0.15) {
    if (urls.length !== thresholds.length + 1) throw new Error("CharacterLod: one more url than thresholds");
  }

  get current(): number {
    return this.level;
  }

  /** Pick and apply the level for this frame; returns it. */
  update(cameraPos: readonly number[], fovY: number, at: readonly number[], height: number): number {
    const d = Math.hypot(cameraPos[0]! - at[0]!, cameraPos[1]! - (at[1]! + height * 0.5), cameraPos[2]! - at[2]!);
    const next = pickLod(screenHeightFraction(height, d, fovY), this.level, this.thresholds, this.hysteresis);
    if (next !== this.level) {
      const mesh = this.scene.get(this.meshEntity)?.components[Tag.Mesh];
      if (mesh && mesh.geometry.kind === "gltf") {
        mesh.geometry = { kind: "gltf", url: this.urls[next]!, primitiveIndex: mesh.geometry.primitiveIndex ?? 0 };
        this.level = next;
      }
    }
    return this.level;
  }
}
