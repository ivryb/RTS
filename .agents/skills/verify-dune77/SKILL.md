---
name: verify-dune77
description: >
  Drive the live Dune77 game on Boat with Playwright for behavioral evidence:
  UI flows, combat, economy, match outcome, or a scripted repro of something
  broken in the game. Simulation rules belong in bun tests, model visuals in the
  preview captures.
---

# Verifying Dune77

Dune77 is a browser RTS. The user-facing surface is the live game at the vite
dev server's `/rts/` page: a full-screen WebGL canvas driven by mouse, trackpad,
keyboard or touch, plus a DOM HUD (unit panel, minimap, menus, match outcome). Two other surfaces
already have their own harnesses — see "Other surfaces" below. This skill covers
the live game.

## Launch

The game, its dev server, and the browser all run on Boat through `box`. A dev
server lives only as long as its `box` command, so one command starts it, waits
for it, and runs the doctor and the drive; evidence comes back with `box pull`:

```sh
box 'bun run dev >/tmp/vite.log 2>&1 &
  until curl -sf -o /dev/null http://localhost:5173; do sleep 1; done
  node tools/verify/doctor.mjs http://localhost:5173 &&
  bunx playwright test --config tools/verify/playwright.config.ts --reporter=line --grep "<name>"'
box pull art/workbench/verify/<feature>/
```

No env vars, auth, or seed data are required. Match setup is deterministic per
seed via the URL: `/rts/?seed=77`. Seed 77 is the reference seed used by the unit
tests and feature proofs.

Multiplayer (`specs/multiplayer.spec.ts`, and `specs/hex-multiplayer.spec.ts` for the hex game) also needs the Worker, whose website folder must exist:

```sh
box 'bun run build && (bunx wrangler dev >/tmp/worker.log 2>&1 & bun run dev >/tmp/vite.log 2>&1 &
  until curl -sf -o /dev/null http://localhost:5173 && curl -sf -o /dev/null http://localhost:8787; do sleep 1; done
  bunx playwright test --config tools/verify/playwright.config.ts --reporter=line multiplayer)'
```

## Doctor

The launch command runs it before driving — it answers "is this instance worth
driving?" without changing anything.

It loads `/rts/?seed=77&verify=1&ai=off&fog=off` in headless Chromium, waits for the match to load,
and prints JSON: `{"ok":true,"zoom":1,"units":8,"buildings":2,"clock":"00:00","tick":0}`.
The match clock starts only when loading is done, so `clock` reads `00:00`.
Non-zero exit or `"ok":false` means: wrong server, stale build, or a runtime
error on the page — fix that first. `units: 8, buildings: 2` is the expected
opening: a Command Center, a Scout Drone and 3 Ghostrunners for each side.

## Drive

Harness: Playwright specs in `tools/verify/specs/` against the shared helpers in
`tools/verify/helpers.ts`, run by the launch command above.

Write one-off feature drives as a new spec file there (they double as
regression proofs and are cheap to keep). The helpers encode everything that
broke the first time — use them instead of raw Playwright calls:

- `openGame(page, seed?, { render?, titanium?, stockpile?, army?, ai?, fog? })` — opens `/rts/?seed=N&verify=1`,
  which skips the main menu, and
  waits until the match has loaded and its clock runs. Before that, raycast
  picking silently misses buildings. It opens the light
  render mode unless the spec passes `{ render: "full" }`; see "Render modes"
  below. The game honours the rest only with `verify=1`. `titanium: N` starts
  every Titanium Deposit at N instead of 5,000 or more, so a Scout can mine one
  out. `stockpile: N` starts the player with N Titanium instead of 250; pass it
  when a spec trains or builds more than that buys. `army: N` gives both sides
  N more Ghostrunners from the start, for a battle. The enemy only stands there
  unless the spec passes `ai: true`; then its first wave arrives after about
  four minutes and an idle player loses soon after. The whole map is in view
  unless the spec passes `fog: true`, which players always have; then the
  snapshot too holds only what the player knows.
  A match goes on after `page.reload()`, or another visit with its `seed`, and a new one asks
  before it replaces it (`getByRole("dialog", { name: "Start a new match?" })`). `openGame` drops
  whatever match was left, so it always starts one.
- `snapshot(page)` / `waitForSnapshot(page, predicate, timeout?)` — read-only
  match state from the `?verify=1` hook (a killed unit is gone from it): `tick`, `outcome`, `units[]`
  (`id, kind, ownerId, x, z, health, order, moving, attacking, cargoTitanium,
  harvest, miningLaser, buildingWork, attackMoveTarget, destination, queuedOrders`),
  `buildings[]` (`id, kind, ownerId, lifecycle, constructionProgress, health,
  productionQueue, rallyPoint` — with a `depositId` when it is on ore — and
  `remembered` for an enemy building out of sight),
  `titaniumDeposits[]` (`id, x, z, radius, amount, shown` — `shown` is the
  model drawn, `"full"` or `"depleted"`),
  `selected.unitIds/buildingIds`. Poll, never sleep.
- `clickEntity(page, id)` — selects an entity by left-clicking its projected
  position through the real canvas raycast path. Click height varies per model,
  so it retries low→tall and confirms via `selected`. 
- `dragSelectUnits(page, ids)` — box-selects units in **screen space**. The
  camera's screen-right axis is a world diagonal; a world-aligned rectangle
  projects to a zero-width line and selects nothing.
- `clickWorld(page, x, z, { y?, button? })` — ground clicks (right button =
  move/attack order, or the rally point of a selected Command Center; left =
  place the building or give the armed order). `y` is height above
  terrain; the default projects onto terrain elevation, not y=0.
- `screenPoint(page, x, z, y?)` — raw projection for custom gestures.
- `window.__dune77.view(x, z, zoom?)` in `page.evaluate` — centres the camera
  on a ground point for a screenshot; zoom 1 is the default view, 3 the closest.
- `openMatchPage(page, "settings" | "help")` — opens that page over a match, which
  pauses it; `Escape` or `#close-page` closes it.
- `zoomLevel(page)` — 1 as a match opens.
- `minimapPoint(page, x, z)` — page pixels of a world point on `#minimap`,
  from the minimap's own mapping and the map's real size. Click it with
  `page.mouse`: a right click orders the selection there, a left click gives the
  armed order or else moves the view. Never recompute the mapping yourself.

HUD interaction uses plain `page.click` with the stable handles from
`rts/index.html`: buttons `[data-action="move|stop|attack|attack-ground|build"]`,
`[data-build-kind="turret|command-center"]`,
`[data-train-kind="scout-drone|ghostrunner|hornet|behemoth"]`,
`[data-set-rally]`, `[data-cancel]` (shown while an order waits for a target),
`[data-deselect]` and `#box-select` (touch only), `#open-menu` and in it
`[data-item="resume|restart|new-map|help|settings|leave"]`, `#sound-volume`, `#scroll-speed`;
readouts `#unit-roster`, `#unit-activity` (what it does), `#unit-status` (the armed order, or why one was refused), `#production-queue`, `#titanium-count`,
`#match-outcome-title`, `#match-stats`. After a match: `#play-again`, `#play-new`,
`#rematch`, `#leave-result`, `#view-board`, `#view-result`. The main menu: `#modes [value=last|ai|online]` (`last` while a match is saved),
`#play`, `#create-match`, `#code-input`, `#join-match`, and in the lobby `#match-code`,
`#start-match`, `#cancel-room`. A question before something is lost is a
`getByRole("dialog", { name })` with two buttons. `[data-mute]` and `[data-fullscreen]` exist
once in the menu and once over a match, so scope them to `#menu` or `#match-page`.
`data-screen` on the root says which of `menu`, `loading` and `match` shows.

The `?verify=1` hook (`window.__dune77.inspect/project` in `src/main.ts`) is
read-only diagnostics and inert without the URL param — keep it that way; never
drive gameplay through it. Orders go through real pointer/keyboard input, state
assertions go through `inspect()`.

Keyboard shortcuts on `page.keyboard`: `A` attack (on the ground: attack-move), `G` shell the ground with Behemoths, `B` build, `M` move, `S`
stop; `Z` `X` `C` `V` train a Scout Drone, Ghostrunner, Hornet, Behemoth with a
Command Center selected; `Control+Digit1` sets a control group, `1` recalls it,
twice centres on it; arrows, middle drag and a mouse resting within 32 px of the edge of
the map view pan; `P` opens and closes the menu, `?` How to play; `N` mutes; `F` toggles full screen. `Escape` cancels the armed
order, else closes a panel, else deselects, else opens the menu. `R` restarts at once
after the match is resolved; during a match it asks first.

`page.mouse.wheel` always reports whole notches, so the game takes it for a mouse
and zooms toward the cursor. A trackpad's two-finger pan needs a dispatched
`WheelEvent`, as in `specs/controls.spec.ts`.

For touch, set `hasTouch` and `isMobile` and drive multi-finger gestures through
CDP as `specs/touch.spec.ts` does.

## Render modes

Boat has no GPU, so Chromium draws the game in software (AGENTS.md, Visual
testing). Each spec picks one of two modes through `openGame`.

- **Light** (`openGame`'s default, URL `&render=light`): no shadows, rocks,
  vegetation or antialiasing. About 13 frames per second at 1280 × 720 instead
  of 2 to 3. A "Light render" tag in the bottom right corner shows the mode in every
  full-page screenshot. The game honours the flag only together with
  `verify=1`, so players never get it.
- **Full** (`openGame(page, seed, { render: "full" })`): what players see, at
  2 to 3 frames per second on Boat.

A spec passes `{ render: "full" }` when an assertion or a capture depends on
how the 3D world looks: shadows, shadow shaders, rocks, vegetation or edge
smoothing, as in `building-models` and `construction`. The DOM HUD, the
minimap, units and buildings are the same in both modes, and picking is too:
clicks hit unit cylinders, building models and the terrain, which light mode
keeps.

Look-only checks belong in the preview captures, which always render at full
quality and never read the flag.

## Evidence

Proofs go to `art/workbench/verify/<feature>/` (gitignored, survives cleanup —
never delete it during teardown). Standards:

- Exercise the real user path: pointer events on the canvas and clicks on HUD
  buttons. `inspect()` is for *asserting state*, not for issuing orders.
- Capture the action **and** the result: e.g. the roster/queue screenshot right
  after the order plus the screenshot after arrival/spawn, plus the
  `inspect()` values that prove it (position delta, unit count, queue contents).
- Verify side effects in state, not just pixels: a "move" proof shows
  `moving: false` with `x,z` within tolerance of the destination; a "train"
  proof shows the new unit in `units[]` with `ownerId: "local-player"`.
- Prefer assertions over screenshots for numbers; screenshots prove layout and
  rendering, snapshots prove behavior. Include both for UI features.

## Cleanup

- The dev server stops with its `box` command. Run `box stop` after a burst of
  checks.
- Delete `test-results/` if a failed run created it.
- Keep `art/workbench/verify/` — evidence survives teardown. Keep spec files:
  they are regression proofs, not scratch.

## Other surfaces (reuse, do not duplicate)

- **Simulation logic** (combat math, production, construction, victory): headless
  and fast — `bun run test:unit` (`bun test tests/*.test.ts`, ~50 s). Prefer this
  for rule changes; it drives `UnitSystem` directly without a browser.
- **Terrain/building/unit visuals**: `bun run preview:capture` (or `:terrain`,
  `:buildings`, `:units`) renders production assets via
  `tools/preview/` and writes to `art/workbench/renders/previews/`. It needs a
  dev server on port 5173 in the same `box` command; the Playwright specs poll
  `window.__previewReady`.
- **Determinism**: the map, encounter, and simulation are seed-deterministic.
  Use seed 77 to match unit-test expectations; use other seeds only when
  testing map variety itself.

## Gotchas

- Full-render specs are slow on Boat (see "Render modes"), so the verify
  config allows 5 minutes per spec. Give `page.screenshot` a longer timeout
  than Playwright's 30 s default in those.
- Clicking before models load selects nothing and reports no error — always go
  through `openGame` (waits `networkidle`).
- A drag box in world coordinates selects nothing (screen axes are world
  diagonals) — use `dragSelectUnits`.
- The simulation runs in real time inside a Web Worker; there is no time-scale
  control. Training times: Scout Drone 8 s, Ghostrunner 12 s, Hornet 20 s,
  Behemoth 35 s (`TRAINING_SECONDS` in `src/sim/production.ts`). With `ai` off,
  the three starting Ghostrunners alone destroy the enemy Command Center in one
  to three minutes. Budget waits accordingly (`waitForSnapshot` timeouts).
- A train or build button the player cannot use has `aria-disabled="true"`, and
  `page.click` waits until that clears. Use the hotkey to see the message it gives.
- A pointer parked near the edge of the page pans the view. Park it on the top
  bar: `page.mouse.move(640, 40)`.
- Match resolution is terminal: after victory/defeat the input system ignores
  orders until `R` restarts the match.
- `play` in `src/main.ts` rewrites the URL to `?seed=N`, or `?room=CODE` in an online match, and keeps every other
  param, so a reload stays in verify mode.
