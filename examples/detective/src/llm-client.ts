/**
 * Browser side of dialogue. Sends only the rule-engine context to our own
 * server (never a key, never free-form prompts), streams the reply, then runs
 * the guardrail. Falls back to the offline gist whenever anything is off.
 */
import { finalizeLine, validateLine, type DialogueContext } from "@mnemopay/augengine-detective";
import { API_BASE } from "./api-base.js";

export type DialogueMode = "llm" | "offline";

let resting = false;

/** True once the server said the storyteller is resting; the rest of the session stays offline. */
export function isResting(): boolean {
  return resting;
}

/** Tests only. */
export function resetResting(): void {
  resting = false;
}

const NOTE_ID = "dtv-resting-note";
function showRestingNote(): void {
  if (typeof document === "undefined" || document.getElementById(NOTE_ID)) return;
  const el = document.createElement("div");
  el.id = NOTE_ID;
  el.setAttribute("role", "status");
  el.textContent = "The storyteller is resting. The suspects will answer from their notes for now.";
  el.style.cssText =
    "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:50;padding:8px 14px;border-radius:6px;" +
    "background:rgba(20,16,12,.92);color:#e8dcc4;font:13px/1.4 Georgia,serif;border:1px solid #6b5a3e;max-width:90vw;text-align:center";
  document.body.appendChild(el);
}

function goResting(): void {
  resting = true;
  showRestingNote();
}

/** How long the health check may take before the game settles on scripted lines (it gates nothing else). */
export const HEALTH_TIMEOUT_MS = 4_000;
/** How long a voiced line may take, first byte to last, before the scripted line is shown instead. */
export const CHAT_TIMEOUT_MS = 12_000;

/** fetch with a deadline: aborts the request when the time is up (works where AbortSignal.timeout doesn't). */
async function fetchWithin(url: string, init: RequestInit, ms: number): Promise<{ res: Response; ac: AbortController; timer: ReturnType<typeof setTimeout> }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    return { res, ac, timer };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

export async function detectMode(forceOffline: boolean, timeoutMs = HEALTH_TIMEOUT_MS): Promise<DialogueMode> {
  if (forceOffline) return "offline";
  try {
    const { res: r, timer } = await fetchWithin(`${API_BASE}/api/detective/health`, { cache: "no-store" }, timeoutMs);
    clearTimeout(timer);
    if (!r.ok) return "offline";
    const j = (await r.json()) as { llm?: boolean; resting?: string | null };
    if (!j.llm && j.resting && j.resting !== "no key") goResting();
    return j.llm ? "llm" : "offline";
  } catch {
    return "offline";
  }
}

export interface SpokenLine {
  text: string;
  source: "llm" | "offline";
  rejected: string[];
}

/**
 * What of a streaming reply may be shown yet: only whole words (a half-typed
 * word can't spell out a name or a clue before the guardrail sees it), and
 * only while everything so far passes the guardrail. Once any prefix fails,
 * nothing more is shown until the final line (which will be the scripted one).
 */
export class PartialGate {
  private failed = false;
  private last = "";
  constructor(private readonly ctx: DialogueContext) {}
  /** The text to display for `acc` streamed so far, or null to leave the display as it is. */
  next(acc: string): string | null {
    if (this.failed) return null;
    const cut = acc.search(/\s\S*$/);
    const whole = (cut >= 0 ? acc.slice(0, cut) : "").trim();
    if (!whole) return null;
    if (whole === this.last) return null;
    if (!validateLine(whole, this.ctx).ok) {
      this.failed = true;
      return null;
    }
    this.last = whole;
    return whole;
  }
}

/** Streams guarded partial text to `onPartial`; resolves with the guarded final line. Never throws, never hangs past the timeout. */
export async function speak(
  ctx: DialogueContext,
  mode: DialogueMode,
  sessionId: string,
  onPartial: (text: string) => void,
  timeoutMs = CHAT_TIMEOUT_MS,
): Promise<SpokenLine> {
  if (mode === "offline" || resting) {
    const f = finalizeLine(null, ctx);
    return { text: f.text, source: "offline", rejected: [] };
  }
  let acc = "";
  const gate = new PartialGate(ctx);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { res, timer: t } = await fetchWithin(`${API_BASE}/api/detective/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-dtv-session": sessionId },
      body: JSON.stringify({
        caseId: ctx.utterance.caseId,
        suspect: ctx.utterance.suspect,
        gist: ctx.utterance.gist,
        topic: ctx.utterance.topic,
        playerText: ctx.playerText,
        notebook: ctx.notebook,
        memoryLine: ctx.memoryLine,
      }),
    }, timeoutMs);
    timer = t;
    if (res.status === 429) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (j.error === "resting") goResting();
    }
    if (!res.ok || !res.body) throw new Error(String(res.status));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      acc += dec.decode(value, { stream: true });
      const show = gate.next(acc);
      if (show !== null) onPartial(show);
    }
  } catch (err) {
    const f = finalizeLine(null, ctx);
    return { text: f.text, source: "offline", rejected: [(err as Error)?.name === "AbortError" ? "timeout" : "network"] };
  } finally {
    clearTimeout(timer);
  }
  const f = finalizeLine(acc, ctx);
  return { text: f.text, source: f.source, rejected: f.validation && !f.validation.ok ? f.validation.reasons : [] };
}
