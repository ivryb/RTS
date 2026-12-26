import type { Page } from "@playwright/test";
import type { UnitSystem } from "../../src/unitSystem";

/** The match state the game's `?verify=1` hook reports: whatever `UnitSystem.inspect` returns. */
export type MatchSnapshot = ReturnType<UnitSystem["inspect"]>;
export type BuildingSnapshot = MatchSnapshot["buildings"][number];

declare global {
  interface Window {
    __dune77?: {
      ready: () => Promise<void>;
      inspect: () => MatchSnapshot | null;
      /** Centres the camera on a ground point; zoom 1 is the default view. Framing only, never an order. */
      view: (x: number, z: number, zoom?: number) => void;
      zoom: () => number;
      programs: () => string[];
      project: (x: number, z: number, y?: number) => {
        x: number;
        y: number;
        behind: boolean;
      };
      minimap: (x: number, z: number) => { x: number; y: number } | undefined;
    };
  }
}

/** Opens a deterministic match with the read-only verify hook enabled, from its start also where one was played before.
 * Waits until the match has loaded, otherwise raycast picking silently misses buildings that
 * have no presentation yet.
 * `light` draws no shadows, rocks, vegetation or antialiasing and shows a "Light render" tag
 * in the bottom right corner; the verify-dune77 skill says when a spec needs `{ render: "full" }`.
 * `titanium` starts every Titanium Deposit at that amount, so a spec can mine one out, and
 * `stockpile` starts the player with that much to spend. `army` gives both sides that many more
 * Ghostrunners at the start. The enemy only stands there unless the
 * spec passes `{ ai: true }`, so a slow spec is not attacked halfway. The whole map is in view
 * unless the spec passes `{ fog: true }`, as players have it. */
export async function openGame(
  page: Page,
  seed = 77,
  { render = "light", titanium, stockpile, army, ai = false, fog = false }:
    { render?: "light" | "full"; titanium?: number; stockpile?: number; army?: number; ai?: boolean; fog?: boolean } = {},
) {
  const query = new URLSearchParams({ seed: String(seed), verify: "1" });
  if (render === "light") query.set("render", "light");
  if (titanium !== undefined) query.set("titanium", String(titanium));
  if (stockpile !== undefined) query.set("stockpile", String(stockpile));
  if (army !== undefined) query.set("army", String(army));
  if (!ai) query.set("ai", "off");
  if (!fog) query.set("fog", "off");
  if (page.url() !== "about:blank") {
    // A match left here would go on, or ask before it is replaced. The catalog has none, and lets it be dropped.
    await page.goto("./");
    await page.evaluate(() => localStorage.removeItem("dune77.match"));
  }
  await page.goto(`./rts/?${query}`);
  await page.waitForFunction(() => Boolean(window.__dune77));
  await page.evaluate(() => window.__dune77!.ready());
}

/** How far the view is zoomed in, where 1 is how a match opens. */
export const zoomLevel = (page: Page) => page.evaluate(() => window.__dune77!.zoom());

/** Opens Settings or How to play over a match, the way a mouse does. */
export async function openMatchPage(page: Page, name: "settings" | "help") {
  await page.click("#open-menu");
  await page.click(`[data-item="${name}"]`);
}

export const snapshot = (page: Page) =>
  page.evaluate(() => window.__dune77!.inspect()!);

export async function waitForSnapshot(
  page: Page,
  predicate: (snapshot: MatchSnapshot) => boolean,
  timeout = 20_000,
) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const current = await snapshot(page);
    if (predicate(current)) return current;
    if (Date.now() > deadline) throw new Error("waitForSnapshot timed out");
    await page.waitForTimeout(250);
  }
}

/** Projects world coordinates to screen pixels.
 * y is height above the terrain surface at (x, z), default terrain level. */
export const screenPoint = (page: Page, x: number, z: number, y = 0) =>
  page.evaluate(([wx, wz, wy]) => window.__dune77!.project(wx, wz, wy), [x, z, y]);

/** Projects world coordinates to viewport pixels on the minimap, using the map's real size. */
export async function minimapPoint(page: Page, x: number, z: number) {
  const point = await page.evaluate(([wx, wz]) => window.__dune77!.minimap(wx, wz), [x, z]);
  if (!point) throw new Error("minimapPoint: no map is loaded");
  return point;
}

export async function clickWorld(
  page: Page,
  x: number,
  z: number,
  options: { y?: number; button?: "left" | "right" } = {},
) {
  const point = await screenPoint(page, x, z, options.y ?? 1);
  await page.mouse.click(point.x, point.y, { button: options.button ?? "left" });
}

const ENTITY_CLICK_HEIGHTS = [1.1, 2.5, 4, 6, 8];
/** Finer steps for a Scout Drone at work, which hovers over its site: a click that misses its hull selects the site beneath it. */
const WORKING_DRONE_CLICK_HEIGHTS = [1.1, 1.8, 2.5, 3.2, 4, 4.8, 5.6, 6.4, 7.2, 8];

/** Left-clicks an entity by id through the real canvas input path.
 * The ray must hit a unit's click cylinder or a building's visible model, and the
 * nearest hit wins, so it retries from low to tall and confirms via inspect().selected.
 * A Scout Drone at work has risen over its site and leant in to it, so it is clicked
 * where it is seen: 0.6 m behind its nose. */
export async function clickEntity(page: Page, id: string) {
  const working = await page.evaluate(
    (entityId) => Boolean(window.__dune77!.inspect()!.units.find((unit) => unit.id === entityId)?.buildingWork),
    id,
  );
  for (const y of working ? WORKING_DRONE_CLICK_HEIGHTS : ENTITY_CLICK_HEIGHTS) {
    const point = await page.evaluate(([entityId, height]) => {
      const snap = window.__dune77!.inspect()!;
      const unit = snap.units.find((candidate) => candidate.id === entityId);
      const entity = unit ?? snap.buildings.find((building) => building.id === entityId);
      if (!entity) return null;
      const nose = unit?.buildingWork?.from;
      if (!nose) return window.__dune77!.project(entity.x, entity.z, height);
      const back = 0.6 / (Math.hypot(entity.x - nose[0], entity.z - nose[2]) || 1);
      return window.__dune77!.project(nose[0] + (entity.x - nose[0]) * back, nose[2] + (entity.z - nose[2]) * back, height);
    }, [id, y] as const);
    if (!point) throw new Error(`clickEntity: unknown entity ${id}`);
    await page.mouse.click(point.x, point.y);
    const selected = await page.evaluate(() => window.__dune77!.inspect()!.selected);
    if (selected.unitIds.includes(id) || selected.buildingIds.includes(id)) return;
  }
  throw new Error(`clickEntity: could not select ${id}`);
}

/** Drag-selects specific units by id. The camera's screen axes are world diagonals,
 * so the box is computed in screen space around the projected unit positions. */
export async function dragSelectUnits(page: Page, ids: string[]) {
  const points = await page.evaluate((wanted) => {
    const snap = window.__dune77!.inspect()!;
    return wanted.flatMap((id) => {
      const unit = snap.units.find((candidate) => candidate.id === id);
      return unit ? [window.__dune77!.project(unit.x, unit.z, 1.1)] : [];
    });
  }, ids);
  if (points.length !== ids.length) {
    throw new Error(`dragSelectUnits: missing units, wanted [${ids}]`);
  }
  const margin = 12;
  const left = Math.min(...points.map((point) => point.x)) - margin;
  const right = Math.max(...points.map((point) => point.x)) + margin;
  const top = Math.min(...points.map((point) => point.y)) - margin;
  const bottom = Math.max(...points.map((point) => point.y)) + margin;
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(right, bottom, { steps: 8 });
  await page.mouse.up();
}
