import * as THREE from "three";
import { drawIcons } from "@dune77/game-ui/icons";
import { GAME_TITLE } from "@dune77/game-ui/title";
import template from "../../rts/index.html?raw";
import "../../src/style.css";
import { UnitInput } from "../../src/unitInput";
import { UnitSystem } from "../../src/unitSystem";
import { UNIT_CATALOG } from "../../src/unitCatalog";
import { generateMap } from "../../src/map";
import { MapCamera } from "../../src/camera";
import { bindFullscreen } from "../../src/fullscreen";
import { showMatchOutcome } from "../../src/matchOutcome";
import { fillHelp } from "../../src/ui/help";
import { createMatchMenu } from "../../src/ui/matchMenu";
import { createPages } from "../../src/ui/pages";
import { bindSettings } from "../../src/ui/settings";
import { TacticalMap } from "../../src/tacticalMap";
import type { MatchFrame, MatchSession } from "../../src/matchSession";
import { POSITION_SCALE, type UnitState, type BuildingState } from "../../src/sim/units";
import { states } from "./states";

const state = states.find((value) => value === new URLSearchParams(location.search).get("state")) ?? "empty";
// Imported as text, so the page has not been through the build that fills in the title.
const parsed = new DOMParser().parseFromString(template.replaceAll("%GAME_TITLE%", GAME_TITLE), "text/html");
parsed.querySelectorAll("script, #loading").forEach((element) => element.remove());
document.body.replaceChildren(...parsed.body.childNodes);
document.documentElement.dataset.screen = "match";
drawIcons();
fillHelp();
// The background is intentionally cheap; production HUD markup and styles are unchanged.
document.head.insertAdjacentHTML("beforeend", `<style>body{background:#91623a}#game{background:radial-gradient(ellipse at 65% 25%,#d5a16350,transparent 70%),repeating-linear-gradient(165deg,#ffffff03 0 2px,transparent 2px 7px)}.review-note{position:fixed;top:110px;left:22px;color:#fff9;font:12px system-ui;pointer-events:none}</style>`);
bindFullscreen();
const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
const world = new THREE.Group();
const map = generateMap(77);
const kinds = ["ghostrunner", "scout-drone", "hornet", "behemoth"] as const;
const units: UnitState[] = kinds.map((kind, index) => {
  const definition = UNIT_CATALOG[kind];
  return {
  id: kind, kind,
  ownerId: state === "enemy-unit" ? "enemy-player" : "local-player",
  health: Math.round(definition.maxHealth * (state === "damaged" ? .2 : 1)), maxHealth: definition.maxHealth,
  pushable: true, radius: definition.radius * POSITION_SCALE, speed: definition.speed * POSITION_SCALE,
  attackDamage: definition.attackDamage, attackRange: definition.attackRange && definition.attackRange * POSITION_SCALE,
  attackMinRange: definition.attackMinRange && definition.attackMinRange * POSITION_SCALE, attackCooldownTicks: 0,
  position: { x: index * 4000, z: 0 }, target: { x: index * 4000, z: 0 }, path: [], order: "idle", moving: false, attacking: false,
};
});
// "construction" shows a site its Scout Drone is working on; "construction-paused" has none.
if (state === "construction") {
  Object.assign(units.find((unit) => unit.kind === "scout-drone")!, { order: "build", constructionTargetId: "command-center" });
}
if (state === "group") {
  for (let index = 0; index < 5; index++) units.push({ ...units[0]!, id: `group-${index}` });
}
const buildings: BuildingState[] = ["command-center", "turret"].map((kind, index) => ({
  id: kind, kind: kind === "turret" ? "turret" : "command-center", lifecycle: state.startsWith("construction") ? "constructing" : "active",
  constructionProgress: state.startsWith("construction") ? .42 : 1,
  ownerId: state === "enemy-building" ? "enemy-player" : "local-player",
  position: { x: index * 10000, z: 10000 }, rotation: 0, radius: 2000, health: kind === "turret" ? 600 : 2500, maxHealth: kind === "turret" ? 600 : 2500,
  productionQueue: kind === "command-center" ? Array.from({ length: state === "queue-full" ? 5 : state === "training" ? 2 : 0 }, (_, i) => ({ id: `queue-${i}`, kind: "ghostrunner", progressTicks: i === 0 ? 42 : 0, totalTicks: 100 })) : undefined,
}));
const frame: MatchFrame = { version: 1, tick: 1200, full: true, units, buildings, events: [], playerTitanium: { "local-player": 120 } };
const session: MatchSession = { readFrame: (after) => after < 1 ? frame : undefined, advance() {}, submit: () => ({ commandId: "preview", status: "rejected" }) };
const system = new UnitSystem(world, map, [], [], session);
world.userData.unitSystem = system;
for (const unit of units) {
  // HUD fixtures need selectable roots, not downloaded/animated 3D models.
  system.attachGhostrunner(unit.id, new THREE.Group(), [new THREE.AnimationClip("Idle", 1, [])], { terrainAlignment: 0, turnResponsiveness: 1, selectionRing: { radius: .5, offset: { x: 0, z: 0 } }, selectionHitbox: { radius: .5, height: 1, offset: { x: 0, y: .5, z: 0 } } });
}
for (const building of buildings) system.attachBuilding(building.id, new THREE.Group());
const camera = new MapCamera(canvas, map.size);
const input = new UnitInput(canvas, camera, document.querySelector("#unit-panel")!, document.querySelector("#selection-box")!);
input.setWorld(world);
const buildingStates = ["command-center", "turret", "enemy-building", "training", "queue-full", "construction", "construction-paused", "rally"];
const ids = state === "empty" || state === "settings" || state === "controls" ? []
  : buildingStates.includes(state) ? [state === "turret" ? "turret" : "command-center"]
  : state === "group" || state === "mixed-army" ? units.filter((u) => state === "mixed-army" || u.kind === "ghostrunner").map((u) => u.id)
  : [state === "build-menu" ? "scout-drone" : state === "attack-ground" ? "behemoth" : units.some((u) => u.id === state) ? state : "ghostrunner"];
system.select(ids);
input.update();
const action = state === "build-menu" ? "build" : ["move", "attack", "attack-ground"].includes(state) ? state : undefined;
if (action) document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click();
if (state === "rally") document.querySelector<HTMLButtonElement>("[data-set-rally]")!.click();
input.update();
const minimap = new TacticalMap(document.querySelector("#minimap")!, camera, document.querySelector("#match-clock")!, document.querySelector("#force-count")!, input);
minimap.setWorld(map, system);
minimap.update(0);
const pages = createPages();
bindSettings(camera);
if (state === "settings") pages.openOverMatch("settings");
if (state === "controls") pages.openOverMatch("help");
if (state === "paused") {
  const nothing = () => {};
  createMatchMenu(pages, { describe: () => ({ detail: "Map 77, 02:00", isDecided: false }), restart: nothing, newMap: nothing, leave: nothing }).open();
}
if (state === "victory" || state === "defeat") {
  showMatchOutcome(document.querySelector<HTMLElement>("#match-outcome")!, state, {
    seconds: 754, titaniumMined: 5_480, unitsTrained: 46, unitsLost: 31, enemyUnitsDestroyed: 38,
  });
}
await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
document.documentElement.dataset.reviewReady = state;
