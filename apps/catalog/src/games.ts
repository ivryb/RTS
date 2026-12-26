import { GAME_TITLE } from "@dune77/game-ui/title";
import armyUrl from "../art/dune77-army.webp";
import groundUrl from "../art/dune77-ground.webp";
import boardUrl from "../art/hex-board.webp";

export type Mode = "ai" | "online" | "hotseat";

export interface Game {
  readonly title: string;
  readonly path: `/${string}/`;
  readonly genre: string;
  readonly summary: string;
  readonly modes: readonly Mode[];
  readonly art: {
    /** Opaque scene behind the title. Without one, the cutout stands on the page's dark rock. */
    readonly ground?: string;
    /** Transparent layer in front of the title, framed exactly like the ground. */
    readonly cutout: string;
    readonly alt: string;
    /** Which part narrower screens keep, as a CSS horizontal position. */
    readonly focus: string;
  };
}

/** The catalog, in page order. Adding a game is adding an entry. */
export const GAMES: readonly Game[] = [
  {
    title: GAME_TITLE,
    path: "/rts/",
    genre: "Real-time strategy",
    summary: "Scout for titanium, raise a base, and break the enemy’s before they break yours.",
    modes: ["ai", "online"],
    art: {
      ground: groundUrl,
      cutout: armyUrl,
      alt: "Ghostrunners, Hornets and Behemoths advance across the sand from a Command Center under a red cliff.",
      focus: "78%",
    },
  },
  {
    title: `${GAME_TITLE} Hex`,
    path: "/hex/",
    genre: "Turn-based tactics",
    summary: "The same war, one turn at a time. Move your squads across the mesas, hold the high ground, and strike from cover.",
    modes: ["ai", "hotseat", "online"],
    art: {
      cutout: boardUrl,
      alt: "Squads of Ghostrunners, Hornets and Behemoths close in on a base across a board of hexes and red rock.",
      focus: "62%",
    },
  },
];
