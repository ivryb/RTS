# Dune77 Hex

An experimental turn-based 1v1 on a hex board, fought with squads, in Dune77's world. It runs beside the RTS at `/apps/hex/` and shares its models, textures and portraits.

`?seed=77&mode=ai` picks the map and the opponent (`ai` or `hotseat`). Click to select, move, attack and mine; drag, WASD or the arrow keys pan; the wheel zooms, all the way out to the whole board. `Tab` goes to the next ready unit, `1` to `5` press the card's buttons, `Space` or `Enter` ends the turn or skips the opponent's playback, `Esc` steps back.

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
| `src/match.ts` | One match: pointer and keys to actions, session updates to animation | all of them |

All tuning lives in `src/dune77/pieces.ts` (units, buildings, economy) and `src/dune77/terrain.ts`.

## Squads

A hex holds one building or one squad: 1 to 6 units of one kind, never a mix. Attack, HP, energy and mining all multiply by the number of units. A squad's HP is one pool, so each time damage empties a unit's worth, a unit falls and the squad hits less hard.

- **Growing:** a Command Center trains a unit onto open ground beside it or into a squad of its kind there. A squad that moves onto another of its kind merges with it; past 6, the target fills up and the rest stay behind.
- **Blocking:** nothing passes through an occupied hex, friend or enemy, on the ground or in the air. Ghostrunners attack the next hex only, and the survivors of the target strike back; Hornets, Behemoths and Turrets fire over whoever stands between.
- **Holding** without having moved mends the wounded unit, but brings none back.

`src/hex-render/formations.ts` places the figures of a squad; `src/dune77/view/figures.ts` has their proportions. The board shows only the selected hex, where it can go, and offers such as building sites. Whose squad it is, its size and its health are on its badge alone.

## Playing over a network

`Match` and everything below it know a match only as a `TurnSession`. A server runs `hexSkirmish` (`create`, `apply`, `seatToMove`), which is pure and has no browser code, and broadcasts each result as a `TurnUpdate`. A remote session then implements the same interface: `seats` is the one seat this client plays, `dispatch` sends the action and resolves with the server's answer, and `subscribe` delivers updates in `snapshot.version` order. Only `createLocalSession` in `src/match.ts` is replaced.

A snapshot is the full state, 14 kB of JSON at the start of a match, most of it the map. There is no hidden information, so both players may receive the same one.

## Checks

```sh
box 'bun run test:hex'
box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex'         # opening, fight, whole board, training
box 'bun run dev >/tmp/vite-hex.log 2>&1 & sleep 5; bun run preview:capture:hex states'  # the rest of the interface
box pull art/workbench/renders/hex-track3/
```

Both captures fail on console errors and on clicks that do not do what they should. Run them one after the other: Boat draws in software, and two pages at once starve each other.
