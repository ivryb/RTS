import * as THREE from "three";
import { sampleHeight } from "./map";
import type { TerrainSurface } from "./terrainWalkability";

const VIEW_HEIGHT = 56;
export const DEFAULT_ZOOM = 1.3;
const MIN_ZOOM = DEFAULT_ZOOM * 0.6;
const MAX_ZOOM = DEFAULT_ZOOM * 3;
const WHEEL_GESTURE_GAP_MS = 200;
/** `WheelEvent.DOM_DELTA_PIXEL`, which does not exist outside a browser. */
const PIXEL_MODE = 0;

/** The arrow keys' speed, and the screen edge's at full push, in metres a second at zoom 1 and 100 %. */
const PAN_SPEED = 75;
/** How close to the edge of the map view a mouse pans it, in CSS pixels, */
const EDGE_BAND = 32;
/** and how close it pans at full speed: in a window nothing stops the mouse at the edge itself. */
const EDGE_FULL = 8;
/** Over the HUD only the very edge of the window pans. */
const HUD_EDGE_BAND = 2;
/** The bar across the top covers that edge, so there the band starts below it. */
const TOP_BAR_HEIGHT = 46;
/** A mouse on its way to a button crosses the edge in less time than this, so it does not move the view. */
const EDGE_DELAY_MS = 150;
const EDGE_RAMP_MS = 150;
/** How long the push takes to fade once the mouse has slipped out of the window. */
const EDGE_COAST_MS = 800;

/** How hard the screen edge pushes the view, eased from 0 at the band's inner side to 1 near the edge. */
export const edgePush = (distance: number, band: number) =>
  1 - THREE.MathUtils.smoothstep(distance, Math.min(EDGE_FULL, band / 2), band);

/** How much of that push counts, `held` ms after it began and `outside` ms after the mouse left the window. */
export const edgeStrength = (held: number, outside: number) =>
  THREE.MathUtils.smoothstep(held, EDGE_DELAY_MS, EDGE_DELAY_MS + EDGE_RAMP_MS)
  * (1 - THREE.MathUtils.smoothstep(outside, 0, EDGE_COAST_MS));

/** What an unmodified wheel event does. `auto` zooms with a mouse wheel and pans with a trackpad. */
export const SCROLL_MODES = ["auto", "zoom", "pan"] as const;
export type ScrollMode = typeof SCROLL_MODES[number];

/** Safari reports a trackpad pinch with its own event instead of a wheel event with Ctrl. */
interface SafariGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/**
 * Browsers do not say which device scrolled. A mouse wheel turns in notches: whole lines, or
 * multiples of 120 in the legacy `wheelDelta` fields. macOS accelerates a mouse wheel into
 * fractions of a pixel instead, while a Mac trackpad always moves by whole pixels.
 */
export const isMouseWheel = (
  { deltaX, deltaY, deltaMode, wheelDeltaX = 0, wheelDeltaY = 0 }:
    Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode"> & { wheelDeltaX?: number; wheelDeltaY?: number },
  mac: boolean,
) => {
  if (deltaMode !== PIXEL_MODE) return true;
  if ((wheelDeltaX || wheelDeltaY) && wheelDeltaX % 120 === 0 && wheelDeltaY % 120 === 0) return true;
  return mac && deltaX === 0 && !Number.isInteger(deltaY);
};

export class MapCamera {
  readonly camera = new THREE.OrthographicCamera();
  scrollMode: ScrollMode = "auto";
  /** In percent of `PAN_SPEED`, for the arrow keys and the screen's edge. */
  scrollSpeed = 100;
  /** Whether one finger pans the map right now. Two fingers always pan and zoom. */
  oneFingerPans = () => true;

  private readonly target = new THREE.Vector3();
  private readonly offset = new THREE.Vector3(46, 58, 46);
  private readonly forward = new THREE.Vector3(-this.offset.x, 0, -this.offset.z).normalize();
  private readonly right = new THREE.Vector3().crossVectors(this.forward, THREE.Object3D.DEFAULT_UP).normalize();
  /** The tilt draws a metre of ground this much shorter up the screen than across it. */
  private readonly foreshortening = this.offset.y / this.offset.length();
  private readonly keys = new Set<string>();
  /** Pointers that move the view: a held middle button, and every finger on the canvas. */
  private readonly pointers = new Map<number, { x: number; y: number }>();
  /** Where a mouse at the screen's edge pushes the view, right and up the screen. */
  private readonly edge = new THREE.Vector2();
  /** When that push began, and when the mouse left the window with it, if it did. */
  private edgeSince = 0;
  private edgeLeft = Infinity;
  /** The mouse is over the page with no button held, so leaving the window means scrolling past its edge. */
  private mouseFree = false;
  private terrain?: TerrainSurface;
  private wheelIsMouse = true;
  private lastWheel = -Infinity;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private mapSize: number,
  ) {
    this.camera.zoom = DEFAULT_ZOOM;
    this.camera.near = 0.1;
    this.camera.far = 360;
    this.bindEvents();
    this.resize();
    this.updatePosition();
  }

  update(deltaSeconds: number) {
    const held = (code: string) => Number(this.keys.has(code));
    const now = performance.now();
    // A dialog can open by its key while the mouse rests at the edge.
    const edge = document.querySelector("dialog[open]") ? 0 : edgeStrength(now - this.edgeSince, now - this.edgeLeft);
    const right = THREE.MathUtils.clamp(held("ArrowRight") - held("ArrowLeft") + this.edge.x * edge, -1, 1);
    const up = THREE.MathUtils.clamp(held("ArrowUp") - held("ArrowDown") + this.edge.y * edge, -1, 1);
    if (!right && !up) return;
    const distance = (PAN_SPEED * this.scrollSpeed / 100 / this.camera.zoom) * deltaSeconds;
    this.pan(right * distance, up * distance);
  }

  /** Centres a ground point at the default zoom. */
  focus(point: { x: number; z: number }) {
    this.camera.zoom = DEFAULT_ZOOM;
    this.camera.updateProjectionMatrix();
    this.panTo(point);
  }

  /** Centres a ground point, however high its terrain stands. */
  panTo(point: { x: number; z: number }) {
    this.target.set(point.x, 0, point.z);
    this.clampTarget();
    if (this.terrain) this.target.y = sampleHeight(this.terrain, this.target.x, this.target.z);
    this.updatePosition();
  }

  /** Slides the view over the ground, in metres to the right and up the screen. */
  pan(right: number, forward: number) {
    this.target.addScaledVector(this.right, right).addScaledVector(this.forward, forward);
    this.clampTarget();
    this.updatePosition();
  }

  setTerrain(terrain: TerrainSurface) {
    this.terrain = terrain;
    this.mapSize = terrain.size;
    const direction = this.offset.clone().normalize();
    const height = terrain.heights.reduce((maximum, y) => Math.max(maximum, Math.abs(y)), 0);
    const depth = terrain.size * (Math.abs(direction.x) + Math.abs(direction.z)) + height * Math.abs(direction.y);
    // Orthographic framing is independent of distance. Keep the whole terrain in
    // front of the near plane even when panning to an edge, with room for models.
    this.offset.copy(direction).multiplyScalar(depth + 32);
    this.camera.far = 2 * (depth + 32);
    this.camera.updateProjectionMatrix();
    this.clampTarget();
    this.updatePosition();
  }

  get focusPoint() {
    return this.target;
  }

  /** How many metres the view spans from top to bottom. */
  get viewHeight() {
    return VIEW_HEIGHT / this.camera.zoom;
  }

  /** Two or more fingers are down, so none of them is a tap or a selection. */
  get multiTouch() {
    return this.pointers.size > 1;
  }

  resize = () => {
    const aspect = window.innerWidth / window.innerHeight;
    this.camera.left = (-VIEW_HEIGHT * aspect) / 2;
    this.camera.right = (VIEW_HEIGHT * aspect) / 2;
    this.camera.top = VIEW_HEIGHT / 2;
    this.camera.bottom = -VIEW_HEIGHT / 2;
    this.camera.updateProjectionMatrix();
  };

  private bindEvents() {
    this.canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    this.canvas.addEventListener("auxclick", (event) => event.preventDefault());
    this.canvas.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" && event.button !== 1) return;
      event.preventDefault();
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.canvas.setPointerCapture(event.pointerId);
    });
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    const release = (event: PointerEvent) => {
      if (this.pointers.delete(event.pointerId)) this.canvas.classList.remove("is-panning");
    };
    this.canvas.addEventListener("pointerup", release);
    this.canvas.addEventListener("pointercancel", release);
    this.canvas.addEventListener("lostpointercapture", release);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.bindSafariPinch();

    window.addEventListener("keydown", (event) => {
      // macOS never reports the keyup of a key held with Cmd, so Cmd+Right would pan forever.
      if (event.metaKey || event.ctrlKey || event.altKey) {
        this.keys.clear();
        return;
      }
      if (event.target instanceof HTMLElement
        && event.target.closest("input, select, textarea, dialog")) return;
      this.keys.add(event.code);
    });
    window.addEventListener("keyup", (event) => this.keys.delete(event.code));
    for (const type of ["pointermove", "pointerdown", "pointerup"] as const) {
      window.addEventListener(type, this.pushAtEdge);
    }
    const letGo = () => {
      this.keys.clear();
      this.mouseFree = false;
      this.push(0, 0);
    };
    window.addEventListener("blur", letGo);
    document.addEventListener("visibilitychange", letGo);
    document.documentElement.addEventListener("pointerleave", this.leaveWindow);
    window.addEventListener("resize", () => {
      this.resize();
      // Leaving full screen moves the edge away from under the mouse, which may now be outside.
      this.push(0, 0);
    });
  }

  private onPointerMove = (event: PointerEvent) => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    const before = this.pointerSpan();
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (event.pointerType === "touch" && this.pointers.size === 1 && !this.oneFingerPans()) return;
    const after = this.pointerSpan();
    if (event.pointerType !== "touch") this.canvas.classList.add("is-panning");
    this.dragBy(after.x - before.x, after.y - before.y);
    if (before.distance && after.distance) this.zoomAt(after.x, after.y, after.distance / before.distance);
  };

  private pushAtEdge = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    // A held button is a drag, whose start must stay where it is on the screen; a drag that ends outside
    // the window is none of the edge's business either. Over a window in the background the mouse is on
    // its way through.
    this.mouseFree = event.pointerType === "mouse" && !event.buttons && document.hasFocus()
      // Firefox on a Mac rounds a mouse held at the far edge up to the full width.
      && x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
    if (!this.mouseFree) return this.push(0, 0);
    if (event.target === this.canvas) this.pushFrom(x, y, EDGE_BAND, TOP_BAR_HEIGHT);
    else this.pushFrom(x, y, HUD_EDGE_BAND);
  };

  /**
   * In a window the mouse slips out while it scrolls, or crosses the whole band between two events. The
   * push then fades out instead of stopping dead. Above a window is the browser's toolbar, where the
   * player is going on purpose. Above a full screen macOS has its menu bar and the strip beside the
   * camera, where a mouse pushed to the top comes to rest, so there the push stays.
   */
  private leaveWindow = (event: PointerEvent) => {
    const { clientX: x, clientY: y } = event;
    const above = y <= 0;
    const scrolling = this.mouseFree && (!above || document.fullscreenElement);
    this.mouseFree = false;
    if (!scrolling) return this.push(0, 0);
    // Leaving inside the page, for a list the browser opened over it, is not near any edge and pushes nothing.
    this.pushFrom(x, y, HUD_EDGE_BAND);
    if (!above) this.edgeLeft = performance.now();
  };

  private pushFrom(x: number, y: number, band: number, top = 0) {
    this.push(
      edgePush(window.innerWidth - 1 - x, band) - edgePush(x, band),
      edgePush(y - top, band) - edgePush(window.innerHeight - 1 - y, band),
    );
  }

  private push(right: number, up: number) {
    const now = performance.now();
    if (!this.edge.lengthSq() || now - this.edgeLeft > EDGE_COAST_MS) this.edgeSince = now;
    this.edge.set(right, up);
    this.edgeLeft = Infinity;
  }

  /** The middle of the held pointers and how far apart the first two are; 0 for a single one. */
  private pointerSpan() {
    const [first, second] = [...this.pointers.values()];
    if (!first) return { x: 0, y: 0, distance: 0 };
    if (!second) return { ...first, distance: 0 };
    return {
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
      distance: Math.hypot(first.x - second.x, first.y - second.y),
    };
  }

  private onWheel = (event: WheelEvent) => {
    event.preventDefault();
    // A trackpad pinch arrives as a wheel event with Ctrl. The limit keeps Ctrl with a real wheel usable.
    if (event.ctrlKey) {
      this.zoomAt(event.clientX, event.clientY, Math.exp(-THREE.MathUtils.clamp(event.deltaY, -30, 30) * 0.01));
      return;
    }
    // One gesture keeps its device: only its first event is told apart, the rest may look like either.
    if (event.timeStamp - this.lastWheel > WHEEL_GESTURE_GAP_MS) {
      this.wheelIsMouse = isMouseWheel(event, /Mac/.test(navigator.platform));
    }
    this.lastWheel = event.timeStamp;
    if (this.scrollMode === "zoom" || this.scrollMode === "auto" && this.wheelIsMouse) {
      const pixels = event.deltaMode === PIXEL_MODE ? event.deltaY : event.deltaY * 33;
      this.zoomAt(event.clientX, event.clientY, Math.exp(-pixels * 0.0012));
    } else {
      this.dragBy(-event.deltaX, -event.deltaY);
    }
  };

  private bindSafariPinch() {
    let scale = 1;
    // Also stops iPadOS from zooming the page, which ignores the viewport meta tag.
    document.addEventListener("gesturestart", (event) => {
      event.preventDefault();
      scale = 1;
    });
    document.addEventListener("gesturechange", (event) => {
      event.preventDefault();
      const pinch = event as SafariGestureEvent;
      // Fingers on a touch screen already zoom through their pointer events.
      if (event.target === this.canvas && this.pointers.size === 0) {
        this.zoomAt(pinch.clientX, pinch.clientY, pinch.scale / scale);
      }
      scale = pinch.scale;
    });
  }

  /** Moves the ground with a drag of this many CSS pixels, so it stays under the pointer. */
  private dragBy(x: number, y: number) {
    const metres = this.metresPerPixel();
    this.pan(-x * metres, y * metres / this.foreshortening);
  }

  /** Zooms and keeps the ground at this viewport point where it is. */
  private zoomAt(clientX: number, clientY: number, factor: number) {
    const x = clientX - window.innerWidth / 2;
    const y = clientY - window.innerHeight / 2;
    const before = this.metresPerPixel();
    this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    this.camera.updateProjectionMatrix();
    const metres = before - this.metresPerPixel();
    this.pan(x * metres, -y * metres / this.foreshortening);
  }

  private metresPerPixel() {
    return VIEW_HEIGHT / this.camera.zoom / window.innerHeight;
  }

  private clampTarget() {
    const limit = this.mapSize / 2;
    this.target.x = THREE.MathUtils.clamp(this.target.x, -limit, limit);
    this.target.z = THREE.MathUtils.clamp(this.target.z, -limit, limit);
  }

  private updatePosition() {
    this.camera.position.copy(this.target).add(this.offset);
    this.camera.lookAt(this.target);
  }
}
