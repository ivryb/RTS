import { describe, expect, test } from "bun:test";
import { EFFECT_FILES, SOUND_IDS, SoundMixer } from "../src/audio";

const fakeStorage = (saved?: string) => {
  const values = new Map(saved === undefined ? [] : [["dune77.sound", saved]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

describe("how many sounds a battle makes", () => {
  test("shots fired together are heard as one, and the next is heard after a moment", () => {
    const mixer = new SoundMixer();
    expect(mixer.admit("hornet-shot", 10)).toBeDefined();
    expect(mixer.admit("hornet-shot", 10.01)).toBeUndefined();
    expect(mixer.admit("turret-shot", 10.01)).toBeDefined();
    expect(mixer.admit("hornet-shot", 10.5)).toBeDefined();
  });

  test("a long fight stays under a fixed number of voices and still leaves room for orders", () => {
    const mixer = new SoundMixer();
    const battle = SOUND_IDS.filter((id) => /shot|strike|rocket|destroyed/.test(id));
    let heard = 0;
    for (let now = 0; now < 1; now += 0.005) {
      for (const id of battle) if (mixer.admit(id, now, { x: 0, z: 0 })) heard += 1;
    }
    expect(heard).toBeGreaterThan(5);
    expect(heard).toBeLessThan(40);
    expect(mixer.admit("order", 1)).toBeDefined();
  });
});

describe("where a sound comes from", () => {
  const mixer = new SoundMixer();
  mixer.listenAt({ x: 50, z: 50 }, 40);

  test("is full in view, quieter off it, and silent across the map", () => {
    const near = mixer.admit("unit-destroyed", 0, { x: 55, z: 50 })!;
    const far = mixer.admit("unit-destroyed", 1, { x: 100, z: 50 })!;
    expect(near.gain).toBe(1);
    expect(far.gain).toBeGreaterThan(0);
    expect(far.gain).toBeLessThan(0.5);
    expect(mixer.admit("unit-destroyed", 2, { x: -60, z: -60 })).toBeUndefined();
  });

  test("leans to the side of the screen it is on", () => {
    // The view looks along the map's diagonal: +x and -z are to the right.
    expect(mixer.admit("unit-destroyed", 10, { x: 60, z: 40 })!.pan).toBeGreaterThan(0);
    expect(mixer.admit("unit-destroyed", 11, { x: 40, z: 60 })!.pan).toBeLessThan(0);
    expect(mixer.admit("order", 12)!.pan).toBe(0);
  });
});

describe("the player's sound settings", () => {
  test("muting silences everything, and so does turning the volume all the way down", () => {
    const mixer = new SoundMixer();
    mixer.muted = true;
    expect(mixer.admit("order", 0)).toBeUndefined();
    mixer.muted = false;
    expect(mixer.admit("order", 0)).toBeDefined();
    mixer.volume = 0;
    expect(mixer.admit("select", 5)).toBeUndefined();
  });

  test("last until the next visit", () => {
    const storage = fakeStorage();
    const mixer = new SoundMixer(storage);
    mixer.volume = 0.25;
    mixer.muted = true;
    const next = new SoundMixer(storage);
    expect([next.volume, next.muted]).toEqual([0.25, true]);
  });

  test("fall back to audible defaults when what is stored makes no sense", () => {
    const { volume } = new SoundMixer();
    for (const saved of ["", "not json", "7", "null", '{"volume":"loud","muted":"yes"}', '{"volume":null}']) {
      const mixer = new SoundMixer(fakeStorage(saved));
      expect([mixer.volume, mixer.muted]).toEqual([volume, false]);
    }
    expect(new SoundMixer(fakeStorage('{"volume":9}')).volume).toBe(1);
  });

  test("still change when the browser refuses storage", () => {
    const refuse = () => { throw new Error("denied"); };
    const mixer = new SoundMixer({ getItem: refuse, setItem: refuse });
    mixer.volume = 0.3;
    expect(mixer.volume).toBe(0.3);
  });
});

test("every sound has its recordings, and no recording is left unused", async () => {
  const files = await Array.fromAsync(new Bun.Glob("*.mp3").scan(`${import.meta.dir}/../assets/sounds/effects`));
  expect(files.map((file) => file.replace(".mp3", "")).sort()).toEqual([...EFFECT_FILES].sort());
});
