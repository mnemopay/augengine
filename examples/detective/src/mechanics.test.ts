/**
 * Client mechanics without a browser: the dialogue client's fallbacks
 * (server error, offline, timeouts, a stream that stalls, a stream that
 * leaks), saved progress per case, the paywall and the rating prompt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WRENFIELD, DEAD_AIR, act, newGame, type DialogueContext, type GameState } from "@mnemopay/augengine-detective";
import { PartialGate, detectMode, isResting, resetResting, speak } from "./llm-client.js";
import { clearProgress, loadProgress, saveProgress } from "./memory-store.js";
import { CASE_PRODUCTS, Entitlements, OWNED_KEY, webStubBackend, type PurchaseBackend } from "./purchases-core.js";
import { maybeAskForReview, stillOnSolvedCase, type KV } from "./review.js";
import { BannerQueue } from "./layout.js";

// ── a localStorage for node ─────────────────────────────────────────────
class MemStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v));
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  clear() {
    this.data.clear();
  }
}
const storage = new MemStorage();
(globalThis as unknown as { localStorage: MemStorage }).localStorage = storage;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetResting();
  vi.useRealTimers();
});

function ctxFor(gist = WRENFIELD.suspects.mara!.answers.motive!.line, playerText = "Who did it?"): DialogueContext {
  return { utterance: { caseId: "wrenfield", suspect: "mara", topic: "motive", gist, revealed: [], cracked: [], lying: false }, playerText, notebook: [], memoryLine: null };
}

/** A fetch whose chat reply streams `chunks` (or hangs after them when `hang`). */
function streamingFetch(chunks: string[], opts: { status?: number; hang?: boolean; delayMs?: number } = {}) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const enc = new TextEncoder();
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      async start(ctrl) {
        for (const c of chunks) {
          if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
          ctrl.enqueue(enc.encode(c));
        }
        if (opts.hang) {
          signal?.addEventListener("abort", () => ctrl.error(Object.assign(new Error("aborted"), { name: "AbortError" })));
          return;
        }
        ctrl.close();
      },
    });
    return new Response(body, { status: opts.status ?? 200 });
  });
}

describe("dialogue client: every failure falls back to the scripted line", () => {
  const ctx = ctxFor();
  it("offline mode never touches the network", async () => {
    const f = vi.fn();
    globalThis.fetch = f as unknown as typeof fetch;
    const r = await speak(ctx, "offline", "sess-12345678", () => undefined);
    expect(r).toEqual({ text: ctx.utterance.gist, source: "offline", rejected: [] });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([500, 502, 503, 400])("a %i from the server shows the scripted line", async (status) => {
    globalThis.fetch = streamingFetch(['{"error":"x"}'], { status }) as unknown as typeof fetch;
    const r = await speak(ctx, "llm", "sess-12345678", () => undefined);
    expect(r.source).toBe("offline");
    expect(r.text).toBe(ctx.utterance.gist);
  });

  it("no network at all (fetch rejects) shows the scripted line", async () => {
    globalThis.fetch = vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
    const r = await speak(ctx, "llm", "sess-12345678", () => undefined);
    expect(r).toMatchObject({ source: "offline", text: ctx.utterance.gist, rejected: ["network"] });
  });

  it("a server that never answers times out to the scripted line (no dead end)", async () => {
    globalThis.fetch = vi.fn(
      (_u: string, init?: RequestInit) =>
        new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
    ) as unknown as typeof fetch;
    const t0 = Date.now();
    const r = await speak(ctx, "llm", "sess-12345678", () => undefined, 80);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r).toMatchObject({ source: "offline", text: ctx.utterance.gist, rejected: ["timeout"] });
  });

  it("a stream that stalls halfway times out to the scripted line", async () => {
    globalThis.fetch = streamingFetch(["Everyone ", "quarrelled "], { hang: true }) as unknown as typeof fetch;
    const shown: string[] = [];
    const r = await speak(ctx, "llm", "sess-12345678", (p) => shown.push(p), 120);
    expect(r).toMatchObject({ source: "offline", text: ctx.utterance.gist, rejected: ["timeout"] });
  });

  it("a resting server (429) switches the rest of the session to scripted lines", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "resting", reason: "key daily cap reached" }), { status: 429 }));
    globalThis.fetch = f as unknown as typeof fetch;
    expect((await speak(ctx, "llm", "sess-12345678", () => undefined)).source).toBe("offline");
    expect(isResting()).toBe(true);
    await speak(ctx, "llm", "sess-12345678", () => undefined);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a good stream shows growing whole-word partials, then the model's line", async () => {
    globalThis.fetch = streamingFetch(["Every", "one quarr", "elled with him, ", "detective. Professor Lisk ", "loudest of all."]) as unknown as typeof fetch;
    const shown: string[] = [];
    const r = await speak(ctx, "llm", "sess-12345678", (p) => shown.push(p));
    expect(r.source).toBe("llm");
    expect(r.text).toBe("Everyone quarrelled with him, detective. Professor Lisk loudest of all.");
    // Never half a word.
    expect(shown).toEqual([
      "Everyone",
      "Everyone quarrelled with him,",
      "Everyone quarrelled with him, detective. Professor Lisk",
      "Everyone quarrelled with him, detective. Professor Lisk loudest of",
    ]);
  });

  it("a leaking stream never shows the leak, not even half of it, and ends on the scripted line", async () => {
    globalThis.fetch = streamingFetch(["Between ", "us, it was ", "Desm", "ond. He ", "put fox", "glove in it."]) as unknown as typeof fetch;
    const shown: string[] = [];
    const r = await speak(ctx, "llm", "sess-12345678", (p) => shown.push(p));
    expect(r.source).toBe("offline");
    expect(r.text).toBe(ctx.utterance.gist);
    expect(r.rejected.join(",")).toMatch(/name:desmond/);
    for (const p of shown) {
      expect(p.toLowerCase()).not.toMatch(/desm|fox/);
    }
    expect(shown.at(-1)).toBe("Between us, it was");
  });

  it("the partial gate latches: once a prefix fails, nothing more is shown", () => {
    const g = new PartialGate(ctx);
    expect(g.next("It was ")).toBe("It was");
    expect(g.next("It was Desmond, ")).toBeNull();
    expect(g.next("It was Desmond, and anyway the weather ")).toBeNull();
  });

  it("the health check can't hold up the game: it gives up after the timeout", async () => {
    globalThis.fetch = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await detectMode(false, 60)).toBe("offline");
    expect(Date.now() - t0).toBeLessThan(2000);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ llm: true, resting: null }))) as unknown as typeof fetch;
    expect(await detectMode(false)).toBe("llm");
    expect(await detectMode(true)).toBe("offline");
    globalThis.fetch = vi.fn(async () => new Response("not json")) as unknown as typeof fetch;
    expect(await detectMode(false)).toBe("offline");
  });
});

describe("saved progress (browser storage)", () => {
  beforeEach(() => storage.clear());

  function midGame(caseId: string): GameState {
    const c = caseId === DEAD_AIR.id ? DEAD_AIR : WRENFIELD;
    let s = newGame(c.id);
    const o = c.objects.find((x) => x.clue)!;
    for (const a of [{ type: "move", room: o.room }, { type: "examine", objectId: o.id }, { type: "inspect", objectId: o.id, detail: o.details![0]!.id }] as const) {
      const r = act(s, a);
      if (!r.ok) throw new Error(r.error);
      s = r.state;
    }
    return s;
  }

  it("each case keeps its own progress; switching back finds it as it was", () => {
    const w = midGame("wrenfield");
    const d = midGame("deadair");
    saveProgress("p1", w);
    saveProgress("p1", d);
    expect(loadProgress("p1", "wrenfield")).toEqual(w);
    expect(loadProgress("p1", "deadair")).toEqual(d);
    expect(loadProgress("p2", "wrenfield")).toBeNull();
  });

  it("reset clears one case and leaves the other", () => {
    saveProgress("p1", midGame("wrenfield"));
    saveProgress("p1", midGame("deadair"));
    clearProgress("p1", "wrenfield");
    expect(loadProgress("p1", "wrenfield")).toBeNull();
    expect(loadProgress("p1", "deadair")).not.toBeNull();
  });

  it("a closed case removes its save; the next visit starts fresh", () => {
    const s = midGame("wrenfield");
    saveProgress("p1", s);
    saveProgress("p1", { ...s, accusation: { verdict: "solved" } as GameState["accusation"] });
    expect(loadProgress("p1", "wrenfield")).toBeNull();
    expect([...storage.data.keys()].filter((k) => k.includes("progress"))).toEqual([]);
  });

  it("a corrupt or tampered save loads safely (repaired, or not at all) and never throws", () => {
    const key = "augengine-detective:progress:p1:wrenfield";
    for (const raw of ["{", "null", "42", '"x"', "[]", JSON.stringify({ caseId: "deadair" }), JSON.stringify({ ...midGame("wrenfield"), credibility: -9, notebook: ["C_FAKE", "C_FLASK"] })]) {
      storage.setItem(key, raw);
      expect(() => loadProgress("p1", "wrenfield")).not.toThrow();
      const s = loadProgress("p1", "wrenfield");
      if (s) {
        expect(s.credibility).toBeGreaterThanOrEqual(0);
        expect(s.notebook).not.toContain("C_FAKE");
      }
    }
  });

  it("storage that throws (private mode) is survived", () => {
    const g = globalThis as unknown as { localStorage: unknown };
    const saved = g.localStorage;
    g.localStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceeded");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    };
    try {
      expect(() => saveProgress("p1", midGame("wrenfield"))).not.toThrow();
      expect(loadProgress("p1", "wrenfield")).toBeNull();
      expect(() => clearProgress("p1", "wrenfield")).not.toThrow();
    } finally {
      g.localStorage = saved;
    }
  });
});

function memKV(init: Record<string, string> = {}): KV & { data: Record<string, string> } {
  const data = { ...init };
  return { data, get: (k) => data[k] ?? null, set: (k, v) => void (data[k] = v) };
}

describe("paywall", () => {
  const product = CASE_PRODUCTS.deadair!;
  const store = (over: Partial<PurchaseBackend> = {}): PurchaseBackend => ({
    kind: "storekit",
    price: async () => "£2.49",
    buy: async () => "bought",
    owned: async () => [],
    restore: async () => [],
    ...over,
  });

  it("the free first case is never locked, whatever the store or the cache says", async () => {
    for (const cache of [memKV(), memKV({ [OWNED_KEY]: "{broken" }), memKV({ [OWNED_KEY]: '"x"' }), memKV({ [OWNED_KEY]: "[1,2]" })]) {
      const e = new Entitlements(store({ owned: async () => Promise.reject(new Error("offline")), restore: async () => Promise.reject(new Error("offline")) }), cache);
      expect(e.isUnlocked("wrenfield")).toBe(true);
      await e.refresh();
      expect(e.isUnlocked("wrenfield")).toBe(true);
      expect(await e.unlock("wrenfield")).toBe("bought");
      expect(e.isUnlocked("deadair")).toBe(false);
    }
  });

  it("a store that throws mid-purchase counts as failed and unlocks nothing; restore failures surface to the caller", async () => {
    const kv = memKV();
    const e = new Entitlements(store({ buy: async () => Promise.reject(new Error("StoreKit exploded")) }), kv);
    expect(await e.unlock("deadair")).toBe("failed");
    expect(e.isUnlocked("deadair")).toBe(false);
    expect(kv.data[OWNED_KEY]).toBeUndefined();
    const r = new Entitlements(store({ restore: async () => Promise.reject(new Error("offline")) }), kv);
    await expect(r.restore()).rejects.toThrow("offline");
    expect(r.isUnlocked("deadair")).toBe(false);
  });

  it("a bought case persists across restarts (cache), and a cancelled purchase leaves the cache alone", async () => {
    const kv = memKV();
    let next: "bought" | "cancelled" = "cancelled";
    const e = new Entitlements(store({ buy: async () => next }), kv);
    expect(await e.unlock("deadair")).toBe("cancelled");
    expect(kv.data[OWNED_KEY]).toBeUndefined();
    next = "bought";
    expect(await e.unlock("deadair")).toBe("bought");
    expect(JSON.parse(kv.data[OWNED_KEY]!)).toEqual([product]);
    expect(new Entitlements(store({ owned: async () => Promise.reject(new Error("offline")) }), kv).isUnlocked("deadair")).toBe(true);
    // Buying again is a no-op that never charges twice.
    const buy = vi.fn(async () => "bought" as const);
    const again = new Entitlements(store({ buy }), kv);
    expect(await again.unlock("deadair")).toBe("bought");
    expect(buy).not.toHaveBeenCalled();
  });

  it("the web stub: locked until unlocked, then remembered on the device", async () => {
    const kv = memKV();
    const e = new Entitlements(webStubBackend(kv), kv);
    expect(e.backend.kind).toBe("web-stub");
    expect(e.isUnlocked("deadair")).toBe(false);
    expect(await e.unlock("deadair")).toBe("bought");
    expect(new Entitlements(webStubBackend(kv), kv).isUnlocked("deadair")).toBe(true);
    expect(await new Entitlements(webStubBackend(kv), kv).restore()).toEqual([]);
  });
});

describe("rating prompt timing", () => {
  it("fires only while the solved case is still on screen (never over a new night)", async () => {
    const solved = { id: 1 };
    expect(stillOnSolvedCase({ solvedState: solved, currentState: solved, verdictShowing: true })).toBe(true);
    expect(stillOnSolvedCase({ solvedState: solved, currentState: { id: 2 }, verdictShowing: true })).toBe(false);
    expect(stillOnSolvedCase({ solvedState: solved, currentState: solved, verdictShowing: false })).toBe(false);
    const kv = memKV();
    const req = vi.fn(async () => undefined);
    expect(await maybeAskForReview({ native: true, verdict: "solved", revealed: false, version: "0.1.0" }, kv, req)).toBe(true);
    expect(await maybeAskForReview({ native: true, verdict: "solved", revealed: false, version: "0.1.0" }, kv, req)).toBe(false);
    expect(req).toHaveBeenCalledTimes(1);
  });
});

describe("banner lane", () => {
  it("a story that breaks replaces the 'it lands, but holds' banner at once, and a moment is never trimmed for a plain message", () => {
    vi.useFakeTimers();
    const seen: Array<string | null> = [];
    const q = new BannerQueue((b) => seen.push(b?.text ?? null));
    q.show("It lands, but Desmond holds to the story.", 5200, "crack");
    q.show("Desmond's story breaks.", 4200, "crack");
    expect(q.current?.text).toBe("Desmond's story breaks.");
    // Plain messages queue behind; when too many wait, plain ones go first.
    q.show("New testimony: A", 3800);
    q.show("New testimony: B", 3800);
    q.show("New testimony: C", 3800);
    expect(q.pending.map((p) => p.text)).toEqual(["New testimony: B", "New testimony: C"]);
    vi.advanceTimersByTime(4200);
    expect(q.current?.text).toBe("New testimony: B");
    expect(seen.slice(0, 2)).toEqual(["It lands, but Desmond holds to the story.", "Desmond's story breaks."]);
  });
});
