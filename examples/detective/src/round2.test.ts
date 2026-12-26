import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASES, act, newGame, type GameState } from "@mnemopay/augengine-detective";
import { ART_H, ART_W, clueArt, clueSvg } from "./clue-art.js";
import { BannerQueue, autoSheet, layoutMode, nextSheet, notebookIsPill, overlaps, portraitBudget, sheetHeights, snapSheet } from "./layout.js";
import { presentReady, topicLabel } from "./notebook-ui.js";
import { CASE_PRODUCTS, Entitlements, OWNED_KEY, PRICE_PLACEHOLDER, webStubBackend, type PurchaseBackend } from "./purchases-core.js";
import { REVIEW_KEY, maybeAskForReview, shouldAskForReview, type KV } from "./review.js";

function memKV(init: Record<string, string> = {}): KV & { data: Record<string, string> } {
  const data = { ...init };
  return { data, get: (k) => data[k] ?? null, set: (k, v) => void (data[k] = v) };
}

describe("layout tiers", () => {
  it("phones, the iPhone Duo's two displays in both orientations, tablets and desktops each get a layout", () => {
    expect(layoutMode(390, 844)).toBe("portrait");
    expect(layoutMode(375, 667)).toBe("portrait");
    expect(layoutMode(466, 678)).toBe("portrait"); // Duo outer, upright
    expect(layoutMode(844, 390)).toBe("landscape");
    expect(layoutMode(678, 466)).toBe("landscape"); // Duo outer, sideways
    expect(layoutMode(669, 951)).toBe("split"); // Duo inner, upright
    expect(layoutMode(951, 669)).toBe("landscape"); // Duo inner, flat
    expect(layoutMode(1024, 768)).toBe("landscape");
    expect(layoutMode(820, 1180)).toBe("split");
    expect(layoutMode(1440, 900)).toBe("desktop");
    expect(layoutMode(1280, 720)).toBe("desktop");
  });

  it("only the phone layouts show the notebook as a pill", () => {
    expect(notebookIsPill("portrait")).toBe(true);
    expect(notebookIsPill("landscape")).toBe(true);
    expect(notebookIsPill("split")).toBe(false);
    expect(notebookIsPill("desktop")).toBe(false);
  });

  it("the sheet snaps to the nearest height and a tap steps through them", () => {
    const h = sheetHeights(844, 600);
    expect(h).toEqual({ peek: 132, half: 388, full: 600 });
    expect(snapSheet(100, h)).toBe("peek");
    expect(snapSheet(400, h)).toBe("half");
    expect(snapSheet(560, h)).toBe("full");
    expect(nextSheet("peek")).toBe("half");
    expect(nextSheet("half")).toBe("full");
    expect(nextSheet("full")).toBe("peek");
    // Never taller than the space it has.
    expect(sheetHeights(667, 200).half).toBe(200);
  });

  it("the sheet steps down when the notebook opens and fills the moment otherwise", () => {
    expect(autoSheet({ notebookOpen: true, questioning: true, inInterviewRoom: true })).toBe("peek");
    expect(autoSheet({ notebookOpen: false, questioning: true, inInterviewRoom: true })).toBe("half");
    expect(autoSheet({ notebookOpen: false, questioning: false, inInterviewRoom: true })).toBe("half");
    expect(autoSheet({ notebookOpen: false, questioning: false, inInterviewRoom: false })).toBe("peek");
  });

  it("the portrait budget stacks header, notebook, banners and sheet without overlap", () => {
    for (const [H, header, nbBottom, banner, sheetH] of [
      [844, 60, 60, 0, 300],
      [844, 60, 60, 58, 300],
      [667, 60, 420, 74, 132],
      [678, 60, 60, 90, 280],
    ] as const) {
      const b = portraitBudget({ viewportH: H, headerBottom: header, notebookBottom: nbBottom, bannerH: banner, sheetH });
      const bannerBox = { top: b.bannerTop, bottom: b.bannerTop + banner, left: 8, right: 300 };
      const sheetBox = { top: H - Math.min(sheetH, b.sheetMax), bottom: H, left: 0, right: 390 };
      const headerBox = { top: 8, bottom: Math.max(header, nbBottom), left: 8, right: 300 };
      if (banner) expect(overlaps(bannerBox, sheetBox), `${H}/${banner}`).toBe(false);
      expect(overlaps(headerBox, sheetBox)).toBe(false);
      expect(b.bannerTop).toBeGreaterThan(Math.max(header, nbBottom));
      // An open notebook (sheet at peek) leaves room for the banner lane and the sheet.
      expect(header + 6 + b.notebookMax + (banner ? banner + 6 : 0) + sheetH).toBeLessThanOrEqual(H);
    }
  });

  it("overlap needs real shared area", () => {
    const a = { top: 0, bottom: 10, left: 0, right: 10 };
    expect(overlaps(a, { top: 10, bottom: 20, left: 0, right: 10 })).toBe(false);
    expect(overlaps(a, { top: 5, bottom: 20, left: 5, right: 20 })).toBe(true);
  });
});

describe("banner queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows one message at a time, drops duplicates and stale ones, and lets a breaking moment jump the line", () => {
    const seen: (string | null)[] = [];
    const q = new BannerQueue((b) => seen.push(b?.text ?? null));
    q.show("a", 1000);
    q.show("a", 1000);
    q.show("b", 1000);
    q.show("c", 1000);
    q.show("d", 1000); // b is now stale and dropped (two may wait)
    expect(q.current?.text).toBe("a");
    expect(q.pending.map((p) => p.text)).toEqual(["c", "d"]);
    q.show("CRACK", 2000, "crack");
    expect(q.current?.text).toBe("CRACK");
    vi.advanceTimersByTime(2000);
    expect(q.current?.text).toBe("c");
    vi.advanceTimersByTime(2000);
    vi.advanceTimersByTime(2000);
    expect(q.current).toBeNull();
    expect(seen).toEqual(["a", "CRACK", "c", "d", null]);
    q.show("x");
    q.clear();
    expect(q.current).toBeNull();
  });
});

describe("clue art", () => {
  it("every object in both cases has a drawing with a spot for each detail, inside the picture", () => {
    for (const c of CASES)
      for (const o of c.objects) {
        const art = clueArt(o.id);
        expect(art, `${c.id} ${o.id}`).not.toBeNull();
        for (const d of o.details ?? []) {
          const at = art!.spots[d.id];
          expect(at, `${o.id}#${d.id}`).toBeDefined();
          expect(at![0]).toBeGreaterThanOrEqual(4);
          expect(at![0]).toBeLessThanOrEqual(ART_W - 4);
          expect(at![1]).toBeGreaterThanOrEqual(4);
          expect(at![1]).toBeLessThanOrEqual(ART_H - 4);
        }
        // Two spots on one card are far enough apart to tap (44 px targets on a ~340 px wide card).
        const pts = Object.values(art!.spots);
        for (let i = 0; i < pts.length; i++)
          for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i]![0] - pts[j]![0], pts[i]![1] - pts[j]![1]), o.id).toBeGreaterThan(14);
        const svg = clueSvg(o.id, o.name);
        expect(svg.startsWith("<svg")).toBe(true);
        expect(svg).not.toMatch(/<script|href=|url\(http/i);
      }
  });
});

describe("present against a statement (notebook)", () => {
  it("needs a statement, evidence, the interview room and credibility", () => {
    const c = CASES[0]!;
    let s: GameState = newGame(c.id);
    const r = act(s, { type: "ask", suspect: "desmond", text: "Where were you?", topic: "alibi" });
    if (!r.ok) throw new Error(r.error);
    s = r.state;
    expect(presentReady({ statement: null, evidence: null }, s, c.interviewRoom).ok).toBe(false);
    expect(presentReady({ statement: { suspect: "desmond", topic: "alibi" }, evidence: null }, s, c.interviewRoom).why).toMatch(/evidence/);
    expect(presentReady({ statement: { suspect: "desmond", topic: "alibi" }, evidence: "C_GLOVE" }, s, c.interviewRoom).ok).toBe(true);
    expect(presentReady({ statement: { suspect: "desmond", topic: "alibi" }, evidence: "C_GLOVE" }, { ...s, room: "dome" }, c.interviewRoom).ok).toBe(false);
    expect(presentReady({ statement: { suspect: "desmond", topic: "alibi" }, evidence: "C_GLOVE" }, { ...s, credibility: 0 }, c.interviewRoom).ok).toBe(false);
    expect(topicLabel(c, "alibi")).toBe("Where they were");
    expect(topicLabel(c, "room:dome")).toBe("Observatory Dome");
    expect(topicLabel(c, "clue:C_GLOVE")).toBe("Shown: Stained glove");
  });
});

describe("ratings prompt", () => {
  it("only in the app, only after a solve the player earned, once per version", async () => {
    expect(shouldAskForReview({ native: false, verdict: "solved", revealed: false, version: "1.0", askedFor: null })).toBe(false);
    expect(shouldAskForReview({ native: true, verdict: "wrong", revealed: false, version: "1.0", askedFor: null })).toBe(false);
    expect(shouldAskForReview({ native: true, verdict: "weak", revealed: false, version: "1.0", askedFor: null })).toBe(false);
    expect(shouldAskForReview({ native: true, verdict: "solved", revealed: true, version: "1.0", askedFor: null })).toBe(false);
    const kv = memKV();
    const req = vi.fn(async () => undefined);
    expect(await maybeAskForReview({ native: true, verdict: "solved", revealed: false, version: "1.0" }, kv, req)).toBe(true);
    expect(await maybeAskForReview({ native: true, verdict: "solved", revealed: false, version: "1.0" }, kv, req)).toBe(false);
    expect(req).toHaveBeenCalledTimes(1);
    expect(kv.data[REVIEW_KEY]).toBe("1.0");
    // A new version may ask again; a failing plugin still counts as asked.
    const bad = vi.fn(async () => {
      throw new Error("no plugin");
    });
    expect(await maybeAskForReview({ native: true, verdict: "solved", revealed: false, version: "1.1" }, kv, bad)).toBe(true);
    expect(await maybeAskForReview({ native: true, verdict: "solved", revealed: false, version: "1.1" }, kv, bad)).toBe(false);
  });
});

describe("paid second case", () => {
  it("the first case is free; Dead Air needs its product; the web stub unlocks and remembers", async () => {
    expect(CASE_PRODUCTS.deadair).toBe("com.augengine.detective.case.deadair");
    expect(CASE_PRODUCTS.wrenfield).toBeUndefined();
    const kv = memKV();
    const e = new Entitlements(webStubBackend(kv), kv);
    expect(e.isUnlocked("wrenfield")).toBe(true);
    expect(e.isUnlocked("deadair")).toBe(false);
    expect(await e.priceLabel("deadair")).toBe(PRICE_PLACEHOLDER);
    expect(await e.priceLabel("wrenfield")).toBe("");
    expect(await e.unlock("deadair")).toBe("bought");
    expect(e.isUnlocked("deadair")).toBe(true);
    // A fresh start on the same device still has it.
    expect(new Entitlements(webStubBackend(kv), kv).isUnlocked("deadair")).toBe(true);
  });

  it("the store's answer wins; a cancelled or failed purchase unlocks nothing; restore reports what came back", async () => {
    const kv = memKV();
    let owned: string[] = [];
    let next: "bought" | "cancelled" | "failed" = "cancelled";
    const store: PurchaseBackend = {
      kind: "storekit",
      price: async () => "£2.49",
      buy: async (id) => {
        if (next === "bought") owned = [...owned, id];
        return next;
      },
      owned: async () => owned,
      restore: async () => owned,
    };
    const e = new Entitlements(store, kv);
    expect(await e.priceLabel("deadair")).toBe("£2.49");
    expect(await e.unlock("deadair")).toBe("cancelled");
    expect(e.isUnlocked("deadair")).toBe(false);
    next = "failed";
    expect(await e.unlock("deadair")).toBe("failed");
    expect(e.isUnlocked("deadair")).toBe(false);
    owned = ["com.augengine.detective.case.deadair"];
    expect(await e.restore()).toEqual(["deadair"]);
    expect(e.isUnlocked("deadair")).toBe(true);
    // Refunded: the next refresh from the store locks it again.
    owned = [];
    await e.refresh();
    expect(e.isUnlocked("deadair")).toBe(false);
    expect(JSON.parse(kv.data[OWNED_KEY]!)).toEqual([]);
    // Offline: the cache stands.
    owned = ["com.augengine.detective.case.deadair"];
    await e.refresh();
    const offline = new Entitlements({ ...store, owned: async () => Promise.reject(new Error("offline")) }, kv);
    await offline.refresh();
    expect(offline.isUnlocked("deadair")).toBe(true);
  });
});
