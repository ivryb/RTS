"""Builds every game sound in assets/sounds/ from the recordings in assets/source/sounds/.

Each effect is a few recordings cut, filtered, pitched and layered, then mastered to a level
relative to the rest of the set, so the game plays files as they are. Needs NumPy and ffmpeg:

    box python3 tools/assets/build_sounds.py [name...]

It prints each file's level and peak, and fails on one that comes out too hot.
"""

from __future__ import annotations

import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "assets/source/sounds"
OUTPUT = ROOT / "assets/sounds"
RATE = 44_100
# The encoder overshoots what it is given, so files are mastered below this and checked after.
CEILING_DB = -3.0
ENCODED_CEILING_DB = -1.0


def ffmpeg(*arguments: object, data: bytes | None = None) -> bytes:
    command = ["ffmpeg", "-v", "error", "-y", *map(str, arguments)]
    return subprocess.run(command, input=data, stdout=subprocess.PIPE, check=True).stdout


def read(path: Path) -> np.ndarray:
    raw = ffmpeg("-i", path, "-ac", 1, "-ar", RATE, "-f", "f32le", "-")
    return np.frombuffer(raw, np.float32).astype(np.float64)


def gain(db: float) -> float:
    return 10 ** (db / 20)


def filtered(x: np.ndarray, low_cut: float = 0, high_cut: float = 0, order: int = 2) -> np.ndarray:
    """Butterworth slopes with no phase shift, so layers keep hitting together."""
    size = len(x) + RATE // 4
    spectrum = np.fft.rfft(x, size)
    hz = np.maximum(np.fft.rfftfreq(size, 1 / RATE), 1e-3)
    if low_cut:
        spectrum *= 1 / np.sqrt(1 + (low_cut / hz) ** (2 * order))
    if high_cut:
        spectrum *= 1 / np.sqrt(1 + (hz / high_cut) ** (2 * order))
    return np.fft.irfft(spectrum, size)[: len(x)]


def repitched(x: np.ndarray, start: float, end: float) -> np.ndarray:
    """Plays a recording faster or slower, gliding from one pitch to the other in semitones."""
    if start == end == 0:
        return x
    length = int(len(x) / 2 ** (min(start, end) / 12)) + 1
    speed = 2 ** (np.linspace(start, end, length) / 12)
    position = np.concatenate([[0], np.cumsum(speed)[:-1]])
    position = position[position < len(x) - 1]
    return np.interp(position, np.arange(len(x)), x)


def layer(source: str, start: float, seconds: float, db: float = 0, at: float = 0, pitch: float | tuple[float, float] = 0,
          low_cut: float = 0, high_cut: float = 0, attack: float = 0.001, decay: float = 0, release: float = 0.03) -> dict:
    """`start` and `seconds` cut the recording; `decay` is how long it takes to fall by 60 dB."""
    return dict(locals())


def render_layer(spec: dict) -> tuple[int, np.ndarray]:
    begin = int(spec["start"] * RATE)
    x = read(SOURCE / f"{spec['source']}.flac")[begin : begin + int(spec["seconds"] * RATE)]
    pitch = spec["pitch"] if isinstance(spec["pitch"], tuple) else (spec["pitch"],) * 2
    x = filtered(repitched(x, *pitch), spec["low_cut"], spec["high_cut"])
    # Levels mean the same for every recording, however loud it was made.
    x = x / (np.abs(x).max() + 1e-9) * gain(spec["db"])
    time = np.arange(len(x)) / RATE
    envelope = np.minimum(1, time / max(spec["attack"], 1e-4)) * np.minimum(1, (time[-1] - time) / max(spec["release"], 1e-4))
    if spec["decay"]:
        envelope *= 10 ** (-3 * time / spec["decay"])
    return int(spec["at"] * RATE), x * envelope


def loudness(x: np.ndarray, window: float = 0.2) -> float:
    """K-weighted level of the loudest `window` seconds: what LUFS measures, for sounds shorter than its 0.4."""
    padded = np.concatenate([x, np.zeros(RATE)])
    hz = np.maximum(np.fft.rfftfreq(len(padded), 1 / RATE), 1e-3)
    weight = 1 / np.sqrt(1 + (38 / hz) ** 4) * np.sqrt((1 + (hz / 1500) ** 4 * 10 ** 0.4) / (1 + (hz / 1500) ** 4))
    power = np.fft.irfft(np.fft.rfft(padded) * weight, len(padded)) ** 2
    total = np.concatenate([[0], np.cumsum(power)])
    size = int(window * RATE)
    return float(-0.691 + 10 * np.log10((total[size:] - total[:-size]).max() / size + 1e-12))


def limited(x: np.ndarray, ceiling: float) -> np.ndarray:
    """Turns single peaks down smoothly over 3 ms either side."""
    reach = int(0.003 * RATE)
    needed = np.minimum(1, ceiling / np.maximum(np.abs(x), 1e-9))
    lowest = np.lib.stride_tricks.sliding_window_view(np.pad(needed, reach, constant_values=1), 2 * reach + 1).min(-1)
    smooth = np.convolve(np.pad(lowest, reach, mode="edge"), np.hanning(2 * reach + 3)[1:-1] / np.hanning(2 * reach + 3).sum(), "valid")
    return x * np.minimum(smooth, needed)


def mastered(x: np.ndarray, level: float, drive: float = 0) -> np.ndarray:
    if drive:
        x = x / np.abs(x).max() * gain(drive)
        x = np.tanh(x)
    for _ in range(4):
        x = limited(x * gain(level - loudness(x)), gain(CEILING_DB))
    return x


def mix(layers: list[dict]) -> np.ndarray:
    rendered = [render_layer(spec) for spec in layers]
    out = np.zeros(max(at + len(x) for at, x in rendered))
    for at, x in rendered:
        out[at : at + len(x)] += x
    out = filtered(out, low_cut=32)
    fade = min(len(out), int(0.02 * RATE))
    out[-fade:] *= np.linspace(1, 0, fade)
    return out


def encode(x: np.ndarray, path: Path, quality: int) -> None:
    ffmpeg("-f", "f32le", "-ar", RATE, "-ac", 1, "-i", "-", "-map_metadata", -1, "-id3v2_version", 0,
           "-c:a", "libmp3lame", "-q:a", quality, path, data=x.astype(np.float32).tobytes())


L = layer
# Levels, in dB: interface under orders under weapons under explosions, with the voices above the battle.
# Each take of a sound is its own list of layers.
EFFECTS: dict[str, tuple[float, float, list[list[dict]]]] = {}


def effect(name: str, level: float, *takes: list[dict], drive: float = 0) -> None:
    EFFECTS[name] = (level, drive, list(takes))


# Interface: switches, latches and hatches. Dry and short, since the player hears them hundreds of times.
effect("select", -34, *([
    L("414763", 0.156, 0.05, pitch=pitch, high_cut=5200, decay=0.09),
    L("386204", 0.055, 0.03, db=-13, pitch=pitch - 3, high_cut=6000, decay=0.05),
] for pitch in (-2, -4)))
effect("order", -31, *([
    L("414763", 0.156, 0.05, pitch=pitch - 5, high_cut=4200, decay=0.1),
    L("249931", 0.700, 0.05, db=-9, pitch=pitch - 4, high_cut=6000, decay=0.08, at=0.045),
    L("400866", 0.140, 0.12, db=-11, pitch=pitch + 7, low_cut=90, decay=0.14, at=0.045),
] for pitch in (0, -1)))
effect("attack-order", -28, *([
    L("406197", 0.300, 0.09, pitch=pitch + 2, low_cut=90, high_cut=4000, decay=0.14),
    L("386321", 0.115, 0.05, db=-12, pitch=pitch - 8, high_cut=4500, decay=0.08),
    L("400866", 0.140, 0.2, db=-3, pitch=pitch + 2, low_cut=60, decay=0.24, at=0.075),
    L("406197", 0.300, 0.14, db=-2, pitch=pitch - 3, low_cut=70, high_cut=3200, decay=0.2, at=0.075),
] for pitch in (0, -1)))
effect("place", -23, [
    L("406197", 0.300, 0.6, pitch=-2, high_cut=5000, decay=0.7),
    L("400866", 0.130, 0.4, db=-3, decay=0.5),
    L("67468", 0.000, 0.4, db=-14, low_cut=700, decay=0.4, at=0.03),
    L("388568", 0.550, 0.5, db=-21, low_cut=1800, high_cut=9000, attack=0.05, decay=0.7, at=0.12),
])
effect("denied", -26, [
    L("334683", 0.800, 0.12, pitch=-7, high_cut=1600, decay=0.16),
    L("401041", 3.660, 0.14, db=-4, pitch=3, decay=0.2),
    L("334683", 0.800, 0.16, db=-1, pitch=-10, high_cut=1300, decay=0.2, at=0.125),
    L("401041", 3.660, 0.16, db=-4, pitch=0, decay=0.22, at=0.125),
])

# Economy and production: machinery finishing a job.
effect("unit-ready", -25, [
    L("388568", 0.500, 0.55, db=-13, low_cut=900, high_cut=9000, attack=0.02, decay=0.9),
    L("406197", 0.300, 0.5, pitch=2, low_cut=70, high_cut=6000, decay=0.55, at=0.16),
    L("386209", 0.000, 0.12, db=-15, pitch=-5, high_cut=7000, decay=0.12, at=0.1),
    L("374953", 0.120, 0.8, db=-7, high_cut=1300, attack=0.04, decay=1.1, release=0.2, at=0.18),
    L("375042", 0.120, 0.8, db=-10, high_cut=1500, attack=0.04, decay=1.1, release=0.2, at=0.18),
])
effect("construction-complete", -23, [
    L("386109", 0.095, 0.5, pitch=-8, high_cut=5500, decay=0.45),
    L("400866", 0.140, 0.3, db=-4, pitch=2, decay=0.35),
    L("386109", 0.095, 0.5, db=-1, pitch=-10, high_cut=5000, decay=0.5, at=0.21),
    L("406197", 0.300, 0.9, db=1, pitch=-3, high_cut=4500, decay=1.0, at=0.42),
    L("400866", 5.270, 0.5, db=0, decay=0.6, at=0.42),
    L("374953", 0.120, 1.1, db=-9, high_cut=1200, attack=0.05, decay=1.6, release=0.3, at=0.44),
])
effect("delivery", -33, *([
    L("67468", 0.000, 0.3, pitch=pitch - 5, low_cut=250, high_cut=5000, attack=0.01, decay=0.36),
    L("367622", 0.35, 0.4, db=-2, pitch=pitch - 2, low_cut=300, high_cut=6000, attack=0.02, decay=0.5),
    L("400866", 0.140, 0.2, db=-5, pitch=pitch + 1, low_cut=60, decay=0.24),
] for pitch in (0, 2)))

# Combat. A sharp front to place each hit, a body for its size, and no more tail than the crowd leaves room for.
effect("melee-strike", -23, *([
    L(swing, 0, 0.3, db=-9, pitch=pitch + 3, low_cut=180, attack=0.01, decay=0.4),
    L(blade, cut, 0.35, db=-3, pitch=pitch - 4, low_cut=500, high_cut=9000, decay=0.3, at=0.055),
    L("386117", 0, 0.3, db=-1, pitch=pitch - 6, low_cut=120, high_cut=7000, decay=0.24, at=0.06),
    L("400866", thump, 0.18, db=-3, pitch=pitch + 5, low_cut=70, decay=0.2, at=0.06),
] for swing, blade, cut, thump, pitch in (
    ("60004", "118796", 0.08, 0.14, 0),
    ("402181", "326838", 0.0, 3.48, -2),
    ("60004", "394338", 0.54, 5.25, 1),
    ("402181", "118799", 0.01, 7.10, -1),
)), drive=1)
effect("hornet-shot", -22, *([
    L("162258", 0.0, 0.5, pitch=pitch - 1, low_cut=60, decay=0.42),
    L("67465", 0.0, 0.4, db=-2, pitch=(pitch + 5, pitch - 4), low_cut=60, high_cut=5000, decay=0.36),
    L("386842", 0.03, 0.2, db=-7, pitch=pitch - 1, low_cut=300, high_cut=9000, decay=0.16),
    L("400866", 1.710, 0.25, db=-3, pitch=pitch + 5, low_cut=60, decay=0.26),
] for pitch in (0, -1.5, 1.2)), drive=1)
effect("turret-shot", -19.5, *([
    L("67505", start, 0.6, pitch=pitch - 2, low_cut=45, high_cut=2600, decay=0.75),
    L("386842", 0.03, 0.3, db=-10, pitch=pitch - 4, low_cut=350, high_cut=9000, decay=0.24),
    L("162260", 2.97, 0.6, db=-7, pitch=(pitch + 3, pitch - 5), low_cut=120, high_cut=5000, decay=0.5),
    L("400866", 1.71, 0.4, db=2, pitch=pitch - 1, decay=0.5),
    L("182431", 0, 0.6, db=-2, pitch=pitch + 5, decay=0.55),
    L("386321", 0.11, 0.16, db=-17, pitch=pitch - 7, decay=0.2, at=0.2),
] for start, pitch in ((0.06, 0), (0.06, -1.5), (0.06, 1.2))), drive=1)
effect("rocket-launch", -20, *([
    L("162361", 0.0, 0.7, pitch=pitch - 2, low_cut=45, decay=0.8),
    L("387924", 6.8 + pitch / 4, 1.3, db=-3, pitch=pitch, low_cut=50, attack=0.12, decay=2.0, release=0.4),
    L("184724", 0.6 + pitch / 4, 1.2, db=-9, pitch=(pitch - 2, pitch - 9), low_cut=600, high_cut=9000, attack=0.06, decay=1.3, release=0.4),
    L("162361", 0.1, 0.5, db=-6, pitch=pitch + 2, low_cut=80, decay=0.5, at=0.13),
    L("162361", 0.1, 0.5, db=-8, pitch=pitch, low_cut=80, decay=0.5, at=0.27),
] for pitch in (0, -2, 1.5)), drive=1)
effect("rocket-impact", -16.5, *([
    L("189778", start, 1.3, pitch=pitch - 2, low_cut=40, decay=1.4),
    L("182431", 0, 1.2, db=-1, pitch=pitch, decay=1.3),
    L("149966", 0, 1.4, db=0, pitch=pitch + 5, decay=1.2),
    L("67468", 0.17, 0.6, db=-9, pitch=pitch - 3, low_cut=500, decay=0.7, at=0.06),
    L("367622", 0.07, 1.6, db=-7, pitch=pitch - 1, low_cut=300, decay=1.8, at=0.05, release=0.4),
    L("182431", 0, 0.8, db=-6, pitch=pitch + 3, decay=0.9, at=0.14),
] for start, pitch in ((0.06, 0), (2.02, -1.5), (4.13, 1))), drive=2)
effect("unit-destroyed", -20, *([
    L("67464", 0, 0.9, db=-2, pitch=pitch, low_cut=50, decay=0.75),
    L("182429", 0.1, 0.9, db=-3, pitch=pitch + 3, decay=0.7),
    L("346299", 3.64, 0.8, db=-2, pitch=pitch - 3, low_cut=160, decay=0.85, at=0.02),
    L("396240", spark, 0.3, db=-15, pitch=pitch - 2, low_cut=900, decay=0.4, at=0.16),
    L("334683", 2.9, 0.4, db=-13, pitch=pitch - 5, low_cut=200, decay=0.5, at=0.34),
] for spark, pitch in ((0.76, 0), (1.56, -2), (2.0, 1.5))), drive=1)
effect("building-destroyed", -15.5, *([
    L("182797", 0.56, 3.0, pitch=pitch - 1, decay=3.6, release=0.8),
    L("189778", 0.06, 1.3, db=-2, pitch=pitch - 4, low_cut=40, decay=1.4),
    L("346300", 3.63, 1.6, db=-3, pitch=pitch - 6, decay=1.8, at=0.12),
    L("346299", 3.64, 1.8, db=-7, pitch=pitch - 8, low_cut=150, decay=2.2, at=0.3),
    L("340642", 2.74, 2.0, db=-12, pitch=pitch - 7, low_cut=200, decay=2.6, at=0.55, release=0.6),
    L("367622", 0.1, 2.6, db=-8, pitch=pitch - 4, low_cut=350, decay=3.4, at=0.25, release=0.8),
    L("400866", 1.71, 0.6, db=-4, pitch=pitch - 4, decay=0.8, at=0.62),
] for pitch in (0, -2)), drive=2)

# The end of a match, for low brass, tremolo cellos and a gong in B flat: rising to a full major chord, or sinking in minor.
effect("victory", -19, [
    L("374265", 0.05, 0.75, db=-1, release=0.15), L("374953", 0.15, 0.7, db=-3, release=0.15),
    L("375042", 0.15, 0.7, db=-5, release=0.15), L("400866", 0.13, 0.5, db=-3, decay=0.7),
    L("374265", 0.05, 2.7, db=0, decay=6, release=1.0, at=0.62), L("374953", 0.15, 2.7, db=-2, decay=6, release=1.0, at=0.62),
    L("375042", 0.15, 2.7, db=-4, decay=6, release=1.0, at=0.62), L("374962", 0.12, 2.7, db=-3, decay=6, release=1.0, at=0.62),
    L("374269", 0.1, 2.7, db=-5, decay=6, release=1.0, at=0.62),
    L("372853", 0.1, 3.0, db=-14, pitch=1, attack=0.3, decay=8, release=1.0, at=0.5),
    L("375531", 0.05, 3.0, db=-12, high_cut=6000, decay=4, release=1.0, at=0.62), L("400866", 1.71, 0.6, db=0, pitch=-2, decay=0.9, at=0.62),
])
effect("defeat", -20, [
    L("375042", 0.15, 0.9, db=-4, release=0.2), L("374962", 0.12, 0.9, db=-4, release=0.2), L("374994", 0.05, 0.9, db=-8, pitch=1, release=0.2),
    L("375002", 0.2, 1.0, db=-3, release=0.25, at=0.72), L("375042", 0.15, 1.0, db=-5, pitch=1, release=0.25, at=0.72),
    L("374261", 0.1, 1.0, db=-4, release=0.25, at=0.72),
    L("374265", 0.05, 2.5, db=0, decay=6, release=1.4, at=1.5), L("374953", 0.15, 2.5, db=-3, decay=6, release=1.4, at=1.5),
    L("375042", 0.15, 2.5, db=-7, decay=5, release=1.4, at=1.5), L("372858", 0.1, 3.0, db=-10, pitch=-1, attack=0.2, decay=7, release=1.4, at=1.4),
    L("149966", 0, 1.8, db=-2, pitch=4, decay=2.0, at=1.5), L("375531", 0.05, 2.6, db=-17, pitch=-5, high_cut=2500, decay=3.5, release=1.0, at=1.5),
])

# The Hornet and the Behemoth have no voice yet, so their machinery answers: a rotor and servos, a diesel and its horn.
for take, pitch in ((1, 0), (2, 2)):
    effect(f"hornet-select-{take}", -23, [
        L("406197", 0.300, 0.2, db=-3, pitch=pitch + 3, low_cut=80, high_cut=5000, decay=0.24),
        L("184412", 1.0 + take, 0.6, pitch=pitch + 2, low_cut=70, high_cut=6000, attack=0.05, decay=0.9, release=0.2),
        L("187734", 7.6, 0.5, db=-12, pitch=pitch - 7, low_cut=300, high_cut=6000, attack=0.05, decay=0.8, release=0.2),
    ])
    effect(f"hornet-move-{take}", -21, [
        L("184412", 0.5 + take, 1.3, pitch=(pitch - 1, pitch + 1), low_cut=60, high_cut=6000, attack=0.15, release=0.5),
        L("187681", 0.05, 1.2, db=-6, pitch=pitch - 2, low_cut=60, high_cut=5000, attack=0.15, release=0.5),
        L("187734", 7.6, 1.2, db=-9, pitch=(pitch - 8, pitch - 6), low_cut=300, high_cut=6000, attack=0.35, release=0.5),
    ], drive=1)
    effect(f"hornet-attack-{take}", -20, [
        L("406197", 0.300, 0.2, db=0, pitch=pitch + 1, low_cut=80, high_cut=5000, decay=0.24),
        L("406197", 0.300, 0.3, db=1, pitch=pitch - 2, low_cut=70, high_cut=5000, decay=0.34, at=0.13),
        L("187681", 0.05, 0.9, db=-1, pitch=pitch, low_cut=60, high_cut=6000, attack=0.06, release=0.35, at=0.13),
        L("187734", 7.6, 0.8, db=-8, pitch=(pitch - 6, pitch - 4), low_cut=300, high_cut=7000, attack=0.2, release=0.35, at=0.13),
    ], drive=1)
    effect(f"behemoth-select-{take}", -22, [
        L("187676", 1.3 + take, 0.8, pitch=pitch - 6, high_cut=3500, attack=0.05, decay=1.2, release=0.25),
        L("406197", 0.3, 0.4, db=-5, pitch=pitch - 5, high_cut=3500, decay=0.5),
        L("388565", 0.1, 0.4, db=-18, low_cut=1500, high_cut=8000, decay=0.6, at=0.1),
    ], drive=2)
    effect(f"behemoth-move-{take}", -20, [
        L("187676", 0.8 + take, 1.4, pitch=(pitch - 9, pitch - 3), high_cut=4000, attack=0.1, release=0.45),
        L("428457", 5.0, 1.4, db=-2, pitch=(pitch - 3, pitch + 4), attack=0.08, release=0.45),
        L("399449", 0.44, 0.7, db=-10, pitch=pitch - 5, high_cut=3000, decay=0.9, at=0.1),
        L("388565", 0.1, 0.5, db=-17, low_cut=1500, high_cut=8000, decay=0.7),
    ], drive=3)
    effect(f"behemoth-attack-{take}", -19, [
        L("420716", 0.9, 0.95, pitch=pitch - 7, high_cut=2500, attack=0.04, release=0.25),
        L("420716", 0.9, 0.95, db=-5, pitch=pitch, high_cut=2500, attack=0.04, release=0.25),
        L("187676", 1.3, 1.1, db=-4, pitch=pitch - 6, high_cut=4000, attack=0.08, release=0.35),
        L("400866", 1.71, 0.4, db=-3, pitch=-3, decay=0.5),
        L("406197", 0.3, 0.5, db=-6, pitch=-6, high_cut=3500, decay=0.6),
    ], drive=4)

VOICE_LEVEL = -17.0
# The units these replies belong to are machines on a battlefield net, which the light radio treatment says.
VOICE_TREATMENTS = ("radio", "clean")


def spoken(path: Path, treatment: str) -> np.ndarray:
    x = filtered(read(path), low_cut=70)
    # The line ends at its first long pause: what the recording holds after that is breath and noise.
    frame = int(0.01 * RATE)
    frames = np.sqrt((x[: len(x) // frame * frame].reshape(-1, frame) ** 2).mean(1))
    loud = np.flatnonzero(frames > frames.max() * gain(-34))
    pauses = np.flatnonzero(np.diff(loud) > 35)
    last = loud[pauses[0]] if len(pauses) else loud[-1]
    x = x[max(0, loud[0] - 1) * frame : (last + 10) * frame]
    fade = int(0.06 * RATE)
    x[-fade:] *= np.linspace(1, 0, fade)
    if treatment == "radio":
        band = filtered(x, low_cut=280, high_cut=4600)
        band /= np.abs(band).max()
        # A little of the untouched voice keeps the speaker recognisable.
        x = 0.8 * np.tanh(2.2 * band) / np.tanh(2.2) + 0.35 * filtered(x / np.abs(x).max(), low_cut=110, high_cut=9000)
    return mastered(x, VOICE_LEVEL)


def main() -> None:
    wanted = sys.argv[1:]
    review = ROOT / "art/workbench/sounds"
    jobs = []
    for name, (level, drive, takes) in EFFECTS.items():
        for index, layers in enumerate(takes, 1):
            unit_reply = name.startswith(("hornet-", "behemoth-")) and name != "hornet-shot"
            path = OUTPUT / ("voices" if unit_reply else "effects") / (f"{name}.mp3" if unit_reply else f"{name}-{index}.mp3")
            jobs.append((path, lambda layers=layers, level=level, drive=drive: mastered(mix(layers), level, drive)))
    for line in sorted((SOURCE.parent / "voices").glob("*.mp3")):
        for treatment in VOICE_TREATMENTS:
            folder = OUTPUT / "voices" if treatment == "radio" else review / "voices-clean"
            jobs.append((folder / line.name, lambda line=line, treatment=treatment: spoken(line, treatment)))

    def build(job: tuple) -> dict | None:
        path, render = job
        if wanted and not any(path.stem.startswith(name) for name in wanted):
            return None
        path.parent.mkdir(parents=True, exist_ok=True)
        encode(render(), path, 4)
        x = read(path)
        return dict(file=f"{path.parent.name}/{path.name}", seconds=len(x) / RATE, level=loudness(x),
                    peak=20 * np.log10(np.abs(x).max()), bytes=path.stat().st_size)

    with ThreadPoolExecutor(6) as pool:
        report = [row for row in pool.map(build, jobs) if row]
    for row in report:
        print(f"{row['file']:38} {row['seconds']:5.2f} s  level {row['level']:6.1f}  peak {row['peak']:5.1f} dBFS  {row['bytes']:6} bytes")
    review.mkdir(parents=True, exist_ok=True)
    (review / "report.json").write_text(json.dumps(report, indent=1))
    too_hot = [row["file"] for row in report if row["peak"] > ENCODED_CEILING_DB]
    if too_hot:
        sys.exit(f"Peaks above {ENCODED_CEILING_DB} dBFS: {', '.join(too_hot)}")


if __name__ == "__main__":
    main()
