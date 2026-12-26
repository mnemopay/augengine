import { describe, expect, it } from "vitest";
import {
  CASES,
  DEAD_AIR,
  MAX_CREDIBILITY,
  WRENFIELD,
  act,
  checkPayload,
  credibilityOf,
  earnedWords,
  newGame,
  publicView,
  topicChips,
  type Action,
  type ActResult,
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

function ok(r: ActResult): Extract<ActResult, { ok: true }> {
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** Examine every object and look closely at every detail. */
function searchAll(c: CaseDef, s = newGame(c.id), inspect = true): GameState {
  for (const room of c.rooms) {
    s = run(s, [{ type: "move", room: room.id }]);
    for (const o of c.objects.filter((x) => x.room === room.id)) {
      s = run(s, [{ type: "examine", objectId: o.id }]);
      if (inspect) for (const d of o.details ?? []) s = run(s, [{ type: "inspect", objectId: o.id, detail: d.id }]);
    }
  }
  return run(s, [{ type: "move", room: c.interviewRoom }]);
}

function askAllChips(c: CaseDef, s: GameState): GameState {
  for (const sid of c.suspectOrder) for (const chip of topicChips(s, sid)) s = run(s, [{ type: "ask", suspect: sid, text: chip.label, topic: chip.topic }]);
  return s;
}

/** The server must accept every line an objection makes a suspect say. */
function serverAccepts(c: CaseDef, r: Extract<ActResult, { ok: true }>): void {
  const u = r.utterance!;
  const p = checkPayload({ caseId: c.id, suspect: u.suspect, gist: u.gist, playerText: "Objection.", topic: u.topic, notebook: [] });
  expect(p.ok, `server rejects "${u.gist}"`).toBe(true);
}

describe.each(CASES.map((c) => [c.id, c] as const))("case %s: clue close-ups", (_id, c) => {
  it("every object has 1-3 details with observation-only notes", () => {
    const conclusions = /\b(was poisoned|is poisoned|poisoned tea|electrocuted|murder(?:ed|er)?|the killer|doctored|rewired|stole|guilty|proves?)\b/i;
    for (const o of c.objects) {
      const ds = o.details ?? [];
      expect(ds.length, o.id).toBeGreaterThanOrEqual(1);
      expect(ds.length, o.id).toBeLessThanOrEqual(3);
      expect(new Set(ds.map((d) => d.id)).size, `${o.id} detail ids unique`).toBe(ds.length);
      for (const d of ds) {
        expect(d.label.length, `${o.id}#${d.id} label`).toBeLessThanOrEqual(28);
        // Quoted writing on the object is what it says, not the detective's reading of it.
        expect(d.note.replace(/'[^']*'/g, ""), `${o.id}#${d.id}`).not.toMatch(conclusions);
      }
    }
  });

  it("every clue object's card earns at least one board word or adds a note; method and motive words come only from looking closely", () => {
    const keys = new Set(c.objects.flatMap((o) => (o.details ?? []).map((d) => `${o.id}#${d.id}`)));
    for (const w of c.board.words) for (const src of w.from) if (src.includes("#")) expect(keys.has(src), `${w.id} from ${src}`).toBe(true);
    // Examining alone (no close look) earns no means/vehicle word and only testimony-backed motives.
    const glance = searchAll(c, newGame(c.id), false);
    const glanceWords = earnedWords(glance).filter((w) => w.kind === "means" || w.kind === "vehicle");
    for (const w of glanceWords) expect(w.from.some((src) => src.startsWith("T_")), `${w.id} earned without a close look`).toBe(true);
    const full = searchAll(c);
    expect(earnedWords(full).length).toBeGreaterThan(earnedWords(glance).length);
  });

  it("inspect needs the object examined first, refuses unknown details, and is idempotent", () => {
    const o = c.objects.find((x) => x.clue && (x.details?.length ?? 0) > 0)!;
    let s = run(newGame(c.id), [{ type: "move", room: o.room }]);
    expect(act(s, { type: "inspect", objectId: o.id, detail: o.details![0]!.id }).ok).toBe(false);
    s = run(s, [{ type: "examine", objectId: o.id }]);
    expect(act(s, { type: "inspect", objectId: o.id, detail: "nope" }).ok).toBe(false);
    const first = ok(act(s, { type: "inspect", objectId: o.id, detail: o.details![0]!.id }));
    expect(first.detail?.fresh).toBe(true);
    expect(first.detail?.note).toBe(o.details![0]!.note);
    expect(first.state.inspected).toContain(`${o.id}#${o.details![0]!.id}`);
    const again = ok(act(first.state, { type: "inspect", objectId: o.id, detail: o.details![0]!.id }));
    expect(again.detail?.fresh).toBe(false);
    expect(again.detail?.words).toEqual([]);
    expect(again.state.inspected!.filter((k) => k === `${o.id}#${o.details![0]!.id}`)).toHaveLength(1);
    // The card can be looked at again later from another room (the notebook).
    const elsewhere = run(again.state, [{ type: "move", room: c.interviewRoom }]);
    expect(act(elsewhere, { type: "inspect", objectId: o.id, detail: o.details![0]!.id }).ok).toBe(true);
  });

  it("every lie names its contradictions, and some crack set is made only of them", () => {
    for (const sid of c.suspectOrder)
      for (const l of c.suspects[sid]!.lies) {
        expect(l.contradictions.length, `${sid} ${l.topic}`).toBeGreaterThan(0);
        for (const e of l.contradictions) expect(c.evidence[e], `${sid} ${l.topic} ${e}`).toBeDefined();
        expect(l.crackWhen.some((set) => set.every((e) => l.contradictions.includes(e))), `${sid} ${l.topic} breakable by objections`).toBe(true);
      }
  });

  it("every lie that can be heard before it breaks can be broken by objecting with its contradictions", () => {
    let tested = 0;
    for (const sid of c.suspectOrder)
      for (const l of c.suspects[sid]!.lies) {
        let s = askAllChips(c, searchAll(c));
        if (l.topic.startsWith("clue:")) {
          const ev = l.topic.slice(5) as EvidenceId;
          // Showing the clue itself breaks a one-item lie straight away: there is no statement to object to.
          if (l.crackWhen.some((set) => set.length === 1 && set[0] === ev)) continue;
          s = run(s, [{ type: "present", suspect: sid, evidence: ev }]);
        }
        const st = s.statements!.find((x) => x.suspect === sid && x.topic === l.topic);
        expect(st, `${sid} said something about ${l.topic}`).toBeDefined();
        expect(st!.broken).toBe(false);
        expect(st!.text).toBe(l.lie);
        const set = l.crackWhen.find((x) => x.every((e) => l.contradictions.includes(e) && s.notebook.includes(e)))!;
        expect(set, `${sid} ${l.topic} has a findable contradiction set`).toBeDefined();
        let last: Extract<ActResult, { ok: true }> | null = null;
        for (const e of set) {
          if ((s.cracked[sid] ?? []).includes(l.topic)) break;
          last = ok(act(s, { type: "contradict", suspect: sid, topic: l.topic, evidence: e }));
          expect(last.objection?.hit, `${sid} ${l.topic} vs ${e}`).toBe(true);
          serverAccepts(c, last);
          s = last.state;
        }
        expect(last?.objection?.broke, `${sid} ${l.topic} broke`).toBe(true);
        expect(s.cracked[sid]).toContain(l.topic);
        expect(s.statements!.find((x) => x.suspect === sid && x.topic === l.topic)!.broken).toBe(true);
        expect(credibilityOf(s)).toBe(MAX_CREDIBILITY);
        // A broken story can't be objected to again, and costs nothing to try.
        const again = act(s, { type: "contradict", suspect: sid, topic: l.topic, evidence: set[0]! });
        expect(again.ok).toBe(false);
        tested++;
      }
    expect(tested).toBeGreaterThanOrEqual(3);
  });
});

describe("objections: penalties and limits", () => {
  it("a wrong objection costs credibility, the suspect repeats the statement, and nothing cracks", () => {
    let s = askAllChips(WRENFIELD, searchAll(WRENFIELD));
    const miss = ok(act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_LETTER" }));
    expect(miss.objection).toEqual({ hit: false, broke: false, credibility: MAX_CREDIBILITY - 1 });
    expect(miss.utterance!.gist).toBe(WRENFIELD.suspects.desmond!.lies[0]!.lie);
    expect(miss.state.cracked.desmond).toEqual([]);
    expect(miss.state.presented.desmond).not.toContain("C_LETTER");
    serverAccepts(WRENFIELD, miss);
    s = miss.state;
  });

  it("objecting to a true statement is always a miss", () => {
    const s = askAllChips(WRENFIELD, searchAll(WRENFIELD));
    for (const e of s.notebook) {
      const r = ok(act(s, { type: "contradict", suspect: "mara", topic: "alibi", evidence: e }));
      expect(r.objection?.hit, e).toBe(false);
    }
  });

  it("one piece of a two-piece contradiction lands but holds; the second breaks it", () => {
    const s = askAllChips(DEAD_AIR, searchAll(DEAD_AIR));
    const first = ok(act(s, { type: "contradict", suspect: "ebun", topic: "alibi", evidence: "C_TAG" }));
    expect(first.objection).toEqual({ hit: true, broke: false, credibility: MAX_CREDIBILITY });
    expect(first.utterance!.cracked).toEqual([]);
    const second = ok(act(first.state, { type: "contradict", suspect: "ebun", topic: "alibi", evidence: "T_SAMMY_SAW_EBUN" }));
    expect(second.objection?.broke).toBe(true);
    // The same evidence breaks every story it completes (her alibi, the engineering room and the tag).
    expect(new Set(second.utterance!.cracked)).toEqual(new Set<Topic>(["alibi", "room:engineering", "clue:C_TAG"]));
    expect(second.state.statements!.filter((x) => x.suspect === "ebun" && x.broken).map((x) => x.topic)).toEqual(expect.arrayContaining(["alibi", "room:engineering"]));
  });

  it("at zero credibility objections are refused until something new is found", () => {
    // Hear Desmond's alibi with the glove still unfound.
    let s = run(newGame("wrenfield"), [{ type: "ask", suspect: "desmond", text: "Where were you?", topic: "alibi" }]);
    s = run(s, [{ type: "move", room: "dome" }, { type: "examine", objectId: "dome.desk" }, { type: "move", room: "parlour" }]);
    expect(credibilityOf(s)).toBe(MAX_CREDIBILITY);
    for (let i = 0; i < MAX_CREDIBILITY; i++) s = ok(act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_LETTER" })).state;
    expect(credibilityOf(s)).toBe(0);
    const refused = act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_LETTER" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/won't hear another objection/);
    expect(publicView(s).credibility).toBe(0);
    // A new clue earns one back.
    s = run(s, [{ type: "move", room: "conservatory" }, { type: "examine", objectId: "conservatory.planter" }, { type: "move", room: "parlour" }]);
    expect(credibilityOf(s)).toBe(1);
    expect(act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_GLOVE" }).ok).toBe(true);
  });

  it("refuses statements not heard, evidence not found, and objecting outside the interview room", () => {
    let s = searchAll(WRENFIELD);
    expect(act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_GLOVE" }).ok).toBe(false);
    s = run(s, [{ type: "ask", suspect: "desmond", text: "Where were you?", topic: "alibi" }]);
    expect(act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "T_TEODOR_SAW_DESMOND" }).ok).toBe(false);
    const away = run(s, [{ type: "move", room: "dome" }]);
    expect(act(away, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_GLOVE" }).ok).toBe(false);
    expect(act(s, { type: "contradict", suspect: "desmond", topic: "alibi", evidence: "C_GLOVE" }).ok).toBe(true);
  });

  it("greetings, shrugs and confusion are not statements; older saves without the new fields still play", () => {
    let s = run(newGame("wrenfield"), [
      { type: "ask", suspect: "mara", text: "Good evening", topic: "greeting" },
      { type: "ask", suspect: "mara", text: "blorp" },
    ]);
    expect(s.statements).toEqual([]);
    const old = { ...newGame("wrenfield") } as Partial<GameState>;
    delete old.inspected;
    delete old.statements;
    delete old.credibility;
    s = run(old as GameState, [{ type: "ask", suspect: "desmond", text: "Where were you?", topic: "alibi" }]);
    expect(s.statements).toHaveLength(1);
    expect(credibilityOf(s)).toBe(MAX_CREDIBILITY);
  });
});
