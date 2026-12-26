# Match outcome and restart

The match ends when a side's final Command Center is destroyed: a banner over the
final board announces Victory, Defeat, or (simultaneous loss) Draw with the match time,
Titanium mined, units trained and lost, and enemy units destroyed, and input
freezes until the user restarts. Restart (`R`, `Play again`, or `New map`) rebuilds the
encounter cleanly.

## Sub-features

- `outcome-victory` destroying the enemy Command Center shows the Victory
  banner.
- `outcome-defeat` losing the player Command Center shows Defeat.
- `outcome-stats` the banner lists the numbers of the player's match.
- `pause` any panel over a match against the AI stops it: the menu (`P`, its button),
  Settings, How to play, a question. Closing the panel goes on.
- `outcome-board` `Look at the board` puts the banner aside, `Back to result` returns it.
- `outcome-input-lock` after resolution, orders are ignored.
- `restart-key` `R` restarts the same seed with a fresh match.
- `restart-button` the banner button restarts too.
- `new-map` in the menu and on the banner generates a random new seed and match.
- `outcome-draw` simultaneous CC destruction shows Draw (practically only
  reachable in simulation tests).

## How to get to it (user POV)

- Play the objective: train, build, siege the enemy Command Center → Victory.
- Lose your Command Center to enemy fire → Defeat.
- Press `R` anytime (it asks first in the middle of a match), click `Play again`
  or `New map` in the banner, or choose either in the menu.
- Press `P` or click the menu button in the top left corner.

## Driving it with the tools/verify Playwright harness

Preconditions:

- Doctor reports the match healthy on seed 77.
- Victory, defeat, the numbers and pause are proven in
  `tools/verify/specs/skirmish.spec.ts`. With the AI off, victory takes one to
  three minutes; defeat against the AI about four.

- **Restart key.** Make a few moves, note `inspect().tick` and unit positions,
  then `page.keyboard.press("KeyR")` — wait for `inspect().tick` to reset low
  and `ghostrunner-1..3` back at their spawn positions with `health` full.
  `#match-outcome` stays hidden.
- **Restart mid-fight.** Damage the enemy CC a little (see
  [attack-and-defense](./attack-and-defense.md)), restart, then confirm
  `enemy-command-center.health` is back to max and the match is unresolved.
- **Victory.** With the AI off, select the three starting Ghostrunners and
  right-click the enemy CC, then wait for
  `inspect().outcome === "victory"` and `#match-outcome-title` reading
  `Victory`. Screenshot the banner.
- **Input lock.** With the banner visible, attempt a move order —
  `selected.unitIds` stays empty and units never report `moving: true`.
- **Restart button.** `page.click("#play-again")` — the banner hides, tick
  resets, full health everywhere.
- **New map.** `page.click("#play-new")` — `?seed=` in the URL changes and the
  encounter respawns for that seed. The menu's `[data-item="new-map"]` asks first.
- **Defeat.** Open with `{ ai: true }`, do nothing, and wait up to six minutes
  for `inspect().outcome === "defeat"`.
- **Draw.** Covered headless by `tests/unitSimulation.test.ts`.

## Gotchas

- `R` is handled globally, and after the result it restarts without asking.
- After resolution the input system ignores orders but the animation loop keeps
  running; `inspect()` keeps ticking — assert on `outcome`, not on tick freeze.
- `#match-outcome` uses `aria-live="assertive"`; the title element
  `#match-outcome-title` is the stable handle for the result text.
