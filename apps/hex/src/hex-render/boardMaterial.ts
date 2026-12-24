import * as THREE from "three";

export interface GroundTexture {
  readonly colorUrl: string;
  readonly normalUrl?: string;
  /** World units one repeat covers. */
  readonly size: number;
  readonly tint?: THREE.ColorRepresentation;
  /** Multiplies the tint, and may exceed 1 to lift a dark scan. */
  readonly brightness?: number;
  readonly normalStrength?: number;
}

export interface BoardLook {
  /** What `BoardTile.surface` indexes. */
  readonly surfaces: readonly [GroundTexture, GroundTexture, GroundTexture, GroundTexture];
  readonly cliff: GroundTexture;
}

/** Rows of the overlay texture, one texel per tile in each. */
export const OVERLAY_ROWS = { fill: 0, outline: 1, outlineEdges: 2, rim: 3, glow: 4 } as const;

const pars = /* glsl */ `
  varying vec3 vBoard;
  varying vec3 vBoardNormal;
  varying vec4 vSurface;
  varying vec2 vGround;
  varying float vEdge;
  varying float vAlong;
  varying float vLateral;
  flat varying int vTile;
  flat varying int vDirection;
`;

const fragmentPars = /* glsl */ `
  uniform sampler2D surfaceColor[4];
  uniform sampler2D surfaceNormal[4];
  uniform vec4 surfaceTint[4];
  uniform float surfaceNormalStrength[4];
  uniform sampler2D cliffColor;
  uniform sampler2D cliffNormal;
  uniform vec4 cliffTint;
  uniform float cliffNormalStrength;
  uniform sampler2D overlay;
  uniform float apothem;

  vec4 overlayTexel(int row) { return texelFetch(overlay, ivec2(vTile, row), 0); }
  /** Where the nearer corner of this edge lies: x along the edge, y in from it. */
  vec2 fromCorner() { return vec2(apothem * 0.57735 - abs(vLateral), vEdge); }
  /** Distance to the neighbouring edge's line, whose corner with this edge is 120 degrees. */
  float besideEdge(vec2 corner) { return dot(corner, vec2(0.86603, 0.5)); }
  /** Distance from the hex's outline with its corners rounded, so light along it does not crease there. */
  float rimDepth() {
    float beside = besideEdge(fromCorner());
    float blend = max(0.2 - abs(beside - vEdge), 0.0);
    return min(beside, vEdge) - blend * blend / 0.8;
  }
  /** Distance to the nearest of the marked edges, around the outside of a corner too. */
  float markedDepth(int edges) {
    if (((edges >> vDirection) & 1) == 1) return vEdge;
    int beside = (vDirection + (vAlong > 0.0 ? 1 : 5)) % 6;
    if (((edges >> beside) & 1) == 0) return 1e3;
    vec2 corner = fromCorner();
    return dot(corner, vec2(-0.5, 0.86603)) > 0.0 ? besideEdge(corner) : length(corner);
  }
  vec3 groundTexel(sampler2D source, vec2 at, vec2 atX, vec2 atY, float scale) {
    return textureGrad(source, at * scale, atX * scale, atY * scale).rgb;
  }
  void paint(inout vec3 color, vec3 ink, float alpha) { color = mix(color, ink, clamp(alpha, 0.0, 1.0)); }
`;

const loader = new THREE.TextureLoader();

/**
 * Lit ground whose textures blend across tiles, rock on cliffs and crags, the hex grid, and the
 * tactical overlay. Overlays are drawn here rather than as meshes, so they follow every slope
 * exactly and never flicker against the ground.
 */
export const createBoardMaterial = (look: BoardLook, overlay: THREE.DataTexture, hexSize: number) => {
  const textures: Promise<THREE.Texture>[] = [];
  const load = (url: string, color: boolean) => {
    const texture = new THREE.Texture();
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
    if (color) texture.colorSpace = THREE.SRGBColorSpace;
    textures.push(loader.loadAsync(url).then(({ image }) => {
      texture.image = image;
      texture.needsUpdate = true;
      return texture;
    }));
    return texture;
  };
  const tint = ({ tint: color = 0xffffff, brightness = 1, size }: GroundTexture) => {
    const { r, g, b } = new THREE.Color(color).multiplyScalar(brightness);
    return new THREE.Vector4(r, g, b, 1 / size);
  };
  const flat = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  flat.needsUpdate = true;
  const normalOf = ({ normalUrl }: GroundTexture) => (normalUrl ? load(normalUrl, false) : flat);
  const uniforms = {
    surfaceColor: { value: look.surfaces.map(({ colorUrl }) => load(colorUrl, true)) },
    surfaceNormal: { value: look.surfaces.map(normalOf) },
    surfaceTint: { value: look.surfaces.map(tint) },
    surfaceNormalStrength: { value: look.surfaces.map(({ normalStrength }) => normalStrength ?? 0) },
    cliffColor: { value: load(look.cliff.colorUrl, true) },
    cliffNormal: { value: normalOf(look.cliff) },
    cliffTint: { value: tint(look.cliff) },
    cliffNormalStrength: { value: look.cliff.normalStrength ?? 0 },
    overlay: { value: overlay },
    apothem: { value: (Math.sqrt(3) / 2) * hexSize },
  };
  const material = new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `
      attribute vec4 surface;
      attribute vec4 cell;
      attribute vec2 ground;
      uniform float apothem;
      ${pars}
    ` + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      vBoard = position;
      vBoardNormal = normal;
      vSurface = surface;
      vGround = ground;
      vEdge = cell.x;
      vAlong = cell.w * (cell.x < 0.0 ? 0.0 : 1.0);
      vLateral = vAlong * (apothem - cell.x) * 0.57735;
      vDirection = int(cell.y + 0.5);
      vTile = int(cell.z + 0.5);
    `);
    shader.fragmentShader = pars + fragmentPars + shader.fragmentShader
      .replace("#include <color_fragment>", `
        #include <color_fragment>
        // Rock takes the cliff texture on its steep sides; sand keeps its own on every slope.
        vec3 steep = pow(abs(normalize(vBoardNormal)), vec3(3.0));
        vec3 facing = mix(vec3(0.0, 1.0, 0.0), steep / (steep.x + steep.y + steep.z), vGround.x);
        // Derivatives are undefined inside the branches below, so they are taken here.
        vec2 plan = vBoard.xz, planX = dFdx(plan), planY = dFdy(plan);
        vec3 top = vec3(0.0);
        ${[0, 1, 2, 3].map((index) => `
        if (vSurface[${index}] > 0.0) top += vSurface[${index}] * surfaceTint[${index}].rgb
          * groundTexel(surfaceColor[${index}], plan, planX, planY, surfaceTint[${index}].w);`).join("")}
        vec3 side = facing.x * texture2D(cliffColor, vBoard.zy * cliffTint.w).rgb
          + facing.z * texture2D(cliffColor, vBoard.xy * cliffTint.w).rgb;
        diffuseColor.rgb *= (top * facing.y + side * cliffTint.rgb) * vGround.y;
        // The grid: a fine dark seam, lost on rock where no one walks.
        if (vEdge >= 0.0) {
          float pixel = fwidth(vEdge);
          float seam = 1.0 - smoothstep(0.012, 0.012 + max(0.03, pixel), vEdge);
          diffuseColor.rgb *= 1.0 - 0.42 * seam * (1.0 - vGround.x);
        }
      `)
      .replace("#include <normal_fragment_maps>", `
        #include <normal_fragment_maps>
        vec3 bump = vec3(0.0);
        ${[0, 1, 2, 3].map((index) => `
        if (vSurface[${index}] * surfaceNormalStrength[${index}] > 0.0) {
          vec2 tilt = groundTexel(surfaceNormal[${index}], plan, planX, planY, surfaceTint[${index}].w).xy * 2.0 - 1.0;
          bump += vSurface[${index}] * facing.y * surfaceNormalStrength[${index}] * vec3(tilt.x, 0.0, -tilt.y);
        }`).join("")}
        {
          vec2 tiltX = texture2D(cliffNormal, vBoard.zy * cliffTint.w).xy * 2.0 - 1.0;
          vec2 tiltZ = texture2D(cliffNormal, vBoard.xy * cliffTint.w).xy * 2.0 - 1.0;
          bump += cliffNormalStrength * (facing.x * vec3(0.0, tiltX.y, tiltX.x) + facing.z * vec3(tiltZ.x, tiltZ.y, 0.0));
        }
        normal = normalize(normal + (viewMatrix * vec4(bump, 0.0)).xyz);
      `)
      // After tone mapping, so overlay colours match the interface exactly.
      .replace("#include <dithering_fragment>", `
        #include <dithering_fragment>
        if (vEdge >= 0.0) {
          vec4 fill = overlayTexel(${OVERLAY_ROWS.fill});
          paint(gl_FragColor.rgb, fill.rgb, fill.a);
          vec4 glow = overlayTexel(${OVERLAY_ROWS.glow});
          paint(gl_FragColor.rgb, glow.rgb, glow.a * 0.16);
          vec2 outlineShape = overlayTexel(${OVERLAY_ROWS.outlineEdges}).rg * 255.0;
          int edges = int(outlineShape.x + 0.5);
          vec4 outline = overlayTexel(${OVERLAY_ROWS.outline});
          if (outline.a > 0.0) paint(gl_FragColor.rgb, outline.rgb, outline.a * (1.0 - smoothstep(0.0, outlineShape.y / 100.0, markedDepth(edges))));
          // Low sun caught on the bevel: light that fades inward, and a hair of crest where it is brightest.
          vec4 rim = overlayTexel(${OVERLAY_ROWS.rim});
          float depth = rimDepth(), pixel = fwidth(vEdge);
          float feathered = 1.0 - smoothstep(0.0, 0.254 * apothem, depth);
          float crest = 1.0 - smoothstep(0.3 * pixel, 0.95 * pixel, abs(depth - max(0.05, pixel)));
          paint(gl_FragColor.rgb, rim.rgb, rim.a * max(0.55 * feathered, 0.72 * crest));
        }
      `);
  };
  const ready = Promise.all(textures).then(() => {});
  const dispose = () => {
    material.dispose();
    flat.dispose();
    void Promise.allSettled(textures).then((results) => {
      for (const result of results) if (result.status === "fulfilled") result.value.dispose();
    });
  };
  return { material, ready, dispose };
};
