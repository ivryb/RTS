# Assets

## Directory rules

- `art/` contains the original 2D concepts of the existing units and buildings, kept as style references.
- `art/workbench/` contains local WIP, old generations, third-party visual references, preview renders, and rejected assets. Git ignores the entire directory.
- `assets/models/` contains runtime GLBs loaded by the game.
- `assets/textures/` contains runtime terrain textures.
- `assets/sounds/` contains the runtime effects and unit voices.
- `assets/ui/` contains runtime portraits and interface images.
- `assets/source/` contains the current editable or original inputs for shipped assets.
- `tools/assets/` contains repeatable inspection and conversion scripts.

Do not move an experiment into `assets/` until the game uses it. Keep previous generations in `art/workbench/`, not beside the accepted asset.

The original Meshy command center and turret are retained as explicit reference archives in `assets/source/meshy/archive/`. Both have been replaced by procedural models. The turret archive includes the exact outgoing production GLB and five reference renders in `turret-reference/`.

## Model workflow

Every new unit, building, prop, and resource is a Blender Python generator in `tools/assets/`. It builds named geometry, source materials, and any rig or animation clips, bakes one PBR atlas through [`building_bake.py`](../tools/assets/building_bake.py), and exports a runtime GLB with a ground pivot. Editable `.blend` files and renders stay in `art/workbench/`; the generator is the reproducible source.

1. Write or extend a generator, reusing the shared geometry parts and palette described below.
2. Run it on Boat, where `scripts/box-setup.sh` installs the Mac's Blender with the Pillow and NumPy its texture step needs. `--draft` skips baking for a quick shape pass. Outputs land on the Boat machine, so pull the candidate back:
   ```sh
   box blender --background --python-exit-code 1 --python tools/assets/build_turret.py
   box pull art/workbench/procedural-turret/
   ```
3. Load the candidate in the real game or a preview scene and compare it at gameplay and close range with the existing units, buildings, and terrain. For Titanium Deposits, `bun tools/verify/capture-ore.mjs --model <glb> --out <dir>` serves the candidate in place of every production ore model and captures gameplay and close views.
4. Change the generator to fix what reads wrong, such as scale, silhouette, palette, or detail density, and repeat from step 2 until the model sits naturally beside them.
5. Copy the accepted GLB to `assets/models/` and record its generator, size, hash, and triangle count in the matching manifest.

Boat syncs only files git sees, so generators that read ignored inputs from `art/workbench/`, such as the Poly Haven scans behind the terrain preparation scripts, still run only where those folders exist.

Terrain models and vegetation follow the same rule from a different start: CC0 Poly Haven scans reshaped by repeatable scripts. The tree is the scan reduced by `prepare_terrain_runtime.py`, then by `lighten_tree.py`; the grass comes from `prepare_oasis_grass.py`. The RTS and Hex load the same files. All are recorded in the [terrain manifest](../assets/models/terrain/manifest.json).

### Existing units

The Scout Drone, Ghostrunner, Hornet, and Behemoth predate the generators: they were made in Meshy, and `assets/models/meshy-manifest.json` records their source exports under `assets/source/meshy/`. A replacement follows the model workflow above. HUD portraits are generated images; `assets/source/ui/portraits/generation.json` records each prompt and reference.

## Loading screen pictures

`assets/ui/loading-wide.webp` and `loading-tall.webp` are renders of the game's own units, terrain and rock textures from `tools/loading-art/`, whose `capture.mjs` has the command. After a unit's look changes, render them again, copy both files over, and update two things in `rts/index.html`: the inlined 32-pixel copies (`*-blur.webp` in the same output folder), and the unit positions the script prints, which place the brackets around each unit.

## Sounds

[`tools/assets/build_sounds.py`](../tools/assets/build_sounds.py) builds every file in `assets/sounds/`. An effect is a few recordings from `assets/source/sounds/`, cut, pitched, layered and mastered to a level relative to the rest of the set, so the game plays files as they are; change a sound there, not in `src/audio.ts`. `assets/source/sounds/manifest.json` records each recording's title, author and page, and the CC0 license they share. To add one, use CC0 only and add its entry.

```sh
box python3 tools/assets/build_sounds.py turret-shot
box pull assets/sounds/
```

It prints each file's level and peak and fails when one is too hot. Without names it builds the whole set.

The same script builds the unit voices from `assets/source/voices/`. [Voices](voices.md) covers the characters, every recorded line and its license, how to add one, and the backlog of lines to record.

## Procedural building materials

[`tools/assets/building_materials/`](../tools/assets/building_materials/README.md) owns the shared **Aged desert** palette and repeatable Blender material generation. It provides aged sand-ivory armor, weathered roof paint, neutral graphite machinery, ochre bronze, joint rubber, smoked glass, and cyan indicators. New procedural buildings should reuse this palette instead of copying material definitions from another model.

The production command center uses the **ivory shoulders** design. The production turret uses **compact foundation revision 09**, the same palette, and a connected rotating bearing. Their generators, runtime format, and regeneration commands are documented in [`tools/assets/PROCEDURAL_BUILDINGS.md`](../tools/assets/PROCEDURAL_BUILDINGS.md); accepted procedural assets are recorded in `assets/models/procedural-manifest.json`.

Generated PBR maps, editable Blender assemblies, and the appendable material library stay under `art/workbench/`. The scripts and palette are the reproducible sources; only accepted GLBs are copied into `assets/models/`.

[`tools/assets/building_parts.py`](../tools/assets/building_parts.py) provides shared authored geometry primitives—plates, solids, profile shells, turned profiles, rods, rings, and panel UVs. [`building_bake.py`](../tools/assets/building_bake.py) bakes these surfaces into a portable PBR atlas. Building-specific assemblies stay with each generator; subsequent buildings reuse this geometry vocabulary and material palette. The [building showcase](../prototypes/procedural-buildings/README.md) displays accepted buildings together and provides optional archived Meshy comparisons. Retired body and shoulder studies stay in the workbench.

## Titanium outcrops

Every Titanium Deposit is one of four variants of the **Three knuckles** outcrop: seeds 5, 1, 3 and 9 of `tools/assets/build_titanium_three_knuckles.py`. A variant is one file, `assets/models/titanium-deposit-<seed>.glb`, holding the meshes `full` and `depleted`, each with its own material and atlas; the game shows `depleted` once the deposit's amount reaches zero. `assets/models/titanium-manifest.json` records the four files. The generator reads the terrain's cliff, scree and sand textures and the Cliff Side color scan under `assets/source/polyhaven/titanium/`, whose CC0 provenance is recorded there.

[Titanium Deposit](titanium_deposit.md) describes the look, the budget, and how to rebuild a variant and check it in the game.

## Interface pictures

The games' interfaces show pictures of the real models, so a changed model needs its picture again:

- `assets/ui/units/` has one per unit and building. `tools/unit-pictures/capture.mjs` renders them; its header has the commands.
- `assets/ui/hex/` has the backdrops of Hex's menu and loading screen and the pictures of its modes, renders of its board from the design sketch. The scripts that made them are under `prototypes/game-ux/art/` in commit `2164bc0`.

## Team colors

The player's models carry muted cyan armor panels and the enemy's oxide red ones. `src/teamPaint.ts` recolors the ivory armor inside each model's `teamPanels`, a condition on the model's own coordinates in `src/modelAssets.ts`, so a new model needs one line and no extra texture. The `teams` preview scene shows both sides together.

## Terrain textures

The source files under `assets/source/polyhaven/` came from Poly Haven under CC0. Their README records the asset pages and authors. Runtime conversions live under `assets/textures/terrain/`. See [`TEXTURES.md`](../TEXTURES.md) for current roles and rejected experiments.

The approved New terrain is used by both the main game and terrain hub. Its environment GLBs live in `assets/models/terrain/`; its nine scanned surface maps live in `assets/textures/terrain/`. The [production manifest](../assets/models/terrain/manifest.json) records exact approved bytes, source URLs, licenses and recipe hashes. The [source note](../assets/source/polyhaven/terrain/README.md) records retained original maps and the explicit single-runtime-copy exception for models with embedded geometry and textures. The generated grass geometry follows CC BY-SA 4.0; the scanned assets remain CC0. Runtime imports are static Vite asset URLs, so production builds include the files without serving the ignored workbench.

## Licensing

- The project-created concepts, portraits, models, and model textures were generated for Dune77 with AI-assisted tools.
- Code and documentation use AGPL-3.0-or-later under the root [`LICENSE`](../LICENSE).
- Project-created 2D concepts, UI images, textures, 3D models, and model source files use CC BY-SA 4.0 under [`ASSET-LICENSE`](../ASSET-LICENSE), to the extent that copyright applies.
- Poly Haven source images and their derived runtime textures remain CC0.
- The recordings in `assets/source/sounds/` are CC0, and so are the effects built from them.
- The Scout Drone's and Ghostrunner's voice lines were generated for Dune77 with ElevenLabs, under its terms; [Voices](voices.md#license) says what is still to confirm.
- The games catalog's Anybody typeface is under the SIL Open Font License, kept beside it in `apps/catalog/fonts/OFL.txt`.
- The robot-dog rigging prototype names its separately licensed animation reference in its own README. The third-party model is not stored in this repository.

Record the source and license before adding any third-party asset to the public tree.
