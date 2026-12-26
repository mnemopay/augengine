/**
 * Player preferences, kept on this device only: sound, text size, contrast,
 * whether voiced dialogue is allowed, and whether the first-minute walkthrough
 * has been seen. Storage can be missing (private mode); everything has a default.
 */
export type Consent = "unknown" | "yes" | "no";

export interface Prefs {
  sound: boolean;
  /** 0..1 */
  volume: number;
  /** Text scale: 1, 1.15 or 1.3. */
  textScale: number;
  highContrast: boolean;
  /** Permission to send the player's question and the scripted line to the dialogue service. */
  voicedConsent: Consent;
  onboarded: boolean;
}

const KEY = "midnight-casebook:prefs";
export const TEXT_SCALES = [1, 1.15, 1.3] as const;

export const DEFAULT_PREFS: Prefs = { sound: true, volume: 0.7, textScale: 1, highContrast: false, voicedConsent: "unknown", onboarded: false };

/** Normalise anything read from storage. */
export function coercePrefs(raw: unknown): Prefs {
  const p = { ...DEFAULT_PREFS };
  if (!raw || typeof raw !== "object") return p;
  const r = raw as Partial<Record<keyof Prefs, unknown>>;
  if (typeof r.sound === "boolean") p.sound = r.sound;
  if (typeof r.volume === "number" && Number.isFinite(r.volume)) p.volume = Math.min(1, Math.max(0, r.volume));
  if (typeof r.textScale === "number" && (TEXT_SCALES as readonly number[]).includes(r.textScale)) p.textScale = r.textScale;
  if (typeof r.highContrast === "boolean") p.highContrast = r.highContrast;
  if (r.voicedConsent === "yes" || r.voicedConsent === "no") p.voicedConsent = r.voicedConsent;
  if (typeof r.onboarded === "boolean") p.onboarded = r.onboarded;
  return p;
}

export function loadPrefs(): Prefs {
  try {
    return coercePrefs(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* preferences are a convenience */
  }
}

/** Apply the visual preferences to the page. */
export function applyPrefs(p: Prefs, root: HTMLElement = document.documentElement): void {
  root.style.setProperty("--ts", String(p.textScale));
  root.dataset.contrast = p.highContrast ? "high" : "standard";
}
