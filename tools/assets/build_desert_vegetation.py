"""Build the map's straw grass and desert trees.

blender --background --python-exit-code 1 --python tools/assets/build_desert_vegetation.py -- [--out <dir>]

Writes two GLBs under `--out` (default art/workbench/desert-vegetation):

- `desert-grass.glb`: three beds of dry straw, each a scatter of low tufts. Blades are colored
  geometry with no texture, and their normals lean up, so a bed is lit as the ground it covers.
- `desert-trees.glb`: three trees with open crowns, so units stay in sight under them: `umbrella`,
  a flat acacia; `forked`, two leaning stems; `weathered`, half dead. Trunk, limbs and leaves share
  one material and one painted atlas. Heights are 1, and the game scales each tree.

Every mesh is budgeted in triangles because a map holds about 1,700 beds and 30 trees.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import sys

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument('--out', type=Path, default=ROOT / 'art/workbench/desert-vegetation')
args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
OUT = args.out.resolve()
UP = np.array((0., 0., 1.))
# Linear RGB.
STRAW_ROOT, STRAW_TIPS = (.2, .105, .038), ((.62, .41, .165), (.52, .32, .12), (.7, .5, .24), (.44, .29, .12))


def unit(vector):
    return np.asarray(vector, float) / max(np.linalg.norm(vector), 1e-9)


class Mesh:
    def __init__(self):
        self.points, self.normals, self.colors, self.uvs, self.faces = [], [], [], [], []

    def add(self, points, normals, colors, uvs, faces):
        base = len(self.points)
        self.points += [tuple(point) for point in points]
        self.normals += [tuple(normal) for normal in normals]
        self.colors += [(*color, 1.) for color in colors]
        self.uvs += [tuple(uv) for uv in uvs]
        self.faces += [tuple(base + index for index in face) for face in faces]

    def object(self, name, material):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.points, [], self.faces)
        mesh.materials.append(material)
        corner = np.empty(len(mesh.loops), np.int64)
        mesh.loops.foreach_get('vertex_index', corner)
        mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', np.array(self.uvs)[corner].ravel())
        mesh.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', np.array(self.colors).ravel())
        mesh.polygons.foreach_set('use_smooth', np.ones(len(mesh.polygons), bool))
        mesh.normals_split_custom_set_from_vertices(self.normals)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        return obj


# --- Grass -----------------------------------------------------------------------

def bed(seed):
    """Tufts scattered over a disc a little wider than the beds' spacing, so neighbours join up."""
    rng, mesh = random.Random(seed), Mesh()
    tufts = []
    while len(tufts) < 15:
        a, r = rng.uniform(0, math.tau), 1.25 * math.sqrt(rng.random())
        spot = np.array((math.cos(a) * r, math.sin(a) * r, 0))
        if all(np.linalg.norm(spot - other) > .38 for other in tufts):
            tufts.append(spot)
    for spot in tufts:
        size, tint = rng.uniform(.65, 1.1), rng.choice(STRAW_TIPS)
        blades = rng.randint(4, 6)
        for index in range(blades):
            a = (index + rng.random()) / blades * math.tau
            out = np.array((math.cos(a), math.sin(a), 0))
            side = np.array((-out[1], out[0], 0)) * math.cos(twist := rng.uniform(-.9, .9)) + out * math.sin(twist)
            height, lean, width = rng.uniform(.26, .5) * size, rng.uniform(.1, .34) * size, rng.uniform(.026, .042)
            root = spot + out * rng.uniform(.02, .09)
            middle, tip = root + out * lean * .35 + UP * height * .62, root + out * lean + UP * height
            shade, normal = rng.uniform(.8, 1.15), unit(UP + out * .35)
            top = np.array(tint) * shade
            low = np.array(STRAW_ROOT) * .55 + top * .3
            mesh.add([root - side * width - UP * .08, root + side * width - UP * .08, middle - side * width * .8, middle + side * width * .8, tip],
                     [normal] * 5, [low, low, top * .82, top * .82, top], [(0, 0)] * 5, [(0, 1, 3), (0, 3, 2), (2, 3, 4)])
    return mesh


# --- Trees -----------------------------------------------------------------------

# The atlas, in pixels: bark on the left, two leafy sprigs beside it.
ATLAS = (1024, 512)
BARK = 256
SPRIGS = ((256, 640), (640, 1024))


def paint_atlas():
    rng = np.random.default_rng(7)
    width, height = ATLAS
    pixels = np.zeros((height, width, 4), np.float32)
    pixels[..., :3] = (.2, .185, .08)
    y, x = np.mgrid[0:height, 0:BARK]
    # Bark: long furrows that split and close, pale on the ridges. It repeats up the trunk and around it.
    u, v = x / BARK * math.tau, y / height * math.tau
    furrow = sum(np.sin(k * u + 1.7 * np.sin(m * v + p) + p) / a for k, m, p, a in ((7, 1, .3, 1), (12, 2, 1.9, 1.3), (19, 3, 4.1, 2)))
    ridge = 1 / (1 + np.exp(-furrow * 2.2))
    speck = rng.random((height, BARK))
    speck = (speck + np.roll(speck, 1, 0) + np.roll(speck, 2, 0) + np.roll(speck, 1, 1)) / 4
    tone = .5 + .5 * ridge + .35 * (speck - .5)
    pixels[:, :BARK, :3] = np.array((.42, .285, .175)) * tone[..., None]
    pixels[:, :BARK, 3] = 1

    def stroke(center, along, length, breadth, color, left, right):
        """A leaflet: an ellipse with a paler midrib."""
        reach = int(length + 2)
        cx, cy = center
        x0, x1 = max(left, int(cx - reach)), min(right, int(cx + reach))
        y0, y1 = max(0, int(cy - reach)), min(height, int(cy + reach))
        if x0 >= x1 or y0 >= y1:
            return
        py, px = np.mgrid[y0:y1, x0:x1]
        a = (px - cx) * along[0] + (py - cy) * along[1]
        b = -(px - cx) * along[1] + (py - cy) * along[0]
        inside = (a / length) ** 2 + (b / breadth) ** 2 < 1
        block = pixels[y0:y1, x0:x1]
        block[inside, :3] = np.array(color) * (1 + .25 * (np.abs(b[inside]) < 1))[:, None]
        block[inside, 3] = 1

    # Sprigs: a twig with side twigs, each set with small dusty leaflets.
    for index, (left, right) in enumerate(SPRIGS):
        middle = (left + right) / 2
        twigs = [((middle, 10.), math.pi / 2, 430.)]
        for step in range(9):
            for way in (-1, 1):
                twigs.append(((middle + way * 4, 50. + step * 42), math.pi / 2 - way * rng.uniform(.75, 1.15), rng.uniform(95, 165) * (1 - step * .04)))
        for (x0, y0), angle, length in twigs:
            bend = rng.uniform(-.5, .5)
            for t in np.linspace(0, 1, int(length / 5)):
                heading = angle + bend * t
                spot = (x0 + math.cos(angle + bend * t / 2) * length * t, y0 + math.sin(angle + bend * t / 2) * length * t)
                stroke(spot, (math.cos(heading), math.sin(heading)), 5, 2.4, (.2, .13, .07), left + 4, right - 4)
                if t < .12 or rng.random() < (.12, .3)[index]:
                    continue
                for way in (-1, 1):
                    lean = heading + way * rng.uniform(.7, 1.2)
                    along = (math.cos(lean), math.sin(lean))
                    size = rng.uniform(8, 12)
                    dry = rng.random()
                    color = np.array((.215, .2, .075)) * rng.uniform(.75, 1.2) if dry > .22 else np.array((.36, .25, .09))
                    stroke((spot[0] + along[0] * size, spot[1] + along[1] * size), along, size, size * .42, color, left + 4, right - 4)
    image = bpy.data.images.new('desert-tree-atlas', width, height, alpha=True, float_buffer=False)
    # Image pixels are stored as shown, in sRGB.
    pixels[..., :3] = np.where(pixels[..., :3] < .0031308, pixels[..., :3] * 12.92, 1.055 * np.clip(pixels[..., :3], 0, 1) ** (1 / 2.4) - .055)
    image.pixels.foreach_set(pixels.ravel())
    image.pack()
    return image


def tube(mesh, points, radii, sides, rng, tint=1.):
    """A limb: rings around a curve, its bark running along it."""
    points = np.array(points)
    ways = np.gradient(points, axis=0)
    side = unit(np.cross(ways[0], (1, 0, 0) if abs(unit(ways[0])[0]) < .8 else (0, 1, 0)))
    ring_points, ring_normals, uvs, colors = [], [], [], []
    travelled = rng.random()
    for index, (point, way, radius) in enumerate(zip(points, ways, radii)):
        way = unit(way)
        side = unit(side - way * side.dot(way))
        across = np.cross(way, side)
        if index:
            travelled += np.linalg.norm(point - points[index - 1]) / .32
        for k in range(sides + 1):
            a = k % sides / sides * math.tau
            out = side * math.cos(a) + across * math.sin(a)
            ring_points.append(point + out * radius * (1 + .14 * math.sin(3 * a + index * 1.3)))
            ring_normals.append(out)
            uvs.append((k / sides * BARK / ATLAS[0], travelled))
            colors.append(np.ones(3) * tint)
    # The atlas cannot repeat, so the bark runs up and down again within it.
    uvs = [(u, .02 + .96 * abs(v % 2 - 1)) for u, v in uvs]
    row = sides + 1
    faces = [face for i in range(len(points) - 1) for k in range(sides)
             for face in ((i * row + k, i * row + k + 1, (i + 1) * row + k + 1), (i * row + k, (i + 1) * row + k + 1, (i + 1) * row + k))]
    mesh.add(ring_points, ring_normals, colors, uvs, faces)


def limb(rng, start, way, length, rise, wobble, steps):
    """A curve that sets off along `way` and bends toward level or upright by `rise`."""
    points, way = [np.array(start)], unit(way)
    for _ in range(steps):
        way = unit(way + UP * rise / steps + np.array([rng.gauss(0, wobble) for _ in range(3)]))
        points.append(points[-1] + way * length / steps)
    return points, way


def leaves(mesh, rng, at, heart, spread, count, size, dry):
    """Sprigs around a twig's end, lying mostly level so the crown stays thin and open."""
    for _ in range(count):
        a = rng.uniform(0, math.tau)
        out = np.array((math.cos(a), math.sin(a), rng.uniform(-.12, .5)))
        root = at + out * spread * rng.uniform(0, .5) + UP * rng.uniform(-.2, .35) * spread
        along, scale = unit(out), size * rng.uniform(.8, 1.2)
        side = unit(np.cross(along, UP + np.array([rng.gauss(0, .45) for _ in range(3)])))
        left, right = SPRIGS[rng.random() < dry]
        u0, u1 = left / ATLAS[0], right / ATLAS[0]
        corners = [root - side * scale * .4, root + side * scale * .4, root + side * scale * .4 + along * scale, root - side * scale * .4 + along * scale]
        # Lit as one rounded crown rather than as separate cards; deeper leaves are a shade darker.
        normals = [unit(unit(corner - heart) * .55 + UP * .8) for corner in corners]
        depth = [.72 + .4 * min(1, max(0, (corner[2] - heart[2]) / .28)) for corner in corners]
        mesh.add(corners, normals, [np.ones(3) * value for value in depth], [(u0, .01), (u1, .01), (u1, .99), (u0, .99)], [(0, 1, 2), (0, 2, 3)])


def grow(seed, stems, trunk, girth, limbs, crown, rise, twigs, sprigs, size, bare, dry):
    """One tree of height about 1. Each stem forks into limbs, each limb into twigs with leaves at their ends."""
    rng, mesh = random.Random(seed), Mesh()
    heart = np.array((0, 0, crown - .16))
    for stem in range(stems):
        a = stem / stems * math.tau + rng.uniform(-.3, .3)
        lean = (.12 if stems == 1 else .55) * np.array((math.cos(a), math.sin(a), 0))
        points, way = limb(rng, lean * .06 - UP * .04, UP + lean, trunk, .1, .09, 5)
        width = girth / math.sqrt(stems)
        # The foot flares into its roots.
        tube(mesh, points, [width * r for r in (1.75, 1.12, .92, .84, .78, .66)], 8, rng)
        for index in range(limbs):
            b = (index + rng.uniform(-.25, .25)) / limbs * math.tau + a
            fork = points[-1] if index % 2 else points[-2] * .35 + points[-1] * .65
            out = np.array((math.cos(b), math.sin(b), rng.uniform(.75, 1.25))) + lean
            reach = rng.uniform(.8, 1.1) * (crown - fork[2]) * .92
            arm, heading = limb(rng, fork, out, reach, rise, .12, 4)
            tube(mesh, arm, [width * r for r in (.56, .44, .36, .28, .2)], 6, rng, 1.05)
            for twig in range(twigs):
                c = b + (twig - (twigs - 1) / 2) * rng.uniform(.6, 1.) + rng.uniform(-.2, .2)
                source = arm[-1 - (twig % 2)]
                branch, _ = limb(rng, source, (math.cos(c), math.sin(c), rng.uniform(.15, .6)), rng.uniform(.1, .2), rise * .6, .16, 3)
                tube(mesh, branch, [width * r for r in (.24, .17, .11, .05)], 4, rng, 1.12)
                if rng.random() > bare:
                    leaves(mesh, rng, branch[-1], heart, .12, sprigs, size, dry)
                    leaves(mesh, rng, branch[1], heart, .1, sprigs // 2, size, dry)
    return mesh


TREES = dict(
    umbrella=dict(seed=11, stems=1, trunk=.46, girth=.042, limbs=5, crown=.86, rise=-.55, twigs=4, sprigs=7, size=.17, bare=.05, dry=.25),
    forked=dict(seed=23, stems=2, trunk=.4, girth=.05, limbs=3, crown=.84, rise=-.2, twigs=4, sprigs=6, size=.165, bare=.12, dry=.4),
    weathered=dict(seed=37, stems=1, trunk=.4, girth=.046, limbs=5, crown=.92, rise=.25, twigs=3, sprigs=6, size=.15, bare=.5, dry=.85),
)


# --- Export ------------------------------------------------------------------------

def material(name, image=None):
    result = bpy.data.materials.new(name)
    result.use_nodes = True
    result.use_backface_culling = False
    nodes, links = result.node_tree.nodes, result.node_tree.links
    shader = nodes.get('Principled BSDF')
    shader.inputs['Roughness'].default_value, shader.inputs['Metallic'].default_value = .92, 0
    if image:
        texture = nodes.new('ShaderNodeTexImage')
        texture.image = image
        links.new(texture.outputs['Color'], shader.inputs['Base Color'])
        # A cut-out: the exporter turns this comparison into glTF's alpha mask.
        cut = nodes.new('ShaderNodeMath')
        cut.operation = 'GREATER_THAN'
        cut.inputs[1].default_value = .35
        links.new(texture.outputs['Alpha'], cut.inputs[0])
        links.new(cut.outputs[0], shader.inputs['Alpha'])
    return result


def export(objects, filename):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    path = OUT / filename
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True, export_yup=True, export_image_format='WEBP',
                              export_image_quality=88, export_vertex_color='ACTIVE', export_all_vertex_colors=False)
    return dict(path=filename, bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                meshes={obj.name: dict(triangles=len(obj.data.polygons), height=round(max(v.co.z for v in obj.data.vertices), 3),
                                       reach=round(max(math.hypot(v.co.x, v.co.y) for v in obj.data.vertices), 3)) for obj in objects})


bpy.ops.wm.read_factory_settings(use_empty=True)
OUT.mkdir(parents=True, exist_ok=True)
straw = material('dry straw')
grass = [bed(seed).object(f'straw-bed-{index}', straw) for index, seed in enumerate((3, 5, 8), 1)]
bark = material('desert tree', paint_atlas())
trees = [grow(**shape).object(name, bark) for name, shape in TREES.items()]
exports = [export(grass, 'desert-grass.glb'), export(trees, 'desert-trees.glb')]
(OUT / 'export.json').write_text(json.dumps(exports, indent=2) + '\n')
print('VEGETATION', json.dumps(exports), flush=True)
