# Performance checks

## Combat

With the existing `bun run dev` server running:

```sh
node tools/verify/profile-combat.mjs combat
PROFILE_CPU=1 node tools/verify/profile-combat.mjs combat-cpu
```

The script opens a fresh headless Chromium, selects the three starting Ghostrunners
in seed 77 through mouse input, and sends them into the enemy defenses. It records
an idle interval plus ten seconds of approach/combat, verifies that damage occurred,
and closes its browser. It launches Chromium with the shared args in `tools/chromium.ts`
and always renders at full quality. `VERIFY_BASE_URL` can select another existing server.

Reports, screenshots, and optional DevTools CPU profiles are written under
`art/workbench/performance/`. The JSON summary includes the GPU, frame intervals,
long tasks, shader compilation/linking calls, shader-program waits, and buffer
uploads. Use the same viewport, machine, and profiling setting for comparisons;
run without other benchmarks or tests to reduce interference. CPU sampling adds
overhead, so use it for attribution rather than headline frame timings.

The first-combat regression came from muzzle flashes changing the number of point
lights in Three.js shader variants. The number of lights is now fixed: two flash lights
stay in the scene at intensity 0 between shots, so each material has one variant and none
compiles during play. Every lit pixel pays for each of them, so there are only two; in a
larger volley the remaining flashes draw their sprites without lighting the ground.
Startup compiles and draws each part of the world once, a part at a time, including effect,
wreck and death-effect materials. Prepared pooled effects regain their normal frustum
culling after warmup.

Artillery buffers upload only active or changed portions; empty particle systems
and unused scorch slots have zero draw ranges. Regression tests cover simultaneous
shots beyond the lighting budget, light reuse, and uploads stopping after effects
expire. This benchmark covers the current opening encounter, not a large-army FPS
or multiplayer capacity guarantee.

### Local findings (2026-09-27)

Seed 77, 1440 × 900, Chromium/ANGLE Metal on Apple M2; no CPU sampling:

| Metric | Original code | Always-visible eight-light pool | Prewarmed light counts |
| --- | ---: | ---: | ---: |
| Median frame interval | 16.7 ms | 16.7 ms | 16.7 ms |
| 95th-percentile frame interval | 17.7 ms | 33.4 ms | 17.6 ms |
| Longest frame | 1,100 ms | 50.1 ms | 17.7 ms |
| New shader programs during capture | 38 | 0 | 0 |
| Main-thread tasks over 50 ms | 4 | 0 | 0 |
| Buffer uploads per captured frame | 10.2 | 2.2 | 2.3 |

The last column is the version before the light count was fixed at two (2026-12-22), which has
not been measured on the M2 yet. These are individual local captures, not hardware-independent thresholds. The final
approach was measured twice: p95 was 17.4–17.6 ms and the longest frame was
17.7–17.8 ms. Total navigation-to-ready time was 2.52 seconds in the confirming run;
this includes loading and is not a measurement of added shader-preparation time.
The user explicitly preferred startup work over ongoing realtime cost.

The original source was served from an ignored snapshot through Playwright request
routing, using the same dev server. Raw captures are `comparison-original.json`,
`ready-optimized.json`, `light-variants.json`, and `light-variants-confirmed.json` in
the output directory. The profiler now waits for the read-only `ready()` hook so
loading work is measured separately from the playable encounter.

Validation: production build passed; all 144 tests passed with
`bun run test --timeout 20000` (the longer timeout accommodates terrain-heavy
simulation tests). Browser checks cover selection/movement, Scout training, the
unit preview, and artillery effects. The 400-unit local Worker prototype benchmark
also ran after fixing its missing spawn-factory return; simulation ticks had a
6.145 ms 95th percentile in that run.

## First load

With the production build served by `bunx vite preview --port 4173`:

```sh
node tools/verify/measure-load.mjs <label>
```

It loads seed 77 in a fresh browser and reports when each loading stage began, when the match
became playable, how long the page was blocked, how many shader programs compiled, what the
match clock read, and how long a restart takes. Reports and screenshots go to
`art/workbench/verify/first-load/`.

Seed 77 at 1440 × 900 on Boat, which draws in software (2026-12-22). Two loads of each version,
taken in turn on one machine; the first load on a freshly started machine is much slower for
either version, so discard it.

| Metric | One blocking load | Staged load |
| --- | ---: | ---: |
| Match playable after | 13.8 s, 14.7 s | 6.4 s, 7.1 s |
| Longest block of the page | 8.1 s, 8.6 s | 1.1 s, 1.2 s |
| Total time blocked | 13.0 s, 14.0 s | 2.7 s, 2.9 s |
| Shader programs compiled | 364 | 43 |
| Restart of the same seed | 12.2 s, 12.9 s | 4.5 s |

The longest block left is the first draw of the terrain, which also uploads its textures.

## Mining laser check

With the `bun run dev` server running:

```sh
node tools/verify/profile-mining.mjs <label> [drones]
```

The script loads the mining preview scene (`/tools/preview/?scene=mining`) twice, with the Scout
Drones extracting and with the same drones idle, and reports the difference: what the mining effect
adds in draw calls, triangles and `UnitSystem.update` time per frame. Draw calls and triangles are
exact and the same on any machine. The update time is measured on the machine that runs the script
and leaves out `renderer.render`, where the saving in draw calls lands: Boat draws in software, so
its render time says nothing about a real GPU. Reports go to
`art/workbench/performance/mining-<label>.json`.

### Findings (2026-11-12)

20 drones mining one deposit, on Boat (AMD EPYC 4585PX, headless Chromium), two runs of the cutter
and three of the laser, every run the median of 7 passes of 20,000 frames:

| What the effect adds | Mechanical cutter (before) | Laser (after) |
| --- | ---: | ---: |
| Draw calls | 80 | 1 |
| Triangles | 1,840 | 440 |
| `UnitSystem.update` time per frame | 19.8 and 20.7 µs | 8.2, 9.5 and 10.6 µs |

The idle scene's own median moved between 5.9 and 10.1 µs from one run to the next, so differences
under about 3 µs are noise: the laser costs roughly half the cutter's update time, no finer than that. The laser is one instanced mesh, so its draw calls stay at 1 for any number of drones: 40
drones add 1 draw call and 880 triangles. The cutter drew four meshes per drone, each with its own
geometry and materials.

Finding the rock face happens once when a drone starts mining, not per frame.
`bun tools/verify/bench-workface.ts` times it on a 9,680-triangle rock: about 100 µs a trace, against
about 9,100 µs for casting the same 32 rays with `THREE.Raycaster`. The rock is cut by the beam's
vertical plane once and the rays are then cast against that outline in 2D. A trace that finds only a
sliver of face tries two more aims, so the worst case is three times that.

## Fog of war

Measured on 2026-12-24 on Boat (Ryzen 7 9700X, 8 vCPU, **no GPU**), against the commit before
fog of war. The CPU inputs are synthetic: two mixed armies marching on seed 77, and for the page's
rows an army that crosses cells on every update, which is more than a real match asks.

| CPU work | When it runs | 20 units a side | 60 units a side |
| --- | --- | ---: | ---: |
| Whole simulation step without fog, mean | 10 times a second | 0.149 ms | 0.435 ms |
| Whole simulation step with fog for both players, mean | 10 times a second | 0.161 ms | 0.452 ms |
| Page: update its own grid, p95 | when a unit enters another 2 m cell | 0.026 ms | 0.029 ms |
| Page: blur and fade the texture, p95 | on frames while sight changes | 0.43 ms | 0.25 ms |
| Page: the same once it has settled | every frame | under 0.001 ms | under 0.001 ms |

The page allocates nothing for this per frame, and a changed frame uploads one 192 × 192 texture
of 36 KB. The blur and fade walk all 36,864 cells whatever the armies, so the difference between
its two columns is JIT warmup and noise.

| Median frame at 1280 × 720, full quality, llvmpipe, two runs of 30 frames | Before | Fog off | Fog on |
| --- | ---: | ---: | ---: |
| Opening view, nearly all in sight | 300, 333 ms | 333, 300 ms | 317, 283 ms |
| Middle of the map, unexplored | 183, 200 ms | 183, 200 ms | 67, 83 ms |

In the opening view the difference is smaller than the spread between equal runs, so the read of the
texture costs too little to show there. Unexplored ground is faster because its shader returns before
it reads the scanned textures and lights. These frames are bound by pixels drawn on the CPU, so they
say nothing exact about a real GPU, where this has not been measured yet. The number of compiled
shader programs is 50 in every column, and none compiles when an enemy comes into sight.

The fog takes one more texture unit in every material. The terrain now uses 15 of the 16 that WebGL 2
guarantees. Boat allows 32, so a shader that needs too many would work there and fail for players.
