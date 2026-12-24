import { GAMES, type Game, type Mode } from "./games";

const icon = (paths: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;

const MODES: Record<Mode, { label: string; icon: string }> = {
  ai: { label: "Versus AI", icon: icon('<path d="M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>') },
  online: { label: "1v1 online", icon: icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18"/>') },
  hotseat: { label: "Hotseat", icon: icon('<circle cx="8" cy="8" r="3.5"/><circle cx="16" cy="8" r="3.5"/><path d="M2 20c0-7 12-7 12 0M14 14.5c4-1.5 8 .5 8 5.5"/>') },
};

const gameEntry = ({ title, path, genre, summary, modes, art }: Game, index: number) => {
  const loading = index === 0 ? "eager" : "lazy";
  return `
  <article class="game ${art.ground ? "on-sand" : "on-rock"}" style="--focus: ${art.focus}">
    <div class="scene">
      ${art.ground ? `<img class="ground" src="${art.ground}" alt="" loading="${loading}" />` : ""}
      <h2>${title}</h2>
      <img class="cutout" src="${art.cutout}" alt="${art.alt}" loading="${loading}" />
    </div>
    <div class="brief">
      <p class="genre">${genre}</p>
      <p class="summary">${summary}</p>
      <ul class="modes">${modes.map((mode) => `<li>${MODES[mode].icon}${MODES[mode].label}</li>`).join("")}</ul>
      <a class="play" href="${path}"><span>Play ${title}</span></a>
    </div>
  </article>`;
};

document.querySelector("#games")!.innerHTML = GAMES.map(gameEntry).join("");

const fitTitles = () => {
  for (const title of document.querySelectorAll("h2")) {
    title.style.setProperty("--ems", String(title.offsetWidth / parseFloat(getComputedStyle(title).fontSize)));
  }
};

// WebKit can run this module before the stylesheet arrives, when a title still measures as plain text.
const styles = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')!;
if (!styles.sheet) await new Promise((loaded) => styles.addEventListener("load", loaded));
fitTitles();
// Again once the web font replaces the fallback; if it never arrives, the first fit stands.
document.fonts.load("1em Anybody").then(fitTitles, () => {});
