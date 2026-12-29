# Games catalog

The landing page that lists our games, served at `/` by the root `index.html`. Each game is one panel of a leaning wall: a clip of it being played, its name, and a line about it. The whole panel is the link into the game, whose own menu offers the ways to play.

To add or rename a game, edit `src/games.ts`; a new game also needs its clip in `media/`. A row holds up to three games, one row fills the screen, and more games add rows. Three in a row is tight on a tablet held sideways (1024 wide), where a pitch runs to four or five lines: look at that size when the third game arrives. On a phone, and on any screen taller than it is wide, the games stack as bands instead, two to a screen. On the dev server, `/?games=6` repeats the games to show how a fuller wall holds.

## Clips

A clip is about 12 seconds of the game being played, 900 high and 1000 to 1200 wide at 24 frames a second, without sound, in two files of one name: `.mp4` (H.264, which every browser we serve plays) and `.jpg`, a frame from its first seconds. The still shows until the clip plays, and instead of it for people who asked for less motion. A panel shows the middle of the frame and darkens it for the text from the bottom up, fading out at about 60% of its height, so the action belongs in the middle and the upper part.

Clips play only while they are on screen, and are fetched only then. The page fetches a clip whole and plays it from memory rather than giving the `<video>` its address: Cloudflare's static hosting [answers a request for part of a file with the whole file](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/#range-requests), and Safari, which asks for a video in parts, then plays nothing.

Both clips are recordings of the games themselves, made on Boat, where the software renderer draws about two frames a second: the recording script steps the game's clock by hand, one 24th of a second for each screenshot, and `ffmpeg` joins the screenshots. The RTS clip is a staged match with the fog off and the interface hidden, at zoom 1.7: the enemy AI's army storms a base of a Command Center, four turrets and mining Scout Drones, defended by Ghostrunners, Hornets and Behemoths. It is the left 1000 pixels of a 1200-wide recording, which brings the fight to the middle of the panel. The Hex clip is a few turns of a match. The recording scripts are not in the repository, as each is written against the game as it stood that day. The clips follow the repository's `ASSET-LICENSE`.

## Typefaces

Names are set in [Big Shoulders](https://fonts.google.com/specimen/Big+Shoulders) and text in [Instrument Sans](https://fonts.google.com/specimen/Instrument+Sans), Latin subsets from Google Fonts with their weight axes. Both are under the SIL Open Font License, copied beside each font in `fonts/`.
