import { describe, expect, it } from "vitest";
import { PUBLIC_GAME_URL, shareText, shareUrl } from "./share.js";
import { DEFAULT_PREFS, coercePrefs } from "./settings.js";

describe("share", () => {
  const stats = { turns: 40, cluesFound: 8, cluesTotal: 8, liesCracked: 3, liesTotal: 6, hintsUsed: 2 };

  it("names the product, never the engine, and counts hints", () => {
    const t = shareText({ title: "Dead Air", verdict: "solved", stats, url: "https://augengine.com/detective/?case=deadair" });
    expect(t).toMatch(/^Midnight Casebook, Dead Air: case closed\./);
    expect(t.replace("https://augengine.com/detective/?case=deadair", "")).not.toMatch(/AugEngine/i);
    expect(t).toContain("2 hints");
    expect(shareText({ title: "X", verdict: "wrong", stats: { ...stats, hintsUsed: 0 }, url: "u" })).toContain("no hints");
  });

  it("inside the iPhone app links to the public web build, not capacitor://", () => {
    expect(shareUrl("wrenfield", { protocol: "capacitor:", origin: "capacitor://localhost" }, "/", true)).toBe(`${PUBLIC_GAME_URL}?case=wrenfield`);
    expect(shareUrl("deadair", { protocol: "http:", origin: "http://localhost" }, "/", true)).toBe(`${PUBLIC_GAME_URL}?case=deadair`);
  });

  it("in a browser links to the page itself, under its base path", () => {
    expect(shareUrl("deadair", { protocol: "https:", origin: "https://augengine.com" }, "/detective/", false)).toBe("https://augengine.com/detective/?case=deadair");
    expect(shareUrl("wrenfield", { protocol: "http:", origin: "http://localhost:5193" }, "/", false)).toBe("http://localhost:5193/?case=wrenfield");
    expect(shareUrl("x", { protocol: "file:", origin: "null" }, "/", false)).toBe(`${PUBLIC_GAME_URL}?case=x`);
  });
});

describe("prefs", () => {
  it("default to scripted dialogue until the player consents", () => {
    expect(DEFAULT_PREFS.voicedConsent).toBe("unknown");
    expect(coercePrefs(null)).toEqual(DEFAULT_PREFS);
  });
  it("survive junk", () => {
    expect(coercePrefs({ sound: "yes", volume: 9, textScale: 7, voicedConsent: "maybe", onboarded: true })).toEqual({ ...DEFAULT_PREFS, volume: 1, onboarded: true });
    expect(coercePrefs({ textScale: 1.3, voicedConsent: "yes", highContrast: true })).toMatchObject({ textScale: 1.3, voicedConsent: "yes", highContrast: true });
  });
});
