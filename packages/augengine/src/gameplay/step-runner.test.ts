import { describe, expect, it } from "vitest";
import { StepRunner } from "./step-runner.js";

type Ev = { kind: string };
const e = (kind: string): Ev => ({ kind });

describe("StepRunner (tutorial / drill sequencer)", () => {
  const mk = (log: string[] = []) =>
    new StepRunner<Ev>(
      [
        { id: "a", prompt: "Do A three times", count: 3, match: (x) => x.kind === "a", enter: () => log.push("enter:a"), exit: (h) => log.push("exit:a:" + h) },
        { id: "b", prompt: "Do B", match: (x) => x.kind === "b", successHold: 0.5, enter: () => log.push("enter:b"), exit: (h) => log.push("exit:b:" + h) },
        { id: "c", prompt: "Do C", match: (x) => x.kind === "c", enter: () => log.push("enter:c") },
      ],
      { onDone: (sk) => log.push("done:" + sk) },
    );

  it("counts matching events, holds the success beat, then moves on; ignores input during the beat", () => {
    const log: string[] = [];
    const r = mk(log);
    expect(r.current?.id).toBe("a");
    r.feed(e("b"));
    expect(r.progress).toEqual({ have: 0, need: 3 });
    r.feed(e("a"));
    r.feed(e("a"));
    expect(r.status).toBe("running");
    r.feed(e("a"));
    expect(r.status).toBe("success");
    r.feed(e("b")); // during the beat: not counted toward b
    r.update(0.5);
    expect(r.current?.id).toBe("a");
    r.update(0.5);
    expect(r.current?.id).toBe("b");
    expect(r.progress).toEqual({ have: 0, need: 1 });
    r.feed(e("b"));
    r.update(0.6);
    r.feed(e("c"));
    r.update(1);
    expect(r.finished).toBe(true);
    expect(r.status).toBe("done");
    expect(r.current).toBeNull();
    expect(log).toEqual(["enter:a", "exit:a:success", "enter:b", "exit:b:success", "enter:c", "done:false"]);
  });

  it("skips a step or everything; records what was skipped", () => {
    const log: string[] = [];
    const r = mk(log);
    r.skipStep();
    expect(r.current?.id).toBe("b");
    r.skipAll();
    expect(r.status).toBe("skipped");
    expect(r.skippedSteps).toEqual([0, 1, 2]);
    expect(log).toEqual(["enter:a", "exit:a:skipped", "enter:b", "exit:b:skipped", "done:true"]);
    r.feed(e("c"));
    r.skipAll();
    expect(log.filter((x) => x.startsWith("done"))).toHaveLength(1);
  });

  it("rejects bad scripts", () => {
    expect(() => new StepRunner<Ev>([])).toThrow();
    expect(() => new StepRunner<Ev>([{ id: "x", prompt: "", match: () => true }, { id: "x", prompt: "", match: () => true }])).toThrow(/duplicate/);
    expect(() => new StepRunner<Ev>([{ id: "x", prompt: "", count: 0, match: () => true }])).toThrow(/count/);
  });
});
