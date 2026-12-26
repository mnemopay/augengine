/**
 * The first minute: four short prompts that walk a new player through the
 * loop (search a room, examine something, ask a question, open the board).
 * Each step ends when the player does the thing, not on a timer. Skippable;
 * the caller remembers that it has been seen.
 */
export type CoachEvent = "moved-out" | "examined" | "asked" | "board-opened";
type Step = { event: CoachEvent; text: (o: CoachCopy) => string };

export interface CoachCopy {
  interviewRoom: string;
}

const STEPS: Step[] = [
  { event: "moved-out", text: () => "Tap a room in the bar at the top to go and search it." },
  { event: "examined", text: () => "Tap something in the room to examine it, then tap what catches your eye on its card. What you note goes in your notebook." },
  { event: "asked", text: (o) => `Go back to the ${o.interviewRoom}, tap a suspect, then tap a question. No typing needed.` },
  { event: "board-opened", text: () => "When you have a theory, open the Deduction board to accuse. You get three tries, and a wrong one won't give the answer away." },
];

export class Coach {
  private i = -1;
  private copy: CoachCopy = { interviewRoom: "" };
  private hideTimer = 0;

  constructor(
    private readonly el: HTMLElement,
    private readonly textEl: HTMLElement,
    private readonly onFinish: () => void,
  ) {}

  get active(): boolean {
    return this.i >= 0 && this.i < STEPS.length;
  }

  /** The event the current step is waiting for (for the caller's UI cues). */
  get waitingFor(): CoachEvent | null {
    return this.active ? STEPS[this.i]!.event : null;
  }

  start(copy: CoachCopy): void {
    this.copy = copy;
    this.i = 0;
    this.show();
  }

  /** Tell the coach something happened; moves on if it was what the current step asked for. */
  notify(event: CoachEvent): void {
    if (!this.active || STEPS[this.i]!.event !== event) return;
    this.i++;
    if (this.i >= STEPS.length) this.finish("You're on your own now, detective.");
    else this.show();
  }

  skip(): void {
    if (!this.active) return;
    this.i = STEPS.length;
    this.finish("");
  }

  private show(): void {
    const s = STEPS[this.i]!;
    this.textEl.textContent = `${this.i + 1} of ${STEPS.length} · ${s.text(this.copy)}`;
    this.el.hidden = false;
    this.el.dataset.step = s.event;
  }

  private finish(last: string): void {
    window.clearTimeout(this.hideTimer);
    this.onFinish();
    if (!last) {
      this.el.hidden = true;
      return;
    }
    this.textEl.textContent = last;
    this.el.dataset.step = "done";
    this.hideTimer = window.setTimeout(() => (this.el.hidden = true), 2600);
  }
}
