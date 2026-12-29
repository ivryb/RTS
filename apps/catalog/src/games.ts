import hexPoster from "../media/hex.jpg";
import hexVideo from "../media/hex.mp4";
import rtsPoster from "../media/rts.jpg";
import rtsVideo from "../media/rts.mp4";

export interface Game {
  readonly name: string;
  readonly path: `/${string}/`;
  /** Shown in bold before the pitch. */
  readonly genre: string;
  readonly pitch: string;
  /** A silent loop of the game being played. The poster is a frame of it, shown until the clip plays
   *  and instead of it for people who asked for less motion. */
  readonly clip: { readonly video: string; readonly poster: string };
}

/** The catalog, in page order. Adding a game is adding an entry. */
export const GAMES: readonly Game[] = [
  {
    name: "RTS",
    path: "/rts/",
    genre: "Real-time strategy",
    pitch: "Mine titanium, build a base, raise an army and flatten theirs before they flatten yours.",
    clip: { video: rtsVideo, poster: rtsPoster },
  },
  {
    name: "Hex",
    path: "/hex/",
    genre: "Turn-based tactics",
    pitch: "Take turns moving squads across a hex board. Hold the high ground and strike first.",
    clip: { video: hexVideo, poster: hexPoster },
  },
];
