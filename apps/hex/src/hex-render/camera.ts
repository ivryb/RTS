import * as THREE from "three";

const FIELD_OF_VIEW = 26;
/** Between the view direction and the ground. */
const PITCH = THREE.MathUtils.degToRad(52);
/** Far enough to hold the whole board in a phone's narrow view. */
const FAR = 900;
const RESPONSE = 9;
const PAN_PIXELS_PER_SECOND = 900;
/** A press that travels further than this is a drag, not a click. */
const DRAG_THRESHOLD = 5;
const PAN_KEYS: Record<string, readonly [number, number]> = {
  KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
};

export interface TacticalCameraOptions {
  /** Half the board's width and depth. */
  readonly extent: { readonly x: number; readonly z: number };
  /** Screen pixels the interface covers at the top and bottom, which `frame` leaves free. */
  readonly inset: { readonly top: number; readonly bottom: number };
  readonly minDistance: number;
  /** A press that was not a drag. */
  readonly onClick: (event: PointerEvent) => void;
}

/**
 * A steep view through a long lens: near enough to orthographic to compare distances, with
 * enough perspective to show height. Any button or finger drags the ground, the wheel and two
 * fingers zoom towards where they are, and every motion eases to its goal.
 */
export class TacticalCamera {
  readonly camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 2, FAR);
  private readonly target = new THREE.Vector3();
  private readonly goal = new THREE.Vector3();
  private distance = 60;
  private goalDistance = 60;
  /** The view of the whole board, which zooming out ends at. */
  private overview = { z: 0, distance: 60 };
  private readonly keys = new Set<string>();
  private press?: { x: number; y: number; dragging: boolean };
  /** Where each finger, or the mouse, was last. */
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private readonly listeners = new AbortController();

  constructor(private readonly canvas: HTMLCanvasElement, private readonly options: TacticalCameraOptions) {
    this.bind();
    this.resize();
    this.frameBoard();
    this.snap();
  }

  /** Eases to a point on the ground, optionally closer or further. */
  focus({ x, z }: { x: number; z: number }, distance = this.goalDistance) {
    this.goal.set(x, 0, z);
    this.goalDistance = distance;
    this.clampGoal();
  }

  /** Eases to a view of the whole board. */
  frameBoard() {
    this.goal.set(0, 0, this.overview.z);
    this.goalDistance = this.overview.distance;
  }

  /** Eases to a view of a rectangle of ground, given its half sizes. */
  frame(center: { x: number; z: number }, extent: { x: number; z: number }) {
    const { z, distance } = this.fit(extent);
    this.focus({ x: center.x, z: center.z + z }, distance);
  }

  /** How far away, and how far south of its middle, a rectangle fits centred between the bars of the interface. */
  private fit(extent: { x: number; z: number }) {
    const { inset } = this.options;
    const height = this.canvas.clientHeight;
    const slope = Math.tan(THREE.MathUtils.degToRad(FIELD_OF_VIEW / 2));
    const [sin, cos] = [Math.sin(PITCH), Math.cos(PITCH)];
    const above = (1 - (2 * inset.top) / height) * slope;
    const below = (1 - (2 * inset.bottom) / height) * slope;
    // Ground visible behind and in front of the target at a distance; both grow with it.
    const behind = (distance: number) => (above * distance) / (sin - above * cos);
    const before = (distance: number) => (below * distance) / (sin + below * cos);
    /** Where the near edge lies in front of the target. */
    const near = (distance: number) => extent.z + (before(distance) - behind(distance)) / 2;
    const fits = (distance: number) => behind(distance) + before(distance) >= 2 * extent.z
      // The near edge is the widest on screen.
      && near(distance) <= (distance - extent.x / (slope * this.camera.aspect)) / cos;
    let [low, high] = [this.options.minDistance, FAR / 1.5];
    while (high - low > 0.1) {
      const middle = (low + high) / 2;
      if (fits(middle)) high = middle;
      else low = middle;
    }
    return { z: extent.z - near(high), distance: high };
  }

  /** Jumps to where the camera was heading. */
  snap() {
    this.target.copy(this.goal);
    this.distance = this.goalDistance;
    this.place();
  }

  update(seconds: number) {
    let x = 0;
    let z = 0;
    for (const key of this.keys) {
      x += PAN_KEYS[key]?.[0] ?? 0;
      z += PAN_KEYS[key]?.[1] ?? 0;
    }
    if (x || z) this.pan(x * PAN_PIXELS_PER_SECOND * seconds, z * PAN_PIXELS_PER_SECOND * seconds);
    const share = 1 - Math.exp(-RESPONSE * seconds);
    this.target.lerp(this.goal, share);
    this.distance += (this.goalDistance - this.distance) * share;
    this.place();
  }

  get isDragging() {
    return this.press?.dragging ?? false;
  }

  resize() {
    this.camera.aspect = this.canvas.clientWidth / this.canvas.clientHeight;
    this.camera.updateProjectionMatrix();
    this.overview = this.fit(this.options.extent);
  }

  dispose() {
    this.listeners.abort();
  }

  private unitsPerPixel(distance: number) {
    return (2 * distance * Math.tan(THREE.MathUtils.degToRad(FIELD_OF_VIEW / 2))) / this.canvas.clientHeight;
  }

  /** Moves the view by so many pixels of the canvas. */
  pan(pixelsX: number, pixelsY: number) {
    const scale = this.unitsPerPixel(this.goalDistance);
    this.goal.x += pixelsX * scale;
    this.goal.z += (pixelsY * scale) / Math.sin(PITCH);
    this.clampGoal();
  }

  /** Changes the distance by a factor and keeps the ground under a point of the canvas where it is. */
  private zoomAt(x: number, y: number, factor: number) {
    const before = this.unitsPerPixel(this.goalDistance);
    this.goalDistance *= factor;
    this.clampGoal();
    const gained = before - this.unitsPerPixel(this.goalDistance);
    this.goal.x += (x - this.canvas.clientWidth / 2) * gained;
    this.goal.z += ((y - this.canvas.clientHeight / 2) * gained) / Math.sin(PITCH);
    this.clampGoal();
  }

  /** The middle of the fingers on the canvas, and how far apart two of them are. */
  private grip() {
    const [first, second] = [...this.pointers.values()];
    if (!first || !second) return { x: first?.x ?? 0, y: first?.y ?? 0, spread: 0 };
    return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2, spread: Math.hypot(first.x - second.x, first.y - second.y) };
  }

  private clampGoal() {
    const { extent, minDistance } = this.options;
    const { overview } = this;
    this.goalDistance = THREE.MathUtils.clamp(this.goalDistance, minDistance, overview.distance);
    // Up close every corner can be centred. Further out the board slides back to the middle, so
    // zooming all the way out always ends at the whole of it.
    const room = Math.min(1, 2.5 * (1 - this.goalDistance / overview.distance));
    const south = overview.z * (1 - room);
    this.goal.x = THREE.MathUtils.clamp(this.goal.x, -extent.x * room, extent.x * room);
    this.goal.z = THREE.MathUtils.clamp(this.goal.z, south - extent.z * room, south + extent.z * room);
  }

  private place() {
    this.camera.position.set(
      this.target.x,
      this.distance * Math.sin(PITCH),
      this.target.z + this.distance * Math.cos(PITCH),
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  private bind() {
    const { signal } = this.listeners;
    this.canvas.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });
    this.canvas.addEventListener("pointerdown", (event) => {
      this.canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      // A second finger makes it a pinch, which lasts until all of them are up.
      this.press = { x: event.clientX, y: event.clientY, dragging: this.pointers.size > 1 };
    }, { signal });
    this.canvas.addEventListener("pointermove", (event) => {
      const { press } = this;
      const last = this.pointers.get(event.pointerId);
      if (!press || !last) return;
      if (!press.dragging && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_THRESHOLD) {
        press.dragging = true;
        this.canvas.classList.add("is-panning");
      }
      const before = this.grip();
      if (press.dragging) this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const after = this.grip();
      if (!press.dragging) return;
      this.pan(before.x - after.x, before.y - after.y);
      if (before.spread && after.spread) this.zoomAt(after.x, after.y, before.spread / after.spread);
      // The ground sticks to the hand; easing is for keys, wheel and focus.
      this.target.copy(this.goal);
      this.distance = this.goalDistance;
    }, { signal });
    const release = (event: PointerEvent) => {
      const { press } = this;
      this.pointers.delete(event.pointerId);
      if (this.pointers.size > 0) return;
      this.press = undefined;
      this.canvas.classList.remove("is-panning");
      if (press && !press.dragging && event.type === "pointerup") this.options.onClick(event);
    };
    this.canvas.addEventListener("pointerup", release, { signal });
    this.canvas.addEventListener("pointercancel", release, { signal });
    this.canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      this.zoomAt(event.offsetX, event.offsetY, Math.exp(event.deltaY * 0.0012));
    }, { signal, passive: false });
    window.addEventListener("keydown", (event) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.code in PAN_KEYS && !event.metaKey && !event.ctrlKey && !event.altKey) this.keys.add(event.code);
    }, { signal });
    window.addEventListener("keyup", (event) => this.keys.delete(event.code), { signal });
    window.addEventListener("blur", () => this.keys.clear(), { signal });
  }
}
