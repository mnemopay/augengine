/**
 * Sound, synthesised at runtime with the Web Audio API: no recordings, so no
 * third-party licences (see AUDIO-SOURCES.md). Two room beds (a windy country
 * house with a clock; a Lagos station with a ceiling fan and valve hum), UI
 * ticks, and stings for a clue, a broken lie, a hint, a miss and the verdict.
 *
 * Audio never carries information the screen doesn't: many people play muted.
 * Browsers (and WKWebView) only start audio after a user gesture, so
 * `unlockAudio` is wired to the first touch or key press.
 */
export type Sting = "tick" | "clue" | "crack" | "hint" | "miss" | "solved" | "failed" | "open";
export type Ambience = "wrenfield" | "deadair" | null;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let sfxBus: GainNode | null = null;
let bedBus: GainNode | null = null;
let enabled = true;
let volume = 0.7;
let bed: { stop: () => void; name: Ambience } | null = null;
let wantBed: Ambience = null;

function ensure(): AudioContext | null {
  if (ctx) return ctx;
  const AC = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    return null;
  }
  master = ctx.createGain();
  master.gain.value = enabled ? volume : 0;
  master.connect(ctx.destination);
  sfxBus = ctx.createGain();
  sfxBus.gain.value = 0.9;
  sfxBus.connect(master);
  bedBus = ctx.createGain();
  bedBus.gain.value = 0.55;
  bedBus.connect(master);
  return ctx;
}

/** Call from the first pointerdown / keydown. Safe to call repeatedly. */
export function unlockAudio(): void {
  const c = ensure();
  if (!c) return;
  const startBed = () => {
    if (wantBed && (!bed || bed.name !== wantBed)) setAmbience(wantBed);
  };
  if (c.state === "suspended") void c.resume().then(startBed, () => undefined);
  else startBed();
}

export function setSound(on: boolean, vol: number): void {
  enabled = on;
  volume = Math.min(1, Math.max(0, vol));
  if (ctx && master) master.gain.setTargetAtTime(enabled ? volume : 0, ctx.currentTime, 0.05);
}

function noiseBuffer(c: AudioContext, seconds: number, brown = false): AudioBuffer {
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    } else d[i] = w;
  }
  return buf;
}

function loopNoise(c: AudioContext, brown: boolean): AudioBufferSourceNode {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, 4, brown);
  src.loop = true;
  return src;
}

function lfo(c: AudioContext, rate: number, depth: number, target: AudioParam): OscillatorNode {
  const o = c.createOscillator();
  o.frequency.value = rate;
  const g = c.createGain();
  g.gain.value = depth;
  o.connect(g).connect(target);
  o.start();
  return o;
}

/** Start (or switch) the room bed. Null stops it. */
export function setAmbience(name: Ambience): void {
  wantBed = name;
  if (bed && bed.name === name) return;
  bed?.stop();
  bed = null;
  const c = ctx;
  if (!c || !bedBus || !name || c.state !== "running") return;
  const out = c.createGain();
  out.gain.value = 0;
  out.gain.setTargetAtTime(1, c.currentTime, 1.2);
  out.connect(bedBus);
  const nodes: Array<AudioScheduledSourceNode> = [];
  const timers: number[] = [];
  if (name === "wrenfield") {
    // Wind round the dome: band-passed noise, slowly swelling.
    const wind = loopNoise(c, false);
    const bp = c.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 420;
    bp.Q.value = 0.7;
    const wg = c.createGain();
    wg.gain.value = 0.05;
    wind.connect(bp).connect(wg).connect(out);
    nodes.push(wind, lfo(c, 0.07, 0.035, wg.gain), lfo(c, 0.05, 180, bp.frequency));
    wind.start();
    // A long-case clock, one tick a second.
    let tock = false;
    timers.push(
      window.setInterval(() => {
        if (c.state !== "running") return;
        click(c, out, tock ? 1700 : 2100, 0.05);
        tock = !tock;
      }, 1000),
    );
  } else {
    // Ceiling fan: brown noise with a slow rotating whoosh.
    const fan = loopNoise(c, true);
    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 380;
    const fg = c.createGain();
    fg.gain.value = 0.22;
    fan.connect(lp).connect(fg).connect(out);
    nodes.push(fan, lfo(c, 1.6, 0.07, fg.gain));
    fan.start();
    // Valve hum from the transmitter rack.
    for (const [f, v] of [[100, 0.012], [150, 0.006], [300, 0.003]] as const) {
      const o = c.createOscillator();
      o.frequency.value = f;
      const g = c.createGain();
      g.gain.value = v;
      o.connect(g).connect(out);
      o.start();
      nodes.push(o);
    }
    // Now and then a crackle from the monitor speaker.
    timers.push(
      window.setInterval(() => {
        if (c.state === "running" && Math.random() < 0.35) click(c, out, 3200 + Math.random() * 2000, 0.03);
      }, 700),
    );
  }
  bed = {
    name,
    stop: () => {
      for (const t of timers) window.clearInterval(t);
      out.gain.setTargetAtTime(0, c.currentTime, 0.3);
      window.setTimeout(() => {
        for (const n of nodes) {
          try {
            n.stop();
          } catch {
            /* already stopped */
          }
        }
        out.disconnect();
      }, 1500);
    },
  };
}

function click(c: AudioContext, dest: AudioNode, freq: number, gain: number): void {
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, 0.03);
  const hp = c.createBiquadFilter();
  hp.type = "bandpass";
  hp.frequency.value = freq;
  hp.Q.value = 4;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
  src.connect(hp).connect(g).connect(dest);
  src.start(t);
}

function tone(c: AudioContext, freq: number, start: number, dur: number, type: OscillatorType, peak: number, dest: AudioNode, glideTo?: number): void {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, start);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, start + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.02, dur / 4));
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(dest);
  o.start(start);
  o.stop(start + dur + 0.05);
}

const NOTE = (semi: number) => 440 * Math.pow(2, semi / 12);

/** The last stings asked for (whether or not sound is on), for the event checks in the tests. */
export const soundLog: Sting[] = [];

export function play(sting: Sting): void {
  soundLog.push(sting);
  if (soundLog.length > 100) soundLog.shift();
  const c = ctx;
  if (!c || !sfxBus || !enabled || c.state !== "running") return;
  const t = c.currentTime + 0.01;
  const out = sfxBus;
  switch (sting) {
    case "tick":
      tone(c, 1250, t, 0.05, "sine", 0.06, out);
      break;
    case "open":
      tone(c, 660, t, 0.08, "triangle", 0.05, out);
      tone(c, 990, t + 0.05, 0.1, "triangle", 0.04, out);
      break;
    case "clue":
      // A rising minor arpeggio on a soft bell.
      [0, 3, 7, 12].forEach((s, i) => tone(c, NOTE(s + 7), t + i * 0.07, 0.6, "triangle", 0.09, out));
      break;
    case "hint":
      tone(c, NOTE(12), t, 0.9, "sine", 0.07, out);
      tone(c, NOTE(19), t + 0.12, 0.9, "sine", 0.05, out);
      break;
    case "crack": {
      // A low thump that drops, then a dissonant stab.
      tone(c, 90, t, 0.45, "sine", 0.5, out, 38);
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(2400, t);
      lp.frequency.exponentialRampToValueAtTime(300, t + 0.9);
      lp.connect(out);
      for (const s of [-12, -11, -6, 1]) tone(c, NOTE(s), t + 0.04, 0.9, "sawtooth", 0.06, lp);
      break;
    }
    case "miss":
      tone(c, NOTE(-14), t, 0.5, "triangle", 0.12, out);
      tone(c, NOTE(-15), t + 0.35, 0.8, "triangle", 0.12, out);
      break;
    case "solved":
      // I – IV – I, a slow warm resolution.
      [[0, 4, 7], [5, 9, 12], [0, 4, 7, 12]].forEach((ch, i) => ch.forEach((s) => tone(c, NOTE(s - 9), t + i * 0.7, 1.4, "triangle", 0.07, out)));
      break;
    case "failed":
      [[0, 3, 7], [-2, 2, 5], [-4, 0, 3]].forEach((ch, i) => ch.forEach((s) => tone(c, NOTE(s - 12), t + i * 0.75, 1.5, "sine", 0.08, out)));
      break;
  }
}
