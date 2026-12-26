/**
 * The deduction board on screen: the case's fill-in sentences, tap a blank,
 * then tap a word from the bank below. Only words the player has earned are in
 * the bank. Scoring is the rule engine's (`act({ type: "solve" })`); this file
 * only draws and keeps the draft.
 */
import { boardBlanks, boardWords, earnedWords, type CaseDef, type GameState, type WordKind } from "@mnemopay/augengine-detective";

const KIND_TITLE: Record<WordKind, string> = {
  person: "Names",
  means: "What was used",
  vehicle: "How it reached the victim",
  motive: "Reasons",
};
const KIND_EMPTY: Record<WordKind, string> = { person: "who?", means: "what?", vehicle: "how?", motive: "why?" };

const draftKey = (caseId: string) => `midnight-casebook:board:${caseId}`;

export class BoardUi {
  draft: Record<string, string> = {};
  selected: string | null = null;
  private caseId = "";

  constructor(
    private readonly el: { sentences: HTMLElement; bank: HTMLElement; bankTitle: HTMLElement; bankWords: HTMLElement },
    private readonly onTap: () => void,
  ) {}

  /** Load the saved draft for a case (drafts survive closing the board and the app). */
  load(caseId: string): void {
    this.caseId = caseId;
    this.selected = null;
    try {
      const raw = JSON.parse(localStorage.getItem(draftKey(caseId)) ?? "{}") as unknown;
      this.draft = raw && typeof raw === "object" ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string> : {};
    } catch {
      this.draft = {};
    }
  }

  clear(): void {
    this.draft = {};
    this.selected = null;
    this.save();
  }

  private save(): void {
    try {
      localStorage.setItem(draftKey(this.caseId), JSON.stringify(this.draft));
    } catch {
      /* drafts are a convenience */
    }
  }

  complete(c: CaseDef): boolean {
    return boardBlanks(c).every((b) => !!this.draft[b.id]);
  }

  render(c: CaseDef, state: GameState): void {
    const words = new Map(boardWords(c).map((w) => [w.id, w]));
    const earned = earnedWords(state);
    const earnedIds = new Set(earned.map((w) => w.id));
    // A drafted word that is no longer earned (new game) is dropped.
    for (const [k, v] of Object.entries(this.draft)) if (!earnedIds.has(v)) delete this.draft[k];
    const blanks = boardBlanks(c);
    if (this.selected && !blanks.some((b) => b.id === this.selected)) this.selected = null;

    const box = this.el.sentences;
    box.innerHTML = "";
    c.board.sentences.forEach((s) => {
      const p = document.createElement("p");
      p.className = "board-sentence";
      const parts = s.template.split(/(\{\w+\})/);
      for (const part of parts) {
        const m = /^\{(\w+)\}$/.exec(part);
        if (!m) {
          if (part) p.appendChild(document.createTextNode(part));
          continue;
        }
        const blank = s.blanks.find((b) => b.id === m[1])!;
        const b = document.createElement("button");
        const filled = this.draft[blank.id];
        b.className = `blank${filled ? " filled" : ""}${this.selected === blank.id ? " selected" : ""}`;
        b.dataset.testid = `blank-${blank.id}`;
        b.textContent = filled ? words.get(filled)?.text ?? "?" : KIND_EMPTY[blank.kind];
        b.setAttribute("aria-label", filled ? `${KIND_TITLE[blank.kind]}: ${b.textContent}. Tap to change.` : `Empty blank: ${KIND_TITLE[blank.kind]}. Tap to fill.`);
        b.onclick = () => {
          this.selected = this.selected === blank.id ? null : blank.id;
          this.onTap();
          this.render(c, state);
        };
        p.appendChild(b);
      }
      box.appendChild(p);
    });

    const sel = blanks.find((b) => b.id === this.selected);
    this.el.bank.hidden = !sel;
    if (!sel) return;
    this.el.bankTitle.textContent = KIND_TITLE[sel.kind];
    const list = this.el.bankWords;
    list.innerHTML = "";
    const mine = earned.filter((w) => w.kind === sel.kind);
    for (const w of mine) {
      const b = document.createElement("button");
      b.className = `word${this.draft[sel.id] === w.id ? " active" : ""}`;
      b.dataset.testid = `word-${w.id}`;
      b.textContent = w.text;
      b.onclick = () => {
        this.draft[sel.id] = w.id;
        this.save();
        this.onTap();
        // Move on to the next empty blank, so filling the board is a run of taps.
        this.selected = blanks.find((x) => !this.draft[x.id])?.id ?? null;
        this.render(c, state);
      };
      list.appendChild(b);
    }
    const missing = boardWords(c).filter((w) => w.kind === sel.kind && !earnedIds.has(w.id)).length;
    if (missing > 0) {
      const note = document.createElement("span");
      note.className = "bank-note";
      note.textContent = mine.length === 0 ? "Nothing found for this yet. Search, and look closely at what you find." : "Look closer at what you found, or keep investigating.";
      list.appendChild(note);
    }
  }
}
