/**
 * Both cases played through from a fresh start the way a player would, with
 * screenshots at the key steps and every line the game shows written to a
 * transcript (results/mechanics/transcript-<case>.txt) to read for anything
 * confusing, broken or inconsistent.
 *
 *   DETECTIVE_PORT=5215 npx playwright test --config playwright.config.ts e2e/playthrough.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, "..", "results", "mechanics");
mkdirSync(SHOTS, { recursive: true });

type Det = { busy: () => boolean; view: () => { accusation: { verdict: string } | null; notebook: Array<{ id: string }> }; layout: () => { overlaps: Array<[string, string]> } };
const det = (page: Page) => page.evaluate(() => (window as unknown as { __detective: Det }).__detective.view());

async function idle(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __detective: Det }).__detective.busy())).toBe(false);
}

class Play {
  lines: string[] = [];
  shot = 0;
  constructor(
    readonly page: Page,
    readonly caseId: string,
  ) {}

  async snap(name: string): Promise<void> {
    await this.page.waitForTimeout(500);
    const overlaps = await this.page.evaluate(() => (window as unknown as { __detective: Det }).__detective.layout().overlaps);
    expect(overlaps, `${name}: overlays cover each other`).toEqual([]);
    await this.page.screenshot({ path: join(SHOTS, `play-${this.caseId}-${String(++this.shot).padStart(2, "0")}-${name}.png`) });
  }

  async speech(prefix: string): Promise<void> {
    const who = (await this.page.locator("#speech .who").textContent()) ?? "";
    const line = (await this.page.getByTestId("speech-line").textContent()) ?? "";
    this.lines.push(`${prefix} | ${who}: ${line}`);
  }

  async panel(name: "rooms" | "notebook", open: boolean): Promise<void> {
    const t = this.page.getByTestId(`toggle-${name}`);
    if (!(await t.isVisible())) return;
    if ((await t.getAttribute("aria-expanded")) !== String(open)) await t.click();
  }

  async go(room: string): Promise<void> {
    await this.panel("rooms", true);
    await this.page.getByTestId(`room-${room}`).click();
    await this.speech(`move ${room}`);
  }

  async examineAll(): Promise<void> {
    await this.panel("rooms", true);
    const ids = await this.page.locator("#objects button").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.testid!));
    for (const id of ids) {
      await this.page.waitForTimeout(400); // a tap where the card's close button just was, within 300 ms, is dropped as a double tap
      await this.panel("rooms", true);
      await this.page.getByTestId(id).click();
      await expect(this.page.getByTestId("clue-card")).toBeVisible();
      this.lines.push(`examine ${id} | ${(await this.page.locator("#clue-title").textContent()) ?? ""}: ${(await this.page.locator("#clue-text").textContent()) ?? ""} [${(await this.page.getByTestId("clue-status").textContent()) ?? ""}]`);
      for (const d of await this.page.locator("#clue-details .detail").all()) {
        await d.click();
        this.lines.push(`  look ${(await d.locator(".detail-label").textContent()) ?? ""}: ${(await d.locator(".detail-note").textContent()) ?? ""} [${(await this.page.getByTestId("clue-status").textContent()) ?? ""}]`);
      }
      if (ids.indexOf(id) === 0) await this.snap(`card-${id.slice(4)}`);
      await this.page.getByTestId("clue-close").click();
    }
    await this.panel("rooms", false);
    await this.panel("notebook", false);
    await this.snap(`room-${ids[0]!.slice(4).split(".")[0]}`);
  }

  async askAll(suspect: string): Promise<void> {
    await this.page.getByTestId(`suspect-${suspect}`).click();
    await idle(this.page);
    await this.speech(`greet ${suspect}`);
    const chips = await this.page.locator("#chips .chip:not(.tool)").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.testid!));
    for (const c of chips) {
      // A player reads the answer before the next tap (and a second tap at one spot within 300 ms is dropped as a double tap).
      await this.page.waitForTimeout(400);
      await this.page.getByTestId(c).click();
      await idle(this.page);
      await this.speech(`ask ${suspect} ${c}`);
      const toast = this.page.getByTestId("toast");
      if (await toast.isVisible()) this.lines.push(`  banner: ${(await toast.textContent()) ?? ""}`);
    }
  }

  async show(suspect: string, evidence: string): Promise<void> {
    await this.page.getByTestId(`suspect-${suspect}`).click();
    await idle(this.page);
    const greeting = (await this.page.getByTestId("speech-line").textContent()) ?? "";
    await this.page.waitForTimeout(400);
    await this.page.getByTestId("show-evidence").click();
    // The evidence chip can appear right where "Show evidence" was: tap it like a person, not inside the double-tap window.
    await this.page.waitForTimeout(400);
    await this.page.getByTestId(`ev-chip-${evidence}`).click();
    await idle(this.page);
    expect((await this.page.getByTestId("speech-line").textContent()) ?? "", `showing ${evidence} to ${suspect} got an answer`).not.toBe(greeting);
    await idle(this.page);
    await this.speech(`show ${suspect} ${evidence}`);
  }

  async object(suspect: string, topic: string, evidence: string): Promise<void> {
    await this.panel("notebook", true);
    await this.page.getByTestId(`st-${suspect}-${topic}`).click();
    await this.page.getByTestId(`pick-${evidence}`).click();
    await this.page.getByTestId("present-against").click();
    await idle(this.page);
    await this.speech(`object ${suspect} ${topic} with ${evidence}`);
    const toast = this.page.getByTestId("toast");
    if (await toast.isVisible()) this.lines.push(`  banner: ${(await toast.textContent()) ?? ""}`);
  }

  async hint(): Promise<void> {
    await this.panel("rooms", true);
    await this.page.getByTestId("hint").click();
    await this.speech("hint");
  }

  async accuse(answers: Record<string, string>): Promise<string> {
    await this.panel("rooms", true);
    await this.page.getByTestId("accuse-open").click();
    for (const [blank, word] of Object.entries(answers)) {
      const b = this.page.getByTestId(`blank-${blank}`);
      if (!((await b.getAttribute("class")) ?? "").includes("selected")) await b.click();
      await this.page.getByTestId(`word-${word}`).click();
    }
    this.lines.push(`board | ${(await this.page.locator("#board-sentences").innerText()).replace(/\n+/g, " / ")}`);
    await this.snap("board");
    await this.page.getByTestId("acc-confirm").click();
    const headline = (await this.page.getByTestId("result-headline").textContent()) ?? "";
    this.lines.push(`verdict | ${headline}`);
    this.lines.push(`verdict body | ${(await this.page.locator("#result-body").innerText()).replace(/\n+/g, " / ")}`);
    await this.snap("verdict");
    return headline;
  }

  save(): void {
    writeFileSync(join(SHOTS, `transcript-${this.caseId}.txt`), this.lines.join("\n"));
  }
}

test("Wrenfield, played through at 390x844 from a fresh start", async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?offline=1&notour&case=wrenfield");
  const p = new Play(page, "wrenfield");
  await p.snap("intro");
  p.lines.push(`intro | ${(await page.locator("#intro-text").textContent()) ?? ""}`);
  await page.getByTestId("start").click();
  await p.speech("start");
  await p.hint();
  for (const room of ["dome", "library", "kitchen", "conservatory"]) {
    await p.go(room);
    await p.examineAll();
  }
  await p.go("parlour");
  await p.panel("rooms", false);
  for (const s of ["mara", "desmond", "ines", "teodor"]) await p.askAll(s);
  await p.snap("questioning");
  await p.object("desmond", "alibi", "C_GLOVE");
  await p.object("desmond", "alibi", "T_TEODOR_SAW_DESMOND");
  await p.snap("lie-broken");
  await p.show("mara", "C_WILL");
  await p.show("ines", "C_CABINET");
  await p.show("teodor", "C_LETTER");
  await p.show("desmond", "C_IOU");
  await p.panel("notebook", true);
  await p.snap("notebook");
  await p.panel("notebook", false);
  const headline = await p.accuse({ who: "p:desmond", means: "w_foxglove", vehicle: "w_flask", motive: "w_will" });
  p.save();
  expect(headline).toMatch(/^Case closed/);
  expect((await det(page)).accusation?.verdict).toBe("solved");
});

test("Dead Air, played through at 844x390 (sideways) from a fresh start", async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/?offline=1&notour&case=deadair");
  const p = new Play(page, "deadair");
  await expect.poll(async () => (await page.getByTestId("start").isVisible()) || (await page.getByTestId("unlock").isVisible())).toBe(true);
  await p.snap("intro-locked");
  p.lines.push(`intro | ${(await page.locator("#intro-text").textContent()) ?? ""}`);
  p.lines.push(`unlock note | ${(await page.locator("#unlock-note").textContent()) ?? ""}`);
  if (await page.getByTestId("unlock").isVisible()) {
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId("start")).toBeVisible();
    await page.waitForTimeout(400);
  }
  await page.getByTestId("start").click();
  await p.speech("start");
  for (const room of ["studio", "engineering", "office", "bandroom"]) {
    await p.go(room);
    await p.examineAll();
  }
  await p.go("lobby");
  await p.panel("rooms", false);
  for (const s of ["ebun", "kunle", "adaeze", "sammy"]) await p.askAll(s);
  await p.snap("questioning");
  await p.object("ebun", "alibi", "C_TAG");
  await p.object("ebun", "alibi", "T_SAMMY_SAW_EBUN");
  await p.snap("lie-broken");
  await p.show("kunle", "C_BENCH");
  await p.show("adaeze", "C_CONTRACT");
  await p.show("sammy", "C_SONGSHEET");
  await p.show("ebun", "C_LEDGER");
  await p.show("ebun", "C_LETTER");
  await p.show("kunle", "C_MEMO");
  const headline = await p.accuse({ who: "p:ebun", means: "w_spare", vehicle: "w_stand", motive: "w_money" });
  p.save();
  expect(headline).toMatch(/^Case closed/);
  expect((await det(page)).accusation?.verdict).toBe("solved");
});
