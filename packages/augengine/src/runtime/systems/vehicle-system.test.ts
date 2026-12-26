import { describe, it, expect } from "vitest";
import { Scene } from "../../scene/scene.js";
import { Tag, type EntityId, type SceneSpec } from "../../scene/types.js";
import {
  GameTag,
  getGameComponent,
  setGameComponent,
  type VehicleComponent,
} from "./components.js";
import { VehicleSystem, lateralGripFraction } from "./vehicle-system.js";
import { buildSystemContext } from "./system.js";
import { v3Length } from "../../scene/math.js";

function makeScene(): Scene {
  const spec: SceneSpec = {
    schemaVersion: 1,
    source: { kind: "authored", path: "test" },
    entities: [
      {
        id: "car" as EntityId,
        name: "sports-car",
        components: {
          [Tag.Transform]: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], parent: null },
        },
      },
      {
        id: "floor" as EntityId,
        name: "floor",
        components: {
          [Tag.Transform]: { position: [0, -1, 0], rotation: [0, 0, 0, 1], scale: [100, 0.1, 100], parent: null },
          [Tag.Collider]: { shape: "box", extents: [50, 0.05, 50] },
        },
      },
    ],
  };
  const scene = new Scene(spec);
  setGameComponent<VehicleComponent>(scene.get("car" as EntityId)!, GameTag.Vehicle, {
    throttle: 0,
    steering: 0,
    handbrake: false,
    enginePower: 40.0,
    maxSpeed: 30.0,
    brakeForce: 20.0,
    turnSpeed: 2.0,
    aerodynamicDrag: 0.05,
    rollingResistance: 0.02,
    tireGrip: 0.8,
    suspensionStiffness: 15.0,
    suspensionDamping: 2.0,
    suspensionRestLength: 1.0,
    centerOfMassOffset: -0.1,
    mass: 1000.0,
    velocity: [0, 0, 0],
    yaw: 0,
    isGrounded: false,
    groundNormal: [0, 1, 0],
  });
  return scene;
}

describe("VehicleSystem", () => {
  it("accelerates forward when throttle is positive", () => {
    const scene = makeScene();
    const system = new VehicleSystem();
    const ctx = buildSystemContext(0, [0, 0, 0], 1);
    
    const car = scene.get("car" as EntityId)!;
    const vehicle = getGameComponent<VehicleComponent>(car, GameTag.Vehicle)!;
    vehicle.throttle = 1.0;

    system.update(scene, 0.1, ctx);
    
    expect(vehicle.velocity[2]).toBeLessThan(0); // in glTF, forward is -Z
    const tx = car.components[Tag.Transform]!;
    expect(tx.position[2]).toBeLessThan(0);
  });

  it("steers and changes yaw when steering is non-zero", () => {
    const scene = makeScene();
    const system = new VehicleSystem();
    const ctx = buildSystemContext(0, [0, 0, 0], 1);
    
    const car = scene.get("car" as EntityId)!;
    const vehicle = getGameComponent<VehicleComponent>(car, GameTag.Vehicle)!;
    vehicle.throttle = 1.0;
    vehicle.steering = 1.0; // turn right
    vehicle.velocity = [0, 0, -5]; // need velocity to steer

    system.update(scene, 0.1, ctx);
    
    expect(vehicle.yaw).toBeLessThan(0); // steering right decreases yaw in right-handed coords
  });

  it("decelerates when braking", () => {
    const scene = makeScene();
    const system = new VehicleSystem();
    const ctx = buildSystemContext(0, [0, 0, 0], 1);
    
    const car = scene.get("car" as EntityId)!;
    const vehicle = getGameComponent<VehicleComponent>(car, GameTag.Vehicle)!;
    vehicle.velocity = [0, 0, -10]; // going forward
    vehicle.throttle = -1.0; // brake

    system.update(scene, 0.1, ctx);
    
    // Braking reduces the speed magnitude (Z goes from -10 to closer to 0)
    expect(vehicle.velocity[2]).toBeGreaterThan(-10);
  });

  it("drifts with reduced grip when handbrake is engaged", () => {
    const system = new VehicleSystem();
    const ctx = buildSystemContext(0, [0, 0, 0], 1);

    const slideAfter = (handbrake: boolean): number => {
      const scene = makeScene();
      const car = scene.get("car" as EntityId)!;
      const vehicle = getGameComponent<VehicleComponent>(car, GameTag.Vehicle)!;
      vehicle.velocity = [5, 0, -5]; // sliding diagonally
      vehicle.handbrake = handbrake;
      // 0.1 s = six 60 Hz frames of lateral grip (dt-independent since 2026-12).
      system.update(scene, 0.1, ctx);
      return Math.abs(vehicle.velocity[0]);
    };

    // Slide should persist longer because grip is reduced: at grip 0.8 the
    // lateral velocity is essentially gone after 0.1 s, at 0.16 most remains.
    const gripped = slideAfter(false);
    const drifting = slideAfter(true);
    expect(gripped).toBeLessThan(0.05);
    expect(drifting).toBeGreaterThan(1.5);
    expect(drifting).toBeGreaterThan(gripped * 10);
  });

  it("adjusts handling, applies water drag and sets surfaceType/waterSpray when on water_glide", () => {
    const scene = makeScene();
    const system = new VehicleSystem();
    const ctx = buildSystemContext(0, [0, 0, 0], 1);

    // Set the floor entity to be a water_glide race surface
    const floor = scene.get("floor" as EntityId)!;
    (floor.components as any)["game.race_surface"] = {
      surface: "water_glide",
      beat: "spray_gate",
      routeIndex: 4
    };

    const car = scene.get("car" as EntityId)!;
    const vehicle = getGameComponent<VehicleComponent>(car, GameTag.Vehicle)!;
    vehicle.velocity = [0, 0, -20]; // moving fast forward

    system.update(scene, 0.1, ctx);

    // Assert that the surface type is identified as "water"
    expect(vehicle.surfaceType).toBe("water");
    // Assert that waterSpray is calculated (proportional to speed) and is > 0
    expect(vehicle.waterSpray).toBeGreaterThan(0);
    expect(vehicle.waterSpray).toBeLessThanOrEqual(1.0);
    // Since drag multiplier is 3x on water, velocity decay should be faster than standard drag.
    expect(vehicle.velocity[2]).toBeGreaterThan(-20);
  });
});

describe("lateralGripFraction", () => {
  it("equals the grip value at a 60 Hz frame", () => {
    expect(lateralGripFraction(0.8, 1 / 60)).toBeCloseTo(0.8, 9);
    expect(lateralGripFraction(0.3, 1 / 60)).toBeCloseTo(0.3, 9);
  });

  it("compounds across frame lengths so two 1/120 s frames remove what one 1/60 s frame does", () => {
    const g = 0.8;
    const half = lateralGripFraction(g, 1 / 120);
    const twoHalves = 1 - (1 - half) * (1 - half);
    expect(twoHalves).toBeCloseTo(lateralGripFraction(g, 1 / 60), 9);
  });

  it("never reverses the slide for grip >= 1 and removes nothing at grip 0", () => {
    expect(lateralGripFraction(1.1, 1 / 60)).toBeLessThanOrEqual(1);
    expect(lateralGripFraction(1.1, 1 / 60)).toBeGreaterThan(0.99);
    expect(lateralGripFraction(0, 1 / 30)).toBe(0);
  });

  it("leaves the same lateral velocity after one 1/30 s step as after two 1/60 s steps", () => {
    const run = (dts: number[]) => {
      const scene = makeScene();
      const system = new VehicleSystem();
      const ctx = buildSystemContext(0, [0, 0, 0], 1);
      const car = scene.get("car" as EntityId)!;
      const vehicle = getGameComponent<VehicleComponent>(car, GameTag.Vehicle)!;
      vehicle.tireGrip = 0.5;
      vehicle.velocity = [6, 0, -6];
      // Settle the suspension so both runs start grounded identically.
      system.update(scene, 1 / 60, ctx);
      vehicle.velocity = [6, 0, -6];
      for (const dt of dts) system.update(scene, dt, ctx);
      return vehicle.velocity[0];
    };
    const one = run([1 / 30]);
    const two = run([1 / 60, 1 / 60]);
    // Lateral slide decays by the same per-second amount; gravity/suspension
    // differences between the step patterns are vertical, so X should agree.
    expect(Math.abs(one - two)).toBeLessThan(0.05 * 6);
  });
});
