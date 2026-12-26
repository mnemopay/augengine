/**
 * Haptics hook. Games call `impact("light" | "medium" | "heavy")`, `notify()` and `selection()`;
 * the backend is, in order of preference:
 *   1. Capacitor Haptics (when the native shell has the plugin: window.Capacitor.Plugins.Haptics)
 *   2. the Web Vibration API (navigator.vibrate - Android browsers; iOS Safari does not vibrate)
 *   3. nothing (desktop)
 * Rate-limited so a 20-hit combo does not turn into one long buzz. A custom backend can be passed
 * (tests, other shells).
 */
export type ImpactStyle = "light" | "medium" | "heavy";

export interface HapticsBackend {
  impact(style: ImpactStyle): void;
  notify(kind: "success" | "warning" | "error"): void;
  selection(): void;
}

/**
 * The shape of the Capacitor Haptics plugin (`import { Haptics } from "@capacitor/haptics"`), so a
 * shell can hand its plugin in without the engine depending on Capacitor. The plugin's
 * ImpactStyle / NotificationType enums are these same strings.
 */
export interface CapacitorHapticsPlugin {
  impact(o: { style: "LIGHT" | "MEDIUM" | "HEAVY" }): Promise<void>;
  notification(o: { type: "SUCCESS" | "WARNING" | "ERROR" }): Promise<void>;
  selectionChanged?(): Promise<void>;
  /** iOS: selectionChanged() does nothing until selectionStart() has prepared the generator. */
  selectionStart?(): Promise<void>;
}

/**
 * A backend driving the Capacitor Haptics plugin (the Taptic Engine on iPhone). Every call is
 * fire-and-forget; a rejected call (plugin missing on this platform) is swallowed.
 */
export function capacitorHapticsBackend(cap: CapacitorHapticsPlugin): HapticsBackend {
  const safe = (fn: () => Promise<void> | undefined) => {
    try {
      void fn()?.catch(() => {});
    } catch {
      /* a synchronous throw from a missing native bridge */
    }
  };
  let started = false;
  return {
    impact: (s) => safe(() => cap.impact({ style: s === "light" ? "LIGHT" : s === "medium" ? "MEDIUM" : "HEAVY" })),
    notify: (k) => safe(() => cap.notification({ type: k === "success" ? "SUCCESS" : k === "warning" ? "WARNING" : "ERROR" })),
    selection: () => {
      // The plugin's iOS selectionChanged() is silent unless selectionStart() ran first.
      if (!started && cap.selectionStart) { started = true; safe(() => cap.selectionStart?.()); }
      safe(() => cap.selectionChanged?.());
    },
  };
}

/** Pick the best available backend in this environment. */
export function detectHapticsBackend(): HapticsBackend | null {
  const w = globalThis as unknown as { Capacitor?: { Plugins?: { Haptics?: CapacitorHapticsPlugin } } };
  const cap = w.Capacitor?.Plugins?.Haptics;
  if (cap) return capacitorHapticsBackend(cap);
  const nav = (globalThis as unknown as { navigator?: { vibrate?: (p: number | number[]) => boolean } }).navigator;
  if (nav?.vibrate) {
    const v = nav.vibrate.bind(nav);
    return {
      impact: (s) => { v(s === "light" ? 8 : s === "medium" ? 16 : [26, 30, 14]); },
      notify: (k) => { v(k === "success" ? [10, 40, 10] : [30, 40, 30]); },
      selection: () => { v(5); },
    };
  }
  return null;
}

export class Haptics {
  enabled = true;
  private last = -Infinity;
  /** Count of pulses actually sent (tests, probes). */
  sent = 0;

  constructor(private readonly backend: HapticsBackend | null = detectHapticsBackend(), private readonly minGapMs = 45, private readonly clock: () => number = () => (typeof performance !== "undefined" ? performance.now() : Date.now())) {}

  get available(): boolean {
    return !!this.backend;
  }

  impact(style: ImpactStyle): void {
    if (!this.enabled || !this.backend) return;
    const now = this.clock();
    // Heavy always gets through (finishers); light / medium are rate-limited.
    if (style !== "heavy" && now - this.last < this.minGapMs) return;
    this.last = now;
    this.sent++;
    this.backend.impact(style);
  }

  notify(kind: "success" | "warning" | "error"): void {
    if (!this.enabled || !this.backend) return;
    this.sent++;
    this.backend.notify(kind);
  }

  selection(): void {
    if (!this.enabled || !this.backend) return;
    this.sent++;
    this.backend.selection();
  }
}
