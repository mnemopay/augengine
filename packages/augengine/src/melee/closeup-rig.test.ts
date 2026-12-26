/** Close-up presentation: long-lens framing by shot size, a three-point rig that follows the camera, background separation. */
import { describe, expect, it } from "vitest";
import { Scene } from "../scene/scene.js";
import { Tag, type EntityId } from "../scene/types.js";
import { CloseUpRig, closeUpShot, fovForFocal, separationFog, threePointLights } from "./closeup-rig.js";

const subject = { head: [0, 1.7, 0], root: [0, 0, 0], facing: 0 };

describe("close-up framing", () => {
  it("85 mm is about a 16 degree vertical field of view; 50 mm about 27", () => {
    expect((fovForFocal(85) * 180) / Math.PI).toBeCloseTo(16.1, 1);
    expect((fovForFocal(50) * 180) / Math.PI).toBeCloseTo(27.0, 1);
  });

  it("tighter shot sizes put the camera closer; it stands in front of the subject, a three-quarter turn off", () => {
    const face = closeUpShot(subject, { size: "face" }), bust = closeUpShot(subject, { size: "bust" }), full = closeUpShot(subject, { size: "full" });
    const d = (s: typeof face) => Math.hypot(s.eye[0] - s.target[0], s.eye[2] - s.target[2]);
    expect(d(face)).toBeLessThan(d(bust));
    expect(d(bust)).toBeLessThan(d(full));
    expect(bust.eye[2]).toBeGreaterThan(0); // facing +z
    const ang = (Math.atan2(bust.eye[0], bust.eye[2]) * 180) / Math.PI;
    expect(ang).toBeCloseTo(25, 0);
    expect(closeUpShot(subject, { side: -1 }).eye[0]).toBeLessThan(0);
    // The face shot's target sits around the eyes.
    expect(face.target[1]).toBeGreaterThan(1.5);
  });

  it("the rig: key on the camera's side and above, fill low and dim on the other side, rim behind", () => {
    const shot = closeUpShot(subject, { size: "bust" });
    const [key, fill, rim] = threePointLights(subject, shot.eye);
    const toCam = [shot.eye[0] - 0, shot.eye[2] - 0];
    const dot = (p: readonly number[]) => (p[0]! * toCam[0]! + p[2]! * toCam[1]!) / Math.hypot(toCam[0]!, toCam[1]!);
    expect(dot(key!.position)).toBeGreaterThan(0);
    expect(dot(rim!.position)).toBeLessThan(0);
    expect(key!.position[1]).toBeGreaterThan(subject.head[1]!);
    expect(fill!.position[1]).toBeLessThan(key!.position[1]);
    expect(fill!.intensity).toBeCloseTo(key!.intensity * 0.25, 6);
    expect(rim!.intensity).toBeGreaterThan(key!.intensity);
  });

  it("background separation: denser, darker fog", () => {
    const f = separationFog({ fogColor: [0.1, 0.06, 0.08], fogDensity: 0.03 });
    expect(f.fogDensity).toBeGreaterThan(0.03);
    expect(f.fogColor[0]).toBeLessThan(0.1);
    expect(separationFog({ fogColor: [0.1, 0.06, 0.08], fogDensity: 0.03 }, 0)).toEqual({ fogColor: [0.1, 0.06, 0.08], fogDensity: 0.03 });
  });

  it("the rig's lights exist only while a close-up shows", () => {
    const scene = new Scene({ schemaVersion: 1, source: { kind: "authored", path: "t" }, entities: [] });
    const rig = new CloseUpRig(scene);
    expect(scene.get("closeup_key" as EntityId)).toBeUndefined();
    rig.show(subject, [1, 1.6, 3]);
    expect(scene.get("closeup_rim" as EntityId)!.components[Tag.Light]!.kind).toBe("point");
    rig.show(subject, [-1, 1.6, 3]);
    expect(rig.active).toBe(true);
    rig.hide();
    expect(scene.get("closeup_key" as EntityId)).toBeUndefined();
    expect(rig.active).toBe(false);
  });
});
