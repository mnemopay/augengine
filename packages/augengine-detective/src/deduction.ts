/**
 * The player's side of the deduction: the board they fill in to accuse, the
 * hint ladder, and the question chips. All pure functions over the case data
 * and a GameState; the rule engine (`rules.ts`) is still the only thing that
 * changes state.
 *
 * Nothing here hands the player a conclusion. Board words are earned from what
 * they found; a wrong accusation reports only how many links were right; hints
 * climb from a nudge to a near-answer and are counted.
 */
import type { BoardBlank, BoardLink, BoardWord, CaseDef, EvidenceId, HintStage, SuspectId, Topic } from "./case.js";
import { caseById } from "./cases.js";
import type { GameState } from "./rules.js";

/** Minimum time between two hints. */
export const HINT_COOLDOWN_MS = 30_000;
export const DEFAULT_MAX_ACCUSATIONS = 3;
export const BOARD_LINKS: readonly BoardLink[] = ["suspect", "method", "motive"];

export function maxAccusations(c: CaseDef): number {
  return Math.max(1, c.maxAccusations ?? DEFAULT_MAX_ACCUSATIONS);
}

/** Every word the board can take: the suspects (always known), then the case's words. */
export function boardWords(c: CaseDef): BoardWord[] {
  const people: BoardWord[] = c.suspectOrder.map((id) => ({ id: `p:${id}`, text: c.suspects[id]!.name, kind: "person", from: [] }));
  return [...people, ...c.board.words];
}

/** Has the player found any of the things that earn this word (evidence, an examined object, or a detail looked at closely)? */
export function isEarned(state: Pick<GameState, "notebook" | "examined" | "inspected">, w: BoardWord): boolean {
  if (w.from.length === 0) return true;
  const inspected = state.inspected ?? [];
  return w.from.some((src) => state.notebook.includes(src) || state.examined.includes(src) || inspected.includes(src));
}

/** The words in the player's bank right now, in board order. */
export function earnedWords(state: GameState): BoardWord[] {
  return boardWords(caseById(state.caseId)).filter((w) => isEarned(state, w));
}

/** All blanks with the link each one belongs to. */
export function boardBlanks(c: CaseDef): Array<BoardBlank & { link: BoardLink }> {
  return c.board.sentences.flatMap((s) => s.blanks.map((b) => ({ ...b, link: s.link })));
}

export type BoardCheck =
  | {
      ok: true;
      /** Each link is right only when every blank in it is right. */
      correct: Record<BoardLink, boolean>;
      linksCorrect: number;
      /** The suspect named in the "who" blank. */
      suspect: SuspectId;
      /** Evidence behind the words used (what the accusation rests on). */
      evidence: EvidenceId[];
    }
  | { ok: false; error: string };

/** Validate a filled board against what the player has earned, and score it. */
export function checkBoard(state: GameState, answers: Record<string, string>): BoardCheck {
  const c = caseById(state.caseId);
  const all = new Map(boardWords(c).map((w) => [w.id, w]));
  const correct: Record<BoardLink, boolean> = { suspect: true, method: true, motive: true };
  let suspect: SuspectId | null = null;
  const evidence = new Set<EvidenceId>();
  for (const blank of boardBlanks(c)) {
    const id = answers?.[blank.id];
    if (typeof id !== "string" || !id) return { ok: false, error: "Fill every blank on the board first." };
    const w = all.get(id);
    if (!w) return { ok: false, error: `No word "${id}" on this board.` };
    if (!isEarned(state, w)) return { ok: false, error: `You haven't found anything that tells you about "${w.text}" yet.` };
    if (w.kind !== blank.kind) return { ok: false, error: `"${w.text}" doesn't fit that blank.` };
    if (!blank.answers.includes(w.id)) correct[blank.link] = false;
    if (blank.kind === "person" && blank.link === "suspect" && suspect === null) suspect = w.id.slice(2);
    for (const src of w.from) if (state.notebook.includes(src)) evidence.add(src);
  }
  if (suspect === null) return { ok: false, error: "The board needs a name." };
  const linksCorrect = BOARD_LINKS.filter((l) => correct[l]).length;
  return { ok: true, correct, linksCorrect, suspect, evidence: [...evidence] };
}

/** The board sentence with its blanks filled (or shown as "____"). */
export function fillSentence(c: CaseDef, sentenceIndex: number, answers: Record<string, string>): string {
  const s = c.board.sentences[sentenceIndex];
  if (!s) return "";
  const words = new Map(boardWords(c).map((w) => [w.id, w.text]));
  return s.template.replace(/\{(\w+)\}/g, (_, id: string) => words.get(answers[id] ?? "") ?? "____");
}

// ── hints ─────────────────────────────────────────────────────────────

export interface HintUse {
  stage: string;
  tier: number;
  /** Caller's clock (ms) when the hint was given. */
  at: number;
}

export function hintStageDone(state: GameState, stage: HintStage): boolean {
  if (!stage.needs && !stage.cracks) return false;
  const needs = (stage.needs ?? []).every((e) => state.notebook.includes(e));
  const cracks = (stage.cracks ?? []).every((k) => (state.cracked[k.suspect] ?? []).includes(k.topic));
  return needs && cracks;
}

/** The first stage the player hasn't finished (the last stage, the board, is never "done"). */
export function currentHintStage(state: GameState): HintStage {
  const stages = caseById(state.caseId).hints;
  return stages.find((s) => !hintStageDone(state, s)) ?? stages[stages.length - 1]!;
}

export interface HintStatus {
  stage: string;
  /** The tier the next hint would be (1 nudge, 2 direction, 3 near-answer). */
  tier: 1 | 2 | 3;
  /** Milliseconds until the next hint is allowed (0 = now). */
  waitMs: number;
  /** Hints used so far in this game. */
  used: number;
}

export function hintStatus(state: GameState, at: number): HintStatus {
  const used = state.hints ?? [];
  const stage = currentHintStage(state);
  const inStage = used.filter((h) => h.stage === stage.id).length;
  const last = used[used.length - 1];
  const waitMs = last ? Math.max(0, HINT_COOLDOWN_MS - (at - last.at)) : 0;
  return { stage: stage.id, tier: Math.min(3, inStage + 1) as 1 | 2 | 3, waitMs, used: used.length };
}

// ── question chips ────────────────────────────────────────────────────

export interface TopicChip {
  topic: Topic;
  label: string;
  /** Already asked this suspect in this game. */
  asked: boolean;
}

/**
 * The questions the rules can actually answer for this suspect, as tappable
 * chips: the four standing questions, each other suspect, and every searchable
 * room the player has examined something in. Evidence goes through "Show".
 */
export function topicChips(state: GameState, suspect: SuspectId): TopicChip[] {
  const c = caseById(state.caseId);
  if (!c.suspects[suspect]) return [];
  const victim = c.victim.short ?? c.victim.name;
  const chips: Array<Omit<TopicChip, "asked">> = [
    { topic: "alibi", label: "Where were you?" },
    { topic: "time", label: "What time?" },
    { topic: "victim", label: `About ${victim}` },
    { topic: "motive", label: "Who'd want this?" },
  ];
  for (const id of c.suspectOrder) {
    if (id === suspect) continue;
    chips.push({ topic: `suspect:${id}`, label: `${c.suspects[id]!.name.split(" ")[0]}?` });
  }
  const searched = new Set(c.objects.filter((o) => state.examined.includes(o.id)).map((o) => o.room));
  for (const [room] of c.roomKeywords) {
    if (!searched.has(room)) continue;
    const name = c.rooms.find((r) => r.id === room)?.name ?? room;
    chips.push({ topic: `room:${room}`, label: `${name}?` });
  }
  const asked = state.asked[suspect] ?? [];
  return chips.map((ch) => ({ ...ch, asked: asked.includes(ch.topic) }));
}
