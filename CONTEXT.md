# Dune77

Dune77 is a fast browser RTS whose gameplay is developed through focused playable slices before the complete match loop.

## Language

**Skirmish**:
The playable match: two sides with equal openings mine Titanium, build, train and fight until one has no Command Center left. The code that lays out its opening still carries the earlier name, combat proof.
_Avoid_: MVP match, full game loop

**Match**:
One game from its opening to its result, against the AI or online. The interface says Match everywhere.
_Avoid_: Room, game, battle

**Host**:
The player who created an online match, and starts it. The other is the guest, who is ready on arrival.

**Computer opponent**:
The player the game controls. It gives the same orders as a person, under the same prices and limits.
_Avoid_: Bot, enemy guards

**Stockpile**:
The delivered Titanium a player can spend. Queuing a unit or placing a building takes its price from it; cancelling a queued unit returns the full price.

**Wave**:
The group of units the computer opponent sends to attack together.

**Scout Drone**:
The player's unarmed scout, builder, and miner. Its current movement follows ground navigation, despite its hovering appearance. It creates and works on construction sites, harvests Titanium Deposits, and carries ore to completed friendly Command Centers. It is produced by the Command Center.
_Avoid_: Villager, orbital designator

**Titanium Deposit**:
A finite, neutral ore outcrop. Scouts extract Titanium from accessible positions outside its blocked footprint. Depletion leaves the rock in place.

**Attack-move**:
An order to advance to a point, fight every enemy met on the way, and then march on. Attack on the ground gives it; attack on an enemy is an order against that enemy alone.
_Avoid_: Attack ground, which is a Behemoth shelling a spot

**Rally point**:
Where the units a Command Center trains gather: a spot on the ground, or a Titanium Deposit, which new Scouts start mining at once.

**In sight**:
Within the sight radius of one of the player's own units or buildings right now. Ground that was in sight earlier is explored, and the rest is unexplored.

**Remembered building**:
An enemy building out of sight, shown as the player last saw it. It may have been destroyed since.
_Avoid_: Ghost, which is the see-through model that follows the cursor when placing a building

**Titanium cargo**:
Ore carried by a Scout. It enters the player stockpile only after delivery to a completed friendly Command Center. Destroying a loaded Scout loses its cargo.

**Construction site**:
A vulnerable, incomplete building created by a Scout Drone's build order. It becomes operational only after a Scout Drone finishes constructing it.
_Avoid_: Orbital drop, instant building

**Orbital deployment**:
A deferred alternative in which buildings arrive from orbit instead of being built on the ground. It is not part of the game.

**Elevated mass**:
A major connected area above the surrounding ground. Its height, landform type, walkability, and material are separate properties.
_Avoid_: Blob, hill dot

**Elevation level**:
An authored gameplay height used by walkable ground. A landform may span several levels without creating a walkable shelf at every intermediate level.
_Avoid_: Hill layer, visual step

**Plateau**:
A walkable elevated top at one authored elevation level. A plateau may sit several levels above low ground and connect through an authored ascent without requiring intermediate terraces around its border.
_Avoid_: Mountain, stacked hill

**Mountain**:
An elevated mass with a blocked rocky body rather than a sandy walkable top. It may rise across several elevation levels as one continuous form.
_Avoid_: Plateau, pyramid

**Terrace**:
An explicitly authored walkable shelf between elevation levels. Nested elevation contours do not imply a terrace.
_Avoid_: Automatic level step

**Terrain channel**:
Walkable low ground between elevated masses. A terrain channel may later receive a visible road or track, but it is not itself a road.
_Avoid_: Road, graph edge

**Cliff border**:
The unwalkable transition between authored elevation levels. Its visual rocks, broken edge, and debris may be irregular without introducing additional gameplay elevations.

**Map family**:
A seeded set of layout rules. Shifting Frontiers is the only one. Changing the seed produces a new layout within those rules; changing the family changes the rules themselves.

**Map layout**:
The deterministic data produced by a map generator: terrain fields, sites and entrances. It is separate from rendering and from a running match.

**Terrain hub**:
The shared playground for comparing generated maps and terrain appearance. Its base and supply markers describe intended roles; they are not match entities. For implementation and validation, read [terrain generation](docs/terrain_generation.md).

**Embedded outcrop**:
Rock relief formed within the terrain height field, with a buried shoulder and exposed core. Textured dust and fragments around its contact are presentation; they do not by themselves create a movement obstacle.
