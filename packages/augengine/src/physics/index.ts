/** Physics tier 2 — colliders, ragdoll, particles. Phase 11. Phase 5 (brawler): ParticleRagdoll, DebrisWorld. */

export {
  aabbForCollider,
  aabbOverlap,
  sphereSphere,
  sphereCapsule,
  capsuleCapsule,
  sphereMesh,
  sphereAabb,
  capsuleAabb,
  buildBvh,
  type AABB,
  type Sphere,
  type Capsule,
  type MeshCollider,
  type Collider,
  type ContactManifold,
  type BvhNode,
} from "./colliders.js";

export {
  KinematicCharacterController,
  type CharacterControllerOptions,
} from "./character-controller.js";

export {
  raycast,
  rayAabb,
  raySphere,
  rayCapsule,
  type RayHit,
  type RaycastOptions,
} from "./raycast.js";

export {
  Ragdoll,
  ParticleRagdoll,
  type RagdollBone,
  type RagdollPinJoint,
  type RagdollOptions,
  type RagdollParticleDef,
  type RagdollLinkDef,
  type RagdollHingeDef,
  type RagdollBox,
  type ParticleRagdollOptions,
} from "./ragdoll.js";

export {
  ParticleBuffer,
  PARTICLE_STEP_WGSL,
  type Particle,
  type EmitterDef,
  type EmitterShape,
} from "./particles.js";

export { DebrisWorld, type DebrisSpawn, type DebrisShape, type DebrisBox, type DebrisWorldOptions } from "./rigid-debris.js";

export { PhysicsSystem } from "./system.js";
export type { PhysicsContact, PhysicsSnapshot, OverlapShape } from "./system.js";
