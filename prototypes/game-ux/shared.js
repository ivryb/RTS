// PROTOTYPE. What all three directions share: real match data, the words, and the click-through shell.
import { DATA } from "./data.js";
export { DATA };

/** The real name is not chosen yet; the review bar switches between lengths. */
const NAMES = { working: "Working Title", short: "Title", long: "The Longer Working Title" };
const params = new URLSearchParams(location.search);
const state = { name: NAMES[params.get("name")] ?? NAMES.working };

const PATHS = {
  titanium: "M4 9.5 12 4l8 5.5v6L12 20l-8-4.5v-6ZM4 9.5l8 4.5 8-4.5M12 14v6",
  energy: "M13.5 2.5 5 13.5h6l-1 8 9-12h-6.3l.8-7Z",
  squad: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.5 19c.5-3.500 2.500-5.500 5.500-5.500s5 2 5.500 5.500M15.500 5.500a3 3 0 0 1 0 5.500M17 14c2 .7 3.200 2.400 3.500 5",
  moves: "M5 12h13M12.5 6.5 18 12l-5.5 5.5",
  attack: "M12 2.500v5M12 16.500v5M2.500 12h5M16.500 12h5M12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5Z",
  range: "M4 20A16 16 0 0 1 20 4M10.500 20a9.500 9.500 0 0 1 9.500-9.500M20 20h.01",
  hold: "M12 3.500 19 6v5.500c0 4.500-3 7.500-7 9-4-1.500-7-4.500-7-9V6l7-2.500Z",
  menu: "M4 7h16M4 12h16M4 17h16", close: "M6 6l12 12M18 6 6 18", back: "m14.5 5-7 7 7 7", next: "m9.5 5 7 7-7 7",
  skip: "M5 5v14l9-7L5 5ZM18 5v14", copy: "M9 9h11v11H9zM15 9V4H4v11h5", link: "M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1-1",
  stop: "M7 7h10v10H7z", pause: "M8 5v14M16 5v14", sound: "M4 9v6h4l5 4V5L8 9H4ZM16.500 8.500a5 5 0 0 1 0 7",
};
export const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
export const portrait = (kind) => `<img class="portrait" src="../../assets/ui/${kind}-portrait.webp" alt="">`;

/**
 * A real frame of the game filling the screen, with `overlay` in the frame's own pixels: 1280 x 800
 * on desktop, 390 x 844 on a phone. The DATA labels use the same coordinates.
 */
export const world = (shot, overlay = "") => {
  const size = isPhone() ? "phone" : "desktop";
  const [w, h] = isPhone() ? [390, 844] : [1280, 800];
  return `<div class="world" style="--w:${w};--h:${h}"><img src="backdrops/${shot}-${size}.webp" alt=""><div class="overlay">${overlay}</div></div>`;
};
export const isPhone = () => innerWidth < 700;
export const size = () => (isPhone() ? "phone" : "desktop");

const base = `
  * { box-sizing: border-box; margin: 0; } html, body { height: 100%; overflow: hidden; } [hidden] { display: none !important; }
  button, input { font: inherit; color: inherit; } button { cursor: pointer; touch-action: manipulation; }
  body { -webkit-tap-highlight-color: transparent; -webkit-font-smoothing: antialiased; }
  .icon { width: 1.25em; height: 1.25em; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .screen { position: fixed; inset: 0; overflow: hidden; }
  .world { position: absolute; left: 50%; top: 50%; width: calc(var(--w) * 1px); height: calc(var(--h) * 1px); transform: translate(-50%, -50%) scale(var(--fit, 1)); }
  .world > img { position: absolute; inset: 0; width: 100%; height: 100%; } .world > .overlay { position: absolute; inset: 0; }
  #review { position: fixed; z-index: 99; left: 50%; bottom: 8px; transform: translateX(-50%); display: flex; gap: 6px; padding: 5px 8px; border-radius: 9px; background: #fff; color: #111; font: 12px/1.6 system-ui, sans-serif; box-shadow: 0 2px 14px rgb(0 0 0 / 35%); opacity: .35; transition: opacity .15s; }
  #review:hover, #review:focus-within { opacity: 1; } #review select { font: inherit; border: 0; background: none; max-width: 32vw; color: inherit; }`;

/** `screens` is { hex: { menu: (ctx) => html, … }, rts: { … } }. Any element with data-go="lobby" goes there; data-go="rts/menu" also changes game. */
export const mount = ({ screens, enter }) => {
  document.head.insertAdjacentHTML("afterbegin", `<style>${base}</style>`);
  const root = document.body.appendChild(Object.assign(document.createElement("main"), { id: "app" }));
  const at = () => { const [game = "hex", screen = "menu"] = location.hash.slice(1).split("/"); return { game: screens[game] ? game : "hex", screen }; };
  let previous;
  const render = () => {
    const { game, screen } = at();
    const draw = screens[game][screen] ?? screens[game].menu;
    const title = game === "hex" ? `${state.name} Hex` : state.name;
    document.documentElement.dataset.game = game; document.documentElement.dataset.screen = screen;
    root.innerHTML = `<div class="screen">${draw({ game, screen, title, size: size(), previous })}</div>`;
    for (const world of root.querySelectorAll(".world")) world.style.setProperty("--fit", Math.max(innerWidth / world.offsetWidth, innerHeight / world.offsetHeight));
    enter?.({ root, game, screen, title, previous, go });
    previous = screen;
    if (review) review.querySelector("select").value = `${game}/${screen}`;
  };
  const go = (target) => { location.hash = target.includes("/") ? target : `${at().game}/${target}`; };
  let review;
  if (!params.has("clean")) {
    document.body.insertAdjacentHTML("beforeend", `<div id="review"><select aria-label="Screen">${Object.entries(screens).flatMap(([game, all]) =>
      Object.keys(all).map((screen) => `<option value="${game}/${screen}">${game === "hex" ? "Hex" : "RTS"}: ${screen}</option>`)).join("")}</select>
      <select aria-label="Name length">${Object.entries(NAMES).map(([, name]) => `<option ${name === state.name ? "selected" : ""}>${name}</option>`).join("")}</select></div>`);
    review = document.querySelector("#review");
    const [screenSelect, nameSelect] = review.querySelectorAll("select");
    screenSelect.addEventListener("change", () => go(screenSelect.value));
    nameSelect.addEventListener("change", () => { state.name = nameSelect.value; render(); });
  }
  document.addEventListener("click", (event) => { const target = event.target.closest("[data-go]"); if (target) { event.preventDefault(); go(target.dataset.go); } });
  addEventListener("hashchange", render);
  let last = `${innerWidth}`; addEventListener("resize", () => { if (`${innerWidth}` !== last) { last = `${innerWidth}`; render(); } });
  render();
};
