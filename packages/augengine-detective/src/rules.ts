/**
 * Rule engine. Pure functions over plain data: the browser game, the MCP
 * server and the tests all drive the same `act()`.
 *
 * The rules decide every fact a suspect conveys (the "gist"). Dialogue layers
 * may only rephrase that gist; they never change state.
 *
 * A game state carries its case id; every function reads the case from it, so
 * one engine plays every registered case.
 */

import {
  detailKey,
  type CaseDef,
  type ClueId,
  type EvidenceId,
  type LiePolicy,
  type MethodId,
  type MotiveId,
  type RoomId,
  type Suspect,
  type SuspectId,
  type TestimonyId,
  type Topic,
} from "./case.js";
import { DEFAULT_CASE_ID, caseById } from "./cases.js";
import { boardBlanks, checkBoard, currentHintStage, earnedWords, hintStatus, maxAccusations, topicChips, type HintUse } from "./deduction.js";

/**
 * Objections the detective can get wrong before the authority stops listening.
 * A wrong objection costs one; each new clue or testimony found earns one back.
 */
export const MAX_CREDIBILITY = 3;

/** Wrenfield's suspects (kept for older callers; prefer `caseOf(state).suspectOrder`). */
export const SUSPECT_IDS: SuspectId[] = caseById(DEFAULT_CASE_ID).suspectOrder;

export interface LogEntry {
  turn: number;
  kind: "move" | "examine" | "inspect" | "ask" | "present" | "contradict" | "accuse" | "hint" | "system";
  text: string;
}

/**
 * Something a suspect told the detective that can be challenged: the latest
 * thing each suspect said on each topic. Nothing here says whether it is true.
 */
export interface Statement {
  suspect: SuspectId;
  topic: Topic;
  text: string;
  /** Turn it was (last) said. */
  turn: number;
  /** True once the story behind it broke. */
  broken: boolean;
}

export type Verdict = "solved" | "weak" | "wrong";

export interface AccusationResult {
  verdict: Verdict;
  suspect: SuspectId;
  method: MethodId;
  motive: MotiveId;
  evidence: EvidenceId[];
  /** Which links the evidence covered for the accused. */
  links: { suspect: boolean; method: boolean; motive: boolean };
  /** Which links match the truth. Never shown link by link to the player; only the count is. */
  correct: { suspect: boolean; method: boolean; motive: boolean };
  /** How many of the three links (who / how / why) are right. */
  linksCorrect: number;
  headline: string;
  /** The full solution: filled only for a solved case or after the player gives up. */
  explanation: string[];
  /** 1-based number of this accusation in the game. */
  attempt: number;
  /** Accusations still allowed after this one (0 once the case is closed). */
  attemptsLeft: number;
  /** True when this accusation closed the case (solved, or out of accusations). */
  final: boolean;
  /** True once the player asked to see the solution. */
  revealed: boolean;
  /** Board answers (blank id → word id) when made on the deduction board. */
  answers?: Record<string, string>;
}

export interface GameState {
  /** Which case this game plays (older saved states without it are Wrenfield). */
  caseId: string;
  turn: number;
  room: RoomId;
  examined: string[];
  notebook: EvidenceId[];
  presented: Record<SuspectId, EvidenceId[]>;
  /** Lie topics cracked per suspect. */
  cracked: Record<SuspectId, Topic[]>;
  asked: Record<SuspectId, Topic[]>;
  /** The result that closed the case (null while it is open). */
  accusation: AccusationResult | null;
  /** Every accusation made so far, including ones that didn't close the case (older saves: absent). */
  attempts?: AccusationResult[];
  /** Hints taken (older saves: absent). */
  hints?: HintUse[];
  /** Object details looked at closely, as `objectId#detailId` (older saves: absent). */
  inspected?: string[];
  /** Statements heard, one per suspect and topic (older saves: absent). */
  statements?: Statement[];
  /** Objections the detective can still get wrong (absent = MAX_CREDIBILITY). */
  credibility?: number;
  log: LogEntry[];
}

export type Action =
  | { type: "move"; room: RoomId }
  | { type: "examine"; objectId: string }
  /** `topic` (from `topicChips`) skips the keyword classifier; `text` is still what the detective says. */
  | { type: "ask"; suspect: SuspectId; text: string; topic?: Topic }
  | { type: "present"; suspect: SuspectId; evidence: EvidenceId }
  /** Look closely at one detail of an examined object (its close-up card). */
  | { type: "inspect"; objectId: string; detail: string }
  /** "Objection!": present evidence against one statement the suspect made. */
  | { type: "contradict"; suspect: SuspectId; topic: Topic; evidence: EvidenceId }
  /** The original accusation form (agents / MCP): pick ids and back them with evidence. */
  | { type: "accuse"; suspect: SuspectId; method: MethodId; motive: MotiveId; evidence: EvidenceId[] }
  /** The deduction board: blank id → earned word id. */
  | { type: "solve"; answers: Record<string, string> }
  /** Ask for the next hint. `at` is the caller's clock in ms (the cooldown is measured with it). */
  | { type: "hint"; at: number }
  /** Give up after at least one accusation and see what really happened. */
  | { type: "reveal" };

/** What a suspect conveys, decided by the rules. */
export interface Utterance {
  /** Case the utterance belongs to (absent = the first case). */
  caseId?: string;
  suspect: SuspectId;
  topic: Topic;
  /** The facts to convey. Offline mode shows this verbatim. */
  gist: string;
  /** Testimony that entered the notebook because of this answer. */
  revealed: TestimonyId[];
  /** Lie topics that cracked on this turn. */
  cracked: Topic[];
  /** True when the gist is a scripted lie. */
  lying: boolean;
}

export type ActResult =
  | {
      ok: true;
      state: GameState;
      message: string;
      clue?: ClueId;
      utterance?: Utterance;
      /** Set on every accusation (closing or not). */
      accusation?: AccusationResult;
      hint?: { stage: string; tier: number; text: string };
      /** Set by `inspect`: the note added and the board words it newly earned. */
      detail?: { key: string; note: string; fresh: boolean; words: string[] };
      /** Set by `contradict`: whether the evidence contradicted the statement, and whether its story broke. */
      objection?: { hit: boolean; broke: boolean; credibility: number };
    }
  | { ok: false; state: GameState; error: string };

const firstCase = () => caseById(DEFAULT_CASE_ID);

function emptyPerSuspect<T>(c: CaseDef): Record<SuspectId, T[]> {
  const out: Record<SuspectId, T[]> = {};
  for (const id of c.suspectOrder) out[id] = [];
  return out;
}

/** The case a game state belongs to. */
export function caseOf(state: { caseId?: string | undefined }): CaseDef {
  return caseById(state.caseId);
}

function suspectOf(c: CaseDef, id: SuspectId): Suspect {
  const s = c.suspects[id];
  if (!s) throw new Error(`no suspect ${id} in case ${c.id}`);
  return s;
}

export function newGame(caseId: string = DEFAULT_CASE_ID): GameState {
  const c = caseById(caseId);
  return {
    caseId: c.id,
    turn: 0,
    room: c.interviewRoom,
    examined: [],
    notebook: [],
    presented: emptyPerSuspect<EvidenceId>(c),
    cracked: emptyPerSuspect<Topic>(c),
    asked: emptyPerSuspect<Topic>(c),
    accusation: null,
    attempts: [],
    hints: [],
    inspected: [],
    statements: [],
    credibility: MAX_CREDIBILITY,
    log: [],
  };
}

/** Objections the detective can still get wrong. */
export function credibilityOf(state: Pick<GameState, "credibility">): number {
  const c = state.credibility;
  return typeof c === "number" && Number.isFinite(c) ? Math.max(0, Math.min(MAX_CREDIBILITY, c)) : MAX_CREDIBILITY;
}

function clone(s: GameState): GameState {
  const c = structuredClone(s);
  if (!c.caseId) c.caseId = DEFAULT_CASE_ID;
  return c;
}

export function isSuspectId(v: unknown, c: CaseDef = firstCase()): v is SuspectId {
  return typeof v === "string" && c.suspectOrder.includes(v);
}

export function isEvidenceId(v: unknown, c: CaseDef = firstCase()): v is EvidenceId {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(c.evidence, v);
}

export function isRoomId(v: unknown, c: CaseDef = firstCase()): v is RoomId {
  return typeof v === "string" && c.rooms.some((r) => r.id === v);
}

export function objectsIn(room: RoomId, c: CaseDef = firstCase()) {
  return c.objects.filter((o) => o.room === room);
}

/** Map free text to a topic. Deterministic keyword rules, no model. */
export function classifyQuestion(text: string, asking: SuspectId, notebook?: readonly EvidenceId[], c: CaseDef = firstCase()): Topic {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9:.' ]+/g, " ")} `;
  const has = (...words: string[]) => words.some((w) => t.includes(w));
  // Evidence first: the most specific signal. With a notebook, only evidence
  // already found counts (or something this suspect lies about), so a casual
  // "tea" in "where were you when the tea was made" doesn't become a question
  // about an unfound clue.
  for (const ev of Object.values(c.evidence)) {
    if (notebook && !notebook.includes(ev.id) && !lieFor(c, asking, `clue:${ev.id}`)) continue;
    if (ev.keywords.some((k) => t.includes(` ${k}`) || t.includes(`${k} `))) {
      if (ev.id.startsWith("C_")) return `clue:${ev.id}`;
    }
  }
  for (const id of c.suspectOrder) {
    if (id === asking) continue;
    const s = suspectOf(c, id);
    const [first, last] = s.name.toLowerCase().split(" ");
    if (has(` ${first}`, ` ${last}`, ` ${id} `)) return `suspect:${id}`;
  }
  for (const [room, words] of c.roomKeywords) if (has(...words)) return `room:${room}`;
  if (has("where were", "alibi", "what were you doing", "where did you", "your evening", "last night", "where have you")) return "alibi";
  if (has("when", "what time", "o'clock", " time ")) return "time";
  if (has("why", "motive", "who would", "who killed", "who did", "hate", "enemies")) return "motive";
  if (has(...c.victim.keywords)) return "victim";
  if (has(" hello", " hi ", "good evening", "introduce", "who are you")) return "greeting";
  return "unknown";
}

function lieFor(c: CaseDef, suspect: SuspectId, topic: Topic): LiePolicy | undefined {
  return c.suspects[suspect]?.lies.find((l) => l.topic === topic);
}

/** Resolve the gist for a topic given current cracked state. Pure. */
export function gistFor(
  state: GameState,
  suspect: SuspectId,
  topic: Topic,
): { gist: string; reveals: TestimonyId | undefined; lying: boolean } {
  const c = caseOf(state);
  const s = suspectOf(c, suspect);
  const lie = lieFor(c, suspect, topic);
  // Evidence the detective hasn't found: suspects won't volunteer it. A liar
  // keeps to the lie (which reveals nothing new); everyone else deflects.
  if (topic.startsWith("clue:") && !state.notebook.includes(topic.slice(5) as EvidenceId)) {
    if (lie) return { gist: lie.lie, reveals: undefined, lying: true };
    return { gist: s.shrug, reveals: undefined, lying: false };
  }
  if (lie) {
    const cracked = (state.cracked[suspect] ?? []).includes(topic);
    return { gist: cracked ? lie.truth : lie.lie, reveals: undefined, lying: !cracked };
  }
  const ans = s.answers[topic];
  if (ans) return { gist: ans.line, reveals: ans.reveals, lying: false };
  if (topic === "unknown") return { gist: c.unknownLine, reveals: undefined, lying: false };
  return { gist: s.shrug, reveals: undefined, lying: false };
}

function crackable(state: GameState, suspect: SuspectId): LiePolicy[] {
  const shown = new Set(state.presented[suspect]);
  const cracked = state.cracked[suspect] ?? [];
  return suspectOf(caseOf(state), suspect).lies.filter(
    (l) => !cracked.includes(l.topic) && l.crackWhen.some((set) => set.every((e) => shown.has(e))),
  );
}

function addEvidence(state: GameState, id: EvidenceId): boolean {
  if (state.notebook.includes(id)) return false;
  state.notebook.push(id);
  // Something new to stand on: one lost objection is forgiven.
  state.credibility = Math.min(MAX_CREDIBILITY, credibilityOf(state) + 1);
  return true;
}

/** Remember what a suspect said on a topic, so the player can challenge it. Greetings, shrugs and confusion aren't statements. */
function hear(state: GameState, c: CaseDef, suspect: SuspectId, topic: Topic, text: string): void {
  if (topic === "greeting" || topic === "unknown") return;
  const s = suspectOf(c, suspect);
  if (text === s.shrug || text === c.unknownLine) return;
  const list = (state.statements ??= []);
  const prev = list.find((x) => x.suspect === suspect && x.topic === topic);
  // A lie that already broke is heard as the truth it became: there is nothing left to object to.
  const alreadyBroken = !!lieFor(c, suspect, topic) && (state.cracked[suspect] ?? []).includes(topic);
  if (!prev) list.push({ suspect, topic, text, turn: state.turn, broken: alreadyBroken });
  else if (!prev.broken) {
    prev.text = text;
    prev.turn = state.turn;
  }
}

/** Mark the statements behind lies that just broke. */
function breakStatements(state: GameState, suspect: SuspectId, topics: Topic[]): void {
  for (const st of state.statements ?? []) if (st.suspect === suspect && topics.includes(st.topic)) st.broken = true;
}

export function scoreAccusation(
  suspect: SuspectId,
  method: MethodId,
  motive: MotiveId,
  evidence: EvidenceId[],
  c: CaseDef = firstCase(),
): AccusationResult {
  const truth = c.truth;
  const evs = evidence.map((e) => c.evidence[e]).filter((e): e is NonNullable<typeof e> => !!e);
  const links = {
    suspect: evs.some((e) => e.supports.includes("suspect") && e.pointsAt === suspect),
    method: evs.some((e) => e.supports.includes("method")),
    motive: evs.some((e) => e.supports.includes("motive") && (e.pointsAt === undefined || e.pointsAt === suspect)),
  };
  const correct = { suspect: suspect === truth.killer, method: method === truth.method, motive: motive === truth.motive };
  const covered = links.suspect && links.method && links.motive;
  return finishScore(c, suspect, method, motive, evidence, links, correct, covered);
}

function finishScore(
  c: CaseDef,
  suspect: SuspectId,
  method: MethodId,
  motive: MotiveId,
  evidence: EvidenceId[],
  links: AccusationResult["links"],
  correct: AccusationResult["correct"],
  covered: boolean,
): AccusationResult {
  const linksCorrect = Number(correct.suspect) + Number(correct.method) + Number(correct.motive);
  const solved = linksCorrect === 3 && covered;
  const verdict: Verdict = solved ? "solved" : correct.suspect ? "weak" : "wrong";
  const headline = solved
    ? c.truth.solvedHeadline
    : linksCorrect === 3
      ? `${capital(c.authority)} wants evidence behind every link before anyone is charged.`
      : `${capital(c.authority)} is not convinced. ${linksCorrect} of 3 links are right.`;
  return {
    verdict,
    suspect,
    method,
    motive,
    evidence: [...evidence],
    links,
    correct,
    linksCorrect,
    headline,
    explanation: solved ? [...c.truth.explanation] : [],
    attempt: 1,
    attemptsLeft: 0,
    final: true,
    revealed: false,
  };
}

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Why an objection is refused at zero credibility, and what to do instead (never a dead end). */
export function noObjectionsLeft(state: Pick<GameState, "notebook">, c: CaseDef): string {
  const everythingFound = Object.keys(c.evidence).every((e) => state.notebook.includes(e));
  return everythingFound
    ? `${capital(c.authority)} won't hear another objection. Show them the evidence instead, or build your case on the board.`
    : `${capital(c.authority)} won't hear another objection until you find something new.`;
}

/** Refusal for an accusation identical to the one just ruled on (double taps, or the same board again). */
export const REPEAT_ACCUSATION = "You just made that exact accusation. Change something on the board first.";

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
}

/** Number the accusation, close the case when it is solved or out of tries, and log it. */
function recordAttempt(state: GameState, c: CaseDef, scored: AccusationResult): ActResult {
  const attempts = (state.attempts ??= []);
  const attempt = attempts.length + 1;
  const max = maxAccusations(c);
  const solved = scored.verdict === "solved";
  const final = solved || attempt >= max;
  const result: AccusationResult = { ...scored, attempt, attemptsLeft: final ? 0 : max - attempt, final };
  if (final && !solved) result.headline = `Dawn. ${capital(c.authority)} has heard enough: ${result.linksCorrect} of 3 links were right.`;
  attempts.push(result);
  if (final) state.accusation = result;
  state.log.push({ turn: state.turn, kind: "accuse", text: `You accuse ${suspectOf(c, result.suspect).name}. ${result.headline}` });
  return { ok: true, state, message: result.headline, accusation: result };
}

export function act(prev: GameState, action: Action): ActResult {
  if (prev.accusation && !(action.type === "reveal" && prev.accusation.verdict !== "solved" && !prev.accusation.revealed)) {
    return { ok: false, state: prev, error: "The case is over. Start a new case to play again." };
  }
  const state = clone(prev);
  const c = caseOf(state);
  state.turn += 1;
  const fail = (error: string): ActResult => ({ ok: false, state: prev, error });

  switch (action.type) {
    case "move": {
      if (!isRoomId(action.room, c)) return fail(`No room called "${String(action.room)}".`);
      state.room = action.room;
      const room = c.rooms.find((r) => r.id === action.room)!;
      state.log.push({ turn: state.turn, kind: "move", text: `You go to the ${room.name}.` });
      return { ok: true, state, message: `${room.name}. ${room.blurb}` };
    }
    case "examine": {
      const obj = c.objects.find((o) => o.id === action.objectId);
      if (!obj) return fail(`Nothing called "${action.objectId}" here.`);
      if (obj.room !== state.room) return fail(`The ${obj.name.toLowerCase()} is not in this room.`);
      if (!state.examined.includes(obj.id)) state.examined.push(obj.id);
      let clue: ClueId | undefined;
      if (obj.clue && addEvidence(state, obj.clue)) clue = obj.clue;
      state.log.push({ turn: state.turn, kind: "examine", text: `${obj.name}: ${obj.text}` });
      return clue ? { ok: true, state, message: obj.text, clue } : { ok: true, state, message: obj.text };
    }
    case "inspect": {
      const obj = c.objects.find((o) => o.id === action.objectId);
      if (!obj) return fail(`Nothing called "${String(action.objectId)}" here.`);
      if (!state.examined.includes(obj.id)) return fail(`Examine the ${obj.name.toLowerCase()} first.`);
      const d = obj.details?.find((x) => x.id === action.detail);
      if (!d) return fail(`Nothing like that on the ${obj.name.toLowerCase()}.`);
      const key = detailKey(obj.id, d.id);
      const inspected = (state.inspected ??= []);
      const before = new Set(earnedWords(state).map((w) => w.id));
      const fresh = !inspected.includes(key);
      if (fresh) inspected.push(key);
      const words = earnedWords(state).filter((w) => !before.has(w.id)).map((w) => w.text);
      if (fresh) state.log.push({ turn: state.turn, kind: "inspect", text: `${obj.name}, ${d.label}: ${d.note}` });
      return { ok: true, state, message: d.note, detail: { key, note: d.note, fresh, words } };
    }
    case "ask": {
      if (!isSuspectId(action.suspect, c)) return fail(`No suspect called "${String(action.suspect)}".`);
      if (state.room !== c.interviewRoom) return fail(c.interviewHint);
      const text = String(action.text ?? "").slice(0, 400);
      if (text.trim().length === 0) return fail("Ask a question.");
      let topic: Topic;
      if (action.topic !== undefined) {
        const t = action.topic;
        if (t !== "greeting" && !topicChips(state, action.suspect).some((ch) => ch.topic === t)) return fail("They can't answer that yet.");
        topic = t;
      } else topic = classifyQuestion(text, action.suspect, state.notebook, c);
      const { gist, reveals, lying } = gistFor(state, action.suspect, topic);
      const revealed: TestimonyId[] = [];
      if (reveals && addEvidence(state, reveals)) revealed.push(reveals);
      hear(state, c, action.suspect, topic, gist);
      const asked = (state.asked[action.suspect] ??= []);
      if (!asked.includes(topic)) asked.push(topic);
      state.log.push({ turn: state.turn, kind: "ask", text: `You ask ${suspectOf(c, action.suspect).name}: "${text}"` });
      const utterance: Utterance = { caseId: c.id, suspect: action.suspect, topic, gist, revealed, cracked: [], lying };
      return { ok: true, state, message: gist, utterance };
    }
    case "present": {
      if (!isSuspectId(action.suspect, c)) return fail(`No suspect called "${String(action.suspect)}".`);
      if (state.room !== c.interviewRoom) return fail(c.interviewHint);
      if (!isEvidenceId(action.evidence, c)) return fail(`No evidence called "${String(action.evidence)}".`);
      if (!state.notebook.includes(action.evidence)) return fail("You haven't found that yet.");
      const sid = action.suspect;
      const presented = (state.presented[sid] ??= []);
      if (!presented.includes(action.evidence)) presented.push(action.evidence);
      const cracking = crackable(state, sid);
      const topic: Topic = `clue:${action.evidence}`;
      const revealed: TestimonyId[] = [];
      let gist: string;
      let lying = false;
      if (cracking.length > 0) {
        const cr = (state.cracked[sid] ??= []);
        for (const l of cracking) cr.push(l.topic);
        breakStatements(state, sid, cracking.map((l) => l.topic));
        gist = cracking.map((l) => l.crackLine).join(" ");
      } else {
        const g = gistFor(state, sid, topic);
        gist = g.gist;
        lying = g.lying;
        if (g.reveals && addEvidence(state, g.reveals)) revealed.push(g.reveals);
        hear(state, c, sid, topic, gist);
      }
      state.log.push({ turn: state.turn, kind: "present", text: `You show ${suspectOf(c, sid).name}: ${c.evidence[action.evidence]!.name}.` });
      const utterance: Utterance = { caseId: c.id, suspect: sid, topic, gist, revealed, cracked: cracking.map((l) => l.topic), lying };
      return { ok: true, state, message: gist, utterance };
    }
    case "contradict": {
      if (!isSuspectId(action.suspect, c)) return fail(`No suspect called "${String(action.suspect)}".`);
      if (state.room !== c.interviewRoom) return fail(c.interviewHint);
      if (!isEvidenceId(action.evidence, c)) return fail(`No evidence called "${String(action.evidence)}".`);
      if (!state.notebook.includes(action.evidence)) return fail("You haven't found that yet.");
      const sid = action.suspect;
      const st = state.statements?.find((x) => x.suspect === sid && x.topic === action.topic);
      if (!st) return fail("You haven't heard them say that.");
      if (st.broken) return fail("That story has already broken.");
      const cred = credibilityOf(state);
      if (cred <= 0) return fail(noObjectionsLeft(state, c));
      const lie = lieFor(c, sid, action.topic);
      const hit = !!lie && !(state.cracked[sid] ?? []).includes(action.topic) && lie.contradictions.includes(action.evidence);
      const name = suspectOf(c, sid).name;
      const evName = c.evidence[action.evidence]!.name;
      let gist: string;
      let lying = false;
      let cracking: LiePolicy[] = [];
      if (hit) {
        const presented = (state.presented[sid] ??= []);
        if (!presented.includes(action.evidence)) presented.push(action.evidence);
        cracking = crackable(state, sid);
        if (cracking.length > 0) {
          const cr = (state.cracked[sid] ??= []);
          for (const l of cracking) cr.push(l.topic);
          breakStatements(state, sid, cracking.map((l) => l.topic));
          gist = cracking.map((l) => l.crackLine).join(" ");
        } else {
          // It lands, but one piece alone doesn't break them: they hold to the story.
          gist = lie!.lie;
          lying = true;
        }
      } else {
        state.credibility = cred - 1;
        const g = gistFor(state, sid, action.topic);
        gist = g.gist;
        lying = g.lying;
      }
      const broke = cracking.some((l) => l.topic === action.topic);
      state.log.push({ turn: state.turn, kind: "contradict", text: `You hold ${evName} up against ${name}'s word. ${hit ? (broke ? "The story breaks." : "It lands.") : "It doesn't contradict them."}` });
      const utterance: Utterance = { caseId: c.id, suspect: sid, topic: action.topic, gist, revealed: [], cracked: cracking.map((l) => l.topic), lying };
      return { ok: true, state, message: gist, utterance, objection: { hit, broke, credibility: credibilityOf(state) } };
    }
    case "accuse": {
      if (!isSuspectId(action.suspect, c)) return fail(`No suspect called "${String(action.suspect)}".`);
      if (!Object.prototype.hasOwnProperty.call(c.methods, action.method)) return fail(`No method called "${String(action.method)}".`);
      if (!Object.prototype.hasOwnProperty.call(c.motives, action.motive)) return fail(`No motive called "${String(action.motive)}".`);
      const evidence = [...new Set(action.evidence ?? [])];
      if (evidence.length === 0) return fail("An accusation needs evidence. Pick at least one item from your notebook.");
      if (evidence.length > 4) return fail("Pick at most four pieces of evidence.");
      for (const e of evidence) {
        if (!isEvidenceId(e, c)) return fail(`No evidence called "${String(e)}".`);
        if (!state.notebook.includes(e)) return fail(`You haven't found "${c.evidence[e]!.name}".`);
      }
      const prevAcc = state.attempts?.[state.attempts.length - 1];
      if (
        prevAcc &&
        !prevAcc.answers &&
        prevAcc.suspect === action.suspect &&
        prevAcc.method === action.method &&
        prevAcc.motive === action.motive &&
        sameSet(prevAcc.evidence, evidence)
      )
        return fail(REPEAT_ACCUSATION);
      return recordAttempt(state, c, scoreAccusation(action.suspect, action.method, action.motive, evidence, c));
    }
    case "solve": {
      const checked = checkBoard(state, action.answers ?? {});
      if (!checked.ok) return fail(checked.error);
      // A double tap, or the same board again: the authority already ruled on it, so it costs nothing.
      const prevBoard = state.attempts?.[state.attempts.length - 1]?.answers;
      if (prevBoard && boardBlanks(c).every((b) => prevBoard[b.id] === action.answers[b.id])) return fail(REPEAT_ACCUSATION);
      // Every word on the board was earned from evidence, so a fully right board is a backed case.
      const all = { suspect: true, method: true, motive: true };
      const answers = c.board.sentences.flatMap((s) => s.blanks).map((b) => [b.id, action.answers[b.id]!] as const);
      const means = answers.find(([id]) => id === "means")?.[1] ?? "";
      const motive = answers.find(([id]) => id === "motive")?.[1] ?? "";
      const scored = finishScore(c, checked.suspect, means, motive, checked.evidence, all, checked.correct, true);
      scored.answers = Object.fromEntries(answers);
      return recordAttempt(state, c, scored);
    }
    case "hint": {
      const at = Number(action.at);
      if (!Number.isFinite(at)) return fail("A hint needs a time.");
      const st = hintStatus(state, at);
      if (st.waitMs > 0) return fail(`Next hint in ${Math.ceil(st.waitMs / 1000)} s.`);
      const stage = currentHintStage(state);
      const text = stage.tiers[st.tier - 1]!;
      (state.hints ??= []).push({ stage: stage.id, tier: st.tier, at });
      state.log.push({ turn: state.turn, kind: "hint", text: `Hint (${stage.id}, ${st.tier}/3): ${text}` });
      return { ok: true, state, message: text, hint: { stage: stage.id, tier: st.tier, text } };
    }
    case "reveal": {
      const last = state.attempts?.[state.attempts.length - 1] ?? state.accusation;
      if (!last) return fail("Make at least one accusation before giving up.");
      state.accusation = { ...last, final: true, attemptsLeft: 0, revealed: true, explanation: [...c.truth.explanation] };
      state.log.push({ turn: state.turn, kind: "system", text: "You asked to see what really happened." });
      return { ok: true, state, message: c.truth.solvedHeadline.replace(/^Case closed\.\s*/, "") };
    }
  }
}

/** Public view for agents/MCP: never includes the truth until the case is over. */
export function publicView(state: GameState, opts: { revealTruth?: boolean } = {}) {
  const c = caseOf(state);
  const room = c.rooms.find((r) => r.id === state.room)!;
  return {
    case: { id: c.id, title: c.title },
    turn: state.turn,
    room: { id: room.id, name: room.name, blurb: room.blurb },
    rooms: c.rooms.map((r) => ({ id: r.id, name: r.name })),
    objectsHere: objectsIn(state.room, c).map((o) => ({ id: o.id, name: o.name, examined: state.examined.includes(o.id) })),
    suspects: c.suspectOrder.map((id) => ({ id, name: suspectOf(c, id).name, role: suspectOf(c, id).role })),
    notebook: state.notebook.map((e) => ({ id: e, name: c.evidence[e]?.name ?? e, text: c.evidence[e]?.text ?? "" })),
    presented: state.presented,
    cracked: state.cracked,
    accusation: state.accusation,
    accusations: { made: state.attempts?.length ?? 0, allowed: maxAccusations(c) },
    hintsUsed: state.hints?.length ?? 0,
    inspected: [...(state.inspected ?? [])],
    statements: (state.statements ?? []).map((s) => ({ suspect: s.suspect, topic: s.topic, text: s.text, broken: s.broken })),
    credibility: credibilityOf(state),
    ...(opts.revealTruth || (state.accusation && (state.accusation.verdict === "solved" || state.accusation.revealed)) ? { truth: c.truth } : {}),
  };
}

/** Spoiler-free numbers for the verdict screen and the share card. */
export function caseStats(state: GameState) {
  const c = caseOf(state);
  const liesTotal = c.suspectOrder.reduce((n, id) => n + (c.suspects[id]?.lies.length ?? 0), 0);
  const liesCracked = c.suspectOrder.reduce((n, id) => n + (state.cracked[id]?.length ?? 0), 0);
  return {
    turns: state.turn,
    cluesFound: state.notebook.filter((e) => e.startsWith("C_")).length,
    cluesTotal: Object.keys(c.evidence).filter((k) => k.startsWith("C_")).length,
    testimonies: state.notebook.filter((e) => e.startsWith("T_")).length,
    liesCracked,
    liesTotal,
    hintsUsed: state.hints?.length ?? 0,
    accusations: state.attempts?.length ?? (state.accusation ? 1 : 0),
    credibility: credibilityOf(state),
  };
}
