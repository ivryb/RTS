import { ask } from "@dune77/game-ui/ask";
import { drawIcons } from "@dune77/game-ui/icons";
import { bindFullscreen } from "../../../src/fullscreen";
import { nextPaint } from "../../../src/loadingScreen";
import { loadModels, type Models } from "./dune77/view/models";
import { createStage } from "./dune77/view/stage";
import { createLocalSession, savedMatch, type SavedMatch } from "./localMatch";
import { Match } from "./match";
import { createLobby } from "./online/lobby";
import type { OnlineSession } from "./online/session";
import { fillHelp } from "./ui/help";
import { Hud } from "./ui/hud";
import { createLoadingScreen } from "./ui/loading";
import { createMatchMenu } from "./ui/matchMenu";
import { createMenu } from "./ui/menu";
import { MODE_NAMES, requireElement, type LocalMode, type MatchMode } from "./ui/shared";
import { createTips } from "./ui/tips";

/** What is being played: a map in this browser, or a match that a server runs. */
type Round =
  | { readonly mode: LocalMode; readonly seed: number }
  | { readonly mode: "online"; readonly session: OnlineSession; readonly rival: string };

/** Presses meant for End turn, in milliseconds after it, must not start the other player's turn. */
const HANDOVER_PAUSE_MS = 600;
/** Loading the models takes most of the wait; the rest is building one board. */
const MODELS_SHARE = 0.7;

const canvas = requireElement<HTMLCanvasElement>("#board");
const params = new URLSearchParams(location.search);
const { renderer, scene } = createStage(canvas);

drawIcons();
fillHelp();
bindFullscreen();

let round: Round | undefined;
let match: Match | undefined;

const showScreen = (screen: "menu" | "loading" | "match") => { document.documentElement.dataset.screen = screen; };
/** The address leads back to the same map or online match, also after a reload. */
const showAddress = () => {
  // The rest of the address stays, such as what a verify script asks for.
  const query = new URLSearchParams(location.search);
  for (const name of ["room", "seed", "mode"]) query.delete(name);
  if (lobby.code) query.set("room", lobby.code);
  else if (round && round.mode !== "online") {
    query.set("seed", String(round.seed));
    query.set("mode", round.mode);
  }
  history.replaceState(null, "", `${location.pathname}${query.size > 0 ? `?${query}` : ""}`);
};
/** Short enough to read out to someone else. */
const randomSeed = () => 1 + Math.floor(Math.random() * 9999);

const loading = createLoadingScreen();
let modelsShare = 0;
let models: Promise<Models> | undefined;
/** Starts with the page, so that they are mostly there once the player has picked a mode. */
const fetchModels = () => models ??= loadModels((share) => {
  modelsShare = share;
  if (round && !match) loading.show("Loading models", share * MODELS_SHARE);
}).catch((error: unknown) => {
  models = undefined;
  throw error;
});

/** Whatever was open spoke about the screen before. A question counts as answered with no. */
const closeDialogs = () => {
  for (const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
};
const endMatch = () => {
  match?.dispose();
  match = undefined;
};

/** Plays a round from its start, or from where it was saved. */
const play = async (next: Round, saved?: SavedMatch) => {
  closeDialogs();
  round = next;
  endMatch();
  if (next.mode !== "online" && !saved) savedMatch.clear();
  showAddress();
  loading.open(MODE_NAMES[next.mode], `Map ${next.mode === "online" ? next.session.getSnapshot().state.map.seed : next.seed}`);
  loading.show("Loading models", modelsShare * MODELS_SHARE);
  showScreen("loading");
  try {
    const loaded = await fetchModels();
    if (round !== next) return;
    loading.show("Building terrain", MODELS_SHARE);
    // Building the board blocks the page for a moment, so its name must be on screen before.
    await nextPaint();
    if (round !== next) return;
    const current = match = new Match({
      session: next.mode === "online" ? next.session : createLocalSession(next.seed, next.mode, saved?.snapshot),
      mode: next.mode, rival: next.mode === "online" ? next.rival : "The enemy",
      canvas, labels: requireElement("#labels"), models: loaded, hud, tips, onHandover: handOver,
    });
    scene.add(current.view.scene);
    loading.show("Placing units", 0.85);
    await current.view.ready;
    if (match !== current) return;
    await loading.close();
    if (match === current) showScreen("match");
  } catch (error) {
    if (round !== next) return;
    console.error(error);
    const again = await ask({
      title: "The match did not load",
      text: `Check your connection, then try again.${next.mode === "online" ? ` Leaving gives ${next.rival} the win.` : ""}`,
      cancel: "Main menu", confirm: "Try again", tone: "go",
    });
    if (round !== next) return;
    // The address leads back here, and an online session cannot be used twice.
    if (again) location.reload();
    else leave();
  }
};
/** Starts a match on this device in place of the unfinished one, if the player lets that go. */
const playNew = async (mode: LocalMode, seed = randomSeed()) => {
  const saved = savedMatch.read();
  if (!saved || await ask({
    title: "Start a new match?", text: `Your match on turn ${saved.snapshot.state.turn} will be lost.`,
    cancel: match ? "Keep playing" : "Cancel", confirm: "New match", tone: "stop",
  })) void play({ mode, seed });
};
const resume = (saved: SavedMatch) => void play({ mode: saved.mode, seed: saved.snapshot.state.map.seed }, saved);
const newMap = () => {
  if (round && round.mode !== "online") void playNew(round.mode);
};

const openMenu = (mode?: MatchMode) => {
  closeDialogs();
  menu.open(mode);
  round = undefined;
  endMatch();
  showAddress();
  showScreen("menu");
};
/** Out of the match, and out of its room if it was online. */
const leave = () => {
  if (lobby.code) lobby.leave();
  else openMenu(round?.mode);
};

const menu = createMenu({
  lastMatch: () => {
    const saved = savedMatch.read();
    return saved && `${MODE_NAMES[saved.mode]}, turn ${saved.snapshot.state.turn}`;
  },
  play: (mode) => void playNew(mode),
  resume: () => {
    const saved = savedMatch.read();
    if (saved) resume(saved);
    // Another tab has finished it.
    else menu.open();
  },
});
const tips = createTips();
const lobby = createLobby({
  play: (session, rival) => void play({ mode: "online", session, rival }),
  changed: () => match?.refresh(),
  wait: () => {
    menu.open("online");
    showScreen("menu");
  },
  left: () => openMenu("online"),
  codeChanged: showAddress,
});
const hud = new Hud({
  advance: () => match?.advance(),
  nextReady: () => match?.nextReady(),
  attack: () => match?.attack(),
  cancel: () => match?.cancel(),
  visit: (deed) => match?.visit(deed),
  playAgain: () => { if (round && round.mode !== "online") void playNew(round.mode, round.seed); },
  newMap,
  leave,
});
const matchMenu = createMatchMenu({
  describe: () => match && round && {
    mode: MODE_NAMES[round.mode], isOnline: round.mode === "online",
    detail: round.mode === "online" ? `Against ${round.rival}, turn ${match.turn}` : `Map ${round.seed}, turn ${match.turn}`,
    loss: round.mode === "online" && !match.isDecided ? `Leaving gives ${round.rival} the win.` : undefined,
  },
  newMap,
  leave,
});

const handover = requireElement<HTMLDialogElement>("#handover");
let handedOverAt = 0;
const handOver = (owner: number) => {
  requireElement("#handover-title").textContent = `Player ${owner + 1}’s turn`;
  handover.dataset.side = owner === 0 ? "you" : "foe";
  handedOverAt = performance.now();
  handover.showModal();
};
requireElement("#start-turn").addEventListener("click", () => {
  if (performance.now() - handedOverAt > HANDOVER_PAUSE_MS) handover.close();
});
handover.addEventListener("cancel", (event) => event.preventDefault());
// Chromium lets a second Escape past `cancel`.
handover.addEventListener("keydown", (event) => { if (event.key === "Escape") event.preventDefault(); });

/** Whether a panel lies over the match, which waits for it to close. The device changing hands is part of the match. */
const isInterrupted = () => document.querySelector("dialog[open]:not(#handover)") !== null;

const resize = () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  match?.view.camera.resize();
};
resize();
window.addEventListener("resize", resize);

window.addEventListener("keydown", (event) => {
  if (!match || document.documentElement.dataset.screen !== "match") return;
  if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]")) return;
  if (event.code === "Space" || event.code === "Enter") {
    // Whoever walks the buttons with Tab presses the one they are on. A closed dialog's button keeps the
    // focus for another frame.
    if (event.target instanceof HTMLButtonElement && event.target.checkVisibility()) return;
    match.advance();
  } else if (event.code === "KeyN") match.nextReady();
  else if (event.code === "Escape") {
    if (!match.cancel()) matchMenu.open();
  } else if (/^Digit[1-9]$/.test(event.code)) hud.runAction(Number(event.code.slice(5)) - 1);
  else return;
  event.preventDefault();
});
// After a click the keys belong to the match again; a button that kept the focus would take Space for
// itself. Before the click is handled, or a dialog it opens would hand the focus back.
document.addEventListener("click", (event) => {
  if (event.detail > 0) document.activeElement?.closest<HTMLElement>("#hud button")?.blur();
}, true);

let last = performance.now();
renderer.setAnimationLoop((now) => {
  // After a stall the match resumes where it was instead of jumping ahead. A slow computer's frames
  // are no stall: cut short, they would play the opponent's turn in slow motion.
  const seconds = Math.min(0.5, (now - last) / 1000);
  last = now;
  if (!match) return;
  if (!isInterrupted()) match.update(seconds);
  renderer.render(scene, match.view.camera.camera);
});

// For capture and verification scripts; inert without ?verify.
if (params.has("verify")) Object.assign(window, { __hex: { get match() { return match; } } });

// A failure shows once a match needs them.
fetchModels().catch(() => {});
const invitation = params.get("room");
const mode = params.get("mode") === "hotseat" ? "hotseat" : "ai";
if (invitation) {
  loading.open(MODE_NAMES.online, "");
  loading.show("Joining the match", 0);
  lobby.join(invitation);
} else {
  openMenu();
  if (params.has("seed")) {
    const seed = Number(params.get("seed")) || undefined;
    const saved = savedMatch.read();
    // The address names the match being played, so reloading the page goes on with it.
    if (saved?.mode === mode && saved.snapshot.state.map.seed === seed) resume(saved);
    else void playNew(mode, seed);
  }
}
