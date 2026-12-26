/**
 * The notebook: what you found (with what you noted on each close-up), what
 * each suspect told you, and the "present against" bar. Pick one statement and
 * one piece of evidence, then Present: the rule engine (`contradict`) decides
 * whether it contradicts what they said.
 */
import { MAX_CREDIBILITY, caseOf, credibilityOf, detailKey, noObjectionsLeft, type CaseDef, type EvidenceId, type GameState, type SuspectId, type Topic } from "@mnemopay/augengine-detective";

export interface NotebookSelection {
  statement: { suspect: SuspectId; topic: Topic } | null;
  evidence: EvidenceId | null;
}

export interface NotebookEls {
  count: HTMLElement;
  list: HTMLElement;
  statements: HTMLElement;
  statementsHead: HTMLElement;
  bar: HTMLElement;
}

export interface NotebookHandlers {
  select: (sel: NotebookSelection) => void;
  present: () => void;
  look: (objectId: string) => void;
}

/** A short label for what a statement was about. */
export function topicLabel(c: CaseDef, topic: Topic): string {
  if (topic === "alibi") return "Where they were";
  if (topic === "time") return "Times";
  if (topic === "victim") return `About ${c.victim.short ?? c.victim.name}`;
  if (topic === "motive") return "Who'd want this";
  if (topic.startsWith("suspect:")) return `About ${c.suspects[topic.slice(8)]?.name.split(" ")[0] ?? "someone"}`;
  if (topic.startsWith("room:")) return c.rooms.find((r) => r.id === topic.slice(5))?.name ?? "A room";
  if (topic.startsWith("clue:")) return `Shown: ${c.evidence[topic.slice(5)]?.name ?? "evidence"}`;
  return "";
}

/** Can the Present button fire? */
export function presentReady(sel: NotebookSelection, state: GameState, interviewRoom: string): { ok: boolean; why: string } {
  if (!sel.statement) return { ok: false, why: "Pick a statement below." };
  if (!sel.evidence) return { ok: false, why: "Now pick the evidence that contradicts it." };
  if (state.room !== interviewRoom) return { ok: false, why: "Go back to where the suspects wait to present it." };
  if (credibilityOf(state) <= 0) return { ok: false, why: noObjectionsLeft(state, caseOf(state)) };
  return { ok: true, why: "" };
}

export function renderNotebook(el: NotebookEls, c: CaseDef, state: GameState, sel: NotebookSelection, fresh: ReadonlySet<EvidenceId>, h: NotebookHandlers): void {
  el.count.textContent = String(state.notebook.length);
  const inspected = new Set(state.inspected ?? []);
  const notesFor = (objectId: string) =>
    (c.objects.find((o) => o.id === objectId)?.details ?? []).filter((d) => inspected.has(detailKey(objectId, d.id))).map((d) => d.note);

  // ── evidence, newest first ──
  const ul = el.list;
  ul.innerHTML = "";
  if (state.notebook.length === 0) ul.innerHTML = '<li class="empty">Nothing yet. Search the rooms.</li>';
  for (const e of [...state.notebook].reverse()) {
    const ev = c.evidence[e]!;
    const li = document.createElement("li");
    li.className = `${e.startsWith("T_") ? "testimony" : ""}${fresh.has(e) ? " fresh" : ""}${sel.evidence === e ? " picked" : ""}`;
    li.dataset.testid = `nb-${e}`;
    const pick = document.createElement("button");
    pick.className = "nb-pick";
    pick.dataset.testid = `pick-${e}`;
    pick.setAttribute("aria-pressed", String(sel.evidence === e));
    pick.innerHTML = `<span class="name"></span><span class="text"></span>`;
    (pick.querySelector(".name") as HTMLElement).textContent = ev.name;
    (pick.querySelector(".text") as HTMLElement).textContent = ev.text;
    pick.onclick = () => h.select({ ...sel, evidence: sel.evidence === e ? null : e });
    li.appendChild(pick);
    const obj = c.objects.find((o) => o.clue === e);
    if (obj) {
      const notes = notesFor(obj.id);
      if (notes.length) {
        const nl = document.createElement("ul");
        nl.className = "notes";
        for (const n of notes) {
          const x = document.createElement("li");
          x.textContent = n;
          nl.appendChild(x);
        }
        li.appendChild(nl);
      }
      const again = document.createElement("button");
      again.className = "link";
      again.dataset.testid = `look-${obj.id}`;
      again.textContent = notes.length < (obj.details?.length ?? 0) ? "Look closer" : "Look again";
      again.onclick = () => h.look(obj.id);
      li.appendChild(again);
    }
    ul.appendChild(li);
  }
  // Close looks at things that aren't clues still go in the notebook.
  const plain = c.objects.filter((o) => !o.clue).flatMap((o) => notesFor(o.id).map((n) => ({ o, n })));
  if (plain.length) {
    const li = document.createElement("li");
    li.className = "observations";
    li.innerHTML = `<span class="name">Also noted</span>`;
    const nl = document.createElement("ul");
    nl.className = "notes";
    for (const { o, n } of plain) {
      const x = document.createElement("li");
      x.textContent = `${o.name}: ${n}`;
      nl.appendChild(x);
    }
    li.appendChild(nl);
    ul.appendChild(li);
  }

  // ── statements, by suspect ──
  const sl = el.statements;
  sl.innerHTML = "";
  const all = state.statements ?? [];
  el.statementsHead.hidden = false;
  if (all.length === 0) sl.innerHTML = '<li class="empty">What the suspects tell you appears here. Catch one in a lie by presenting evidence against it.</li>';
  for (const sid of c.suspectOrder) {
    const mine = all.filter((s) => s.suspect === sid);
    if (!mine.length) continue;
    const group = document.createElement("li");
    group.className = "who-group";
    group.innerHTML = `<span class="who"></span>`;
    (group.querySelector(".who") as HTMLElement).textContent = c.suspects[sid]!.name;
    const gl = document.createElement("ul");
    for (const st of [...mine].sort((a, b) => b.turn - a.turn)) {
      const li = document.createElement("li");
      const picked = sel.statement?.suspect === sid && sel.statement.topic === st.topic;
      li.className = `statement${st.broken ? " broken" : ""}${picked ? " picked" : ""}`;
      const b = document.createElement("button");
      b.className = "nb-pick";
      b.dataset.testid = `st-${sid}-${st.topic}`;
      b.disabled = st.broken;
      b.setAttribute("aria-pressed", String(picked));
      b.innerHTML = `<span class="topic"></span><span class="text"></span>`;
      (b.querySelector(".topic") as HTMLElement).textContent = `${topicLabel(c, st.topic)}${st.broken ? " · broken" : ""}`;
      (b.querySelector(".text") as HTMLElement).textContent = `“${st.text}”`;
      b.onclick = () => h.select({ ...sel, statement: picked ? null : { suspect: sid, topic: st.topic } });
      li.appendChild(b);
      gl.appendChild(li);
    }
    group.appendChild(gl);
    sl.appendChild(group);
  }

  // ── present-against bar ──
  const bar = el.bar;
  bar.innerHTML = "";
  bar.hidden = all.length === 0;
  if (bar.hidden) return;
  const ready = presentReady(sel, state, c.interviewRoom);
  const st = sel.statement ? all.find((s) => s.suspect === sel.statement!.suspect && s.topic === sel.statement!.topic) : null;
  const line = document.createElement("div");
  line.className = "present-line";
  line.textContent = st
    ? `${c.suspects[st.suspect]!.name.split(" ")[0]}: “${st.text.length > 70 ? `${st.text.slice(0, 68)}…` : st.text}”${sel.evidence ? ` ← ${c.evidence[sel.evidence]!.name}` : ""}`
    : sel.evidence
      ? `${c.evidence[sel.evidence]!.name} — against which statement?`
      : "Present against a statement: pick what they said and what proves it wrong.";
  bar.appendChild(line);
  const row = document.createElement("div");
  row.className = "present-row";
  const pips = document.createElement("span");
  pips.className = "pips";
  const cred = credibilityOf(state);
  pips.setAttribute("aria-label", `Credibility ${cred} of ${MAX_CREDIBILITY}`);
  pips.title = "Credibility: a wrong objection costs one; each new find earns one back.";
  pips.dataset.testid = "credibility";
  for (let i = 0; i < MAX_CREDIBILITY; i++) {
    const p = document.createElement("span");
    if (i < cred) p.className = "on";
    pips.appendChild(p);
  }
  const why = document.createElement("span");
  why.className = "present-why";
  why.textContent = ready.why;
  const go = document.createElement("button");
  go.className = "primary";
  go.dataset.testid = "present-against";
  go.textContent = "Present";
  go.disabled = !ready.ok;
  go.onclick = () => h.present();
  row.append(pips, why, go);
  bar.appendChild(row);
}
