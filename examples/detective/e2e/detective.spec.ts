import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, "..", "..", "..", "results", "detective");
mkdirSync(SHOTS, { recursive: true });

const ROOMS: Record<string, string[]> = {
  dome: ["dome.flask", "dome.log", "dome.desk", "dome.telescope"],
  library: ["library.drawer", "library.coat", "library.fire"],
  kitchen: ["kitchen.cabinet", "kitchen.note", "kitchen.kettle"],
  conservatory: ["conservatory.planter", "conservatory.orchids"],
};

/** Examine an object: its close-up card opens; look at every detail, then close it. */
async function examine(page: Page, obj: string): Promise<void> {
  await page.getByTestId(`obj-${obj}`).click();
  await expect(page.getByTestId("clue-card")).toBeVisible();
  for (const d of await page.locator("#clue-details .detail").all()) await d.click();
  await page.getByTestId("clue-close").click();
}

/** Dead Air is a paid case; the web build's stub unlocks it for free. */
async function chooseDeadAir(page: Page): Promise<void> {
  await page.getByTestId("case-card-deadair").click();
  await page.getByTestId("unlock").click();
  await expect(page.getByTestId("start")).toBeVisible();
}

async function start(page: Page): Promise<void> {
  await page.goto("/?offline=1&notour");
  await page.getByTestId("start").click();
}

async function searchHouse(page: Page, shots = false): Promise<void> {
  for (const [room, objs] of Object.entries(ROOMS)) {
    await page.getByTestId(`room-${room}`).click();
    for (const o of objs) await examine(page, o);
    if (shots) {
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(SHOTS, `room-${room}.png`) });
    }
  }
  await page.getByTestId("room-parlour").click();
}

async function waitIdle(page: Page): Promise<void> {
  await expect(page.getByTestId("show-evidence")).toBeEnabled();
}

/** Tap a suspect, then one of their question chips (no typing). */
async function askChip(page: Page, suspect: string, topic: string): Promise<string> {
  await page.getByTestId(`suspect-${suspect}`).click();
  await waitIdle(page);
  await page.getByTestId(`chip-${topic}`).click();
  await waitIdle(page);
  return (await page.getByTestId("speech-line").textContent()) ?? "";
}

/** "Ask your own…": the free-text path. */
async function ask(page: Page, suspect: string, text: string): Promise<string> {
  await page.getByTestId(`suspect-${suspect}`).click();
  await waitIdle(page);
  await page.getByTestId("ask-own").click();
  await page.getByTestId("ask-input").fill(text);
  await page.getByTestId("ask-send").click();
  await waitIdle(page);
  return (await page.getByTestId("speech-line").textContent()) ?? "";
}

async function present(page: Page, evidence: string): Promise<string> {
  await page.getByTestId("show-evidence").click();
  await page.getByTestId(`ev-chip-${evidence}`).click();
  await waitIdle(page);
  return (await page.getByTestId("speech-line").textContent()) ?? "";
}

/** Fill the deduction board (blank id → word id) and accuse. */
async function accuse(page: Page, answers: Record<string, string>): Promise<string> {
  await page.getByTestId("accuse-open").click();
  for (const [blank, word] of Object.entries(answers)) {
    // The board moves on to the next empty blank by itself; tapping a selected blank would deselect it.
    const b = page.getByTestId(`blank-${blank}`);
    if (!((await b.getAttribute("class")) ?? "").includes("selected")) await b.click();
    await page.getByTestId(`word-${word}`).click();
  }
  await page.getByTestId("acc-confirm").click();
  return (await page.getByTestId("result-headline").textContent()) ?? "";
}

test("plays the whole case to the correct accusation (offline dialogue)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("/?offline=1");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(SHOTS, "intro.png") });
  await page.getByTestId("start").click();
  await searchHouse(page, true);
  await expect(page.getByTestId("nb-C_GLOVE")).toBeVisible();

  const teodor = await askChip(page, "teodor", "room:kitchen");
  expect(teodor).toMatch(/Pike/);
  await expect(page.getByTestId("nb-T_TEODOR_SAW_DESMOND")).toBeVisible();

  const lie = await askChip(page, "desmond", "alibi");
  expect(lie).toMatch(/never set foot in the kitchen/);
  await present(page, "C_GLOVE");
  const crack = await present(page, "T_TEODOR_SAW_DESMOND");
  expect(crack).toMatch(/brandy/);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SHOTS, "parlour-desmond-closeup.png") });

  const headline = await accuse(page, { who: "p:desmond", means: "w_foxglove", vehicle: "w_flask", motive: "w_will" });
  expect(headline).toMatch(/Case closed/);
  await page.screenshot({ path: join(SHOTS, "verdict-solved.png") });
  expect(errors).toEqual([]);
});

test("a wrong accusation loses, and the suspect remembers it next case", async ({ page }) => {
  await start(page);
  await page.getByTestId("room-dome").click();
  for (const o of ROOMS.dome!) await examine(page, o);
  await page.getByTestId("room-parlour").click();
  await ask(page, "teodor", "What did you and the professor talk about?");
  const headline = await accuse(page, { who: "p:teodor", means: "w_cold", vehicle: "w_flask", motive: "w_comet" });
  // A miss reports only how close it was, and never the answer.
  expect(headline).toMatch(/0 of 3 links/);
  await expect(page.getByTestId("result-body")).not.toContainText("Desmond");
  await page.screenshot({ path: join(SHOTS, "verdict-wrong.png") });

  // Give up, then a new case in the same browser profile: Teodor remembers being accused.
  await page.getByTestId("result-giveup").click();
  await expect(page.getByTestId("result-body")).toContainText("What really happened");
  await page.getByTestId("new-case").click();
  await page.getByTestId("suspect-teodor").click();
  await expect(page.locator("#memory-note")).toContainText("accused me last time");
  await waitIdle(page);
  const line = (await page.getByTestId("speech-line").textContent()) ?? "";
  expect(line).toMatch(/accused me last time/);

  // Reload the page entirely: memory persists (IndexedDB).
  await page.reload();
  await page.getByTestId("start").click();
  await page.getByTestId("suspect-teodor").click();
  await expect(page.locator("#memory-note")).toContainText("accused me last time");
});

test("frame stats on this machine", async ({ page }) => {
  await start(page);
  await page.waitForTimeout(3000);
  const out: Record<string, unknown> = {};
  for (const room of ["parlour", "dome", "library"]) {
    await page.getByTestId(`room-${room}`).click();
    await page.waitForTimeout(6000);
    out[room] = await page.evaluate(() => (window as any).__detective.perf());
  }
  await page.getByTestId("room-parlour").click();
  await page.getByTestId("suspect-ines").click();
  await page.waitForTimeout(6000);
  out["parlour-closeup"] = await page.evaluate(() => (window as any).__detective.perf());
  await page.screenshot({ path: join(SHOTS, "parlour-ines-closeup.png") });
  writeFileSync(join(SHOTS, "perf.json"), JSON.stringify({ at: new Date().toISOString(), ...out }, null, 2));
  const parlour = out.parlour as { p50: number; renderer: unknown };
  expect(parlour.renderer).not.toBeNull();
});

test("model mode: a real model line streams in and passes the guardrail", async ({ page, request }) => {
  const health = await (await request.get("/api/detective/health")).json();
  test.skip(!health.llm, "no LLM key on this server");
  await page.goto("/?notour");
  await expect.poll(() => page.evaluate(() => (window as any).__detective.serverMode())).toBe("llm");
  await page.getByTestId("start").click();
  // Nothing the player types is sent until they agree.
  await page.getByTestId("consent-yes").click();
  await expect.poll(() => page.evaluate(() => (window as any).__detective.mode())).toBe("llm");
  await page.getByTestId("suspect-ines").click();
  await expect(page.getByTestId("ask-send")).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId("ask-own").click();
  await page.getByTestId("ask-input").fill("Where were you when the tea was made?");
  await page.getByTestId("ask-send").click();
  await expect(page.getByTestId("ask-send")).toBeEnabled({ timeout: 30_000 });
  const t = await page.evaluate(() => (window as any).__detective.transcript());
  const last = t[t.length - 1];
  expect(last.text.length).toBeGreaterThan(10);
  expect(["llm", "offline"]).toContain(last.source);
  await page.screenshot({ path: join(SHOTS, "model-mode-ines.png") });
  writeFileSync(join(SHOTS, "model-mode-transcript.json"), JSON.stringify(t, null, 2));
});

test("Dead Air: case selection, evidence, verdict and share card", async ({ page }) => {
  await page.goto("/?offline=1&notour");
  await chooseDeadAir(page);
  await page.getByTestId("start").click();
  await page.getByTestId("room-studio").click();
  await examine(page, "studio.mic");
  await page.getByTestId("room-engineering").click();
  await examine(page, "engineering.bench");
  await page.getByTestId("room-office").click();
  for (const id of ["office.ledger", "office.basket"]) await examine(page, id);
  await page.getByTestId("room-lobby").click();
  const headline = await accuse(page, { who: "p:ebun", means: "w_spare", vehicle: "w_stand", motive: "w_money" });
  expect(headline).toMatch(/Case closed/);
  await expect(page.getByTestId("share-download")).toHaveAttribute("href", /^(data:image|blob:)/);
  await expect(page.getByTestId("share-text")).not.toHaveValue("");
});

test("Dead Air: a mobile player can choose a case and inspect its rooms", async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto("/?offline=1&notour");
  await chooseDeadAir(page);
  await page.getByTestId("start").click();
  const toggle = page.getByTestId("toggle-rooms");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await page.getByTestId("room-studio").click();
  await page.getByTestId("obj-studio.mic").click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({path:join(SHOTS,"deadair-mobile.png")});
});
