import * as THREE from "three";
import { FOG_CELLS, FOG_SPAN, type FogOfWar } from "./sim/fogOfWar";

/** The unexplored map, as the screen shows it. The ground around the map has the same color, so its border stays hidden too. */
export const SHROUD_COLOR = 0x0b0806;
/** Seconds for most of a change of sight to show. Steps of whole cells melt into one moving edge. */
const FADE_SECONDS = 0.22;

/** `UniformsUtils` clones the uniforms of every material, and they must all read this one texture. */
class SharedTexture extends THREE.DataTexture {
  override clone(): this {
    return this;
  }
}

/** Sight per cell, blurred: 0 unexplored, about a half explored, 1 visible. */
const texture = new SharedTexture(new Uint8Array(FOG_CELLS * FOG_CELLS), FOG_CELLS, FOG_CELLS, THREE.RedFormat);
texture.minFilter = texture.magFilter = THREE.LinearFilter;

/**
 * Fog of war is drawn by the shaders of the world itself, in place of Three.js's distance fog: every
 * material with `fog` on takes one texture read to learn how well the player sees its place. That
 * covers terrain, scenery and models alike, without another pass or a mesh. Off-white markers and
 * health bars turn `fog` off to stay readable.
 */
const chunks: Partial<typeof THREE.ShaderChunk> = {
  fog_pars_vertex: /* glsl */ `
    #ifdef USE_FOG
      varying vec2 vFogOfWarUv;
    #endif`,
  fog_vertex: /* glsl */ `
    #ifdef USE_FOG
      // The view matrix only turns and moves, so its transpose turns back.
      vFogOfWarUv = (transpose(mat3(viewMatrix)) * (mvPosition.xyz - viewMatrix[3].xyz)).xz / ${FOG_SPAN.toFixed(1)} + 0.5;
    #endif`,
  fog_pars_fragment: /* glsl */ `
    #ifdef USE_FOG
      uniform sampler2D fogOfWarMap;
      uniform vec3 fogColor;
      varying vec2 vFogOfWarUv;
      float fogOfWarSight;
    #endif`,
  // The first chunk in every main(): ground nobody has explored skips its textures and lights.
  clipping_planes_fragment: /* glsl */ `
    #ifdef USE_FOG
      fogOfWarSight = texture2D(fogOfWarMap, vFogOfWarUv).r;
      #if defined(OPAQUE) && !defined(USE_ALPHATEST)
        if (fogOfWarSight < 0.004) {
          gl_FragColor = vec4(fogColor, 1.0);
          return;
        }
      #endif
    #endif
    ${THREE.ShaderChunk.clipping_planes_fragment}`,
  fog_fragment: /* glsl */ `
    #ifdef USE_FOG
      {
        float explored = smoothstep(0.0, 0.46, fogOfWarSight);
        float lit = smoothstep(0.52, 0.94, fogOfWarSight);
        // Remembered ground keeps its shapes but loses the sun: dim, faded and a warm umber.
        float light = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 dusk = mix(vec3(light), gl_FragColor.rgb, 0.45) * vec3(0.48, 0.405, 0.35);
        gl_FragColor.rgb = mix(fogColor, mix(dusk, gl_FragColor.rgb, lit), explored);
      }
    #endif`,
};

const installShaders = () => {
  Object.assign(THREE.ShaderChunk, chunks);
  // The first is for shaders of the game's own that take part; Three.js has already copied it into the others.
  for (const uniforms of [THREE.UniformsLib.fog, ...Object.values(THREE.ShaderLib).map((shader) => shader.uniforms)]) {
    if ("fogColor" in uniforms) Object.assign(uniforms, { fogOfWarMap: { value: texture } });
  }
};

/** Draws one player's fog of war over a scene. Create it before anything is drawn. */
export class FogOfWarLayer {
  private readonly fog = new THREE.Fog(SHROUD_COLOR);
  private source?: FogOfWar;
  private revision = -1;
  private settled = true;
  /** What the texture fades towards. */
  private readonly target = new Uint8Array(FOG_CELLS * FOG_CELLS);
  private readonly rows = new Uint8Array(FOG_CELLS * FOG_CELLS);

  constructor(private readonly scene: THREE.Scene) {
    installShaders();
  }

  /** Call it on every frame. It works only while what the player sees changes, and then uploads 36 KB. */
  update(source: FogOfWar | undefined, deltaSeconds: number) {
    const replaced = source !== this.source;
    if (replaced) {
      this.source = source;
      this.revision = -1;
      this.scene.fog = source ? this.fog : null;
    }
    if (!source) return;
    if (source.revision !== this.revision) {
      this.revision = source.revision;
      this.blur(source.cells);
      this.settled = false;
    }
    if (this.settled) return;
    this.fade(replaced ? 1 : 1 - Math.exp(-deltaSeconds / FADE_SECONDS));
    texture.needsUpdate = true;
  }

  /** One pass along each axis, with weights 1, 4, 6, 4 and 1. It melts the steps between cells into a soft, round edge. */
  private blur(cells: Uint8Array) {
    const { rows, target } = this;
    const last = cells.length - 1;
    // Reads past the ends give nothing, and rows running into each other do not matter: no map reaches the outermost cells.
    for (let index = 0; index <= last; index += 1) {
      rows[index] = (cells[index - 2] ?? 0) + (cells[index + 2] ?? 0)
        + 4 * ((cells[index - 1] ?? 0) + (cells[index + 1] ?? 0)) + 6 * cells[index]!;
    }
    for (let index = 0; index <= last; index += 1) {
      // Up to 512, for a visible cell among visible cells.
      target[index] = ((rows[index - 2 * FOG_CELLS] ?? 0) + (rows[index + 2 * FOG_CELLS] ?? 0)
        + 4 * ((rows[index - FOG_CELLS] ?? 0) + (rows[index + FOG_CELLS] ?? 0)) + 6 * rows[index]!) * 255 / 512;
    }
  }

  private fade(share: number) {
    const { target } = this;
    const shown = texture.image.data as Uint8Array;
    let settled = true;
    for (let index = 0; index < shown.length; index += 1) {
      const change = target[index]! - shown[index]!;
      if (change === 0) continue;
      // Whole steps of at least one, or the last of a fade would never arrive.
      const step = change * share;
      shown[index]! += change > 0 ? Math.ceil(step) : Math.floor(step);
      if (shown[index] !== target[index]) settled = false;
    }
    this.settled = settled;
  }
}
