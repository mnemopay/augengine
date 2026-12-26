/**
 * Midnight Casebook quality tiers (see MOBILE.md, "Quality tiers").
 *
 * "high" is the look that shipped before tiers existed: native pixel ratio up
 * to 3, TAA at 0.85 render scale with SSAO, soft (PCSS) moonlight shadows.
 * Lower tiers cut pixels first, then AO and the shadow filter.
 */
import type { WebGpuLiveRenderer } from "@mnemopay/augengine/runtime/live";
import type { QualityTier } from "@mnemopay/augengine/runtime/perf";

export interface CasebookTierSettings {
  /** Cap on device pixels per CSS pixel for the canvas. */
  pixelRatio: number;
  /** TAA render scale (the main pass runs at canvas × this; TAA reconstructs). */
  renderScale: number;
  /** Half-resolution SSAO. */
  ao: boolean;
  shadows: "soft" | "low";
}

export const CASEBOOK_TIERS: Readonly<Record<QualityTier, CasebookTierSettings>> = {
  high: { pixelRatio: 3, renderScale: 0.85, ao: true, shadows: "soft" },
  medium: { pixelRatio: 2, renderScale: 0.85, ao: true, shadows: "soft" },
  low: { pixelRatio: 2, renderScale: 0.7, ao: false, shadows: "low" },
};

/** Apply a tier. `?shadows=0` and `?ao=0` (perf A/B switches) still turn those off. */
export function applyCasebookTier(r: WebGpuLiveRenderer, t: CasebookTierSettings, params: URLSearchParams): void {
  r.setMaxPixelRatio(t.pixelRatio);
  // The moonlight through the windows is the one shadow-casting light; soft (PCSS) shadows over the room around the camera.
  r.setShadowQuality(params.get("shadows") === "0" ? "off" : t.shadows);
  r.setShadowRange(14);
  r.setShadowSoftness(1.4, 1.2);
  r.setImageQuality({ taa: true, renderScale: t.renderScale, ao: t.ao && params.get("ao") !== "0", aoRadius: 0.55, aoIntensity: 1.15, sharpen: 0.3 });
}
