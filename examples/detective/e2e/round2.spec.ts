/**
 * Round 2 checks on phone and foldable sizes: the layout never stacks one
 * overlay over another, a clue close-up, a successful "present against", a
 * solve, and the iPhone Duo opening mid-case. Screenshots go to
 * results/round2/ (and results/round2/duo/).
 *
 *   DETECTIVE_PORT=5195 npx playwright test --config playwright.config.ts e2e/round2.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, "..", "results", "round2");
const DUO = join(SHOTS, "duo");
mkdirSync(DUO, { recursive: true });

type LayoutInfo = { mode: string; sheet: string; overlaps: Array<[string, string]> };
const layoutInfo = (page: Page) => page.evaluate(() => (window as unknown as { __detective: { layout: () => LayoutInfo } }).__detective.layout());

async function noOverlaps(page: Page, where: string): Promise<LayoutInfo> {
  await page.waitForTimeout(350); // let the ResizeObserver budgets settle
  const info = await layoutInfo(page);
  expect(info.overlaps, `${where}: overlays cover each other`).toEqual([]);
  return info;
}

async function start(page: Page, w: number, h: number): Promise<void> {
  await page.setViewportSize({ width: w, height: h });
  await page.goto("/?offline=1&notour&case=wrenfield");
  await page.getByTestId("start").click();
}

async function roomsOpen(page: Page): Promise<void> {
  const expanded = await page.getByTestId("toggle-rooms").getAttribute("aria-expanded");
  if (expanded === "false") await page.getByTestId("toggle-rooms").click();
}

async function goTo(page: Page, room: string): Promise<void> {
  await roomsOpen(page);
  await page.getByTestId(`room-${room}`).click();
}

/** Examine an object, look at the given details on its card, close it. */
async function inspect(page: Page, obj: string, details: string[], shot?: string): Promise<void> {
  await roomsOpen(page);
  await page.getByTestId(`obj-${obj}`).click();
  await expect(page.getByTestId("clue-card")).toBeVisible();
  for (const d of details) await page.getByTestId(`spot-${d}`).click();
  if (shot) await page.screenshot({ path: shot });
  await page.getByTestId("clue-close").click();
  await expect(page.getByTestId("clue-card")).toBeHidden();
}

async function askChip(page: Page, suspect: string, topic: string): Promise<void> {
  await page.getByTestId(`suspect-${suspect}`).click();
  await expect(page.getByTestId("show-evidence")).toBeEnabled();
  await page.getByTestId(`chip-${topic}`).click();
  await expect(page.getByTestId("show-evidence")).toBeEnabled();
}

async function notebookOpen(page: Page, open: boolean): Promise<void> {
  const t = page.getByTestId("toggle-notebook");
  if (!(await t.isVisible())) return; // split layout: always open
  if ((await t.getAttribute("aria-expanded")) !== String(open)) await t.click();
}

async function presentAgainst(page: Page, suspect: string, topic: string, evidence: string): Promise<void> {
  await notebookOpen(page, true);
  await page.getByTestId(`st-${suspect}-${topic}`).click();
  await page.getByTestId(`pick-${evidence}`).click();
  await page.getByTestId("present-against").click();
  await expect(page.getByTestId("show-evidence")).toBeEnabled();
}

test("390x844: Wrenfield through a clue card, a successful present-against, and a solve", async ({ page }) => {
  await start(page, 390, 844);
  expect((await noOverlaps(page, "start")).mode).toBe("portrait");
  await page.screenshot({ path: join(SHOTS, "01-start-390x844.png") });

  await goTo(page, "kitchen");
  await inspect(page, "kitchen.cabinet", ["foxglove", "valerian"], join(SHOTS, "02-clue-card-cabinet-390x844.png"));
  await expect(page.getByTestId("nb-C_CABINET")).toHaveCount(1);
  await goTo(page, "dome");
  await inspect(page, "dome.flask", ["residue"]);
  await goTo(page, "library");
  await inspect(page, "library.drawer", ["date"]);
  await goTo(page, "conservatory");
  await inspect(page, "conservatory.planter", ["stain"]);
  await noOverlaps(page, "searched");

  await goTo(page, "parlour");
  await askChip(page, "teodor", "suspect:desmond");
  await askChip(page, "desmond", "alibi");
  const q = await noOverlaps(page, "questioning");
  expect(q.sheet).toBe("half");
  await page.screenshot({ path: join(SHOTS, "03-questioning-390x844.png") });

  // Sheet: drag down to a peek, then tap back up.
  const handle = page.getByTestId("sheet-handle");
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 300, { steps: 6 });
  await page.mouse.up();
  expect((await noOverlaps(page, "peek")).sheet).toBe("peek");
  await page.screenshot({ path: join(SHOTS, "04-sheet-peek-390x844.png") });
  await handle.click();
  expect((await layoutInfo(page)).sheet).toBe("half");

  // Notebook open: statements, the present bar; nothing overlaps.
  await notebookOpen(page, true);
  await noOverlaps(page, "notebook open");
  await page.getByTestId("st-desmond-alibi").click();
  await page.getByTestId("pick-C_GLOVE").click();
  await page.screenshot({ path: join(SHOTS, "05-present-against-390x844.png") });
  await page.getByTestId("present-against").click();
  await expect(page.getByTestId("show-evidence")).toBeEnabled();
  await expect(page.getByTestId("toast")).toContainText("holds to the story", { timeout: 12_000 });
  await presentAgainst(page, "desmond", "alibi", "T_TEODOR_SAW_DESMOND");
  await expect(page.getByTestId("toast")).toContainText(/story breaks/, { timeout: 12_000 });
  await page.screenshot({ path: join(SHOTS, "06-objection-cracked-390x844.png") });
  const view = await page.evaluate(() => (window as unknown as { __detective: { view: () => { cracked: Record<string, string[]> } } }).__detective.view());
  expect(view.cracked.desmond).toContain("alibi");
  await noOverlaps(page, "after crack");

  // A wrong objection costs a pip.
  await presentAgainst(page, "teodor", "suspect:desmond", "C_FLASK");
  await expect(page.getByTestId("toast")).toContainText("doesn't contradict", { timeout: 12_000 });
  await notebookOpen(page, true);
  await expect(page.getByTestId("credibility")).toHaveAttribute("aria-label", "Credibility 2 of 3");

  // Build the case on the board and solve it.
  await notebookOpen(page, false);
  await roomsOpen(page);
  await page.getByTestId("accuse-open").click();
  await page.getByTestId("blank-who").click();
  await page.getByTestId("word-p:desmond").click();
  await page.getByTestId("word-w_foxglove").click();
  await page.getByTestId("word-w_flask").click();
  await page.getByTestId("word-w_will").click();
  await page.screenshot({ path: join(SHOTS, "07-board-390x844.png") });
  await page.getByTestId("acc-confirm").click();
  await expect(page.getByTestId("result-headline")).toContainText("Case closed", { timeout: 12_000 });
  await page.screenshot({ path: join(SHOTS, "08-solved-390x844.png") });
});

test("every size: no overlapping overlays while questioning (phones, iPhone Duo, landscape)", async ({ page }) => {
  const sizes: Array<[number, number, string, string]> = [
    [390, 844, "portrait", SHOTS],
    [375, 667, "portrait", SHOTS],
    [844, 390, "landscape", SHOTS],
    [466, 678, "portrait", DUO],
    [678, 466, "landscape", DUO],
    [669, 951, "split", DUO],
    [951, 669, "landscape", DUO],
  ];
  for (const [w, h, mode, dir] of sizes) {
    await start(page, w, h);
    expect((await noOverlaps(page, `${w}x${h} start`)).mode).toBe(mode);
    await goTo(page, "kitchen");
    await inspect(page, "kitchen.cabinet", ["foxglove"], join(dir, `clue-${w}x${h}.png`));
    await goTo(page, "parlour");
    await askChip(page, "desmond", "alibi");
    await noOverlaps(page, `${w}x${h} questioning`);
    await page.screenshot({ path: join(dir, `questioning-${w}x${h}.png`) });
    await notebookOpen(page, true);
    await noOverlaps(page, `${w}x${h} notebook`);
    await page.screenshot({ path: join(dir, `notebook-${w}x${h}.png`) });
    // The dialogue is wide enough to read everywhere.
    const d = (await page.locator("#dialogue").boundingBox())!;
    expect(d.width, `${w}x${h} dialogue width`).toBeGreaterThanOrEqual(Math.min(300, w - 16));
    await page.evaluate(() => localStorage.clear());
  }
});

test("iPhone Duo opens mid-case: 466x678 → 669x951 → 951x669 keeps the case and the layout clean", async ({ page }) => {
  await start(page, 466, 678);
  await goTo(page, "conservatory");
  await inspect(page, "conservatory.planter", ["stain", "glove"]);
  await goTo(page, "parlour");
  await askChip(page, "desmond", "alibi");
  const before = await page.evaluate(() => (window as unknown as { __detective: { view: () => { notebook: unknown[]; turn: number } } }).__detective.view());
  await page.screenshot({ path: join(DUO, "resize-1-outer-466x678.png") });
  await page.setViewportSize({ width: 669, height: 951 });
  const opened = await noOverlaps(page, "opened");
  expect(opened.mode).toBe("split");
  await page.screenshot({ path: join(DUO, "resize-2-inner-669x951.png") });
  const after = await page.evaluate(() => (window as unknown as { __detective: { view: () => { notebook: unknown[]; turn: number } } }).__detective.view());
  expect(after.turn).toBe(before.turn);
  expect(after.notebook).toEqual(before.notebook);
  // Still mid-conversation: the chips are there and work.
  await expect(page.getByTestId("show-evidence")).toBeEnabled();
  await presentAgainst(page, "desmond", "alibi", "C_GLOVE");
  await noOverlaps(page, "inner after present");
  await page.setViewportSize({ width: 951, height: 669 });
  expect((await noOverlaps(page, "flat")).mode).toBe("landscape");
  await page.screenshot({ path: join(DUO, "resize-3-inner-951x669.png") });
  await page.setViewportSize({ width: 466, height: 678 });
  expect((await noOverlaps(page, "closed again")).mode).toBe("portrait");
  await page.screenshot({ path: join(DUO, "resize-4-outer-again-466x678.png") });
});
