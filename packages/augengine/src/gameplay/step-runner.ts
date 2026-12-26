/**
 * Step runner: a generic "prompt -> wait for the player to do it -> success -> next" sequencer,
 * the core of interactive tutorials, gym drills and onboarding checklists. It knows nothing about
 * any game: a step is a prompt plus a predicate over the game's own events, and the runner counts
 * matching events, holds a short success beat, then moves on. Skippable step by step or as a whole.
 *
 *   const run = new StepRunner<SimEvent>([
 *     { id: "strike", prompt: "Throw a 3-hit string", count: 3, match: (e) => e.kind === "hit" && e.attacker === "player" },
 *     { id: "counter", prompt: "Counter on the ring", match: (e) => e.kind === "counter", enter: () => armDummy() },
 *   ]);
 *   for (const ev of sim.step(input)) run.feed(ev);
 *   run.update(dt);            // advances after the success beat
 *   hud.text = run.current?.prompt; hud.progress = run.progress;
 *
 * Deterministic: time only advances through update(dt); nothing reads a clock.
 */

export interface RunnerStep<E> {
  id: string;
  /** What to tell the player ("Tap STRIKE three times"). */
  prompt: string;
  /** Optional second line (where the button is, why it matters). */
  hint?: string;
  /** Matching events needed to complete the step (default 1). */
  count?: number;
  /** Does this event count toward the step? */
  match: (ev: E) => boolean;
  /** Called when the step becomes current (set the stage: spawn a dummy, arm an attacker). */
  enter?: () => void;
  /** Called once when the step is completed or skipped. */
  exit?: (how: "success" | "skipped") => void;
  /** Seconds the success state is shown before the next step (default 0.9). */
  successHold?: number;
}

export type RunnerStatus = "running" | "success" | "done" | "skipped";

export interface StepRunnerOptions {
  /** Called whenever a step becomes current (after its own enter()). */
  onStep?: (index: number) => void;
  /** Called when a step completes (before the success beat). */
  onSuccess?: (index: number) => void;
  /** Called once when the last step finishes or the whole run is skipped. */
  onDone?: (skipped: boolean) => void;
}

export class StepRunner<E> {
  private i = -1;
  private hits = 0;
  private hold = 0;
  private state: RunnerStatus = "running";
  /** Indices of steps the player skipped (not completed). */
  readonly skippedSteps: number[] = [];

  constructor(readonly steps: ReadonlyArray<RunnerStep<E>>, private readonly opts: StepRunnerOptions = {}) {
    if (steps.length === 0) throw new Error("StepRunner: no steps");
    const ids = new Set<string>();
    for (const s of steps) {
      if (ids.has(s.id)) throw new Error(`StepRunner: duplicate step id "${s.id}"`);
      ids.add(s.id);
      if (s.count !== undefined && !(s.count >= 1)) throw new Error(`StepRunner: step "${s.id}" count must be >= 1`);
    }
    this.go(0);
  }

  /** Index of the current step (steps.length once done). */
  get index(): number {
    return this.i;
  }

  get current(): RunnerStep<E> | null {
    return this.state === "done" || this.state === "skipped" ? null : this.steps[this.i] ?? null;
  }

  get status(): RunnerStatus {
    return this.state;
  }

  get finished(): boolean {
    return this.state === "done" || this.state === "skipped";
  }

  /** Matching events so far on the current step, and how many it needs. */
  get progress(): { have: number; need: number } {
    const s = this.steps[this.i];
    return { have: this.hits, need: s?.count ?? 1 };
  }

  /** Feed one game event. Only counts while the current step is running (not during its success beat). */
  feed(ev: E): void {
    if (this.state !== "running") return;
    const s = this.steps[this.i]!;
    if (!s.match(ev)) return;
    this.hits++;
    if (this.hits >= (s.count ?? 1)) {
      this.state = "success";
      this.hold = s.successHold ?? 0.9;
      s.exit?.("success");
      this.opts.onSuccess?.(this.i);
    }
  }

  /** Advance time (seconds): ends the success beat and moves to the next step. */
  update(dt: number): void {
    if (this.state !== "success") return;
    this.hold -= Math.max(0, dt);
    if (this.hold <= 0) this.next();
  }

  /** Skip the current step (counts as skipped, moves on immediately). */
  skipStep(): void {
    if (this.finished) return;
    if (this.state === "running") {
      this.steps[this.i]!.exit?.("skipped");
      this.skippedSteps.push(this.i);
    }
    this.next();
  }

  /** Skip everything that is left. */
  skipAll(): void {
    if (this.finished) return;
    if (this.state === "running") {
      this.steps[this.i]!.exit?.("skipped");
      this.skippedSteps.push(this.i);
    }
    for (let k = this.i + 1; k < this.steps.length; k++) this.skippedSteps.push(k);
    this.i = this.steps.length;
    this.state = "skipped";
    this.opts.onDone?.(true);
  }

  private next(): void {
    if (this.i + 1 >= this.steps.length) {
      this.i = this.steps.length;
      this.state = "done";
      this.opts.onDone?.(false);
      return;
    }
    this.go(this.i + 1);
  }

  private go(k: number): void {
    this.i = k;
    this.hits = 0;
    this.hold = 0;
    this.state = "running";
    this.steps[k]!.enter?.();
    this.opts.onStep?.(k);
  }
}
