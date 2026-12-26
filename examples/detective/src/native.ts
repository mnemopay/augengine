/**
 * The native shell's conveniences, all no-ops in a browser: haptics on the
 * moments that deserve them, a status bar that stays out of the way, and the
 * splash screen hidden only once the first frame has rendered. Every call is
 * wrapped, so a plugin that is missing or unimplemented on a platform can
 * never take the game down with it.
 */
import { Capacitor } from "@capacitor/core";
import { CapgoInAppReview } from "@capgo/capacitor-in-app-review";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";

export const isNative: boolean = Capacitor.isNativePlatform();
export const platform: string = Capacitor.getPlatform();

async function quiet(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch {
    /* unavailable on this platform */
  }
}

/** The last haptics asked for (recorded in the browser too, where they are no-ops), for the event checks in the tests. */
export const hapticLog: Array<"tap" | "heavy" | "success" | "warning"> = [];
function logHaptic(kind: (typeof hapticLog)[number]): void {
  hapticLog.push(kind);
  if (hapticLog.length > 100) hapticLog.shift();
}

/** Light tick: a clue examined, a room entered. */
export function tapFeedback(): void {
  logHaptic("tap");
  if (!isNative) return;
  void quiet(() => Haptics.impact({ style: ImpactStyle.Light }));
}

/** Firmer: evidence shown, a suspect cracked. */
export function heavyFeedback(): void {
  logHaptic("heavy");
  if (!isNative) return;
  void quiet(() => Haptics.impact({ style: ImpactStyle.Medium }));
}

/** The verdict. */
export function verdictFeedback(solved: boolean): void {
  logHaptic(solved ? "success" : "warning");
  if (!isNative) return;
  void quiet(() => Haptics.notification({ type: solved ? NotificationType.Success : NotificationType.Warning }));
}

/** Call once the page is laid out: light status-bar text over the dark game. */
export function setupNativeChrome(): void {
  if (!isNative) return;
  void quiet(() => StatusBar.setStyle({ style: Style.Dark }));
  void quiet(() => StatusBar.setOverlaysWebView({ overlay: true }));
}

/**
 * The system rating sheet (SKStoreReviewController via @capgo/capacitor-in-app-review,
 * built for Capacitor 9). Apple decides whether it appears. Rejects in a browser.
 */
export async function requestStoreReview(): Promise<void> {
  if (!isNative) throw new Error("not native");
  await CapgoInAppReview.requestReview();
}

/** Call after the first frame (or when the renderer is known to be unavailable). */
export function hideSplash(): void {
  if (!isNative) return;
  void quiet(() => SplashScreen.hide({ fadeOutDuration: 250 }));
}
