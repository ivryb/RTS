"""Author the "Three knuckles" Titanium Deposit after its approved concept image.

blender --background --threads 8 --python-exit-code 1 --python tools/assets/build_titanium_three_knuckles.py -- [--seed 5 1 3 9] [--out <dir>] [--draft]

Concept: art/workbench/terrain-composite/ore-designs-v2/three-knuckles.png. Three boulders
that touch: a long dominant one behind, a half-size and a quarter-size one in front of its
ends. Their steep faces are dark titanium ore, broken into facets and crossed by silver veins;
the tops wear a skin of desert sandstone, and sand is banked against the feet with pebbles in it.
Mined out, the same boulders stand lower, their ore faces broken back, all weathered sandstone.

Each seed in VARIANTS places the boulders its own way and exports `seed-<n>/deposit.glb` under
`--out` (default art/workbench/titanium-three-knuckles): the meshes `full` and `depleted`, each
with one material and one atlas. `--draft` stops before the bake and renders both high-poly
sources from the game's camera. `docs/titanium_deposit.md` says how to review and install one.

How a build goes:
1. Boulders. Each is the hull of a few planes: a broad top, leaning sides, and shoulders cut
   between them. An icosphere is projected onto that hull, then pushed in and out by flat chips
   at two sizes, and split by a few cracks.
2. Paint. Each vertex gets how much sandstone, sand and wear it carries, its chip's tone, and its
   distance to the nearest crack and vein. One procedural material turns those into the surface,
   reading its sandstone from the terrain's own cliff, scree and sand photographs.
3. Runtime. The high-poly is decimated to the triangle budget and the surface baked onto it.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import sys
import time

import bmesh
import bpy
from mathutils import Matrix, Vector
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
CLIFF_COLOR = 'assets/textures/terrain/oxide-cliff-color.webp'
SCREE_COLOR = 'assets/textures/terrain/oxide-scree-color.webp'
CLIFF_GRAIN = 'assets/source/polyhaven/titanium/cliff_side_diff_2k.jpg'
GROUND_COLOR = 'assets/textures/terrain/sand-scan.webp'
# The main game multiplies its sand tile by hsl(29, 94%, 75%); linear RGB here.
GROUND_TINT = (.966, .51, .228)
FOOTPRINT_RADIUS = 5.35
# Per state: triangles, atlas pixels.
BUDGET = dict(full=(9000, 1024), depleted=(4500, 512))
# The model is authored on a stage turned 45 degrees from the game, where +X is screen
# right and -Y is toward the camera; objects carry the turn until export applies it.
STAGE_TURN = math.radians(45)
# Boulders as (x, y, yaw in degrees, half length, half width, height, bearing whose sides keep
# their sandstone), and the cracks across each as (bearing and slope of its plane in degrees, offset).
VARIANTS = {
    5: [((.35, 1.0, -24, 3.75, 2.1, 3.2, -10), [(8, 42, .25), (-12, 80, .9)]),
        ((-2.75, -1.35, -14, 1.95, 1.6, 2.05, 200), [(-20, 76, .15)]),
        ((2.75, -1.75, 8, 1.5, 1.2, 1.3, -30), [(-84, 28, .2)])],
    1: [((-.4, .95, 20, 3.7, 2.0, 3.0, 190), [(172, 44, .2), (10, 80, .9)]),
        ((2.8, -1.1, 22, 1.95, 1.65, 2.1, -20), [(-155, 74, .1)]),
        ((-2.55, -1.85, -12, 1.45, 1.2, 1.2, 215), [(-96, 30, .1)])],
    3: [((-.9, .75, -52, 3.4, 2.15, 3.35, 60), [(12, 46, .2), (165, 78, .8)]),
        ((2.2, .9, 34, 2.0, 1.55, 1.9, 20), [(-70, 70, .1)]),
        ((1.7, -2.35, -16, 1.5, 1.15, 1.25, -40), [(-100, 34, .1)])],
    9: [((.9, .5, 38, 3.3, 2.1, 2.75, 10), [(-170, 45, .1), (15, 80, .9)]),
        ((-2.5, .8, 64, 2.1, 1.6, 2.35, 150), [(-60, 66, .2)]),
        ((-1.5, -2.4, 6, 1.6, 1.15, 1.2, 230), [(-88, 30, .05)])],
}


def unit(vector):
    vector = np.asarray(vector, float)
    return vector / np.linalg.norm(vector)


def staged(vector):
    return np.array(Matrix.Rotation(-STAGE_TURN, 3, 'Z') @ Vector(vector))


# Directions from the scene toward the game's sun and camera, on the stage.
SUN = unit(staged((-.518, -.327, .791)))
VIEW = unit(staged((.528, -.528, .666)))
# Linear RGB. The sandstone is the terrain cliff's: tan where worn, rust in its patches.
CRUST_PALE, CRUST_RUST, HOLLOW = (.31, .168, .08), (.215, .105, .049), (.24, .14, .075)
ORE_TINT, ORE_VEIN = (1.03, 1, .96), (.86, .86, .87)

parser = argparse.ArgumentParser()
parser.add_argument('--seed', type=int, nargs='+', default=list(VARIANTS), choices=VARIANTS)
parser.add_argument('--draft', action='store_true', help='render the high-poly sources from the game camera without baking')
parser.add_argument('--out', type=Path, default=ROOT / 'art/workbench/titanium-three-knuckles')
args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
OUT = args.out.resolve()
started = time.time()


def log(message):
    print(f'KNUCKLES {time.time() - started:6.1f}s {message}', flush=True)


# --- Noise and mesh arrays ---------------------------------------------------

def hashed(x, y, z, seed):
    """Integer lattice points to [0, 1)."""
    value = (x * 73856093) ^ (y * 19349663) ^ (z * 83492791) ^ (seed * 2654435761)
    value = (value ^ (value >> 13)) * 1274126177
    return ((value ^ (value >> 16)) & 0xFFFFFF) / 0x1000000


def value_noise(points, seed):
    """Smooth noise in [-1, 1] over an (N, 3) array."""
    cell = np.floor(points).astype(np.int64)
    blend = points - cell
    blend = blend * blend * (3 - 2 * blend)
    total = 0
    for corner in range(8):
        step = np.array(((corner >> 0) & 1, (corner >> 1) & 1, (corner >> 2) & 1))
        weight = np.prod(np.where(step, blend, 1 - blend), axis=1)
        total = total + weight * hashed(cell[:, 0] + step[0], cell[:, 1] + step[1], cell[:, 2] + step[2], seed)
    return total * 2 - 1


def fbm(points, seed, octaves=3, gain=.5):
    total, amplitude, reach = 0, 1, 0
    for octave in range(octaves):
        total = total + amplitude * value_noise(points * 2 ** octave + octave * 17.3, seed + octave)
        reach += amplitude
        amplitude *= gain
    return total / reach


def chips(points, seed):
    """Shallow scars that meet along sharp ridges, as stone breaks: each scattered cell is a
    tilted hollow, and the surface is the lowest of them. Returns each point's height, a
    random value per scar, and how far the next scar lies above this one (0 on a ridge)."""
    cell = np.floor(points).astype(np.int64)
    best, second, roll = np.full(len(points), 9.), np.full(len(points), 9.), np.zeros(len(points))
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dz in (-1, 0, 1):
                near = cell + (dx, dy, dz)
                rolls = [hashed(near[:, 0], near[:, 1], near[:, 2], seed + k) for k in range(8)]
                away = points - (near + np.stack(rolls[:3], 1))
                height = .4 * rolls[6] + ((np.stack(rolls[3:6], 1) - .5) * away).sum(1) * 1.4 + .3 * (away ** 2).sum(1)
                lower = height < best
                second = np.where(lower, best, np.minimum(second, height))
                best[lower] = height[lower]
                roll[lower] = rolls[7][lower]
    return best - .15, roll, second - best


def smoothstep(value, low, high):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def bearing(degrees, slope):
    """The outward normal of a face that looks toward `degrees` and leans `slope` from level."""
    a, s = math.radians(degrees), math.radians(slope)
    return np.array((math.cos(a) * math.sin(s), math.sin(a) * math.sin(s), math.cos(s)))


def sphere(level):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=level, radius=1)
    points = np.array([vertex.co for vertex in bm.verts])
    faces = np.array([[vertex.index for vertex in face.verts] for face in bm.faces])
    bm.free()
    return points, faces


def vertex_normals(points, faces):
    a, b, c = points[faces[:, 0]], points[faces[:, 1]], points[faces[:, 2]]
    face = np.cross(b - a, c - a)
    total = np.stack([sum(np.bincount(faces[:, k], face[:, axis], len(points)) for k in range(3)) for axis in range(3)], 1)
    return total / np.maximum(np.linalg.norm(total, axis=1, keepdims=True), 1e-12)


def blurred(values, faces, repeat):
    """Average values over neighbouring vertices, `repeat` times."""
    count = np.maximum(np.bincount(faces.ravel(), minlength=len(values)) * 2, 1)
    for _ in range(repeat):
        total = sum(np.bincount(faces[:, i], values[faces[:, j]], len(values)) for i in range(3) for j in range(3) if i != j)
        values = total / count
    return values


# --- The outcrop ---------------------------------------------------------------

class Boulder:
    """The hull of a few planes around a core, all seen from which it is one height per direction."""

    def __init__(self, rng, shape, cracks, seed):
        x, y, yaw, self.length, self.width, self.height, crust = shape
        self.seed, self.core, self.yaw = seed, np.array((x, y, self.height * .35)), yaw
        self.crust = bearing(yaw + crust, 78)
        self.cracks = [(bearing(yaw + a, s), offset) for a, s, offset in cracks]
        # A crest: the top is two faces that meet along the boulder, each tilted its own way.
        top = self.core + (0, 0, self.height * .65)
        planes = [(bearing(yaw + rng.uniform(-30, 30), rng.uniform(6, 11)), top),
                  (bearing(yaw + 180 + rng.uniform(-40, 40), rng.uniform(9, 15)), top - (0, 0, .04))]
        sides = 9 if self.length > 3 else 8
        for index in range(sides):
            a = (index + rng.uniform(-.28, .28)) * 360 / sides
            reach = self.reach(a) * rng.uniform(.9, 1.06)
            planes.append((bearing(yaw + a, rng.uniform(68, 84)), self.core + bearing(yaw + a, 90) * reach))
        for index in range(sides):
            a = (index + .5 + rng.uniform(-.35, .35)) * 360 / sides
            low = self.core + bearing(yaw + a, 90) * self.reach(a) * rng.uniform(.8, .93)
            planes.append((bearing(yaw + a, rng.uniform(36, 58)), low + (0, 0, self.height * rng.uniform(.34, .5))))
        self.normals = np.array([normal for normal, _ in planes])
        self.offsets = np.array([normal @ (point - self.core) for normal, point in planes])

    def reach(self, degrees):
        a = math.radians(degrees)
        return 1 / math.hypot(math.cos(a) / self.length, math.sin(a) / self.width)

    def outside(self, points):
        """Roughly how far points lie outside the hull; negative within."""
        return ((points - self.core) @ self.normals.T - self.offsets).max(1)

    def surface(self, level, mined):
        ball, faces = sphere(level)
        turn = np.array(Matrix.Rotation(math.radians(self.yaw), 3, 'Z'))
        way = ball * (self.length, self.width, self.height * .7) @ turn.T
        way /= np.linalg.norm(way, axis=1, keepdims=True)
        lean = way @ self.normals.T
        far = np.where(lean > 1e-3, self.offsets / np.maximum(lean, 1e-3), 1e9)
        # Straight down there is no plane; the boulder goes on under the ground.
        distance = np.minimum(far.min(1), 6)
        # Faces blend into each other near an edge: relief pushed along one plane's normal beside
        # another's tears the surface into folds there.
        outward = np.exp(-(far - far.min(1, keepdims=True)) / (.09 * self.length)) @ self.normals
        outward /= np.linalg.norm(outward, axis=1, keepdims=True)
        points = self.core + way * distance[:, None]
        points[:, 2] = np.maximum(points[:, 2], -1.1)

        warped = points + .22 * np.stack([fbm(points * .9 + shift, self.seed + 40) for shift in (0, 31, 67)], 1)
        size = .55 + .45 * min(self.length / 3.6, 1)
        big, tone, big_edge = chips(warped / (1.5 * size), self.seed + 1)
        small, small_tone, small_edge = chips(warped / (.62 * size), self.seed + 2)
        # Sandstone: the bearing that keeps its skin, and loose patches elsewhere.
        patch = fbm(points * .55 + 9, self.seed + 5)
        crust = smoothstep(outward @ self.crust + .35 * patch, .62, .9) * (outward[:, 2] < .75)
        crust = np.maximum(crust, smoothstep(patch, .3, .52) * .9)
        push = big * .8 * size + small * .22 * size + .02 * fbm(points * 5, self.seed + 6)
        crack, vein = np.full(len(points), 9.), np.full(len(points), 9.)
        wander = .45 * fbm(points * .7 + 3, self.seed + 7) + .09 * fbm(points * 3.1, self.seed + 8)
        for index, (normal, offset) in enumerate(self.cracks):
            side = (points - self.core) @ normal - offset + wander
            push += np.where(side > 0, .05, -.03) * (1 if index == 0 else .6) - .13 * np.exp(-(side / .035) ** 2)
            crack = np.minimum(crack, np.abs(side))
            # A vein leaves the crack at a slant, so the two part company along the face.
            slant = (points - self.core) @ unit(normal + .35 * np.cross(normal, (0, 0, 1))) - offset * .4 + wander * 1.6
            vein = np.minimum(vein, np.abs(slant))
        if mined:
            # The ore has gone block by block; what it leaves steps back and stands lower.
            taken = (1 - crust) * smoothstep(points[:, 2], .1, .5)
            blocks, block_tone, block_edge = chips(warped / (.85 * size), self.seed + 11)
            push += taken * (blocks * .7 - .1) * size
            tone, small_edge = block_tone, np.minimum(small_edge, block_edge)
        points = points + outward * push[:, None]
        if mined:
            points[:, 2] *= .8
        up = blurred(vertex_normals(points, faces)[:, 2], faces, 30 if level > 7 else 18)
        ragged = fbm(points * 1.4 + 5, self.seed + 9, 4)
        dust = smoothstep(up + .2 * ragged, .66, .86)
        # Ore shows through the skin of the top where it has worn, most of all beside the cracks.
        dust *= 1 - .9 * smoothstep(fbm(points * 1.1 + 21, self.seed + 10, 4) - crack * .2, .0, .24)
        foot = .32 + .3 * ragged + .25 * (up > .5)
        sand = smoothstep(foot - points[:, 2], -.12, .16)
        near_foot = smoothstep(.75 + .5 * ragged - points[:, 2], 0, .5) * .75
        convex = np.einsum('ij,ij->i', points - np.stack([blurred(points[:, k], faces, 10) for k in range(3)], 1), outward)
        return Surface(points, faces, dict(
            Masks=np.stack([np.maximum.reduce([dust, crust, near_foot]), sand, smoothstep(convex, .01, .035)], 1),
            Facets=np.stack([tone, small_tone, np.minimum(big_edge * .8, small_edge * .4)], 1),
            Lines=np.stack([crack, vein, np.zeros(len(points))], 1)))


class Surface:
    """A triangle mesh with painted vectors per vertex."""

    def __init__(self, points, faces, paint):
        self.points, self.faces, self.paint = points, faces, paint

    def keep(self, wanted):
        """Drop the faces none of whose corners is wanted."""
        faces = self.faces[wanted[self.faces].any(1)]
        used = np.unique(faces)
        renumber = np.zeros(len(self.points), np.int64)
        renumber[used] = np.arange(len(used))
        return Surface(self.points[used], renumber[faces], {key: value[used] for key, value in self.paint.items()})

    @staticmethod
    def joined(parts):
        starts = np.cumsum([0] + [len(part.points) for part in parts])
        return Surface(np.concatenate([part.points for part in parts]),
                             np.concatenate([part.faces + start for part, start in zip(parts, starts)]),
                             {key: np.concatenate([part.paint[key] for part in parts]) for key in parts[0].paint})

    def object(self, name, material):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.points.tolist(), [], self.faces.tolist())
        mesh.polygons.foreach_set('use_smooth', np.ones(len(self.faces), bool))
        for key, values in self.paint.items():
            mesh.attributes.new(key, 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', values.ravel())
        mesh.materials.append(material)
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        obj.rotation_euler.z = STAGE_TURN
        bpy.context.collection.objects.link(obj)
        return obj


def plain(points, faces, crust, sand):
    count = len(points)
    return Surface(points, faces, dict(
        Masks=np.stack([np.full(count, crust), np.broadcast_to(sand, count), np.zeros(count)], 1).astype(float),
        Facets=np.tile((.5, .5, 1.), (count, 1)), Lines=np.full((count, 3), 9.)))


def bank(boulders, seed):
    """Sand heaped against the feet, falling away under the ground a stride out."""
    step = .055
    side = np.arange(-FOOTPRINT_RADIUS - .6, FOOTPRINT_RADIUS + .6, step)
    x, y = np.meshgrid(side, side)
    points = np.stack([x.ravel(), y.ravel(), np.zeros(x.size)], 1)
    away = np.min([boulder.outside(points) for boulder in boulders], axis=0)
    drift = fbm(points * .7, seed + 20)
    points[:, 2] = ((.46 + .3 * drift) * np.exp(-np.maximum(away, 0) / .6) - .1 - .4 * smoothstep(away, .75, 1.3) + .1 * fbm(points * 1.3, seed + 24)
                    + .035 * fbm(points * 2.6, seed + 21) + .012 * fbm(points * 9, seed + 22))
    n = len(side)
    corner = (np.arange(n - 1)[:, None] * n + np.arange(n - 1)).ravel()
    faces = np.concatenate([np.stack([corner, corner + 1, corner + n + 1], 1), np.stack([corner, corner + n + 1, corner + n], 1)])
    # Every third square metre or so the sand shows the scree it is mixed with.
    grit = smoothstep(fbm(points * 1.7 + 4, seed + 23, 4), .12, .4) * .55
    # It runs on well inside the boulders, whose faces stand back from their hulls, most of all when mined.
    return plain(points, faces, 1., 1 - grit).keep((away > -1.1) & (away < 1.25))


def pebbles(rng, boulders, seed):
    parts = []
    ball, faces = sphere(4)
    while len(parts) < 20:
        a, r = rng.uniform(0, math.tau), rng.uniform(1.5, 5)
        spot = np.array((math.cos(a) * r, math.sin(a) * r, 0))
        away = min(float(boulder.outside(spot[None])[0]) for boulder in boulders)
        if not .1 < away < .95:
            continue
        size = rng.uniform(.07, .13) if len(parts) > 6 else rng.uniform(.15, .27)
        planes = np.array([unit([rng.gauss(0, 1) for _ in range(3)]) for _ in range(13)])
        lean = np.maximum(ball @ planes.T, 1e-3)
        radius = np.minimum((np.array([rng.uniform(.6, 1) for _ in planes]) / lean).min(1), 1.3)
        points = ball * radius[:, None] * size * (1.2, 1, .75) + spot + (0, 0, size * .3 + .3 * math.exp(-away / .5) - .06)
        parts.append(plain(points, faces, rng.choice((0., .55, 1., 1.)), 0.))
    return parts


def outcrop(seed, mined):
    rng = random.Random(seed)
    boulders = [Boulder(rng, shape, cracks, seed * 100 + index * 17) for index, (shape, cracks) in enumerate(VARIANTS[seed])]
    parts = []
    for index, boulder in enumerate(boulders):
        part = boulder.surface(8 if index == 0 else 7, mined)
        hidden = np.min([other.outside(part.points) for other in boulders if other is not boulder], axis=0) < -.55
        parts.append(part.keep((part.points[:, 2] > -.75) & ~hidden))
    return Surface.joined([*parts, bank(boulders, seed), *pebbles(rng, boulders, seed)])


# --- Material --------------------------------------------------------------------

class Graph:
    """Small helpers for the procedural source material. It can show its shaded surface,
    its base color, or its roughness and metalness, for the bake passes."""

    def __init__(self, name):
        self.material = bpy.data.materials.new(name)
        self.material.use_nodes = True
        self.nodes, self.links = self.material.node_tree.nodes, self.material.node_tree.links
        self.shader = self.nodes.get('Principled BSDF')
        self.position = self.nodes.new('ShaderNodeTexCoord').outputs['Object']

    def set(self, value, socket):
        if isinstance(value, (int, float)):
            socket.default_value = (value, value, value, 1) if socket.type == 'RGBA' else value
        elif isinstance(value, tuple):
            socket.default_value = (*value, 1) if len(value) == 3 and socket.type == 'RGBA' else value
        else:
            self.links.new(value, socket)

    def math(self, operation, a, b=0.):
        node = self.nodes.new('ShaderNodeMath')
        node.operation = operation
        self.set(a, node.inputs[0])
        self.set(b, node.inputs[1])
        return node.outputs[0]

    def add(self, *values):
        total = values[0]
        for value in values[1:]:
            total = self.math('ADD', total, value)
        return total

    def times(self, *values):
        total = values[0]
        for value in values[1:]:
            total = self.math('MULTIPLY', total, value)
        return total

    def invert(self, value):
        return self.math('SUBTRACT', 1, value)

    def mix(self, factor, a, b, blend='MIX'):
        node = self.nodes.new('ShaderNodeMixRGB')
        node.blend_type = blend
        for value, socket in zip((factor, a, b), node.inputs):
            self.set(value, socket)
        return node.outputs[0]

    def ramp(self, source, stops):
        node = self.nodes.new('ShaderNodeValToRGB')
        elements = node.color_ramp.elements
        for index, (position, color) in enumerate(stops):
            element = elements[index] if index < 2 else elements.new(position)
            element.position, element.color = position, (*color, 1)
        self.set(source, node.inputs['Fac'])
        return node.outputs['Color']

    def remap(self, value, low, high):
        node = self.nodes.new('ShaderNodeMapRange')
        node.interpolation_type, node.clamp = 'SMOOTHSTEP', True
        self.set(value, node.inputs['Value'])
        node.inputs['From Min'].default_value, node.inputs['From Max'].default_value = low, high
        return node.outputs['Result']

    def line(self, distance, width):
        """1 on a line `width` metres across, 0 away from it."""
        return self.invert(self.remap(self.math('DIVIDE', distance, width), .35, 1))

    def noise(self, scale, detail=3., vector=None):
        node = self.nodes.new('ShaderNodeTexNoise')
        node.inputs['Scale'].default_value = scale
        node.inputs['Detail'].default_value = detail
        node.inputs['Roughness'].default_value = .62
        self.links.new(vector or self.position, node.inputs['Vector'])
        return node.outputs['Fac']

    def jitter(self, value, scale, amount):
        """Offset a mask by centered noise, so thresholds wander naturally."""
        return self.add(value, self.times(self.math('SUBTRACT', self.noise(scale, 4), .5), amount))

    def vector(self, operation, a, b=None, scale=None):
        node = self.nodes.new('ShaderNodeVectorMath')
        node.operation = operation
        self.set(a, node.inputs[0])
        if b is not None:
            self.set(b, node.inputs[1])
        if scale is not None:
            self.set(scale, node.inputs['Scale'])
        return node.outputs['Value' if operation == 'DOT_PRODUCT' else 'Vector']

    def chips(self, scale, vector=None):
        """Flat chips like the high-poly's, for relief finer than its vertices: each cell's
        height above its own tilted plane (in cell widths), a random value per cell, and
        the distance in metres to the cell's border."""
        outputs = []
        for feature in ('F1', 'DISTANCE_TO_EDGE'):
            node = self.nodes.new('ShaderNodeTexVoronoi')
            node.feature = feature
            node.inputs['Scale'].default_value = scale
            self.links.new(vector or self.position, node.inputs['Vector'])
            outputs.append(node.outputs)
        cell = outputs[0]
        lean = self.vector('SUBTRACT', cell['Color'], (.5, .5, .5))
        height = self.vector('DOT_PRODUCT', self.vector('SUBTRACT', vector or self.position, cell['Position']), lean)
        return self.times(height, scale), self.luma(cell['Color']), self.math('DIVIDE', outputs[1]['Distance'], scale)

    def image(self, path, meters):
        """A terrain photograph projected from three sides, repeating every `meters`."""
        mapping = self.nodes.new('ShaderNodeMapping')
        mapping.inputs['Scale'].default_value = (1 / meters,) * 3
        node = self.nodes.new('ShaderNodeTexImage')
        node.image = bpy.data.images.load(str(ROOT / path), check_existing=True)
        node.projection, node.projection_blend = 'BOX', .3
        self.links.new(self.position, mapping.inputs['Vector'])
        self.links.new(mapping.outputs['Vector'], node.inputs['Vector'])
        return node.outputs['Color']

    def luma(self, color):
        node = self.nodes.new('ShaderNodeRGBToBW')
        self.links.new(color, node.inputs[0])
        return node.outputs[0]

    def attribute(self, name, split=True):
        node = self.nodes.new('ShaderNodeAttribute')
        node.attribute_name = name
        if not split:
            return node.outputs['Vector']
        parts = self.nodes.new('ShaderNodeSeparateXYZ')
        self.links.new(node.outputs['Vector'], parts.inputs[0])
        return (*parts.outputs, node.outputs['Alpha'])

    def up(self):
        """How far the surface itself, not its painted relief, faces the sky."""
        parts = self.nodes.new('ShaderNodeSeparateXYZ')
        self.links.new(self.nodes.new('ShaderNodeNewGeometry').outputs['True Normal'], parts.inputs[0])
        return parts.outputs['Z']

    def sand(self):
        return self.mix(1, self.image(GROUND_COLOR, 30), GROUND_TINT, 'MULTIPLY')

    def finish(self, color, roughness, metallic, relief):
        """Wire the surface; `relief` is a height in metres that becomes the baked normal."""
        bump = self.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value, bump.inputs['Distance'].default_value = 1, 1
        self.set(relief, bump.inputs['Height'])
        self.links.new(bump.outputs['Normal'], self.shader.inputs['Normal'])
        for value, name in ((color, 'Base Color'), (roughness, 'Roughness'), (metallic, 'Metallic')):
            self.set(value, self.shader.inputs[name])
        channels = self.nodes.new('ShaderNodeCombineColor')
        channels.inputs['Red'].default_value = 1
        self.set(roughness, channels.inputs['Green'])
        self.set(metallic, channels.inputs['Blue'])
        output = next(node for node in self.nodes if node.type == 'OUTPUT_MATERIAL')
        self.shows = dict(shaded=self.shader.outputs[0])
        for name, source in (('color', color), ('surface', channels.outputs[0]), ('white', (1., 1., 1.))):
            emission = self.nodes.new('ShaderNodeEmission')
            self.set(source, emission.inputs['Color'])
            self.shows[name] = emission.outputs[0]
        SHOWS[self.material.name] = (self.links, self.shows, output.inputs['Surface'])
        return self.material


SHOWS = {}


def show(what):
    """Switch every source material between its shaded surface and a flat data pass."""
    for links, shows, surface in SHOWS.values():
        links.new(shows[what], surface)


def rock_material(mined):
    graph = Graph('Three knuckles / mined out' if mined else 'Three knuckles / ore, sandstone and sand')
    skin, sand, wear, _ = graph.attribute('Masks')
    tone, small_tone, edge, _ = graph.attribute('Facets')
    crack, vein, _, _ = graph.attribute('Lines')

    # Sandstone from the terrain's own photographs, so the skin is the cliffs' rock.
    photo = graph.mix(graph.remap(graph.noise(.45, 3), .42, .62), graph.image(CLIFF_COLOR, 7), graph.image(SCREE_COLOR, 4))
    shade = graph.math('POWER', graph.math('MAXIMUM', graph.math('DIVIDE', graph.luma(photo), .11), .25), .7)
    tint = graph.mix(graph.remap(graph.jitter(graph.noise(.8, 3), 6, .25), .4, .66), CRUST_PALE, CRUST_RUST)
    worn = graph.add(.72, graph.times(wear, .5), graph.times(tone, .22))
    crust = graph.mix(1, tint, graph.times(shade, worn), 'MULTIPLY')
    seam = graph.math('MAXIMUM', graph.line(crack, .03), graph.times(graph.line(edge, .02), graph.remap(graph.noise(1.3, 3), .42, .6), .7))
    crust = graph.mix(graph.times(seam, .85), crust, (.04, .022, .013))

    # Ore: graphite whose chips each have their own tone, from near black to brushed silver.
    grit = graph.add(.55, graph.times(graph.luma(graph.image(CLIFF_GRAIN, 1.5)), 1.9))
    fine, fine_roll, _ = graph.chips(9)
    facet = graph.add(graph.times(graph.math('POWER', tone, 1.8), .34), graph.times(graph.math('POWER', small_tone, 3), .3), .085)
    value = graph.times(facet, grit, graph.add(.75, graph.times(fine_roll, .5)))
    value = graph.add(value, graph.times(wear, graph.remap(graph.noise(4, 3), .4, .62), .3))
    metal = graph.mix(1, ORE_TINT, value, 'MULTIPLY')
    # Bright metal fills the veins and lines the main cracks, pinching out here and there.
    lode = graph.math('MAXIMUM',
                      graph.times(graph.line(vein, graph.add(.02, graph.times(graph.noise(1.7, 2), .075))), graph.remap(graph.noise(.9, 3), .34, .48)),
                      graph.times(graph.line(graph.math('SUBTRACT', crack, .045), .03), graph.remap(graph.noise(1.4, 3), .42, .56)))
    # Freshly broken ridges between chips catch the light as thinner threads.
    threads = graph.times(graph.line(edge, .03), graph.remap(graph.noise(1.9, 3), .44, .6), .6)
    lode = graph.math('MAXIMUM', lode, threads)
    metal = graph.mix(lode, metal, ORE_VEIN)
    metal = graph.mix(graph.line(crack, .045), metal, (.008, .008, .009))
    # Rust-coloured dust has caught in the pits of the ore faces.
    pits = graph.times(graph.remap(graph.noise(16, 4), .57, .68), graph.remap(graph.noise(1.6, 3), .4, .62), graph.math('SUBTRACT', 1, lode))
    metal = graph.mix(graph.times(pits, .85), metal, tint)

    # Where the ore was: broken stone under dust, a shade greyer than the skin.
    stone = graph.mix(1, graph.mix(graph.remap(graph.noise(1.6, 3), .35, .7), HOLLOW, tint),
                      graph.times(shade, graph.add(.55, graph.times(wear, .5), graph.times(tone, .45))), 'MULTIPLY')
    stone = graph.mix(graph.times(seam, .7), stone, (.04, .022, .013))

    # The border between skin and rock is broken into flakes and specks.
    # Dust also settles on every chip that faces up.
    settled = graph.times(graph.remap(graph.up(), .5, .85), .55)
    covered = graph.remap(graph.jitter(graph.jitter(graph.add(graph.times(skin, .85), settled), 3.2, .9), 18, 1.2), .4, .72)
    drift = graph.remap(graph.jitter(graph.jitter(sand, 3.5, .35), 20, .35), .38, .62)
    color = graph.mix(drift, graph.mix(covered, stone if mined else metal, crust), graph.sand())
    bare = graph.times(graph.math('SUBTRACT', 1, covered), graph.math('SUBTRACT', 1, drift))
    gleam = 0. if mined else graph.times(bare, graph.math('SUBTRACT', 1, pits))
    polish = graph.add(.34, graph.times(fine_roll, .16), graph.times(small_tone, .14))
    roughness = .94 if mined else graph.mix(gleam, .93, graph.mix(lode, polish, .26))
    metallic = 0. if mined else graph.times(gleam, graph.add(.5, graph.times(lode, .35)))
    stone_relief = graph.add(graph.times(graph.luma(graph.image(CLIFF_GRAIN, 2.4)), .035), graph.times(seam, -.02))
    ore_relief = graph.add(graph.times(fine, .035), graph.times(grit, .012), graph.times(lode, .006))
    relief = graph.mix(drift, graph.mix(bare, stone_relief, stone_relief if mined else ore_relief), graph.times(graph.luma(graph.image(GROUND_COLOR, 5)), .05))
    return graph.finish(color, roughness, metallic, relief)


# --- Runtime mesh and bake -------------------------------------------------------

def select(*objects):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[-1]


def runtime(source, name, triangles):
    """The low-poly: the source decimated to the budget, with one atlas."""
    low = source.copy()
    low.data = source.data.copy()
    low.name = low.data.name = name
    bpy.context.collection.objects.link(low)
    for key in ('Masks', 'Facets', 'Lines'):
        low.data.attributes.remove(low.data.attributes[key])
    low.data.materials.clear()
    select(low)
    modifier = low.modifiers.new('Runtime budget', 'DECIMATE')
    modifier.ratio = triangles / len(low.data.polygons)
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.ops.object.shade_smooth()
    low.data.uv_layers.new(name='RuntimeUV')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(78), island_margin=.0015, area_weight=.6)
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, margin_method='FRACTION', margin=.0025, shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')
    return low


def spread(pixels, filled, steps=48):
    """Grow baked texels into the empty ones around them, so seams and mip levels never sample unbaked texels."""
    for _ in range(steps):
        total, count = np.zeros_like(pixels), np.zeros(filled.shape)
        for shift in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            total += np.roll(pixels * filled[..., None], shift, (0, 1))
            count += np.roll(filled, shift, (0, 1))
        grown = ~filled & (count > 0)
        pixels[grown] = total[grown] / count[grown][:, None]
        filled = filled | grown
    pixels[~filled] = pixels[filled].mean(0)
    return pixels


def bake(low, high, size, output):
    """Bake the source onto the low-poly by rays cast inward from a cage just outside it."""
    scene = bpy.context.scene
    scene.render.engine, scene.cycles.device = 'CYCLES', 'CPU'
    scene.world = bpy.data.worlds.new('Bake')
    scene.world.light_settings.distance = .9
    material = bpy.data.materials.new(f'{low.name} / baked PBR')
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    low.data.materials.append(material)
    target = nodes.new('ShaderNodeTexImage')
    nodes.active = target
    select(high, low)
    layers = {}
    # The first pass marks the texels whose ray found the source; the rest take their neighbours' values.
    for key, (kind, samples, shows) in dict(found=('EMIT', 1, 'white'), color=('EMIT', 6, 'color'), normal=('NORMAL', 8, 'shaded'),
                                            occlusion=('AO', 48, 'shaded'), surface=('EMIT', 4, 'surface')).items():
        image = bpy.data.images.new(key, size, size, alpha=True, float_buffer=True)
        image.colorspace_settings.name = 'Linear Rec.709' if key == 'color' else 'Non-Color'
        target.image = image
        show(shows)
        scene.cycles.samples = samples
        bpy.ops.object.bake(type=kind, use_selected_to_active=True, cage_extrusion=.12, max_ray_distance=.6, margin=0,
                            use_clear=True, uv_layer='RuntimeUV', normal_space='TANGENT')
        pixels = np.empty(size * size * 4, np.float32)
        image.pixels.foreach_get(pixels)
        layers[key] = pixels.reshape(size, size, 4)
        bpy.data.images.remove(image)
    # A ray that starts under the source finds the back of another surface, whose normal would shade black.
    covered = (layers['found'][..., 0] > .5) & (layers['normal'][..., 2] > .55)
    log(f'{low.name}: {covered.mean():.0%} of the atlas used')
    # The game has no baked contact shadows, so crevice depth goes into the color.
    layers['color'][..., :3] *= (.42 + .58 * np.clip(layers['occlusion'][..., :1], 0, 1))
    layers['surface'][..., 0] = 1
    images = {}
    for key in ('color', 'normal', 'surface'):
        image = bpy.data.images.new(f'{low.name} {key}', size, size, alpha=False, float_buffer=True)
        if key != 'color':
            image.colorspace_settings.name = 'Non-Color'
        pixels = spread(layers[key], covered.copy())
        pixels[..., 3] = 1
        image.pixels.foreach_set(pixels.ravel())
        image.filepath_raw = str(output / f'{low.name}-{key}.png')
        image.file_format = 'PNG'
        image.save()
        image.pack()
        images[key] = image
    nodes.remove(target)
    shader = nodes.get('Principled BSDF')

    def texture(image):
        node = nodes.new('ShaderNodeTexImage')
        node.image = image
        return node.outputs['Color']

    links.new(texture(images['color']), shader.inputs['Base Color'])
    normal = nodes.new('ShaderNodeNormalMap')
    links.new(texture(images['normal']), normal.inputs['Color'])
    links.new(normal.outputs['Normal'], shader.inputs['Normal'])
    separate = nodes.new('ShaderNodeSeparateColor')
    links.new(texture(images['surface']), separate.inputs['Color'])
    links.new(separate.outputs['Green'], shader.inputs['Roughness'])
    links.new(separate.outputs['Blue'], shader.inputs['Metallic'])


# --- Export ------------------------------------------------------------------------

def export(seed, states, output):
    path = output / 'deposit.glb'
    select(*states.values())
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True, export_apply=True, export_yup=True,
                              export_image_format='WEBP', export_image_quality=80, export_vertex_color='NONE')
    measured = {}
    for name, obj in states.items():
        points = np.array([vertex.co for vertex in obj.data.vertices])
        measured[name] = dict(triangles=len(obj.data.polygons), radius=round(float(np.hypot(points[:, 0], points[:, 1]).max()), 3),
                              height=round(float(points[:, 2].max()), 3))
    return dict(seed=seed, path=str(path.relative_to(OUT)), bytes=path.stat().st_size,
                sha256=hashlib.sha256(path.read_bytes()).hexdigest(), states=measured)


def draft(output, sources):
    """A quick look at each source from the game's camera, with its sun."""
    scene = bpy.context.scene
    turn = Matrix.Rotation(STAGE_TURN, 3, 'Z')
    camera = bpy.data.objects.new('Game camera', bpy.data.cameras.new('Game camera'))
    camera.data.type, camera.data.ortho_scale = 'ORTHO', 14
    toward = turn @ Vector(VIEW)
    camera.location = toward * 40 + Vector((0, 0, 1))
    camera.rotation_euler = toward.to_track_quat('Z', 'Y').to_euler()
    sun = bpy.data.objects.new('Game sun', bpy.data.lights.new('Game sun', 'SUN'))
    sun.data.energy, sun.data.angle = 3.5, .03
    sun.rotation_euler = (turn @ Vector(SUN)).to_track_quat('Z', 'Y').to_euler()
    for obj in (camera, sun):
        scene.collection.objects.link(obj)
    scene.camera = camera
    world = bpy.data.worlds.new('Sky')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (.5, .47, .44, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = .55
    scene.world = world
    bpy.ops.mesh.primitive_plane_add(size=60)
    ground = Graph('Ground')
    bpy.context.object.data.materials.append(ground.finish(ground.sand(), .9, 0., 0.))
    scene.render.engine = 'CYCLES'
    scene.cycles.device, scene.cycles.samples = 'CPU', 20
    scene.render.resolution_x, scene.render.resolution_y = 1400, 900
    scene.view_settings.view_transform = 'Standard'
    for name, shown in sources.items():
        for source in sources.values():
            source.hide_render = source is not shown
        scene.render.filepath = str(output / f'draft-{name}.png')
        bpy.ops.render.render(write_still=True)
        log(f'draft of {name}')


def author(seed):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    SHOWS.clear()
    output = OUT / f'seed-{seed}'
    output.mkdir(parents=True, exist_ok=True)
    sources = {name: outcrop(seed, name == 'depleted').object(f'{name} source', rock_material(name == 'depleted')) for name in BUDGET}
    log(f'seed {seed}: sources of {[len(source.data.polygons) for source in sources.values()]} triangles')
    if args.draft:
        draft(output, sources)
        return []
    states = {}
    for name, (triangles, size) in BUDGET.items():
        for source in sources.values():
            source.hide_render = source is not sources[name]
        states[name] = runtime(sources[name], name, triangles)
        bake(states[name], sources[name], size, output)
        states[name].hide_render = True
    # Both states to the game's axes, on one center and at one scale: the full one's, fitted to the footprint.
    turn = Matrix.Rotation(STAGE_TURN, 4, 'Z')
    points = np.array([turn @ vertex.co for vertex in states['full'].data.vertices])
    middle = (points.min(0) + points.max(0)) / 2
    scale = FOOTPRINT_RADIUS / float(np.hypot(points[:, 0] - middle[0], points[:, 1] - middle[1]).max())
    for obj in states.values():
        obj.data.transform(Matrix.Scale(scale, 4) @ Matrix.Translation((-middle[0], -middle[1], 0)) @ turn)
        obj.rotation_euler.z = 0
        obj.hide_render = False
    entry = export(seed, states, output)
    log(f'seed {seed}: scaled by {scale:.3f}, {json.dumps(entry)}')
    return [entry]


exports = [entry for seed in args.seed for entry in author(seed)]
if exports:
    (OUT / f'export-{"-".join(map(str, args.seed))}.json').write_text(json.dumps(exports, indent=2) + '\n')
log('done')
