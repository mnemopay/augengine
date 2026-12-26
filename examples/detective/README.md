# The Wrenfield Observatory — AugEngine gate 4

A small, finished detective game (15–25 minutes) that proves AugEngine's pitch:
**AI characters with memory and guardrails, acting only through deterministic
game rules, drivable by agents over MCP.**

Professor Aurel Vance is dead at his telescope. Four people were in the house.
Search five rooms, question the household, show them what you find — some are
lying, and the right evidence cracks them — then build your case on the
deduction board: who, how, why.

## How it plays (Midnight Casebook)

- **Questioning by chips.** Tap a suspect, then a question chip. The chips are
  exactly the topics the rule engine can answer (`topicChips`): the four standing
  questions, each other suspect, and each room you have searched. "Show evidence"
  lists your notebook as chips. "Ask your own…" keeps free text as a secondary path.
  A whole case can be finished without typing.
- **Deduction board.** Fill-in sentences ("___ killed Professor Vance. It was ___,
  and it reached him through ___. It had to be tonight, because of ___."). Tap a
  blank, then a word. Words are *earned*: each one comes from a clue, an object or
  a testimony you found (`case.board`). The rule engine scores it (`solve` action).
- **A miss spoils nothing.** A wrong accusation reports only "X of 3 links right"
  (who / how / why) and the case stays open. Three accusations per case; after the
  third miss the case closes without the answer. The full explanation is shown for a
  solved case, or after an explicit "Give up and show me what happened" (`reveal`).
- **Clue text is observation only.** Notebook entries say what you see ("a bitter,
  green-tinged residue"), never what it means. The Wrenfield glove is no longer
  monogrammed; who owns it is something you establish.
- **Clue close-ups.** Examining an object (button or tap in 3D) opens its card: a
  sketchbook drawing made in SVG (`src/clue-art.ts`, no third-party art) with one to
  three spots to look at closely. Each look is an `inspect` action: the note goes in
  the notebook under the clue, and the means / vehicle / motive words for the board
  are earned *only* by looking closely (`objectId#detailId` in `case.board`), not by
  the first glance. "Look closer" in the notebook reopens a card.
- **Present against a statement.** Everything a suspect tells you is kept in the
  notebook under "What they told you". Pick one statement and one piece of evidence,
  then Present: the `contradict` action checks it against the lie's `contradictions`
  data. A hit gets an "Objection!" stamp and counts as showing the evidence; the story
  breaks (sting, shake, cracked portrait, haptic) once a `crackWhen` set is complete,
  and a one-piece hit on a two-piece lie says it "lands, but they hold". A miss costs
  one of three credibility pips; at zero no objection is heard until a new clue or
  testimony is found (each find gives one back). "Show evidence" in the chips still works.
- **Hints.** Three tiers per case stage (nudge → direction → near-answer), stages
  `search → witness → crack → board`, a 30 s cooldown, counted on the verdict and the
  share card (`case.hints`, `hint` action).
- **First minute.** A four-step walkthrough (search a room, examine something, ask a
  question, open the board), skippable, remembered on the device; replay it from
  Settings. `?notour` skips it.
- **Sound.** Room beds, UI ticks, clue / broken-lie / hint / miss / verdict stings,
  all synthesised in `src/audio.ts` (no recordings; see `AUDIO-SOURCES.md`). Starts
  on the first touch; mute and volume in Settings.
- **Settings.** Sound, text size (A / A+ / A++), high contrast, voiced lines, replay
  the walkthrough, restore purchases, a contact address. Reduced motion is respected.
- **Layouts** (`src/layout.ts`, `<html data-layout>`), chosen from the window size and
  re-chosen live on every resize without touching the game state:
  `portrait` (phones, the iPhone Duo's outer display 466×678): a one-row header with a
  notebook pill, one banner lane under it, and the dialogue as a bottom sheet with a
  drag handle (peek / half / full). `landscape` (phones sideways, the Duo's outer
  display sideways 678×466 and inner display flat 951×669, tablets): scene left,
  questioning column right, banners bottom-left. `split` (the Duo's inner display
  upright 669×951, tablets upright): header and scene on top, dialogue and notebook
  side by side below with a 24 px gap down the middle for the hinge. `desktop` keeps
  the side panels. Toasts and the walkthrough tip share one queue (`BannerQueue`) at
  one anchor; budgets are measured so no two overlays overlap
  (`__detective.layout().overlaps` is checked by `e2e/round2.spec.ts`).
- **Second case is a one-time unlock.** The Wrenfield Observatory is free; Dead Air
  shows "Locked" with a price and "Unlock" / "Restore purchases" (`src/purchases.ts`,
  `src/purchases-core.ts`). In the iPhone app the store is StoreKit 2; on the web the
  stub unlocks for free and the price shown is a placeholder ($2.99).
- **Ratings.** After a case the player actually solves (not a miss, not after giving
  up), the app asks for a rating once per app version (`src/review.ts`).
- **Voiced lines need consent.** Scripted lines are the default. If the server
  offers model dialogue, the player is asked once, with the provider named
  (OpenRouter → OpenAI), before any of their words are sent; "Keep scripted lines"
  is the primary button. Generated lines carry a "Report this line" control that
  swaps in the scripted line and opens an email to augengine@mnemopay.com.

## Play locally

```bash
# from the repo root, once
npm install
npm run build -w @mnemopay/augengine -w @mnemopay/augengine-detective

cd examples/detective
npx vite --port 5193        # http://localhost:5193
```

- `?offline=1` forces scripted dialogue (no model, no network). Same facts.
- Model dialogue needs `OPENROUTER_API_KEY` in the environment (or, for local
  dev only, `~/openrouter-key.txt`). The key is only ever read server-side.
- Keys 1–5 jump between rooms. Chrome/Edge with WebGPU renders the house; without
  WebGPU the case is still fully playable from the panels.

### The set

The building is built from engine primitives dressed with scanned PBR surfaces
(`src/surfaces.ts`, `public/materials/`), a window cut into every back wall that the
moonlight (the one shadow-casting light) falls through, skirting, cornices, doors,
fireplaces, rugs and lamps (`src/scene.ts`, per-room data in `src/scene-layouts.ts`),
plus CC0 glTF furniture placed by `src/props.ts` (`public/props/`). Everything under
`public/materials`, `public/props` and `public/env` comes from Poly Haven and is fetched
and packed by `node scripts/fetch-assets.mjs` (needs `curl` and `ffmpeg`; sources are
listed in `public/materials/SOURCES.md`). About 22 MB of assets stream in progressively;
the game is playable before any of it arrives.

Renderer knobs on the URL, for A/B and weak machines: `?props=0` (no glTF furniture),
`?ao=0` (no screen-space AO), `?shadows=0`, `?exposure=1.2`, and the experimental
`?env=hdr` (image-based lighting from `public/env/old_room.hdr` through the natural-light
tier; `&ev=5&lls=40` tune its exposure and local-light scale). The default path is the
flat IBL proxy plus the authored lights.

## How it's built

| Layer | Where | What it guarantees |
|---|---|---|
| Case + truth | `packages/augengine-detective/src/case.ts` | Original setting. Killer, method, motive, timeline, 8 clues, 4 testimonies are fixed data. |
| Rule engine | `rules.ts` | Every action (`move`, `examine`, `inspect`, `ask`, `present`, `contradict`, `accuse`, `solve`, `hint`, `reveal`) is validated and decides the *gist* a suspect conveys. Lies crack only when specific evidence is presented. Statements heard and credibility are part of the state. |
| Deduction | `deduction.ts` | Board words earned from findings, board scoring (links right, never which), the hint ladder and the question chips. Pure functions. |
| Dialogue | `dialogue.ts` | The model may only restate the gist. `validateLine` rejects confessions, naming a killer, meta/AI talk, invented clock times, a suspect's forbidden terms, and any clue the player hasn't found. Rejected lines are replaced by the gist. |
| Server proxy | `examples/detective/server/chat-api.ts` | Accepts only gists the rules can produce (`checkPayload`) — it can't be used as a general LLM proxy. Per-session and global cost caps, rate limit, 15 s timeout, streamed text. |
| Memory | `memory.ts` + `src/memory-store.ts` | Each suspect remembers per player across sessions (IndexedDB → localStorage → RAM): what you asked, showed, and whom you accused. |
| MCP | `packages/augengine-mcp/src/detective-tools.ts` | `detective_new_session`, `detective_status`, `detective_act`. Agents play the same rules; truth stays hidden until the accusation (or `AUGENGINE_DETECTIVE_DEBUG=1`). Memory persists with `AUGENGINE_DETECTIVE_MEMORY=/path/memory.json`. |

## Tests

```bash
cd packages/augengine-detective && npx vitest run      # rules, lies, guardrails, memory, payload check
cd packages/augengine-mcp && npx vitest run            # includes an agent playing the case over MCP
cd examples/detective && npx playwright test --config playwright.config.ts   # headed Chrome: win, loss + memory, perf, model mode
cd examples/detective && npx playwright test --config playwright.config.ts e2e/round2.spec.ts   # phones + iPhone Duo layouts, card, objection, solve, live resize
cd examples/detective && node scripts/adversarial.ts   # 10 attacks against the real model, cost-capped
cd examples/detective && npx vitest run server src     # client fallbacks, saves, paywall, framing, CORS, rate limit
cd examples/detective && npx playwright test --config playwright.config.ts e2e/mechanics.spec.ts e2e/playthrough.spec.ts   # picking at every size, controls, sheet, objections, perf, both cases played through
```

`MECHANICS.md` is the mechanics audit: every mechanic, whether it was right, what
was fixed, and the test that proves it (including the case solver, which plays
thousands of random action orders through the rules and checks the case stays
solvable).

Results and screenshots land in `results/detective/`; the round-2 phone and foldable
checks write to `examples/detective/results/round2/` (and `round2/duo/`), the mechanics
audit to `examples/detective/results/mechanics/`.
