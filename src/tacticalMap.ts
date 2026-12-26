import * as THREE from "three";
import type { MapCamera } from "./camera";
import { formatClock } from "./matchOutcome";
import { sampleHeight, type GeneratedMap } from "./map";
import { FOG_CELLS, FOG_SPAN, type FogOfWar } from "./sim/fogOfWar";
import type { UnitInput } from "./unitInput";
import type { UnitSystem } from "./unitSystem";

// Same orientation as the isometric camera: +X goes right/down, +Z left/down.
export const worldToMap = (x: number, z: number, size: number) => ({
  x: .5 + (x - z) / (2 * size),
  y: .5 + (x + z) / (2 * size),
});
export const mapToWorld = (x: number, y: number, size: number) => ({
  x: (x + y - 1) * size,
  z: (y - x) * size,
});

// Canvas pixels between the canvas edge and the drawn map.
const MAP_INSET = 10;
/** A click this close to a deposit's triangle, in canvas pixels, means the deposit. */
const DEPOSIT_REACH = 10;
/** The ground at its most common brightness, as red, green and blue. */
const SAND = [150, 106, 66];
/** Red, green, blue and opacity over an unexplored, an explored and a visible cell. */
const FOG_PIXELS = [[14, 11, 9, 255], [14, 11, 9, 140], [14, 11, 9, 0]];

export class TacticalMap {
  private readonly context: CanvasRenderingContext2D;
  private readonly terrain = document.createElement("canvas");
  private readonly raycaster = new THREE.Raycaster();
  private readonly point = new THREE.Vector3();
  private map?: GeneratedMap;
  private system?: UnitSystem;
  private readonly fog = document.createElement("canvas");
  private fogImage?: ImageData;
  private fogRevision = -1;
  private nextUpdate = 0;
  private readonly allyColor: string;
  private readonly enemyColor: string;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: MapCamera,
    private readonly clock: HTMLElement,
    private readonly count: HTMLElement,
    private readonly orders: Pick<UnitInput, "issueAt" | "orderAt">,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Tactical map requires a 2D canvas");
    this.context = context;
    // The interface's own colours for the two sides, which its stylesheet defines.
    const tokens = getComputedStyle(document.documentElement);
    this.allyColor = tokens.getPropertyValue("--you").trim();
    this.enemyColor = tokens.getPropertyValue("--foe").trim();
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 && event.button !== 2) return;
      const point = this.pointerPoint(event);
      if (!point) return;
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      // An armed order takes the click, and one that is not leaves it to the camera.
      if (event.button === 2) this.orders.orderAt(this.snapToDeposit(point), event.shiftKey);
      else if (!this.orders.issueAt(point, this.snapToDeposit(point), event.shiftKey)) {
        canvas.setPointerCapture(event.pointerId);
        this.camera.panTo(point);
      }
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!canvas.hasPointerCapture(event.pointerId)) return;
      const point = this.pointerPoint(event);
      if (point) this.camera.panTo(point);
    });
    canvas.addEventListener("pointerup", (event) => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    });
  }

  setWorld(map: GeneratedMap, system: UnitSystem) {
    this.map = map;
    this.system = system;
    this.nextUpdate = 0;
    this.fogRevision = -1;
    const size = 384;
    this.terrain.width = this.terrain.height = size;
    const context = this.terrain.getContext("2d")!;
    const image = context.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const point = mapToWorld(x / size, y / size, map.size);
        if (Math.max(Math.abs(point.x), Math.abs(point.z)) > map.size / 2) continue;
        const height = sampleHeight(map, point.x, point.z);
        const slope = sampleHeight(map, point.x - 1, point.z - 1) - height;
        const shade = THREE.MathUtils.clamp(1 + height * 0.05 + slope * 0.22, 0.45, 1.4);
        image.data.set([...SAND.map((part) => part * shade), 255], (y * size + x) * 4);
      }
    }
    context.putImageData(image, 0, 0);
  }

  update(now: number) {
    const { map, system, context: ctx } = this;
    if (!map || !system || now < this.nextUpdate) return;
    this.nextUpdate = now + 100;
    const state = system.tacticalState();
    this.clock.textContent = formatClock(state.seconds);
    this.count.textContent = String(state.entities.filter((entity) => entity.friendly && !entity.building).length);
    const size = this.canvas.width;
    const inset = MAP_INSET;
    const extent = size - inset * 2;
    const project = (x: number, z: number) => {
      const p = worldToMap(x, z, map.size);
      return { x: inset + p.x * extent, y: inset + p.y * extent };
    };
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(this.terrain, inset, inset, extent, extent);
    ctx.save();
    ctx.beginPath();
    this.traceMap(inset, size);
    ctx.clip();
    // Under the ore, whose triangle would be cut where the fog begins.
    if (system.fog) this.drawFog(system.fog, map.size, inset, extent);
    // Under the units: a pale triangle, hollow once the deposit is mined out.
    for (const deposit of state.deposits) {
      const p = project(deposit.x, deposit.z);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 9);
      ctx.lineTo(p.x + 9, p.y + 7);
      ctx.lineTo(p.x - 9, p.y + 7);
      ctx.closePath();
      ctx.strokeStyle = deposit.exhausted ? "#e1e6ea" : "#0b0e13";
      ctx.fillStyle = "#e1e6ea";
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = deposit.exhausted ? 0.5 : 1;
      if (!deposit.exhausted) ctx.fill();
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    for (const entity of state.entities) {
      const p = project(entity.x, entity.z);
      const radius = entity.building ? 11 : 6;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (entity.remembered) ctx.globalAlpha = 0.55;
      const color = entity.friendly ? this.allyColor : this.enemyColor;
      ctx.strokeStyle = "#0b0e13";
      ctx.fillStyle = color;
      ctx.lineWidth = 4;
      if (!entity.friendly) ctx.rotate(Math.PI / 4);
      // Selected ones are ringed white, as they are on the ground.
      if (entity.selected) ctx.strokeStyle = "#fff";
      ctx.beginPath();
      if (entity.building || !entity.friendly) ctx.rect(-radius, -radius, radius * 2, radius * 2);
      else ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
    for (const [index, corner] of corners.entries()) {
      this.raycaster.setFromCamera(new THREE.Vector2(corner[0]!, corner[1]!), this.camera.camera);
      const ray = this.raycaster.ray;
      let height = 0;
      for (let iteration = 0; iteration < 4; iteration++) {
        ray.at((height - ray.origin.y) / ray.direction.y, this.point);
        height = sampleHeight(map, this.point.x, this.point.z);
      }
      const p = project(this.point.x, this.point.z);
      if (index === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fillStyle = "#ffffff12";
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    this.traceMap(inset, size);
    ctx.strokeStyle = "rgb(255 255 255 / .5)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  private traceMap(inset: number, size: number) {
    const { context: ctx } = this;
    ctx.moveTo(size / 2, inset);
    ctx.lineTo(size - inset, size / 2);
    ctx.lineTo(size / 2, size - inset);
    ctx.lineTo(inset, size / 2);
    ctx.closePath();
  }

  /** Lays the fog over the ground, turned from the world's axes to the map's. */
  private drawFog(fog: FogOfWar, mapSize: number, inset: number, extent: number) {
    if (fog.revision !== this.fogRevision) {
      this.fogRevision = fog.revision;
      this.fog.width = this.fog.height = FOG_CELLS;
      const context = this.fog.getContext("2d")!;
      const image = this.fogImage ??= context.createImageData(FOG_CELLS, FOG_CELLS);
      for (let index = 0; index < fog.cells.length; index += 1) {
        image.data.set(FOG_PIXELS[fog.cells[index]!]!, index * 4);
      }
      context.putImageData(image, 0, 0);
    }
    const ctx = this.context;
    const middle = inset + extent / 2;
    const scale = extent / (2 * mapSize);
    // The grid reaches past the map, and only the map is drawn.
    const cells = mapSize / FOG_SPAN * FOG_CELLS;
    const start = (FOG_CELLS - cells) / 2;
    ctx.save();
    ctx.transform(scale, scale, -scale, scale, middle, middle);
    ctx.drawImage(this.fog, start, start, cells, cells, -mapSize / 2, -mapSize / 2, mapSize, mapSize);
    ctx.restore();
  }

  private pointerPoint(event: PointerEvent) {
    if (!this.map) return;
    const bounds = this.canvas.getBoundingClientRect();
    const inset = MAP_INSET / this.canvas.width;
    const x = ((event.clientX - bounds.left) / bounds.width - inset) / (1 - inset * 2);
    const y = ((event.clientY - bounds.top) / bounds.height - inset) / (1 - inset * 2);
    const point = mapToWorld(x, y, this.map.size);
    if (Math.max(Math.abs(point.x), Math.abs(point.z)) > this.map.size / 2) return;
    return point;
  }

  private snapToDeposit(point: { x: number; z: number }) {
    const { map, system, canvas } = this;
    if (!map || !system) return point;
    const clicked = worldToMap(point.x, point.z, map.size);
    return system.tacticalState().deposits.find((deposit) => {
      const { x, y } = worldToMap(deposit.x, deposit.z, map.size);
      return Math.hypot(x - clicked.x, y - clicked.y) * (canvas.width - MAP_INSET * 2) < DEPOSIT_REACH;
    }) ?? point;
  }

  /** Viewport coordinates of the world point (x, z) on the minimap; the inverse of a click. */
  clientPoint(x: number, z: number) {
    if (!this.map) return;
    const bounds = this.canvas.getBoundingClientRect();
    const inset = MAP_INSET / this.canvas.width;
    const point = worldToMap(x, z, this.map.size);
    return {
      x: bounds.left + (inset + point.x * (1 - inset * 2)) * bounds.width,
      y: bounds.top + (inset + point.y * (1 - inset * 2)) * bounds.height,
    };
  }
}
