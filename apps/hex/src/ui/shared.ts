import type { PieceKind } from "../dune77/pieces";
import type { Owner } from "../dune77/state";

/** Pictures of the models, which `tools/unit-pictures/` renders. */
export const PICTURES: Record<PieceKind, string> = {
  "scout-drone": new URL("../../../../assets/ui/units/scout-drone.webp", import.meta.url).href,
  ghostrunner: new URL("../../../../assets/ui/units/ghostrunner.webp", import.meta.url).href,
  hornet: new URL("../../../../assets/ui/units/hornet.webp", import.meta.url).href,
  behemoth: new URL("../../../../assets/ui/units/behemoth.webp", import.meta.url).href,
  "command-center": new URL("../../../../assets/ui/units/command-center.webp", import.meta.url).href,
  turret: new URL("../../../../assets/ui/units/turret.webp", import.meta.url).href,
  "solar-array": new URL("../../../../assets/ui/units/solar-array.webp", import.meta.url).href,
};

/** Matches this browser runs itself. */
export type LocalMode = "ai" | "hotseat";
export type MatchMode = LocalMode | "online";
export const MODE_NAMES: Record<MatchMode, string> = { ai: "Against AI", hotseat: "Two players", online: "Online" };

/**
 * Which colour an owner has here. Online and against the AI you are always the teal side; two players
 * at one screen keep a colour each, or the board would change colours with every turn.
 */
export const sideOf = (owner: Owner, mode: MatchMode, viewer: Owner) => (owner === (mode === "hotseat" ? 0 : viewer) ? "you" : "foe");

export const requireElement = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};

const isTouch = matchMedia("(pointer: coarse)").matches;
/** What this device calls pressing something. */
export const PRESS = isTouch ? "Tap" : "Click";

/** Player names come from other people. */
export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
