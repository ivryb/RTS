# Games catalog

The landing page that lists our games. It lives at `/apps/catalog/` until the integration change serves it at `/`.

To add a game, add an entry to `src/games.ts` and its images to `art/`.

## Art

A scene is two images with the same 12:5 frame (2560 × 1067): an opaque `ground` behind the title and a transparent `cutout` in front of it. The units therefore stand on the painted name. Without a `ground`, the cutout stands on the page's dark rock. On wide screens the text lies over the lower left of the scene, so keep the left 38% there empty in a cutout, and plain and light in a ground.

Both current scenes are renders of the games' own models, terrain and lighting, made on Boat. For Dune77 the units were staged by hand; the second pass keeps the terrain as an invisible depth mask, so hills still hide units. The hex board is seed 101 at turn 27 with the rules AI playing both sides, drawn without its floor. The images follow the repository's `ASSET-LICENSE`.

The typeface is [Anybody](https://github.com/Etcetera-Type-Co/Anybody), a Latin subset from Google Fonts under the SIL Open Font License in `fonts/OFL.txt`.
