import * as THREE from "three";
import { ask } from "@dune77/game-ui/ask";
import { drawIcons } from "@dune77/game-ui/icons";
import { sound } from "./audio";
import { DEFAULT_ZOOM, MapCamera } from "./camera";
import { replaceCombatProofWorld } from "./combatProofRuntime";
import { FogOfWarLayer, SHROUD_COLOR } from "./fogOfWarRendering";
import { requireElement } from "./dom";
import { bindFullscreen } from "./fullscreen";
import { createLoadingScreen, nextPaint, trackDownloads } from "./loadingScreen";
import { formatClock, hideMatchOutcome, showMatchOutcome, type ShownOutcome } from "./matchOutcome";
import { OutdatedMatchError, type RemoteMatchSession } from "./matchSession";
import { createLobby } from "./multiplayer/lobby";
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
import { savedMatch, type SavedMatch } from "./savedMatch";
import { SIMULATION_TICK_SECONDS } from "./sim/simulationConstants";
import { addSkyLight } from "./skyLight";
import "./style.css";
import { cssColor, UI_ATTACK_COLOR } from "./uiColors";
import { TacticalMap } from "./tacticalMap";
import { fillHelp } from "./ui/help";
import { createMatchMenu } from "./ui/matchMenu";
import { createMenu, MODE_NAMES, type MatchMode } from "./ui/menu";
import { createPages } from "./ui/pages";
import { bindSettings } from "./ui/settings";
import { UnitInput } from "./unitInput";
import type { UnitSystem } from "./unitSystem";
import { createWorld, disposeWorld, updateWorld } from "./world";

/** What is being played: a map in this browser, or a match that a server runs. */
type Round =
  | { readonly mode: "ai"; readonly seed: number }
  | { readonly mode: "online"; readonly seed: number; readonly session: RemoteMatchSession; readonly rival: string };

const attackColor = cssColor(UI_ATTACK_COLOR);
const attackCursor = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M16 2v8m0 12v8M2 16h8m12 0h8" stroke="black" stroke-width="4"/><path d="M16 2v8m0 12v8M2 16h8m12 0h8" stroke="${attackColor}" stroke-width="2"/><circle cx="16" cy="16" r="6" fill="none" stroke="${attackColor}"/></svg>`;
document.documentElement.style.setProperty("--attack-cursor", `url('data:image/svg+xml,${encodeURIComponent(attackCursor)}') 16 16`);

const canvas = requireElement<HTMLCanvasElement>("#game");
const titaniumCount = requireElement("#titanium-count");
const matchOutcome = requireElement("#match-outcome");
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

// Read before a match opens: that rewrites `seed` and `room`.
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
  requireElement("#unit-panel"),
  requireElement("#selection-box"),
);
const tacticalMap = new TacticalMap(
  requireElement<HTMLCanvasElement>("#minimap"), mapCamera,
  requireElement("#match-clock"), requireElement("#force-count"), unitInput,
);
let world: THREE.Group | undefined;
let activeMap: GeneratedMap | undefined;
let round: Round | undefined;
let visibleOutcome: ShownOutcome | undefined;
let matchReady = Promise.resolve();
/** Nothing draws the scene or runs the match until everything it needs is ready. */
let loading = false;
const loadingScreen = createLoadingScreen();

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

const showScreen = (screen: "menu" | "loading" | "match") => { document.documentElement.dataset.screen = screen; };
/** Reloading the page, or opening a copied address, comes back to the same map or online match. */
const showAddress = () => {
  // The rest of the address stays, such as `dev` and what a verify script asks for.
  const query = new URLSearchParams(location.search);
  query.delete("room");
  query.delete("seed");
  if (lobby.code) query.set("room", lobby.code);
  else if (round?.mode === "ai") query.set("seed", String(round.seed));
  history.replaceState(null, "", `${location.pathname}${query.size > 0 ? `?${query}` : ""}`);
};
const activeSystem = () => world?.userData.unitSystem as UnitSystem | undefined;
const isOnline = () => round?.mode === "online";

/** Often enough that a crash costs seconds; closing or reloading the page saves on its own. */
const SAVE_INTERVAL_MS = 5_000;
/** Keeps the match against the AI as it stands, or drops it once it is decided. */
const saveMatch = () => {
  if (loading || round?.mode !== "ai" || visibleOutcome) return;
  const record = activeSystem()?.record;
  const { x, z } = mapCamera.focusPoint;
  if (record) savedMatch.write({ seed: round.seed, record, focus: { x, z } });
  else savedMatch.clear();
};
// Out of sight the match plays on, and must not take the place of one in another tab.
setInterval(() => { if (!document.hidden) saveMatch(); }, SAVE_INTERVAL_MS);
window.addEventListener("pagehide", saveMatch);
// A phone may close a page in the background without another word.
document.addEventListener("visibilitychange", () => { if (document.hidden) saveMatch(); });

const loadMatch = async (seed: number, session?: RemoteMatchSession, saved?: SavedMatch) => {
  loadingScreen.show("terrain");
  // Building the ground blocks the page for a moment, so its name must be on screen before.
  await nextPaint();
  const map = await loadMap(seed, session && DUNE77_MAP_PLAYERS);
  if (!session && verifyDepositAmount !== undefined) {
    for (const deposit of map.titaniumDeposits) deposit.amount = deposit.initialAmount = verifyDepositAmount;
  }

  loadingScreen.show("assets");
  await nextPaint();
  const downloads = trackDownloads(THREE.DefaultLoadingManager, (done, total) =>
    loadingScreen.show("assets", total ? done / total : 0));
  const loaded = replaceCombatProofWorld(world, seed, {
    remove: (current) => scene.remove(current),
    dispose: disposeWorld,
    create: () => ({ map, world: createWorld(map, {
      scenery: !lightRender, session, startingTitanium: verifyStockpile, ai: enemyPlays, fogOfWar, army: verifyArmy, record: saved?.record,
    }) }),
    add: (next) => scene.add(next),
    bindInput: (next) => unitInput.setWorld(next),
    resetOutcome: () => {
      visibleOutcome = undefined;
      hideMatchOutcome(matchOutcome);
    },
  });
  world = loaded.world;
  activeMap = map;
  const unitSystem = world.userData.unitSystem as UnitSystem;
  tacticalMap.setWorld(map, unitSystem);
  mapCamera.setTerrain(map);
  updateGroundStyle();
  mapCamera.focus(saved?.focus ?? world.userData.focus);
  updateSunFocus();
  try {
    await Promise.all([world.userData.environment?.ready, unitSystem.loadModels(), downloads.settled()]);
  } finally {
    // One file failing ends the load while others still arrive; they must not replace the error shown.
    downloads.stop();
  }

  // Not awaited: the match can start before its sounds are there, but not before its models.
  void sound.load();
  const waitingFor = saved ? "replay" : "navigation";
  loadingScreen.show(waitingFor);
  await unitSystem.matchReady((share) => loadingScreen.show(waitingFor, share));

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

/**
 * A panel over a match against the AI stops its clock. This follows from what is open, whoever opened it,
 * so nothing has to remember to stop the clock or to let it run on. Online the other player goes on.
 */
const isPaused = () => !isOnline() && document.querySelector("dialog[open]") !== null;
const syncClock = () => {
  if (loading) return;
  if (isPaused()) activeSystem()?.pauseMatch();
  else activeSystem()?.startMatch();
};
new MutationObserver(syncClock).observe(document.body, { subtree: true, attributeFilter: ["open"] });

/** Whatever was open spoke about the screen before. A question counts as answered with no. */
const closeDialogs = () => {
  for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
};

/** Plays a round from its start, or from where it was saved. */
const play = (next: Round, saved?: SavedMatch) => {
  // A second match would replace the world the first is still loading into.
  if (loading) return;
  loading = true;
  closeDialogs();
  round = next;
  if (next.mode === "ai" && !saved) savedMatch.clear();
  showAddress();
  loadingScreen.open(MODE_NAMES[next.mode], `Map ${next.seed}`);
  showScreen("loading");
  matchReady = loadMatch(next.seed, next.mode === "online" ? next.session : undefined, saved).then(async () => {
    loading = false;
    await loadingScreen.close();
    showScreen("match");
    syncClock();
  });
  matchReady.catch(async (error: unknown) => {
    // What is half loaded is no match to save.
    round = undefined;
    if (error instanceof OutdatedMatchError) {
      savedMatch.clear();
      const isNew = await ask({
        title: "This match cannot be continued", text: "The game was updated since you last played.",
        cancel: "Main menu", confirm: "New match", tone: "go",
      });
      loading = false;
      if (isNew) play({ mode: "ai", seed: randomSeed() });
      else openMenu();
      return;
    }
    console.error(error);
    const again = await ask({
      title: "The match did not load",
      text: `Check your connection, then try again.${next.mode === "online" ? ` Leaving gives ${next.rival} the win.` : ""}`,
      cancel: "Main menu", confirm: "Try again", tone: "go",
    });
    // The address leads back here, and what is half loaded goes with the page.
    if (again) location.reload();
    else {
      loading = false;
      leave();
    }
  });
};
/** Short enough to read out to someone else. */
const randomSeed = () => 1 + Math.floor(Math.random() * 9999);
/** Starts a match against the AI in place of the unfinished one, if the player lets that go. */
const playNew = async (seed = randomSeed()) => {
  saveMatch();
  if (!savedMatch.read() || await ask({
    title: "Start a new match?", text: "Your match against AI will be lost.",
    cancel: round ? "Keep playing" : "Cancel", confirm: "New match", tone: "stop",
  })) play({ mode: "ai", seed });
};
const playAgain = () => { if (round?.mode === "ai") void playNew(round.seed); };
const resume = (saved: SavedMatch) => play({ mode: "ai", seed: saved.seed }, saved);

const openMenu = (mode?: MatchMode) => {
  saveMatch();
  closeDialogs();
  menu.open(mode);
  round = undefined;
  if (world) {
    unitInput.setWorld();
    scene.remove(world);
    disposeWorld(world);
    world = undefined;
  }
  hideMatchOutcome(matchOutcome);
  visibleOutcome = undefined;
  showAddress();
  showScreen("menu");
};
/** Out of the match, and out of its room if it was online. */
const leave = () => {
  if (lobby.code) lobby.leave();
  else openMenu();
};

drawIcons();
fillHelp();
const pages = createPages();
const menu = createMenu(pages, {
  lastMatch: () => {
    const saved = savedMatch.read();
    return saved && `${MODE_NAMES.ai}, ${formatClock(saved.record.tick * SIMULATION_TICK_SECONDS)}`;
  },
  play: () => void playNew(),
  resume: () => {
    const saved = savedMatch.read();
    if (saved) resume(saved);
    // Another tab has finished it.
    else menu.open();
  },
});
const lobby = createLobby({
  play: (session, rival) => play({ mode: "online", seed: session.seed, session, rival }),
  wait() {
    if (document.documentElement.dataset.screen === "menu") return;
    menu.open("online");
    showScreen("menu");
  },
  left: () => openMenu("online"),
  codeChanged: showAddress,
});
const matchMenu = createMatchMenu(pages, {
  describe: () => round && {
    detail: `${round.mode === "online" ? `Against ${round.rival}` : `Map ${round.seed}`}, ${formatClock(activeSystem()?.tacticalState().seconds ?? 0)}`,
    rival: round.mode === "online" ? round.rival : undefined,
    isDecided: visibleOutcome !== undefined,
  },
  restart: playAgain,
  newMap: () => void playNew(),
  leave,
});

const updateMatchOutcome = () => {
  const system = activeSystem();
  const online = round?.mode === "online" ? round.session : undefined;
  const outcome = system?.matchOutcome ?? (online?.outcome?.type === "interrupted" ? "interrupted" : undefined);
  if (outcome === visibleOutcome || !outcome) return;
  // Before the result shows: from then on, what is saved is another tab's.
  saveMatch();
  visibleOutcome = outcome;
  // A menu left open would describe a match that is over.
  closeDialogs();
  requireElement("#play-again").hidden = requireElement("#play-new").hidden = isOnline();
  showMatchOutcome(matchOutcome, outcome, system?.matchSummary, lobby.outcomeDetail(outcome));
  if (outcome !== "interrupted") sound.play(outcome === "victory" ? "victory" : "defeat");
};

requireElement("#play-again").addEventListener("click", playAgain);
requireElement("#play-new").addEventListener("click", () => void playNew());
requireElement("#leave-result").addEventListener("click", leave);
requireElement("#view-board").addEventListener("click", () => { document.documentElement.dataset.result = "aside"; });
requireElement("#view-result").addEventListener("click", () => { document.documentElement.dataset.result = "shown"; });

const { toggleMute } = bindSettings(mapCamera);
const toggleFullscreen = bindFullscreen();

// A finger only counts as a gesture once it lifts, a mouse as soon as it presses.
for (const gesture of ["pointerdown", "pointerup", "keydown"] as const) {
  window.addEventListener(gesture, sound.unlock, { capture: true, passive: true });
}

window.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (event.target instanceof HTMLElement && event.target.closest("input:not([type=range], [type=radio]), select, textarea")) return;
  if (event.code === "KeyN") return toggleMute();
  if (event.code === "KeyF") return toggleFullscreen();
  if (document.documentElement.dataset.screen !== "match") return;
  const panel = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (panel) {
    // The menu names these keys beside what they do.
    if (panel.id === "match-menu" && event.code === "KeyR") matchMenu.requestRestart();
    else if (panel.id === "match-menu" && event.key === "?") {
      panel.close();
      pages.openOverMatch("help");
    // Both keys close as well as open. A question waits for its answer, and Escape is the browser's.
    } else if ((event.code === "KeyP" || event.key === "?") && !panel.matches(".question")) panel.close();
    return;
  }
  if (event.code === "KeyP") matchMenu.open();
  else if (event.key === "?") pages.openOverMatch("help");
  else if (event.code === "KeyR") matchMenu.requestRestart();
  else if (event.code === "Escape" && !unitInput.deselect()) {
    // The browser would go on to close the menu that the same press opened.
    event.preventDefault();
    matchMenu.open();
  }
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
    zoom: () => mapCamera.camera.zoom / DEFAULT_ZOOM,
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
  tacticalMap.update(time);
  renderer.render(scene, mapCamera.camera);
};

let previousFrame = performance.now();
renderer.setAnimationLoop((frame) => {
  const delta = isPaused() ? 0 : Math.min((frame - previousFrame) / 1000, 0.05);
  const isWaiting = round?.mode === "online" && round.session.waiting;
  if (world && !loading) drawFrame(frame, delta, isWaiting || visibleOutcome === "interrupted" ? 0 : delta);
  previousFrame = frame;
});

const invitation = params.get("room");
if (invitation) {
  loadingScreen.open(MODE_NAMES.online, "");
  loadingScreen.show("joining");
  lobby.join(invitation.trim().toUpperCase());
} else {
  openMenu();
  if (params.get("seed")) {
    const seed = Number(params.get("seed")) || 77;
    const saved = savedMatch.read();
    // The address names the match being played, so reloading the page goes on with it.
    if (saved?.seed === seed) resume(saved);
    else void playNew(seed);
  }
}
