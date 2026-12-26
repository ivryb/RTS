# Dune77

This is the living game-design document. It separates the playable build from the next intended slice and ideas that may never ship.

## Status key

- **Implemented now** describes behavior in the repository.
- **Planned next** describes the direction for the first complete skirmish.
- **Possible later** records ideas worth keeping without treating them as commitments.

`README.md` explains how to run the game. `docs/architecture.md` describes the runtime boundaries. `docs/terrain_generation.md` is the detailed source of truth for terrain generation.

## Game direction

Dune77 is a fast browser RTS set in a sun-scorched futuristic wasteland. Players build and defend bases, contest terrain and resources, produce individual units, and destroy every enemy Command Center.

The combat takes inspiration from *Age of Empires II: Definitive Edition*. The atmosphere draws from *Warhammer 40,000: Dawn of War*, *Dune*, *Cyberpunk 2077*, and classic desert RTS games. The goal is familiar strategic depth with fewer chores and a shorter path to meaningful combat.

One shared faction is enough for the first playable version. Asymmetry should come from map position, army composition, and upgrades before we add another faction.

### Design principles

- Make strategic choices matter more than repetitive economy actions.
- Give every strong unit or position readable counterplay.
- Let terrain create routes, flanks, chokepoints, and defensible ground.
- Keep reinforcement and control-group management quick.
- Preserve deterministic gameplay so tests, replays, and future multiplayer agree.

## Implemented now

### Skirmish

The game opens a deterministic 1v1 skirmish against a computer opponent.

- Both sides start with one Command Center, one Scout Drone, three Ghostrunners, and 250 Titanium, on neighbouring starting bases with equal ore.
- Units and buildings cost Titanium. A queued unit is paid for at once and refunded in full when cancelled; a building is paid for when its site is placed.
- Command Centers train all four current unit types through independent five-slot queues.
- Scout Drones construct Turrets and additional Command Centers on valid terrain.
- Scouts harvest finite Titanium Deposits and haul cargo to completed friendly Command Centers.
- Units can move, attack, attack-move, and stop. Command Centers have selectable rally points, on open ground or on a Titanium Deposit.
- Combat, construction, production, deaths, and match results are authoritative simulation events.
- Destroying the enemy's final active or unfinished Command Center wins. Simultaneous elimination is a draw.
- The result shows the match time, Titanium mined, units trained and lost, and enemy units destroyed. The same seeded match can be played again.
- The match can be paused and resumed.
- Fog of war hides what no unit or building of the player sees: [the rules](#scouting-and-fog-of-war).

There is no Energy, roads, or water yet.

### Computer opponent

The opponent gives the same orders a player can, under the same prices and limits, and sees no more than a player would through the fog of war. It decides once a second from the state of the match alone, so equal matches stay equal.

- **Scouting:** with two or more Scout Drones it sends one to explore until it has found an enemy Command Center, and later to find ore to expand to. It remembers bases and deposits, and counts enemy units it saw in the last three minutes. It launches no attack before it knows where to go.
- **Economy:** it trains three Scout Drones for each Command Center with ore, up to nine, keeps them on the nearest ore, and builds another Command Center when the ore at home runs low or its Titanium piles up.
- **Defense:** it builds up to two Turrets once its army has started, and sends whoever is at home against raiders.
- **Army:** Ghostrunners and Hornets first, Behemoths after three minutes.
- **Offense:** a first wave of five leaves after three and a half minutes. Each later wave is three units larger, up to twenty, and gathers short of the enemy base before it strikes. Reinforcements follow in groups, and a wave that is clearly losing goes home. With a decisive advantage the whole army attacks.

There is one difficulty level.

### Current units

| Unit | Role | Titanium | Training | Health | Speed | Weapon |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Ghostrunner | Fast melee attacker | 60 | 12 seconds | 140 | 9 | 20 damage every 1.1 seconds |
| Scout Drone | Unarmed scout, builder, and miner | 50 | 8 seconds | 45 | 10 | None |
| Hornet | Flying ranged attacker | 150 | 20 seconds | 180 | 8.5 | 30 damage every 0.8 seconds, range 14 |
| Behemoth | Heavy tracked siege unit | 400 | 35 seconds | 900 | 5 | 140 area damage every 2 seconds, range 7 to 22, radius 4 |

On an attack-move, units advance to a point and fight what they meet: anything within a Turret's range (18), what can hurt them first, and otherwise the nearest that is not already crowded by friends. They follow a target up to 26 away, turn on whoever shoots them, and march on when nothing is left near. Behemoths on an attack-move stop to shell what is in their range, but hold fire where a friend stands or could run to before the rockets land, so beside an army on the move or in a close brawl they mostly wait. Scout Drones ignore the order and keep working.

The Behemoth uses attack-ground and damages friendly units and buildings inside its blast. The Hornet fires directly at units and buildings. The Ghostrunner uses model animations for idle, movement, attack, and death.

A player may train as many Scout Drones as they can pay for.

### Current buildings

| Building | Role | Titanium | Health | Construction | Weapon |
| --- | --- | ---: | ---: | ---: | --- |
| Command Center | Trains units, accepts Titanium deliveries, and anchors defeat | 600 | 2,500 | 60 seconds | None |
| Turret | Simple defensive structure | 150 | 600 | 10 seconds | 25 damage every 0.6 seconds, range 18 |

At equal Titanium the units counter each other: Ghostrunners beat Hornets and swarm Behemoths, Hornets lose to Behemoths' blasts, Turrets stop Ghostrunners and Hornets, and a Behemoth outranges Turrets. The Turret had 900 health while everything was free. At 150 Titanium that stalled matches, so it now has 600: it still wins an equal fight, and an army of twice its price takes it down.

A Scout Drone creates a vulnerable construction site and travels to its edge. Construction pauses if the assigned drone moves, stops, or dies. Any friendly Scout Drone can resume the site. A completed Turret automatically attacks the nearest hostile unit in range. Direct-fire projectile damage resolves on the deterministic impact tick, when the rendered projectile reaches its target. Turret projectiles use the Hornet's glow treatment at a heavier scale.

This is ground construction. Buildings do not arrive from orbit in the current game.

### Titanium harvesting

Select a Scout and right-click a Titanium Deposit. The Scout travels to an accessible exposed face, extracts ore, carries it to the nearest reachable completed friendly Command Center, and repeats. The first pass carries 20 Titanium per trip and extracts 4 per second; these are provisional tuning values. The stockpile increases on delivery, not extraction.

A Command Center can rally onto a deposit. Every Scout it trains then starts mining there with no further order, and other units wait beside the ore, off the Scouts' way, or at the Command Center if they cannot get there. A new Command Center that opens onto ore starts with its rally point on it. When the deposit runs out, the rally point stays and new Scouts wait there too. An online opponent cannot see where a rally point is.

A new Command Center near ore shortens later hauling trips. Unfinished and enemy buildings cannot accept deliveries. A worker without an available drop-off waits with its cargo. Move, stop, or build orders interrupt harvesting without deleting carried ore; a later gather order resumes the work. A destroyed worker loses its cargo. Depletion stops extraction while retaining the rock footprint.

A deposit holds 5,000 Titanium, and a contested one 7,500. Three Scout Drones empty a starting deposit in about ten minutes.

Starting bases and expansions have deposits with nearby clear ground for Command Centers. Every deposit is a Three knuckles outcrop in one of four variants: three rock masses that touch, with a tan sandstone crust and dark, silver-veined ore faces. A depleted deposit keeps its shape and turns all tan ([Titanium Deposit](docs/titanium_deposit.md)). There is no separate mine building.

### Current controls and presentation

- Left click or drag to select. Shift adds to the selection.
- Shift with an order queues it behind the ones before it: moving, attack-moving, attacking, mining, placing a building or joining a construction site. While Shift is held, an armed order or building stays armed. Any order without Shift, and Stop, replaces the queue. A queued building is placed and paid for at once. A miner with something queued delivers the load it is on first, and a Behemoth goes on once it has fired and no enemy is left in the area it shells. An attacker that finds no way to its target for ten seconds goes on too, unless others of its side are striking it. An attack is passed over if its target is out of sight by its turn; at a building the player remembers, the units go and look.
- Right click moves, attacks, harvests ore, resumes construction, or sets a selected Command Center's rally point. On a touch screen a tap does the same while units are selected.
- Attack on the ground is an attack-move, and on an enemy an attack on that enemy alone. `G` shells a spot with Behemoths.
- Move, attack-move and rally orders also work on the minimap.
- `A`, `B`, `M`, and `S` select attack, build, move, and stop actions; `Z`, `X`, `C`, and `V` train units.
- Arrow keys, the screen edge, a middle drag, and two fingers move the view. No letter does, so letters are free for orders.
- One Scroll speed setting covers the arrow keys and the screen edge. At 100 % the default view crosses the 381-metre skirmish map in 6.6 seconds.
- `F`, and a button in the main menu and beside Settings, enter and leave full screen. `Esc` keeps cancelling orders there; holding it leaves full screen.
- `P` opens the menu. Against the AI, any open panel pauses.
- Selection rings, range boundaries, health bars, projectiles, and animations present authoritative state without deciding outcomes.

See `README.md` for the complete controls.

### Live-match terrain

The game uses seeded Shifting Frontiers from the terrain hub, including shared rock/sand rendering and embedded outcrops. Its territory graph places sites, elevations, mountains and ramps before shaping the surface.

The skirmish is played by two sides on six-player terrain. The enemy takes the player start nearest to the player's, so the armies meet soon and the rest of the map is open for expansion. All units, including Scout Drones and Hornets, obey ground routes around mountains and across usable ramps. Rendering and Recast share the elevation mesh and blocked-rock mask.

Roads, water, ruins and vegetation remain planned match layers. See [terrain generation](docs/terrain_generation.md) for ownership and validation.

### Current technical shape

- TypeScript, Vite, and Three.js render the browser game with an orthographic camera and WebGL 2.
- A Web Worker runs the authoritative simulation at fixed 0.1-second ticks.
- `src/sim/` owns movement, harvesting, cargo, resource stockpiles, construction, production, combat, and victory.
- Recast provides static terrain routes and updates local tiles when buildings appear or disappear.
- Game-owned movement preserves deterministic formations, collision resolution, and attack positions.
- `MatchSession` separates the renderer from local authority and a future remote server.

Production code lives under `src/`. Maintained visual and asset utilities live under `tools/`. Experiments live under `prototypes/` and are not production dependencies.

## Planned next

### First complete skirmish

The skirmish against the computer opponent works. A complete one should add:

- Energy
- Solar Arrays and at least one military production building
- Roads and water
- Difficulty levels
- Six to eight combat units introduced in small batches
- One clear victory condition based on Command Centers

The slice succeeds when fighting the AI for ten to fifteen minutes produces meaningful scouting, expansion, army composition, and attack decisions.

### Economy direction

The economy has two resources.

**Titanium** pays for units and buildings, and will pay for repairs and upgrades. Scout Drones harvest finite deposits and deliver to completed Command Centers. Players expand by building new Command Centers closer to fresh ore. Deposits should last long enough to avoid constant reassignment but eventually force expansion.

**Energy** comes from the Command Center and power structures. The preferred model is capacity rather than a second stockpile: advanced buildings and units reserve power while active. This needs a prototype before it becomes final.

The Command Center must always provide enough power to recover. Scout Drones and basic units should remain available during a power shortage.

### Scouting and fog of war

Fog of war is central to the match. Ground is unexplored, explored or in sight, for each player.

- Every unit and building sees a circle around itself; terrain does not block it. In metres: Scout Drone 36, Command Center 34, Turret 24, Hornet 20, Ghostrunner and Behemoth 18, construction site 8. Scout Drones are the main explorers. A Behemoth shells farther than it sees, so it needs a spotter.
- A Command Center sees its first Titanium Deposit from the start.
- Explored terrain stays visible, dimmed, after sight is lost.
- Enemy units show only while in sight.
- Enemy buildings stay as last seen until their place is in sight again. They can be attacked from memory; if the building is gone by then, the attackers advance to where it stood.
- Titanium Deposits show once found, with the amount last seen.
- A shooter that fires at something a player owns or sees shows to them for three seconds, wherever it stands. On ground never explored its model stays dark, and its marker on the minimap gives it away.
- Units that lose an enemy in the fog go to where it vanished, and stop there or carry on with their attack-move or the next queued order.
- A Scout Drone may start construction only on valid ground that is entirely in sight.
- Finished buildings continue to operate after local vision is lost.
- An opponent's stockpile stays secret. When the match ends, the fog lifts for everyone.

There is no territory or relay requirement in the current direction. Expansion depends on reaching and protecting valuable locations.

### Planned map layers

- Roads create predictable fast routes for reinforcement and raids.
- Water blocks or slows movement and creates explicit crossings.
- Titanium Deposits draw players away from their starting bases.
- Traversable ruins provide directional cover without blocking their whole footprint.
- Solid ruins and mountains shape larger lanes.
- Sparse palms, rocks, cracks, and debris add identity after gameplay space is fixed.

The graph remains authoritative. New layers must preserve its routes, starting areas, and chokepoints rather than cover them with independent noise.

### Planned core loop

1. Establish power and mine the safe starting Titanium Deposit.
2. Scout routes, crossings, deposits, and enemy movement.
3. Expand toward additional resources and defensible ground.
4. Build an army that answers the opponent's composition.
5. Attack production, power, mining Scouts, and Command Centers.
6. Establish another Command Center when the economy can support it.
7. Destroy every enemy Command Center.

## Possible later

These ideas are not commitments. Promote them into the planned section only after a prototype or playtest justifies them.

### Wider unit roster

| Unit | Possible role |
| --- | --- |
| Rifleman | Cheap general-purpose infantry |
| Arc Archer | Fragile long-range electromagnetic marksman |
| Juggernaut | Slow armored infantry with sustained fire |
| Rocket Trooper | Long-range anti-building and anti-vehicle infantry |
| Heavy Tank | Durable armored frontline unit |
| Artillery | Long-range area pressure with poor close defense |

The intended counter structure is readable rather than perfectly circular. Range, speed, line of sight, formation, and production cost should do most of the balancing before hidden damage bonuses are added.

### Wider building roster

- Solar Array for cheap exposed power
- Generator or Reactor for compact higher-output power
- Barracks for infantry
- Vehicle Bay for vehicles and siege units
- Mercenary Camp as a neutral capturable or usable site
- Orbital Navigation Array for late-game survey and strike systems

### Technology progression

A possible three-stage structure replaces historical ages:

1. **Stranded:** basic infantry, Scout harvesting, solar power, and defenses
2. **Connected:** vehicles, better power, advanced weapons, and additional Command Centers
3. **Dominance:** heavy armor, siege systems, and late-game technology

Each stage should unlock new decisions instead of only increasing numbers.

### Orbital deployment is postponed

The original concept had buildings dropped from orbit in the style of *Dawn of War*. The current Scout Drone construction system replaced it for now because a convincing landing and unfolding sequence is expensive to animate and integrate.

Orbital deployment may return later as presentation for selected structures or abilities. It should not change the placement and construction rules until the animation proves worth the work.

### Late-game systems

An Orbital Navigation Array could unlock a one-time Planetary Survey and an expensive orbital strike. A strike should require current vision, warn every player, allow counterplay during its charge, cause friendly fire, and destroy a compact fortified base on a direct hit.

Periodic upgrade choices are another possible source of match variety. Each offer would present a few focused improvements to units or defenses. The pool, interval, stacking, and fairness rules all need playtesting.

### Multiplayer direction

Two players meet in a room on Cloudflare Workers, where one Durable Object owns the match and runs the same deterministic simulation as the skirmish. [Architecture](docs/architecture.md) describes how. Each player is sent only what their fog of war lets them see. More than two players, matchmaking and accounts remain open.

## Art direction

The game uses stylized low-detail 3D models with strong silhouettes and a fixed high-isometric camera. The accepted images under `art/` are style references, not runtime sprites.

The current palette combines pale sand, warm bone or ivory armor, charcoal machinery and undersuits, muted rust, and restrained cyan lights. Unit design should read clearly at gameplay distance.

The models do not have player-color materials yet. Ownership is shown through selection, range, command, and health UI. Model-level player-color accents remain an open art task.

Blender Python generators build the models, rigs, and animations; each one is refined against the existing models and terrain in the running game until it fits. See `docs/assets.md` for the workflow and license boundaries.

## Open decisions

1. Should energy be capacity, a stockpile, or a hybrid?
2. Is a starting deposit that lasts about ten minutes the right push to expand?
3. How should roads and water change movement without making pathfinding brittle?
4. Which two additional units make the first skirmish strategically complete?
5. Which military production buildings belong in the first skirmish?
6. What player-color treatment works with the current models?
7. When, if ever, is orbital building deployment worth its animation cost?
8. What terrain checks are required before generated maps are fair enough for competitive play?
9. When should the Cloudflare prototype become a real multiplayer adapter?

## Naming

Dune77 is a working title and requires a trademark check before public commercial release.
