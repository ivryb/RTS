import { pickAnother, UnitVoices, VOICE_FILES, type Order } from "./unitVoices";
import type { UnitKind } from "./unitCatalog";

/**
 * The game's sounds. `SOUNDS` says how each may crowd the others; `SoundMixer` decides what is heard
 * and how loudly; `sound` plays it. The files come out of `tools/assets/build_sounds.py`, already as
 * loud as they should be beside each other.
 */

interface SoundDefinition {
  /** How many recordings there are to vary between, as `assets/sounds/effects/<id>-<take>.mp3`. */
  takes: number;
  /** The least time between two starts. A volley closer together than this is heard as one. */
  gap: number;
  /** How many may sound at once. */
  voices: number;
  /** How long it is loud enough to count as sounding. Its tail may be longer. */
  seconds: number;
  /** Repeated sounds vary in pitch by up to this share, or a crowd sounds like a machine. */
  vary: number;
}

const SOUNDS = {
  // Interface and orders.
  select: { takes: 2, gap: 0.05, voices: 2, seconds: 0.05, vary: 0.02 },
  order: { takes: 2, gap: 0.08, voices: 2, seconds: 0.1, vary: 0.02 },
  "attack-order": { takes: 2, gap: 0.08, voices: 2, seconds: 0.2, vary: 0.02 },
  place: { takes: 1, gap: 0.1, voices: 1, seconds: 0.3, vary: 0.02 },
  denied: { takes: 1, gap: 0.18, voices: 1, seconds: 0.25, vary: 0 },

  // Economy and production.
  "unit-ready": { takes: 1, gap: 0.25, voices: 1, seconds: 0.6, vary: 0 },
  "construction-complete": { takes: 1, gap: 0.25, voices: 1, seconds: 1, vary: 0 },
  delivery: { takes: 2, gap: 0.3, voices: 1, seconds: 0.2, vary: 0.05 },

  // Combat. The gaps and voices keep a battle of dozens to a handful of sounds at a time.
  "melee-strike": { takes: 4, gap: 0.09, voices: 3, seconds: 0.2, vary: 0.08 },
  "hornet-shot": { takes: 3, gap: 0.09, voices: 3, seconds: 0.2, vary: 0.05 },
  "turret-shot": { takes: 3, gap: 0.1, voices: 3, seconds: 0.35, vary: 0.05 },
  "rocket-launch": { takes: 3, gap: 0.3, voices: 2, seconds: 0.7, vary: 0.05 },
  "rocket-impact": { takes: 3, gap: 0.22, voices: 2, seconds: 0.6, vary: 0.06 },
  "unit-destroyed": { takes: 3, gap: 0.12, voices: 3, seconds: 0.45, vary: 0.08 },
  "building-destroyed": { takes: 2, gap: 0.25, voices: 2, seconds: 1.4, vary: 0.04 },

  // The end of a match.
  victory: { takes: 1, gap: 1, voices: 1, seconds: 3, vary: 0 },
  defeat: { takes: 1, gap: 1, voices: 1, seconds: 4, vary: 0 },
} satisfies Record<string, SoundDefinition>;

export type SoundId = keyof typeof SOUNDS;
export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[];

const effectFiles = (id: SoundId) => Array.from({ length: SOUNDS[id].takes }, (_, take) => `${id}-${take + 1}`);
export const EFFECT_FILES = SOUND_IDS.flatMap(effectFiles);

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
    const { gap, voices, seconds } = SOUNDS[id];
    const same = this.playing.filter((voice) => voice.id === id);
    if (same.length >= voices || same.some(({ start }) => now - start < gap)) return undefined;
    this.playing.push({ id, start: now, end: now + Math.max(gap, seconds) });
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

/** Raises the files, mastered with room to spare, to a comfortable level. */
const LOUDNESS = 1.6;
/** What the browser's compressor adds to a quiet sound at the settings below, measured to be taken off again. */
const COMPRESSOR_MAKEUP = 1.9;
/** Rounds off peaks instead of cutting them; its curve covers inputs up to this many times full scale. */
const LIMITER_RANGE = 4;
const LIMITER_CURVE = Float32Array.from({ length: 1025 }, (_, index) => Math.tanh((index / 512 - 1) * LIMITER_RANGE));
/** How far the field steps back while a unit speaks, and how gradually, in seconds. */
const DUCKED = 0.5;
const DUCK_SECONDS = 0.08;

/**
 * The way out for every sound. What happens on the `field` goes through a compressor that holds a
 * battle together; the interface and the voices go `direct`, so no battle can push them down. Then a
 * limiter and the player's volume for both.
 */
export const createOutput = (context: BaseAudioContext) => {
  const field = context.createDynamicsCompressor();
  const fieldLevel = context.createGain();
  const duck = context.createGain();
  const direct = context.createGain();
  const limiter = context.createWaveShaper();
  const volume = context.createGain();
  field.threshold.value = -16;
  field.knee.value = 8;
  field.ratio.value = 4;
  field.attack.value = 0.005;
  field.release.value = 0.15;
  fieldLevel.gain.value = LOUDNESS / COMPRESSOR_MAKEUP / LIMITER_RANGE;
  direct.gain.value = LOUDNESS / LIMITER_RANGE;
  limiter.curve = LIMITER_CURVE;
  field.connect(fieldLevel).connect(duck).connect(limiter);
  direct.connect(limiter).connect(volume).connect(context.destination);
  return {
    field,
    direct,
    volume: volume.gain,
    /** Turns the field down from now on for this long. */
    duck(seconds: number) {
      const now = context.currentTime;
      duck.gain.cancelScheduledValues(now);
      duck.gain.setTargetAtTime(DUCKED, now, DUCK_SECONDS / 3);
      duck.gain.setTargetAtTime(1, now + seconds, DUCK_SECONDS);
    },
  };
};

/** Starts a recording now; the browser frees its nodes once it ends. */
export const playBuffer = (context: BaseAudioContext, input: AudioNode, buffer: AudioBuffer, { gain, pan }: Hearing, rate = 1) => {
  const source = context.createBufferSource();
  const level = context.createGain();
  const panner = context.createStereoPanner();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  level.gain.value = gain;
  panner.pan.value = pan;
  source.connect(level).connect(panner).connect(input);
  source.start();
  return { source, level: level.gain };
};

/** A little off the recorded pitch, by the sound's own share. */
export const variedRate = (id: SoundId) => 1 + (Math.random() * 2 - 1) * SOUNDS[id].vary;

const fileUrls = () => [
  ...EFFECT_FILES.map((file) => [file, new URL(`../assets/sounds/effects/${file}.mp3`, import.meta.url)] as const),
  ...VOICE_FILES.map((file) => [file, new URL(`../assets/sounds/voices/${file}.mp3`, import.meta.url)] as const),
];

/** Plays the mixer's choices. Silent until the player first clicks or types, as browsers require. */
class Sound extends SoundMixer {
  private context?: AudioContext;
  private output?: ReturnType<typeof createOutput>;
  private readonly buffers = new Map<string, AudioBuffer>();
  private loading?: Promise<void>;
  private readonly lastTake = new Map<SoundId, string>();
  private readonly voices = new UnitVoices();
  private speaking?: ReturnType<typeof playBuffer>;

  /** Fetches every sound without holding anything up: one that has not arrived yet is not heard. */
  load() {
    if (typeof OfflineAudioContext === "undefined") return;
    // Decodes before the first click, when the browser refuses a real context.
    const decoder = new OfflineAudioContext(1, 1, 44_100);
    return this.loading ??= Promise.allSettled(fileUrls().map(async ([file, url]) => {
      const response = await fetch(url, { priority: "low" });
      if (!response.ok) throw new Error(`${url.pathname}: ${response.status}`);
      this.buffers.set(file, await decoder.decodeAudioData(await response.arrayBuffer()));
    })).then((results) => {
      const failed = results.filter((result) => result.status === "rejected");
      if (failed.length) console.warn(`${failed.length} sounds did not load`, failed[0]!.reason);
    });
  }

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
    const ready = this.readyOutput();
    if (!ready) return;
    const file = pickAnother(effectFiles(id), this.lastTake.get(id));
    const buffer = this.buffers.get(file);
    const hearing = buffer && this.admit(id, ready.context.currentTime, at);
    if (!hearing) return;
    this.lastTake.set(id, file);
    playBuffer(ready.context, at ? ready.output.field : ready.output.direct, buffer, hearing, variedRate(id));
  }

  /** One of the units given this order answers the player, unless they spoke only just now. */
  answer(order: Order, kinds: readonly UnitKind[]) {
    const ready = this.readyOutput();
    if (!ready || this.muted || this.volume === 0) return;
    const { context, output } = ready;
    const file = this.voices.answer(order, kinds, context.currentTime, (line) => this.buffers.get(line)?.duration);
    if (!file) return;
    // Only the reply to a selection can still be sounding; the order's takes over from it.
    this.speaking?.level.setTargetAtTime(0, context.currentTime, 0.015);
    this.speaking?.source.stop(context.currentTime + 0.1);
    const buffer = this.buffers.get(file)!;
    this.speaking = playBuffer(context, output.direct, buffer, { gain: 1, pan: 0 });
    output.duck(buffer.duration);
  }

  private readyOutput() {
    const { context, output } = this;
    if (!context || !output) return undefined;
    // The ear hears power, so a slider that moved the gain evenly would seem to do all its work near the bottom.
    output.volume.value = this.muted ? 0 : this.volume ** 1.5;
    if (context.state !== "running") return undefined;
    return { context, output };
  }
}

const browserStorage = () => {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
};

export const sound = new Sound(browserStorage());
