# The detective on iPhone

The same game, wrapped in a Capacitor shell so it ships through the App Store.
WebGPU inside WKWebView arrived with iOS 26 (September 2025) and flickered until the
26.4 fix, so the app requires iOS 26.4 or later; everything below that is not supported
rather than degraded. WKWebView caps WebGPU at 60 Hz.

## What the shell adds

- `capacitor.config.ts`: app id `com.augengine.detective`, web build served from the
  bundle, dark status bar drawn under the page, splash held until the first frame.
- `src/native.ts`: haptics (room moves, clues, evidence, verdict), status bar, splash.
  Every call is a no-op in a browser, so the web build is unchanged.
- `src/api-base.ts` + `VITE_DETECTIVE_API`: the dialogue API stays on augengine.com.
  `server/chat-api.ts` allow-lists the shell origins (`capacitor://localhost`,
  `http://localhost`) for CORS and answers preflights.
- Layouts (`src/layout.ts` sets `<html data-layout>`; the CSS in `index.html` keys off
  it): `portrait` for phones and the iPhone Duo's outer display, `landscape` for any
  sideways phone, the Duo's inner display flat and tablets, `split` for the Duo's inner
  display upright and tablets upright, `desktop` above 1100 px. Every layout uses
  `env(safe-area-inset-*)` on all four sides (the Duo's insets are asymmetric), 44 px
  touch targets and 16 px inputs (no zoom-on-focus). The layout is re-chosen on every
  resize, so folding or unfolding mid-case keeps the case, the conversation and the
  notebook exactly as they were (`e2e/round2.spec.ts` switches 466×678 → 669×951 →
  951×669 → 466×678 while playing). In `split` the dialogue and the notebook stop 12 px
  either side of the centre line, so nothing tappable sits on the hinge when the inner
  display is half folded. `main.ts` frames the cameras into whatever part of the screen
  the panels leave free.

## Build

```bash
cd examples/detective
node scripts/build-native.mjs          # dist/ with the API base baked in
npx cap add ios                        # once, on a Mac; generates ios/
npx cap sync ios                       # copies dist/ + plugins into the Xcode project
npx cap open ios                       # Xcode: set the team, run on a device
```

The `ios/` folder is not committed yet: `.github/workflows/ios-detective.yml` generates
it on a macOS runner on every push that touches the game, compiles an unsigned
simulator build, and uploads both as artifacts (`detective-ios-project`,
`detective-simulator-app`). Download the project artifact to work in Xcode without a
local `cap add ios`.

## Getting it onto a phone (TestFlight)

Needs, as repository secrets: `APPSTORE_KEY_ID`, `APPSTORE_ISSUER_ID`, `APPSTORE_P8`
(base64 of the App Store Connect API key), `IOS_TEAM_ID`, and a distribution
certificate as `IOS_CERT_P12` (base64) + `IOS_CERT_PASSWORD`, and the repository variable
`IOS_SIGNING_READY=true` (a job's `if` cannot see secrets). With those present the
`testflight` job archives, signs and uploads. Create the app record in App Store Connect
first with bundle id `com.augengine.detective`.

## App Review items handled in the game (2026-12 polish)

- **5.1.2(i) third-party AI disclosure:** scripted lines are the default. Before any of
  the player's words would go to the dialogue service, a sheet names OpenRouter and
  OpenAI and asks; "Keep scripted lines" is the primary choice; Settings can change it.
  If `DETECTIVE_MODEL` is pointed at another provider, update the sheet's wording in
  `index.html` and `main.ts` (`applyMode`).
- **1.2 generated content:** every generated line has "Report this line" (swaps in the
  scripted line, keeps a local record, opens an email); Settings shows the contact
  address augengine@mnemopay.com. Confirm that inbox is monitored before submitting.
- The `encounter.html` web demo is not in the app: `scripts/build-native.mjs` deletes it
  from `dist/` and the intro hides its link when `Capacitor.isNativePlatform()`.
- Share links inside the app point at `https://augengine.com/detective/?case=…`
  (`shareUrl` in `src/share.ts`), never `capacitor://localhost`; share text says
  "Midnight Casebook"; the "Save card image" download link is hidden in the app (the
  share sheet covers it).
- Accessibility: text size (A / A+ / A++), high contrast, 44 px touch targets on phones,
  no meta text under 13 px, `prefers-reduced-motion` respected.
- Sound: synthesised at runtime (`src/audio.ts`, `AUDIO-SOURCES.md`); unlocked on the
  first touch, as WKWebView requires.

## In-app purchase: Dead Air (one-time unlock)

- Create a **non-consumable** in App Store Connect with product id
  **`com.augengine.detective.case.deadair`** (reference name "Dead Air case"). Suggested
  tier: $2.99 (the research note's $1.99–$2.99 band for single cases). Add the review
  screenshot of the case-select screen showing the lock, and turn on Family Sharing if
  wanted. The Paid Apps agreement must be active before StoreKit returns the product.
- The game reads the price from StoreKit (`product.priceString`), as App Review
  requires; the `$2.99` in `src/purchases-core.ts` (`PRICE_PLACEHOLDER`) is only shown
  on the web preview, where the stub unlocks for free.
- Plugin: `@capgo/native-purchases` 9.0.0 (peer `@capacitor/core ^9`, StoreKit 2 on
  iOS, ~145k downloads a week, updated 2026-12-01 when checked). It is wired only behind
  `src/purchases.ts`; swap it there if needed. `npx cap sync ios` adds it to the Xcode
  project; enable the **In-App Purchase** capability on the app id.
- Ownership comes from StoreKit's current entitlements on the device
  (`getPurchases({ onlyCurrentEntitlements: true })`), refreshed at start-up and cached
  for offline play. There is no receipt server: it unlocks a single-player case.
- "Restore purchases" is on the locked case and in Settings (Apple requires one).
- Not yet exercised: a sandbox or StoreKit-configuration purchase on a device or the
  simulator. Add a `.storekit` configuration file in Xcode to test without App Store
  Connect.

## Ratings prompt

- `@capgo/capacitor-in-app-review` 9.0.0 (peer `@capacitor/core ^9`,
  `SKStoreReviewController` on iOS). `@capacitor-community/in-app-review` was checked too:
  its latest (8.0.0) only declares Capacitor 8 support, so it was not used.
- Asked 2.5 s after a case the player solved (never after a miss, a closed case or
  "show me what happened"), at most once per app version (`src/review.ts`; the version is
  `package.json`'s, baked in by `vite.config.ts`, so bump it with the Xcode marketing
  version). Apple shows the sheet at most three times a year and may show nothing.

## Performance on older iPhones (December 2026 pass)

Shared code lives in the engine (`@mnemopay/augengine/runtime/perf`, `mobile.ts`); the
Casebook tier table is `src/quality.ts`. The racer's MOBILE.md describes the same machinery.

### Quality tiers

| Tier | Pixel ratio cap | TAA render scale | SSAO | Shadows |
|---|---|---|---|---|
| high (the shipped look) | 3 | 0.85 | on | soft (PCSS) |
| medium | 2 | 0.85 | on | soft (PCSS) |
| low | 2 | 0.7 | off | low (hardware PCF) |

- **Setting**: `"auto"` (default) or a forced tier, saved on the device (`localStorage` key
  `midnight-casebook:quality`). The settings screen calls `setQuality(setting)` /
  `getQuality()` (exported from `src/main.ts`; also `window.__detective.setQuality` /
  `getQuality`). `?quality=high` forces a tier for one page load without saving it (store
  captures use it). `?ao=0` and `?shadows=0` still switch those off on any tier.
- **Auto**: starts at high (or the tier auto settled on in this device's last 14 days). While
  auto is still measuring the building is drawn every frame; after a 1.5 s / 30-frame warm-up,
  3 s and at least 90 frames decide once: mean frame time over 20 ms or more than 10% of frames
  over 33 ms drops one tier, a mean over 28 ms (or mostly stalls) two. Automated browsers keep
  the starting tier unless `?governor=1`.

### Perf readout for testers

A three-finger tap toggles it, or `?perf=1` (`window.__detective.perfReadout(true)`). It shows
fps, frame time median and 95th percentile (last 3 s), frames over 33 ms in the last 10 s, the
render resolution (internal TAA size, canvas, pixel ratio, scale, AO), the tier and why, the JS
heap (`n/a` in WKWebView), draw calls, whether the 3D view is idle, and the adapter strings. It
sits bottom-left above every panel, ignores touches, and refreshes twice a second.

### Rendering only when something changes

The building does not move by itself. After any change (a tap or drag, a room move, the UI, a
portrait or prop finishing its upload, the camera reframing for a panel) the view renders 48
more frames so TAA and SSAO settle, then stops redrawing until the next change, with one
refresh a second as a safety net. Changes are caught three ways: input events, a hash of every
world matrix and the camera, and the renderer's content version (uploads). `?idle=0` turns
pacing off for A/B checks.

### Measured

Headless Chrome with the real WebGPU adapter on the development laptop (Intel UHD gen-11),
not a phone. Script: `node scripts/perf-mobile.mjs` (repo root); data and stills in
`results/perf/`. Wrenfield parlour with props loaded, 440×956 @3x, top tier forced.

| Measure | Before | After |
|---|---|---|
| JS allocation per drawn frame | 517 KB/frame | 48 KB/frame (10.7× less) |
| Minor GCs per 600 drawn frames (V8 trace) | 82 | 26 |
| GC time per 600 drawn frames | 268 ms | 102 ms |
| Frame time median / p95 while drawing | 83.2 / 116.8 ms | 66.7 / 100.1 ms (GPU-bound; machine load varies) |
| Untouched room: frames drawn of 300 | 300 | 49 (a settle window, then idle) |
| Untouched room: GCs / GC time per 300 frames | 71 minor, 395 ms | 3 minor, 16 ms |

The remaining ~48 KB is mostly the renderer reading material fields of many differently
shaped material objects (V8 boxes those doubles) and the frame's GPU command objects.

Visual check: the parlour still is bit-identical before and after. Pacing: the frame left on
screen while idle differs from the frame after the pacer wakes by 1,109 pixels over 2 levels
(max 35 of 255), the same order as two continuously drawn frames a second apart (796 pixels,
max 28): TAA's ordinary frame-to-frame variation.

## Known gaps before a store submission

- Device performance is still unmeasured on hardware: open with `?perf=1` (or a three-finger
  tap) on an iPhone 12-class phone and the 18 Pro Max and note the tier auto picks.
- Clue objects in the 3D rooms are still coloured primitives; the close-up cards are
  SVG drawings (`src/clue-art.ts`). Painted card art would be a step up.
- No app icon or launch image set. China mainland availability still to exclude. The
  purchase and the rating sheet have not been run on a device (see above).
- Not yet tried on a phone: the playthrough was checked in desktop Chrome at 390×844,
  375×667, 844×390 and the iPhone Duo sizes 466×678, 678×466, 669×951 and 951×669
  (screenshots in `results/round2/`), not on hardware; a real hinge, the live
  fold/unfold animation and audio unlock and haptics in WKWebView are untested.
  The consent sheet and "Report this line" have not been exercised against a live
  dialogue API (the check ran offline).
- Model dialogue needs the network and the shared key; scripted lines are the default.
- Review risk under App Store guideline 4.2 (web wrappers) is mitigated by offline
  play, haptics and native sharing; keep adding native value rather than removing it.
