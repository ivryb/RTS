# Dune77

Dune77 is a browser-based RTS set in a sun-scorched cyberpunk wasteland. The current build is a 1v1 skirmish against a computer opponent: mine Titanium with Scouts, spend it on units, Turrets and new Command Centers, and destroy the enemy Command Center before its attack waves destroy yours.

The game is still early. Combat, the Titanium economy, fog of war and the opponent work, and one-against-one multiplayer works through invite links; Energy and difficulty levels remain future work. See [`draft.md`](draft.md) for the game design and [`BACKLOG.md`](BACKLOG.md) for deferred features.

The main game uses the approved New terrain: oxide mountains, sheltered groves and walkable grass. The [terrain hub](prototypes/terrain-playground/README.md) retains Old/New comparisons using the same production generation and rendering.

Play at https://games.ivryb.com, whose front page lists our games: Dune77 at [`/rts/`](https://games.ivryb.com/rts/), and the turn-based [Dune77 Hex](apps/hex/README.md) at [`/hex/`](https://games.ivryb.com/hex/). Every push to `main` deploys there through GitHub Actions within about a minute. The old address, https://dune77.ivrybn.workers.dev, serves the same build.

The internal tools deploy with the games, at the same paths as on the dev server: the [terrain hub](https://games.ivryb.com/prototypes/terrain-playground/), the [building showcase](https://games.ivryb.com/prototypes/procedural-buildings/), the [preview scenes](https://games.ivryb.com/tools/preview/) and the [UI review workbench](https://games.ivryb.com/tools/ui-review/). A new tool page needs an entry in `vite.config.ts` to deploy.

## Run it locally

Requirements:

- Node.js 22 or newer
- Bun 1.4.2 or newer

```sh
bun install
bun run dev
```

Open the URL printed by Vite, normally `http://localhost:5173`. It shows the games catalog; the RTS is at `/rts/`, where `?seed=77` skips the menu and starts that map.

No environment variables are required to run the games. Add `?dev=1` to the RTS's URL for the terrain texture controls in Settings.

## Controls

With a mouse or trackpad:

| Input | What it does |
| --- | --- |
| Click, drag | Select, box-select. Hold Shift to add to the selection. |
| Double-click a unit | Select every friendly unit of its kind in view. |
| Right-click | Move, attack, mine ore with Scouts or join a construction site. With a Command Center selected, set its rally point; on ore, new Scouts start mining it on their own. On the minimap it moves, mines and sets the rally point. |
| `A`, then the ground | Advance there and fight every enemy on the way. On the minimap too. |
| `A`, then an enemy | Attack that enemy only. |
| Shift with any order | Do it after the orders before it. Hold Shift to give several in a row, or to place several buildings; a dashed line shows the plan. Not for the rally point. In Firefox, Shift with a right-click opens the browser's own menu, so arm the order first (`M`, `A`) and click. |
| `M` `S` `B` | Move, Stop, Build (then `T` Turret or `C` Command Center). |
| `G`, then the ground | Shell that spot with Behemoths. |
| `Z` `X` `C` `V` | With a Command Center selected, train a Scout Drone, Ghostrunner, Hornet or Behemoth. |
| `Ctrl`+`1`–`9`, `1`–`9` | Set a control group, select it. Press the number twice to centre the camera on it. |
| Arrow keys, screen edge, middle drag | Pan. **Settings → Scroll speed** sets how fast the arrow keys and the edge go. |
| Wheel | Zoom toward the cursor. |
| Trackpad | Two fingers pan, a pinch zooms. **Settings → Wheel and trackpad** overrides the choice if a mouse is mistaken for a trackpad. |
| `Esc` | Cancel the order, close a panel, deselect, or open the menu. |
| `P`, `?` | The menu, How to play. Against the AI, any open panel pauses the match. |
| `N` | Mute and unmute; the volume is in Settings. |
| `R` | Restart. In the middle of a match it asks first. |
| Reload, or leave and come back | The match against the AI goes on where it was. The menu offers it as **Last match**. |
| `F` | Enter and leave full screen, like the button in the main menu and beside Settings. |

Edge scrolling works best in full screen, where the mouse cannot leave the game. In a window the view scrolls near each edge, and once the mouse slips out through the left, right or bottom edge it glides to a stop within a second; through the top, where the browser's toolbar is, it stops at once.

In full screen `Esc` still cancels orders, and holding it leaves full screen. That needs Chrome, Edge, Safari 26.4 or Firefox 151, or newer; in older versions of Safari and Firefox a single press leaves full screen, so cancel with the **Cancel** button there. iPhones have no full screen for web pages, so the button is not shown. On screens without a mouse or trackpad the two scrolling settings are hidden too.

On a tablet or phone, tap to select. With units selected, tap the ground to move, an enemy to attack, a Titanium Deposit to mine, or an unfinished building to resume it. One finger drags the map and two fingers pan and zoom; **Box select** makes one finger draw a selection box instead. After Build, Move, Attack or Set rally point, touch the map to aim and lift to confirm; Attack on the ground advances and fights on the way. An armed order also takes a tap on the minimap.

Select the starting Scout and right-click a Titanium Deposit to begin harvesting; the minimap marks every deposit with a triangle. Loaded Scouts automatically deliver to the nearest reachable completed friendly Command Center. Build another Command Center near fresh ore to shorten later trips. The Titanium counter in the top bar is what you can spend.

Both sides start with one Command Center, one Scout, three Ghostrunners and 250 Titanium. Every unit and building shows its price; pressing one you cannot pay for yet says how much is missing. A unit is paid for when it is queued, and cancelling it refunds all of it. A building is paid for when it is placed. The enemy plays by the same rules and prices: it mines, trains, builds Turrets and expands, and its first small wave sets out after three and a half minutes, with larger ones to follow.

## Checks

```sh
bun run test
bun run build
```

The visual checks reuse a running `bun run dev` server:

```sh
bun run preview:capture
bun run preview:capture:terrain-hub
```

Generated screenshots go to the ignored `art/workbench/renders/previews/` directory.

For interactive material and shape reviews, open the [procedural building showcase](prototypes/procedural-buildings/README.md) at `/prototypes/procedural-buildings/`. It shows the production command center and turret together, with optional archived Meshy comparisons.

## Repository map

```text
index.html    The games catalog at `/`; `rts/` and `hex/` hold the pages of the games
src/          The RTS: production browser and deterministic simulation code
apps/         The games catalog and Dune77 Hex
packages/     The multiplayer engine, and the look of the games' interfaces
server/       The Cloudflare Worker with the multiplayer rooms
tests/        Simulation and presentation tests
assets/       Runtime assets and their current editable sources
art/          Current 2D concepts used as visual references
tools/        Maintained preview and asset-processing utilities
prototypes/   Isolated experiments that are not part of the game runtime
docs/         Architecture, terrain, and asset documentation
```

Production code never imports from `prototypes/`. A prototype may import production modules when it is evaluating them.

Start with [`docs/architecture.md`](docs/architecture.md) for the code flow and [`docs/assets.md`](docs/assets.md) before changing models or textures. [`CONTEXT.md`](CONTEXT.md) defines project terms. [`AGENTS.md`](AGENTS.md) contains repository-specific guidance for coding agents.

## Collaboration

Keep `main` runnable. Use a short-lived branch and a pull request for meaningful changes. Run the narrowest relevant checks while working, then run `bun run test` and `bun run build` before merging.

## License

Code is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE). Project-created visual assets are licensed under [Creative Commons Attribution-ShareAlike 4.0](ASSET-LICENSE). Poly Haven terrain sources are CC0. See [`docs/assets.md`](docs/assets.md) for the exact asset boundaries and exceptions.
