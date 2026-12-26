# Architecture

## Runtime flow

The root `index.html` is the [games catalog](../apps/catalog/README.md) at `/`. The RTS is served at `/rts/` and [Dune77 Hex](../apps/hex/README.md) at `/hex/`, each from the page in the folder of that name; the build has one entry per page in `vite.config.ts`. The rest of this document is about the RTS.

`rts/index.html` holds the markup of every screen and loads `src/main.ts`, which owns the renderer, the loading of a match, and which screen shows: `data-screen` on the page's root is `menu`, `loading` or `match`. The page opens on the menu with no match behind it, and comes back to it after one; `?seed=N` and `?room=CODE` go straight to a match, and a [saved match](#saved-match) with that seed goes on where it was. `src/ui/` has the menu, the drawer over a match, and the How to play and Settings pages that both show. The look comes from [Game UI](../packages/game-ui/README.md).

`src/commandStrip.ts` is the strip along the bottom of a match, with all of its markup. It is told what is selected and reports what was pressed, so another arrangement of the commands changes that file and its styles in `src/style.css` only.

A match loads in the stages the screen names, each finished before the next is shown:

1. **Building terrain.** `src/mapLoader.ts` runs `generateMap` in a Web Worker and keeps the latest map, so restarting a match reuses it.
2. **Loading models.** `createWorld` starts every model and texture the match can draw; `src/loadingScreen.ts` counts the files.
3. **Finding paths.** `matchWorker` has been building the navigation mesh since the world was created; this waits for its first frame.
4. **Preparing the view.** `UnitSystem.prepareRendering` compiles and draws everything the match can show, a part at a time, and lets the page paint in between.

Only then does `UnitSystem.startMatch` start the match clock, so loading never costs match time. `pauseMatch` stops the same clock: no tick runs until `startMatch` lets it go on, and `main.ts` holds the camera and the effects still meanwhile. In a match against the AI the clock stops for as long as any `<dialog>` is open, which `main.ts` watches for, so a new panel needs no code to pause.

`src/audio.ts` plays every sound from the files in `assets/sounds/`, which [`build_sounds.py`](assets.md#sounds) has already balanced against each other. `loadMatch` starts their download after the models' and does not wait for it, so a sound that has not arrived is silent. Callers name what happened, and where for things on the map: `sound.play("hornet-shot", position)`. The module decides whether it is heard, from the player's volume, the distance to the view and how much is already playing. It stays silent until the player's first click or key, and wherever there is no `AudioContext`, as in tests.

A unit answers each order the player at this screen gives: `sound.answer("move", kinds)`. `src/unitVoices.ts` picks who speaks for a group, with which line, and when they stay quiet; [Voices](voices.md) has the rules and the lines. Voices and the interface bypass the compressor that holds a battle together, and the battle steps back while a unit speaks.

```text
mouse, keyboard and touch
        |
        v
    unitInput
        |
        v
WorkerMatchSession ---> matchWorker ---> LocalUnitSimulation
        |                                      |
        +---------- authoritative frames <----+
        |
        v
   UnitSystem and Three.js
```

`src/sim/` owns commands, movement, harvesting, cargo, Titanium stockpiles, construction, production, combat, and victory. It runs on fixed ticks and does not depend on Three.js or browser input. `src/matchSession.ts` is the boundary between the renderer and either a local worker or a multiplayer room.

`src/sim/skirmishAi.ts` is the computer opponent. The simulation lets it think once a second with a `SkirmishView`: what its player knows of the match, and an `order` function that goes through the same `dispatch` as a player's command, so it cannot do or afford more than a player. `SimulationOptions.aiPlayerIds` names the players it controls; a simulation without any has no opponent, which is what most tests want. Its decisions and memory are part of `stateHash`.

Fog of war is part of the simulation when `SimulationOptions.fogOfWar` is set, as every real match does and most tests do not. `src/sim/fogOfWar.ts` keeps one byte per 2 m cell for each player, and `src/sim/playerKnowledge.ts` adds the buildings and ore amounts they remember. The simulation refuses orders by it, and `viewOf(playerId)` is the only state that leaves for a player's page, with events that name the players they are `hiddenFrom`. The page computes the same grid from its own units with the same class, so no grid is sent with each frame. `src/fogOfWarRendering.ts` turns it into one small texture that every material reads in place of Three.js's distance fog; an effect that must stay readable in the dark sets `fog: false`. [Fog of war performance](../tools/verify/PERFORMANCE.md#fog-of-war) has the measured cost.

`src/unitInput.ts` turns clicks, taps and keys into selections and orders; `src/camera.ts` owns every way of moving the view, including two-finger gestures, the push of the screen edge, and telling a trackpad from a mouse wheel. One finger pans unless `UnitInput` needs it, for an armed order or a box selection; `DEFAULT_TOUCH_DRAG` picks which comes first.

Three.js owns presentation only. Projectiles, animations, health bars, selection state, and effects visualize authoritative state and events without deciding gameplay outcomes.

`src/constructionSites.ts` owns how a building looks while it is under construction: a scaffold around the site, the model rising inside it behind a cut, and the scaffold dropping at completion. `UnitSystem` hands it each site's progress, health and whether a drone is working. [Construction animation](construction_animation.md) describes the look, its cost, and its preview scene.

`src/groundMarkers.ts` owns the markers drawn on the ground: the selection marker of units, buildings and Titanium Deposits, and the cursor that follows the pointer while a building is placed. [Ground markers](ground_markers.md) describes their one visual language and its capture spec.

`src/deathEffects.ts` owns how a unit dies and a building is destroyed, with its pooled parts in `src/death/`: `UnitSystem` hands it each casualty's model on the frame the simulation reports the death, and gets the root back hidden once a wreck has taken its place. [Destruction and death effects](death_effects.md) describes the look, what is left behind, its cost, and its preview scene.

## Saved match

The browser keeps the one unfinished match against the AI (`src/savedMatch.ts`, under `dune77.match` in `localStorage`): every five seconds while the page is in view, and when it is left or hidden. It is dropped once the match is decided or the player confirms a new one; an online match does not touch it.

What is kept is the seed and every command with its tick, refused ones included, because even those spend planning time. `src/sim/matchRecord.ts` replays them in `matchWorker` on a simulation set up the same way, which gives the same match as long as `src/sim/` stays deterministic: never read the clock or `Math.random` there. A minute of play takes about a sixth of a second to replay.

The record also has a digest of what the player saw. After a change to the rules, the orders or the map generator the replay comes to another digest or fails, and the player is told that the match cannot go on. So such a change needs no version bump, but it ends saved matches.

## Terrain

`src/map.ts` requests Shifting Frontiers from `src/mapGenerators/`, then calls the pure `createTerrainEnvironment` pipeline for the approved New terrain. It returns the revised `MapLayout`, deterministic rock/plant placements and ground-cover fields. The main game and terrain hub share that result, `src/environmentProps.ts` for instanced models, and `src/terrainRendering/environmentMaterial.ts` for the scanned material. `src/terrain.ts` adds the game surface and skirt. Production code loads the six environment GLBs and nine textures from `assets/`, with no workbench or prototype dependency.

The final heightfield and obstacle mask feed rendering, Recast and construction placement. Mountains, substantial rubble and tree trunks block movement and building footprints; grass and low shrubs remain walkable. Grass beds follow the local ground normal while preserving their root spread.

`src/mapGenerators/titaniumDeposits.ts` places finite resources beside usable base and expansion clearings; `src/orePresentation.ts` owns their models, picking, and the Scout mining laser's aim, and swaps a deposit to its depleted mesh when its amount reaches zero. A mining Scout's laser finds the rock by slicing the deposit's actual mesh, so a new deposit model needs no tuning; `src/scoutLaser.ts` draws every Scout laser of one look in one instanced draw call, and the game has one look, the mining beam.

`src/sim/navigation.ts` builds Recast navigation from the actual elevation mesh, excluding blocked-rock triangles, and updates building and ore obstacles. All current units use this ground navigation, including Scout Drones and Hornets. Simulation still owns movement and combat.

`src/combatProofEncounter.ts` lays out the opening: two equal sides on six-player terrain, the enemy on the player start nearest to the player's. For terrain experiments, shared changes and validation, read [terrain generation](terrain_generation.md).

## Multiplayer

One Worker serves the website and the multiplayer rooms. `wrangler.jsonc` sends `/api/` to `server/worker.ts` and everything else to the static build.

```text
multiplayer/lobby.ts ---> joinRoom <--- WebSocket ---> Dune77Room, one Durable Object per room
        |                     |                                  |
        v                     v                                  v
    main.ts           RemoteMatchSession                LocalUnitSimulation
        |                     |
        +----> UnitSystem <---+
```

- `packages/multiplayer/` is the game-independent engine: rooms with codes, seats, reconnection, and view patches, and the browser's `joinRoom`.
- `server/` runs `LocalUnitSimulation` in such a room. `server/dune77.ts` checks commands from the network and decides what each player sees, `server/matchSetup.ts` places the starting forces, and `server/worker.ts` is the Worker entry point.
- `src/multiplayer/protocol.ts` is what both sides share: the view, the result, the version and the path of the rooms.
- `src/multiplayer/lobby.ts` owns the lobby and what the HUD shows of the room. It hands `main.ts` a `RemoteMatchSession` for each match; the room outlasts them, for rematches.

Each game's rooms have a path of their own, which `routeRooms` and `joinRoom` take as `prefix`: `/api/mp/rts/rooms` here, and `/api/mp/hex/rooms` for the hex game, whose `HexRoom` runs `server/hex.ts` ([online play](../apps/hex/README.md#online)). Another game adds its room class, binding, migration and one `routeRooms` line; the comment in `server/worker.ts` shows where. Clients call these paths from the root, so they work wherever the page is served.

A match against the AI never contacts the server. `?room=CODE` opens that room, also after a reload in the middle of a match. A room starts its match once both players are ready: a guest's page says so on arrival, and the host's when they press Start match. Each then loads the map while it is running, and the presentation then skips to the present.

To play locally, run `bun run build` once, then `bunx wrangler dev` beside `bun run dev`, which passes `/api` on to port 8787 or to `MP_WORKER_URL`. A deploy restarts the rooms: players keep their seats, but an RTS match being played is interrupted.

The server never generates a map: that blocks a Worker, and every other room it hosts, for seconds. Matches are played on the 16 maps in `server/maps.bin`, each with its terrain, Titanium Deposits and ready-made navigation tiles, which is bundled with the Worker. A room's seed only picks one of them. After any change to map generation, `src/sim/navigation.ts` or unit radii, run `bun run bake:maps` on Boat, pull `server/maps.bin` back and commit it; a test in `server/` fails until then.

A client generates the terrain itself from the seed in its view, which is the seed of the baked map. The server sends each player only what their fog of war shows, and never what an opponent in sight plans: where their units are heading or what they are about to attack, their rally points, and their production queues. A page that reloads has lost what its player had explored, so the view carries that too, refreshed once a second.

A tick has to finish within 100 ms, so `src/sim/units.ts` gives each player a fixed route-planning budget per tick. Units in a large attack order that do not fit wait a few ticks for their route, without holding up the other player's. Navigation also has room for a limited number of obstacles, so each player can own at most `MAX_BUILDINGS_PER_PLAYER` buildings.

## Tools and prototypes

- `tools/preview/` renders production terrain, buildings, units, and effects for visual checks; `tools/preview/construction/` does the same for buildings under construction, and `tools/preview/death-effects/` for units dying and buildings being destroyed.
- `tools/assets/` prepares and inspects source assets used by the game.
- `prototypes/terrain-playground/` is the terrain experiment hub, using `src/mapGenerators/` and `src/terrainRendering/`.
- `prototypes/procedural-buildings/` showcases production buildings with their shared materials and archived references, using the production model loader.
- `prototypes/robot-dog-rigging/` explores a reusable mechanical-quadruped rigging process.

Production code must not import from `prototypes/`. Prototype code may import production modules to test a proposed integration.
