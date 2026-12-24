import * as THREE from "three";
import { loadModels, type Models } from "./dune77/view/models";
import { createStage } from "./dune77/view/stage";
import { createLocalSession, Match } from "./match";
import { createLobby } from "./online/lobby";
import type { OnlineSession } from "./online/session";
import { Hud, requireElement, type LocalMode } from "./ui/hud";
import { PORTRAITS } from "./ui/portraits";
import "./ui/hud.css";

const canvas = requireElement<HTMLCanvasElement>("#board");
const loading = requireElement("#loading");
const params = new URLSearchParams(location.search);
let seed = Number(params.get("seed")) || 77;
let mode: LocalMode = params.get("mode") === "hotseat" ? "hotseat" : "ai";

const { renderer, scene } = createStage(canvas);

/** The Solar Array has no painted portrait, so its model poses for one in the others' framing. */
const photographSolarArray = (models: Models) => {
  const size = 384;
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x141414);
  const key = new THREE.DirectionalLight(0xfff0dc, 3.4);
  key.position.set(-3, 6, 5);
  studio.add(new THREE.HemisphereLight(0xffffff, 0x54504a, 1.5), key, models.piece("solar-array").root);
  const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 50);
  camera.position.set(3.7, 4.4, 5.6);
  camera.lookAt(0, 0.38, 0);
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.render(studio, camera);
  PORTRAITS["solar-array"] = canvas.toDataURL("image/webp", 0.9);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
};

const start = async () => {
  let match: Match | undefined;
  /** The match to show instead of the local one. */
  let online: OnlineSession | undefined;

  const showAddress = () => {
    const query: Record<string, string> = lobby.code ? { room: lobby.code } : { seed: String(seed), mode };
    history.replaceState(null, "", `?${new URLSearchParams(query)}`);
  };
  const lobby = createLobby({
    play: (session) => {
      online = session;
      void play();
    },
    changed: () => match?.refresh(),
    roomChanged: () => {
      showAddress();
      if (lobby.code || !online) return;
      online = undefined;
      void play();
    },
  });
  const play = async () => {
    // A player who returns to a match is in it before the models have loaded.
    if (!models) return;
    loading.hidden = false;
    // Behind an open invitation the address keeps its code, for a reload.
    if (match || !invitation) showAddress();
    match?.dispose();
    const current = match = new Match({
      session: online ?? createLocalSession(seed, mode), mode: online ? "online" : mode,
      canvas, labels: requireElement("#labels"), models, hud,
    });
    scene.add(current.view.scene);
    await current.view.ready;
    if (match === current) loading.hidden = true;
  };
  const hud = new Hud({
    advance: () => match?.advance(),
    nextReady: () => match?.nextReady(),
    setMode: (next) => {
      if (next === mode) return;
      mode = next;
      void play();
    },
    playOnline: () => lobby.open(),
    newMap: () => {
      // Seeds stay short enough to read out to someone else.
      seed = 1 + Math.floor(Math.random() * 9999);
      void play();
    },
    restart: () => void play(),
  });
  let models: Models | undefined;
  const invitation = params.get("room");
  if (invitation) lobby.open(invitation);
  models = await loadModels();
  photographSolarArray(models);

  const resize = () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    match?.view.camera.resize();
  };
  resize();
  window.addEventListener("resize", resize);

  window.addEventListener("keydown", (event) => {
    if (!match || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]")) return;
    if (event.code === "Space" || event.code === "Enter") { if (!event.repeat) match.advance(); }
    else if (event.code === "Tab") match.nextReady();
    else if (event.code === "Escape") match.cancel();
    else if (/^Digit[1-9]$/.test(event.code)) hud.runAction(Number(event.code.slice(5)) - 1);
    else return;
    event.preventDefault();
  });

  await play();
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    // After a stall the match resumes where it was instead of jumping ahead. A slow computer's frames
    // are no stall: cut short, they would play the opponent's turn in slow motion.
    const seconds = Math.min(0.5, (now - last) / 1000);
    last = now;
    match!.update(seconds);
    renderer.render(scene, match!.view.camera.camera);
  });

  // For capture and verification scripts; inert without ?verify.
  if (params.has("verify")) Object.assign(window, { __hex: { get match() { return match; } } });
};

start().catch((error: unknown) => {
  console.error(error);
  loading.textContent = "The battlefield could not be loaded. Reload the page to try again.";
});
