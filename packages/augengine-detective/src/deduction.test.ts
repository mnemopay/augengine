import { describe, expect, it } from "vitest";
import {
  CASES,
  HINT_COOLDOWN_MS,
  WRENFIELD,
  act,
  blankMemory,
  boardBlanks,
  boardWords,
  caseStats,
  earnedWords,
  fillSentence,
  hintStatus,
  newGame,
  publicView,
  recordAccusation,
  recordGaveUp,
  topicChips,
  type Action,
  type CaseDef,
  type GameState,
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

function examineAll(c: CaseDef, s = newGame(c.id)): GameState {
  for (const room of c.rooms) {
    s = run(s, [{ type: "move", room: room.id }]);
    for (const o of c.objects.filter((x) => x.room === room.id)) {
      s = run(s, [{ type: "examine", objectId: o.id }]);
      for (const d of o.details ?? []) s = run(s, [{ type: "inspect", objectId: o.id, detail: d.id }]);
    }
  }
  return run(s, [{ type: "move", room: c.interviewRoom }]);
}

/** Ask every suspect every chip once, by tapping the chip (no typing). */
function askAllChips(c: CaseDef, s: GameState): GameState {
  for (const sid of c.suspectOrder) for (const chip of topicChips(s, sid)) s = run(s, [{ type: "ask", suspect: sid, text: chip.label, topic: chip.topic }]);
  return s;
}

/** The correct board, built from the case data. */
function rightAnswers(c: CaseDef): Record<string, string> {
  return Object.fromEntries(boardBlanks(c).map((b) => [b.id, b.answers[0]!]));
}

/** A board with exactly the given links wrong (using earned decoys of the same kind). */
function answersWithWrong(c: CaseDef, s: GameState, wrongLinks: string[]): Record<string, string> {
  const earned = earnedWords(s);
  const out = rightAnswers(c);
  const done = new Set<string>();
  for (const b of boardBlanks(c)) {
    if (!wrongLinks.includes(b.link) || done.has(b.link)) continue; // one wrong blank per link is enough
    const decoy = earned.find((w) => w.kind === b.kind && !b.answers.includes(w.id));
    if (!decoy) throw new Error(`no decoy for ${b.id}`);
    out[b.id] = decoy.id;
    done.add(b.link);
  }
  return out;
}

describe.each(CASES.map((c) => [c.id, c] as const))("case %s: deduction board", (_id, c) => {
  it("board data is consistent with the case truth", () => {
    const words = new Map(boardWords(c).map((w) => [w.id, w]));
    const known = new Set([...Object.keys(c.evidence), ...c.objects.map((o) => o.id), ...c.objects.flatMap((o) => (o.details ?? []).map((d) => `${o.id}#${d.id}`))]);
    for (const w of c.board.words) {
      expect(w.from.length, `${w.id} must be earned`).toBeGreaterThan(0);
      for (const src of w.from) expect(known.has(src), `${w.id} from ${src}`).toBe(true);
    }
    expect(new Set(c.board.sentences.map((s) => s.link))).toEqual(new Set(["suspect", "method", "motive"]));
    for (const s of c.board.sentences) {
      const placeholders = [...s.template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(placeholders).toEqual(s.blanks.map((b) => b.id));
      for (const b of s.blanks) {
        expect(b.answers.length).toBeGreaterThan(0);
        for (const a of b.answers) expect(words.get(a)?.kind, `${b.id} answer ${a}`).toBe(b.kind);
        // Every blank has at least one wrong word of its kind, so nothing is a gimme.
        expect(boardWords(c).filter((w) => w.kind === b.kind && !b.answers.includes(w.id)).length, `${b.id} decoys`).toBeGreaterThanOrEqual(2);
      }
    }
    const who = boardBlanks(c).find((b) => b.link === "suspect")!;
    expect(who.answers).toEqual([`p:${c.truth.killer}`]);
    // The how/why answers are earned from evidence that supports that link.
    for (const link of ["method", "motive"] as const)
      for (const b of boardBlanks(c).filter((x) => x.link === link))
        for (const a of b.answers)
          expect(
            words.get(a)!.from.some((src) => c.evidence[src]?.supports.includes(link) || c.objects.some((o) => o.id === src.split("#")[0] && o.clue && c.evidence[o.clue]?.supports.includes(link))),
            `${a} backs ${link}`,
          ).toBe(true);
  });

  it("starts with only the suspects' names in the word bank", () => {
    expect(earnedWords(newGame(c.id)).map((w) => w.kind)).toEqual(["person", "person", "person", "person"]);
  });

  it("is solvable with chips, Show and the board only — no typing", () => {
    let s = askAllChips(c, examineAll(c));
    // Break the killer's alibi the way the hint ladder says: present what cracks it.
    const lie = c.suspects[c.truth.killer]!.lies.find((l) => l.topic === "alibi")!;
    const set = lie.crackWhen.find((st) => st.every((e) => s.notebook.includes(e)))!;
    expect(set, "alibi crack set reachable by chips").toBeDefined();
    for (const e of set) s = run(s, [{ type: "present", suspect: c.truth.killer, evidence: e }]);
    expect(s.cracked[c.truth.killer]).toContain("alibi");
    const r = act(s, { type: "solve", answers: rightAnswers(c) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.accusation?.verdict).toBe("solved");
    expect(r.accusation?.linksCorrect).toBe(3);
    expect(r.accusation?.final).toBe(true);
    expect(r.accusation?.explanation).toEqual(c.truth.explanation);
    expect(r.state.accusation?.verdict).toBe("solved");
    expect(publicView(r.state).truth?.killer).toBe(c.truth.killer);
    expect(act(r.state, { type: "move", room: c.rooms[1]!.id }).ok).toBe(false);
  });

  it("every accepted answer word is reachable in a full playthrough", () => {
    const s = askAllChips(c, examineAll(c));
    const earned = new Set(earnedWords(s).map((w) => w.id));
    for (const b of boardBlanks(c)) expect(b.answers.some((a) => earned.has(a)), b.id).toBe(true);
  });

  it("a wrong board reports X of 3 and spoils nothing; the third miss closes the case without the answer", () => {
    const s0 = askAllChips(c, examineAll(c));
    const first = act(s0, { type: "solve", answers: answersWithWrong(c, s0, ["method"]) });
    expect(first.ok && first.accusation).toMatchObject({ linksCorrect: 2, final: false, attempt: 1, attemptsLeft: 2, explanation: [] });
    expect(first.ok && first.accusation?.headline).toMatch(/2 of 3/);
    expect(first.ok && first.accusation?.headline).not.toContain(c.suspects[c.truth.killer]!.name);
    expect(first.state.accusation).toBeNull();
    expect("truth" in publicView(first.state)).toBe(false);
    // Still playable after a miss.
    let s = run(first.state, [{ type: "move", room: c.rooms[1]!.id }, { type: "move", room: c.interviewRoom }]);
    const second = act(s, { type: "solve", answers: answersWithWrong(c, s, ["suspect", "motive"]) });
    expect(second.ok && second.accusation).toMatchObject({ linksCorrect: 1, attemptsLeft: 1, final: false });
    s = second.state;
    const third = act(s, { type: "solve", answers: answersWithWrong(c, s, ["suspect", "method", "motive"]) });
    expect(third.ok && third.accusation).toMatchObject({ linksCorrect: 0, final: true, attemptsLeft: 0, explanation: [], revealed: false });
    expect(third.ok && third.accusation?.headline).toMatch(/0 of 3/);
    s = third.state;
    expect(s.accusation?.final).toBe(true);
    expect("truth" in publicView(s)).toBe(false);
    expect(act(s, { type: "solve", answers: rightAnswers(c) }).ok).toBe(false);
    // Only an explicit give-up shows the solution.
    const gave = act(s, { type: "reveal" });
    expect(gave.ok && gave.state.accusation?.explanation).toEqual(c.truth.explanation);
    expect(gave.ok && publicView(gave.state).truth?.killer).toBe(c.truth.killer);
    expect(act(gave.state, { type: "reveal" }).ok).toBe(false);
    expect(caseStats(gave.state).accusations).toBe(3);
  });

  it("a right board on a later try still solves the case", () => {
    const s0 = askAllChips(c, examineAll(c));
    const miss = run(s0, [{ type: "solve", answers: answersWithWrong(c, s0, ["motive"]) }]);
    const r = act(miss, { type: "solve", answers: rightAnswers(c) });
    expect(r.ok && r.accusation).toMatchObject({ verdict: "solved", attempt: 2, final: true });
  });

  it("the board refuses unearned words, wrong kinds and empty blanks", () => {
    const fresh = newGame(c.id);
    const unearned = act(fresh, { type: "solve", answers: rightAnswers(c) });
    expect(!unearned.ok && unearned.error).toMatch(/haven't found/);
    const s = examineAll(c);
    const answers = rightAnswers(c);
    const missing = { ...answers };
    delete missing.motive;
    expect(!act(s, { type: "solve", answers: missing }).ok).toBe(true);
    const wrongKind = { ...answers, who: answers.means! };
    const r = act(s, { type: "solve", answers: wrongKind });
    expect(!r.ok && r.error).toMatch(/doesn't fit/);
    expect(!act(s, { type: "solve", answers: { ...answers, who: "p:nobody" } }).ok).toBe(true);
  });

  it("fills sentences for display", () => {
    expect(fillSentence(c, 0, {})).toContain("____");
    expect(fillSentence(c, 0, { who: `p:${c.truth.killer}` })).toContain(c.suspects[c.truth.killer]!.name);
  });

  it("clue and notebook text describe what is seen, not what it means", () => {
    const conclusions = /\b(was poisoned|is poisoned|poisoned tea|electrocuted|murder(?:ed|er)?|the killer|doctored|rewired|from the missing lead|anyone could)\b/i;
    for (const ev of Object.values(c.evidence)) {
      expect(ev.text, ev.id).not.toMatch(conclusions);
      expect(ev.name, ev.id).not.toMatch(conclusions);
    }
    for (const o of c.objects) expect(o.text, o.id).not.toMatch(/\bthe tea was poisoned\b/i);
  });
});

describe("Wrenfield: the glove no longer names its owner", () => {
  it("has no monogram anywhere in the clue texts", () => {
    const texts = [...WRENFIELD.objects.map((o) => o.text), ...Object.values(WRENFIELD.evidence).map((e) => e.text)];
    for (const t of texts) expect(t).not.toMatch(/D\.P\.|monogram/);
  });
  it("ownership is established by breaking Desmond, not by reading the glove", () => {
    let s = examineAll(WRENFIELD);
    s = run(s, [{ type: "ask", suspect: "teodor", text: "About Desmond", topic: "suspect:desmond" }]);
    const shown = act(s, { type: "present", suspect: "desmond", evidence: "C_GLOVE" });
    expect(shown.ok && shown.message).not.toMatch(/my glove/i);
    const crack = act(shown.state, { type: "present", suspect: "desmond", evidence: "T_TEODOR_SAW_DESMOND" });
    expect(crack.ok && crack.message).toMatch(/It's mine/);
  });
});

describe("hints", () => {
  it("climb nudge → direction → near-answer within a stage, with a cooldown", () => {
    let s = newGame("wrenfield");
    const t0 = 1_000_000;
    expect(hintStatus(s, t0)).toMatchObject({ stage: "search", tier: 1, waitMs: 0, used: 0 });
    const h1 = act(s, { type: "hint", at: t0 });
    expect(h1.ok && h1.hint).toMatchObject({ stage: "search", tier: 1 });
    s = h1.state;
    const tooSoon = act(s, { type: "hint", at: t0 + 1000 });
    expect(!tooSoon.ok && tooSoon.error).toMatch(/Next hint in 29 s/);
    const h2 = act(s, { type: "hint", at: t0 + HINT_COOLDOWN_MS });
    expect(h2.ok && h2.hint?.tier).toBe(2);
    const h3 = act(h2.state, { type: "hint", at: t0 + 2 * HINT_COOLDOWN_MS });
    expect(h3.ok && h3.hint?.tier).toBe(3);
    expect(h3.ok && h3.message).toMatch(/herb cabinet/);
    const h4 = act(h3.state, { type: "hint", at: t0 + 3 * HINT_COOLDOWN_MS });
    expect(h4.ok && h4.hint?.tier).toBe(3);
    expect(caseStats(h4.state).hintsUsed).toBe(4);
    expect(publicView(h4.state).hintsUsed).toBe(4);
  });

  it.each(CASES.map((c) => [c.id, c] as const))("%s: the ladder moves on as the player progresses", (_id, c) => {
    let s = examineAll(c);
    expect(hintStatus(s, 0).stage).toBe("witness");
    s = askAllChips(c, s);
    expect(hintStatus(s, 0).stage).toBe("crack");
    const lie = c.suspects[c.truth.killer]!.lies.find((l) => l.topic === "alibi")!;
    for (const e of lie.crackWhen.find((st) => st.every((x) => s.notebook.includes(x)))!) s = run(s, [{ type: "present", suspect: c.truth.killer, evidence: e }]);
    expect(hintStatus(s, 0)).toMatchObject({ stage: "board", tier: 1 });
    // The first tier of every stage never names the killer.
    for (const st of c.hints) expect(st.tiers[0]).not.toContain(c.suspects[c.truth.killer]!.name.split(" ")[0]!);
  });

  it("older saves without hints or attempts still work", () => {
    const old = examineAll(WRENFIELD) as Partial<GameState>;
    delete old.hints;
    delete old.attempts;
    const h = act(old as GameState, { type: "hint", at: 5 });
    expect(h.ok).toBe(true);
    const a = act(old as GameState, { type: "accuse", suspect: "mara", method: "poison_tea", motive: "credit", evidence: ["C_FLASK"] });
    expect(a.ok && a.accusation?.attempt).toBe(1);
  });
});

describe("question chips", () => {
  it("offer the standing questions and the other suspects, never the one being asked", () => {
    const chips = topicChips(newGame("wrenfield"), "mara");
    expect(chips.slice(0, 4).map((c) => c.topic)).toEqual(["alibi", "time", "victim", "motive"]);
    expect(chips.map((c) => c.topic)).toEqual(expect.arrayContaining(["suspect:desmond", "suspect:ines", "suspect:teodor"]));
    expect(chips.map((c) => c.topic)).not.toContain("suspect:mara");
    expect(chips.find((c) => c.topic === "victim")?.label).toBe("About the Professor");
  });

  it("add a room once something there has been examined, and mark what was asked", () => {
    let s = newGame("wrenfield");
    expect(topicChips(s, "teodor").some((c) => c.topic === "room:kitchen")).toBe(false);
    s = run(s, [{ type: "move", room: "kitchen" }, { type: "examine", objectId: "kitchen.kettle" }, { type: "move", room: "parlour" }]);
    const kitchen = topicChips(s, "teodor").find((c) => c.topic === "room:kitchen")!;
    expect(kitchen).toMatchObject({ label: "Kitchen?", asked: false });
    const r = act(s, { type: "ask", suspect: "teodor", text: kitchen.label, topic: kitchen.topic });
    expect(r.ok && r.utterance?.revealed).toEqual(["T_TEODOR_SAW_DESMOND"]);
    expect(r.ok && topicChips(r.state, "teodor").find((c) => c.topic === "room:kitchen")?.asked).toBe(true);
  });

  it("an ask with a topic that isn't offered is refused; free text still works", () => {
    const s = newGame("wrenfield");
    expect(act(s, { type: "ask", suspect: "teodor", text: "x", topic: "room:kitchen" }).ok).toBe(false);
    expect(act(s, { type: "ask", suspect: "teodor", text: "x", topic: "clue:C_GLOVE" }).ok).toBe(false);
    const free = act(s, { type: "ask", suspect: "teodor", text: "Did you see anyone near the kitchen?" });
    expect(free.ok && free.utterance?.topic).toBe("room:kitchen");
  });
});

describe("memory and the open case", () => {
  it("only a closing accusation counts as a failed case; giving up counts once", () => {
    const s = examineAll(WRENFIELD);
    const miss = act(s, { type: "accuse", suspect: "mara", method: "poison_tea", motive: "credit", evidence: ["C_FLASK"] });
    if (!miss.ok) throw new Error(miss.error);
    let m = recordAccusation(blankMemory("p"), miss.accusation!);
    expect(m.cases).toEqual({ solved: 0, failed: 0 });
    expect(m.suspects.mara!.accusedThem).toBe(1);
    expect(m.best).toBeNull();
    m = recordGaveUp(m);
    expect(m.cases.failed).toBe(1);
    expect(m.best).toBe("wrong");
  });
});
