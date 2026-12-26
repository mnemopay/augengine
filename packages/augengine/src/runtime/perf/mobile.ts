/**
 * Mobile performance kit: shared by the iPhone games (Makoko Racer, Midnight
 * Casebook) and usable by any AugEngine host.
 *
 *   FrameTimeWindow  rolling frame times: fps, median, p95, long frames (10 s)
 *   PerfReadout      hidden readout for phone testers (three-finger tap or ?perf=1)
 *   Quality tiers    a starting tier, one measured downgrade, persisted choice
 *   FramePacer       skip rendering while nothing on screen changes
 *
 * Nothing here allocates per frame: FrameTimeWindow writes into typed ring
 * buffers, the readout touches the DOM at most twice a second, and the pacer
 * is a few comparisons plus an optional hash of the scene's world matrices.
 *
 * What WKWebView exposes (iOS 26.4+, checked against the WebGPU and WebKit
 * docs, not on a device): no `performance.memory`, no `navigator.deviceMemory`,
 * a 60 Hz rAF cap, and a GPUAdapterInfo whose vendor / architecture strings
 * are coarse at best. So the tier is chosen by MEASURING frame times in the
 * first seconds of play, not by guessing the phone model; the readout prints
 * the adapter strings so testers can report what their phone actually says.
 */

import type { Scene } from "../../scene/scene.js";

// ─── Frame-time window ──────────────────────────────────────────────

/** A frame longer than this counts as "long" (at 60 Hz: at least one missed vsync). */
export const LONG_FRAME_MS = 33;

export interface FrameWindowStats {
  /** Frames in the stats window. */
  frames: number;
  /** Frames per second over the stats window (frames / elapsed). */
  fps: number;
  /** Median frame time (ms). */
  p50: number;
  /** 95th-percentile frame time (ms). */
  p95: number;
  /** Longest frame in the stats window (ms). */
  max: number;
  /** Frames over LONG_FRAME_MS in the last `longWindowMs`. */
  longFrames: number;
  /** Of the frames in the stats window, how many were rendered (FramePacer may skip). */
  rendered: number;
}

/**
 * Rolling frame times in a fixed ring (no allocation per frame). Stats cover
 * the last `statsWindowMs` (default 3 s); the long-frame count the last
 * `longWindowMs` (default 10 s).
 */
export class FrameTimeWindow {
  private readonly t: Float64Array;
  private readonly dt: Float64Array;
  private readonly drawn: Uint8Array;
  private readonly sortBuf: Float64Array;
  private head = 0;
  private count = 0;

  constructor(
    readonly capacity = 2048,
    readonly statsWindowMs = 3000,
    readonly longWindowMs = 10_000,
  ) {
    this.t = new Float64Array(capacity);
    this.dt = new Float64Array(capacity);
    this.drawn = new Uint8Array(capacity);
    this.sortBuf = new Float64Array(capacity);
  }

  /** Record one frame that ended at `now` (ms) after `dtMs`. */
  push(now: number, dtMs: number, rendered = true): void {
    this.t[this.head] = now;
    this.dt[this.head] = dtMs;
    this.drawn[this.head] = rendered ? 1 : 0;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  get size(): number {
    return this.count;
  }

  /** Stats as of `now` (defaults to the newest frame's time). */
  stats(now?: number, out?: FrameWindowStats): FrameWindowStats {
    const o: FrameWindowStats = out ?? { frames: 0, fps: 0, p50: 0, p95: 0, max: 0, longFrames: 0, rendered: 0 };
    const cap = this.capacity;
    const newest = this.count ? this.t[(this.head - 1 + cap) % cap]! : 0;
    const end = now ?? newest;
    let n = 0, long = 0, rendered = 0, sum = 0, max = 0;
    for (let k = 0; k < this.count; k++) {
      const i = (this.head - 1 - k + cap) % cap;
      const age = end - this.t[i]!;
      if (age > this.longWindowMs) break;
      const d = this.dt[i]!;
      if (d > LONG_FRAME_MS) long++;
      if (age <= this.statsWindowMs) {
        this.sortBuf[n++] = d;
        sum += d;
        if (d > max) max = d;
        rendered += this.drawn[i]!;
      }
    }
    o.frames = n;
    o.longFrames = long;
    o.rendered = rendered;
    o.max = max;
    if (n === 0) {
      o.fps = 0; o.p50 = 0; o.p95 = 0;
      return o;
    }
    const s = this.sortBuf.subarray(0, n);
    s.sort();
    o.p50 = s[Math.min(n - 1, Math.floor(0.5 * n))]!;
    o.p95 = s[Math.min(n - 1, Math.floor(0.95 * n))]!;
    o.fps = sum > 0 ? (1000 * n) / sum : 0;
    return o;
  }
}

// ─── Quality tiers ──────────────────────────────────────────────────

export type QualityTier = "high" | "medium" | "low";
export type QualitySetting = "auto" | QualityTier;
export const QUALITY_TIERS: readonly QualityTier[] = ["high", "medium", "low"];

export function isQualitySetting(v: unknown): v is QualitySetting {
  return v === "auto" || v === "high" || v === "medium" || v === "low";
}

/** One tier down ("low" stays "low"). */
export function lowerTier(t: QualityTier, steps = 1): QualityTier {
  const i = Math.min(QUALITY_TIERS.length - 1, QUALITY_TIERS.indexOf(t) + steps);
  return QUALITY_TIERS[i]!;
}

/** What the page can learn about the device without guessing a model name. */
export interface DeviceSignals {
  devicePixelRatio: number;
  /** CSS pixels of the screen (orientation-independent: long × short). */
  screenLong: number;
  screenShort: number;
  hardwareConcurrency: number | null;
  /** navigator.deviceMemory (GB); Chrome only — null in Safari / WKWebView. */
  deviceMemoryGB: number | null;
  /** performance.memory exists (Chrome); false in Safari / WKWebView. */
  jsHeapReadable: boolean;
  /** From the renderer's adapter record (window.__augengineWebGpu) when present. */
  adapter: { vendor: string; architecture: string; device: string; description: string; isFallbackAdapter: boolean; maxBufferSize: number | null } | null;
}

export function readDeviceSignals(): DeviceSignals {
  const w = typeof window !== "undefined" ? window : undefined;
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
  const sw = w?.screen?.width ?? 0, sh = w?.screen?.height ?? 0;
  const a = w ? (w as unknown as { __augengineWebGpu?: { vendor?: string; architecture?: string; device?: string; description?: string; isFallbackAdapter?: boolean; maxBufferSize?: number } }).__augengineWebGpu : undefined;
  return {
    devicePixelRatio: w?.devicePixelRatio || 1,
    screenLong: Math.max(sw, sh),
    screenShort: Math.min(sw, sh),
    hardwareConcurrency: typeof nav?.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
    deviceMemoryGB: typeof nav?.deviceMemory === "number" ? nav.deviceMemory : null,
    jsHeapReadable: typeof performance !== "undefined" && !!(performance as unknown as { memory?: unknown }).memory,
    adapter: a
      ? {
          vendor: a.vendor ?? "",
          architecture: a.architecture ?? "",
          device: a.device ?? "",
          description: a.description ?? "",
          isFallbackAdapter: a.isFallbackAdapter === true,
          maxBufferSize: typeof a.maxBufferSize === "number" ? a.maxBufferSize : null,
        }
      : null,
  };
}

/**
 * The tier to start with under "auto". Only signals that mean something are
 * used: a software adapter starts low; a tier the governor settled on in an
 * earlier session on this device is reused (so an older phone does not spend
 * the first seconds of every launch struggling at the top tier); otherwise the
 * top tier, and the governor watches the first seconds of play.
 */
export function initialTier(signals: DeviceSignals, remembered: QualityTier | null): { tier: QualityTier; reason: string } {
  const ad = signals.adapter;
  const soft = !!ad && (ad.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|basic render|software/i.test(`${ad.vendor} ${ad.description} ${ad.architecture}`));
  if (soft) return { tier: "low", reason: "software adapter" };
  if (remembered) return { tier: remembered, reason: "measured last session" };
  return { tier: "high", reason: "default (measuring)" };
}

export interface GovernorOptions {
  /** Ignore this long after start / a scene switch (pipeline compiles, uploads). Default 1500 ms. */
  warmupMs?: number;
  /** Then sample this long. Default 3000 ms. */
  sampleMs?: number;
  /** Mean frame time above this = struggling (60 Hz is 16.7 ms; 20 ms = 50 fps). Default 20 ms. */
  meanLimitMs?: number;
  /** Mean frame time above this = struggling badly (36 fps): drop two tiers. Default 28 ms. */
  severeMeanMs?: number;
  /** Share of frames over LONG_FRAME_MS above which the device counts as struggling. Default 0.1. */
  longShareLimit?: number;
  /** GPU median above this (when timestamp queries work) = struggling. Default 14 ms. */
  gpuLimitMs?: number;
  /** Frames at least this many in the warm-up and in the sample, besides the times. Default 30 / 90. */
  warmupFrames?: number;
  sampleFrames?: number;
  /** A frame longer than this is a stall (a compile, an upload, a tab switch), not the device's pace: skipped. Default 500 ms. */
  stallMs?: number;
}

export interface GovernorVerdict {
  tier: QualityTier;
  from: QualityTier;
  meanMs: number;
  medianMs: number;
  p95Ms: number;
  longShare: number;
  gpuMedianMs: number | null;
  reason: string;
}

/**
 * Watches the first seconds of play once and, if the device is clearly not
 * keeping up, returns a lower tier (one step, or two when it is far off). It
 * never raises the tier and never decides twice.
 */
export class QualityGovernor {
  private readonly o: Required<GovernorOptions>;
  private startedAt = -1;
  private warmFrames = 0;
  private sampleStart = -1;
  private stalls = 0;
  private readonly dts: Float64Array;
  private n = 0;
  private gpu: Float64Array;
  private gn = 0;
  done = false;
  verdict: GovernorVerdict | null = null;

  constructor(opts: GovernorOptions = {}) {
    this.o = {
      warmupMs: opts.warmupMs ?? 1500,
      sampleMs: opts.sampleMs ?? 3000,
      meanLimitMs: opts.meanLimitMs ?? 20,
      severeMeanMs: opts.severeMeanMs ?? 28,
      longShareLimit: opts.longShareLimit ?? 0.1,
      gpuLimitMs: opts.gpuLimitMs ?? 14,
      warmupFrames: opts.warmupFrames ?? 30,
      sampleFrames: opts.sampleFrames ?? 90,
      stallMs: opts.stallMs ?? 500,
    };
    this.dts = new Float64Array(2048);
    this.gpu = new Float64Array(2048);
  }

  /** Restart the warm-up (a new scene or race began) unless already decided. */
  restart(): void {
    this.startedAt = -1;
    this.warmFrames = 0;
    this.sampleStart = -1;
    this.stalls = 0;
    this.n = 0;
    this.gn = 0;
  }

  /** A GPU frame time from timestamp queries, when the adapter has them. */
  gpuSample(ms: number): void {
    if (this.done || this.sampleStart < 0 || !Number.isFinite(ms)) return;
    if (this.gn < this.gpu.length) this.gpu[this.gn++] = ms;
  }

  /**
   * Feed one rendered frame. Returns a verdict once, when the sample window
   * closes (verdict.tier === current when the device kept up).
   */
  frame(now: number, dtMs: number, current: QualityTier): GovernorVerdict | null {
    if (this.done) return null;
    if (this.startedAt < 0) this.startedAt = now;
    // Warm-up: long enough in time AND in frames (boot frames can each take seconds while
    // pipelines compile, so time alone would let a handful of stalls through).
    if (this.sampleStart < 0) {
      this.warmFrames++;
      if (now - this.startedAt < this.o.warmupMs || this.warmFrames < this.o.warmupFrames) return null;
      this.sampleStart = now;
      this.gn = 0;
      return null;
    }
    if (Number.isFinite(dtMs) && dtMs <= this.o.stallMs) {
      if (this.n < this.dts.length) this.dts[this.n++] = dtMs;
    } else {
      this.stalls++;
    }
    if (now - this.sampleStart < this.o.sampleMs) return null;
    // Mostly stalls after the warm-up: the device is far too slow (a phone at 1-2 fps), not compiling.
    const stalling = this.stalls >= 10 && this.stalls > this.n;
    if (this.n < this.o.sampleFrames && !stalling) return null;
    this.done = true;
    const s = this.dts.subarray(0, this.n).sort();
    const med = this.n ? s[Math.floor(this.n / 2)]! : 0;
    const p95 = this.n ? s[Math.min(this.n - 1, Math.floor(this.n * 0.95))]! : 0;
    let long = 0, sum = 0;
    for (let i = 0; i < this.n; i++) { sum += s[i]!; if (s[i]! > LONG_FRAME_MS) long++; }
    const longShare = this.n ? long / this.n : 0;
    // The mean, not the median: on a 60 Hz panel a phone at 40 fps alternates
    // 16.7 / 33.3 ms frames, and the median lands on either.
    const mean = this.n ? sum / this.n : 0;
    const g = this.gn >= 10 ? this.gpu.subarray(0, this.gn).sort()[Math.floor(this.gn / 2)]! : null;
    let steps = 0;
    const why: string[] = [];
    if (mean > this.o.meanLimitMs) { steps = 1; why.push(`mean ${mean.toFixed(1)} ms`); }
    if (longShare > this.o.longShareLimit) { steps = Math.max(steps, 1); why.push(`${Math.round(longShare * 100)}% long frames`); }
    if (g !== null && g > this.o.gpuLimitMs) { steps = Math.max(steps, 1); why.push(`gpu ${g.toFixed(1)} ms`); }
    if (mean > this.o.severeMeanMs) steps = 2;
    if (stalling) { steps = 2; why.push(`${this.stalls} frames over ${this.o.stallMs} ms`); }
    const tier = steps > 0 ? lowerTier(current, steps) : current;
    this.verdict = { tier, from: current, meanMs: mean, medianMs: med, p95Ms: p95, longShare, gpuMedianMs: g, reason: steps > 0 ? why.join(", ") : "kept up" };
    return this.verdict;
  }
}

/** Saved choice ("auto" or a forced tier) and the tier auto last settled on. */
export interface QualityPrefs {
  setting: QualitySetting;
  /** Tier the governor settled on (auto only), with when. */
  autoTier: QualityTier | null;
  autoAt: number;
}

/** A remembered auto tier older than this is re-measured. */
export const AUTO_TIER_TTL_MS = 14 * 24 * 3600 * 1000;

export function loadQualityPrefs(key: string): QualityPrefs {
  const fallback: QualityPrefs = { setting: "auto", autoTier: null, autoAt: 0 };
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Partial<QualityPrefs>;
    const autoTier = v.autoTier === "high" || v.autoTier === "medium" || v.autoTier === "low" ? v.autoTier : null;
    const autoAt = typeof v.autoAt === "number" && Number.isFinite(v.autoAt) ? v.autoAt : 0;
    return {
      setting: isQualitySetting(v.setting) ? v.setting : "auto",
      autoTier: autoTier && Date.now() - autoAt < AUTO_TIER_TTL_MS ? autoTier : null,
      autoAt,
    };
  } catch {
    return fallback;
  }
}

export function saveQualityPrefs(key: string, p: QualityPrefs): void {
  try {
    localStorage.setItem(key, JSON.stringify(p));
  } catch {
    /* storage unavailable: the choice lasts this session */
  }
}

export interface QualityControllerOptions {
  /**
   * localStorage key for the measured auto tier, and for the setting too unless the host
   * keeps the setting itself (`externalSetting`).
   */
  storageKey: string;
  /**
   * The host stores the player's choice in its own settings (one source of truth): the
   * controller then never saves a setting; the host passes it here at start and calls
   * select() when it changes. Only the auto measurement is kept under `storageKey`.
   */
  externalSetting?: () => QualitySetting;
  /** Apply a tier to the renderer / game (called on start, on change, after a downgrade). */
  apply: (tier: QualityTier) => void;
  /** `?quality=` value: forces a setting for this page load without saving it. */
  urlOverride?: string | null;
  governor?: GovernorOptions;
  /** Device signals (defaults to readDeviceSignals() at start()). */
  signals?: () => DeviceSignals;
  /**
   * Let the governor measure and downgrade (default true). Hosts pass false
   * for automated browsers so captures and tests do not depend on how fast
   * the test machine is.
   */
  measure?: boolean;
}

/**
 * The quality setting a settings screen talks to: "auto" (default) or a forced
 * tier, saved per device. Under auto it starts from initialTier() and lets a
 * QualityGovernor lower the tier once if the first seconds of play are clearly
 * too slow; the result is remembered for the next launch.
 */
export class QualityController {
  setting: QualitySetting = "auto";
  tier: QualityTier = "high";
  reason = "";
  verdict: GovernorVerdict | null = null;
  private prefs: QualityPrefs;
  private readonly governor: QualityGovernor;
  private readonly fromUrl: QualitySetting | null;
  private started = false;

  constructor(private readonly o: QualityControllerOptions) {
    this.prefs = loadQualityPrefs(o.storageKey);
    this.fromUrl = isQualitySetting(o.urlOverride) ? o.urlOverride : null;
    this.governor = new QualityGovernor(o.governor);
  }

  /** Resolve the starting tier and apply it. */
  start(): QualityTier {
    this.started = true;
    const ext = this.o.externalSetting?.();
    this.resolve(this.fromUrl ?? (isQualitySetting(ext) ? ext : this.prefs.setting));
    return this.tier;
  }

  /** The settings screen: "auto" | "high" | "medium" | "low". Saved (unless the host keeps it). */
  set(setting: QualitySetting): void {
    if (!isQualitySetting(setting)) return;
    if (!this.o.externalSetting) {
      this.prefs = { ...this.prefs, setting };
      saveQualityPrefs(this.o.storageKey, this.prefs);
    }
    this.select(setting);
  }

  /** Apply a setting the host already stored. Ignored before start() (start() reads it) and while ?quality forces one. */
  select(setting: QualitySetting): void {
    if (!isQualitySetting(setting) || !this.started) return;
    if (this.fromUrl && setting !== this.fromUrl) return;
    if (setting === this.setting) return;
    this.resolve(setting);
  }

  /** True while the governor is still sampling (hosts render continuously meanwhile). */
  get measuring(): boolean {
    return this.started && this.setting === "auto" && this.o.measure !== false && !this.governor.done;
  }

  /** A new scene began: restart the governor's warm-up (unless it already decided). */
  restartSample(): void {
    if (!this.governor.done) this.governor.restart();
  }

  gpuSample(ms: number): void {
    if (this.measuring) this.governor.gpuSample(ms);
  }

  /** Feed one rendered, continuously-paced frame. */
  frame(now: number, dtMs: number): void {
    if (!this.measuring) return;
    const v = this.governor.frame(now, dtMs, this.tier);
    if (!v) return;
    this.verdict = v;
    this.prefs = { ...this.prefs, autoTier: v.tier, autoAt: Date.now() };
    saveQualityPrefs(this.o.storageKey, this.prefs);
    if (v.tier !== this.tier) {
      this.tier = v.tier;
      this.reason = `auto: ${v.reason}`;
      this.o.apply(v.tier);
    } else {
      this.reason = `auto: ${v.reason}`;
    }
  }

  private resolve(setting: QualitySetting): void {
    this.setting = setting;
    let tier: QualityTier;
    if (setting === "auto") {
      const pick = initialTier((this.o.signals ?? readDeviceSignals)(), this.prefs.autoTier);
      tier = pick.tier;
      this.reason = `auto: ${pick.reason}`;
    } else {
      tier = setting;
      this.reason = this.fromUrl === setting ? "forced by ?quality" : "chosen in settings";
    }
    this.tier = tier;
    this.o.apply(tier);
  }
}

// ─── Perf readout ───────────────────────────────────────────────────

export interface PerfReadoutInfo {
  /** e.g. "2868×1320". */
  resolution: string;
  /** e.g. "×3 · scale 1.00". */
  scale: string;
  /** e.g. "high (auto)". */
  tier: string;
  /** Optional extra line (draw calls, GPU time, adapter). */
  extra?: string;
}

export interface PerfReadoutOptions {
  /** Element to write into (created and appended to body when omitted). */
  element?: HTMLElement;
  /** Start visible (the caller passes `?perf=1`). */
  visible?: boolean;
  /** Toggle on a three-finger tap. Default true. */
  threeFingerToggle?: boolean;
  /** Text refresh interval. Default 500 ms (two updates a second). */
  refreshMs?: number;
  info: () => PerfReadoutInfo;
}

/**
 * The tester-facing readout. Off by default; a three-finger tap anywhere or
 * `?perf=1` shows it. It records every frame into a FrameTimeWindow (cheap)
 * and rewrites its text at most `refreshMs` — whether shown or not, so tools
 * that read the element's text keep working while players never see it.
 */
export class PerfReadout {
  readonly window = new FrameTimeWindow();
  readonly el: HTMLElement;
  private visibleNow: boolean;
  private lastText = -Infinity;
  private readonly refreshMs: number;
  private readonly scratch: FrameWindowStats = { frames: 0, fps: 0, p50: 0, p95: 0, max: 0, longFrames: 0, rendered: 0 };
  private readonly info: () => PerfReadoutInfo;
  private readonly onTouch = (e: TouchEvent) => {
    if (e.touches.length === 3) this.toggle();
  };

  constructor(opts: PerfReadoutOptions) {
    this.info = opts.info;
    this.refreshMs = opts.refreshMs ?? 500;
    let el = opts.element;
    if (!el) {
      el = document.createElement("div");
      el.id = "perf";
      document.body.appendChild(el);
    }
    this.el = el;
    this.el.setAttribute("aria-hidden", "true");
    this.el.style.whiteSpace = "pre";
    this.el.style.pointerEvents = "none";
    this.visibleNow = !!opts.visible;
    this.applyVisibility();
    if (opts.threeFingerToggle !== false && typeof window !== "undefined") {
      // Capture phase: game controls that stop propagation still let it through.
      window.addEventListener("touchstart", this.onTouch, { passive: true, capture: true });
    }
  }

  get visible(): boolean {
    return this.visibleNow;
  }

  setVisible(on: boolean): void {
    this.visibleNow = on;
    this.applyVisibility();
    this.lastText = -Infinity;
  }

  toggle(): void {
    this.setVisible(!this.visibleNow);
  }

  private applyVisibility(): void {
    this.el.hidden = !this.visibleNow;
    this.el.style.display = this.visibleNow ? "block" : "none";
  }

  /** Record a frame; refreshes the text when due. */
  frame(now: number, dtMs: number, rendered: boolean): void {
    this.window.push(now, dtMs, rendered);
    if (now - this.lastText < this.refreshMs) return;
    this.lastText = now;
    this.el.textContent = this.text(now);
  }

  stats(now?: number): FrameWindowStats {
    return this.window.stats(now, this.scratch);
  }

  text(now?: number): string {
    const s = this.window.stats(now, this.scratch);
    const i = this.info();
    const mem = (typeof performance !== "undefined" ? (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory : undefined);
    const heap = mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)} MB` : "n/a";
    const renderedNote = s.rendered < s.frames ? ` · drawn ${Math.round((s.rendered / Math.max(1, s.frames)) * s.fps)}/s` : "";
    return `${s.fps.toFixed(0)} fps · frame p50 ${s.p50.toFixed(1)} p95 ${s.p95.toFixed(1)} ms · long ${s.longFrames}/10s${renderedNote}\n` +
      `${i.resolution} ${i.scale} · tier ${i.tier} · heap ${heap}` +
      (i.extra ? `\n${i.extra}` : "");
  }

  destroy(): void {
    if (typeof window !== "undefined") window.removeEventListener("touchstart", this.onTouch, { capture: true });
  }
}

// ─── Frame pacing ───────────────────────────────────────────────────

export interface FramePacerOptions {
  /**
   * Frames to keep rendering after the last change, so temporal AA, SSAO
   * accumulation and auto exposure finish settling. Default 48 (0.8 s at 60 Hz).
   */
  settleFrames?: number;
  /**
   * While idle, still render once this often (ms): a safety net for a change
   * nobody reported. 0 disables it. Default 1000.
   */
  idleRefreshMs?: number;
}

/**
 * Decides per animation frame whether to render. A scene that is not moving
 * draws the same image every frame; once it has settled, the pacer skips the
 * GPU work until something changes: the caller invalidates (input, UI, game
 * state), the optional signature changes (scene transforms, uploads), or the
 * idle refresh comes due. While `continuous` is set (a race, a turntable) it
 * renders every frame.
 */
export class FramePacer {
  continuous = true;
  private readonly settleFrames: number;
  private readonly idleRefreshMs: number;
  private remaining = 0;
  private lastSignature = Number.NaN;
  private lastRender = -Infinity;
  rendered = 0;
  skipped = 0;

  constructor(opts: FramePacerOptions = {}) {
    this.settleFrames = opts.settleFrames ?? 48;
    this.idleRefreshMs = opts.idleRefreshMs ?? 1000;
    this.remaining = this.settleFrames;
  }

  /** Something on screen changed: render the next `frames` frames (default: settleFrames). */
  invalidate(frames = this.settleFrames): void {
    if (frames > this.remaining) this.remaining = frames;
  }

  /** True when the pacer is skipping frames. */
  get idle(): boolean {
    return !this.continuous && this.remaining <= 0;
  }

  /**
   * Call once per animation frame. `signature` is any number that changes
   * when the picture would (see sceneSignature); NaN = not tracked.
   */
  shouldRender(now: number, signature = Number.NaN): boolean {
    if (!Number.isNaN(signature) && signature !== this.lastSignature) {
      this.lastSignature = signature;
      this.invalidate();
    }
    let go = this.continuous || this.remaining > 0;
    if (!go && this.idleRefreshMs > 0 && now - this.lastRender >= this.idleRefreshMs) go = true;
    if (go) {
      if (this.remaining > 0) this.remaining--;
      this.lastRender = now;
      this.rendered++;
    } else {
      this.skipped++;
    }
    return go;
  }
}

const sigViews = new WeakMap<Float32Array, Uint32Array>();

/**
 * A 32-bit hash of everything about a scene that moves: every world matrix
 * (bit-exact), the active camera's field of view, the entity count, plus any
 * extra number the caller folds in (a renderer's content version). Cheap
 * enough to run every animation frame (~10 µs for 500 entities).
 */
export function sceneSignature(scene: Scene, extra = 0): number {
  const wm = scene.worldTransforms().worldMatrices;
  let u = sigViews.get(wm);
  if (!u) {
    u = new Uint32Array(wm.buffer, wm.byteOffset, wm.length);
    sigViews.set(wm, u);
  }
  let h = 0x811c9dc5 ^ scene.entities.size;
  for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i]!, 0x01000193);
  const camId = scene.activeCamera;
  const cam = camId ? scene.entities.get(camId)?.components.camera : undefined;
  if (cam) h = Math.imul(h ^ Math.round(cam.fovY * 1e6), 0x01000193);
  // Which camera is active (its slot), not only where the cameras are.
  const camSlot = camId ? scene.worldTransforms().indexById.get(camId) ?? -1 : -2;
  h = Math.imul(h ^ camSlot, 0x01000193);
  h = Math.imul(h ^ (extra | 0), 0x01000193);
  return h >>> 0;
}
