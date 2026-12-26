import { describe, expect, it } from "vitest";
import type { AugEngineAnimationFromGltf } from "../scene/loaders/gltf.js";
import { AnimGraph, createAnimRig, type AnimRigNode } from "./anim-graph.js";

const NODES: AnimRigNode[] = [{ name: "Hips", children: [1] }, { name: "Spine", translation: [0, 1, 0] }];
const yaw = (deg: number) => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
const CLIP: AugEngineAnimationFromGltf = {
  name: "Turn",
  duration: 1,
  tracks: [{ node: 1, path: "rotation", times: Float32Array.from([0, 1]), values: Float32Array.from([...yaw(0), ...yaw(90)]), interpolation: "LINEAR" }],
};
const angle = (g: AnimGraph) => (2 * Math.atan2(g.pose.r[5]!, g.pose.r[7]!) * 180) / Math.PI;

describe("AnimGraph.seek (opt-in clip clock)", () => {
  it("a speed-0 state shows exactly the seeked clip time", () => {
    const g = new AnimGraph(createAnimRig(NODES), [CLIP], { states: [{ name: "strike", motion: { clip: "Turn", speed: 0, loop: false } }], transitions: [] });
    for (const t of [0.25, 0.9, 0.5]) {
      g.seek(t);
      g.update(1 / 60);
      // nlerp between keys: within ~1 degree of the exact slerp angle.
      expect(Math.abs(angle(g) - 90 * t)).toBeLessThan(1.5);
    }
    expect(g.stateDuration("strike")).toBe(1);
  });

  it("clamps one-shot clips and leaves graphs that never seek unchanged", () => {
    const g = new AnimGraph(createAnimRig(NODES), [CLIP], { states: [{ name: "s", motion: { clip: "Turn", loop: false } }], transitions: [] });
    g.update(0.5);
    expect(angle(g)).toBeCloseTo(45, 3);
    g.seek(5);
    g.update(0);
    expect(angle(g)).toBeCloseTo(90, 3);
  });
});
