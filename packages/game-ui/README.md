# Game UI

The look both games share: near-black smoked glass over the scene, corners of 2px at most, hairlines instead of shadows, Saira set narrow, and one emerald button per screen. It has no framework and knows no game: a page writes the markup, and this styles it.

| Import | Holds |
| --- | --- |
| `@dune77/game-ui/game-ui.css` | Everything below, for a page's own stylesheet to start from |
| `src/base.css` | Tokens, plain elements, `.pane`, `.btn` (`.go`, `.stop`, `.flat`), fields, `kbd`, icons |
| `src/menu.css` | Top navigation, mode list, lobby, How to play and Settings sheets, loading screen |
| `src/match.css` | Top bar, selection strip with its commands, notes, result panel, drawer menu, questions |
| `@dune77/game-ui/title` | `GAME_TITLE`. Changing it renames the game in both games; the catalog names them in `apps/catalog/src/games.ts` |
| `@dune77/game-ui/icons` | `icon(name)`, and `drawIcons()` for `[data-icon]` in static markup |
| `@dune77/game-ui/ask` | `ask()`, a yes-or-no dialog. Ask only before something is lost |
| `@dune77/game-ui/save` | `createSave()`, the one unfinished match a game keeps in `localStorage` |

- `data-side="you"` or `"foe"` on an element sets `--who`, and with it every side colour inside.
- Teal, red, amber and green mean you, the enemy, a warning and a gain. None of them decorates.
- Text is 14px or larger below 700px. `--ui` enlarges whole layers on large screens, through `zoom`.
- What only one game has stays in that game's stylesheet, `src/style.css` and `apps/hex/src/ui/hex.css`.
- HTML files say `%GAME_TITLE%`, which `vite.config.ts` fills in.

`fonts/saira.woff2` is a subset of [Saira](https://fonts.google.com/specimen/Saira) with its weight and width axes, under the [Open Font License](fonts/OFL.txt).
