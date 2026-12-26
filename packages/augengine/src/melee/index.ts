/**
 * Melee kit (alpha): a deterministic crowd street-fight core plus the presentation helpers a
 * third-person brawler needs. Import from `@mnemopay/augengine/melee`. Opt-in: nothing else in the
 * engine imports it.
 *
 *   Logic (headless, deterministic):
 *     MeleeSim             crowd fight: strings, counters, dodges + evade counters, grapples,
 *                          throws, environmental finishers, weapons, ground moves, enemy AI
 *     MeleeRules/FighterDef the data a game supplies (enemies, playable fighters, difficulty)
 *     AttackTokenDirector  at most N attackers at once, spaced grants
 *     InputBuffer          deterministic press buffering
 *     arena helpers        box arena, collision, finisher-prop lookup
 *     bots                 perfect / good / masher players for tests and balance
 *   Presentation (see the other files in this folder): time-remap, reactions, knockdowns,
 *   paired-contact IK, brawl camera (classic / cinematic), haptics, impact audio, impact
 *   presentation (impact.ts: hit plan, world pause, shiver, pooled particles), stance + idle layer.
 */
export * from "./rules.js";
export * from "./arena.js";
export { AttackTokenDirector, type DirectorOptions } from "./director.js";
export { InputBuffer, MELEE_BUTTONS, type MeleeButton } from "./input-buffer.js";
export * from "./sim.js";
export { perfectBot, masherBot, idleBot, type BotOptions } from "./bots.js";
export { FixedStepClock } from "../runtime/fixed-step.js";
export { remapStrikeTime, profileFor, strikeTurn, SNAPPY, type RemapProfile, type StrikePhases } from "./time-remap.js";
export { LeanSpring, Topple, fallCurve, HitReactor, classifyHit, type HitClass, type HitSide } from "./reactions.js";
export { bodyBones, bodyPoint, reachHand, reachFoot, bendToward, envelope, bell, type BodyBones, type BodyPoint } from "./paired.js";
export { MeleeFighterView, meleeGraphSpec, type AnimSet, type GuardStyle, type MeleeViewOptions, type Attachment, type SolveContext, type TailSpec } from "./fighter-view.js";
export { CloseUpRig, closeUpShot, threePointLights, separationFog, fovForFocal, type ShotSize, type CloseUpSubject, type CloseUpOptions, type RigLight, type ThreePointOptions } from "./closeup-rig.js";
export { BrawlCamera, BASE_FOV, type CinematicCameraOptions, type CameraBlocker, type CameraShot, type ShotKey, type SpotlightOptions } from "./brawl-camera.js";
export { impactPlan, HitPause, Shiver, ImpactFx, FX_STYLES, HIT_STOP_CAP, RING_SEGMENTS, SCORCH_SPOKES, type ImpactEvent, type ImpactPlan, type FxKind, type FxStats } from "./impact.js";
export { StanceLayer, type StanceStyle } from "./stance.js";
export { HumanoidRagdoll, RagdollPool, humanoidRagdoll, blendPose, RAG, type RagdollStart } from "./ragdoll-ko.js";
export { Bystanders, type BystanderSpot, type BystanderOptions } from "./bystanders.js";
export { Haptics, detectHapticsBackend, capacitorHapticsBackend, type HapticsBackend, type CapacitorHapticsPlugin, type ImpactStyle } from "./haptics.js";
export { ImpactAudio, PhoneMix, ceilingCurve, type SampleSpec } from "./impact-audio.js";
