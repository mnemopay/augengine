/**
 * The close-up card: tapping an object opens its drawing full screen, with
 * one to three spots to look at closely. Each spot asks the rule engine
 * (`inspect`), which notes what is seen and may earn words for the board.
 * The card only draws; the rules decide.
 */
import { detailKey, type RoomObject } from "@mnemopay/augengine-detective";
import { ART_H, ART_W, clueArt, clueSvg } from "./clue-art.js";

export interface InspectOutcome {
  note: string;
  fresh: boolean;
  words: string[];
}

export interface ClueCardEls {
  overlay: HTMLElement;
  title: HTMLElement;
  art: HTMLElement;
  text: HTMLElement;
  details: HTMLElement;
  status: HTMLElement;
}

export class ClueCard {
  private obj: RoomObject | null = null;
  private inspected = new Set<string>();

  constructor(
    private readonly el: ClueCardEls,
    private readonly onInspect: (objectId: string, detailId: string) => InspectOutcome | null,
    private readonly onClose: () => void,
  ) {}

  get isOpen(): boolean {
    return this.el.overlay.classList.contains("show");
  }

  get objectId(): string | null {
    return this.isOpen ? this.obj?.id ?? null : null;
  }

  open(obj: RoomObject, inspected: readonly string[], intro: string): void {
    this.obj = obj;
    this.inspected = new Set(inspected);
    this.el.title.textContent = obj.name;
    this.el.text.textContent = obj.text;
    this.el.status.textContent = intro;
    this.render();
    this.el.overlay.classList.add("show");
    // Focus the first thing to look at, so keyboard and VoiceOver users land in the card.
    (this.el.details.querySelector("button:not(.done)") as HTMLElement | null)?.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.isOpen) return;
    this.el.overlay.classList.remove("show");
    this.onClose();
  }

  private look(detailId: string): void {
    const obj = this.obj;
    if (!obj) return;
    const out = this.onInspect(obj.id, detailId);
    if (!out) return;
    this.inspected.add(detailKey(obj.id, detailId));
    const words = out.words.length ? ` New for the board: ${out.words.join(", ")}.` : "";
    this.el.status.textContent = out.fresh ? `Noted.${words}` : "Already in your notebook.";
    this.el.status.classList.toggle("words", out.words.length > 0);
    this.render(detailId);
  }

  private render(justLooked?: string): void {
    const obj = this.obj!;
    const details = obj.details ?? [];
    const art = clueArt(obj.id);
    this.el.art.innerHTML = clueSvg(obj.id, obj.name);
    for (const d of details) {
      const at = art?.spots[d.id];
      if (!at) continue;
      const done = this.inspected.has(detailKey(obj.id, d.id));
      const b = document.createElement("button");
      b.className = `spot${done ? " done" : ""}${justLooked === d.id ? " just" : ""}`;
      b.style.left = `${(at[0] / ART_W) * 100}%`;
      b.style.top = `${(at[1] / ART_H) * 100}%`;
      b.dataset.testid = `spot-${d.id}`;
      b.setAttribute("aria-label", done ? `${d.label} (looked at)` : `Look closely: ${d.label}`);
      b.onclick = () => this.look(d.id);
      this.el.art.appendChild(b);
    }
    const list = this.el.details;
    list.innerHTML = "";
    for (const d of details) {
      const done = this.inspected.has(detailKey(obj.id, d.id));
      const b = document.createElement("button");
      b.className = `detail${done ? " done" : ""}`;
      b.dataset.testid = `detail-${d.id}`;
      b.innerHTML = `<span class="detail-label"></span><span class="detail-note"></span>`;
      (b.querySelector(".detail-label") as HTMLElement).textContent = `${done ? "✓ " : ""}${d.label}`;
      (b.querySelector(".detail-note") as HTMLElement).textContent = done ? d.note : "Tap to look closely";
      b.onclick = () => this.look(d.id);
      list.appendChild(b);
    }
  }
}
