import * as THREE from "three";
import { loadModels } from "./dune77/view/models";
import { createStage } from "./dune77/view/stage";
import { createLocalSession, Match } from "./match";
import { Hud, type MatchMode } from "./ui/hud";
import { PORTRAITS } from "./ui/portraits";
import "./ui/hud.css";

const requireElement = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};

const canvas = requireElement<HTMLCanvasElement>("#board");
const loading = requireElement("#loading");
const params = new URLSearchParams(location.search);
let seed = Number(params.get("seed")) || 77;
let mode: MatchMode = params.get("mode") === "hotseat" ? "hotseat" : "ai";

const { renderer, scene } = createStage(canvas);

/** The Solar Array has no painted portrait, so its model poses for one in the others' framing. */
const photographSolarArray = (models: Awaited<ReturnType<typeof loadModels>>) => {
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
  const models = await loadModels();
  photographSolarArray(models);
  let match: Match | undefined;

  const resize = () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    match?.view.camera.resize();
  };
  resize();
  window.addEventListener("resize", resize);

  const play = async () => {
    loading.hidden = false;
    history.replaceState(null, "", `?${new URLSearchParams({ seed: String(seed), mode })}`);
    match?.dispose();
    match = new Match({
      session: createLocalSession(seed, mode), mode, canvas, labels: requireElement("#labels"), models, hud,
    });
    scene.add(match.view.scene);
    await match.view.ready;
    loading.hidden = true;
  };
  const hud = new Hud({
    advance: () => match?.advance(),
    nextReady: () => match?.nextReady(),
    setMode: (next) => {
      if (next === mode) return;
      mode = next;
      void play();
    },
    newMap: () => {
      // Seeds stay short enough to read out to someone else.
      seed = 1 + Math.floor(Math.random() * 9999);
      void play();
    },
    restart: () => void play(),
  });

  window.addEventListener("keydown", (event) => {
    if (!match || event.metaKey || event.ctrlKey || event.altKey) return;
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
    // After a stall the match resumes where it was instead of jumping ahead.
    const seconds = Math.min(0.1, (now - last) / 1000);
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
