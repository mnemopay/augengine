/**
 * Fight audio for phones: recorded impact samples layered with synthesised transients, through a
 * mix built for small speakers.
 *
 *   PhoneMix     AudioContext -> master -> high-pass (phone speakers cannot move sub-bass, so the
 *                energy goes where they can play it) -> compressor -> soft-clip ceiling
 *                (-1.5 dBFS) -> out. iOS: navigator.audioSession.type = "playback" so sound plays
 *                with the ring/silent switch on (WKWebView, iOS 17+); suspends while the page is hidden.
 *   ImpactAudio  named sample banks (variants picked round-robin, slight pitch spread) + the synth
 *                layers: thump (body, with a 2nd harmonic so it survives a phone speaker), crack
 *                (band-passed noise, the "bone" layer - no gore), slap (skin / cloth), whoosh, metal
 *                clang. A hit = a recorded punch + synth crack/slap scaled by weight + an optional
 *                grunt. Ambience beds loop under everything.
 * Starts only after a user gesture (`unlock()`), as browsers and WKWebView require.
 */

/** Soft-clip curve: linear to 0.7, then a tanh knee into the ceiling. */
export function ceilingCurve(ceiling = 0.84, n = 4096): Float32Array {
  const c = new Float32Array(n);
  const knee = 0.7, room = ceiling - knee;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    c[i] = Math.sign(x) * (a <= knee ? a : knee + room * Math.tanh((a - knee) / room));
  }
  return c;
}

export class PhoneMix {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  /** Effects and ambience sub-buses (into master). */
  sfx: GainNode | null = null;
  bed: GainNode | null = null;
  private hiddenHandler: (() => void) | null = null;

  /** Must be called from a user gesture. Safe to call again (resumes). */
  unlock(): boolean {
    if (this.ctx) { void this.ctx.resume().catch(() => {}); return true; }
    try {
      const w = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      const Ctor = w.AudioContext ?? w.webkitAudioContext;
      if (!Ctor) return false;
      const ctx = new Ctor();
      this.ctx = ctx;
      const master = ctx.createGain();
      master.gain.value = 0.8;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 70;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 6;
      comp.ratio.value = 8;
      comp.attack.value = 0.002;
      comp.release.value = 0.18;
      const clip = ctx.createWaveShaper();
      clip.curve = ceilingCurve() as Float32Array<ArrayBuffer>;
      master.connect(hp).connect(comp).connect(clip).connect(ctx.destination);
      this.master = master;
      this.sfx = ctx.createGain();
      this.sfx.connect(master);
      this.bed = ctx.createGain();
      this.bed.gain.value = 0.5;
      this.bed.connect(master);
      try {
        const nav = navigator as Navigator & { audioSession?: { type: string } };
        if (nav.audioSession) nav.audioSession.type = "playback";
      } catch { /* not iOS */ }
      if (typeof document !== "undefined") {
        this.hiddenHandler = () => this.setPaused(document.hidden);
        document.addEventListener("visibilitychange", this.hiddenHandler);
      }
      return true;
    } catch {
      this.ctx = null;
      return false;
    }
  }

  setPaused(on: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (on && ctx.state === "running") void ctx.suspend().catch(() => {});
    else if (!on && ctx.state === "suspended") void ctx.resume().catch(() => {});
  }

  /** Master volume 0..1. */
  setVolume(v: number): void {
    if (this.master) this.master.gain.value = 0.8 * Math.max(0, Math.min(1, v));
  }
}

export interface SampleSpec {
  /** Bank name, e.g. "punchHeavy". */
  bank: string;
  url: string;
  gain?: number;
}

export class ImpactAudio {
  readonly mix = new PhoneMix();
  muted = false;
  private noise: AudioBuffer | null = null;
  private readonly banks = new Map<string, { buffers: AudioBuffer[]; gain: number; next: number }>();
  private readonly pending: SampleSpec[] = [];
  private beds: AudioBufferSourceNode[] = [];
  private seed = 12345;

  constructor(private readonly fetcher: (url: string) => Promise<ArrayBuffer> = async (u) => (await fetch(u)).arrayBuffer()) {}

  /** Register samples to load (they load on unlock; hits play synth-only until they arrive). */
  addSamples(specs: SampleSpec[]): void {
    this.pending.push(...specs);
  }

  unlock(): void {
    const first = !this.mix.ctx;
    if (!this.mix.unlock()) return;
    if (!first) return;
    const ctx = this.mix.ctx!;
    const len = Math.floor(ctx.sampleRate * 0.5);
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < len; i++) { s = (s * 1103515245 + 12345) >>> 0; d[i] = (s / 4294967295) * 2 - 1; }
    void this.loadAll();
  }

  private async loadAll(): Promise<void> {
    const ctx = this.mix.ctx;
    if (!ctx) return;
    await Promise.all(this.pending.map(async (s) => {
      try {
        const buf = await ctx.decodeAudioData(await this.fetcher(s.url));
        let b = this.banks.get(s.bank);
        if (!b) { b = { buffers: [], gain: s.gain ?? 1, next: 0 }; this.banks.set(s.bank, b); }
        b.buffers.push(buf);
      } catch { /* missing sample: the synth layer still plays */ }
    }));
  }

  get ready(): boolean {
    return !!this.mix.ctx && !this.muted;
  }

  hasBank(bank: string): boolean {
    return (this.banks.get(bank)?.buffers.length ?? 0) > 0;
  }

  private rand(): number {
    this.seed = (this.seed * 1103515245 + 12345) >>> 0;
    return this.seed / 4294967295;
  }

  /** Play one variant of a bank. Returns false if the bank has no samples (yet). */
  sample(bank: string, gain = 1, rate = 1, delay = 0): boolean {
    if (!this.ready) return false;
    const b = this.banks.get(bank);
    if (!b || b.buffers.length === 0) return false;
    const ctx = this.mix.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = b.buffers[b.next++ % b.buffers.length]!;
    src.playbackRate.value = rate * (0.94 + this.rand() * 0.12);
    const g = ctx.createGain();
    g.gain.value = gain * b.gain;
    src.connect(g).connect(this.mix.sfx!);
    src.start(ctx.currentTime + 0.003 + delay);
    return true;
  }

  /**
   * Duck the ambience beds by `db` decibels for about `dur` seconds (a big hit makes room for
   * itself), then ease back. Opt-in: nothing calls it unless the game does.
   */
  duck(db: number, dur = 0.3): void {
    if (!this.ready || !this.mix.bed || !(db > 0)) return;
    const g = this.mix.bed.gain, t = this.mix.ctx!.currentTime;
    const base = 0.5, k = Math.pow(10, -db / 20);
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(base * k, t + 0.015);
    g.setValueAtTime(base * k, t + Math.max(0.02, dur * 0.4));
    g.linearRampToValueAtTime(base, t + dur);
  }

  /** Start looping ambience beds (e.g. market walla, flyover traffic, generator hum). */
  startBeds(beds: Array<{ bank: string; gain: number }>): void {
    if (!this.ready) return;
    const ctx = this.mix.ctx!;
    for (const s of this.beds) { try { s.stop(); } catch { /* stopped */ } }
    this.beds = [];
    for (const bed of beds) {
      const b = this.banks.get(bed.bank);
      const buf = b?.buffers[0];
      if (!buf) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = bed.gain;
      src.connect(g).connect(this.mix.bed!);
      src.start(ctx.currentTime + 0.05, this.rand() * buf.duration);
      this.beds.push(src);
    }
  }

  // -- synth layers ---------------------------------------------------------------------------

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  /** Body thump with a 2nd harmonic (audible on phone speakers). */
  thump(t: number, f0: number, f1: number, peak: number, decay: number): void {
    const c = this.mix.ctx!;
    for (const [mul, k] of [[1, 1], [2, 0.45]] as const) {
      const o = c.createOscillator();
      o.type = "sine";
      o.frequency.setValueAtTime(f0 * mul, t);
      o.frequency.exponentialRampToValueAtTime(f1 * mul, t + decay);
      const g = c.createGain();
      this.env(g, t, peak * k, 0.003, decay);
      o.connect(g).connect(this.mix.sfx!);
      o.start(t);
      o.stop(t + decay + 0.05);
    }
  }

  burst(t: number, type: BiquadFilterType, freq: number, q: number, peak: number, decay: number, rate = 1): void {
    const c = this.mix.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = rate;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    this.env(g, t, peak, 0.002, decay);
    src.connect(f).connect(g).connect(this.mix.sfx!);
    src.start(t, this.rand() * 0.3);
    src.stop(t + decay + 0.05);
  }

  /**
   * A blow. weight 0..1 (jab ~0.2, heavy ~0.6, finisher 1). Recorded punch (medium / heavy bank)
   * + synth thump, crack and slap; `grunt` adds a wordless vocal from the given bank.
   */
  hit(weight: number, opts: { counter?: boolean; armor?: boolean; grunt?: string; body?: boolean } = {}): void {
    if (!this.ready) return;
    const t = this.mix.ctx!.currentTime + 0.004;
    const w = Math.max(0, Math.min(1, weight));
    const sampled = this.sample(w > 0.4 || opts.counter ? "punchHeavy" : "punchMedium", 0.7 + w * 0.5, 1.05 - w * 0.15);
    if (opts.body) this.sample("bodySoft", 0.5 + w * 0.3, 1);
    this.thump(t, 110 - w * 35, 55, (sampled ? 0.25 : 0.5) + w * 0.4, 0.08 + w * 0.14);
    this.burst(t, "highpass", 4200, 0.7, 0.18 + w * 0.15, 0.012);
    if (w > 0.25 || opts.counter) this.burst(t + 0.006, "bandpass", 2600 - w * 900, 6, 0.3 + w * 0.45, 0.025 + w * 0.02, 1.4);
    if (w > 0.6) this.burst(t + 0.02, "bandpass", 1500, 4, 0.35, 0.05, 0.8);
    if (opts.armor) this.burst(t, "bandpass", 900, 3, 0.3, 0.05);
    if (opts.grunt && this.rand() < 0.6) this.sample(opts.grunt, 0.55, 0.95 + this.rand() * 0.15, 0.02);
  }

  block(): void {
    if (!this.ready) return;
    const t = this.mix.ctx!.currentTime + 0.004;
    if (!this.sample("bodySoft", 0.6, 1.3)) this.thump(t, 150, 95, 0.35, 0.06);
    this.burst(t, "bandpass", 1200, 2, 0.28, 0.03);
  }

  whoosh(weight = 0.3): void {
    if (!this.ready) return;
    const c = this.mix.ctx!;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = "bandpass";
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(500, t);
    f.frequency.exponentialRampToValueAtTime(1600 + weight * 1200, t + 0.1);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.1 + weight * 0.12, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    src.connect(f).connect(g).connect(this.mix.sfx!);
    src.start(t, this.rand() * 0.3);
    src.stop(t + 0.2);
  }

  /** A body into a prop: recorded metal / wood bank by kind, plus a synth ring. */
  clang(kind: string): void {
    if (!this.ready) return;
    const c = this.mix.ctx!;
    const t = c.currentTime + 0.004;
    const bank = kind === "crate" || kind === "plank" || kind === "stall" ? "wood" : kind === "wall" || kind === "pillar" ? "bodySoft" : "metal";
    this.sample(bank, 1, kind === "railing" ? 1.25 : kind === "generator" ? 0.8 : 1);
    this.sample("punchHeavy", 0.6, 0.85);
    const base = kind === "generator" ? 180 : kind === "railing" ? 520 : kind === "shutter" ? 260 : 120;
    for (const [mul, peak] of [[1, 0.12], [2.76, 0.07], [5.4, 0.04]] as const) {
      const o = c.createOscillator();
      o.type = "square";
      o.frequency.value = base * mul * (0.98 + this.rand() * 0.04);
      const g = c.createGain();
      this.env(g, t, peak, 0.003, kind === "wall" ? 0.15 : 0.6);
      const f = c.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = 3000;
      o.connect(f).connect(g).connect(this.mix.sfx!);
      o.start(t);
      o.stop(t + 0.8);
    }
    if (kind === "shutter") for (let i = 0; i < 6; i++) this.burst(t + 0.05 + i * 0.045, "bandpass", 1800, 5, 0.1, 0.03);
  }

  /** A short rising tone when a counter window opens (helps on glass). */
  cue(): void {
    if (!this.ready) return;
    const c = this.mix.ctx!;
    const t = c.currentTime;
    const o = c.createOscillator();
    o.type = "triangle";
    o.frequency.setValueAtTime(660, t);
    o.frequency.exponentialRampToValueAtTime(990, t + 0.07);
    const g = c.createGain();
    this.env(g, t, 0.07, 0.005, 0.09);
    o.connect(g).connect(this.mix.sfx!);
    o.start(t);
    o.stop(t + 0.12);
  }
}
