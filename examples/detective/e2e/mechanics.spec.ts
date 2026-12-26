/**
 * Mechanics audit in a real browser (MECHANICS.md has the table):
 * picking in the 3D view at every phone and iPhone Duo size, every control
 * reachable, the drag sheet, the objection stamp never blocking taps, no
 * double submits, resizing mid-action, back / close, keyboard and labels,
 * sound and haptics tied to the right events, no stuck overlays, and heap
 * and frame budgets across repeated room changes and restarts.
 *
 *   DETECTIVE_PORT=5215 npx playwright test --config playwright.config.ts e2e/mechanics.spec.ts
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, "..", "results", "mechanics");
mkdirSync(SHOTS, { recursive: true });

export const SIZES: Array<[number, number, string]> = [
  [390, 844, "iphone"],
  [375, 667, "iphone-se"],
  [844, 390, "iphone-landscape"],
  [466, 678, "duo-outer"],
  [678, 466, "duo-outer-landscape"],
  [669, 951, "duo-inner"],
  [951, 669, "duo-inner-landscape"],
];

type Detective = {
  view: () => { room: { id: string }; turn: number; notebook: Array<{ id: string }>; statements: Array<{ suspect: string; topic: string; broken: boolean }>; credibility: number; accusations: { made: number } };
  screenPointOf: (id: string) => { x: number; y: number } | null;
  layout: () => { mode: string; sheet: string; overlaps: Array<[string, string]> };
  events: () => { sounds: string[]; haptics: string[] };
  busy: () => boolean;
  perf: () => { frames: number; p50: number; p95: number; max: number; fps: number };
};
const view = (page: Page) => page.evaluate(() => (window as unknown as { __detective: Detective }).__detective.view());
const events = (page: Page) => page.evaluate(() => (window as unknown as { __detective: Detective }).__detective.events());

async function start(page: Page, w: number, h: number, caseId = "wrenfield"): Promise<void> {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`/?offline=1&notour&case=${caseId}`);
  await beginSelected(page);
}

/** On the case screen: Begin (free or owned), or Unlock first (the paid case on a fresh device; the web stub unlocks free). */
async function beginSelected(page: Page): Promise<void> {
  // The screen re-renders after the store answers: wait until it has settled on one of the two.
  await expect.poll(async () => (await page.getByTestId("start").isVisible()) || (await page.getByTestId("unlock").isVisible())).toBe(true);
  // Paced like a person: the case screen scrolls, and a tap landing where the last one did within 300 ms is dropped as a double tap.
  await page.waitForTimeout(400);
  if (await page.getByTestId("unlock").isVisible()) {
    await page.getByTestId("unlock").click();
    await expect(page.getByTestId("start")).toBeVisible();
    await page.waitForTimeout(400);
  }
  await page.getByTestId("start").click();
  await expect(page.locator("#intro")).toBeHidden();
}

async function roomsOpen(page: Page, open = true): Promise<void> {
  const t = page.getByTestId("toggle-rooms");
  if (!(await t.isVisible())) return;
  if ((await t.getAttribute("aria-expanded")) !== String(open)) await t.click();
}

async function notebookOpen(page: Page, open: boolean): Promise<void> {
  const t = page.getByTestId("toggle-notebook");
  if (!(await t.isVisible())) return;
  if ((await t.getAttribute("aria-expanded")) !== String(open)) await t.click();
}

async function goTo(page: Page, room: string): Promise<void> {
  await roomsOpen(page);
  await page.getByTestId(`room-${room}`).click();
  await expect.poll(async () => (await view(page)).room.id).toBe(room);
}

/** Is this client point on the canvas itself (not under a panel)? */
async function onCanvas(page: Page, p: { x: number; y: number }): Promise<boolean> {
  return page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return !!el && el.id === "game";
  }, p);
}

const CASE_OBJECTS: Record<string, Record<string, Array<[string, string]>>> = {
  wrenfield: {
    dome: [["dome.flask", "Tea flask"], ["dome.log", "Observation log"], ["dome.desk", "Crumpled letter"], ["dome.telescope", "Telescope"]],
    library: [["library.drawer", "Desk drawer"], ["library.coat", "Coat on the chair"], ["library.fire", "Fireplace"]],
    kitchen: [["kitchen.cabinet", "Herb cabinet"], ["kitchen.note", "Note on the counter"], ["kitchen.kettle", "Kettle"]],
    conservatory: [["conservatory.planter", "Planter by the door"], ["conservatory.orchids", "Orchids"]],
  },
  deadair: {
    studio: [["studio.mic", "Microphone stand"], ["studio.runsheet", "Running order"], ["studio.jacket", "Jacket on the chair"], ["studio.turntable", "Turntable"]],
    engineering: [["engineering.bench", "Repair bench"], ["engineering.rack", "Transmitter rack"], ["engineering.ladder", "Roof ladder"]],
    office: [["office.ledger", "Advertising ledger"], ["office.memo", "Memo on Femi's desk"], ["office.basket", "Ebun's wastepaper basket"], ["office.typewriter", "Typewriter"]],
    bandroom: [["bandroom.case", "Music case"], ["bandroom.piano", "Sheet music on the piano"], ["bandroom.window", "Window"]],
  },
};
const SUSPECTS: Record<string, string[]> = { wrenfield: ["mara", "desmond", "ines", "teodor"], deadair: ["ebun", "kunle", "adaeze", "sammy"] };
const INTERVIEW: Record<string, string> = { wrenfield: "parlour", deadair: "lobby" };

for (const caseId of ["wrenfield", "deadair"]) {
  test(`picking: ${caseId}: a tap on every object and portrait hits that one, at every phone and Duo size`, async ({ page }) => {
    test.setTimeout(600_000);
    const report: string[] = [];
    for (const [w, h, label] of SIZES) {
      await start(page, w, h, caseId);
      for (const [room, objs] of Object.entries(CASE_OBJECTS[caseId]!)) {
        await goTo(page, room);
        // Panels a player would close to look at the room: the room list (touch layouts) and the notebook pill.
        if (w <= 1100) await roomsOpen(page, false);
        await notebookOpen(page, false);
        await page.waitForTimeout(250);
        for (const [obj, name] of objs) {
          const pt = await page.evaluate((id) => (window as unknown as { __detective: Detective }).__detective.screenPointOf(id), `obj.${obj}`);
          if (!pt || pt.x < 0 || pt.y < 0 || pt.x > w || pt.y > h) {
            report.push(`${label} ${obj}: off screen`);
            continue;
          }
          if (!(await onCanvas(page, pt))) {
            report.push(`${label} ${obj}: under a panel at ${Math.round(pt.x)},${Math.round(pt.y)}`);
            continue;
          }
          const rf = await page.evaluate(() => (window as unknown as { __detective: { roomFit: () => unknown } }).__detective.roomFit());
          if (obj === objs[0]![0]) report.push(`${label} ${room} fit ${JSON.stringify(rf)}`);
          await page.mouse.click(pt.x, pt.y);
          await expect(page.getByTestId("clue-card"), `${label} ${obj}`).toBeVisible();
          await expect(page.locator("#clue-title")).toHaveText(name);
          await page.getByTestId("clue-close").click();
          await expect(page.getByTestId("clue-card")).toBeHidden();
          report.push(`${label} ${obj}: hit`);
        }
      }
      await goTo(page, INTERVIEW[caseId]!);
      if (w <= 1100) await roomsOpen(page, false);
      await notebookOpen(page, false);
      await page.waitForTimeout(250);
      for (const sid of SUSPECTS[caseId]!) {
        const pt = await page.evaluate((id) => (window as unknown as { __detective: Detective }).__detective.screenPointOf(id), `head.${sid}`);
        if (!pt || !(await onCanvas(page, pt))) {
          report.push(`${label} ${sid}: ${pt ? "under a panel" : "off screen"}`);
          continue;
        }
        await page.mouse.click(pt.x, pt.y);
        await expect(page.getByTestId(`suspect-${sid}`), `${label} ${sid}`).toHaveClass(/active/);
        await expect(page.getByTestId("show-evidence")).toBeEnabled();
        report.push(`${label} ${sid}: hit`);
        // Back to the wide shot of the room for the next portrait.
        await goTo(page, Object.keys(CASE_OBJECTS[caseId]!)[0]!);
        await goTo(page, INTERVIEW[caseId]!);
        if (w <= 1100) await roomsOpen(page, false);
        await notebookOpen(page, false);
        await page.waitForTimeout(200);
      }
      await page.screenshot({ path: join(SHOTS, `pick-${caseId}-${label}.png`) });
    }
    writeFileSync(join(SHOTS, `pick-${caseId}.txt`), report.join("\n"));
    const misses = report.filter((r) => !r.endsWith(": hit") && !r.includes(" fit {"));
    expect(misses, misses.join("\n")).toEqual([]);
  });
}

// ── shared helpers for the play tests ─────────────────────────────────
async function idle(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __detective: Detective }).__detective.busy())).toBe(false);
}

async function examine(page: Page, obj: string): Promise<void> {
  await roomsOpen(page);
  await page.getByTestId(`obj-${obj}`).click();
  await expect(page.getByTestId("clue-card")).toBeVisible();
  for (const d of await page.locator("#clue-details .detail").all()) await d.click();
  await page.getByTestId("clue-close").click();
  await expect(page.getByTestId("clue-card")).toBeHidden();
}

async function askChip(page: Page, suspect: string, topic: string): Promise<void> {
  await page.getByTestId(`suspect-${suspect}`).click();
  await idle(page);
  await page.getByTestId(`chip-${topic}`).click();
  await idle(page);
}

async function presentAgainst(page: Page, suspect: string, topic: string, evidence: string): Promise<void> {
  await notebookOpen(page, true);
  await page.getByTestId(`st-${suspect}-${topic}`).click();
  await page.getByTestId(`pick-${evidence}`).click();
  await page.getByTestId("present-against").click();
}

/** Can a finger reach it? Scrolled into view if its panel scrolls, on screen, enabled, big enough, and the top element at its centre. */
async function reachable(page: Page, testid: string, where: string): Promise<void> {
  const loc = page.getByTestId(testid).first();
  await expect(loc, `${where}: ${testid} visible`).toBeVisible();
  // Generous: right after start or a resize the renderer compiles pipelines and frames can stall for seconds (see perf).
  await loc.click({ trial: true, timeout: 15_000 }).catch((e: Error) => {
    // eslint-disable-next-line no-console
    console.log(`[reachable] ${where} ${testid}:
${e.message}`);
    const why = e.message
      .split("\n")
      .filter((l) => /intercepts|not visible|not stable|not enabled|outside|scroll/.test(l))
      .slice(-3)
      .join(" | ");
    throw new Error(`${where}: ${testid} can't be tapped: ${why || e.message.split("\n")[0]}`);
  });
  const box = await loc.boundingBox();
  const vp = page.viewportSize()!;
  expect(box, `${where}: ${testid} box`).not.toBeNull();
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;
  expect(cx >= 0 && cx <= vp.width && cy >= 0 && cy <= vp.height, `${where}: ${testid} on screen`).toBe(true);
  expect(Math.max(box!.width, box!.height), `${where}: ${testid} size`).toBeGreaterThanOrEqual(24);
}

test("controls: every button is reachable and works at every phone and Duo size", async ({ page }) => {
  test.setTimeout(600_000);
  for (const [w, h, label] of SIZES) {
    await start(page, w, h, "wrenfield");
    await roomsOpen(page);
    for (const id of ["accuse-open", "hint", "cases-open", "settings-open", "room-parlour", "room-dome", "room-library", "room-kitchen", "room-conservatory"]) await reachable(page, id, label);
    await goTo(page, "kitchen");
    for (const id of ["obj-kitchen.cabinet", "obj-kitchen.note", "obj-kitchen.kettle"]) await reachable(page, id, label);
    await page.getByTestId("obj-kitchen.cabinet").click();
    // The card's parts never sit on top of each other (the drawing once covered the text and the first spot).
    const cardOverlaps = await page.evaluate(() => {
      const els = ["clue-title", "clue-art", "clue-text", "clue-details", "clue-status"].map((id) => [id, document.getElementById(id)!.getBoundingClientRect()] as const);
      const bad: string[] = [];
      for (let i = 0; i < els.length; i++)
        for (let j = i + 1; j < els.length; j++) {
          const [a, x] = els[i]!;
          const [b, y] = els[j]!;
          if (Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1 && Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1) bad.push(`${a}/${b}`);
        }
      return bad;
    });
    expect(cardOverlaps, `${label}: clue card parts overlap`).toEqual([]);
    for (const id of ["spot-foxglove", "spot-valerian", "spot-lock", "detail-foxglove", "detail-valerian", "detail-lock", "clue-close"]) await reachable(page, id, `${label} clue card`);
    await page.getByTestId("detail-foxglove").click();
    await page.getByTestId("clue-close").click();
    await examine(page, "kitchen.note");
    await goTo(page, "parlour");
    for (const sid of ["mara", "desmond", "ines", "teodor"]) await reachable(page, `suspect-${sid}`, label);
    await page.getByTestId("suspect-desmond").click();
    await idle(page);
    for (const id of ["chip-alibi", "chip-time", "chip-victim", "chip-motive", "show-evidence", "ask-own"]) await reachable(page, id, `${label} questioning`);
    if (await page.getByTestId("sheet-handle").isVisible()) await reachable(page, "sheet-handle", label);
    await page.getByTestId("chip-alibi").click();
    await idle(page);
    await page.getByTestId("show-evidence").click();
    for (const id of ["ev-chip-C_CABINET", "ev-chip-C_TEA_NOTE", "show-evidence"]) await reachable(page, id, `${label} show evidence`);
    await page.getByTestId("show-evidence").click();
    await page.getByTestId("ask-own").click();
    for (const id of ["ask-input", "ask-send"]) await reachable(page, id, `${label} ask your own`);
    await notebookOpen(page, true);
    for (const id of ["pick-C_CABINET", "st-desmond-alibi"]) await reachable(page, id, `${label} notebook`);
    await page.getByTestId("st-desmond-alibi").click();
    await page.getByTestId("pick-C_TEA_NOTE").click();
    await reachable(page, "present-against", `${label} notebook`);
    await notebookOpen(page, false);
    await roomsOpen(page);
    await page.getByTestId("accuse-open").click();
    for (const id of ["blank-who", "blank-means", "blank-vehicle", "blank-motive", "acc-confirm", "board-close"]) await reachable(page, id, `${label} board`);
    await page.getByTestId("blank-who").click();
    await reachable(page, "word-p:desmond", `${label} board`);
    await page.getByTestId("board-close").click();
    await page.getByTestId("settings-open").click();
    // (Voiced lines stay disabled offline by design: there is nothing to switch on.)
    for (const id of ["set-sound", "set-volume", "ts-large", "set-contrast", "set-tutorial", "set-restore", "settings-close"]) await reachable(page, id, `${label} settings`);
    await page.getByTestId("settings-close").click();
    const info = await page.evaluate(() => (window as unknown as { __detective: Detective }).__detective.layout());
    expect(info.overlaps, `${label}: overlays cover each other`).toEqual([]);
    await page.screenshot({ path: join(SHOTS, `controls-${label}.png`) });
  }
});

test("the drag sheet: drag to small, half and full; tap and keyboard step through them", async ({ page }) => {
  await start(page, 390, 844, "wrenfield");
  await goTo(page, "parlour");
  await page.getByTestId("suspect-mara").click();
  await idle(page);
  const sheet = () => page.locator("#dialogue").getAttribute("data-sheet");
  expect(await sheet()).toBe("half");
  const handle = page.getByTestId("sheet-handle");
  const drag = async (dy: number) => {
    const b = (await handle.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + (dy * i) / 8);
    await page.mouse.up();
    await page.waitForTimeout(250);
  };
  await drag(-400);
  expect(await sheet()).toBe("full");
  await page.screenshot({ path: join(SHOTS, "sheet-full.png") });
  await drag(600);
  expect(await sheet()).toBe("peek");
  await page.screenshot({ path: join(SHOTS, "sheet-peek.png") });
  // From the small sheet, a drag past the midpoint to half lands on half.
  await drag(-260);
  expect(await sheet()).toBe("half");
  await handle.click();
  expect(await sheet()).toBe("full");
  await page.waitForTimeout(400); // two taps at one spot inside 300 ms are a double tap
  await handle.click();
  expect(await sheet()).toBe("peek");
  await handle.focus();
  await page.keyboard.press("Enter");
  expect(await sheet()).toBe("half");
  expect(await handle.getAttribute("aria-label")).toMatch(/half screen/);
  // Half and full show the question chips; the small sheet shows only the latest line (by design).
  for (const s of ["peek", "half", "full"]) {
    while ((await sheet()) !== s) {
      await page.waitForTimeout(400);
      await handle.click();
    }
    await expect(page.getByTestId("speech-line")).toBeVisible();
    if (s === "peek") await expect(page.getByTestId("chip-time")).toBeHidden();
    else await page.getByTestId("chip-time").click({ trial: true });
  }
});

test("objections: statements list, stamp, sounds, haptics and the cracked face follow the rules; the stamp never blocks a tap; nothing stays stuck", async ({ page }) => {
  test.setTimeout(240_000);
  await start(page, 390, 844, "wrenfield");
  await goTo(page, "kitchen");
  await examine(page, "kitchen.cabinet");
  await goTo(page, "conservatory");
  await examine(page, "conservatory.planter");
  await goTo(page, "parlour");
  await askChip(page, "teodor", "suspect:desmond");
  await askChip(page, "desmond", "alibi");
  await askChip(page, "desmond", "suspect:teodor");
  await notebookOpen(page, true);
  await expect(page.getByTestId("st-desmond-alibi")).toBeVisible();
  await expect(page.getByTestId("st-desmond-suspect:teodor")).toBeVisible();
  await events(page);

  // A miss: grey stamp, the miss sting, a light tap, one pip gone, no crack.
  const before = (await view(page)).turn;
  await presentAgainst(page, "desmond", "suspect:teodor", "C_CABINET");
  await expect(page.locator("#stamp")).toHaveClass("miss");
  // While the stamp is up, the point under it belongs to whatever is beneath (the stamp ignores pointers).
  const sb = (await page.locator("#stamp").boundingBox())!;
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id !== "stamp", { x: sb.x + sb.width / 2, y: sb.y + sb.height / 2 })).toBe(true);
  await idle(page);
  await notebookOpen(page, false);
  await page.getByTestId("chip-time").click();
  await idle(page);
  expect((await view(page)).turn).toBe(before + 2);
  let ev = await events(page);
  expect(ev.sounds).toContain("miss");
  expect(ev.sounds).not.toContain("crack");
  expect(ev.haptics).toContain("tap");
  expect((await view(page)).credibility).toBe(2);
  await expect(page.locator("#portrait")).not.toHaveClass(/cracked/);

  // One piece of a pair: it lands (red stamp, the clue sting, a firm tap) but nothing cracks.
  await presentAgainst(page, "desmond", "alibi", "C_GLOVE");
  await expect(page.locator("#stamp")).toHaveClass("hit");
  await idle(page);
  ev = await events(page);
  expect(ev.sounds).toContain("clue");
  expect(ev.sounds).not.toContain("crack");
  expect(ev.haptics).toContain("heavy");
  await expect(page.locator("#portrait")).not.toHaveClass(/cracked/);

  // The second piece: the story breaks. Crack sting, shake, firm haptic, cracked face, the statement struck.
  await presentAgainst(page, "desmond", "alibi", "T_TEODOR_SAW_DESMOND");
  await idle(page);
  ev = await events(page);
  expect(ev.sounds).toContain("crack");
  expect(ev.haptics).toContain("heavy");
  await expect(page.locator("#portrait")).toHaveClass(/cracked/);
  await expect(page.locator("#dialogue")).toHaveClass(/shake/);
  await expect(page.getByTestId("st-desmond-alibi")).toBeDisabled();
  await page.screenshot({ path: join(SHOTS, "objection-broken.png") });
  // Nothing stays stuck: the stamp clears, the cracked face goes, the banner lane empties.
  await expect(page.locator("#stamp")).toHaveClass("", { timeout: 3000 });
  await expect(page.locator("#portrait")).not.toHaveClass(/cracked/, { timeout: 4000 });
  await expect(page.getByTestId("toast")).toBeHidden({ timeout: 25_000 });

  // A plain question afterwards: no crack, no miss.
  await events(page);
  await askChip(page, "mara", "victim");
  ev = await events(page);
  expect(ev.sounds).not.toContain("crack");
  expect(ev.sounds).not.toContain("miss");
});

test("no double submits: a double tap on a chip asks once, a double tap on Accuse accuses once, the same board twice is refused free", async ({ page }) => {
  await start(page, 390, 844, "wrenfield");
  await goTo(page, "parlour");
  await page.getByTestId("suspect-ines").click();
  await idle(page);
  const t0 = (await view(page)).turn;
  await page.getByTestId("chip-alibi").dblclick();
  await idle(page);
  expect((await view(page)).turn).toBe(t0 + 1);
  // A double tap on "Show evidence" opens the evidence row; the second tap doesn't land on whatever was drawn there.
  await page.getByTestId("show-evidence").dblclick();
  await idle(page);
  expect((await view(page)).turn).toBe(t0 + 1);
  await expect(page.getByTestId("evidence-chips")).toBeVisible();
  await page.waitForTimeout(400);
  await page.getByTestId("show-evidence").click();
  await goTo(page, "kitchen");
  await examine(page, "kitchen.cabinet");
  await examine(page, "kitchen.kettle");
  await goTo(page, "library");
  await examine(page, "library.coat");
  await roomsOpen(page);
  await page.getByTestId("accuse-open").click();
  for (const [blank, word] of [["who", "p:mara"], ["means", "w_valerian"], ["vehicle", "w_kettle"], ["motive", "w_debt"]] as const) {
    const b = page.getByTestId(`blank-${blank}`);
    if (!((await b.getAttribute("class")) ?? "").includes("selected")) await b.click();
    await page.getByTestId(`word-${word}`).click();
  }
  await page.getByTestId("acc-confirm").dblclick();
  await expect(page.locator("#result")).toBeVisible();
  expect((await view(page)).accusations.made).toBe(1);
  await page.getByTestId("result-continue").click();
  await roomsOpen(page);
  await page.getByTestId("accuse-open").click();
  await page.getByTestId("acc-confirm").click();
  await expect(page.locator("#acc-error")).toContainText("exact accusation");
  expect((await view(page)).accusations.made).toBe(1);
});

test("resizing mid-action keeps the state: a clue card open, an objection on screen, the Duo opening and closing", async ({ page }) => {
  await start(page, 390, 844, "wrenfield");
  await goTo(page, "kitchen");
  await page.getByTestId("obj-kitchen.cabinet").click();
  await page.getByTestId("detail-foxglove").click();
  const nb = (await view(page)).notebook.map((e) => e.id);
  for (const [w, h] of [[844, 390], [669, 951], [951, 669], [466, 678], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    await expect(page.getByTestId("clue-card"), `${w}x${h}`).toBeVisible();
    await expect(page.locator("#clue-title")).toHaveText("Herb cabinet");
    await reachable(page, "clue-close", `${w}x${h} clue card`);
    expect((await view(page)).notebook.map((e) => e.id)).toEqual(nb);
  }
  await page.getByTestId("detail-valerian").click();
  await expect(page.getByTestId("clue-status")).toContainText("Noted");
  await page.getByTestId("clue-close").click();
  await goTo(page, "conservatory");
  await examine(page, "conservatory.planter");
  await goTo(page, "parlour");
  await askChip(page, "desmond", "alibi");
  await presentAgainst(page, "desmond", "alibi", "C_GLOVE");
  // Mid-objection: the stamp is up and the line is on its way.
  await page.setViewportSize({ width: 669, height: 951 });
  await page.setViewportSize({ width: 951, height: 669 });
  await idle(page);
  const v = await view(page);
  expect(v.statements.find((s) => s.suspect === "desmond" && s.topic === "alibi")).toMatchObject({ broken: false });
  expect(v.credibility).toBe(3);
  await expect(page.getByTestId("suspect-desmond")).toHaveClass(/active/);
  const info = await page.evaluate(() => (window as unknown as { __detective: Detective }).__detective.layout());
  expect(info.overlaps).toEqual([]);
});

test("back and close: Escape and the close buttons leave every overlay without losing anything", async ({ page }) => {
  await start(page, 844, 390, "wrenfield");
  await goTo(page, "dome");
  await page.getByTestId("obj-dome.flask").click();
  await expect(page.getByTestId("clue-card")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("clue-card")).toBeHidden();
  await roomsOpen(page);
  await page.getByTestId("accuse-open").click();
  await page.getByTestId("blank-who").click();
  await page.getByTestId("word-p:teodor").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#accuse")).toBeHidden();
  // The draft survives closing the board.
  await page.getByTestId("accuse-open").click();
  await expect(page.getByTestId("blank-who")).toHaveText("Teodor Lisk");
  await page.getByTestId("board-close").click();
  await page.getByTestId("settings-open").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings")).toBeHidden();
  await page.getByTestId("cases-open").click();
  await expect(page.locator("#intro")).toBeVisible();
  await expect(page.getByTestId("start")).toHaveText(/Resume/);
  await page.getByTestId("start").click();
  expect((await view(page)).notebook.map((e) => e.id)).toContain("C_FLASK");
});

test("keyboard and screen reader basics: every visible control has a name, the clue card takes focus, Tab only lands on visible controls", async ({ page }) => {
  await start(page, 390, 844, "wrenfield");
  await goTo(page, "parlour");
  await page.getByTestId("suspect-mara").click();
  await idle(page);
  await notebookOpen(page, true);
  const nameless = await page.evaluate(() =>
    [...document.querySelectorAll("button, input, [role=button]")]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .filter((el) => !(el.getAttribute("aria-label") || (el as HTMLElement).innerText.trim() || (el as HTMLInputElement).placeholder || el.getAttribute("title")))
      .map((el) => el.outerHTML.slice(0, 80)),
  );
  expect(nameless).toEqual([]);
  await roomsOpen(page);
  await page.getByTestId("settings-open").click();
  const tsNames = await page.locator(".ts-btn").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(tsNames.every((n) => !!n && n.startsWith("Text size"))).toBe(true);
  await page.getByTestId("settings-close").click();
  await goTo(page, "dome");
  await page.getByTestId("obj-dome.log").click();
  expect(await page.evaluate(() => !!document.activeElement?.closest("#clue"))).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("clue-status")).toContainText("Noted");
  await page.keyboard.press("Escape");
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    const ok = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      if (!a || a === document.body) return true;
      const r = a.getBoundingClientRect();
      return a.offsetParent !== null && r.width > 0 && r.height > 0;
    });
    expect(ok, `tab stop ${i}`).toBe(true);
  }
});

test("performance: the heap stays flat across room tours, restarts and case switches; frame times at phone and Duo sizes", async ({ page }) => {
  test.setTimeout(600_000);
  await start(page, 390, 844, "wrenfield");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(300);
    await cdp.send("HeapProfiler.collectGarbage");
    return ((await cdp.send("Runtime.getHeapUsage")) as { usedSize: number }).usedSize;
  };
  const tour = async () => {
    for (const r of ["dome", "library", "kitchen", "conservatory", "parlour"]) await goTo(page, r);
  };
  await tour();
  await tour();
  const base = await heap();
  for (let i = 0; i < 15; i++) await tour();
  const afterTours = await heap();
  // Warm the second case once (its props and portraits load), then measure switches and restarts against that.
  const switchCases = async () => {
    await roomsOpen(page);
    await page.getByTestId("cases-open").click();
    await page.getByTestId("case-card-deadair").click();
    await beginSelected(page);
    await roomsOpen(page);
    await page.getByTestId("cases-open").click();
    await page.getByTestId("case-card-wrenfield").click();
    await beginSelected(page);
  };
  await switchCases();
  const baseCases = await heap();
  for (let i = 0; i < 6; i++) {
    await roomsOpen(page);
    await page.getByTestId("cases-open").click();
    if (await page.getByTestId("restart").isVisible()) await page.getByTestId("restart").click();
    else await page.getByTestId("start").click();
    await expect(page.locator("#intro")).toBeHidden();
    await switchCases();
  }
  const afterCases = await heap();
  const mb = (n: number) => (n / 1048576).toFixed(1);
  const frames: string[] = [];
  for (const [w, h, label] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await goTo(page, "library");
    await page.waitForTimeout(2500);
    const p = await page.evaluate(() => (window as unknown as { __detective: Detective }).__detective.perf());
    frames.push(`${label} ${w}x${h}: p50 ${p.p50.toFixed(1)} ms, p95 ${p.p95.toFixed(1)} ms, max ${p.max.toFixed(1)} ms`);
    expect(p.p95, `${label} frame p95`).toBeLessThan(100);
  }
  const report = [
    `heap after warm-up ${mb(base)} MB`,
    `after 15 more room tours ${mb(afterTours)} MB`,
    `after the first case switch ${mb(baseCases)} MB`,
    `after 6 restarts + 6 case switches ${mb(afterCases)} MB`,
    ...frames,
  ];
  writeFileSync(join(SHOTS, "perf.txt"), report.join("\n"));
  // eslint-disable-next-line no-console
  console.log(report.join("\n"));
  expect(afterTours - base, "room tours grow the heap").toBeLessThan(3 * 1048576);
  expect(afterCases - baseCases, "restarts and case switches grow the heap").toBeLessThan(8 * 1048576);
});
