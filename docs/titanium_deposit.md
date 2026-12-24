# Titanium Deposit

How a Titanium Deposit looks, and how the game shows it. Ivan approved this design for D77-7 on 2026-11-19 ("agree, let's finish with three knuckles", then "go with 8 MiB, approve the rest").

The design answers two complaints about the three models it replaced, which `tools/assets/build_titanium_ore.py` built: they did not fit the terrain, and the better of them read as an ordinary stone, not as a resource to mine. That generator and six invented designs that lost the study (Seam, Blades, Lode, Pod, Cluster and Split lens) are in the repository's history.

The models were rebuilt in December 2026 to come closer to the concept: rounded, faceted boulders instead of flat-sided wedges, crust in the cliffs' own colors, sand banked at the feet, and a fourth variant.

## The look

Every deposit is a **Three knuckles** outcrop, after the concept image `art/workbench/terrain-composite/ore-designs-v2/three-knuckles.png` (local, git-ignored): three boulders that touch, a long dominant one behind, a half-size and a quarter-size one in front of its ends. A player can count the three at gameplay zoom.

- The **crust** is the terrain's own sandstone, built from the cliff and scree textures. It lies on the tops, where dust settles, and on one side of each boulder, and wears through beside the cracks.
- The **ore** is the rock itself: dark graphite broken into shallow facets, each with its own tone, with silver veins along the main cracks and thinner threads on the ridges between facets.
- The **sand** banks against the feet in a low collar with a few pebbles, and runs down under the ground at its rim.

| State | What the player sees |
| --- | --- |
| Full | Three boulders about 2.5 m tall. The grey ore is what sets them apart from every other rock on the map. |
| Being mined | The same model. A Scout Drone stands 0.3 m outside the blocked circle, leans in until its nose is about half a metre from the rock, by at most 1.2 m, and its laser ends on the nearest rock. Drones at one deposit stand at least 0.8 m apart. The rock does not change while it is mined. |
| Depleted | The same three boulders, a fifth lower and all sandstone, stepped back in blocks where the ore was. At gameplay zoom it reads as ordinary terrain rock. The game swaps to this model when the deposit's amount reaches zero. |

Two states, full and depleted, with no steps in between.

## How the variants are generated

`tools/assets/build_titanium_three_knuckles.py` builds everything, and its docstring describes each stage:

```sh
box 'blender --background --threads 8 --python-exit-code 1 --python tools/assets/build_titanium_three_knuckles.py -- --seed 5'
```

It writes `seed-<n>/deposit.glb` under `art/workbench/titanium-three-knuckles/`, in about three minutes a seed on Boat, so run it in the background. `--draft` renders the high-poly source of both states from the game's camera in under a minute and a half, without baking.

`VARIANTS` sets each boulder's place, size, bearing and cracks by hand; the seed draws its planes, facets and pebbles. Each state is a high-poly source cut down to its triangle budget and baked with Cycles into its own atlas.

The camera and the sun never turn, so the sun's highlight falls only on surfaces that face one fixed direction. The rest of the metal's sheen comes from the sky in `src/skyLight.ts`, which every scene that shows production models uses as its environment map.

## Budget

From `assets/models/titanium-manifest.json`:

| Seed | Triangles, full / depleted | File size | Height, full |
| --- | --- | --- | --- |
| 5 | 9,000 / 4,500 | 1.21 MB | 2.44 m |
| 1 | 9,000 / 4,499 | 1.20 MB | 2.51 m |
| 3 | 9,000 / 4,499 | 1.23 MB | 2.67 m |
| 9 | 8,999 / 4,500 | 1.21 MB | 2.38 m |

- A deposit is one mesh with one material: one draw call, and one more in the sun's shadow pass.
- Each variant holds three 1024 px maps for `full` and three 512 px maps for `depleted`: 20 MiB of texture memory uncompressed with mipmaps, 80 MiB for the four, however many deposits a map holds.
- Frame rate was never measured, because Boat has no GPU.

## In the game

`src/orePresentation.ts` loads the four files once a match. Every deposit shows a clone that shares its variant's geometry, materials and textures. A deposit's variant is its index modulo four, in the order seeds 5, 1, 3, 9, and each is turned up to 30 degrees either way, so two of one variant do not look alike while their ore still faces the camera.

The model is scaled so the full mesh reaches 1 m past the deposit's radius (`ORE_SAND_RIM` in `src/sim/harvesting.ts`): the outer metre is only sand and pebbles, and blocking it kept miners far from the rock. It is tilted onto the slope under it, and sunk 0.08 m plus half the depth of the ground's hollows. Nothing in the simulation reads it: the blocked footprint and the mining positions come from the deposit's radius alone. The rock is longer than it is wide, so beside its flat sides a drone still stands well away from it; the lean, which only the presentation knows, closes that gap.

When a deposit's amount reaches zero, its `full` mesh is taken out of the scene and its `depleted` mesh put in its place, at the same scale. The swap costs one comparison per deposit on each simulation frame and allocates nothing.

## Rebuilding a variant

1. Run the generator on Boat and pull `art/workbench/titanium-three-knuckles/` back.
2. Look at the candidate in the game before installing it: `bun tools/verify/capture-ore.mjs --model <seed-n/deposit.glb> --out <dir> --mine 0` serves it in place of all four variants and captures deposits on sand, among scree rocks and in dry grass at gameplay and close zoom, and a Scout mining. For the depleted state, run it again with `--titanium 0` and without `--mine`: an empty deposit takes no gather order.
3. Copy it to `assets/models/titanium-deposit-<seed>.glb` and copy its entry from the generator's `export-<seed>.json` into `assets/models/titanium-manifest.json`, with `path` set to the installed file.

`tools/verify/specs/deposit-depletion.spec.ts` mines a deposit out in a live match and checks the swap.
