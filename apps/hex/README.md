# Dune77 Hex

An experimental turn-based 1v1 on a hex board, fought with squads, in Dune77's world. `hex/index.html` serves it at `/hex/`, beside the RTS, and it shares its models, textures and portraits.

`?seed=77&mode=ai` picks the map and the opponent (`ai` or `hotseat`); `?room=CODE` joins a match [online](#online). Click to select, move, attack and mine; drag, WASD or the arrow keys pan; the wheel zooms, all the way out to the whole board. `Tab` goes to the next ready unit, `1` to `5` press the card's buttons, `Space` or `Enter` ends the turn or skips the opponent's playback, `Esc` steps back.

## Map

331 hexes, in 17 rows, the same for both sides after half a turn. `src/dune77/map.ts` lays a fixed plan and varies it by seed: a home base in opposite corners, an expansion 6 or 7 hexes up the same edge with its own deposit and vent, and three lanes across, split by mesa ranges with a plateau pass in each. In all, 10 Titanium Deposits and 8 solar vents, 6 and 4 of them contested. The tests hold every seed to this.

## Layout

| Folder | Holds | May import |
| --- | --- | --- |
| `src/hex-core/` | Hex maths, pathfinding, sight, seeded random, the `TurnGameDefinition` contract, `TurnSession` | nothing |
| `src/hex-render/` | Board mesh and material, tactical overlay, camera, tweens, combat effects | `hex-core`, Three.js |
| `src/dune77/` | Rules, map generator, AI | `hex-core` |
| `src/dune77/view/` | Models, scenery, and playing events on the board | the above, `src/modelAssets.ts` |
| `src/ui/` | HUD and piece labels | `dune77` |
| `src/online/` | Online matches: protocol, session, lobby | `dune77`, `ui`, `@dune77/multiplayer` |
| `src/match.ts` | One match: pointer and keys to actions, session updates to animation | all of them |

All tuning lives in `src/dune77/pieces.ts` (units, buildings, economy) and `src/dune77/terrain.ts`.

## Squads

A hex holds one building or one squad: 1 to 6 units of one kind, never a mix. Attack, HP, energy and mining all multiply by the number of units. A squad's HP is one pool, so each time damage empties a unit's worth, a unit falls and the squad hits less hard.

- **Growing:** a Command Center trains a unit onto open ground beside it or into a squad of its kind there. A squad that moves onto another of its kind merges with it; past 6, the target fills up and the rest stay behind.
- **Blocking:** nothing passes through an occupied hex, friend or enemy, on the ground or in the air. Ghostrunners attack the next hex only, and the survivors of the target strike back; Hornets, Behemoths and Turrets fire over whoever stands between.
- **Holding** without having moved mends the wounded unit, but brings none back.

`src/hex-render/formations.ts` places the figures of a squad; `src/dune77/view/figures.ts` has their proportions. The board shows only the selected hex, where it can go, and offers such as building sites. Whose squad it is, its size and its health are on its badge alone.

## The opponent's turn

One press of End turn plays the opponent's whole turn. The camera goes only to attacks; other actions play if they are in view and take no time if they are not, and they speed up when many are waiting. One more press jumps to the player's turn. A turn can only be ended after a second without presses, so extra ones never end the next. Until that turn ends, red hexes and the empty card show what the opponent's turn cost (`src/dune77/toll.ts`).

## Online

`src/match.ts` and everything below it know a match only as a `TurnSession`. `LocalTurnSession` runs the rules in the page; `src/online/session.ts` stands in for a match that `server/hex.ts` runs in a room of [`@dune77/multiplayer`](../../docs/architecture.md#multiplayer), with the same rules.

- `src/online/protocol.ts` is what both sides share. Its view is the whole state but the map, which each client generates from the seed, plus the events of the last action to play back. Nothing is hidden, so both players receive the same.
- `src/online/lobby.ts` owns the lobby and what the interface shows of the room. The room outlasts its matches, for rematches.

`?room=CODE` opens a room, also after a reload in the middle of a match. A match starts as soon as both players are there, and chance decides who moves first. Turns have no time limit. A player who is disconnected for ten minutes in all forfeits; matches survive a deploy. After missed actions the board jumps to the present instead of playing them.

Bump `HEX_VERSION` with any change to the map generator or to the state: older pages are then told to reload.

## Checks

```sh
box 'bun run test:hex'
box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex'         # opening, fight, whole board, training
box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex states'  # the rest of the interface
box pull art/workbench/renders/hex-track3/
```

`tools/verify/specs/hex-enemy-turn.spec.ts` covers ending turns and skipping the opponent's. `tools/verify/specs/hex-multiplayer.spec.ts` plays an online match between two browsers; the `verify-dune77` skill has the command.

Both captures fail on console errors and on clicks that do not do what they should. Run them one after the other: Boat draws in software, and two pages at once starve each other.
