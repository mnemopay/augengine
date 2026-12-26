/**
 * AugEngine detective — browser shell for every registered case.
 *
 * State flows one way: UI action → `act()` (rule engine) → new GameState →
 * dialogue (LLM restates the rule gist, guardrailed; offline shows the gist)
 * → memory recorded → UI re-rendered. The renderer only reads the scene.
 */
import { Scene, Tag } from "@mnemopay/augengine";
import { assetUrl } from "./asset-url.js";
import { createLiveRenderer, loadRadianceHdr, lookAtTransform, type WebGpuLiveRenderer } from "@mnemopay/augengine/runtime/live";
import { FramePacer, PerfReadout, QualityController, sceneSignature, type QualitySetting } from "@mnemopay/augengine/runtime/perf";
import { CASEBOOK_TIERS, applyCasebookTier, type CasebookTierSettings } from "./quality.js";
import { layoutFor } from "./scene-layouts.js";
import { placeProps } from "./props.js";
import {
  CASES,
  DEFAULT_CASE_ID,
  act,
  blankMemory,
  caseById,
  caseStats,
  isCaseId,
  newGame,
  publicView,
  recordAccusation,
  recordAsk,
  recordGaveUp,
  recordPresent,
  rememberLine,
  startSession,
  moodFor,
  portraitPath,
  pick,
  rotate,
  hintStatus,
  maxAccusations,
  offlineLine,
  topicChips,
  MAX_CREDIBILITY,
  noObjectionsLeft,
  type AccusationResult,
  type CaseDef,
  type PickBox,
  type V3,
  type Q4,
  type Mood,
  type Action,
  type DialogueContext,
  type EvidenceId,
  type GameState,
  type PlayerMemory,
  type SuspectId,
  type Topic,
  type Utterance,
} from "@mnemopay/augengine-detective";
import { BrowserMemoryStore, clearProgress, loadProgress, playerId, saveProgress } from "./memory-store.js";
import { detectMode, speak, type DialogueMode } from "./llm-client.js";
import { BoardUi } from "./board-ui.js";
import { Coach, type CoachEvent } from "./onboarding.js";
import { TEXT_SCALES, applyPrefs, loadPrefs, savePrefs, type Prefs } from "./settings.js";
import { play, setAmbience, setSound, soundLog, unlockAudio } from "./audio.js";
import {
  CLOSEUP_CAMERA,
  PORTRAIT_HALF,
  PORTRAIT_ROW_HALF,
  buildCaseSpec,
  cameraId,
  canvasUrl,
  headId,
  headPosition,
  objectEntityId,
  portraitRowCenter,
  roomX,
  suspectEntityIds,
} from "./scene.js";
import { paintCanvas, uploadCanvas } from "./portraits.js";
import { fitRoom } from "./framing.js";
import { TapGuard } from "./tap-guard.js";
import { hapticLog, heavyFeedback, hideSplash, isNative, requestStoreReview, setupNativeChrome, tapFeedback, verdictFeedback } from "./native.js";
import { drawShareCard, shareText, shareUrl, verdictLabel } from "./share.js";
import { BannerQueue, GAP, autoSheet, layoutMode, nextSheet, notebookIsPill, overlaps, portraitBudget, sheetHeights, snapSheet, type LayoutMode, type SheetState } from "./layout.js";
import { ClueCard } from "./clue-card.js";
import { presentReady, renderNotebook as drawNotebook, type NotebookSelection } from "./notebook-ui.js";
import { entitlements } from "./purchases.js";
import { localKV, maybeAskForReview, stillOnSolvedCase } from "./review.js";

declare const __APP_VERSION__: string;
const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const FORCE_OFFLINE = params.has("offline");
const LAST_CASE_KEY = "augengine-detective:last-case";
const SUPPORT_EMAIL = "augengine@mnemopay.com";
const REPORTS_KEY = "midnight-casebook:reported-lines";

// ── preferences, sound, onboarding ─────────────────────────────────────
let prefs: Prefs = loadPrefs();
applyPrefs(prefs);
setSound(prefs.sound, prefs.volume);
/** What the server offers; the game only uses it once the player has agreed. */
let serverMode: DialogueMode = "offline";
const board = new BoardUi({ sentences: $("board-sentences"), bank: $("word-bank"), bankTitle: $("bank-title"), bankWords: $("bank-words") }, () => play("tick"));
const coach = new Coach($("coach"), $("coach-text"), () => {
  prefs = { ...prefs, onboarded: true };
  savePrefs(prefs);
});
function coachEvent(e: CoachEvent): void {
  coach.notify(e);
  // The last step points at the board button, which lives in the room panel.
  if (coach.waitingFor === "board-opened") collapse("rooms", false);
}
/** The last line a suspect spoke, so the player can report a generated one. */
let lastLine: { ctx: DialogueContext; text: string; source: "llm" | "offline" } | null = null;
/** Show-evidence row open? Ask-your-own row open? */
let showingEvidence = false;
let askingOwn = false;
/** The statement and the evidence picked in the notebook for "Present". */
let nbSel: NotebookSelection = { statement: null, evidence: null };
/** Which layout the window is in (layout.ts), and the dialogue sheet's height on upright phones. */
let layout: LayoutMode = layoutMode(window.innerWidth, window.innerHeight);
document.documentElement.dataset.layout = layout;
let sheet: SheetState = "half";
/** The player dragged or tapped the sheet: keep their choice until the situation changes. */
let sheetManual = false;

// ── state ──────────────────────────────────────────────────────────────
let game: CaseDef = caseById(DEFAULT_CASE_ID);
let state: GameState = newGame(game.id);
let memory: PlayerMemory = blankMemory("anon", game.id);
let store = new BrowserMemoryStore(game.id);
let mode: DialogueMode = "offline";
let sessionId: string = crypto.randomUUID();
/** One session per case per page load (a visit); "Investigate again" starts another. */
const sessionByCase = new Map<string, string>();
let talkingTo: SuspectId | null = null;
let busy = false;
/** Bumped by every new game or case switch, so a line still streaming for the old one is dropped. */
let playGeneration = 0;
let started = false;
const pid = playerId();
/** Suspects already greeted with their memory line this session. */
const greeted = new Set<SuspectId>();
const transcript: { who: string; text: string; source: string }[] = [];

// ── renderer ───────────────────────────────────────────────────────────
const canvas = $<HTMLCanvasElement>("game");
let renderer: WebGpuLiveRenderer | null = null;
let scene = new Scene(buildCaseSpec(game));
/** Current portrait mood per suspect, set only from the rule engine's utterances. */
let moods: Record<SuspectId, Mood> = {};
const frameMs: number[] = [];
/** Canvas quads registered with the renderer, by canvas URL. */
const canvasesReady = new Set<string>();

function resetMoods(): void {
  moods = Object.fromEntries(game.suspectOrder.map((s) => [s, "calm" as Mood]));
}
resetMoods();

const suspect = (sid: SuspectId) => game.suspects[sid]!;
const evidence = (e: EvidenceId) => game.evidence[e]!;
const firstName = (sid: SuspectId) => suspect(sid).name.split(" ")[0]!;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Record a suspect's mood; the dialogue panel shows the matching portrait while they are questioned. */
function setMood(sid: SuspectId, mood: Mood): void {
  moods[sid] = mood;
  if (talkingTo === sid) showPortrait(sid, mood);
  paintSuspect(sid);
}

/** Put the suspect's current-mood portrait on their in-world canvas (no-op without a renderer or canvas). */
function paintSuspect(sid: SuspectId): void {
  const url = canvasUrl(game, sid);
  if (!renderer || !canvasesReady.has(url)) return;
  const r = renderer;
  void paintCanvas(r, url, assetUrl(portraitPath(sid, moods[sid] ?? "calm", game.id))).catch((err) => console.warn(`[detective] portrait ${sid}: ${(err as Error).message}`));
}

function showPortrait(sid: SuspectId | null, mood: Mood = "calm"): void {
  const img = $<HTMLImageElement>("portrait");
  $("dialogue").classList.toggle("has-portrait", !!sid);
  if (!sid) {
    img.classList.remove("show");
    return;
  }
  const src = assetUrl(portraitPath(sid, mood, game.id));
  img.alt = `${suspect(sid).name}, ${mood}`;
  img.dataset.mood = mood;
  img.dataset.testid = "portrait";
  if (img.getAttribute("src") === src) {
    img.classList.add("show");
    return;
  }
  img.classList.remove("show");
  window.setTimeout(() => {
    img.src = src;
    img.onload = () => img.classList.add("show");
  }, 120);
}

// ── Quality tiers, idle pacing, tester readout (MOBILE.md) ───────────
let tierSettings: CasebookTierSettings = CASEBOOK_TIERS.high;
const quality = new QualityController({
  storageKey: "midnight-casebook:quality",
  urlOverride: params.get("quality"),
  // Automated browsers (captures, tests) keep the starting tier unless ?governor=1: their
  // output must not depend on the test machine's speed.
  measure: !navigator.webdriver || params.get("governor") === "1",
  apply: (tier) => {
    tierSettings = CASEBOOK_TIERS[tier];
    sizeCanvas();
    if (renderer) applyCasebookTier(renderer, tierSettings, params);
    pacer.invalidate();
  },
});
/**
 * The building is still: once TAA and the AO have settled, every frame would be
 * the same picture, so frames are skipped until something changes (input, the
 * UI, a portrait or prop finishing its upload, the camera).
 */
const settleParam = Number(params.get("settle"));
const pacer = new FramePacer({ settleFrames: Number.isFinite(settleParam) && settleParam > 0 ? settleParam : 48, idleRefreshMs: 1000 });
/** `?idle=0`: never skip frames (A/B measurements of the pacer). */
const NO_IDLE = params.get("idle") === "0";
let readout: PerfReadout | null = null;

/** The settings screen calls this: "auto" | "high" | "medium" | "low" (saved on the device). */
export function setQuality(setting: QualitySetting): void {
  quality.set(setting);
}

export function getQuality() {
  return { setting: quality.setting, tier: quality.tier, reason: quality.reason, verdict: quality.verdict, settings: tierSettings };
}

function sizeCanvas(): void {
  // Same size the renderer's own autosize picks (round(client × min(dpr, cap))), so the two never fight.
  const dpr = Math.min(window.devicePixelRatio || 1, tierSettings.pixelRatio);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
}

/**
 * Frame the row of portraits inside the part of the screen the panels leave
 * free, so no suspect hides behind a panel at any window size.
 */
let lastFit: { distance: number; window: [number, number, number, number] } | null = null;
/** The part of the screen (client px) the panels leave for the 3D view in the current layout. */
function freeWindow(W: number, H: number): [number, number, number, number] {
  const visible = (id: string) => {
    const el = $(id);
    return el.offsetParent !== null && !el.classList.contains("collapsed") ? el.getBoundingClientRect() : null;
  };
  const rooms = visible("rooms");
  const notebook = visible("notebook");
  const roomsBar = $("rooms").getBoundingClientRect();
  const notebookBar = $("notebook").getBoundingClientRect();
  const dialogue = $("dialogue").getBoundingClientRect();
  let L = 0;
  let R = W;
  let T = 0;
  let B = dialogue.top > 0 ? dialogue.top : H;
  const pill = $("notebook").classList.contains("collapsed");
  if (layout === "desktop") {
    if (rooms) L = rooms.right;
    if (notebook) R = notebook.left;
  } else if (layout === "landscape") {
    // The questioning column is on the right; the scene has the rest, under the header.
    T = Math.max(roomsBar.bottom, pill ? notebookBar.bottom : 0);
    R = dialogue.left;
    B = H;
  } else if (layout === "split") {
    T = roomsBar.bottom;
    B = Math.min(dialogue.top, notebookBar.top);
  } else {
    T = Math.max(roomsBar.bottom, notebookBar.bottom);
  }
  if (R - L < W * 0.3) [L, R] = [0, W];
  if (B - T < H * 0.18) [T, B] = [0, H];
  return [L, R, T, B];
}

function fitInterviewCamera(): void {
  const camId = cameraId(game.interviewRoom);
  const cam = scene.get(camId as never)?.components[Tag.Camera];
  const W = canvas.clientWidth || window.innerWidth;
  const H = canvas.clientHeight || window.innerHeight;
  if (!cam || W < 10 || H < 10) return;
  const [L, R, T, B] = freeWindow(W, H);
  const aspect = W / H;
  // A phone held upright needs a wider lens, or the row of four portraits ends up metres away.
  cam.fovY = aspect < 1 ? 1.2 : 0.95;
  const t = Math.tan(cam.fovY / 2);
  const nl = (2 * L) / W - 1 + 0.03;
  const nr = (2 * R) / W - 1 - 0.03;
  const nyc = 1 - (T + B) / H;
  const S = PORTRAIT_ROW_HALF + 0.1;
  let k = (2 * S) / (nr - nl);
  let d = k / (t * aspect);
  d = Math.min(9, Math.max(2.8, d));
  k = d * t * aspect;
  const offX = (-(nl + nr) / 2) * k;
  const [rx, ry, rz] = portraitRowCenter(game);
  const eyeY = 1.6;
  const alpha = Math.atan((eyeY - ry) / d);
  const beta = alpha + Math.atan(nyc * t);
  const eye: V3 = [rx + offX, eyeY, rz + d];
  const target: V3 = [rx + offX, eyeY - d * Math.tan(beta), rz];
  const tr = lookAtTransform(eye, target, [0, 1, 0]);
  scene.setLocalTransform(camId as never, tr.position, tr.rotation, [1, 1, 1]);
  lastFit = { distance: d, window: [L, R, T, B] };
}

function showRoomCamera(): void {
  if (state.room === game.interviewRoom && talkingTo) {
    const head = headPosition(game, talkingTo);
    // Side columns (desktop panels, the landscape questioning column) hide part of the screen:
    // slide the camera so the portrait sits in the middle of what is left.
    let dx = 0;
    const cam = scene.get(CLOSEUP_CAMERA as never)?.components[Tag.Camera];
    const W = canvas.clientWidth || window.innerWidth;
    const H = canvas.clientHeight || window.innerHeight;
    if (cam && W > 10 && H > 10 && (layout === "landscape" || layout === "desktop")) {
      const dlg = $("dialogue").getBoundingClientRect();
      const nb = $("notebook");
      const L = layout === "desktop" && !$("rooms").classList.contains("collapsed") ? $("rooms").getBoundingClientRect().right : 0;
      const R = layout === "landscape" ? dlg.left : !nb.classList.contains("collapsed") ? nb.getBoundingClientRect().left : W;
      if (R - L > W * 0.3) dx = -((L + R) / W - 1) * 2.5 * Math.tan(cam.fovY / 2) * (W / H);
    }
    // Far enough back that the whole frame fits above the dialogue panel, aimed a little low so the painting sits in the free upper half.
    const eye: [number, number, number] = [head[0] + 0.1 + dx, head[1] + 0.02, head[2] + 2.5];
    const t = lookAtTransform(eye, [head[0] + dx, head[1] - 0.3, head[2]], [0, 1, 0]);
    scene.setLocalTransform(CLOSEUP_CAMERA, t.position, t.rotation, [1, 1, 1]);
    scene.activeCamera = CLOSEUP_CAMERA;
  } else {
    if (state.room === game.interviewRoom) fitInterviewCamera();
    else fitRoomCamera();
    scene.activeCamera = cameraId(state.room);
  }
}

/**
 * Searchable rooms: stand where every object in the room lands inside the part
 * of the screen the panels leave free (framing.ts), looking gently down at the
 * table. Upright phones get a wider lens. Picking reads this same camera, so a
 * tap always tests against what is on screen.
 */
const ROOM_LOOK = lookAtTransform([0, 0, 0], [-0.05, -0.2, -1], [0, 1, 0]).rotation as Q4;
let lastRoomFit: { room: string; inside: number; total: number; window: [number, number, number, number] } | null = null;
function fitRoomCamera(): void {
  const camId = cameraId(state.room);
  const cam = scene.get(camId as never)?.components[Tag.Camera];
  if (!cam) return;
  const W = canvas.clientWidth || window.innerWidth;
  const H = canvas.clientHeight || window.innerHeight;
  if (W < 10 || H < 10) return;
  const [L, R, T, B] = freeWindow(W, H);
  const x = roomX(game, state.room);
  const points: V3[] = [];
  for (const o of game.objects.filter((ob) => ob.room === state.room)) {
    const p = scene.get(objectEntityId(o.id))?.components[Tag.Transform]?.position;
    if (p) points.push([p[0], p[1], p[2]]);
  }
  // A margin inside the free window, so a whole object (not just its centre) shows and stays tappable.
  const win = { l: (2 * L) / W - 1 + 0.1, r: (2 * R) / W - 1 - 0.1, t: 1 - (2 * T) / H - 0.12, b: 1 - (2 * B) / H + 0.12 };
  // A narrow screen can't step back far enough in a wide room: the lens widens a little instead.
  const fit = fitRoom(points, ROOM_LOOK, W / H, win, [x, 0.95, -1.4]);
  cam.fovY = fit.fovY;
  scene.setLocalTransform(camId as never, fit.eye, ROOM_LOOK, [1, 1, 1]);
  lastRoomFit = { room: state.room, inside: fit.inside, total: points.length, window: [L, R, T, B] };
}

/** What the pointer is over in the 3D view (an object id or a suspect id), if anything. */
let hovered: { kind: "object"; id: string } | { kind: "suspect"; id: SuspectId } | null = null;

function highlightExamined(): void {
  pacer.invalidate();
  for (const o of game.objects) {
    const e = scene.get(objectEntityId(o.id));
    const mesh = e?.components[Tag.Mesh];
    if (!mesh || mesh.material.kind !== "pbr") continue;
    // Found clues glow faintly so the room reads as searched; the hovered one glows brighter.
    const found = o.clue && state.notebook.includes(o.clue);
    const over = hovered?.kind === "object" && hovered.id === o.id;
    mesh.material.emissive = over ? [0.22, 0.17, 0.07] : found ? [0.07, 0.05, 0.015] : [0, 0, 0];
  }
  for (const sid of game.suspectOrder) {
    const over = hovered?.kind === "suspect" && hovered.id === sid;
    for (const eid of suspectEntityIds(sid)) {
      const mesh = scene.get(eid)?.components[Tag.Mesh];
      if (mesh && mesh.material.kind === "pbr") mesh.material.emissive = over ? [0.09, 0.07, 0.03] : [0, 0, 0];
    }
  }
}

// ── click-to-interact in the 3D view ───────────────────────────────────
/** Pickable boxes for the current room: its clue objects, and in the interview room the suspects' portraits, frames, plinths and plates. */
function pickBoxes(): PickBox[] {
  const boxes: PickBox[] = [];
  const add = (eid: string, id: string, halfOf: (scale: V3, shape: string) => V3) => {
    const e = scene.get(eid as never);
    const tr = e?.components[Tag.Transform];
    const mesh = e?.components[Tag.Mesh];
    if (!tr || !mesh) return;
    const shape = mesh.geometry.kind === "primitive" ? mesh.geometry.shape : mesh.geometry.kind;
    boxes.push({ id, center: tr.position as V3, rotation: tr.rotation as Q4, half: halfOf(tr.scale as V3, shape) });
  };
  // Unit box primitives span ±0.5; sphere and cylinder primitives have radius 1 (cylinder height 2).
  const primitiveHalf = (s: V3, shape: string): V3 => (shape === "box" ? [s[0] / 2, s[1] / 2, s[2] / 2] : [s[0], s[1], s[2]]);
  for (const o of game.objects.filter((x) => x.room === state.room)) add(objectEntityId(o.id), `object:${o.id}`, primitiveHalf);
  if (state.room === game.interviewRoom) {
    for (const sid of game.suspectOrder) {
      add(headId(sid), `suspect:${sid}`, (s) => [PORTRAIT_HALF[0] * s[0], PORTRAIT_HALF[1] * s[1], PORTRAIT_HALF[2]]);
      for (const eid of suspectEntityIds(sid).slice(1)) add(eid, `suspect:${sid}`, primitiveHalf);
    }
  }
  return boxes;
}

function pickAt(clientX: number, clientY: number): typeof hovered {
  const camEnt = scene.get(scene.activeCamera as never);
  const tr = camEnt?.components[Tag.Transform];
  const cam = camEnt?.components[Tag.Camera];
  if (!tr || !cam) return null;
  const rect = canvas.getBoundingClientRect();
  const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
  const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
  const hit = pick({ position: tr.position as V3, rotation: tr.rotation as Q4, fovY: cam.fovY, aspect: rect.width / rect.height }, ndcX, ndcY, pickBoxes());
  if (!hit) return null;
  const [kind, id] = hit.id.split(":") as ["object" | "suspect", string];
  return kind === "object" ? { kind, id } : { kind, id: id as SuspectId };
}

function setHovered(next: typeof hovered, clientX = 0, clientY = 0): void {
  const label = $("hover-label");
  const same = hovered?.kind === next?.kind && hovered?.id === next?.id;
  hovered = next;
  canvas.style.cursor = next ? "pointer" : "default";
  if (next) {
    const name = next.kind === "object" ? game.objects.find((o) => o.id === next.id)?.name ?? "" : suspect(next.id).name;
    label.textContent = next.kind === "object" ? `Examine: ${name}` : `Question ${name}`;
    label.style.left = `${Math.min(clientX + 14, window.innerWidth - 200)}px`;
    label.style.top = `${clientY + 12}px`;
    label.style.display = "block";
  } else {
    label.style.display = "none";
  }
  if (!same) highlightExamined();
}

function wirePicking(): void {
  canvas.addEventListener("pointermove", (ev) => setHovered(busy ? null : pickAt(ev.clientX, ev.clientY), ev.clientX, ev.clientY));
  canvas.addEventListener("pointerleave", () => setHovered(null));
  canvas.addEventListener("click", (ev) => {
    if (busy) return;
    const hit = pickAt(ev.clientX, ev.clientY);
    if (!hit) return;
    if (hit.kind === "object") doAction({ type: "examine", objectId: hit.id });
    else selectSuspect(hit.id);
  });
}

/** Register each suspect's canvas (once per case) and paint their current portrait on it. `?portraits=0` skips them (perf A/B). */
function requestPortraits(): void {
  if (!renderer || params.get("portraits") === "0") return;
  for (const sid of game.suspectOrder) {
    const url = canvasUrl(game, sid);
    if (!canvasesReady.has(url)) {
      uploadCanvas(renderer, url);
      canvasesReady.add(url);
    }
    paintSuspect(sid);
  }
}

/** Bumped every time the scene is rebuilt, so props that finish loading for an old scene are dropped. */
let sceneGeneration = 0;

/** Add the case's glTF furniture to the current scene (idempotent per scene; `?props=0` skips it for perf A/B). */
function requestProps(): void {
  if (!renderer || params.get("props") === "0") return;
  const gen = sceneGeneration;
  const target = scene;
  void placeProps(renderer, target, game, () => gen === sceneGeneration && target === scene).catch((err) =>
    console.warn(`[detective] props: ${(err as Error).message}`),
  );
}

/**
 * Experimental: light the building from a scanned room (public/env/old_room.hdr)
 * through the renderer's natural-light tier instead of the flat IBL proxy.
 * `?env=hdr` turns it on; the default stays the proven path.
 */
async function useHdrEnvironment(r: WebGpuLiveRenderer): Promise<void> {
  try {
    const img = await loadRadianceHdr(assetUrl("/env/old_room.hdr"));
    r.setEnvironmentHdr(img, { extractSun: false, intensity: 1 });
    r.setLightingPreset("low");
    r.setNaturalLight({ environment: "hdr", sunDisc: false, gi: false, exposure: { mode: "manual", ev100: Number(params.get("ev") ?? 5.5) }, localLightScale: Number(params.get("lls") ?? 40) });
  } catch (err) {
    console.warn(`[detective] hdr environment: ${(err as Error).message}`);
  }
}

async function bootRenderer(): Promise<void> {
  sizeCanvas();
  if (!("gpu" in navigator)) {
    toast("This browser has no WebGPU — the building won't render, but the case is fully playable.");
    hideSplash();
    return;
  }
  try {
    // 1× MSAA so TAA (and the ambient occlusion that rides on it) is actually on; the renderer ignores both at 4×.
    const r = createLiveRenderer(canvas, { sampleCount: 1 });
    await r.init();
    r.setSky(false);
    r.setIbl(true, { irradiance: layoutFor(game.id).ambient, intensity: 1.0 });
    // The tier (saved setting, ?quality, or auto) decides pixel ratio, render scale, AO and the shadow filter.
    quality.start();
    applyCasebookTier(r, tierSettings, params);
    // Bloom on the lamps and the fire, ACES, a touch of contrast; exposure is set so the warm lamps carry the room.
    r.setPostChain("full");
    // (contrast / vibrance are multipliers: 1 = untouched)
    r.setLook({ tonemapper: "aces", exposure: Number(params.get("exposure") ?? 1.05), bloomThreshold: 1.15, bloomIntensity: 0.25, contrast: 1.05, vibrance: 1.12 });
    renderer = r;
    readout = new PerfReadout({ element: $("perf"), visible: params.get("perf") === "1", info: readoutInfo });
    // Anything the player does may change the picture: render again (the pacer settles and idles after).
    for (const ev of ["pointerdown", "pointermove", "pointerup", "keydown", "wheel", "touchstart", "touchmove"] as const) {
      window.addEventListener(ev, () => pacer.invalidate(), { passive: true, capture: true });
    }
    document.addEventListener("visibilitychange", () => pacer.invalidate());
    if (params.get("env") === "hdr") void useHdrEnvironment(r);
    // Portraits paint in as their WebPs decode; until then a canvas simply doesn't draw.
    requestPortraits();
    requestProps();
    window.addEventListener("resize", () => {
      sizeCanvas();
      r.resize(canvas.width, canvas.height);
      pacer.invalidate();
    });
    requestAnimationFrame(frame);
  } catch (err) {
    toast(`3D view unavailable (${(err as Error).message}). The case is still playable.`);
    hideSplash();
  }
}

let last = performance.now();
let firstFrameShown = false;
/** Render options, refilled each frame (not a new literal per frame). */
const renderOpts: { clearColor?: [number, number, number]; ambient?: [number, number, number]; lightDir?: [number, number, number]; dt: number } = { dt: 0 };
function frame(now: number): void {
  const dtMs = now - last;
  const dt = Math.min(0.1, dtMs / 1000);
  frameMs.push(dtMs);
  if (frameMs.length > 600) frameMs.shift();
  last = now;
  let drew = false;
  if (renderer) {
    try {
      // Continuous only while the auto tier is still being measured.
      pacer.continuous = quality.measuring || NO_IDLE;
      if (pacer.shouldRender(now, sceneSignature(scene, renderer.contentVersion))) {
        const look = layoutFor(game.id);
        renderOpts.clearColor = look.clearColor as [number, number, number];
        renderOpts.ambient = look.ambient as [number, number, number];
        renderOpts.lightDir = look.skyLight.dir as [number, number, number];
        renderOpts.dt = dt;
        drew = true;
        renderer.render(scene, renderOpts);
        if (!firstFrameShown) {
          firstFrameShown = true;
          hideSplash();
        }
      }
    } catch {
      /* first frames while pipelines compile */
    }
  }
  if (drew && pacer.continuous) quality.frame(now, dtMs);
  readout?.frame(now, dtMs, drew);
  requestAnimationFrame(frame);
}

function perfStats() {
  const s = [...frameMs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
  return { frames: s.length, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] ?? 0, fps: s.length ? 1000 / q(0.5) : 0 };
}

/** The readout's second and third lines (called at most twice a second). */
function readoutInfo() {
  const q = renderer?.getImageQuality();
  const fs = renderer?.getFrameStats();
  const ad = (window as unknown as { __augengineWebGpu?: { vendor?: string; architecture?: string } }).__augengineWebGpu;
  const px = canvas.width / Math.max(1, canvas.clientWidth);
  return {
    resolution: `${q?.internalWidth ?? canvas.width}×${q?.internalHeight ?? canvas.height}`,
    scale: `(canvas ${canvas.width}×${canvas.height} ×${px.toFixed(2)}, TAA scale ${q?.renderScale ?? 1}${q?.ao ? ", AO" : ""})`,
    tier: `${quality.tier} (${quality.setting}${quality.verdict ? `, ${quality.verdict.reason}` : ""})`,
    extra: `${mode === "llm" ? "LLM dialogue" : "offline dialogue"} · ${fs?.drawCalls ?? 0} draws · ${((fs?.triangles ?? 0) / 1000).toFixed(0)}k tri · ${pacer.idle ? "idle (not redrawing)" : "drawing"} · gpu ${ad?.vendor || "?"} ${ad?.architecture || ""}`,
  };
}

// ── UI ─────────────────────────────────────────────────────────────────
/** One lane of messages: shown one at a time, never stacked over each other or over a panel. */
const banners = new BannerQueue((b) => {
  const el = $("toast");
  if (!b) el.style.display = "none";
  else {
    el.textContent = b.text;
    el.className = `panel${b.cls ? ` ${b.cls}` : ""}`;
    el.style.display = "block";
  }
  requestAnimationFrame(measureLayout);
});
function toast(text: string, ms = 3800, cls = ""): void {
  banners.show(text, ms, cls);
}

/** The big "Objection!" stamp: red on a hit, grey on a miss. */
let stampTimer = 0;
function stamp(text: string, hit: boolean): void {
  const el = $("stamp");
  el.textContent = text;
  el.className = "";
  void el.offsetWidth;
  el.className = hit ? "hit" : "miss";
  window.clearTimeout(stampTimer);
  stampTimer = window.setTimeout(() => (el.className = ""), 1400);
}

// ── clue close-ups ──────────────────────────────────────────────────────
const clueCard = new ClueCard(
  { overlay: $("clue"), title: $("clue-title"), art: $("clue-art"), text: $("clue-text"), details: $("clue-details"), status: $("clue-status") },
  (objectId, detailId) => {
    const r = act(state, { type: "inspect", objectId, detail: detailId });
    if (!r.ok || !r.detail) {
      if (!r.ok) toast(r.error);
      return null;
    }
    state = r.state;
    if (r.detail.fresh) {
      play(r.detail.words.length ? "clue" : "tick");
      if (r.detail.words.length) heavyFeedback();
      else tapFeedback();
    }
    renderAll();
    return { note: r.detail.note, fresh: r.detail.fresh, words: r.detail.words };
  },
  () => {
    play("tick");
    renderAll();
  },
);

function openClue(objectId: string, intro = ""): void {
  const obj = game.objects.find((o) => o.id === objectId);
  if (!obj) return;
  clueCard.open(obj, state.inspected ?? [], intro || "Tap what catches your eye to look closer.");
}

function renderRooms(): void {
  $("case-title").textContent = game.title;
  const list = $("room-list");
  list.innerHTML = "";
  for (const r of game.rooms) {
    const b = document.createElement("button");
    b.textContent = r.name;
    b.dataset.testid = `room-${r.id}`;
    b.className = r.id === state.room ? "active" : "";
    b.onclick = () => doAction({ type: "move", room: r.id });
    list.appendChild(b);
  }
  const room = game.rooms.find((r) => r.id === state.room)!;
  $("room-name").textContent = room.name;
  $("room-now").textContent = room.name;
  $("room-blurb").textContent = room.blurb;
  const objs = $("objects");
  objs.innerHTML = "";
  for (const o of game.objects.filter((x) => x.room === state.room)) {
    const b = document.createElement("button");
    const seen = state.examined.includes(o.id);
    b.textContent = `${seen ? "✓ " : ""}Examine: ${o.name}`;
    b.dataset.testid = `obj-${o.id}`;
    b.onclick = () => doAction({ type: "examine", objectId: o.id });
    objs.appendChild(b);
  }
}

function renderNotebook(): void {
  // Drop a pick that no longer stands (a broken story, a new game).
  const st = nbSel.statement;
  if (st && !(state.statements ?? []).some((x) => x.suspect === st.suspect && x.topic === st.topic && !x.broken)) nbSel = { ...nbSel, statement: null };
  if (nbSel.evidence && !state.notebook.includes(nbSel.evidence)) nbSel = { ...nbSel, evidence: null };
  drawNotebook(
    { count: $("notebook-count"), list: $("notebook-list"), statements: $("statement-list"), statementsHead: $("statements-h"), bar: $("present-bar") },
    game,
    state,
    nbSel,
    freshEvidence,
    {
      select: (s) => {
        nbSel = s;
        play("tick");
        renderNotebook();
      },
      present: presentAgainst,
      look: (objectId) => openClue(objectId, "You look again."),
    },
  );
  freshEvidence.clear();
}

/** "Present": hold the picked evidence up against the picked statement. The rule engine judges it. */
function presentAgainst(): void {
  const st = nbSel.statement;
  const e = nbSel.evidence;
  if (!st || !e || busy) return;
  const ready = presentReady(nbSel, state, game.interviewRoom);
  if (!ready.ok) {
    toast(ready.why);
    return;
  }
  const said = state.statements?.find((x) => x.suspect === st.suspect && x.topic === st.topic)?.text ?? "";
  nbSel = { statement: null, evidence: null };
  talkingTo = st.suspect;
  showingEvidence = false;
  askingOwn = false;
  greeted.add(st.suspect);
  if (layout !== "desktop") collapse("rooms", true);
  if (notebookIsPill(layout)) collapse("notebook", true);
  sheetManual = false;
  void converse({ type: "contradict", suspect: st.suspect, topic: st.topic, evidence: e }, `The detective holds up ${evidence(e).name} against what you said: "${said}"`);
}

/** Notebook entries to flash on the next render. */
const freshEvidence = new Set<EvidenceId>();

/** The question chips, the Show-evidence row and the free-text row for whoever is being questioned. */
function renderChips(can: boolean): void {
  const box = $("chips");
  box.innerHTML = "";
  const evBox = $("evidence-chips");
  evBox.innerHTML = "";
  const sid = talkingTo;
  if (!sid || state.room !== game.interviewRoom) {
    box.hidden = true;
    evBox.hidden = true;
    $("ask-row").hidden = true;
    return;
  }
  box.hidden = false;
  const chip = (label: string, cls: string, testid: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.className = `chip ${cls}`;
    b.textContent = label;
    b.dataset.testid = testid;
    b.disabled = !can;
    b.onclick = onClick;
    return b;
  };
  if (!showingEvidence) {
    const chips = topicChips(state, sid);
    // Questions not yet asked first; asked ones stay available, marked.
    for (const ch of [...chips.filter((c) => !c.asked), ...chips.filter((c) => c.asked)]) {
      box.appendChild(chip(ch.label, ch.asked ? "asked" : "", `chip-${ch.topic}`, () => askTopic(sid, ch.topic, ch.label)));
    }
  }
  box.appendChild(
    chip(showingEvidence ? "Back to questions" : `Show evidence (${state.notebook.length})`, "tool", "show-evidence", () => {
      showingEvidence = !showingEvidence;
      play("tick");
      renderSuspects();
    }),
  );
  if (!showingEvidence) {
    box.appendChild(
      chip(askingOwn ? "Hide" : "Ask your own…", "tool", "ask-own", () => {
        askingOwn = !askingOwn;
        play("tick");
        renderSuspects();
        if (askingOwn) $<HTMLInputElement>("ask-input").focus();
      }),
    );
  }
  evBox.hidden = !showingEvidence;
  if (showingEvidence) {
    const label = document.createElement("div");
    label.className = "chips-label";
    label.textContent = state.notebook.length ? `Show ${firstName(sid)}:` : "Your notebook is empty. Search the rooms first.";
    evBox.appendChild(label);
    const shown = state.presented[sid] ?? [];
    for (const e of state.notebook) {
      const b = chip(evidence(e).name, `evidence${e.startsWith("T_") ? " testimony" : ""}${shown.includes(e) ? " shown" : ""}`, `ev-chip-${e}`, () => presentEvidence(sid, e));
      b.title = evidence(e).text;
      evBox.appendChild(b);
    }
  }
  $("ask-row").hidden = !askingOwn || showingEvidence;
}

function askTopic(sid: SuspectId, topic: Topic, label: string): void {
  void converse({ type: "ask", suspect: sid, text: label, topic }, label);
}

function presentEvidence(sid: SuspectId, e: EvidenceId): void {
  heavyFeedback();
  showingEvidence = false;
  void converse({ type: "present", suspect: sid, evidence: e }, `The detective shows you: ${evidence(e).name}. ${evidence(e).text}`);
}

function renderSuspects(): void {
  const box = $("suspects");
  box.innerHTML = "";
  const inRoom = state.room === game.interviewRoom;
  for (const sid of game.suspectOrder) {
    const s = suspect(sid);
    const b = document.createElement("button");
    b.className = "suspect-btn";
    b.innerHTML = `<img alt="" src="${assetUrl(portraitPath(sid, "calm", game.id))}"><span></span>`;
    (b.querySelector("span") as HTMLElement).textContent = firstName(sid);
    b.title = `${s.name} — ${s.role}`;
    b.setAttribute("aria-label", `${s.name}, ${s.role}`);
    b.dataset.testid = `suspect-${sid}`;
    if (talkingTo === sid) b.classList.add("active");
    b.disabled = !inRoom || busy;
    b.onclick = () => selectSuspect(sid);
    box.appendChild(b);
  }
  const can = inRoom && talkingTo !== null && !busy;
  $<HTMLInputElement>("ask-input").disabled = !can;
  $<HTMLButtonElement>("ask-send").disabled = !can;
  renderChips(can);
  if (!inRoom) $("memory-note").textContent = "";
  showPortrait(inRoom ? talkingTo : null, talkingTo ? moods[talkingTo] : "calm");
}

function renderAll(): void {
  renderRooms();
  renderNotebook();
  renderSuspects();
  renderHintButton();
  highlightExamined();
  autoSheetNow();
  showRoomCamera();
  pacer.invalidate();
  if (started && state.turn > 0) saveProgress(pid, state);
}

/** The hint button shows the cooldown and how many hints were used. */
let hintTimer = 0;
function renderHintButton(): void {
  const b = $<HTMLButtonElement>("hint-btn");
  const st = hintStatus(state, Date.now());
  const wait = Math.ceil(st.waitMs / 1000);
  b.disabled = wait > 0 || !!state.accusation;
  b.innerHTML = "";
  b.append(st.used ? `Hint (${st.used} used)` : "Hint");
  if (wait > 0) {
    const w = document.createElement("span");
    w.className = "wait";
    w.textContent = ` · ${wait}s`;
    b.append(w);
    window.clearTimeout(hintTimer);
    hintTimer = window.setTimeout(renderHintButton, 1000);
  }
  b.setAttribute("aria-label", wait > 0 ? `Hint available in ${wait} seconds` : "Get a hint");
}

function takeHint(): void {
  const r = act(state, { type: "hint", at: Date.now() });
  if (!r.ok) {
    toast(r.error);
    return;
  }
  state = r.state;
  play("hint");
  tapFeedback();
  const tier = r.hint!.tier;
  setSpeech(tier === 1 ? "A thought" : tier === 2 ? "A stronger hunch" : "Nearly certain", r.message, "");
  renderAll();
}

function setSpeech(who: string, text: string, _source: string, reportable = false): void {
  const el = $("speech");
  el.innerHTML = `<span class="who"></span>: <span class="line" data-testid="speech-line"></span>`;
  (el.querySelector(".who") as HTMLElement).textContent = who;
  (el.querySelector(".line") as HTMLElement).textContent = text;
  $("report-line").hidden = !reportable;
}

/**
 * "Report this line": the reworded line is swapped for the suspect's scripted
 * one at once, kept on the device, and the player can email it to us.
 */
function reportLine(): void {
  const l = lastLine;
  if (!l || l.source !== "llm") return;
  const name = suspect(l.ctx.utterance.suspect).name;
  try {
    const list = JSON.parse(localStorage.getItem(REPORTS_KEY) ?? "[]") as unknown[];
    list.push({ at: new Date().toISOString(), caseId: game.id, suspect: l.ctx.utterance.suspect, line: l.text });
    localStorage.setItem(REPORTS_KEY, JSON.stringify(list.slice(-50)));
  } catch {
    /* best effort */
  }
  setSpeech(name, offlineLine(l.ctx), "", false);
  lastLine = { ...l, source: "offline", text: offlineLine(l.ctx) };
  const body = encodeURIComponent(`Case: ${game.title}\nSuspect: ${name}\nReported line: "${l.text}"\n\nWhat was wrong with it (optional):\n`);
  toast("Reported. The scripted line is shown instead.");
  const a = document.createElement("a");
  a.href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Midnight Casebook: reported line")}&body=${body}`;
  a.click();
}

function selectSuspect(sid: SuspectId): void {
  talkingTo = sid;
  showingEvidence = false;
  askingOwn = false;
  const line = greeted.has(sid) ? null : rememberLine(memory, sid);
  $("memory-note").textContent = line ? `${firstName(sid)} remembers you: “${line}”` : "";
  if (layout !== "desktop") collapse("rooms", true);
  sheetManual = false;
  play("open");
  renderAll();
  setSpeech(suspect(sid).name, "…", "");
  void converse({ type: "ask", suspect: sid, text: "Good evening. Who are you?", topic: "greeting" }, "(you introduce yourself)");
}

/** The moment a lie breaks: a sting, a shake, a heavy haptic, the cracked portrait, and a running count. */
function crackMoment(sid: SuspectId): void {
  play("crack");
  heavyFeedback();
  const d = $("dialogue");
  d.classList.remove("shake");
  void d.offsetWidth;
  d.classList.add("shake");
  $("portrait").classList.add("cracked");
  window.setTimeout(() => $("portrait").classList.remove("cracked"), 2400);
  const st = caseStats(state);
  toast(`${firstName(sid)}'s story breaks. Lies broken: ${st.liesCracked} of ${st.liesTotal}.`, 4200, "crack");
}

async function converse(action: Extract<Action, { type: "ask" | "present" | "contradict" }>, playerText: string): Promise<void> {
  if (busy) return;
  const r = act(state, action);
  if (!r.ok) {
    toast(r.error);
    return;
  }
  state = r.state;
  const u = r.utterance as Utterance;
  const sid = u.suspect;
  const memLine = greeted.has(sid) ? null : rememberLine(memory, sid);
  greeted.add(sid);
  if (action.type === "ask") memory = recordAsk(memory, sid, u.topic, u.cracked);
  else if (action.type === "present" || r.objection?.hit) memory = recordPresent(memory, sid, action.evidence, u.cracked);
  void store.save(memory);
  const ctx: DialogueContext = { utterance: u, playerText, notebook: [...state.notebook], memoryLine: memLine };
  busy = true;
  try {
    await answer(action, r, ctx);
  } finally {
    // Whatever happens on the way (a plugin, a decode, a bad line), the player gets their controls back.
    busy = false;
    renderAll();
  }
}

/** The suspect's side of a turn: their face, the objection stamp, the line, and what it revealed. */
async function answer(
  action: Extract<Action, { type: "ask" | "present" | "contradict" }>,
  r: Extract<ReturnType<typeof act>, { ok: true }>,
  ctx: DialogueContext,
): Promise<void> {
  const u = ctx.utterance;
  const sid = u.suspect;
  const gen = playGeneration;
  // The rules, not the model, decide the face the suspect shows.
  setMood(sid, moodFor({ utterance: u, presented: action.type !== "ask" ? action.evidence : undefined, playerText: action.type === "ask" ? action.text : undefined }));
  renderAll();
  if (action.type === "contradict" && r.objection) {
    // The objection lands (or doesn't) at once; the suspect's answer follows.
    const o = r.objection;
    stamp(o.hit ? "Objection!" : "No contradiction", o.hit);
    if (!o.hit) {
      play("miss");
      tapFeedback();
      toast(`That doesn't contradict what ${firstName(sid)} said. Credibility ${o.credibility} of ${MAX_CREDIBILITY}.${o.credibility === 0 ? ` ${noObjectionsLeft(state, game)}` : ""}`, 5200);
    } else if (!o.broke && u.cracked.length === 0) {
      play("clue");
      heavyFeedback();
      toast(`It lands, but ${firstName(sid)} holds to the story. Something else you found must back it up.`, 5200, "crack");
    }
  }
  // speak() only hands over whole words that already pass the guardrail.
  const spoken = await speak(ctx, mode, sessionId, (partial) => {
    if (gen === playGeneration) setSpeech(suspect(sid).name, partial, "");
  });
  // The player started another night (or switched case) while the line was on its way: drop it.
  if (gen !== playGeneration) return;
  setSpeech(suspect(sid).name, spoken.text, "", spoken.source === "llm");
  lastLine = { ctx, text: spoken.text, source: spoken.source };
  transcript.push({ who: suspect(sid).name, text: spoken.text, source: spoken.source });
  for (const t of u.revealed) {
    freshEvidence.add(t);
    play("clue");
    toast(`New testimony in your notebook: ${evidence(t).name}`);
  }
  if (u.cracked.length) crackMoment(sid);
  if (u.topic === "unknown") toast("They didn't follow. Try one of the questions below.");
  if (action.type === "ask" && u.topic !== "greeting") coachEvent("asked");
}

function doAction(a: Action): void {
  if (busy) return;
  const r = act(state, a);
  if (!r.ok) {
    toast(r.error);
    return;
  }
  state = r.state;
  if (a.type === "move" && a.room !== game.interviewRoom) {
    talkingTo = null;
    coachEvent("moved-out");
  }
  if (a.type === "move") {
    tapFeedback();
    play("tick");
  }
  if (a.type === "examine") {
    setSpeech("Notebook", r.message, "");
    coachEvent("examined");
    if (r.clue) {
      freshEvidence.add(r.clue);
      play("clue");
      heavyFeedback();
    } else {
      play("tick");
      tapFeedback();
    }
    renderAll();
    // The close-up card is the examination: the object drawn large, with things to look at.
    openClue(a.objectId, r.clue ? `New in your notebook: ${evidence(r.clue).name}.` : "");
    return;
  }
  if (a.type === "move") {
    // The speaker is the room's name; the line is its description (the rules' message repeats the name).
    const room = game.rooms.find((x) => x.id === a.room)!;
    setSpeech(room.name, room.blurb, "");
    sheetManual = false;
  }
  renderAll();
}

// ── collapsible panels and the touch layouts ───────────────────────────
function collapse(panel: "rooms" | "notebook", on: boolean): void {
  // The split layout (a foldable opened upright) always shows the notebook beside the dialogue.
  if (panel === "notebook" && layout === "split") on = false;
  const el = $(panel);
  const was = el.classList.contains("collapsed");
  el.classList.toggle("collapsed", on);
  el.querySelector(".panel-toggle")?.setAttribute("aria-expanded", String(!on));
  if (panel === "notebook" && was !== on) {
    // On an upright phone the open notebook takes the room bar's space and the sheet steps down to a peek.
    if (!on && layout === "portrait") collapse("rooms", true);
    sheetManual = false;
    autoSheetNow();
  }
  requestAnimationFrame(() => {
    measureLayout();
    showRoomCamera();
  });
}

function setSheet(s: SheetState, manual = false): void {
  sheet = s;
  if (manual) sheetManual = true;
  const d = $("dialogue");
  if (d.dataset.sheet !== s) d.dataset.sheet = s;
  $("sheet-handle").setAttribute("aria-label", `Dialogue size: ${s === "peek" ? "small" : s === "half" ? "half screen" : "full screen"}. Tap to change, or drag.`);
}

/** The sheet height that fits the moment, unless the player chose one. */
function autoSheetNow(): void {
  if (sheetManual) return;
  setSheet(
    autoSheet({
      notebookOpen: layout === "portrait" && !$("notebook").classList.contains("collapsed"),
      questioning: !!talkingTo && state.room === game.interviewRoom,
      inInterviewRoom: state.room === game.interviewRoom,
    }),
  );
}

const root = document.documentElement;
function setVar(name: string, px: number): void {
  const v = `${Math.round(px)}px`;
  if (root.style.getPropertyValue(name) !== v) root.style.setProperty(name, v);
}

/** Measure the overlays and hand each layout its budget, so nothing ever covers anything else. */
function measureLayout(): void {
  const H = window.innerHeight;
  const rooms = $("rooms").getBoundingClientRect();
  const nb = $("notebook").getBoundingClientRect();
  const dlg = $("dialogue").getBoundingClientRect();
  const bannerH = $("banners").getBoundingClientRect().height;
  const bannerSpace = bannerH > 0 ? bannerH + GAP : 0;
  setVar("--rooms-bottom", rooms.bottom);
  setVar("--dialogue-h", dlg.height);
  if (layout === "portrait") {
    const b = portraitBudget({ viewportH: H, headerBottom: rooms.bottom, notebookBottom: nb.bottom, bannerH, sheetH: dlg.height });
    setVar("--banner-top", b.bannerTop);
    setVar("--sheet-max", b.sheetMax);
    setVar("--nb-max", b.notebookMax);
  } else if (layout === "landscape") {
    setVar("--rooms-max", Math.max(100, H - rooms.top - bannerSpace - 2 * GAP - 8));
    setVar("--nb-max", Math.max(100, H - rooms.bottom - GAP - bannerSpace - 2 * GAP - 8));
  } else if (layout === "split") {
    const below = Math.min(dlg.top, nb.top);
    setVar("--rooms-max", Math.max(100, below - rooms.top - bannerSpace - 2 * GAP));
    setVar("--banner-top", rooms.bottom + GAP);
  }
}

let layoutReady = false;
/** Pick the layout for the window's size; called on every resize (a foldable opening or closing mid-case keeps the game as it is). */
function applyLayout(): void {
  const m = layoutMode(window.innerWidth, window.innerHeight);
  if (m !== layout || !layoutReady) {
    const prev = layout;
    layout = m;
    root.dataset.layout = m;
    if (!notebookIsPill(m)) collapse("notebook", false);
    else if (!layoutReady || !notebookIsPill(prev)) collapse("notebook", true);
    if (m !== "desktop" && talkingTo) collapse("rooms", true);
    if (m === "desktop" && !layoutReady) collapse("rooms", false);
    sheetManual = false;
    layoutReady = true;
  }
  autoSheetNow();
  measureLayout();
  showRoomCamera();
}

/** The sheet handle: drag to any height (it snaps to small / half / full), or tap to step through them. */
function wireSheet(): void {
  const handle = $("sheet-handle");
  const d = $("dialogue");
  let start: { y: number; h: number } | null = null;
  let moved = false;
  const maxH = () => parseFloat(root.style.getPropertyValue("--sheet-max")) || window.innerHeight * 0.8;
  handle.addEventListener("pointerdown", (ev) => {
    if (layout !== "portrait") return;
    start = { y: ev.clientY, h: d.getBoundingClientRect().height };
    moved = false;
    handle.setPointerCapture(ev.pointerId);
  });
  handle.addEventListener("pointermove", (ev) => {
    if (!start) return;
    const dy = start.y - ev.clientY;
    if (Math.abs(dy) > 6) moved = true;
    if (!moved) return;
    const h = Math.max(60, Math.min(maxH(), start.h + dy));
    d.style.height = `${h}px`;
    d.style.maxHeight = `${h}px`;
  });
  const end = (ev: PointerEvent) => {
    if (!start) return;
    const s0 = start;
    start = null;
    d.style.height = "";
    d.style.maxHeight = "";
    if (!moved) setSheet(nextSheet(sheet), true);
    else setSheet(snapSheet(s0.h + (s0.y - ev.clientY), sheetHeights(window.innerHeight, maxH())), true);
    if (sheet === "full") collapse("notebook", true);
    play("tick");
    requestAnimationFrame(() => {
      measureLayout();
      showRoomCamera();
    });
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  // Keyboard (Enter / Space) arrives as a click with no pointer.
  handle.addEventListener("click", (ev) => {
    if (ev.detail === 0) setSheet(nextSheet(sheet), true);
  });
}

function wirePanels(): void {
  for (const panel of ["rooms", "notebook"] as const) {
    $(`toggle-${panel}`).onclick = () => collapse(panel, !$(panel).classList.contains("collapsed"));
  }
  wireSheet();
  applyLayout();
  window.addEventListener("resize", () => applyLayout());
  // Panels change size with their content: re-measure so the budgets (and the camera framing) follow.
  if (typeof ResizeObserver !== "undefined") {
    let pending = false;
    const ro = new ResizeObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        measureLayout();
        showRoomCamera();
      });
    });
    for (const id of ["rooms", "notebook", "dialogue", "banners"]) ro.observe($(id));
  }
}

/** Visible overlays that cover each other (should always be empty; used by the layout checks). */
function overlayOverlaps(): Array<[string, string]> {
  if (document.querySelector(".overlay.show")) return [];
  const boxes = ["rooms", "notebook", "dialogue", "coach", "toast"]
    .map((id) => ({ id, el: $(id) }))
    .filter(({ el }) => !el.hidden && getComputedStyle(el).display !== "none" && el.getClientRects().length > 0)
    .map(({ id, el }) => ({ id, r: el.getBoundingClientRect() }));
  const out: Array<[string, string]> = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i]!.r, boxes[j]!.r)) out.push([boxes[i]!.id, boxes[j]!.id]);
  return out;
}

// ── accusation ─────────────────────────────────────────────────────────
function boardStatus(): string {
  const left = maxAccusations(game) - (state.attempts?.length ?? 0);
  return `Tap a blank, then a word you've earned. ${left} accusation${left === 1 ? "" : "s"} left; a wrong one tells you only how many links are right.`;
}

function openAccuse(): void {
  if (state.accusation) return;
  $("board-status").textContent = boardStatus();
  $("acc-error").textContent = "";
  board.render(game, state);
  $("accuse").classList.add("show");
  play("open");
  coachEvent("board-opened");
}

let shareBlobUrl: string | null = null;
/** The pending rating request after a solve (cancelled if the player moves on first). */
let reviewTimer = 0;

function confirmAccuse(): void {
  // A second tap lands after the board has closed: one accusation per opening of the board.
  if (!$("accuse").classList.contains("show") || state.accusation) return;
  if (!board.complete(game)) {
    $("acc-error").textContent = "Fill every blank first.";
    return;
  }
  const r = act(state, { type: "solve", answers: { ...board.draft } });
  if (!r.ok) {
    $("acc-error").textContent = r.error;
    return;
  }
  state = r.state;
  saveProgress(pid, state);
  const res = r.accusation!;
  memory = recordAccusation(memory, res);
  void store.save(memory);
  $("accuse").classList.remove("show");
  showResult(res);
}

function meter(n: number): void {
  const m = $("result-meter");
  m.innerHTML = "";
  for (let i = 0; i < 3; i++) {
    const s = document.createElement("span");
    if (i < n) s.className = "on";
    m.appendChild(s);
  }
  m.setAttribute("aria-label", `${n} of 3 links right`);
}

function para(body: HTMLElement, text: string, cls = ""): void {
  const p = document.createElement("p");
  if (cls) p.className = cls;
  p.textContent = text;
  body.appendChild(p);
}

/** The verdict screen: a miss (case still open), a closed case, or the solution after giving up. */
function showResult(res: AccusationResult): void {
  const h = $("result-headline");
  const body = $("result-body");
  body.innerHTML = "";
  const closed = !!state.accusation;
  const solved = res.verdict === "solved";
  const stats = caseStats(state);
  h.textContent = res.headline;
  h.className = solved ? "verdict-solved" : "verdict-miss";
  meter(res.linksCorrect);
  $("result-meter").hidden = solved;
  if (!closed) {
    para(body, `Who, how and why: ${res.linksCorrect} of the 3 are right. ${capital(game.authority)} won't say which.`);
    para(body, `You have ${res.attemptsLeft} accusation${res.attemptsLeft === 1 ? "" : "s"} left. Keep questioning, look again at what you found, and change the board.`, "muted");
    play("miss");
    verdictFeedback(false);
  } else {
    if (res.explanation.length) {
      const h3 = document.createElement("h3");
      h3.textContent = "What really happened";
      body.appendChild(h3);
      for (const t of res.explanation) para(body, t);
    } else {
      para(body, "The case is closed without an answer. You can see what really happened, or start the night again: the suspects will remember you.");
    }
    para(body, `Clues ${stats.cluesFound}/${stats.cluesTotal} · lies broken ${stats.liesCracked}/${stats.liesTotal} · hints ${stats.hintsUsed} · accusations ${stats.accusations}/${maxAccusations(game)}`, "muted");
    para(body, `The ${game.id === DEFAULT_CASE_ID ? "household" : "staff"} will remember this. Cases solved: ${memory.cases.solved} · failed: ${memory.cases.failed}.`, "muted");
    if (!res.revealed) {
      play(solved ? "solved" : "failed");
      verdictFeedback(solved);
    }
    // A solved case is the moment to ask for a rating (native only, once per version; never after a miss or giving up).
    if (solved && !res.revealed) {
      const solvedState = state;
      window.clearTimeout(reviewTimer);
      reviewTimer = window.setTimeout(() => {
        // Never mid-case: if the player already started another night, don't interrupt it.
        if (!stillOnSolvedCase({ solvedState, currentState: state, verdictShowing: $("result").classList.contains("show") })) return;
        void maybeAskForReview({ native: isNative, verdict: res.verdict, revealed: res.revealed, version: APP_VERSION }, localKV, requestStoreReview);
      }, 2500);
    }
    void renderShare(solved ? "solved" : res.verdict);
  }
  $("share").hidden = !closed;
  $("result-miss-actions").hidden = closed;
  $("result-final-actions").hidden = !closed;
  $("result-reveal").hidden = !closed || solved || res.revealed;
  $("result").classList.add("show");
}

/** Give up and see the solution (from a miss, or after the last accusation). */
function giveUp(): void {
  const wasOpen = !state.accusation;
  const r = act(state, { type: "reveal" });
  if (!r.ok) {
    toast(r.error);
    return;
  }
  state = r.state;
  saveProgress(pid, state);
  if (wasOpen) {
    memory = recordGaveUp(memory);
    void store.save(memory);
  }
  board.clear();
  showResult(state.accusation!);
}

/** The share block: spoiler-free text and a picture card. Nothing leaves the device unless the player sends it. */
async function renderShare(verdict: "solved" | "weak" | "wrong"): Promise<void> {
  const stats = caseStats(state);
  const url = shareUrl(game.id, location, import.meta.env.BASE_URL, isNative);
  const text = shareText({ title: game.title, verdict, stats, url });
  $<HTMLTextAreaElement>("share-text").value = text;
  $("share-status").textContent = "";
  const img = $<HTMLImageElement>("share-img");
  try {
    const blob = await drawShareCard({
      title: game.title,
      tagline: game.tagline,
      verdict,
      stats,
      portraitUrl: assetUrl(portraitPath(game.victim.portraitId, "calm", game.id)),
      footer: url.replace(/^https?:\/\//, ""),
    });
    if (shareBlobUrl) URL.revokeObjectURL(shareBlobUrl);
    shareBlobUrl = URL.createObjectURL(blob);
    img.src = shareBlobUrl;
    img.alt = `${game.title}: ${verdictLabel(verdict)}`;
    const dl = $<HTMLAnchorElement>("share-download");
    dl.href = shareBlobUrl;
    dl.download = `${game.id}-verdict.png`;
    // A download link on a blob does nothing useful inside the app; the share sheet covers it there.
    dl.hidden = isNative;
    const nativeBtn = $<HTMLButtonElement>("share-native");
    const file = new File([blob], `${game.id}-verdict.png`, { type: "image/png" });
    const canShareFile = typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
    nativeBtn.style.display = typeof navigator.share === "function" ? "" : "none";
    nativeBtn.onclick = () => {
      const data: ShareData = canShareFile ? { text, files: [file] } : { text };
      navigator.share(data).catch(() => undefined);
    };
  } catch (err) {
    $("share-status").textContent = `Card unavailable (${(err as Error).message}); the text still works.`;
  }
}

function wireShare(): void {
  $("share-copy").onclick = async () => {
    const ta = $<HTMLTextAreaElement>("share-text");
    try {
      await navigator.clipboard.writeText(ta.value);
      $("share-status").textContent = "Copied.";
    } catch {
      ta.select();
      $("share-status").textContent = "Select the text and copy it.";
    }
  };
}

async function newCase(): Promise<void> {
  window.clearTimeout(reviewTimer);
  playGeneration++;
  state = newGame(game.id);
  clearProgress(pid, game.id);
  sessionId = crypto.randomUUID();
  sessionByCase.set(game.id, sessionId);
  memory = startSession(memory, sessionId);
  void store.save(memory);
  greeted.clear();
  talkingTo = null;
  resetMoods();
  for (const sid of game.suspectOrder) paintSuspect(sid);
  transcript.length = 0;
  board.clear();
  lastLine = null;
  nbSel = { statement: null, evidence: null };
  banners.clear();
  $("result").classList.remove("show");
  setSpeech(capital(game.authority), "You have the night. Start wherever you like.", "");
  renderAll();
}

// ── cases ──────────────────────────────────────────────────────────────
/** Switch the whole game to a case: memory, progress, scene and portraits. */
async function loadCase(caseId: string, resume: boolean): Promise<void> {
  window.clearTimeout(reviewTimer);
  playGeneration++;
  game = caseById(caseId);
  try {
    localStorage.setItem(LAST_CASE_KEY, game.id);
  } catch {
    /* ignore */
  }
  document.title = `${game.title} — Midnight Casebook`;
  store = new BrowserMemoryStore(game.id);
  memory = (await store.load(pid)) ?? blankMemory(pid, game.id);
  const existing = sessionByCase.get(game.id);
  sessionId = existing ?? crypto.randomUUID();
  if (!existing) {
    sessionByCase.set(game.id, sessionId);
    memory = startSession(memory, sessionId);
    void store.save(memory);
  }
  const saved = resume ? loadProgress(pid, game.id) : null;
  if (!resume) clearProgress(pid, game.id);
  state = saved ?? newGame(game.id);
  board.load(game.id);
  if (!saved) board.clear();
  lastLine = null;
  nbSel = { statement: null, evidence: null };
  banners.clear();
  clueCard.close();
  setAmbience(game.id === "deadair" ? "deadair" : "wrenfield");
  greeted.clear();
  talkingTo = null;
  resetMoods();
  transcript.length = 0;
  scene = new Scene(buildCaseSpec(game));
  sceneGeneration++;
  requestPortraits();
  requestProps();
  setSpeech(capital(game.authority), saved ? "Welcome back. Your notebook is as you left it." : "You have the night. Start wherever you like.", "");
  renderAll();
}

interface CaseProgress {
  label: string;
  inProgress: boolean;
}

/**
 * Visits to a case before this one. Loading a case starts a session (a visit)
 * at once, even behind the intro, so the visit in progress must not count:
 * otherwise a first launch greets the player with "You have been here before".
 * The loaded case reads the live memory, which a save still in flight hasn't reached yet.
 */
function earlierVisits(caseId: string, stored: PlayerMemory | null): { mem: PlayerMemory | null; prior: number } {
  const mem = caseId === game.id ? memory : stored;
  const n = mem?.sessions ?? 0;
  return { mem, prior: Math.max(0, sessionByCase.has(caseId) ? n - 1 : n) };
}

async function progressFor(c: CaseDef): Promise<CaseProgress> {
  const saved = loadProgress(pid, c.id);
  const { mem } = earlierVisits(c.id, await new BrowserMemoryStore(c.id).load(pid));
  const best = mem?.best ?? null;
  const parts: string[] = [];
  if (saved) {
    const s = caseStats(saved);
    parts.push(`In progress · ${s.cluesFound}/${s.cluesTotal} clues`);
  }
  if (best) parts.push(best === "solved" ? "Solved" : best === "weak" ? "Best: right suspect, weak case" : "Not solved yet");
  if (!saved && !best) parts.push(earlierVisits(c.id, mem).prior > 0 ? "Visited" : "New case");
  if (!entitlements.isUnlocked(c.id)) parts.unshift(`Locked · one-time unlock${prices.get(c.id) ? `, ${prices.get(c.id)}` : ""}`);
  return { label: parts.join(" · "), inProgress: !!saved };
}

/** Store prices for locked cases, fetched once (StoreKit's localized price in the app). */
const prices = new Map<string, string>();
async function loadPrices(): Promise<void> {
  for (const c of CASES) if (!entitlements.isUnlocked(c.id) && !prices.has(c.id)) prices.set(c.id, await entitlements.priceLabel(c.id));
}

/** The intro's buttons: play, or (for a locked case) unlock / restore. */
function renderUnlock(c: CaseDef): void {
  const locked = !entitlements.isUnlocked(c.id);
  $("play-row").hidden = locked;
  $("unlock-row").hidden = !locked;
  if (!locked) return;
  const price = prices.get(c.id) ?? "";
  const stub = entitlements.backend.kind === "web-stub";
  $("unlock").textContent = price ? `Unlock ${c.title} · ${price}` : `Unlock ${c.title}`;
  $("unlock-note").textContent = stub
    ? `${c.title} is a one-time unlock in the iPhone app (price placeholder ${price}). In this web preview it unlocks free.`
    : `${c.title} is a one-time purchase. The first case is free.`;
}

async function unlockSelected(): Promise<void> {
  const c = caseById(selectedCase);
  const status = $("unlock-status");
  const btn = $<HTMLButtonElement>("unlock");
  btn.disabled = true;
  status.textContent = entitlements.backend.kind === "storekit" ? "Opening the App Store…" : "";
  const r = await entitlements.unlock(c.id);
  btn.disabled = false;
  if (r === "bought") {
    status.textContent = `${c.title} is unlocked.`;
    play("solved");
    tapFeedback();
  } else status.textContent = r === "cancelled" ? "" : "The purchase didn't complete. Try again, or restore an earlier purchase.";
  await renderCaseSelect();
}

async function restorePurchases(statusEl: HTMLElement): Promise<void> {
  statusEl.textContent = entitlements.backend.kind === "storekit" ? "Checking with the App Store…" : "Checking…";
  try {
    const restored = await entitlements.restore();
    statusEl.textContent = restored.length ? `Restored: ${restored.map((id) => caseById(id).title).join(", ")}.` : "Nothing new to restore.";
  } catch {
    statusEl.textContent = "Couldn't reach the App Store. Try again when you're online.";
  }
  if ($("intro").classList.contains("show")) await renderCaseSelect();
}

let selectedCase = DEFAULT_CASE_ID;

async function renderCaseSelect(): Promise<void> {
  const list = $("case-list");
  list.innerHTML = "";
  for (const c of CASES) {
    const prog = await progressFor(c);
    const b = document.createElement("button");
    b.className = `case-card${c.id === selectedCase ? " active" : ""}`;
    b.dataset.testid = `case-card-${c.id}`;
    b.setAttribute("aria-pressed", String(c.id === selectedCase));
    b.innerHTML = `<img alt="" src="${assetUrl(portraitPath(c.victim.portraitId, "calm", c.id))}"><span class="case-meta"><span class="case-name"></span><span class="case-tag"></span><span class="case-progress" data-testid="case-progress-${c.id}"></span></span>`;
    (b.querySelector(".case-name") as HTMLElement).textContent = c.title;
    (b.querySelector(".case-tag") as HTMLElement).textContent = c.tagline;
    (b.querySelector(".case-progress") as HTMLElement).textContent = prog.label;
    b.onclick = () => {
      selectedCase = c.id;
      void renderCaseSelect();
    };
    list.appendChild(b);
  }
  const c = caseById(selectedCase);
  const prog = await progressFor(c);
  $("intro-title").textContent = c.title;
  $("intro-text").textContent = c.intro;
  const { mem, prior } = earlierVisits(c.id, await new BrowserMemoryStore(c.id).load(pid));
  $("intro-memory").textContent =
    prior > 0 ? `You have been here before (${prior} earlier visit${prior === 1 ? "" : "s"}; solved ${mem!.cases.solved}, failed ${mem!.cases.failed}). They remember you.` : "";
  $("start").textContent = prog.inProgress ? "Resume the investigation" : "Begin the investigation";
  $("restart").style.display = prog.inProgress ? "" : "none";
  renderUnlock(c);
}

function openCaseSelect(): void {
  if (started && state.turn > 0) saveProgress(pid, state);
  selectedCase = game.id;
  void renderCaseSelect();
  $("intro").classList.add("show");
}

// ── settings, consent, walkthrough ─────────────────────────────────────
/** Voiced lines only when the server offers them AND the player said yes. Scripted lines are the default. */
function applyMode(): void {
  mode = serverMode === "llm" && prefs.voicedConsent === "yes" ? "llm" : "offline";
  $("mode-note").textContent =
    serverMode !== "llm"
      ? "Suspects answer from their scripted notes. Everything works offline."
      : mode === "llm"
        ? "Voiced lines are on: suspects reword their answers, but what they know is decided by the case and checked before you see it. Change this in Settings."
        : "Suspects answer from their scripted notes. Freshly worded lines are available in Settings.";
  $("set-voiced").textContent = mode === "llm" ? "On" : "Off";
  $("set-voiced").setAttribute("aria-pressed", String(mode === "llm"));
  $<HTMLButtonElement>("set-voiced").disabled = serverMode !== "llm";
  $("voiced-note").textContent =
    serverMode !== "llm"
      ? "Freshly worded lines need a connection; right now the suspects use their scripted notes."
      : "When on, your question (or the evidence you show) and the scripted answer are sent to OpenRouter and reworded by OpenAI's language model. No name or account is sent.";
}

function setConsent(c: "yes" | "no"): void {
  prefs = { ...prefs, voicedConsent: c };
  savePrefs(prefs);
  applyMode();
}

function maybeStartCoach(): void {
  if (prefs.onboarded || params.has("notour")) return;
  coach.start({ interviewRoom: game.rooms.find((r) => r.id === game.interviewRoom)?.name ?? "first room" });
}

function wireSettings(): void {
  const vol = $<HTMLInputElement>("set-volume");
  const paint = () => {
    $("set-sound").textContent = prefs.sound ? "On" : "Off";
    $("set-sound").setAttribute("aria-pressed", String(prefs.sound));
    vol.value = String(Math.round(prefs.volume * 100));
    vol.disabled = !prefs.sound;
    $("set-contrast").textContent = prefs.highContrast ? "High" : "Standard";
    $("set-contrast").setAttribute("aria-pressed", String(prefs.highContrast));
    for (const b of document.querySelectorAll<HTMLButtonElement>(".ts-btn")) {
      b.classList.toggle("active", Number(b.dataset.ts) === prefs.textScale);
      b.setAttribute("aria-pressed", String(Number(b.dataset.ts) === prefs.textScale));
    }
    applyMode();
  };
  const update = (p: Partial<Prefs>) => {
    prefs = { ...prefs, ...p };
    savePrefs(prefs);
    applyPrefs(prefs);
    setSound(prefs.sound, prefs.volume);
    paint();
    showRoomCamera();
  };
  $("settings-open").onclick = () => {
    paint();
    $("settings").classList.add("show");
  };
  $("settings-close").onclick = () => $("settings").classList.remove("show");
  $("set-sound").onclick = () => {
    update({ sound: !prefs.sound });
    play("tick");
  };
  vol.oninput = () => update({ volume: Number(vol.value) / 100 });
  vol.onchange = () => play("tick");
  $("set-contrast").onclick = () => update({ highContrast: !prefs.highContrast });
  for (const b of document.querySelectorAll<HTMLButtonElement>(".ts-btn")) {
    b.onclick = () => {
      const ts = Number(b.dataset.ts);
      if ((TEXT_SCALES as readonly number[]).includes(ts)) update({ textScale: ts });
    };
  }
  $("set-voiced").onclick = () => {
    if (mode === "llm") setConsent("no");
    else $("consent").classList.add("show");
    paint();
  };
  $("set-tutorial").onclick = () => {
    prefs = { ...prefs, onboarded: false };
    savePrefs(prefs);
    $("settings").classList.remove("show");
    maybeStartCoach();
  };
  const closeConsent = (c: "yes" | "no") => {
    setConsent(c);
    $("consent").classList.remove("show");
    paint();
    if (started) maybeStartCoach();
  };
  $("consent-yes").onclick = () => closeConsent("yes");
  $("consent-no").onclick = () => closeConsent("no");
  paint();
}

// ── boot ───────────────────────────────────────────────────────────────
async function boot(): Promise<void> {
  const asked = params.get("case");
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST_CASE_KEY);
  } catch {
    /* ignore */
  }
  selectedCase = isCaseId(asked) ? asked : isCaseId(last) ? last : DEFAULT_CASE_ID;
  // Prepare the selected case behind the intro so the 3D view shows it straight away.
  await loadCase(selectedCase, true);
  serverMode = await detectMode(FORCE_OFFLINE);
  applyMode();
  await renderCaseSelect();
  // The encounter builder is a separate web demo with an open text surface; it is not part of the app.
  $("encounter-row").hidden = isNative;
  const begin = async (resume: boolean) => {
    // A paid case opens only once it is unlocked.
    if (!entitlements.isUnlocked(selectedCase)) {
      renderUnlock(caseById(selectedCase));
      return;
    }
    if (selectedCase !== game.id || !resume) await loadCase(selectedCase, resume);
    started = true;
    $("intro").classList.remove("show");
    play("open");
    renderAll();
    // Ask before any of the player's words could leave the device.
    if (serverMode === "llm" && prefs.voicedConsent === "unknown") $("consent").classList.add("show");
    else maybeStartCoach();
  };
  $("start").onclick = () => void begin(true);
  $("restart").onclick = () => void begin(false);
  $("cases-open").onclick = openCaseSelect;
  $("accuse-open").onclick = openAccuse;
  $("hint-btn").onclick = takeHint;
  $("acc-cancel").onclick = () => $("accuse").classList.remove("show");
  $("acc-clear").onclick = () => {
    board.clear();
    board.render(game, state);
  };
  $("acc-confirm").onclick = confirmAccuse;
  $("new-case").onclick = () => void newCase();
  $("result-cases").onclick = () => {
    $("result").classList.remove("show");
    void newCase().then(openCaseSelect);
  };
  $("result-continue").onclick = () => {
    $("result").classList.remove("show");
    renderAll();
  };
  $("result-giveup").onclick = giveUp;
  $("result-reveal").onclick = giveUp;
  $("report-line").onclick = reportLine;
  $("coach-skip").onclick = () => coach.skip();
  $("clue-close").onclick = () => clueCard.close();
  $("unlock").onclick = () => void unlockSelected();
  $("restore").onclick = () => void restorePurchases($("unlock-status"));
  $("set-restore").onclick = () => void restorePurchases($("restore-status"));
  // Ask the store what is owned (StoreKit in the app), then show prices and locks.
  void entitlements
    .refresh()
    .then(loadPrices)
    .then(() => renderCaseSelect());
  const sendAsk = () => {
    const input = $<HTMLInputElement>("ask-input");
    const text = input.value.trim();
    if (!text || !talkingTo) return;
    input.value = "";
    void converse({ type: "ask", suspect: talkingTo, text }, text);
  };
  $("ask-send").onclick = sendAsk;
  $<HTMLInputElement>("ask-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendAsk();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (clueCard.isOpen) {
        clueCard.close();
        return;
      }
      // Back out of the board or settings; the verdict, consent and case screens need a choice.
      for (const id of ["accuse", "settings"]) {
        if ($(id).classList.contains("show")) {
          $(id).classList.remove("show");
          return;
        }
      }
    }
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || document.querySelector(".overlay.show")) return;
    const n = Number(e.key);
    if (n >= 1 && n <= game.rooms.length) doAction({ type: "move", room: game.rooms[n - 1]!.id });
  });
  // A double tap lands its second tap on whatever the first one drew under the finger: drop it (tap-guard.ts).
  const taps = new TapGuard();
  document.addEventListener(
    "click",
    (ev) => {
      if (ev.detail === 0) return; // keyboard activation
      const t = ev.target as Element | null;
      if (t?.closest("input, textarea")) return;
      // Every tap arms the guard except where quick taps at one spot are deliberate: the board's blanks
      // and word bank (it moves on to the next blank), notebook picks, text size and volume, and the
      // room list (it scrolls sideways, so the next room can sit where the last one was; a double move is harmless),
      // and the case screen (it scrolls; a doubled tap there only selects a case or begins it).
      const arm = !t?.closest("#board-sentences, #word-bank, #notebook-list, #statement-list, #room-list, #intro, .ts-btn, #set-volume");
      if (taps.repeat(performance.now(), ev.clientX, ev.clientY, arm)) {
        ev.stopPropagation();
        ev.preventDefault();
      }
    },
    true,
  );
  // Audio may only start after a gesture (browsers and WKWebView alike).
  for (const ev of ["pointerdown", "keydown", "touchend"] as const) window.addEventListener(ev, unlockAudio, { passive: true });
  wireSettings();
  wirePicking();
  wirePanels();
  wireShare();
  setupNativeChrome();
  renderAll();
  await bootRenderer();
}

// Agent / test hook: read-only view of the session.
(window as unknown as Record<string, unknown>).__detective = {
  view: () => publicView(state),
  caseId: () => game.id,
  mode: () => mode,
  /** What the server offers (dialogue is only voiced once the player agrees). */
  serverMode: () => serverMode,
  perf: () => ({ ...perfStats(), renderer: renderer?.getFrameStats() ?? null, quality: renderer?.getImageQuality() ?? null, pacer: { rendered: pacer.rendered, skipped: pacer.skipped, idle: pacer.idle } }),
  /** Quality tier: { setting, tier, reason, verdict, settings }; setQuality("auto" | "high" | "medium" | "low"). */
  getQuality,
  setQuality,
  /** Show / hide the tester readout (same as a three-finger tap). */
  perfReadout: (on?: boolean) => { readout?.setVisible(on ?? !readout.visible); return readout?.visible ?? false; },
  memory: () => memory,
  moods: () => ({ ...moods }),
  fit: () => lastFit,
  roomFit: () => lastRoomFit,
  /** Layout checks: which layout, the sheet height, and any overlays covering each other. */
  layout: () => ({ mode: layout, sheet, overlaps: overlayOverlaps() }),
  /** Screen point (client px) of an entity's centre in the active camera, for click tests. */
  screenPointOf: (entityId: string) => {
    const camEnt = scene.get(scene.activeCamera as never);
    const tr = camEnt?.components[Tag.Transform];
    const cam = camEnt?.components[Tag.Camera];
    const target = scene.get(entityId as never)?.components[Tag.Transform];
    if (!tr || !cam || !target) return null;
    const [x, y, z, w] = tr.rotation as Q4;
    const d: V3 = [target.position[0] - tr.position[0], target.position[1] - tr.position[1], target.position[2] - tr.position[2]];
    const c = rotate([-x, -y, -z, w], d); // into camera space
    if (c[2] >= 0) return null;
    const rect = canvas.getBoundingClientRect();
    const t = Math.tan(cam.fovY / 2);
    const ndcX = c[0] / (-c[2] * t * (rect.width / rect.height));
    const ndcY = c[1] / (-c[2] * t);
    return { x: rect.left + ((ndcX + 1) / 2) * rect.width, y: rect.top + ((1 - ndcY) / 2) * rect.height };
  },
  transcript: () => [...transcript],
  /** Sounds and haptics asked for since the last call (then cleared), for the event checks. */
  events: () => {
    const out = { sounds: [...soundLog], haptics: [...hapticLog] };
    soundLog.length = 0;
    hapticLog.length = 0;
    return out;
  },
  /** Whether the game is waiting on a suspect's line. */
  busy: () => busy,
};

void boot();
