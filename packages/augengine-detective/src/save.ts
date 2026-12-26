/**
 * Loading a saved game safely. A save comes from storage the player (or a
 * browser extension, or an older build) can change, so nothing in it is
 * trusted: every field is checked against the case, unknown ids are dropped,
 * lists are de-duplicated, numbers are clamped, and older shapes (saves made
 * before close looks, statements, credibility, hints or several accusations
 * existed) are filled in with the defaults a new game would have.
 *
 * `restoreGame` returns null only when the save can't be a game of this case
 * at all (wrong case, not an object) or when the case it holds is already
 * closed; anything else comes back as a playable state.
 */
import { detailKey, type CaseDef, type EvidenceId, type SuspectId, type Topic } from "./case.js";
import { caseById, isCaseId } from "./cases.js";
import { maxAccusations, type HintUse } from "./deduction.js";
import { MAX_CREDIBILITY, newGame, type AccusationResult, type GameState, type LogEntry, type Statement } from "./rules.js";

/** How many log lines a save keeps (the log is for agents and debugging, not play). */
export const SAVED_LOG_LINES = 60;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];
const LOG_KINDS = new Set<LogEntry["kind"]>(["move", "examine", "inspect", "ask", "present", "contradict", "accuse", "hint", "system"]);
const VERDICTS = new Set(["solved", "weak", "wrong"]);

/** Topics a suspect can be asked about in this case. */
export function isTopic(t: unknown, c: CaseDef): t is Topic {
  if (typeof t !== "string") return false;
  if (["greeting", "alibi", "victim", "time", "motive", "unknown"].includes(t)) return true;
  if (t.startsWith("suspect:")) return c.suspectOrder.includes(t.slice(8));
  if (t.startsWith("clue:")) return Object.prototype.hasOwnProperty.call(c.evidence, t.slice(5));
  if (t.startsWith("room:")) return c.rooms.some((r) => r.id === t.slice(5));
  return false;
}

function restoreAttempt(raw: unknown, c: CaseDef): AccusationResult | null {
  if (!isObj(raw)) return null;
  if (typeof raw.verdict !== "string" || !VERDICTS.has(raw.verdict)) return null;
  if (typeof raw.suspect !== "string" || !c.suspectOrder.includes(raw.suspect)) return null;
  const linksCorrect = Number(raw.linksCorrect);
  const bool = (o: unknown, k: string) => (isObj(o) ? o[k] === true : false);
  return {
    verdict: raw.verdict as AccusationResult["verdict"],
    suspect: raw.suspect,
    method: typeof raw.method === "string" ? raw.method : "",
    motive: typeof raw.motive === "string" ? raw.motive : "",
    evidence: strings(raw.evidence).filter((e) => e in c.evidence),
    links: { suspect: bool(raw.links, "suspect"), method: bool(raw.links, "method"), motive: bool(raw.links, "motive") },
    correct: { suspect: bool(raw.correct, "suspect"), method: bool(raw.correct, "method"), motive: bool(raw.correct, "motive") },
    linksCorrect: Number.isInteger(linksCorrect) ? Math.max(0, Math.min(3, linksCorrect)) : 0,
    headline: typeof raw.headline === "string" ? raw.headline : "",
    explanation: [],
    attempt: Number(raw.attempt) || 1,
    attemptsLeft: Number(raw.attemptsLeft) || 0,
    final: false,
    revealed: false,
    ...(isObj(raw.answers) ? { answers: Object.fromEntries(Object.entries(raw.answers).filter(([, v]) => typeof v === "string")) as Record<string, string> } : {}),
  };
}

/**
 * Turn anything loaded from storage into a playable game of `caseId`, or null.
 * Older saves without a caseId are taken as belonging to the case they were stored under.
 */
export function restoreGame(raw: unknown, caseId: string): GameState | null {
  if (!isCaseId(caseId)) return null;
  const c = caseById(caseId);
  if (!isObj(raw)) return null;
  if (raw.caseId !== undefined && raw.caseId !== c.id) return null;
  // A closed case is not resumed: the player starts the night again.
  if (raw.accusation !== null && raw.accusation !== undefined) return null;

  const s = newGame(c.id);
  const turn = Number(raw.turn);
  s.turn = Number.isFinite(turn) && turn >= 0 ? Math.floor(turn) : 0;
  s.room = typeof raw.room === "string" && c.rooms.some((r) => r.id === raw.room) ? raw.room : c.interviewRoom;

  const objectIds = new Set(c.objects.map((o) => o.id));
  s.examined = uniq(strings(raw.examined).filter((id) => objectIds.has(id)));
  s.notebook = uniq(strings(raw.notebook).filter((e) => Object.prototype.hasOwnProperty.call(c.evidence, e))) as EvidenceId[];
  // A clue is only in the notebook once its object was examined; testimony needs no object.
  const clueObject = new Map(c.objects.filter((o) => o.clue).map((o) => [o.clue!, o.id]));
  s.notebook = s.notebook.filter((e) => !clueObject.has(e) || s.examined.includes(clueObject.get(e)!));

  const details = new Set(c.objects.flatMap((o) => (o.details ?? []).map((d) => detailKey(o.id, d.id))));
  s.inspected = uniq(strings(raw.inspected).filter((k) => details.has(k) && s.examined.includes(k.split("#")[0]!)));

  const perSuspect = (v: unknown, keep: (x: string, sid: SuspectId) => boolean): Record<SuspectId, string[]> => {
    const out: Record<SuspectId, string[]> = {};
    for (const sid of c.suspectOrder) out[sid] = uniq(strings(isObj(v) ? v[sid] : undefined).filter((x) => keep(x, sid)));
    return out;
  };
  s.presented = perSuspect(raw.presented, (e) => s.notebook.includes(e));
  s.asked = perSuspect(raw.asked, (t) => isTopic(t, c)) as Record<SuspectId, Topic[]>;
  s.cracked = perSuspect(raw.cracked, (t, sid) => c.suspects[sid]!.lies.some((l) => l.topic === t)) as Record<SuspectId, Topic[]>;

  const seen = new Set<string>();
  const statements: Statement[] = [];
  for (const st of Array.isArray(raw.statements) ? raw.statements : []) {
    if (!isObj(st) || typeof st.suspect !== "string" || !c.suspectOrder.includes(st.suspect) || !isTopic(st.topic, c) || typeof st.text !== "string") continue;
    const key = `${st.suspect}|${st.topic}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cracked = s.cracked[st.suspect]!.includes(st.topic);
    statements.push({
      suspect: st.suspect,
      topic: st.topic,
      text: st.text.slice(0, 600),
      turn: Number.isFinite(Number(st.turn)) ? Number(st.turn) : 0,
      // A statement whose lie is cracked is broken, whatever the save says.
      broken: st.broken === true || cracked,
    });
  }
  s.statements = statements;

  const cred = Number(raw.credibility);
  s.credibility = raw.credibility === undefined ? MAX_CREDIBILITY : Number.isFinite(cred) ? Math.max(0, Math.min(MAX_CREDIBILITY, Math.round(cred))) : MAX_CREDIBILITY;

  const stageIds = new Set(c.hints.map((h) => h.id));
  s.hints = (Array.isArray(raw.hints) ? raw.hints : [])
    .filter((h): h is Record<string, unknown> => isObj(h) && typeof h.stage === "string" && stageIds.has(h.stage) && Number.isFinite(Number(h.at)))
    .map((h): HintUse => ({ stage: h.stage as string, tier: Math.max(1, Math.min(3, Math.round(Number(h.tier)) || 1)), at: Number(h.at) }));

  // Accusations that didn't close the case. Never as many as the case allows (that would have closed it).
  s.attempts = (Array.isArray(raw.attempts) ? raw.attempts : [])
    .map((a) => restoreAttempt(a, c))
    .filter((a): a is AccusationResult => !!a && a.verdict !== "solved")
    .slice(0, maxAccusations(c) - 1)
    .map((a, i) => ({ ...a, attempt: i + 1, attemptsLeft: maxAccusations(c) - (i + 1), final: false, revealed: false }));

  s.log = (Array.isArray(raw.log) ? raw.log : [])
    .filter((l): l is Record<string, unknown> => isObj(l) && typeof l.text === "string" && LOG_KINDS.has(l.kind as LogEntry["kind"]))
    .slice(-SAVED_LOG_LINES)
    .map((l) => ({ turn: Number(l.turn) || 0, kind: l.kind as LogEntry["kind"], text: (l.text as string).slice(0, 600) }));
  s.accusation = null;
  return s;
}
