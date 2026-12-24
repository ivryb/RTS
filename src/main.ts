import * as THREE from "three";
import { sound } from "./audio";
import { DEFAULT_ZOOM, MapCamera, SCROLL_MODES } from "./camera";
import { replaceCombatProofWorld } from "./combatProofRuntime";
import { FogOfWarLayer, SHROUD_COLOR } from "./fogOfWarRendering";
import { bindFullscreen } from "./fullscreen";
import { hudIcon } from "./hudIcons";
import { createLoadingScreen, nextPaint, trackDownloads } from "./loadingScreen";
import { showMatchOutcome, type ShownOutcome } from "./matchOutcome";
import type { RemoteMatchSession } from "./matchSession";
import { createMultiplayer } from "./multiplayer/lobby";
import { DUNE77_MAP_PLAYERS } from "./multiplayer/protocol";
import { MAP_SIZE, sampleHeight, type GeneratedMap } from "./map";
import { loadMap } from "./mapLoader";
import {
  applyGroundStyle,
  BASE_GROUND_TEXTURES,
  getGroundStyle,
  PATCH_GROUND_TEXTURES,
  type GroundTextureId,
} from "./materials";
import { addSkyLight } from "./skyLight";
import "./style.css";
import { cssColor, UI_ATTACK_COLOR, UI_ORE_COLOR } from "./uiColors";
import { TacticalMap } from "./tacticalMap";
import { UnitInput } from "./unitInput";
import type { UnitSystem } from "./unitSystem";
import { createWorld, disposeWorld, updateWorld } from "./world";

const attackColor = cssColor(UI_ATTACK_COLOR);
document.documentElement.style.setProperty("--attack-color", attackColor);
document.documentElement.style.setProperty("--ore-color", cssColor(UI_ORE_COLOR));
const attackCursor = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M16 2v8m0 12v8M2 16h8m12 0h8" stroke="black" stroke-width="4"/><path d="M16 2v8m0 12v8M2 16h8m12 0h8" stroke="${attackColor}" stroke-width="2"/><circle cx="16" cy="16" r="6" fill="none" stroke="${attackColor}"/></svg>`;
document.documentElement.style.setProperty("--attack-cursor", `url('data:image/svg+xml,${encodeURIComponent(attackCursor)}') 16 16`);

const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
const seedLabel = document.querySelector<HTMLElement>("#seed")!;
const zoomLevel = document.querySelector<HTMLOutputElement>("#zoom-level")!;
const titaniumCount = document.querySelector<HTMLElement>("#titanium-count")!;
const newMapButton = document.querySelector<HTMLButtonElement>("#new-map")!;
const unitPanel = document.querySelector<HTMLElement>("#unit-panel")!;
const selectionBox = document.querySelector<HTMLElement>("#selection-box")!;
const matchOutcome = document.querySelector<HTMLElement>("#match-outcome")!;
const restartMatchButton = document.querySelector<HTMLButtonElement>("#restart-match")!;
const pauseMenu = document.querySelector<HTMLDialogElement>("#pause-menu")!;
const pauseButton = document.querySelector<HTMLButtonElement>("#pause-match")!;
const restartConfirm = document.querySelector<HTMLDialogElement>("#restart-confirm")!;
const menus = [...document.querySelectorAll<HTMLDetailsElement>(".match-bar details")];
const helpMenu = document.querySelector<HTMLDetailsElement>(".help")!;
const scrollMode = document.querySelector<HTMLSelectElement>("#scroll-mode")!;
const scrollSpeed = document.querySelector<HTMLInputElement>("#scroll-speed")!;
const scrollSpeedLevel = document.querySelector<HTMLOutputElement>("#scroll-speed-level")!;
const muteButton = document.querySelector<HTMLButtonElement>("#mute-sound")!;
const soundVolume = document.querySelector<HTMLInputElement>("#sound-volume")!;
const soundLevel = document.querySelector<HTMLOutputElement>("#sound-level")!;
const groundTexture =
  document.querySelector<HTMLSelectElement>("#ground-texture")!;
const groundSecondaryTexture = document.querySelector<HTMLSelectElement>(
  "#ground-secondary-texture"
)!;
const groundSmoothBorders = document.querySelector<HTMLInputElement>(
  "#ground-smooth-borders"
)!;
const groundTint = document.querySelector<HTMLInputElement>("#ground-tint")!;
const groundTintValue =
  document.querySelector<HTMLOutputElement>("#ground-tint-value")!;

for (const option of BASE_GROUND_TEXTURES)
  groundTexture.add(
    new Option(
      `${"favoriteBase" in option ? "★ " : ""}${option.label}`,
      option.id
    )
  );
for (const option of PATCH_GROUND_TEXTURES)
  groundSecondaryTexture.add(new Option(option.label, option.id));
const groundStyle = getGroundStyle();
groundTexture.value = groundStyle.texture;
groundSecondaryTexture.value = groundStyle.secondaryTexture;
groundSmoothBorders.checked = groundStyle.smoothBorders;
groundTint.value = `#${new THREE.Color(groundStyle.tint).getHexString(
  THREE.SRGBColorSpace
)}`;
groundTintValue.value = groundTint.value;

// Read before the match loads: that rewrites the URL to ?seed=N and drops the rest.
const params = new URLSearchParams(location.search);
const verifyEnabled = params.has("verify");
// Behavioral verify specs add render=light: Boat has no GPU, and shadows, rocks, vegetation
// and antialiasing are most of each software-drawn frame. Players never reach it.
const lightRender = verifyEnabled && params.get("render") === "light";
// Verify specs shorten the economy: titanium=N starts every deposit at N, so a Scout mines one out
// in seconds, and stockpile=N starts the player with N. army=N gives both sides N more
// Ghostrunners at the start, for a spec about a battle. Players never reach any of them.
const verifyAmount = (name: string) => verifyEnabled && params.has(name) ? Number(params.get(name)) : undefined;
const verifyDepositAmount = verifyAmount("titanium");
const verifyStockpile = verifyAmount("stockpile");
const verifyArmy = verifyAmount("army");
// ai=off leaves the enemy standing, so a spec about something else is not attacked.
const enemyPlays = !(verifyEnabled && params.get("ai") === "off");
// fog=off shows both sides the whole map, for a spec that watches the enemy from afar.
const fogOfWar = !(verifyEnabled && params.get("fog") === "off");
// The terrain's texture controls are a development tool: add dev=1 to see them in Settings.
const developer = params.has("dev");
document.querySelector<HTMLElement>("#developer-settings")!.hidden = !developer;
if (lightRender) {
  const badge = Object.assign(document.createElement("span"), { className: "render-mode", textContent: "Light render" });
  document.body.append(badge);
}

const renderer = new THREE.WebGLRenderer({ canvas, antialias: !lightRender });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.shadowMap.enabled = !lightRender;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;

const scene = new THREE.Scene();
scene.background = new THREE.Color(SHROUD_COLOR);
const fogLayer = new FogOfWarLayer(scene);

addSkyLight(scene, renderer);
const sun = new THREE.DirectionalLight(0xffedda, 2.65);
const SUN_OFFSET = new THREE.Vector3(-38, 58, 24);
const SHADOW_HALF_SIZE = 80;
sun.position.copy(SUN_OFFSET);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -SHADOW_HALF_SIZE;
sun.shadow.camera.right = SHADOW_HALF_SIZE;
sun.shadow.camera.top = SHADOW_HALF_SIZE;
sun.shadow.camera.bottom = -SHADOW_HALF_SIZE;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 180;
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.035;
sun.shadow.intensity = 0.72;
scene.add(sun, sun.target);

const mapCamera = new MapCamera(canvas, MAP_SIZE);
const unitInput = new UnitInput(
  canvas,
  mapCamera,
  unitPanel,
  selectionBox,
  document.querySelector<HTMLButtonElement>("#box-select")!,
);
const tacticalMap = new TacticalMap(
  document.querySelector<HTMLCanvasElement>("#minimap")!, mapCamera,
  document.querySelector<HTMLElement>("#match-clock")!,
  document.querySelector<HTMLElement>("#force-count")!,
  unitInput,
);
let world: THREE.Group | undefined;
let activeMap: GeneratedMap | undefined;
let currentSeed = Number(params.get("seed")) || 77;
/** The match in a multiplayer room, if that is what is being played. `currentSeed` keeps the skirmish's map. */
let remote: RemoteMatchSession | undefined;
let visibleOutcome: ShownOutcome | undefined;
let matchReady = Promise.resolve();
/** Nothing draws the scene or runs the match until everything it needs is ready. */
let loading = false;
const loadingScreen = createLoadingScreen(document.querySelector<HTMLElement>("#loading")!);

const updateSunFocus = () => {
  sun.target.position.copy(mapCamera.focusPoint);
  sun.position.copy(mapCamera.focusPoint).add(SUN_OFFSET);
  sun.target.updateMatrixWorld();
};

const updateGroundStyle = () => {
  if (!world) return;
  const terrain = world.userData.terrain as THREE.Mesh<
    THREE.BufferGeometry,
    THREE.MeshStandardMaterial
  >;
  applyGroundStyle(
    terrain.material,
    groundTexture.value as GroundTextureId,
    groundSecondaryTexture.value as GroundTextureId,
    groundSmoothBorders.checked,
    groundTint.value
  );
  groundTintValue.value = groundTint.value;
};

groundTexture.addEventListener("change", updateGroundStyle);
groundSecondaryTexture.addEventListener("change", updateGroundStyle);
groundSmoothBorders.addEventListener("change", updateGroundStyle);
groundTint.addEventListener("input", updateGroundStyle);

/** Reloading the page, or opening a copied address, comes back to the same room or map. */
const showAddress = () => history.replaceState(null, "",
  `?${multiplayer.code ? `room=${multiplayer.code}` : `seed=${currentSeed}`}${developer ? "&dev=1" : ""}`);

const loadMatch = async (seed: number, session?: RemoteMatchSession) => {
  loadingScreen.show("terrain");
  const map = await loadMap(seed, session && DUNE77_MAP_PLAYERS);
  if (!session && verifyDepositAmount !== undefined) {
    for (const deposit of map.titaniumDeposits) deposit.amount = deposit.initialAmount = verifyDepositAmount;
  }

  loadingScreen.show("assets");
  await nextPaint();
  const downloads = trackDownloads(THREE.DefaultLoadingManager, (done, total) =>
    loadingScreen.show("assets", total ? done / total : 0, total ? `${done}/${total}` : ""));
  const loaded = replaceCombatProofWorld(world, seed, {
    remove: (current) => scene.remove(current),
    dispose: disposeWorld,
    create: () => ({ map, world: createWorld(map, {
      scenery: !lightRender, session, startingTitanium: verifyStockpile, ai: enemyPlays, fogOfWar, army: verifyArmy,
    }) }),
    add: (next) => scene.add(next),
    bindInput: (next) => unitInput.setWorld(next),
    resetOutcome: () => {
      visibleOutcome = undefined;
      matchOutcome.hidden = true;
      pauseButton.disabled = false;
    },
  });
  world = loaded.world;
  activeMap = map;
  const unitSystem = world.userData.unitSystem as UnitSystem;
  tacticalMap.setWorld(map, unitSystem);
  mapCamera.setTerrain(map);
  updateGroundStyle();
  mapCamera.focus(world.userData.focus);
  updateSunFocus();
  seedLabel.textContent = `Seed ${map.seed} · Shifting Frontiers`;
  document.body.dataset.match = session ? "multiplayer" : "skirmish";
  showAddress();
  try {
    await Promise.all([world.userData.environment?.ready, unitSystem.loadModels(), downloads.settled()]);
  } finally {
    // One file failing ends the load while others still arrive; they must not replace the error shown.
    downloads.stop();
  }

  // Not awaited: the match can start before its sounds are there, but not before its models.
  void sound.load();
  loadingScreen.show("navigation");
  await unitSystem.matchReady;

  loadingScreen.show("shaders");
  // Whether there is fog decides which shaders the materials compile.
  fogLayer.update(unitSystem.fog, 0);
  let painted = performance.now();
  await unitSystem.prepareRendering(renderer, scene, mapCamera.camera, async (done, total) => {
    if (performance.now() - painted < 50) return;
    loadingScreen.show("shaders", done / total);
    await nextPaint();
    painted = performance.now();
  });
  // The first full frame uploads what the steps above left out, so it is drawn before the match shows.
  drawFrame(performance.now(), 0);
  await nextPaint();
};

const startMatch = (seed: number, session?: RemoteMatchSession) => {
  // A second match would replace the world the first is still loading into.
  if (loading) return;
  loading = true;
  pauseMenu.close();
  remote = session;
  if (!session) currentSeed = seed;
  matchReady = loadMatch(seed, session).then(() => {
    loading = false;
    (world!.userData.unitSystem as UnitSystem).startMatch();
    void loadingScreen.finish();
  });
  matchReady.catch((error: unknown) => {
    console.error(error);
    loadingScreen.fail();
  });
};

const multiplayer = createMultiplayer({
  roomChanged: showAddress,
  play: (session) => startMatch(session.seed, session),
  exit() {
    if (!world || remote) return startMatch(currentSeed);
    showAddress();
    activeSystem()?.startMatch();
  },
});

const restartMatch = () => {
  restartConfirm.close();
  startMatch(currentSeed);
};

const activeSystem = () => world?.userData.unitSystem as UnitSystem | undefined;

/** The open dialog is the pause: the browser keeps every click and key away from the match behind it. */
const togglePause = () => {
  if (pauseMenu.open) pauseMenu.close();
  else if (!loading && !remote && !visibleOutcome && !restartConfirm.open) {
    activeSystem()?.pauseMatch();
    pauseMenu.showModal();
  }
};
// Escape closes a dialog without asking, so the match resumes from here.
pauseMenu.addEventListener("close", () => {
  if (!loading) activeSystem()?.startMatch();
});

/** A match still being played is worth a question; a finished one restarts at once. */
const requestRestart = () => {
  if (loading || remote) return;
  if (visibleOutcome || restartConfirm.open) restartMatch();
  else restartConfirm.showModal();
};

const closeMenus = () => {
  const open = menus.filter((menu) => menu.open);
  for (const menu of open) menu.open = false;
  return open.length > 0;
};

const updateMatchOutcome = () => {
  const system = activeSystem();
  const outcome = system?.matchOutcome ?? (remote?.outcome?.type === "interrupted" ? "interrupted" : undefined);
  if (outcome === visibleOutcome || !outcome) return;
  visibleOutcome = outcome;
  pauseButton.disabled = true;
  showMatchOutcome(matchOutcome, outcome, system?.matchSummary, multiplayer.outcomeDetail(outcome));
  if (outcome !== "interrupted") sound.play(outcome === "victory" ? "victory" : "defeat");
  matchOutcome.querySelector<HTMLElement>(remote ? "#rematch:not([hidden]), #leave-room" : "#restart-match")?.focus();
};

pauseButton.prepend(hudIcon("pause"));
document.querySelector(".help summary")!.prepend(hudIcon("help"));
document.querySelector(".settings summary")!.prepend(hudIcon("settings"));

// The browser may refuse storage, in private windows for example; the choice then lasts for the visit.
const recall = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* See above. */ } };

const SCROLL_MODE_KEY = "dune77.scroll-mode";
const setScrollMode = (value: string | null) => {
  mapCamera.scrollMode = SCROLL_MODES.find((mode) => mode === value) ?? "auto";
  scrollMode.value = mapCamera.scrollMode;
};
setScrollMode(recall(SCROLL_MODE_KEY));
scrollMode.addEventListener("change", () => {
  setScrollMode(scrollMode.value);
  remember(SCROLL_MODE_KEY, scrollMode.value);
});

const SCROLL_SPEED_KEY = "dune77.scroll-speed";
const applyScrollSpeed = () => {
  const { min, max, valueAsNumber: percent } = scrollSpeed;
  mapCamera.scrollSpeed = percent;
  scrollSpeed.style.setProperty("--level", `${(percent - +min) / (+max - +min) * 100}%`);
  scrollSpeedLevel.value = `${percent}%`;
};
// The slider holds the default, and keeps whatever was stored within its range.
scrollSpeed.value = recall(SCROLL_SPEED_KEY) ?? scrollSpeed.defaultValue;
applyScrollSpeed();
scrollSpeed.addEventListener("input", () => {
  applyScrollSpeed();
  remember(SCROLL_SPEED_KEY, scrollSpeed.value);
});

const toggleFullscreen = bindFullscreen();

// A finger only counts as a gesture once it lifts, a mouse as soon as it presses.
for (const gesture of ["pointerdown", "pointerup", "keydown"] as const) {
  window.addEventListener(gesture, sound.unlock, { capture: true, passive: true });
}
const showSound = () => {
  const percent = Math.round(sound.volume * 100);
  soundVolume.value = String(percent);
  soundVolume.style.setProperty("--level", `${percent}%`);
  soundLevel.value = sound.muted ? "Muted" : `${percent}%`;
  muteButton.replaceChildren(hudIcon(sound.muted ? "sound-off" : "sound-on"));
  muteButton.setAttribute("aria-pressed", String(sound.muted));
};
const toggleMute = () => {
  sound.muted = !sound.muted;
  showSound();
  sound.play("select");
};
muteButton.addEventListener("click", toggleMute);
soundVolume.addEventListener("input", () => {
  sound.volume = soundVolume.valueAsNumber / 100;
  sound.muted = false;
  showSound();
  sound.play("select");
});
showSound();

newMapButton.addEventListener("click", () => {
  closeMenus();
  startMatch(Math.floor(Math.random() * 2_147_483_647));
});
restartMatchButton.addEventListener("click", restartMatch);
pauseButton.addEventListener("click", () => {
  closeMenus();
  togglePause();
});
document.querySelector("#open-multiplayer")!.addEventListener("click", () => {
  if (loading) return;
  closeMenus();
  activeSystem()?.pauseMatch();
  multiplayer.open();
});
document.querySelector("#resume-match")!.addEventListener("click", togglePause);
document.querySelector("#request-restart")!.addEventListener("click", () => {
  closeMenus();
  requestRestart();
});
document.querySelector("#confirm-restart")!.addEventListener("click", restartMatch);
document.querySelector("#keep-playing")!.addEventListener("click", () => restartConfirm.close());
canvas.addEventListener("pointerdown", closeMenus);
window.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || multiplayer.isOpen) return;
  if (event.target instanceof HTMLElement && event.target.closest("input:not([type=range]), select, textarea")) return;
  if (event.key === "?") helpMenu.open = !helpMenu.open;
  if (event.code === "KeyP") togglePause();
  if (event.code === "KeyN") toggleMute();
  if (event.code === "KeyF") toggleFullscreen();
  if (event.code === "KeyR" && !pauseMenu.open) requestRestart();
  // The browser closes the open dialog itself.
  if (event.code === "Escape" && !document.querySelector("dialog[open]") && !closeMenus()) unitInput.deselect();
});
window.addEventListener("resize", () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

// Read-only diagnostics for verification tooling; inert without ?verify=1.
if (verifyEnabled) {
  (window as unknown as Record<string, unknown>).__dune77 = {
    ready: () => matchReady,
    inspect: () => activeSystem()?.inspect() ?? null,
    view: (x: number, z: number, zoom = 1) => {
      mapCamera.focus({ x, z });
      mapCamera.camera.zoom = DEFAULT_ZOOM * zoom;
      mapCamera.camera.updateProjectionMatrix();
    },
    project: (x: number, z: number, y = 0) => {
      const elevation = activeMap ? sampleHeight(activeMap, x, z) : 0;
      const point = new THREE.Vector3(x, elevation + y, z).project(mapCamera.camera);
      return {
        x: Math.round((point.x * 0.5 + 0.5) * window.innerWidth),
        y: Math.round((-point.y * 0.5 + 0.5) * window.innerHeight),
        behind: point.z > 1,
      };
    },
    minimap: (x: number, z: number) => tacticalMap.clientPoint(x, z),
    // Every shader program compiled so far, as its material's name and its variant key. One
    // that appears during play stalled a frame to compile.
    programs: () => (renderer.info.programs ?? []).map((program) => `${program.name}|${program.cacheKey}`),
  };
}

/** The view can still move while the match waits, for which `matchDelta` is zero. */
const drawFrame = (time: number, delta: number, matchDelta = delta) => {
  mapCamera.update(delta);
  updateSunFocus();
  sound.listenAt(mapCamera.focusPoint, mapCamera.viewHeight);
  if (world) {
    updateWorld(world, matchDelta);
    fogLayer.update(activeSystem()?.fog, delta);
    unitInput.update();
    const titanium = (world.userData.unitSystem as UnitSystem).titanium.toLocaleString();
    if (titaniumCount.textContent !== titanium) titaniumCount.textContent = titanium;
    updateMatchOutcome();
  }
  const zoomLabel = `${(mapCamera.camera.zoom / DEFAULT_ZOOM).toFixed(2)}×`;
  if (zoomLevel.value !== zoomLabel) zoomLevel.value = zoomLabel;
  tacticalMap.update(time);
  renderer.render(scene, mapCamera.camera);
};

let previousFrame = performance.now();
renderer.setAnimationLoop((frame) => {
  const delta = pauseMenu.open || multiplayer.isOpen ? 0 : Math.min((frame - previousFrame) / 1000, 0.05);
  if (!loading) drawFrame(frame, delta, remote?.waiting || visibleOutcome === "interrupted" ? 0 : delta);
  previousFrame = frame;
});

// An invite link leads to its room, and the skirmish loads only if the player leaves it.
const invitation = params.get("room");
if (invitation) {
  loadingScreen.idle();
  multiplayer.open(invitation.trim().toUpperCase());
} else startMatch(currentSeed);
