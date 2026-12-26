/**
 * When to ask for an App Store rating: only in the native app, only after a
 * case is solved by the player (not after a miss, a closed case or giving
 * up), and at most once per app version. Apple decides whether the sheet
 * actually appears (it is shown at most three times a year).
 */
export interface KV {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const REVIEW_KEY = "midnight-casebook:review-asked-version";

export function shouldAskForReview(o: { native: boolean; verdict: string; revealed: boolean; version: string; askedFor: string | null }): boolean {
  return o.native && o.verdict === "solved" && !o.revealed && !!o.version && o.askedFor !== o.version;
}

/**
 * The rating sheet waits a moment after the verdict appears. When the moment
 * comes it may only appear if the player is still looking at that solved
 * case: never over a new night they already started (mid-case).
 */
export function stillOnSolvedCase(o: { solvedState: unknown; currentState: unknown; verdictShowing: boolean }): boolean {
  return o.verdictShowing && o.solvedState === o.currentState;
}

/** Ask once for this version if the moment is right. Returns true if the request was made. */
export async function maybeAskForReview(
  o: { native: boolean; verdict: string; revealed: boolean; version: string },
  store: KV,
  request: () => Promise<void>,
): Promise<boolean> {
  if (!shouldAskForReview({ ...o, askedFor: store.get(REVIEW_KEY) })) return false;
  // Record first: a failing plugin must not turn into a prompt on every solve.
  store.set(REVIEW_KEY, o.version);
  try {
    await request();
  } catch {
    /* the plugin is missing or the platform said no; nothing to do */
  }
  return true;
}

/** localStorage, or nothing (private mode). */
export const localKV: KV = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* best effort */
    }
  },
};
