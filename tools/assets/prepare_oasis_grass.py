#!/usr/bin/env python3
"""Build the grass beds from authored blades colored by a photographed leaf atlas; no Blender.

Run from any directory with Python and Pillow. Each blade takes its color from the interior of one
of three scanned leaves, stored on its vertices: at the closest zoom a blade is about four pixels
wide, so a texture on it could not be seen. The default map holds about 1,700 beds, which is why a blade has
five triangles.
"""

import hashlib
import json
import io
import math
from pathlib import Path
import random

from PIL import Image

from grade_terrain_biome_vegetation import glb_chunks, image_bytes, write_glb
from prepare_savanna_vegetation import add_accessor, normalized


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "art/workbench/terrain-composite/models/grass_medium_02/savanna.glb"
OUTPUT = ROOT / "art/workbench/terrain-composite/models/runtime/oasis-grass.glb"
LEDGER = ROOT / "tools/assets/oasis_grass.sources.json"
VERSION = "oasis-grass-bed-v11"
# Where along a blade its cross-sections sit, from root to tip.
SECTIONS = (0, 0.3, 0.7, 1)
BLADE_WIDTH = (0.010, 0.040)
# Straight edges between so few sections cut the bulge off a blade's curved outline; this gives the lost cover back.
OUTLINE_WIDTH = 1.13
# Mutes the photographed straw. Linear RGB.
TINT = (0.52, 0.58, 0.96)


def linear(value):
    value /= 255
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def leaf_colors(atlas):
    """The mean linear color of three photographed leaves around each cross-section, inside their edges."""
    leaves = []
    # Pixel boxes in the 1K atlas, from leaf tip toward its base.
    for x0, x1, y0, y1 in ((915, 1005, 540, 820), (345, 425, 470, 690), (18, 125, 560, 820)):
        rows = []
        for y in range(y0, y1 + 1):
            opaque = [x for x in range(x0, x1 + 1) if atlas.getpixel((x, y))[3] >= 250]
            if not opaque:
                continue
            middle, reach = (opaque[0] + opaque[-1]) / 2, (opaque[-1] - opaque[0]) * 0.18
            pixels = [atlas.getpixel((x, y)) for x in opaque if abs(x - middle) <= reach]
            if pixels:
                rows.append(((y1 - y) / (y1 - y0), [sum(linear(pixel[axis]) for pixel in pixels) / len(pixels) for axis in range(3)]))
        colors = []
        for section in SECTIONS:
            around = [color for t, color in rows if abs(t - section) < 0.15]
            colors.append([sum(color[axis] for color in around) / len(around) * TINT[axis] for axis in range(3)])
        leaves.append(colors)
    return leaves


def make_variant(leaves, variant, count):
    rng = random.Random(40217 + variant * 101)
    positions, roots, colors, faces = [], [], [], []
    for blade_index in range(count):
        leaf = leaves[(blade_index * 37 + variant * 53) % len(leaves)]
        angle = blade_index * 2.39996323 + variant * 0.7
        edge = 0.68 + 0.05 * math.sin(angle * 3 + variant) + 0.035 * math.sin(angle * 5 - variant * 0.8)
        radius = math.sqrt((blade_index + 0.2 + rng.random() * 0.6) / count) * edge
        root = math.cos(angle) * radius, math.sin(angle) * radius
        height_roll = rng.random()
        height = 0.28 + height_roll * 0.38
        if blade_index % 4 == 0:
            height *= 0.65
        if blade_index % 13 == 0:
            height = 0.82 + height_roll * 0.18
        # Roots fill a bed, and blades bend independently of its center. A
        # shared outward bearing recreated an ornamental fountain at each spot.
        facing = rng.random() * math.tau
        cosine, sine = math.cos(facing), math.sin(facing)
        width = (BLADE_WIDTH[0] + rng.random() * (BLADE_WIDTH[1] - BLADE_WIDTH[0])) * math.sqrt(height / 0.75) * OUTLINE_WIDTH
        bend = 0.08 + 0.66 * (0.5 + 0.5 * math.sin(blade_index * 1.79 + variant))
        shade = 0.88 + rng.random() * 0.12
        first = len(positions)
        for t, color in zip(SECTIONS, leaf):
            drift = height * bend * t * t
            y = height * (1.45 * t - 0.45 * t * t)
            taper = (1 - t) ** 0.65 * (0.4 + 3 * t) / 1.222
            # A little basal shade grounds each blade.
            tone = shade * (0.77 + 0.23 * min(1, y / height / 0.25))
            for side in (-0.5, 0.5) if t < 1 else (0,):
                offset = side * width * taper
                positions.append((drift * cosine - offset * sine, y, drift * sine + offset * cosine))
                roots.append(root)
                colors.append([channel * tone for channel in color])
        for a in range(first, len(positions) - 3, 2):
            faces.extend(((a, a + 1, a + 3), (a, a + 3, a + 2)))
        tip = len(positions) - 1
        faces.append((tip - 2, tip - 1, tip))
    max_height = max(point[1] for point in positions)
    positions = [(point[0] / max_height + root[0], point[1] / max_height, point[2] / max_height + root[1]) for point, root in zip(positions, roots)]
    normals = [[0.0, 0.0, 0.0] for _ in positions]
    for face in faces:
        a, b, c = (positions[index] for index in face)
        ab, ac = [b[axis] - a[axis] for axis in range(3)], [c[axis] - a[axis] for axis in range(3)]
        cross = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
        for index in face:
            for axis in range(3):
                normals[index][axis] += cross[axis]
    return positions, [normalized(normal) for normal in normals], colors, [(index,) for face in faces for index in face]


def summary(path):
    return {"path": str(path.relative_to(ROOT)), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size}


def main():
    source_document, source_binary = glb_chunks(SOURCE.read_bytes())
    texture = source_document["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    atlas = Image.open(io.BytesIO(image_bytes(source_document, source_binary, source_document["textures"][texture]["source"]))).convert("RGBA")
    leaves = leaf_colors(atlas)
    material = {"name": "dusty_olive_grass", "doubleSided": True, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 0.94}}
    document = {"asset": {"version": "2.0", "generator": VERSION}, "buffers": [{"byteLength": 0}], "bufferViews": [], "accessors": [], "materials": [material], "meshes": [], "nodes": [], "scenes": [{"nodes": [0, 1, 2]}], "scene": 0}
    binary, variants = bytearray(), []
    for variant, count in enumerate((96, 108, 102)):
        positions, normals, colors, indices = make_variant(leaves, variant, count)
        attributes = {name: add_accessor(document, binary, rows, "VEC3") for name, rows in (("POSITION", positions), ("NORMAL", normals), ("COLOR_0", colors))}
        name = "oasis_grass_" + chr(97 + variant)
        document["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "indices": add_accessor(document, binary, indices, "SCALAR", 5123), "material": 0}]})
        document["nodes"].append({"name": name, "mesh": variant})
        variants.append({"name": name, "blades": count, "triangles": len(indices) // 3})
    write_glb(OUTPUT, document, bytes(binary))
    record = {"version": VERSION, "recipe": str(Path(__file__).relative_to(ROOT)), "source": summary(SOURCE), "license": "CC0-1.0", "sourceURL": "https://polyhaven.com/a/grass_medium_02", "output": summary(OUTPUT), "variants": variants}
    LEDGER.write_text(json.dumps(record, indent=2) + "\n")
    print(json.dumps(record, indent=2))


if __name__ == "__main__":
    main()
