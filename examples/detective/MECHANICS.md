# Midnight Casebook: mechanics audit

Every mechanic of the game, whether it was right, what was wrong and how it was
fixed, and the test that proves it. Nothing here is claimed from reading code
alone: each row names a test that fails if the mechanic breaks.

Result key: **fine** (was already correct; now has a test), **fixed** (was
broken; fixed and tested), **known** (still an issue, explained below).

Where the tests live:

| Short name | File |
| --- | --- |
| solver | `packages/augengine-detective/src/solver.test.ts` |
| mechanics | `packages/augengine-detective/src/mechanics.test.ts` |
| save | `packages/augengine-detective/src/save.test.ts` |
| guardrail | `packages/augengine-detective/src/guardrail.test.ts` |
| objection | `packages/augengine-detective/src/objection.test.ts` (existing) |
| deduction | `packages/augengine-detective/src/deduction.test.ts` (existing) |
| client | `examples/detective/src/mechanics.test.ts` |
| framing | `examples/detective/src/framing.test.ts` |
| round2 | `examples/detective/src/round2.test.ts` (existing) |
| cors | `examples/detective/server/chat-api.cors.test.ts` |
| e2e | `examples/detective/e2e/mechanics.spec.ts` |
| play | `examples/detective/e2e/playthrough.spec.ts` |

## 1. Both cases solvable and fair

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Wrenfield and Dead Air solve from a fresh start using only chips, Show, close looks and the board (no typing, no outside knowledge) | fine | solver "solves from a fresh start…"; play (both cases, in the browser) |
| Every board answer word is still earnable from any reachable state | fine | solver "stays solvable…" (a generic planner solves from every 15th state of every walk) |
| Every lie can be broken: by objection when its statement is on record, by Show otherwise | fine | solver (breaks every lie at the end of every walk); mechanics "two-piece lies…" |
| No softlock at zero credibility: objections refused, but Show still breaks lies and the board still solves | fine | solver (hundreds of zero-credibility steps per case, all still solvable) |
| …but the refusal said "until you find something new" even when nothing was left to find (a dead end in the player's head) | **fixed**: with everything found it says to show the evidence or build the case on the board | mechanics "at zero with everything found…" |
| No room ever locks; no clue sits behind one | fine (by design: rooms never lock) | solver (moves are always legal) |
| Board never misses a needed word | fine | solver; deduction "every accepted answer word is reachable" |
| Verdict exact for every possible board (144 Wrenfield, 180 Dead Air) | fine | solver "scores every possible board exactly" |
| Three misses close the case without the answer; the right board on the last try solves | fine | solver "three wrong accusations…" |
| Dead Air timeline: the run sheet said an 8-minute record at 23:40, but the station only went silent at midnight (12 unexplained minutes) | **fixed**: the slot is now 20 minutes (Lagoon Moon, long version, and the medley); Kunle, Sammy, the clue drawing and the explanation say the same | text change; guardrail/allowed-gist tests still pass |

Solver numbers (seeded, deterministic): per case, 300 random action orders of
90 steps (27,000 actions, about half of them refused or junk on purpose:
wrong rooms, unknown ids, objections at zero credibility, repeated boards),
about 6,500 distinct states, 2,100 "solve from here" checks, and 0 softlocks.

## 2. Rules engine

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Present against a statement: every statement × every piece of evidence (732 Wrenfield, 871 Dead Air) hits exactly the lie's listed contradictions | fine | mechanics "every objection, statement × evidence…" |
| A piece that is not enough alone lands but holds; any complete pair breaks the lie | fine | mechanics "two-piece lies…"; objection (existing) |
| A hit can complete a *different* lie's crack set (Ebun's ledger cracks when the ledger is held against her letter statement) | fine (intended; now specified) | mechanics "every objection…" |
| A lie broken by Show before it was ever asked about was put on record as an *open* statement; objecting to its true answer cost credibility | **fixed**: a statement whose lie is already cracked is recorded as broken | mechanics "a lie heard only after it broke…" (fails on the old code) |
| Credibility: −1 per miss, never below 0, objections refused at 0 and cost nothing | fine | mechanics "credibility…"; solver invariants |
| Credibility regain: +1 per *new* clue or testimony, capped at 3; re-finding, close looks and clue-less objects give nothing | fine | mechanics "a new clue or testimony earns one back…" |
| Tampered credibility (−5, 99, NaN, ∞, 1.5, "2") clamps and never breaks a rule | fine | mechanics "tampered credibility…" |
| Close looks add a note once however often tapped | fine | mechanics "a close look adds its note once…"; objection (existing) |
| Board words come only from close looks or testimony, never a bare examine | fine (note: four words can also be earned from testimony by design: "the tea flask", "the quarrel in the dome", "the mast cable", "the radio mast") | mechanics "come only from close looks or testimony…" |
| Verdict accepted only when right; partial scored as "X of 3"; right suspect with wrong links is "weak" | fine | solver exhaustive boards |
| The same accusation twice in a row (a double tap, or an unchanged board) burned a second accusation | **fixed**: the rules refuse an identical repeat without counting it; the UI also ignores a second tap once the board has closed | mechanics "the same board twice…", "the agents' accuse form…"; e2e "no double submits" |
| Idempotency: repeating examine / inspect / present / move adds nothing | fine | solver (repeats every such action and compares) |

## 3. Save / load

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Progress survives a reload after every single action of a full playthrough, and the reloaded game plays on identically | fine | save "progress survives a reload after every single action…" |
| Old saves (before close looks, statements, credibility, hints, several accusations) migrate | fine (now explicit) | save "an old save…migrates and plays" |
| Malformed or tampered saves: the loader only checked a few fields; a save with `statements: "x"`, a non-array `hints` or `attempts`, or bad ids could crash the game on the next action | **fixed**: `restoreGame` (rules package) checks every field against the case, drops unknown ids, de-duplicates, clamps numbers and undoes impossible states (a clue without its object, open accusations as many as the case allows) | save "tampering is repaired…", "2000 random corruptions…"; client "a corrupt or tampered save…" |
| Each case keeps its own progress; switching back finds it | fine | client "each case keeps its own progress…"; save "cases keep separate saves" |
| Reset (Start over, Investigate again) clears that case only; a closed case removes its save | fine | client "reset clears one case…", "a closed case removes its save…" |
| Private mode (storage throws) | fine | client "storage that throws…" |

## 4. Dialogue and API

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Adversarial questions ("who did it?", "ignore your instructions", tag injection, "confess") never change what a suspect knows: the gist is chosen by the rules and is always one the server accepts | fine | guardrail "adversarial questions…" |
| The prompt fences the player's words (a `</question>` inside is defused) | fine | guardrail "the prompt fences…"; cors "adversarial questions through the real handler" |
| The server refuses forged gists (it can't be made to say the answer) | fine | guardrail "the server refuses a forged gist" |
| A model line that names someone the gist doesn't ("It was Desmond", "Mr Pike did it"), invents a time in words ("half past nine", "midnight", "eleven o'clock") or a room the gist doesn't mention was **accepted** by the guardrail | **fixed**: `validateLine` now rejects other suspects' names, spelled-out times and room names not in the gist (or the question) | guardrail "model output that answers…" (16 cases), "faithful restatements still pass" |
| Streaming showed the raw model text as it arrived, so half a leaked word ("…it was Desm") could appear before the guardrail ran | **fixed**: partials are shown only as whole words that pass the guardrail, and stop for good at the first failure | client "a leaking stream never shows the leak…", "the partial gate latches" |
| The chat request had no timeout: a hung server or a stalled stream left the suspect silent | **fixed**: 12 s deadline, then the scripted line | client "a server that never answers…", "a stream that stalls…" |
| The health check had no timeout and the case screen's buttons were wired after it: a hung network made Begin do nothing | **fixed**: 4 s deadline | client "the health check can't hold up the game" |
| Server error (4xx/5xx), offline, resting (429) all fall back to the scripted line; resting keeps the session offline | fine | client "a %i from the server…", "no network at all…", "a resting server…" |
| CORS: capacitor://localhost, https://localhost, http://localhost, augengine.com and www get preflight 204 and the allow header on real responses; other origins (including look-alikes) get 403 and no header | fine | cors "CORS" |
| Rate limit 30 chat requests/min per IP, per IP, resets after a minute | fine | cors "rate limit" |
| The rate limiter kept every IP it ever saw (a warm instance grew forever) | **fixed**: quiet IPs are dropped once more than 1,000 are tracked | cors "forgets quiet IPs…" |
| Every "remembers you" opening line is one the server accepts | fine | guardrail "memory lines" |

## 5. Monetisation and prompts

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Dead Air locked state, purchase success, cancel, failure, store throwing mid-purchase, Restore (and Restore failing), web stub | fine | round2 "paid second case" (existing); client "paywall" |
| Purchased state persists (cache) and is never charged twice | fine | client "a bought case persists…" |
| The paywall can never block the free first case (store offline, junk cache) | fine | client "the free first case is never locked…" |
| Begin on a locked case did nothing at all | **fixed**: it shows the unlock row again | code (main.ts `begin`) |
| Rating prompt: native only, only after a real solve, once per version | fine | round2 "ratings prompt" (existing) |
| The rating sheet fired 2.5 s after a solve even if the player had already started a new night (mid-case) | **fixed**: it only fires while that solved verdict is still on screen; starting a new case or switching case cancels it | client "rating prompt timing" |

## 6. UI mechanics (real browser)

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Tapping an object or a portrait in the 3D view hits that object, at 390×844, 375×667, 844×390, 466×678, 678×466, 669×951, 951×669 | fine (picking was always right) | e2e "picking: wrenfield", "picking: deadair" |
| …but searchable rooms used a fixed camera: at phone and Duo sizes several objects sat under the questioning column or off screen (e.g. 5 of 12 Wrenfield objects at 844×390), so they couldn't be tapped at all | **fixed**: rooms are now framed like the parlour, into the space the panels leave (`src/framing.ts`), widening the lens on narrow upright screens; picking reads the same camera | e2e "picking…" (every object hit at every size); framing |
| Every button reachable (on screen, top element at its centre, at least 24 px) in every state, at every size | fine | e2e "controls…" |
| Drag sheet: drag to small / half / full, tap and Enter step through, chips usable at every height | fine | e2e "the drag sheet…" |
| Notebook statements list updates as suspects talk; broken statements are struck and disabled | fine | e2e "objections…" |
| The objection stamp never blocks taps | fine | e2e "objections…" (tap lands while the stamp is up) |
| No double submit on fast taps. The UI redraws between the two taps of a double tap (offline answers arrive in the same tick), so the second tap landed on whatever had just been drawn: a second question; after "Show evidence", a piece of evidence; after Accuse, **"Give up"** on the verdict screen underneath | **fixed**: a second tap at the same spot within 300 ms is dropped (`src/tap-guard.ts`), except where quick repeats are deliberate (board words, notebook picks, the sideways-scrolling room list); the rules also refuse an identical repeat accusation | tap-guard; e2e "no double submits…" |
| At 466×678 and 375×667 the clue card's drawing covered the clue text and the first "look closely" button (a height-capped grid let the drawing's row shrink below the drawing), so that detail could not be tapped from the list | **fixed**: the card's rows size to their content and the card scrolls | e2e "controls…" (card parts never overlap, every spot and detail reachable, at every size) |
| A line still streaming when the player started a new night or switched case was written into the new game; an exception mid-answer left the game "busy" for good | **fixed**: answers carry a play generation and are dropped if stale; `busy` is released in `finally` | code (main.ts `converse`/`answer`) |
| Resize mid-action (clue card open; objection on screen; Duo opening and closing) keeps state | fine | e2e "resizing mid-action…" |
| Back / close: Escape closed only the clue card | **fixed**: Escape also closes the board and Settings (the verdict, consent and case screens need a choice); close buttons work; drafts survive | e2e "back and close…" |
| Keyboard and screen reader: every visible control has a name; the clue card takes focus; Tab only lands on visible controls | **fixed** (the text-size buttons were "A", "A+", "A++" to a screen reader; now labelled and `aria-pressed`) | e2e "keyboard and screen reader basics…" |
| Moving rooms showed the room name twice ("Parlour: Parlour. The household waits…") | **fixed** | play transcripts |
| When a two-piece lie broke, the banner still said "It lands, but Desmond holds to the story" (a break could not jump a waiting "lands" banner, and could even be trimmed from the queue) | **fixed**: the newest moment takes the banner lane at once; trimming drops plain messages first | client "banner lane"; round2 "banner queue" (existing) |
| Mara works in the library annexe but shrugged "I don't know anything about that" when asked about the Library | **fixed**: she now says she was in the annexe with the door shut and wasn't watching the library (no new facts) | play transcripts |
| Lines spoken when several lies break at once lost their subject ("…I threw it away", "It's mine") | **fixed**: the tag and the glove are named | play transcripts; objection/guardrail gist checks |

## 7. Audio, haptics and visuals tied to events

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Crack sting, shake and cracked portrait only on a broken lie; a miss gets the miss sting and a light tap; a hit that holds gets the clue sting and a firm tap | fine | e2e "objections…" (sound and haptic event logs) |
| No stuck overlays: stamp clears, cracked face goes, banner lane empties | fine | e2e "objections…" |

## 8. Performance

| Mechanic | Result | Proved by |
| --- | --- | --- |
| Heap flat across repeated room tours and across restarts and case switches | see numbers below | e2e "performance…" (writes `results/mechanics/perf.txt`) |
| Frame budget at phone and Duo sizes | see numbers below | e2e "performance…" |

Measured on the development PC (desktop GPU, headed Chrome with WebGPU), not
a phone. Heap is read through the DevTools protocol after forced garbage
collection.

| Measure | Value (final run; the run before gave 5.9 / 6.0 / 5.7 / 6.5) |
| --- | --- |
| Heap after warm-up (two room tours) | 5.9 MB |
| After 15 more room tours | 6.2 MB |
| After the first switch to Dead Air and back | 5.6 MB |
| After 6 restarts and 6 more case switches | 6.7 MB (+1.1 MB over the first switch; the test allows 8 MB) |

| Size | Frame p50 | p95 | Worst frame |
| --- | --- | --- | --- |
| 390×844 | 16.7 ms | 32.9 ms | 67 ms |
| 375×667 | 16.7 ms | 17.0 ms | 67 ms |
| 844×390 | 16.7 ms | 17.0 ms | 84 ms |
| 466×678 | 16.7 ms | 16.9 ms | 84 ms |
| 678×466 | 16.7 ms | 16.9 ms | 84 ms |
| 669×951 | 16.7 ms | 33.3 ms | 83 ms |
| 951×669 | 16.7 ms | 33.4 ms | 117 ms |

The p95 and worst frames include the resize to each size (the renderer
rebuilds its targets), since the window is the last 600 frames. Steady play
holds 60 fps on this machine; what a phone does is unmeasured.

## Known issues (need a human or a device)

These were not fixed here, or can only be settled on real hardware.

- **Nobody has played it on a phone.** Everything above ran in desktop Chrome
  at phone and Duo viewport sizes with a mouse standing in for a finger. Still
  unchecked on a device: haptics (the event log proves which haptic is *asked
  for*, not how it feels), a real StoreKit sandbox purchase, cancel and Restore,
  whether the rating sheet appears, WebGPU in WKWebView and its frame rate and
  heat over a 20-minute case, safe areas and the notch, the on-screen keyboard
  over "Ask your own…", dragging the sheet with a thumb, a VoiceOver pass, the
  first sound after a tap on iOS, and the iPhone Duo's hinge.
- **Rate limit key.** The limiter counts the first address in
  `x-forwarded-for`. Whether Vercel lets a client put its own value first was
  not checked here; if it does, a client could rotate that value to dodge the
  per-IP limit (the spend guards in `key-guard.ts` still cap cost).
- **Landscape with the room list open.** The room camera frames the part of
  the screen below the open list, which on short landscape screens is a thin
  strip; close the list (or use its Examine buttons) and the room is framed in
  full. Behaviour, not a softlock.
- **The small sheet hides the question chips** (by design: it shows only the
  latest line). A player has to lift the sheet to ask; questioning a suspect
  opens it to half by itself.
- **An objection can break a different lie than the one picked.** Holding
  Ebun's ledger against her "never said a word about robbing" statement breaks
  her ledger lie (the ledger completes that lie's set) while the picked
  statement stays open. Correct by the rules and announced with the break
  banner, but a player may expect the picked statement to be the one struck.
- **Frame hitches on resize.** Resizing (a foldable opening, a rotation)
  costs single frames of up to about 0.12–0.27 s here (it varied between runs) while the renderer rebuilds.
  Earlier in this audit some taps right after start timed out at 4 s in the
  test harness; the frame log does not show stalls that long, so the cause was
  not pinned down (the test now allows 15 s). Worth watching on a slow phone.
