import { effectDefinition, REACTIONS } from './reactions.mjs';
const gameSamples = {
  call: '/sounds/call.wav',
  raise: '/sounds/raise.wav',
  check: '/sounds/check.wav',
  deal: '/sounds/deal.wav',
  win: '/sounds/win.wav',
  'your-turn': '/sounds/your-turn.wav',
} as const;
type GameSample = keyof typeof gameSamples;
export type PokerSound = GameSample | 'raise' | 'allin' | keyof typeof REACTIONS | 'riverKingSplash';
export class PokerAudio {
  private context: AudioContext | null = null;
  private nodes = new Set<AudioScheduledSourceNode>();
  private samples = new Map<GameSample, Promise<AudioBuffer | null>>();
  enabled = true;
  constructor(private readonly preloadGameSounds = false) {}
  private generation = 0;
  unlock() {
    if (!this.enabled) return;
    try {
      const C = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!C) return;
      if (!this.context || this.context.state === 'closed') {
        this.cancel();
        this.samples.clear();
        this.context = new C();
      }
      if (this.preloadGameSounds) {
        for (const kind of Object.keys(gameSamples) as GameSample[]) void this.loadSample(this.context, kind);
      }
      if (this.context.state !== 'running') void this.context.resume().catch(() => { });
    } catch {/* Audio is optional on browsers without Web Audio. */ }
  }
  recover() {
    // Do not create an audio context before the first user gesture.
    if (this.context && this.enabled && !document.hidden) this.unlock();
  }
  setEnabled(value: boolean) {
    this.enabled = value;
    if (!value) this.cancel();
  }
  cancel() {
    this.generation++;
    for (const n of this.nodes) {
      try {
        n.stop();
      } catch { }
    }
    this.nodes.clear();
  }
  private source(node: AudioScheduledSourceNode) {
    this.nodes.add(node);
    node.onended = () => this.nodes.delete(node);
  }
  private loadSample(ctx: AudioContext, kind: GameSample) {
    let pending = this.samples.get(kind);
    if (!pending) {
      pending = fetch(gameSamples[kind]).then(response => {
        if (!response.ok) throw new Error('Game audio unavailable');
        return response.arrayBuffer();
      }).then(bytes => ctx.decodeAudioData(bytes)).catch(() => {
        this.samples.delete(kind);
        return null;
      });
      this.samples.set(kind, pending);
    }
    return pending;
  }
  play(kind: PokerSound, delayMs = 0) {
    const ctx = this.context;
    if (!this.enabled || !ctx || document.hidden) return;
    if (ctx.state !== 'running' && ctx.state !== 'closed') {
      const generation = this.generation,
        target = performance.now() + delayMs;
      void ctx.resume().then(() => {
        if (this.generation === generation && this.context === ctx && ctx.state === 'running' && performance.now() <= target + 350) this.play(kind, Math.max(0, target - performance.now()));
      }).catch(() => { });
      return;
    }
    if (ctx.state !== 'running') return;
    const at = ctx.currentTime + Math.max(0, delayMs) / 1000;
    const social = effectDefinition(kind);
    const impact = ctx.currentTime + Math.max(0, delayMs + (social?.impactAt || 0)) / 1000;
    const sample = kind === 'allin' ? 'call' : kind;
    if (Object.hasOwn(gameSamples, sample)) {
      const generation = this.generation;
      void this.loadSample(ctx, sample as GameSample).then(buffer => {
        if (!buffer || generation !== this.generation || !this.enabled ||
            document.hidden || ctx.state !== 'running' || ctx.currentTime > at + .35) return;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        this.source(src);
        src.start(Math.max(at, ctx.currentTime));
      });
      return;
    }
    const noise = (time: number, duration: number, frequency: number, volume: number) => {
      const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate),
        data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource(),
        filter = ctx.createBiquadFilter(),
        gain = ctx.createGain();
      src.buffer = buffer;
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(frequency, time);
      filter.Q.value = .7;
      gain.gain.setValueAtTime(.001, time);
      gain.gain.linearRampToValueAtTime(volume, time + .006);
      gain.gain.exponentialRampToValueAtTime(.001, time + duration);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      this.source(src);
      src.start(time);
      src.stop(time + duration);
    };
    const tone = (time: number, frequency: number, duration: number, volume: number, decay = 1, waveform: OscillatorType = 'sine') => {
      const osc = ctx.createOscillator(),
        gain = ctx.createGain();
      osc.type = waveform;
      osc.frequency.setValueAtTime(frequency, time);
      osc.frequency.exponentialRampToValueAtTime(frequency * decay, time + duration);
      gain.gain.setValueAtTime(.001, time);
      gain.gain.linearRampToValueAtTime(volume, time + .004);
      gain.gain.exponentialRampToValueAtTime(.001, time + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      this.source(osc);
      osc.start(time);
      osc.stop(time + duration);
    };
    if (kind === 'chappal') {
      if (delayMs >= 0) noise(at, .08, 1400, .025);
      noise(impact, .042, 2600, .28);
      noise(impact + .006, .064, 650, .15);
      tone(impact, 115, .055, .09);
    } else if (kind === 'cheers') {
      // Glass rings at stable frequencies. The short attack is the rims touching.
      noise(impact, .015, 5100, .055);
      tone(impact, 1700, .2, .065);
      tone(impact + .005, 2920, .11, .035);
      tone(impact + .011, 2200, .15, .022);
    } else if (kind === 'laugh') {
      // Three springy, descending cartoon chuckles.
      [490, 560, 420].forEach((pitch, index) => {
        const onset = impact + index * .13;
        tone(onset, pitch, .115, .075, .67, 'triangle');
        tone(onset + .014, pitch * 2, .078, .035, .60);
        noise(onset, .055, 1400, .055);
      });
    } else if (kind === 'tomato') {
      // Initial soft crush with short, irregular wet transients and a pulp tail.
      noise(impact, .11, 580, .19);
      noise(impact + .007, .035, 1940, .12);
      noise(impact + .021, .085, 1060, .11);
      noise(impact + .048, .034, 2760, .042);
      noise(impact + .062, .13, 380, .07);
    } else if (kind === 'bucket') {
      // Handle against steel, then the weight of the pour and a spray tail.
      if (delayMs + 640 >= 0) {
        tone(impact - .32, 1080, .09, .022, .99);
        tone(impact - .32, 1710, .07, .016, .99);
      }
      if (delayMs + 740 >= 0) noise(impact - .22, .24, 710, .055);
      noise(impact, .14, 370, .23);
      noise(impact + .012, .36, 1280, .18);
      noise(impact + .09, .46, 3470, .09);
      [.25, .33, .39, .53].forEach((offset, i) => noise(impact + offset, .065, 1630 + i * 460, .04));
    } else if (kind === 'dance') {
      // Heel strikes and paired hand claps in time with the two turns.
      [0, .25, .5, .875, 1, 1.25].forEach((offset, i) => {
        const beat = impact + offset;
        if (i === 2 || i === 5) {
          noise(beat, .047, 1410, .095);
          noise(beat + .012, .074, 2200, .055);
        } else {
          tone(beat, 149, .071, .08, .56);
          noise(beat, .032, 790, .08);
        }
      });
    } else if (kind === 'eggSplat') {
      // Brittle shell first, then the thicker wet slap underneath.
      noise(impact, .027, 2990, .14);
      noise(impact + .008, .098, 890, .19);
      noise(impact + .028, .105, 440, .088);
      noise(impact + .065, .05, 1540, .045);
    } else if (kind === 'bluffer') {
      // A low plop at landing and a short, softer settling sound.
      tone(impact, 152, .12, .12, .43, 'sine');
      noise(impact + .006, .10, 550, .16);
      tone(impact + .073, 102, .074, .045, .74, 'sine');
    } else if (kind === 'riverKingSplash') {
      noise(impact, .19, 1100, .15);
      noise(impact + .04, .28, 670, .09);
      tone(impact + .12, 185, .11, .035, .57);
    } else if (kind === 'lucky') {
      [660, 880, 1100].forEach((pitch, index) => tone(impact + index * .08, pitch, .16, .045));
    } else if (kind === 'badBeat') {
      noise(impact, .25, 480, .12);
      tone(impact, 240, .38, .065, .35);
    }
  }
}
