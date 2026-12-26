import {
  UNIT_DEFINITIONS,
  type UnitDefinition,
  type UnitKind,
} from "./sim/unitDefinitions";

export type { UnitKind } from "./sim/unitDefinitions";

export interface UnitPresentationDefinition extends UnitDefinition {
  name: string;
  /** A cut-out picture of the model, which `tools/unit-pictures/` renders. */
  picture: string;
}

export const UNIT_CATALOG: Record<UnitKind, UnitPresentationDefinition> = {
  ghostrunner: {
    ...UNIT_DEFINITIONS.ghostrunner,
    name: "Ghostrunner",
    picture: new URL("../assets/ui/units/ghostrunner.webp", import.meta.url).href,
  },
  "scout-drone": {
    ...UNIT_DEFINITIONS["scout-drone"],
    name: "Scout Drone",
    picture: new URL("../assets/ui/units/scout-drone.webp", import.meta.url).href,
  },
  behemoth: {
    ...UNIT_DEFINITIONS.behemoth,
    name: "Behemoth",
    picture: new URL("../assets/ui/units/behemoth.webp", import.meta.url).href,
  },
  hornet: {
    ...UNIT_DEFINITIONS.hornet,
    name: "Hornet",
    picture: new URL("../assets/ui/units/hornet.webp", import.meta.url).href,
  },
};
