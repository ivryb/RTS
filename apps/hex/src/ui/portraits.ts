import type { PieceKind } from "../dune77/pieces";

/** Every kind but the Solar Array has a painted portrait; `main.ts` renders that one from its model. */
export const PORTRAITS: Record<PieceKind, string> = {
  "scout-drone": new URL("../../../../assets/ui/scout-drone-portrait.webp", import.meta.url).href,
  ghostrunner: new URL("../../../../assets/ui/ghostrunner-portrait.webp", import.meta.url).href,
  hornet: new URL("../../../../assets/ui/hornet-portrait.webp", import.meta.url).href,
  behemoth: new URL("../../../../assets/ui/behemoth-portrait.webp", import.meta.url).href,
  "command-center": new URL("../../../../assets/ui/command-center-portrait.webp", import.meta.url).href,
  turret: new URL("../../../../assets/ui/turret-portrait.webp", import.meta.url).href,
  "solar-array": "",
};
