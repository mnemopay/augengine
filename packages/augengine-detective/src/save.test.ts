/**
 * Save / load: a game survives a reload at every stage, older save shapes
 * migrate, and tampered or broken saves load safely (repaired, or not at all).
 */
import { describe, expect, it } from "vitest";
import {
  CASES,
  DEAD_AIR,
  MAX_CREDIBILITY,
  SAVED_LOG_LINES,
  WRENFIELD,
  act,
  boardBlanks,
  newGame,
  restoreGame,
  topicChips,
  type Action,
  type CaseDef,
  type GameState,
} from "./index.js";

/** What the browser stores (memory-store.ts saveProgress). */
const saved = (s: GameState) => JSON.parse(JSON.stringify({ ...s, log: s.log.slice(-SAVED_LOG_LINES) })) as unknown;

/** A full playthrough as a list of actions: search, close looks, every chip, Show, an objection, a wrong board, a hint. */
function playthrough(c: CaseDef): Action[] {
  const out: Action[] = [];
  let s = newGame(c.id);
  const push = (a: Action) => {
    const r = act(s, a);
    if (r.ok) {
      s = r.state;
      out.push(a);
    }
  };
  for (const room of c.rooms) {
    push({ type: "move", room: room.id });
    for (const o of c.objects.filter((x) => x.room === room.id)) {
      push({ type: "examine", objectId: o.id });
      for (const d of o.details ?? []) push({ type: "inspect", objectId: o.id, detail: d.id });
    }
  }
  push({ type: "move", room: c.interviewRoom });
  push({ type: "hint", at: 1 });
  for (const sid of c.suspectOrder) for (const ch of topicChips(s, sid)) push({ type: "ask", suspect: sid, text: ch.label, topic: ch.topic });
  const killer = c.truth.killer;
  const alibi = c.suspects[killer]!.lies.find((l) => l.topic === "alibi")!;
  push({ type: "contradict", suspect: killer, topic: "alibi", evidence: alibi.crackWhen[0]![0]! });
  push({ type: "contradict", suspect: c.suspectOrder.find((x) => x !== killer)!, topic: "alibi", evidence: s.notebook[0]! });
  for (const e of alibi.crackWhen[0]!) push({ type: "present", suspect: killer, evidence: e });
  const right = Object.fromEntries(boardBlanks(c).map((b) => [b.id, b.answers[0]!]));
  push({ type: "solve", answers: { ...right, who: `p:${c.suspectOrder.find((x) => x !== killer)}` } });
  push({ type: "hint", at: 100_000 });
  push({ type: "solve", answers: right });
  return out;
}

describe.each(CASES.map((c) => [c.id, c] as const))("save/load: %s", (_id, c) => {
  it("progress survives a reload after every single action, and the reloaded game plays on identically", () => {
    const actions = playthrough(c);
    expect(actions.length).toBeGreaterThan(40);
    let s = newGame(c.id);
    for (let i = 0; i < actions.length; i++) {
      const r = act(s, actions[i]!);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      s = r.state;
      const back = restoreGame(saved(s), c.id);
      if (s.accusation) {
        // A closed case is not resumed.
        expect(back).toBeNull();
        expect(i).toBe(actions.length - 1);
        continue;
      }
      expect(back, `reload after action ${i}`).not.toBeNull();
      expect(back).toEqual({ ...s, log: s.log.slice(-SAVED_LOG_LINES) });
      // The reloaded game takes the next action exactly as the live one does.
      if (i + 1 < actions.length) {
        const live = act(s, actions[i + 1]!);
        const resumed = act(back!, actions[i + 1]!);
        expect(resumed.ok).toBe(live.ok);
        if (live.ok && resumed.ok) expect({ ...resumed.state, log: [] }).toEqual({ ...live.state, log: [] });
      }
    }
  });

  it("an old save (before close looks, statements, credibility, hints, several accusations and case ids) migrates and plays", () => {
    const old = {
      turn: 7,
      room: c.interviewRoom,
      examined: [c.objects[0]!.id],
      notebook: c.objects[0]!.clue ? [c.objects[0]!.clue] : [],
      presented: Object.fromEntries(c.suspectOrder.map((id) => [id, []])),
      cracked: Object.fromEntries(c.suspectOrder.map((id) => [id, []])),
      asked: Object.fromEntries(c.suspectOrder.map((id) => [id, ["greeting"]])),
      accusation: null,
      log: [{ turn: 1, kind: "move", text: "You go somewhere." }],
    };
    const s = restoreGame(old, c.id);
    expect(s).not.toBeNull();
    expect(s!.caseId).toBe(c.id);
    expect(s!.turn).toBe(7);
    expect(s!.inspected).toEqual([]);
    expect(s!.statements).toEqual([]);
    expect(s!.credibility).toBe(MAX_CREDIBILITY);
    expect(s!.hints).toEqual([]);
    expect(s!.attempts).toEqual([]);
    expect(s!.notebook).toEqual(old.notebook);
    const r = act(s!, { type: "ask", suspect: c.suspectOrder[0]!, text: "Where were you?", topic: "alibi" });
    expect(r.ok).toBe(true);
  });

  it("junk, the wrong case, and finished cases load as nothing", () => {
    const other = CASES.find((x) => x.id !== c.id)!;
    for (const junk of [null, undefined, 0, "", "{}", [], [newGame(c.id)], true]) expect(restoreGame(junk, c.id)).toBeNull();
    expect(restoreGame(newGame(other.id), c.id)).toBeNull();
    expect(restoreGame(newGame(c.id), "no-such-case")).toBeNull();
    expect(restoreGame({ ...newGame(c.id), accusation: { verdict: "solved" } }, c.id)).toBeNull();
    // An empty object is not junk: it is the start of the case.
    expect(restoreGame({}, c.id)).toEqual(newGame(c.id));
  });

  it("tampering is repaired: unknown ids dropped, duplicates removed, numbers clamped, impossible states undone", () => {
    const s = newGame(c.id);
    const clueObj = c.objects.find((o) => o.clue)!;
    const sid = c.suspectOrder[0]!;
    const liar = c.suspectOrder.find((x) => c.suspects[x]!.lies.length > 0)!;
    const lie = c.suspects[liar]!.lies[0]!;
    const t = restoreGame(
      {
        ...s,
        turn: -40,
        room: "the moon",
        examined: [clueObj.id, clueObj.id, "nope", 7],
        notebook: [clueObj.clue, clueObj.clue, "C_FAKE", "T_FAKE", ...Object.keys(c.evidence).filter((e) => e.startsWith("C_") && e !== clueObj.clue).slice(0, 1)],
        inspected: [`${clueObj.id}#${clueObj.details![0]!.id}`, "x#y", `${c.objects.find((o) => o !== clueObj)!.id}#whatever`],
        presented: { [sid]: [clueObj.clue, "C_FAKE"], intruder: ["C_FAKE"] },
        cracked: { [liar]: [lie.topic, lie.topic, "alibi-that-is-not-a-lie"] },
        asked: { [sid]: ["alibi", "<script>", 5] },
        statements: [
          { suspect: liar, topic: lie.topic, text: lie.lie, turn: 3, broken: false },
          { suspect: liar, topic: lie.topic, text: "duplicate", turn: 4, broken: false },
          { suspect: "ghost", topic: "alibi", text: "boo", turn: 1, broken: false },
          { suspect: sid, topic: "not-a-topic", text: "x", turn: 1, broken: false },
          "junk",
        ],
        credibility: 9001,
        hints: [{ stage: "search", tier: 7, at: 5 }, { stage: "nope", tier: 1, at: 1 }, "x"],
        attempts: [{ verdict: "wrong", suspect: sid, linksCorrect: 1 }, { verdict: "wrong", suspect: sid }, { verdict: "wrong", suspect: sid }, { verdict: "bogus" }],
        log: "not a log",
      },
      c.id,
    )!;
    expect(t).not.toBeNull();
    expect(t.turn).toBe(0);
    expect(t.room).toBe(c.interviewRoom);
    expect(t.examined).toEqual([clueObj.id]);
    // The other clue was never examined, so it can't be in the notebook.
    expect(t.notebook).toEqual([clueObj.clue]);
    expect(t.inspected).toEqual([`${clueObj.id}#${clueObj.details![0]!.id}`]);
    expect(t.presented[sid]).toEqual([clueObj.clue]);
    expect(Object.keys(t.presented)).toEqual(c.suspectOrder);
    expect(t.cracked[liar]).toEqual([lie.topic]);
    expect(t.asked[sid]).toEqual(["alibi"]);
    expect(t.statements).toHaveLength(1);
    // Its lie is cracked, so the statement is broken whatever the save said.
    expect(t.statements![0]!.broken).toBe(true);
    expect(t.credibility).toBe(MAX_CREDIBILITY);
    expect(t.hints).toEqual([{ stage: "search", tier: 3, at: 5 }]);
    // Never as many open accusations as the case allows (that would have closed it).
    expect(t.attempts!.length).toBe(2);
    expect(t.attempts!.map((a) => a.attempt)).toEqual([1, 2]);
    expect(t.log).toEqual([]);
    // And it plays: the one accusation left closes the case.
    const right = Object.fromEntries(boardBlanks(c).map((b) => [b.id, b.answers[0]!]));
    const r = act(t, { type: "solve", answers: right });
    expect(r.ok).toBe(false); // the board words aren't earned in this state
    expect(act(t, { type: "move", room: c.rooms[1]!.id }).ok).toBe(true);
  });

  it("2000 random corruptions of a mid-game save never throw, and whatever loads can be played", () => {
    let base = newGame(c.id);
    for (const a of playthrough(c).slice(0, 60)) {
      const r = act(base, a);
      if (r.ok) base = r.state;
    }
    const json = saved(base) as Record<string, unknown>;
    const fields = Object.keys(json);
    const junk = [null, undefined, -1, 1e9, Number.NaN, "", "x", [], [null], {}, { a: 1 }, true, [1, "C_FAKE"], "<img src=x onerror=alert(1)>"];
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    let loaded = 0;
    for (let i = 0; i < 2000; i++) {
      const copy = structuredClone(json) as Record<string, unknown>;
      for (let k = 0; k < 1 + rnd(3); k++) {
        const f = fields[rnd(fields.length)]!;
        const v = copy[f];
        if (Array.isArray(v) && v.length && rnd(2)) v[rnd(v.length)] = junk[rnd(junk.length)];
        else if (v && typeof v === "object" && !Array.isArray(v) && rnd(2)) {
          const keys = Object.keys(v as object);
          if (keys.length) (v as Record<string, unknown>)[keys[rnd(keys.length)]!] = junk[rnd(junk.length)];
        } else copy[f] = junk[rnd(junk.length)];
      }
      let s: GameState | null = null;
      expect(() => (s = restoreGame(copy, c.id))).not.toThrow();
      if (!s) continue;
      loaded++;
      const g = s as GameState;
      expect(g.caseId).toBe(c.id);
      expect(Number.isInteger(g.credibility) && g.credibility! >= 0 && g.credibility! <= MAX_CREDIBILITY).toBe(true);
      for (const a of [
        { type: "move", room: c.interviewRoom },
        { type: "ask", suspect: c.suspectOrder[1]!, text: "Where were you?", topic: "alibi" },
        { type: "hint", at: 1e12 },
        ...(g.notebook.length ? [{ type: "present", suspect: c.suspectOrder[2]!, evidence: g.notebook[0]! }] : []),
      ] as Action[]) {
        expect(() => act(g, a)).not.toThrow();
      }
    }
    expect(loaded).toBeGreaterThan(1000);
  });
});

describe("cases keep separate saves", () => {
  it("a Wrenfield save never loads as Dead Air, and vice versa", () => {
    expect(restoreGame(newGame(WRENFIELD.id), DEAD_AIR.id)).toBeNull();
    expect(restoreGame(newGame(DEAD_AIR.id), WRENFIELD.id)).toBeNull();
    // A save without a case id belongs to the case it was stored under; ids from another case are dropped.
    const s = restoreGame({ ...newGame(WRENFIELD.id), caseId: undefined, notebook: ["C_LEDGER"], examined: ["office.ledger"] }, DEAD_AIR.id)!;
    expect(s.caseId).toBe(DEAD_AIR.id);
    expect(s.notebook).toEqual(["C_LEDGER"]);
    expect(restoreGame({ ...newGame(WRENFIELD.id), caseId: undefined, notebook: ["C_LEDGER"] }, WRENFIELD.id)!.notebook).toEqual([]);
  });
});
