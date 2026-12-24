/**
 * The game's sounds, synthesized with Web Audio. `SOUNDS` describes each one as layers of tones and
 * filtered noise; `SoundMixer` decides what is heard and how loudly; `sound` plays it.
 */

interface LayerBase {
  /** The tone's pitch, or the noise filter's cutoff, at the start and at the end. */
  hz: readonly [from: number, to: number];
  seconds: number;
  gain: number;
  delay?: number;
  attack?: number;
}
type Layer = LayerBase & (
  | { tone: "sine" | "triangle" | "square" | "sawtooth"; /** Low-pass cutoff that dulls a harsh wave. */ cutoff?: number }
  | { noise: "lowpass" | "bandpass" | "highpass"; q?: number }
);

interface SoundDefinition {
  /** The least time between two starts. A volley closer together than this is heard as one. */
  gap: number;
  /** How many may sound at once. */
  voices: number;
  /** Repeated sounds vary in pitch by up to this share, or a crowd sounds like a machine. */
  vary?: number;
  layers: readonly Layer[];
}

const SOUNDS = {
  // Interface and orders: short, dry and quiet, since the player hears them hundreds of times.
  select: { gap: 0.05, voices: 2, layers: [
    { tone: "triangle", hz: [1500, 1120], seconds: 0.05, gain: 0.26 },
    { noise: "highpass", hz: [4200, 4200], seconds: 0.014, gain: 0.12 },
  ] },
  order: { gap: 0.08, voices: 2, layers: [
    { tone: "sine", hz: [620, 640], seconds: 0.07, gain: 0.16 },
    { tone: "sine", hz: [930, 940], seconds: 0.1, gain: 0.14, delay: 0.055 },
  ] },
  "attack-order": { gap: 0.08, voices: 2, layers: [
    { tone: "square", hz: [466, 440], seconds: 0.07, gain: 0.09, cutoff: 1900 },
    { tone: "square", hz: [349, 311], seconds: 0.13, gain: 0.1, cutoff: 1500, delay: 0.075 },
  ] },
  place: { gap: 0.1, voices: 1, layers: [
    { tone: "sine", hz: [135, 46], seconds: 0.24, gain: 0.5 },
    { noise: "lowpass", hz: [950, 180], seconds: 0.13, gain: 0.3 },
    { tone: "triangle", hz: [1850, 1700], seconds: 0.05, gain: 0.05, delay: 0.02 },
  ] },
  denied: { gap: 0.18, voices: 1, layers: [
    { tone: "sawtooth", hz: [116, 104], seconds: 0.18, gain: 0.16, cutoff: 620 },
    { tone: "sawtooth", hz: [123, 110], seconds: 0.18, gain: 0.16, cutoff: 620 },
  ] },

  // Economy and production.
  "unit-ready": { gap: 0.25, voices: 1, layers: [
    { tone: "triangle", hz: [523, 523], seconds: 0.13, gain: 0.13 },
    { tone: "triangle", hz: [784, 784], seconds: 0.17, gain: 0.13, delay: 0.09 },
    { tone: "triangle", hz: [1047, 1047], seconds: 0.3, gain: 0.1, delay: 0.18 },
  ] },
  "construction-complete": { gap: 0.25, voices: 1, layers: [
    { noise: "bandpass", hz: [1900, 1500], seconds: 0.045, gain: 0.4, q: 2 },
    { tone: "sine", hz: [185, 82], seconds: 0.18, gain: 0.4 },
    { noise: "bandpass", hz: [1200, 900], seconds: 0.06, gain: 0.4, q: 2, delay: 0.13 },
    { tone: "triangle", hz: [392, 392], seconds: 0.3, gain: 0.12, delay: 0.16 },
    { tone: "triangle", hz: [587, 587], seconds: 0.4, gain: 0.09, delay: 0.16 },
  ] },
  delivery: { gap: 0.3, voices: 1, vary: 0.02, layers: [
    { tone: "sine", hz: [1760, 1760], seconds: 0.05, gain: 0.055 },
    { tone: "sine", hz: [2349, 2349], seconds: 0.09, gain: 0.04, delay: 0.045 },
  ] },

  // Combat. The gaps and voices keep a battle of dozens to a handful of sounds at a time.
  "melee-strike": { gap: 0.07, voices: 4, vary: 0.09, layers: [
    { noise: "bandpass", hz: [5200, 1300], seconds: 0.12, gain: 0.55, q: 1.2, attack: 0.02 },
    { tone: "triangle", hz: [2650, 1900], seconds: 0.08, gain: 0.1, delay: 0.035 },
  ] },
  "hornet-shot": { gap: 0.06, voices: 4, vary: 0.06, layers: [
    { tone: "sawtooth", hz: [1450, 240], seconds: 0.14, gain: 0.2, cutoff: 2800 },
    { tone: "sine", hz: [880, 170], seconds: 0.11, gain: 0.22 },
  ] },
  "turret-shot": { gap: 0.08, voices: 4, vary: 0.05, layers: [
    { tone: "square", hz: [600, 90], seconds: 0.18, gain: 0.14, cutoff: 1700 },
    { noise: "lowpass", hz: [2400, 280], seconds: 0.1, gain: 0.2 },
    { tone: "sine", hz: [165, 58], seconds: 0.13, gain: 0.28 },
  ] },
  "rocket-launch": { gap: 0.14, voices: 3, vary: 0.07, layers: [
    { noise: "lowpass", hz: [420, 160], seconds: 0.4, gain: 0.35 },
    { noise: "bandpass", hz: [480, 2300], seconds: 0.55, gain: 0.34, attack: 0.08 },
    { noise: "bandpass", hz: [620, 2700], seconds: 0.5, gain: 0.24, attack: 0.07, delay: 0.14 },
  ] },
  "rocket-impact": { gap: 0.12, voices: 3, vary: 0.08, layers: [
    { tone: "sine", hz: [92, 30], seconds: 0.65, gain: 0.6 },
    { noise: "lowpass", hz: [680, 80], seconds: 0.75, gain: 0.7 },
    { tone: "sine", hz: [78, 30], seconds: 0.45, gain: 0.35, delay: 0.15 },
    { noise: "lowpass", hz: [460, 80], seconds: 0.5, gain: 0.4, delay: 0.17 },
  ] },
  "unit-destroyed": { gap: 0.09, voices: 4, vary: 0.1, layers: [
    { noise: "lowpass", hz: [1700, 110], seconds: 0.45, gain: 0.45 },
    { tone: "sine", hz: [128, 36], seconds: 0.34, gain: 0.4 },
    { noise: "bandpass", hz: [3000, 900], seconds: 0.12, gain: 0.14 },
  ] },
  "building-destroyed": { gap: 0.25, voices: 2, vary: 0.05, layers: [
    { tone: "sine", hz: [74, 26], seconds: 1.1, gain: 0.6 },
    { noise: "lowpass", hz: [1350, 60], seconds: 1.5, gain: 0.7 },
    { tone: "sawtooth", hz: [205, 58], seconds: 0.8, gain: 0.1, cutoff: 480, delay: 0.2 },
    { noise: "lowpass", hz: [880, 70], seconds: 1, gain: 0.45, delay: 0.38 },
  ] },

  // The end of a match: open fifths rising home, or a minor third sinking under it.
  victory: { gap: 1, voices: 1, layers: [
    { tone: "sawtooth", hz: [196, 196], seconds: 0.9, gain: 0.12, cutoff: 900, attack: 0.05 },
    { tone: "sawtooth", hz: [294, 294], seconds: 0.9, gain: 0.12, cutoff: 1100, attack: 0.05, delay: 0.16 },
    { tone: "sawtooth", hz: [392, 392], seconds: 1.8, gain: 0.13, cutoff: 1500, attack: 0.06, delay: 0.42 },
    { tone: "sawtooth", hz: [494, 494], seconds: 1.8, gain: 0.09, cutoff: 1500, attack: 0.06, delay: 0.42 },
    { tone: "sine", hz: [98, 98], seconds: 1.9, gain: 0.25, attack: 0.05, delay: 0.42 },
  ] },
  defeat: { gap: 1, voices: 1, layers: [
    { tone: "sawtooth", hz: [233, 233], seconds: 0.8, gain: 0.12, cutoff: 800, attack: 0.06 },
    { tone: "sawtooth", hz: [196, 194], seconds: 0.9, gain: 0.12, cutoff: 700, attack: 0.06, delay: 0.38 },
    { tone: "sawtooth", hz: [147, 143], seconds: 2, gain: 0.15, cutoff: 560, attack: 0.08, delay: 0.8 },
    { tone: "sine", hz: [73, 69], seconds: 2.2, gain: 0.32, attack: 0.08, delay: 0.8 },
  ] },
} satisfies Record<string, SoundDefinition>;

export type SoundId = keyof typeof SOUNDS;
export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[];
const definition = (id: SoundId): SoundDefinition => SOUNDS[id];
const lengthOf = (id: SoundId) =>
  Math.max(...definition(id).layers.map(({ delay = 0, seconds }) => delay + seconds));

/** Across all sounds, so that every kind of weapon firing at once still leaves headroom. */
const MAX_VOICES = 10;
/** Anything quieter is not worth a voice. */
const INAUDIBLE = 0.04;
const STORAGE_KEY = "dune77.sound";
const DEFAULT_VOLUME = 0.6;

export interface Hearing {
  gain: number;
  /** From -1, left, to 1, right. */
  pan: number;
}
type GroundPoint = { x: number; z: number };

/** Decides what is heard: the player's volume and mute, how far off a sound is, and how many play at once. */
export class SoundMixer {
  private playing: { id: SoundId; start: number; end: number }[] = [];
  private listener = { x: 0, z: 0, reach: Infinity };
  private settings = { muted: false, volume: DEFAULT_VOLUME };

  constructor(private readonly storage?: Pick<Storage, "getItem" | "setItem">) {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null");
      if (!saved || typeof saved !== "object") return;
      if ("muted" in saved) this.settings.muted = saved.muted === true;
      if ("volume" in saved && typeof saved.volume === "number") this.settings.volume = clamp(saved.volume, 0, 1);
    } catch { /* The browser refuses storage or something else wrote it: the defaults stand. */ }
  }

  get muted() { return this.settings.muted; }
  set muted(muted) {
    this.settings.muted = muted;
    this.save();
  }

  /** From 0 to 1. */
  get volume() { return this.settings.volume; }
  set volume(volume) {
    this.settings.volume = clamp(volume, 0, 1);
    this.save();
  }

  /** The middle of the view, and how many metres of ground it shows from top to bottom. */
  listenAt({ x, z }: GroundPoint, viewHeight: number) {
    this.listener = { x, z, reach: viewHeight };
  }

  /**
   * How to play a sound starting now, or undefined when it should not be heard. `at` is where on
   * the map it happens; without it the sound belongs to the interface.
   */
  admit(id: SoundId, now: number, at?: GroundPoint): Hearing | undefined {
    if (this.muted || this.volume === 0) return undefined;
    const hearing = at ? this.hearingOf(at) : { gain: 1, pan: 0 };
    if (hearing.gain < INAUDIBLE) return undefined;
    this.playing = this.playing.filter(({ end }) => end > now);
    // An order's click is never lost to a battle.
    if (at && this.playing.length >= MAX_VOICES) return undefined;
    const { gap, voices } = definition(id);
    const same = this.playing.filter((voice) => voice.id === id);
    if (same.length >= voices || same.some(({ start }) => now - start < gap)) return undefined;
    this.playing.push({ id, start: now, end: now + Math.max(gap, lengthOf(id)) });
    return hearing;
  }

  /** Full in view, fading over the next screen's worth of ground. */
  private hearingOf({ x, z }: GroundPoint): Hearing {
    const { reach } = this.listener;
    if (!Number.isFinite(reach)) return { gain: 1, pan: 0 };
    const dx = x - this.listener.x, dz = z - this.listener.z;
    const fade = clamp((Math.hypot(dx, dz) / reach - 0.6) / 1.2, 0, 1);
    // The camera looks along the map's diagonal, so the right of the screen is +x and -z.
    return { gain: (1 - fade) ** 2, pan: clamp((dx - dz) * Math.SQRT1_2 / reach, -1, 1) * 0.6 };
  }

  private save() {
    try { this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.settings)); } catch { /* The choice lasts for the visit. */ }
  }
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();
const noiseBuffer = (context: BaseAudioContext) => {
  let buffer = noiseBuffers.get(context);
  if (!buffer) {
    buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1;
    noiseBuffers.set(context, buffer);
  }
  return buffer;
};

/** Raises single sounds to a comfortable level, which a battle's sum would then overshoot. */
const LOUDNESS = 5;
/** Rounds off peaks instead of cutting them; its curve covers inputs up to this many times full scale. */
const LIMITER_RANGE = 4;
const LIMITER_CURVE = Float32Array.from({ length: 1025 }, (_, index) => Math.tanh((index / 512 - 1) * LIMITER_RANGE));

/** The way out for every sound: a compressor and a limiter, then the player's volume. */
export const createOutput = (context: BaseAudioContext) => {
  const input = context.createGain();
  const compressor = context.createDynamicsCompressor();
  const intoLimiter = context.createGain();
  const limiter = context.createWaveShaper();
  const volume = context.createGain();
  input.gain.value = LOUDNESS;
  compressor.threshold.value = -14;
  compressor.ratio.value = 12;
  compressor.attack.value = 0.002;
  compressor.release.value = 0.18;
  // The compressor makes up the level it takes; most of that is handed back here.
  intoLimiter.gain.value = 0.7 / LIMITER_RANGE;
  limiter.curve = LIMITER_CURVE;
  input.connect(compressor).connect(intoLimiter).connect(limiter).connect(volume).connect(context.destination);
  return { input, volume: volume.gain };
};

/** Builds one sound's nodes, which the browser frees once they fall silent. */
export const synthesize = (context: BaseAudioContext, input: AudioNode, id: SoundId, { gain, pan }: Hearing) => {
  const { layers, vary = 0 } = definition(id);
  const pitch = 1 + (Math.random() * 2 - 1) * vary;
  const panner = context.createStereoPanner();
  panner.pan.value = pan;
  panner.connect(input);
  for (const layer of layers) {
    const start = context.currentTime + (layer.delay ?? 0);
    const end = start + layer.seconds;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(layer.gain * gain, start + (layer.attack ?? 0.004));
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    envelope.connect(panner);
    const slide = (parameter: AudioParam) => {
      parameter.setValueAtTime(layer.hz[0] * pitch, start);
      parameter.exponentialRampToValueAtTime(layer.hz[1] * pitch, end);
    };
    const filter = context.createBiquadFilter();
    let source: AudioScheduledSourceNode;
    if ("tone" in layer) {
      const oscillator = context.createOscillator();
      oscillator.type = layer.tone;
      slide(oscillator.frequency);
      filter.type = "lowpass";
      filter.frequency.value = layer.cutoff ?? 12_000;
      source = oscillator;
      source.start(start);
    } else {
      const noise = context.createBufferSource();
      noise.buffer = noiseBuffer(context);
      noise.loop = true;
      filter.type = layer.noise;
      filter.Q.value = layer.q ?? 0.7;
      slide(filter.frequency);
      source = noise;
      noise.start(start, Math.random());
    }
    source.connect(filter).connect(envelope);
    source.stop(end);
  }
};

/** Plays the mixer's choices. Silent until the player first clicks or types, as browsers require. */
class Sound extends SoundMixer {
  private context?: AudioContext;
  private output?: ReturnType<typeof createOutput>;

  /** Safari also stops audio during a call or another app's sound, so every gesture asks again. */
  readonly unlock = () => {
    if (typeof AudioContext === "undefined" || navigator.userActivation?.isActive === false) return;
    try {
      if (!this.context) {
        this.context = new AudioContext({ latencyHint: "interactive" });
        this.output = createOutput(this.context);
      }
      if (this.context.state !== "running") this.context.resume().catch(() => {});
    } catch { /* No audio device: the match goes on in silence. */ }
  };

  play(id: SoundId, at?: GroundPoint) {
    if (!this.output || this.context?.state !== "running") return;
    const hearing = this.admit(id, this.context.currentTime, at);
    if (!hearing) return;
    // The ear hears power, so a slider that moved the gain evenly would seem to do all its work near the bottom.
    this.output.volume.value = this.volume ** 1.5;
    synthesize(this.context, this.output.input, id, hearing);
  }
}

const browserStorage = () => {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
};

export const sound = new Sound(browserStorage());
