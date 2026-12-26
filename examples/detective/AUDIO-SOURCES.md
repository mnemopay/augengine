# Audio sources

Every sound in Midnight Casebook is synthesised at runtime by `src/audio.ts` with the
Web Audio API (oscillators, filtered noise, gain envelopes). No recordings, samples or
music files are bundled, so there are no third-party audio licences to track.

| Sound | How it is made |
|---|---|
| Wrenfield room bed | Band-passed white noise (wind) with slow gain and filter LFOs; a two-tone clock tick every second (filtered noise clicks) |
| Dead Air room bed | Low-passed brown noise with a 1.6 Hz swell (ceiling fan); 100/150/300 Hz sine hum (valve rack); random filtered-noise crackle |
| UI tick, panel open | Short sine / triangle blips |
| Clue found, testimony | Rising four-note triangle arpeggio |
| Lie broken | Falling sine thump plus a low-passed dissonant sawtooth cluster |
| Hint | Two soft sine bells |
| Wrong accusation (case still open) | Two low triangle notes |
| Verdict | Solved: I–IV–I triangle chords. Closed unsolved: descending minor sine chords |

Audio starts only after the first touch or key press (browser and WKWebView autoplay
rules), never carries information the screen doesn't show, and can be muted or turned
down in Settings.

If recorded sounds are added later, use CC0 sources only (Kenney audio packs, Freesound
with the CC0 filter, OpenGameArt CC0), check each licence at download, and list each file
here with its URL, author and licence.
