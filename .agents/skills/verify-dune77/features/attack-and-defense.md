# Attack and defense

Combat: units and Turrets deal damage to hostile entities. The user orders
attacks on targets or ground, and Turrets fire at anything hostile in range. Health drops, units die, buildings collapse — and victory hinges on the
enemy Command Center.

## Sub-features

- `attack-target` the Attack button / `A` orders selected units to attack a
  clicked enemy entity.
- `attack-ground` the Attack ground button orders fire at a ground point.
- `attack-right-click` right-clicking an enemy entity with combat units
  selected attacks it.
- `turret-defense` Turrets fire at hostile units entering their range.
- `damage-death` entities lose health when attacked and die at zero.
- `enemy-ai` the computer opponent builds an army and attacks in waves.

## How to get to it (user POV)

- Select combat units, press `A` (or click `Attack`), then click an enemy.
- Select units, click `Attack ground`, then click a ground point.
- Right-click an enemy entity with combat units selected.
- Build a Turret; it fires on its own at enemies that come near.

## Driving it with the tools/verify Playwright harness

Preconditions:

- Doctor reports `{"ok":true,"units":8,"buildings":2}` on seed 77.
- Enemy entities: `enemy-command-center`, `enemy-scout-drone-1`,
  `enemy-ghostrunner-1..3`, about 130 m from the player's base.
- A friendly Ghostrunner selected via `clickEntity` / `dragSelectUnits`.

- **Enemy AI.** Open with `{ ai: true }` and wait: its Scouts mine, its army
  grows, and an idle player's Command Center falls after about four minutes.
  Proven in `specs/skirmish.spec.ts`. Turrets of both sides are covered by
  `tests/unitSimulation.test.ts` and `tests/skirmish.test.ts`.
- **Attack order.** Select the three Ghostrunners, press `page.keyboard.press("A")`
  or `page.click('[data-action="attack"]')`, then
  `clickEntity`-style click on `enemy-ghostrunner-1`'s projected position —
  wait for the selected units to report `attacking: true` /
  `attackTargetId: "enemy-ghostrunner-1"` and the target's `health` to fall.
- **Attack ground.** Select a Behemoth (open with `stockpile: 1_000` and train one, 35 s), click
  `[data-action="attack-ground"]`, then
  `clickWorld(page, enemyCC.x, enemyCC.z, { button: "left" })` — wait for `enemy-command-center.health` to drop.
- **Right-click attack.** Select combat units and
  `await clickWorld(page, enemy.x, enemy.z, { y: 2, button: "right" })` on an
  enemy unit's position — units engage without arming a target mode.
- **Death proof.** A killed unit stays in `inspect().units` with `health: 0`
  while it falls or burns out and leaves a wreck; a destroyed building leaves
  `.buildings` while it collapses into a ruin. `specs/death-effects.spec.ts`
  drives the first unit death of the opening fight and checks that no shader
  compiled for it. The look of every death is in the preview scene that
  `docs/death_effects.md` lists.

## Gotchas

- `Attack ground` uses a left-click to confirm (targeting mode), while plain
  right-click is move/attack — mixing these up issues a move instead.
- Health changes lag the order by attack-interval ticks (~1 s); poll with
  `waitForSnapshot`, don't assert immediately after the click.
- Match resolution is terminal — after victory/defeat no orders are accepted
  (see [match-outcome-restart](./match-outcome-restart.md)).
