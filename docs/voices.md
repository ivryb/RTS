# Voices

What the units say in Dune77, how the lines are made and played, and what is still to record. [Sounds](assets.md#sounds) covers the effects.

**Approved** below means that the line is one of the owner's recordings. Everything marked **proposed** is suggested by an agent and still needs the owner's choice.

## Characters

A reply tells the player that the order arrived and who took it. It is short, one breath at most, and never explains the game.

| Unit | Voice | Character |
| --- | --- | --- |
| Scout Drone | ElevenLabs "Liam - Energetic, Social Media Creator", approved | A cheerful, eager little worker. It enjoys the ride and is out of its depth near an enemy. |
| Ghostrunner | ElevenLabs "Jonas - Deep and Cool", approved | A calm, quiet killer. Few words, no shouting, slightly amused. |
| Hornet | None yet. Proposed: a quick, dry pilot, clearly unlike Liam | Fast and precise, sure of the shot. Clipped radio phrases. |
| Behemoth | None yet. Proposed: very low and slow, older than Jonas and rougher | A siege machine that has all the time in the world. Two or three heavy words. |
| Announcer | None yet. Proposed: a level, neutral command voice, unlike any unit | States facts about the base and the match. No jokes, no alarm in the voice. |

The Hornet and the Behemoth never borrow Liam or Jonas. Until they have lines, their machinery answers: rotors, a turbine and a weapon latch for the Hornet, and a diesel, a metal clank and a horn for the Behemoth.

## When a unit answers

`src/unitSystem.ts` and `src/unitInput.ts` report an order with `sound.answer(order, kinds)`, and `src/unitVoices.ts` decides the rest. `REPLIES` there maps each unit and order to its lines.

| Order | Given by |
| --- | --- |
| `select` | Selecting own units |
| `move` | Move |
| `approach` | Move, when only unarmed units are selected and an enemy is within 10 m of the destination |
| `attack` | Attack an enemy, attack-move, and the Behemoth's attack ground |
| `work` | Gather Titanium, place a building once the site is accepted, resume construction |

Stop, setting a rally point and training have only their interface sounds.

- **Who:** one voice for the whole group. The kind with the most units among those that got the order answers; on a tie, the one selected first. An attack-move goes to armed units only, so a Scout Drone never answers it.
- **Which line:** a random one for that order, never the unit's last line again. Every order therefore needs at least two lines.
- **How often:** nobody talks over a reply. After it ends there is 1 second of quiet, or 4 seconds before another selection reply or the same order to the same kind. An order does not wait for a selection reply: it cuts it off.
- **Who hears it:** only the player giving the order. Orders from the computer opponent and from the other player online never reach this code.
- Nobody answers while the sound is muted, or before the line has loaded.

## Sound and files

- **Source:** `assets/source/voices/<unit>-<words>.mp3`, the recording as it came. It does not ship.
- **Shipped:** `assets/sounds/voices/<unit>-<words>.mp3`, mono MP3 at 44.1 kHz with a variable bit rate. Machine replies are `<unit>-<order>-<number>.mp3`, layered from the CC0 effect recordings.
- **Processing:** [`build_sounds.py`](../tools/assets/build_sounds.py) trims the line, ends it at its first long pause, matches its loudness and adds a light radio effect: a slightly driven 280 to 4,600 Hz band with some of the full voice mixed back in. The same line without the radio effect lands in `art/workbench/sounds/voices-clean/` for comparison.
- **Loudness:** every spoken line is at -17 on the script's scale. Machine replies are 2 to 6 dB quieter.
- **In a battle:** voices bypass the battle's compressor, and the battle drops by half (6 dB) while a unit speaks.

### Adding a line

1. Save the recording as `assets/source/voices/<unit>-<words>.mp3`.
2. Run `box python3 tools/assets/build_sounds.py <unit>-<words>`, then `box pull assets/sounds/`.
3. Add `<words>` to the unit's order in `REPLIES`. Once an order has two spoken lines, take its machine replies out of `REPLIES`, `EFFECTS` in the script, and `assets/sounds/voices/`.
4. Move the line from the backlog below to the inventory.

`tests/audio.test.ts` fails when the files and `REPLIES` disagree. Announcer lines have no code yet: `REPLIES` holds units only.

## Recorded lines

Made with ElevenLabs on 2026-08-02. The time identifies the original download, whose name also holds the settings: Liam `pre_sp100_s50_sb75_v3` and Jonas `pvc_sp85_s30_sb39_v3`, which reads as speed, stability, similarity and model version. Use the same ones for new lines, so they match.

| File | Says | Answers | Original |
| --- | --- | --- | --- |
| `scout-drone-hey-there` | Hey there! | Select | 18:05:18 |
| `scout-drone-yo` | Yo! | Select | 18:04:19 |
| `scout-drone-heading-out` | Heading out! | Move, approach, work | 17:53:45 |
| `scout-drone-whee` | Weeee! | Move | 17:52:38 |
| `scout-drone-whee-hoo` | Whee-hoo! | Move | 17:53:20 |
| `scout-drone-enemy-spotted` | Enemy spotted! | Approach | 17:51:07 |
| `scout-drone-got-it` | Got it! | Work | 17:52:15 |
| `ghostrunner-im-listening` | I'm listening. | Select | 18:24:14 |
| `ghostrunner-you-called` | You called? | Select | 18:24:38 |
| `ghostrunner-swiftly` | Swiftly. | Move | 18:21:41 |
| `ghostrunner-like-a-ghost` | Like a ghost. | Move | 18:25:09 |
| `ghostrunner-no-trace` | No trace. | Move | 18:25:47 |
| `ghostrunner-consider-it-done` | Consider it done. | Attack | 18:28:28 |
| `ghostrunner-watch-closely` | Watch closely. | Attack | 18:28:51 |
| `ghostrunner-their-last-mistake` | Their last mistake. | Attack | 18:30:28 |
| `ghostrunner-death-walks-softly` | Death walks softly. | Attack | 18:31:14 |

Machine replies, from the CC0 recordings in `assets/source/sounds/manifest.json`:

| Files | Sound | Answers |
| --- | --- | --- |
| `hornet-select-1`, `-2` | Rotor and latch | Select |
| `hornet-move-1`, `-2` | Turbine pulling away | Move |
| `hornet-attack-1`, `-2` | Weapon latch and rotor | Attack |
| `behemoth-select-1`, `-2` | Diesel idling and a clank | Select |
| `behemoth-move-1`, `-2` | Diesel pulling away | Move |
| `behemoth-attack-1`, `-2` | Horn | Attack |

### License

The [ElevenLabs terms](https://elevenlabs.io/terms-of-use), as read on 2026-12-24, allow only non-commercial use of what the free plan makes, and commercial use on a paid plan. **To confirm:** which plan these 16 lines were made on. If it was the free one, make them again on a paid plan before the game earns money. The terms did not say what happens to lines after a paid plan ends.

## Recording backlog

All wording is **proposed**. Record two or three takes of a line and keep the best. Priority 1 gives a voice to units that have none, 2 fills orders that repeat too few lines, and 3 adds variety.

### Units

| Priority | Unit | Order | Has now | Lines | Tone |
| --- | --- | --- | --- | --- | --- |
| 1 | Hornet | Select | Machine | "Hornet on station." "Engines hot." | Clipped, ready |
| 1 | Hornet | Move | Machine | "Changing course." "Riding the wind." | Light, already leaving |
| 1 | Hornet | Attack | Machine | "Target locked." "Sting them." | Cold, quick |
| 1 | Behemoth | Select | Machine | "Behemoth. Ready." "Guns loaded." | Slow, from the chest |
| 1 | Behemoth | Move | Machine | "Rolling." "The ground will feel this." | Unhurried |
| 1 | Behemoth | Attack | Machine | "Bring it down." "Nothing left standing." | Heavy, final |
| 2 | Scout Drone | Gather | "Got it!", "Heading out!" | "Titanium, coming up!" "Digging in!" | Happy to work |
| 2 | Scout Drone | Build | Shares gather's | "Breaking ground!" "I'll put it right here!" | Proud |
| 2 | Scout Drone | Approach | "Enemy spotted!", "Heading out!" | "Uh, they look angry." "Eyes on them!" | Nervous, still willing |
| 3 | Scout Drone | Select | 2 lines | "What do you need?" | Eager |
| 3 | Ghostrunner | Select | 2 lines | "Give me a name." | Quiet menace |
| 3 | Hornet | Move, attack | Machine | "On my way in." "They won't look up." | As above |
| 3 | Behemoth | Move, attack | Machine | "Make room." "Walls are temporary." | As above |

Gather and build are one order, `work`, in the code. Their own lines need it split in two.

### Announcer

None of these has a voice today. "Sound" means that the event already plays an effect, which a line would join or replace.

| Priority | Cue | Has now | Lines | Needs |
| --- | --- | --- | --- | --- |
| 2 | Own base attacked out of view | Nothing | "Your base is under attack." "We're taking fire at the base." | A new trigger, at most once in about 30 seconds |
| 2 | Not enough Titanium | `denied` sound and a notice | "Not enough Titanium." | A line on that notice alone |
| 2 | Building complete | `construction-complete` sound | "Construction complete." | A line on the event |
| 3 | Unit trained | `unit-ready` sound | "Unit ready." | A line on the event, rarely, because it happens all match |
| 3 | Ore ran out | Nothing | "Titanium deposit exhausted." | A new trigger |
| 3 | Units attacked out of view | Nothing | "Our units are under attack." | A new trigger, sharing the base's limit |
| 3 | Match opens | Nothing | "Command Center online." | A new trigger |
| 3 | Victory | `victory` sound | "Victory. The wasteland is ours." | A line after the sound |
| 3 | Defeat | `defeat` sound | "Command Center lost. It's over." | A line after the sound |

Tone for all: level and factual. The attack warnings are firmer, never shouted.
