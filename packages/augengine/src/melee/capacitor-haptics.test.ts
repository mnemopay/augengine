import { afterEach, describe, expect, it } from "vitest";
import { Haptics, capacitorHapticsBackend, detectHapticsBackend, type CapacitorHapticsPlugin } from "./haptics.js";

describe("Capacitor haptics backend", () => {
  afterEach(() => { delete (globalThis as { Capacitor?: unknown }).Capacitor; });

  it("maps the engine's styles onto the plugin's enums and never throws", async () => {
    const log: string[] = [];
    const plugin: CapacitorHapticsPlugin = {
      impact: async (o) => { log.push(`impact:${o.style}`); },
      notification: async (o) => { log.push(`note:${o.type}`); },
      selectionChanged: async () => { log.push("sel"); },
      selectionStart: async () => { log.push("selStart"); },
    };
    const h = new Haptics(capacitorHapticsBackend(plugin), 0, () => 0);
    h.impact("light"); h.impact("medium"); h.impact("heavy");
    h.notify("success"); h.notify("warning"); h.notify("error");
    h.selection();
    h.selection();
    await Promise.resolve();
    // selectionStart once (iOS needs it before selectionChanged does anything), then every tick.
    expect(log).toEqual(["impact:LIGHT", "impact:MEDIUM", "impact:HEAVY", "note:SUCCESS", "note:WARNING", "note:ERROR", "selStart", "sel", "sel"]);

    const rejecting: CapacitorHapticsPlugin = { impact: () => Promise.reject(new Error("not implemented")), notification: () => { throw new Error("no bridge"); } };
    const b = capacitorHapticsBackend(rejecting);
    expect(() => { b.impact("heavy"); b.notify("error"); b.selection(); }).not.toThrow();
    await new Promise((r) => setTimeout(r, 0)); // an unhandled rejection would fail the run
  });

  it("detect() prefers a registered Capacitor plugin", async () => {
    const log: string[] = [];
    (globalThis as { Capacitor?: unknown }).Capacitor = { Plugins: { Haptics: { impact: async (o: { style: string }) => { log.push(o.style); }, notification: async () => {} } } };
    detectHapticsBackend()!.impact("medium");
    await Promise.resolve();
    expect(log).toEqual(["MEDIUM"]);
  });
});
