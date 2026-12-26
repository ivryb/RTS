import type { BuildingKind } from "./sim/units";

export interface BuildingPresentationDefinition {
  name: string;
  /** A cut-out picture of the model, which `tools/unit-pictures/` renders. */
  picture: string;
  defaultRotation: number;
}

export const BUILDING_CATALOG: Record<BuildingKind, BuildingPresentationDefinition> = {
  "command-center": { name: "Command Center", picture: new URL("../assets/ui/units/command-center.webp", import.meta.url).href, defaultRotation: Math.PI / 4 },
  turret: { name: "Turret", picture: new URL("../assets/ui/units/turret.webp", import.meta.url).href, defaultRotation: 0 },
};
