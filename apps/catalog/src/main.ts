import { GAMES, type Game } from "./games";

/** More than this in a row and a panel gets too narrow to show its game. */
const MOST_IN_A_ROW = 3;

// On the dev server, /?games=6 repeats the games to show how a fuller wall holds.
const repeated = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get("games")) : 0;
const games = repeated ? Array.from({ length: repeated }, (_, index) => GAMES[index % GAMES.length]) : GAMES;

const panel = ({ name, path, genre, pitch, clip }: Game, index: number) => {
  // The button stays on the line of the name's last word, so it never wraps to a line of its own.
  const words = name.split(" ");
  return `
  <a class="panel" href="${path}" aria-label="Play ${name}" aria-describedby="pitch-${index}">
    <video muted loop playsinline poster="${clip.poster}" data-clip="${clip.video}" aria-hidden="true"></video>
    <div class="label">
      <h2>${words.slice(0, -1).join(" ")} <span class="last-word">${words.at(-1)}<span class="go" aria-hidden="true">Play<svg viewBox="0 0 16 16"><path d="M3 1.5v13l11-6.5z" fill="currentColor"/></svg></span></span></h2>
      <p id="pitch-${index}"><b>${genre}.</b> ${pitch}</p>
    </div>
  </a>`;
};

// Rows of equal length where the count allows, so four games stand two and two.
const rowCount = Math.ceil(games.length / MOST_IN_A_ROW);
const perRow = Math.ceil(games.length / rowCount);
const rows = Array.from({ length: rowCount }, (_, row) =>
  `<div class="row" style="--row: ${row}">${games.slice(row * perRow, (row + 1) * perRow).map((game, index) => panel(game, row * perRow + index)).join("")}</div>`);

const wall = document.querySelector<HTMLElement>("#wall")!;
wall.style.setProperty("--rows", String(rowCount));
wall.style.setProperty("--per-row", String(perRow));
wall.innerHTML = rows.join("");
// iOS Safari shows a link as pressed (`:active`) only on a page that listens for touches.
wall.addEventListener("touchstart", () => {}, { passive: true });

// A clip is fetched whole and played from memory. Our host answers a request for a part of a file
// with all of it, and Safari, which asks for a video in parts, then plays nothing.
const fetched = new Map<HTMLVideoElement, Promise<void>>();
const fetchClip = async (video: HTMLVideoElement) => {
  const response = await fetch(video.dataset.clip!);
  video.src = URL.createObjectURL(await response.blob());
};

// A clip plays only while it is on screen in a tab that is in view, and is fetched only then. It
// never plays for people who asked for less motion: they keep the poster and are spared the download.
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const onScreen = new Set<HTMLVideoElement>();
  const update = async (video: HTMLVideoElement) => {
    const wanted = () => onScreen.has(video) && !document.hidden;
    if (!wanted()) return video.pause();
    if (!fetched.has(video)) fetched.set(video, fetchClip(video));
    try {
      await fetched.get(video);
      if (wanted()) await video.play();
    } catch {
      // Without its clip, or in a browser that refuses to start one, as an iPhone in Low Power Mode does, the poster stays.
    }
  };
  const watcher = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const video = target as HTMLVideoElement;
      if (isIntersecting) onScreen.add(video);
      else onScreen.delete(video);
      void update(video);
    }
  }, { threshold: 0.35 });
  const videos = wall.querySelectorAll("video");
  videos.forEach((video) => watcher.observe(video));
  document.addEventListener("visibilitychange", () => videos.forEach((video) => void update(video)));
}
