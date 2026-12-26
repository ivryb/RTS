import * as THREE from "three";
import { createSelectionMarker } from "./groundMarkers";
import { prepareGroundOverlay } from "./groundOverlay";

type GroundPoint = { x: number; z: number };

/** Where an order leads. With an `entityId` its brackets mark the place, and without one it is open ground. */
export interface OrderMark extends GroundPoint {
  color: number;
  entityId?: string;
}

export interface OrderLeg {
  from: GroundPoint;
  to: OrderMark;
}

/** What some of the selected units are doing and will do next, first to last, from where they are now. */
export interface UnitOrders extends GroundPoint {
  current?: OrderMark;
  /** Still on the way to the current one, and not at work there. */
  travelling: boolean;
  queued: readonly OrderMark[];
}

/** One of each, however many units are going there. */
export const distinctMarks = (marks: readonly OrderMark[]) =>
  [...new Map(marks.map((mark) => [keyOf(mark), mark])).values()];

const keyOf = ({ x, z, color, entityId }: OrderMark) => entityId ?? `${x}:${z}:${color}`;

/**
 * The legs that show these units' orders, each drawn once however many units share it. Units on
 * their way to the same place share one leg there too, from their middle.
 */
export const orderLegs = (units: readonly UnitOrders[]): OrderLeg[] => {
  const legs = new Map<string, OrderLeg>();
  const groups = new Map<string, { next: OrderMark; units: UnitOrders[] }>();
  for (const unit of units) {
    const [next, ...later] = unit.current ? [unit.current, ...unit.queued] : unit.queued;
    if (!next) continue;
    if (unit.travelling || next !== unit.current) {
      const group = groups.get(keyOf(next));
      if (group) group.units.push(unit);
      else groups.set(keyOf(next), { next, units: [unit] });
    }
    let from = next;
    for (const to of later) {
      legs.set(`${keyOf(from)}>${keyOf(to)}`, { from, to });
      from = to;
    }
  }
  const approaches = [...groups.values()].map(({ next, units: group }): OrderLeg => ({
    from: {
      x: group.reduce((sum, { x }) => sum + x, 0) / group.length,
      z: group.reduce((sum, { z }) => sum + z, 0) / group.length,
    },
    to: next,
  }));
  return [...approaches, ...legs.values()];
};

const WAYPOINT_RADIUS = 0.7;
const DASH = 0.55;
const GAP = 0.6;
const HALF_WIDTH = 0.05;
/** Clear of the ground, like every other marker. */
const LIFT = 0.1;
/** Enough for a chain several times across the map. A longer one ends early. */
const MAX_DASHES = 1_024;

/** The dashed line through the queued orders of the selected units, with brackets at each stop on open ground. */
export class OrderChain extends THREE.Group {
  private readonly positions = new THREE.BufferAttribute(new Float32Array(MAX_DASHES * 18), 3).setUsage(THREE.DynamicDrawUsage);
  private readonly colors = new THREE.BufferAttribute(new Float32Array(MAX_DASHES * 18), 3).setUsage(THREE.DynamicDrawUsage);
  private readonly line = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute("position", this.positions).setAttribute("color", this.colors),
    new THREE.MeshBasicMaterial({
      vertexColors: true, opacity: 0.6, side: THREE.DoubleSide, toneMapped: false, fog: false,
    }),
  );
  private readonly waypoints: ReturnType<typeof createSelectionMarker>[] = [];
  private readonly color = new THREE.Color();

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    super();
    this.name = "Queued orders";
    this.userData.selectionOverlay = true;
    this.visible = false;
    prepareGroundOverlay(this.line);
    // The dashes move every frame, so bounds would have to be worked out again each time.
    this.line.frustumCulled = false;
    this.add(this.line);
  }

  /** `stops` are the places on open ground that get brackets. */
  show(legs: readonly OrderLeg[], stops: readonly OrderMark[]) {
    let dashes = 0;
    for (const leg of legs) dashes = this.drawLeg(leg, dashes);
    this.line.geometry.setDrawRange(0, dashes * 6);
    this.positions.needsUpdate = true;
    this.colors.needsUpdate = true;
    while (this.waypoints.length < stops.length) {
      const waypoint = createSelectionMarker("unit", WAYPOINT_RADIUS);
      this.waypoints.push(waypoint);
      this.add(waypoint);
    }
    for (const [index, waypoint] of this.waypoints.entries()) {
      const stop = stops[index];
      waypoint.visible = Boolean(stop);
      if (!stop) continue;
      waypoint.position.set(stop.x, this.heightAt(stop.x, stop.z), stop.z);
      waypoint.material.uniforms.color!.value.setHex(stop.color);
    }
    this.visible = true;
  }

  /** Counted back from its end, so the dashes stand still while the units walk along them. */
  private drawLeg({ from, to }: OrderLeg, dashes: number) {
    const length = Math.hypot(from.x - to.x, from.z - to.z);
    const alongX = (from.x - to.x) / length;
    const alongZ = (from.z - to.z) / length;
    const sideX = -alongZ * HALF_WIDTH;
    const sideZ = alongX * HALF_WIDTH;
    this.color.setHex(to.color);
    // Off the brackets at either end.
    for (let start = WAYPOINT_RADIUS + GAP; start + DASH < length - WAYPOINT_RADIUS && dashes < MAX_DASHES; start += DASH + GAP) {
      const corner = (along: number, side: number) => {
        const x = to.x + alongX * along;
        const z = to.z + alongZ * along;
        return [x + sideX * side, this.heightAt(x, z) + LIFT, z + sideZ * side] as const;
      };
      const [a, b, c, d] = [corner(start, 1), corner(start, -1), corner(start + DASH, -1), corner(start + DASH, 1)];
      for (const [index, point] of [a!, b!, c!, a!, c!, d!].entries()) {
        this.positions.setXYZ(dashes * 6 + index, ...point);
        this.colors.setXYZ(dashes * 6 + index, this.color.r, this.color.g, this.color.b);
      }
      dashes += 1;
    }
    return dashes;
  }
}
