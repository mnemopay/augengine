/** Character system barrel. */

export {
  buildBoneMatrices,
  skinVertexLBS,
  skinVertexDQ,
  boneDualQuats,
  writeDualQuat,
  DQ_FLOATS_PER_JOINT,
} from "./skinning.js";
export { heroCapsules, type HeroCapsule, type HeroCapsuleOptions } from "./hero-capsules.js";
export { ContactShadows, contactBlobMesh, contactPatch, type ContactPoint, type ContactShadowOptions, type ContactMeshUploader } from "./contact-shadows.js";
export { CharacterLod, pickLod, screenHeightFraction } from "./character-lod.js";
export { parseBvh, bvhClip, type BvhFile, type BvhJoint } from "./bvh.js";
export {
  HERO_BUDGET, CROWD_BUDGET, RECOMMENDED_BONES, FIGHTER_CLIPS,
  characterFacts, checkCharacter, checkClips, clipFacts, trimClip, retimeContact, contactTime,
  type IntakeBudget, type IntakeCheck, type CheckLevel, type CharacterFacts, type ClipSpec, type ClipFacts,
} from "./intake.js";

export {
  buildRetargetConfig,
  retargetFrame,
  prepareSkeleton,
  forceTpose,
  detectMirrorX,
  legLength,
  makeIdentityFrame,
  MIXAMO_TO_VRM_DEFAULT,
  type Skeleton,
  type SkeletonJoint,
  type JointMap,
  type MotionFrame,
  type RetargetConfig,
} from "./retarget.js";

export {
  solveTwoBoneIK,
  footLock,
  type TwoBoneIKInput,
  type TwoBoneIKResult,
} from "./ik.js";

export {
  sampleTrack,
  clipTime,
  AnimStateMachine,
  type JointTrack,
  type AnimationClip,
  type AnimState,
  type AnimTransition,
  type BlendTree,
  type BlendChild,
} from "./animation.js";

export {
  MEDIAPIPE_POSE_LANDMARKS,
  MEDIAPIPE_SKELETON_JOINTS,
  MEDIAPIPE_TO_VRM,
  MEDIAPIPE_TO_MIXAMO,
  makeMediaPipeSkeleton,
  mediaPipeFrameToMotionFrame,
  type MediaPipeFrame,
} from './mediapipe.js';

export { fitMediaPipeFrame } from './mediapipe-fit.js';

export {
  createMaya,
  MAYA_DEFAULT_ENTITY_ID,
  MAYA_MEMORY_NAMESPACE,
  MAYA_VOICE,
  MAYA_PERSONA,
  MAYA_SEED_MEMORIES,
  MAYA_DIALOGUE,
  type MayaCompanion,
  type MayaBrain,
  type MayaReaction,
  type CreateMayaOptions,
  type DialogueBeat,
  type MayaDialogueScript,
} from "./maya.js";

export {
  MotionMatchingDatabase,
  MotionMatchingController,
  type DatabaseFrame,
  type MotionMatchingQuery,
} from "./motion-matching.js";


export {
  HUMANOID_BONES,
  HUMANOID_PARENT,
  REQUIRED_BONES,
  ARKIT_52,
  humanoidBoneOf,
  mapHumanoidBones,
  resolveHumanoidRig,
  missingHumanoidBones,
  arkitCoverage,
  type HumanoidBone,
} from "./humanoid.js";

export {
  retargetClip,
  humanoidNodes,
  rigFromGltfRoot,
  type RigNode,
  type RigSource,
  type RetargetClipOptions,
  type RetargetClipResult,
} from "./retarget-clip.js";

export {
  IK_TWO_BONE,
  LOOK_AT,
  solveTwoBoneWorld,
  lookAtDelta,
  applyTwoBone,
  applyLookAt,
  applyIkComponents,
  isDescendant,
  twoBoneChainProblem,
  type IkTwoBoneComponent,
  type LookAtComponent,
  type TwoBoneSolution,
  type ApplyIkOptions,
} from "./ik-runtime.js";

export {
  FACE_RIG_SHAPES,
  FACE_RIG_INDEX,
  FACE_RIG_APPROXIMATE,
  VISEME_SHAPES,
  faceRigWeights,
  remapFaceRigWeights,
  visemeFrameToFaceRig,
  findHeadBox,
  faceMaps,
  proportionalLandmarks,
  detectFaceLandmarks,
  faceLandmarksFromMeshPoints,
  FACE_MESH_POINTS,
  FACE_MESH_OVAL,
  OUTLINE_GROW,
  buildFaceRig,
  shapeDelta,
  OrthoCaster,
  type FaceRigShape,
  type FaceSourceMesh,
  type FaceTextureSampler,
  type HeadBox,
  type FaceLandmarks,
  type FaceMaps,
  type FaceRigOptions,
  type FaceRigResult,
} from "./face-rig.js";

export { PoseSolver, qmul, qinv, qnorm, qaxis, qscale, qslerpish, qrot, qfromto, type V3, type Q4, type RootXform } from "./pose-solver.js";
export { mergeCharacter, assertSharedSkin, uploadCharacter, mergeTexturedCharacter, uploadTexturedCharacter, buildCharacterInstance, type MergedMesh, type CharacterInstance, type MeshUploader, type TexturedMeshUploader, type UploadCharacterOptions, type UploadTexturedOptions } from "./merged-character.js";
export { paintRegions, silhouetteMetrics, type PaintRule, type PaintableMesh, type SilhouetteMetrics } from "./outfit.js";
export { SpringChain, quatYTo, type SpringChainOptions } from "./spring-chain.js";
export { bulkMesh, lengthenBones, skinSkeleton, jointFactors, bodyFrame, meshBounds, bindPositionFromInverseBind, type BulkFactor, type ProportionRules, type BoneLengthRules, type SkinSkeleton, type BulkableMesh, type BodyFrame } from "./proportions.js";
export { bindClipFile, serializeClip, type ClipFile, type ClipFileNode } from "./clip-file.js";
export { deformationReport, poseWorldMatrices, skinPositions, meshEdges, frameStats, type DeformClipReport, type DeformFrameStats, type DeformCheckOptions } from "./deform-check.js";
export { pinDetachedFeet, detachedFeetLayout, type DetachedFeetLayout } from "./retarget-fixup.js";
