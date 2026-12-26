/**
 * Screen layout rules, kept free of the DOM so they can be tested.
 *
 * - portrait (phones upright, the iPhone Duo's outer display): a compact
 *   header (room bar + notebook pill) on top, one banner lane under it, the
 *   dialogue as a bottom sheet with three heights (peek / half / full).
 * - landscape (phones sideways, the outer display sideways, the inner display
 *   flat, tablets sideways): the scene on the left with the header over it, the
 *   questioning in a right-hand column, the banner lane bottom-left.
 * - split (the Duo's inner display upright, tablets upright): header and scene
 *   on top; dialogue and notebook side by side below, with a gap down the
 *   middle where the hinge is.
 * - desktop: the original side panels.
 *
 * The rule everywhere: no two overlays may cover each other, and every layout
 * can turn into any other while a case is running (a foldable opening).
 */
export type LayoutMode = "desktop" | "portrait" | "landscape" | "split";
export type SheetState = "peek" | "half" | "full";
export const SHEET_STATES: readonly SheetState[] = ["peek", "half", "full"];

/** Largest height of the sheet when peeking (the latest line only). */
export const PEEK_MAX = 132;
/** Smallest height the sheet is ever given. */
export const SHEET_MIN = 96;
/** Gap between stacked overlays. */
export const GAP = 6;

/** Widest screen that still gets a touch layout; wider is a desktop window. */
export const TOUCH_MAX_W = 1100;
/** Upright screens up to this width use the phone sheet; wider ones split. */
export const PHONE_MAX_W = 600;

export function layoutMode(width: number, height: number): LayoutMode {
  if (width > height) return height <= 480 || width <= TOUCH_MAX_W ? "landscape" : "desktop";
  if (width <= PHONE_MAX_W) return "portrait";
  return width <= TOUCH_MAX_W ? "split" : "desktop";
}

/** Which layouts show the notebook as a pill in the header (closed until asked). */
export function notebookIsPill(m: LayoutMode): boolean {
  return m === "portrait" || m === "landscape";
}

/** Heights (px) the sheet snaps to, given the space it may use. */
export function sheetHeights(viewportH: number, available: number): Record<SheetState, number> {
  const avail = Math.max(SHEET_MIN, Math.floor(available));
  return {
    peek: Math.min(PEEK_MAX, avail),
    half: Math.min(Math.round(viewportH * 0.46), avail),
    full: avail,
  };
}

/** The state whose height is nearest to where the drag ended. */
export function snapSheet(height: number, heights: Record<SheetState, number>): SheetState {
  let best: SheetState = "half";
  let bestD = Infinity;
  for (const s of SHEET_STATES) {
    const d = Math.abs(heights[s] - height);
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

/** A tap on the handle steps through the heights. */
export function nextSheet(s: SheetState): SheetState {
  return s === "peek" ? "half" : s === "half" ? "full" : "peek";
}

/** What the sheet should show when the situation changes (the player's own drag wins until then). */
export function autoSheet(o: { notebookOpen: boolean; questioning: boolean; inInterviewRoom: boolean }): SheetState {
  if (o.notebookOpen) return "peek";
  if (o.questioning || o.inInterviewRoom) return "half";
  return "peek";
}

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** True when two boxes share more than `tol` px in both directions. */
export function overlaps(a: Box, b: Box, tol = 0.5): boolean {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > tol && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tol;
}

/**
 * The portrait budget: where the banner lane starts and how tall the sheet
 * and the open notebook may be, so the stack header → notebook → banners →
 * (scene) → sheet never overlaps.
 */
export function portraitBudget(o: { viewportH: number; headerBottom: number; notebookBottom: number; bannerH: number; sheetH: number; safeBottom?: number }) {
  const bannerSpace = o.bannerH > 0 ? o.bannerH + GAP : 0;
  const bannerTop = Math.max(o.headerBottom, o.notebookBottom) + GAP;
  const sheetMax = Math.max(SHEET_MIN, Math.floor(o.viewportH - bannerTop - bannerSpace - GAP));
  const notebookMax = Math.max(120, Math.floor(o.viewportH - (o.headerBottom + GAP) - o.sheetH - bannerSpace - 2 * GAP));
  return { bannerTop, sheetMax, notebookMax };
}

/** One lane of banners: the walkthrough tip (pinned) plus one message at a time, the rest queued. */
export interface Banner {
  text: string;
  cls: string;
  ms: number;
}

export class BannerQueue {
  current: Banner | null = null;
  readonly pending: Banner[] = [];
  private timer: unknown = null;

  constructor(
    private readonly onChange: (current: Banner | null) => void,
    private readonly clock: { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void } = {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    },
    /** Messages kept waiting at most; older ones are dropped (they are stale by then). */
    private readonly maxPending = 2,
  ) {}

  show(text: string, ms = 3200, cls = ""): void {
    const b = { text, ms, cls };
    // The same message twice in a row says nothing new.
    if (this.current?.text === text || this.pending.some((p) => p.text === text)) return;
    // A broken lie or a hit takes the lane at once: it is the moment that matters, and the newest moment
    // replaces an older one (a story that just broke must not wait behind "it lands, but holds").
    if (cls && this.current) {
      this.pending.unshift(b);
      this.advance();
      return;
    }
    this.pending.push(b);
    // Too many waiting: the oldest plain message goes first; a moment is only dropped if nothing else can be.
    while (this.pending.length > this.maxPending) {
      const plain = this.pending.findIndex((p) => !p.cls);
      this.pending.splice(plain >= 0 ? plain : 0, 1);
    }
    if (!this.current) this.advance();
  }

  /** Drop everything (a new case, a closed screen). */
  clear(): void {
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = null;
    this.pending.length = 0;
    this.current = null;
    this.onChange(null);
  }

  private advance(): void {
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = null;
    this.current = this.pending.shift() ?? null;
    this.onChange(this.current);
    if (this.current) this.timer = this.clock.set(() => this.advance(), this.current.ms);
  }
}
