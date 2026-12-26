# Game UX redesign: approved design

Throwaway click-through sketch of how a person gets into, plays and leaves both games. Nothing here ships. Delete this folder when the last build pull request lands.

- Look: `cs2.html`. Tokens are its `:root`, also listed in `/home/ivan/evidence/game-ux-redesign/cs2-tokens.md`.
- Clickable copy: `/home/ivan/evidence/game-ux-redesign/cs2-prototype.html`. Captures: `/home/ivan/evidence/game-ux-redesign/cs2/cs2-v1-<game>-<screen>-<desktop|phone>.jpg`.
- Capture again: `box 'bash prototypes/game-ux/capture.sh cs2'`, then `box pull art/workbench/game-ux/cs2/`.
- `backdrops/{hex,rts}-{menu,load}-*` and `units/*` are renders of the real models, meant to become production pictures. `art/` holds the scripts that made them; run a vite server first, the port is in each script.

## Decisions

Ivan, 2026-12-26: "it looks better and i'm ready to merge and try it out / but i'm not sure about updated hud where we don't have the grid buttons actouns layout. maybe it's actually not needed and you're right with this approach. let's merge and test"

- Approved: the look and all states below, for both games.
- On trial: the RTS command row in place of today's `.action-grid`. Ivan judges it by playing. Keep the commands in one component, so going back to a grid stays a layout change.
- Not answered separately; the approved sketch shows the recommended answer, so build that and name it in the handoff: one unfinished match per game kept in browser storage; the RTS host starts the match and the guest is ready on arrival; New match is red when it erases a saved one.
- Earlier words that still hold: "i don't like the dune77 name, we should get rid of it everywhere"; "game format should be in a menu, not as a switcher in the top bar". The new name is undecided: live text from one constant, never in a picture.

Engineering calls Ivan may overrule: an invite link joins without asking for a name; the RTS restores a match by replaying its commands; tips show once per browser; camera moves fade under reduced motion; all wording is mine.

## States

Each id is a screen in `cs2.html`. Both games: menu, first, online, wrong-code, lobby, loading, failed, match, coach, train, pause, pause-online, replace, leave, dropped, result, defeat, rematch, help, settings. Hex also: two (mode chosen), aim (phone), enemy, recap, theirs, handover.

## Commands the sketch leaves out

The row must carry every command the live RTS has, in a fixed order, so a command never moves when the selection changes:

| Selection | Sketch shows | Also needed |
| --- | --- | --- |
| Units | Attack A, Move M, Stop S | Attack ground G with a Behemoth, Build B with a Scout Drone |
| Build open | nothing | Turret T, Command Center C, Cancel Esc |
| Command Center | the four units | Set rally point, the production queue with cancel |
| Aiming an order | nothing | Cancel, and which order is armed |
| Touch | Box select | Deselect |

Settings also need today's scroll speed, wheel mode and mute. Main gained full screen, fog of war on the minimap and attack-move after the sketch was drawn. Hex needs the Scout Drone and Solar Array actions in the squad strip; they are not drawn either.

Also not drawn: a phone held sideways beyond what the sketch does, tips 2 to 4, your own reconnecting notice, other join errors, waiting for a rematch. Victory and defeat pictures are stand-ins (`rts-lost-*` is a recoloured win): use the live final board.

## Suggested build order

1. Shared look, then all of Hex: menu, loading, match, enemy turn, result.
2. All of the RTS. Land it after pull request 26 (Shift queue) and check the building and ore markers thread first: the ring in `rts/train` is not a proposal.
3. The saved match in both games. Until then the Last match row stays hidden.

Interaction faults this must fix: Hex wipes a match in one press without asking; reloading loses a match; tapping an enemy on touch attacks before the forecast shows; Tab never reaches a button in Hex; the RTS clock runs behind open panels; leaving an online RTS match starts one nobody asked for; the first Hex map is always the same.
