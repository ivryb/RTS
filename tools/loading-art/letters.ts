import * as THREE from "three";

type Outline = readonly (readonly [number, number])[];
interface Glyph { outline: Outline; hole?: Outline }

/** Letters five wide and seven tall, with the chamfered corners of the Command Center's armor. */
const WIDTH = 5;
const HEIGHT = 7;
const GAP = 1.15;
const GLYPHS: Record<string, Glyph> = {
  D: {
    outline: [[0, 0], [3.7, 0], [5, 1.3], [5, 5.7], [3.7, 7], [0, 7]],
    hole: [[1.5, 1.5], [1.5, 5.5], [3.1, 5.5], [3.5, 5.1], [3.5, 1.9], [3.1, 1.5]],
  },
  U: { outline: [[1.3, 0], [3.7, 0], [5, 1.3], [5, 7], [3.5, 7], [3.5, 1.9], [3.1, 1.5], [1.9, 1.5], [1.5, 1.9], [1.5, 7], [0, 7], [0, 1.3]] },
  N: { outline: [[0, 0], [1.5, 0], [1.5, 4.2], [3.5, 0], [5, 0], [5, 7], [3.5, 7], [3.5, 2.8], [1.5, 7], [0, 7]] },
  E: { outline: [[0, 0], [5, 0], [5, 1.5], [1.5, 1.5], [1.5, 2.8], [4.2, 2.8], [4.2, 4.2], [1.5, 4.2], [1.5, 5.5], [5, 5.5], [5, 7], [0, 7]] },
  7: { outline: [[1, 0], [2.7, 0], [5, 5.1], [5, 7], [0, 7], [0, 5.5], [3.3, 5.5]] },
};

const path = <Shape extends THREE.Path>(shape: Shape, outline: Outline) => {
  shape.setFromPoints(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  return shape;
};

/** Stands `text` up as monoliths `height` metres tall, centred on the origin and facing +Z. */
export const createMonoliths = (text: string, height: number, material: THREE.Material) => {
  const group = new THREE.Group();
  const span = text.length * WIDTH + (text.length - 1) * GAP;
  [...text].forEach((character, index) => {
    const glyph = GLYPHS[character];
    if (!glyph) throw new Error(`No letter drawn for ${character}`);
    const shape = path(new THREE.Shape(), glyph.outline);
    if (glyph.hole) shape.holes.push(path(new THREE.Path(), glyph.hole));
    const letter = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, {
      depth: 1.7, bevelEnabled: true, bevelSize: 0.09, bevelThickness: 0.09, bevelSegments: 1,
    }), material);
    letter.position.set(-span / 2 + index * (WIDTH + GAP), 0, -0.85);
    letter.castShadow = letter.receiveShadow = true;
    group.add(letter);
  });
  group.scale.setScalar(height / HEIGHT);
  return group;
};
