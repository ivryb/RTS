# Dune77 Hex

An experimental turn-based 1v1 on a hex board, fought with squads, in Dune77's world. `hex/index.html` serves it at `/hex/`, beside the RTS, and it shares its models and textures. Its interface is built from [`@dune77/game-ui`](../../packages/game-ui/README.md).

The page opens on its menu, and every match from there gets a new map. `?seed=77&mode=ai` goes straight to a map and an opponent (`ai` or `hotseat`), which is also what the address says during a match; `?room=CODE` joins a match [online](#online).

`src/localMatch.ts` saves the state of a match on this device after every order, one match at a time and until someone has won. Reloading the page goes on with it, a new visit offers it as Last match, and starting another asks first. An online match leaves it alone.

Click to select, move, attack and mine; drag, WASD or the arrow keys pan; the wheel or two fingers zoom, all the way out to the whole board. `N` goes to the next ready unit, `1` to `5` press the strip's buttons, `Space` or `Enter` ends the turn or skips the opponent's playback, `Esc` steps back and then opens the menu. `Tab` walks the buttons as on any page. A finger's first tap on an enemy only shows the forecast; the Attack button strikes.

## Map

331 hexes, in 17 rows, the same for both sides after half a turn. `src/dune77/map.ts` lays a fixed plan and varies it by seed: a home base in opposite corners, an expansion 6 or 7 hexes up the same edge with its own deposit and vent, and three lanes across, split by mesa ranges with a plateau pass in each. In all, 10 Titanium Deposits and 8 solar vents, 6 and 4 of them contested. The tests hold every seed to this.

## Layout

| Folder | Holds | May import |
| --- | --- | --- |
| `src/hex-core/` | Hex maths, pathfinding, sight, seeded random, the `TurnGameDefinition` contract, `TurnSession` | nothing |
| `src/hex-render/` | Board mesh and material, tactical overlay, camera, tweens, combat effects | `hex-core`, Three.js |
| `src/dune77/` | Rules, map generator, AI | `hex-core` |
| `src/dune77/view/` | Models, scenery, and playing events on the board | the above, `src/modelAssets.ts` |
| `src/ui/` | Menu, loading screen, HUD, piece labels, tips | `dune77`, `@dune77/game-ui` |
| `src/online/` | Online matches: protocol, session, lobby | `dune77`, `ui`, `@dune77/multiplayer` |
| `src/localMatch.ts` | A match this browser runs itself, and keeping the unfinished one | `dune77`, `hex-core`, `@dune77/game-ui` |
| `src/match.ts` | One match: pointer and keys to actions, session updates to animation | all of them |
| `src/main.ts` | The way from the menu through loading into a match and back | all of them |

All tuning lives in `src/dune77/pieces.ts` (units, buildings, economy) and `src/dune77/terrain.ts`.

## Squads

A hex holds one building or one squad: 1 to 6 units of one kind, never a mix. Attack, HP, energy and mining all multiply by the number of units. A squad's HP is one pool, so each time damage empties a unit's worth, a unit falls and the squad hits less hard.

- **Growing:** a Command Center trains a unit onto open ground beside it or into a squad of its kind there. A squad that moves onto another of its kind merges with it; past 6, the target fills up and the rest stay behind.
- **Blocking:** nothing passes through an occupied hex, friend or enemy, on the ground or in the air. Ghostrunners attack the next hex only, and the survivors of the target strike back; Hornets, Behemoths and Turrets fire over whoever stands between.
- **Holding** without having moved mends the wounded unit, but brings none back.

`src/hex-render/formations.ts` places the figures of a squad; `src/dune77/view/figures.ts` has their proportions. The board shows only the selected hex, where it can go, and offers such as building sites. Whose squad it is, its size and its health are on its badge alone.

## The opponent's turn

One press of End turn plays the opponent's whole turn. The camera goes only to attacks; other actions play if they are in view and take no time if they are not, and they speed up when many are waiting. One more press jumps to the player's turn. A turn can only be ended after a second without presses, so extra ones never end the next. Until the player's first order, up to three lines name what mattered most in it, red hexes and the badges show what it cost, and a line leads the view there (`src/dune77/recap.ts`).

Two players at one screen pass the device between turns: a band covers the board until the next one presses Start turn.

## Online

`src/match.ts` and everything below it know a match only as a `TurnSession`. `LocalTurnSession` runs the rules in the page; `src/online/session.ts` stands in for a match that `server/hex.ts` runs in a room of [`@dune77/multiplayer`](../../docs/architecture.md#multiplayer), with the same rules.

- `src/online/protocol.ts` is what both sides share. Its view is the whole state but the map, which each client generates from the seed, plus the events of the last action to play back. Nothing is hidden, so both players receive the same.
- `src/online/lobby.ts` owns the lobby and what the interface shows of the room. The room outlasts its matches, for rematches.

`?room=CODE` opens a room, also after a reload in the middle of a match. Whoever opens an invite link joins with the name they last used, without being asked anything. A match starts as soon as both players are there, and chance decides who moves first. Turns have no time limit. A player who is disconnected for ten minutes in all forfeits; matches survive a deploy. After missed actions the board jumps to the present instead of playing them.

Bump `HEX_VERSION` with any change to the map generator or to the state: older pages are then told to reload, and matches saved in a browser are dropped.

## Checks

```sh
box 'bun run test:hex'
box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex'         # opening, fight, whole board, training
box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex states'  # the rest of the interface
box pull art/workbench/renders/hex-track3/
```

`tools/verify/specs/hex-menu.spec.ts` covers the menu, replacing a match, the keys, the tips and attacking by touch; `hex-enemy-turn.spec.ts` ending turns, skipping the opponent's and passing the device; `saved-match.spec.ts` the saved match of both games. `tools/verify/specs/hex-multiplayer.spec.ts` plays an online match between two browsers; the `verify-dune77` skill has the command.

Both captures fail on console errors and on clicks that do not do what they should. Run them one after the other: Boat draws in software, and two pages at once starve each other.
