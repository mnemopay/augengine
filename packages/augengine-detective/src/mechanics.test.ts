/**
 * Rules-engine mechanics, checked combination by combination: every
 * objection (statement × evidence), credibility loss and regain at the edges,
 * statements heard after a lie broke, repeated accusations, and where board
 * words come from.
 */
import { describe, expect, it } from "vitest";
import {
  CASES,
  MAX_CREDIBILITY,
  REPEAT_ACCUSATION,
  WRENFIELD,
  act,
  boardBlanks,
  credibilityOf,
  newGame,
  topicChips,
  type Action,
  type CaseDef,
  type EvidenceId,
  type GameState,
  type Topic,
} from "./index.js";

function run(state: GameState, actions: Action[]): GameState {
  let s = state;
  for (const a of actions) {
    const r = act(s, a);
    if (!r.ok) throw new Error(`${JSON.stringify(a)} failed: ${r.error}`);
    s = r.state;
  }
  return s;
}

function searchAll(c: CaseDef, s = newGame(c.id)): GameState {
  for (const room of c.rooms) {
    s = run(s, [{ type: "move", room: room.id }]);
    for (const o of c.objects.filter((x) => x.room === room.id)) {
      s = run(s, [{ type: "examine", objectId: o.id }]);
      for (const d of o.details ?? []) s = run(s, [{ type: "inspect", objectId: o.id, detail: d.id }]);
    }
  }
  return run(s, [{ type: "move", room: c.interviewRoom }]);
}

/** Everything found: every clue, close look and testimony (chips only). */
function everything(c: CaseDef): GameState {
  let s = searchAll(c);
  for (const sid of c.suspectOrder) for (const ch of topicChips(s, sid)) s = run(s, [{ type: "ask", suspect: sid, text: ch.label, topic: ch.topic }]);
  return s;
}

/** Hear what a suspect says on a topic without breaking anything (chip if offered, else free text naming the clue). */
function hear(c: CaseDef, s: GameState, sid: string, topic: Topic): GameState | null {
  if (topicChips(s, sid).some((ch) => ch.topic === topic)) return run(s, [{ type: "ask", suspect: sid, text: "chip", topic }]);
  if (topic.startsWith("clue:")) {
    const ev = c.evidence[topic.slice(5)]!;
    for (const k of ev.keywords) {
      const r = act(s, { type: "ask", suspect: sid, text: `Tell me about the ${k}.` });
      if (r.ok && r.utterance?.topic === topic) return r.state;
    }
  }
  return null;
}

describe.each(CASES.map((c) => [c.id, c] as const))("mechanics: %s", (_id, c) => {
  it("every objection, statement × evidence: hits exactly the listed contradictions, breaks exactly when a crack set is complete", () => {
    const base = everything(c);
    let pairs = 0;
    let hits = 0;
    let breaks = 0;
    for (const sid of c.suspectOrder) {
      const sus = c.suspects[sid]!;
      const topics = new Set<Topic>([...(Object.keys(sus.answers) as Topic[]), ...sus.lies.map((l) => l.topic)]);
      for (const topic of topics) {
        if (topic === "greeting") continue;
        const s = hear(c, base, sid, topic);
        if (!s) continue;
        const st = s.statements?.find((x) => x.suspect === sid && x.topic === topic);
        if (!st || st.broken) continue;
        const lie = sus.lies.find((l) => l.topic === topic);
        for (const e of s.notebook) {
          const r = act(s, { type: "contradict", suspect: sid, topic, evidence: e });
          expect(r.ok, `${sid} ${topic} ${e}`).toBe(true);
          if (!r.ok) continue;
          pairs++;
          const shown = new Set([...(s.presented[sid] ?? []), e]);
          const wantHit = !!lie && lie.contradictions.includes(e);
          const wantBreak = wantHit && lie!.crackWhen.some((set) => set.every((x) => shown.has(x)));
          expect(r.objection!.hit, `${sid} ${topic} vs ${e} hit`).toBe(wantHit);
          expect(r.objection!.broke, `${sid} ${topic} vs ${e} broke`).toBe(wantBreak);
          expect(r.objection!.credibility).toBe(wantHit ? credibilityOf(s) : credibilityOf(s) - 1);
          // A hit counts as showing the evidence, so it can complete other lies' crack sets too (Ebun's ledger).
          const wantCracked = wantHit
            ? sus.lies.filter((l) => !(s.cracked[sid] ?? []).includes(l.topic) && l.crackWhen.some((set) => set.every((x) => shown.has(x)))).map((l) => l.topic)
            : [];
          expect(r.utterance!.cracked, `${sid} ${topic} vs ${e} cracked`).toEqual(wantCracked);
          // A hit that breaks nothing yet: the suspect holds to the lie, word for word.
          if (wantHit && wantCracked.length === 0) expect(r.utterance!.gist).toBe(lie!.lie);
          if (wantBreak) expect(r.utterance!.gist).toContain(lie!.crackLine);
          hits += Number(wantHit);
          breaks += Number(wantBreak);
        }
      }
    }
    // eslint-disable-next-line no-console
    console.log(`[mechanics ${c.id}] ${pairs} statement × evidence objections checked (${hits} hits, ${breaks} breaks)`);
    expect(pairs).toBeGreaterThan(200);
    expect(breaks).toBeGreaterThan(0);
  });

  it("two-piece lies: each piece alone lands but holds, any complete pair breaks it, by objection or by Show", () => {
    for (const sid of c.suspectOrder)
      for (const lie of c.suspects[sid]!.lies.filter((l) => l.crackWhen.every((set) => set.length > 1))) {
        for (const set of lie.crackWhen) {
          let s = hear(c, everything(c), sid, lie.topic);
          if (!s) {
            // Only reachable by Show: show the first piece (it holds), then the second breaks it.
            s = run(everything(c), [{ type: "present", suspect: sid, evidence: set[0]! }]);
            expect(s.cracked[sid]).not.toContain(lie.topic);
            s = run(s, [{ type: "present", suspect: sid, evidence: set[1]! }]);
            expect(s.cracked[sid]).toContain(lie.topic);
            continue;
          }
          const first = act(s, { type: "contradict", suspect: sid, topic: lie.topic, evidence: set[0]! });
          expect(first.ok && first.objection).toMatchObject({ hit: true, broke: false, credibility: MAX_CREDIBILITY });
          const second = first.ok ? act(first.state, { type: "contradict", suspect: sid, topic: lie.topic, evidence: set[1]! }) : first;
          expect(second.ok && second.objection).toMatchObject({ hit: true, broke: true, credibility: MAX_CREDIBILITY });
        }
      }
  });

  it("a lie heard only after it broke is on record as broken (no free miss against the truth)", () => {
    for (const sid of c.suspectOrder)
      for (const lie of c.suspects[sid]!.lies) {
        if (!topicChips(everything(c), sid).some((ch) => ch.topic === lie.topic)) continue;
        // Break it by Show first, before the player ever asks about it.
        let s = searchAll(c);
        for (const sid2 of c.suspectOrder) for (const ch of topicChips(s, sid2)) if (!(sid2 === sid && ch.topic === lie.topic)) s = run(s, [{ type: "ask", suspect: sid2, text: ch.label, topic: ch.topic }]);
        const set = lie.crackWhen.find((x) => x.every((e) => s.notebook.includes(e)))!;
        for (const e of set) s = run(s, [{ type: "present", suspect: sid, evidence: e }]);
        expect(s.cracked[sid]).toContain(lie.topic);
        s = run(s, [{ type: "ask", suspect: sid, text: "again", topic: lie.topic }]);
        const st = s.statements!.find((x) => x.suspect === sid && x.topic === lie.topic)!;
        expect(st.text).toBe(lie.truth);
        expect(st.broken, `${sid} ${lie.topic}`).toBe(true);
        const r = act(s, { type: "contradict", suspect: sid, topic: lie.topic, evidence: s.notebook[0]! });
        expect(r.ok).toBe(false);
        expect(credibilityOf(s)).toBe(MAX_CREDIBILITY);
      }
  });
});

describe("credibility", () => {
  const c = WRENFIELD;
  /** Desmond's honest answer about Teodor, objected to with something that doesn't contradict it. */
  function setup(): GameState {
    let s = run(newGame(c.id), [{ type: "move", room: "kitchen" }, { type: "examine", objectId: "kitchen.kettle" }, { type: "move", room: "dome" }, { type: "examine", objectId: "dome.flask" }]);
    s = run(s, [{ type: "move", room: "parlour" }, { type: "ask", suspect: "desmond", text: "Lisk?", topic: "suspect:teodor" }]);
    return s;
  }
  const miss: Action = { type: "contradict", suspect: "desmond", topic: "suspect:teodor", evidence: "C_FLASK" };

  it("each miss costs one, never below zero; at zero objections are refused and cost nothing", () => {
    let s = setup();
    expect(credibilityOf(s)).toBe(3);
    for (const want of [2, 1, 0]) {
      const r = act(s, miss);
      expect(r.ok && r.objection).toMatchObject({ hit: false, credibility: want });
      s = (r as { state: GameState }).state;
    }
    const refused = act(s, miss);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/won't hear another objection/);
    expect(refused.state).toBe(s);
    expect(s.credibility).toBe(0);
  });

  it("a new clue or testimony earns one back; finding the same thing again, or anything at full credibility, earns nothing", () => {
    let s = setup();
    s = run(s, [miss, miss, miss]);
    expect(credibilityOf(s)).toBe(0);
    // Re-examining a clue already found: nothing.
    s = run(s, [{ type: "move", room: "dome" }, { type: "examine", objectId: "dome.flask" }]);
    expect(credibilityOf(s)).toBe(0);
    // A close look is not a find.
    s = run(s, [{ type: "inspect", objectId: "dome.flask", detail: "residue" }]);
    expect(credibilityOf(s)).toBe(0);
    // An object with no clue: nothing.
    s = run(s, [{ type: "examine", objectId: "dome.telescope" }]);
    expect(credibilityOf(s)).toBe(0);
    // A new clue: one back.
    s = run(s, [{ type: "examine", objectId: "dome.log" }]);
    expect(credibilityOf(s)).toBe(1);
    // New testimony: one back; hearing it again: nothing.
    s = run(s, [{ type: "move", room: "parlour" }, { type: "ask", suspect: "mara", text: "Where were you?", topic: "alibi" }]);
    expect(credibilityOf(s)).toBe(2);
    s = run(s, [{ type: "ask", suspect: "mara", text: "Where were you?", topic: "alibi" }]);
    expect(credibilityOf(s)).toBe(2);
    s = run(s, [{ type: "ask", suspect: "teodor", text: "Where were you?", topic: "alibi" }]);
    expect(credibilityOf(s)).toBe(3);
    // Capped at the maximum.
    s = run(s, [{ type: "ask", suspect: "mara", text: "Time?", topic: "time" }, { type: "move", room: "library" }, { type: "examine", objectId: "library.coat" }]);
    expect(credibilityOf(s)).toBe(MAX_CREDIBILITY);
    expect(s.credibility).toBe(MAX_CREDIBILITY);
  });

  it("at zero with everything found, the refusal points to Show and the board instead of a dead end", () => {
    let s = everything(c);
    s = run(s, [{ type: "ask", suspect: "desmond", text: "Lisk?", topic: "suspect:teodor" }]);
    s = { ...s, credibility: 0 };
    expect(Object.keys(c.evidence).every((e) => s.notebook.includes(e))).toBe(true);
    const r = act(s, miss);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Show them the evidence instead/);
    // And Show still works.
    expect(act(s, { type: "present", suspect: "desmond", evidence: "C_GLOVE" }).ok).toBe(true);
  });

  it("tampered credibility values are clamped and never break the rules", () => {
    for (const bad of [-5, 99, Number.NaN, Number.POSITIVE_INFINITY, 1.5, "2" as unknown as number, undefined]) {
      const s = { ...setup(), credibility: bad };
      const cred = credibilityOf(s);
      expect(cred).toBeGreaterThanOrEqual(0);
      expect(cred).toBeLessThanOrEqual(MAX_CREDIBILITY);
      const r = act(s, miss);
      if (r.ok) {
        expect(r.objection!.credibility).toBeGreaterThanOrEqual(0);
        expect(r.state.credibility).toBeGreaterThanOrEqual(0);
        expect(r.state.credibility).toBeLessThanOrEqual(MAX_CREDIBILITY);
      } else expect(cred).toBe(0);
    }
  });
});

describe("accusations", () => {
  it("the same board twice in a row is refused and costs no accusation; a changed board is a new try", () => {
    const c = WRENFIELD;
    const s = everything(c);
    const right = Object.fromEntries(boardBlanks(c).map((b) => [b.id, b.answers[0]!]));
    const wrong = { ...right, who: "p:mara" };
    const first = act(s, { type: "solve", answers: wrong });
    expect(first.ok && first.accusation).toMatchObject({ attempt: 1, final: false });
    const again = act((first as { state: GameState }).state, { type: "solve", answers: { ...wrong } });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toBe(REPEAT_ACCUSATION);
    expect(again.state.attempts).toHaveLength(1);
    const changed = act((first as { state: GameState }).state, { type: "solve", answers: { ...wrong, who: "p:ines" } });
    expect(changed.ok && changed.accusation).toMatchObject({ attempt: 2 });
    const fixed = act((first as { state: GameState }).state, { type: "solve", answers: right });
    expect(fixed.ok && fixed.accusation).toMatchObject({ verdict: "solved", attempt: 2 });
  });

  it("the agents' accuse form refuses an identical repeat too", () => {
    const c = WRENFIELD;
    const s = everything(c);
    const a: Action = { type: "accuse", suspect: "teodor", method: "poison_tea", motive: "stolen_research", evidence: ["C_LETTER", "C_FLASK"] };
    const first = act(s, a);
    expect(first.ok).toBe(true);
    const again = act((first as { state: GameState }).state, { ...a, evidence: ["C_FLASK", "C_LETTER"] } as Action);
    expect(again.ok).toBe(false);
    const other = act((first as { state: GameState }).state, { ...a, motive: "credit" } as Action);
    expect(other.ok).toBe(true);
  });
});

describe.each(CASES.map((c) => [c.id, c] as const))("board words: %s", (_id, c) => {
  it("come only from close looks or testimony, never from a bare examine", () => {
    const objectIds = new Set(c.objects.map((o) => o.id));
    for (const w of c.board.words)
      for (const src of w.from) {
        expect(objectIds.has(src), `${w.id} from object ${src}`).toBe(false);
        expect(src.startsWith("C_"), `${w.id} from clue ${src}`).toBe(false);
        expect(src.includes("#") || src.startsWith("T_"), `${w.id} from ${src}`).toBe(true);
      }
  });

  it("a close look adds its note once, however often it is tapped", () => {
    let s = searchAll(c);
    const o = c.objects.find((x) => (x.details?.length ?? 0) > 1)!;
    const before = s.inspected!.length;
    for (let i = 0; i < 5; i++) s = run(s, [{ type: "inspect", objectId: o.id, detail: o.details![0]!.id }]);
    expect(s.inspected!.length).toBe(before);
    expect(s.log.filter((l) => l.kind === "inspect" && l.text.includes(o.details![0]!.note))).toHaveLength(1);
  });
});

describe("evidence ids in topics", () => {
  it("every clue topic a liar can be asked about names real evidence", () => {
    for (const c of CASES)
      for (const sid of c.suspectOrder)
        for (const l of c.suspects[sid]!.lies) if (l.topic.startsWith("clue:")) expect(c.evidence[l.topic.slice(5) as EvidenceId], `${sid} ${l.topic}`).toBeDefined();
  });
});
