# Dune77 verification map

This directory is the maintained source for verifying the user-facing behavior
of the live Dune77 game. Read the index before driving, then use the matching
feature file as the recipe. The harness and launch/doctor/cleanup instructions
live in [`../SKILL.md`](../SKILL.md).

## Baseline preconditions

- The launch command in SKILL.md started the dev server on Boat, and its doctor
  reported `{"ok":true,"units":8,"buildings":2}` — the seed-77 opening.
- Every recipe opens its own fresh page via `openGame(page, 77)`; matches do
  not share state between pages, but two specs against one server run
  sequentially (`workers: 1`).
- Never drive through `window.__dune77` — it is read-only observation. Orders
  go through canvas pointer input and HUD buttons only.

## Driving conventions

- Select entities with `clickEntity` / `dragSelectUnits`; click ground with
  `clickWorld`; wait for state with `waitForSnapshot` — never fixed sleeps.
- HUD actions use `page.click` on the stable `[data-*]` handles listed in
  SKILL.md Drive; the unit panel is `hidden` until something is selected.
- Assert behavior through `inspect()` snapshots; use screenshots for layout and
  rendering. Capture both when a feature has visible UI.
- The enemy stands idle unless the spec opens with `{ ai: true }`; its units still
  fire back when attacked. With the AI on, it attacks from about four minutes in.

## Proof and skip reporting

- Record what was driven, the seed, and the observed end state with every
  artifact set under `art/workbench/verify/<feature>/`.
- A proof that drives only one entry point covers only that entry point; check
  the feature file's `How to get to it` list and report the rest as unverified
  rather than claiming coverage.
- Report an unreachable path with the attempted action and the failing
  observation instead of skipping silently.

## Features

- [Select and move](./select-and-move.md) — click/drag/keyboard selection, move
  and stop orders, destination marker.
- [Train units](./train-units.md) — Command Center selection, training queue,
  spawn and rally behavior.
- [Mine Titanium](./mine-titanium.md) — gather orders, the mining laser,
  hauling, delivery and a mined-out deposit.
- [Build buildings](./build-buildings.md) — Scout Drone construction, placement
  preview, accept/cancel, construction progress.
- [Attack and defense](./attack-and-defense.md) — attack orders, turret range
  behavior, guard modes, damage and death.
- [Match outcome and restart](./match-outcome-restart.md) — victory/defeat/draw
  presentation with the match numbers, pause, and the restart loop.
