// Raw App Store frames for Midnight Casebook (portrait), headless Chrome with WebGPU,
// exact store pixel sizes via deviceScaleFactor 3:
//   iphone69  440x956 pt -> 1320x2868 px  (APP_IPHONE_67 slot, 6.9")
//   duo       669x951 pt -> 2007x2853 px  (APP_IPHONE_DUO, inner display upright)
// Plays Wrenfield offline (scripted answers) the same way e2e/round2.spec.ts does.
//
//   DETECTIVE_URL=http://127.0.0.1:5221 node scripts/store-capture.mjs [--only=iphone69|duo]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const BASE = process.env.DETECTIVE_URL ?? "http://127.0.0.1:5221";
const OUT = process.env.STORE_OUT ?? join(homedir(), "Projects", "store-assets", "raw", "casebook");
const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "").slice(7);
const SIZES = { iphone69: [440, 956], duo: [669, 951] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  channel: "chrome", headless: true,
  args: ["--enable-unsafe-webgpu", "--enable-features=WebGPU", "--headless=new", "--ignore-gpu-blocklist"],
});

for (const [label, [w, h]] of Object.entries(SIZES)) {
  if (only && only !== label) continue;
  const dir = join(OUT, label); mkdirSync(dir, { recursive: true });
  console.log(`== ${label} ${w}x${h} @3x`);
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 3, hasTouch: true });
  page.on("pageerror", (e) => console.log("  pageerror:", e.message));
  const t = (id) => page.getByTestId(id);
  const shot = async (n) => { await sleep(700); await page.screenshot({ path: join(dir, n) }); console.log("  " + n); };
  const roomsOpen = async () => { const b = t("toggle-rooms"); if (await b.isVisible() && (await b.getAttribute("aria-expanded")) === "false") await b.click(); };
  const goTo = async (room) => { await roomsOpen(); await t(`room-${room}`).click(); await sleep(900); };
  const nbOpen = async (open) => { const b = t("toggle-notebook"); if (!(await b.isVisible())) return; if ((await b.getAttribute("aria-expanded")) !== String(open)) await b.click(); };
  const ask = async (s, topic) => { await t(`suspect-${s}`).click(); await t(`chip-${topic}`).click(); await page.waitForFunction(() => !document.querySelector('[data-testid="show-evidence"]')?.disabled, undefined, { timeout: 15000 }); };
  const inspect = async (obj, spots, name) => {
    await roomsOpen(); await t(`obj-${obj}`).click(); await t("clue-card").waitFor();
    for (const s of spots) { await t(`spot-${s}`).click(); await sleep(250); }
    if (name) await shot(name);
    await t("clue-close").click(); await t("clue-card").waitFor({ state: "hidden" });
  };
  const present = async (s, topic, ev) => { await nbOpen(true); await t(`st-${s}-${topic}`).click(); await t(`pick-${ev}`).click(); await t("present-against").click(); };

  // quality=high: store art is always the top tier, whatever the capture machine measures.
  await page.goto(`${BASE}/?offline=1&notour&case=wrenfield&quality=high`);
  await t("start").click();
  await sleep(3500);
  await goTo("parlour");
  { const b = t("toggle-rooms"); if (await b.isVisible() && (await b.getAttribute("aria-expanded")) === "true") await b.click(); }
  await shot("1-room.png");
  await goTo("kitchen");
  await inspect("kitchen.cabinet", ["foxglove", "valerian"], "2-clue.png");
  await goTo("dome"); await inspect("dome.flask", ["residue"]);
  await goTo("library"); await inspect("library.drawer", ["date"]);
  await goTo("conservatory"); await inspect("conservatory.planter", ["stain"]);
  await goTo("parlour");
  await ask("teodor", "suspect:desmond");
  await ask("desmond", "alibi");
  await shot("3-questioning.png");
  await present("desmond", "alibi", "C_GLOVE");
  await page.waitForFunction(() => /holds to the story/.test(document.querySelector('[data-testid="toast"]')?.textContent ?? ""), undefined, { timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector('[data-testid="show-evidence"]')?.disabled, undefined, { timeout: 15000 });
  await present("desmond", "alibi", "T_TEODOR_SAW_DESMOND");
  await page.waitForFunction(() => /story breaks/.test(document.querySelector('[data-testid="toast"]')?.textContent ?? ""), undefined, { timeout: 15000 });
  await nbOpen(false);
  await shot("4-objection.png");
  await roomsOpen();
  await t("accuse-open").click();
  // No spoilers in store art: the board with its blanks still open.
  await shot("5-board.png");
  await page.close();
}
await browser.close();
