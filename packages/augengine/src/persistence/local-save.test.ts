import { describe, expect, it } from "vitest";
import { LocalSave, memoryStore, type StringStore } from "./local-save.js";

interface Save { v: 1; cleared: string[]; best: number | null }
const fresh = (): Save => ({ v: 1, cleared: [], best: null });
const sanitize = (raw: unknown): Save => {
  const out = fresh();
  if (typeof raw !== "object" || raw === null) return out;
  const r = raw as Record<string, unknown>;
  if (Array.isArray(r.cleared)) out.cleared = r.cleared.filter((x): x is string => typeof x === "string");
  if (typeof r.best === "number" && Number.isFinite(r.best)) out.best = r.best;
  return out;
};

describe("LocalSave (device progress)", () => {
  it("round-trips, updates and clears", () => {
    const store = memoryStore();
    const s = new LocalSave<Save>({ key: "g:save", fresh, sanitize, store });
    expect(s.load()).toEqual(fresh());
    s.update((d) => { d.cleared.push("m1"); d.best = 12.5; });
    expect(new LocalSave<Save>({ key: "g:save", fresh, sanitize, store }).load()).toEqual({ v: 1, cleared: ["m1"], best: 12.5 });
    s.clear();
    expect(s.load()).toEqual(fresh());
  });

  it("garbage, half-valid and throwing storage never throw", () => {
    const store = memoryStore();
    const s = new LocalSave<Save>({ key: "k", fresh, sanitize, store });
    store.setItem("k", "{not json");
    expect(s.load()).toEqual(fresh());
    store.setItem("k", JSON.stringify({ cleared: ["m1", 3, null], best: "x" }));
    expect(s.load()).toEqual({ v: 1, cleared: ["m1"], best: null });
    const broken: StringStore = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); }, removeItem: () => { throw new Error("denied"); } };
    const b = new LocalSave<Save>({ key: "k", fresh, sanitize, store: broken });
    expect(b.load()).toEqual(fresh());
    expect(b.save(fresh())).toBe(false);
    expect(() => b.clear()).not.toThrow();
    const none = new LocalSave<Save>({ key: "k", fresh, sanitize, store: null });
    expect(none.persistent).toBe(false);
    expect(none.save(fresh())).toBe(false);
    const bad = new LocalSave<Save>({ key: "k", fresh, sanitize: () => { throw new Error("bug"); }, store });
    expect(bad.load()).toEqual(fresh());
  });
});
