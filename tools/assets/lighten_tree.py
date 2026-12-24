#!/usr/bin/env python3
"""Reduce the approved scanned tree to what the game camera can resolve; no Blender.

uv run --with pillow,numpy python tools/assets/lighten_tree.py <meshopt_simplifier.module.js of meshoptimizer 0.24.0>

Reads the 66,229-triangle tree that `prepare_terrain_runtime.py` builds and writes `tree-light.glb`
beside it, for `assets/models/terrain/tree.glb`. The crown is thousands of small cards cut from one
photograph, each a leaf or a sprig of ten. It keeps the largest, grown to cover the area that all of
them did, so its outline and color stay. The wood keeps its bark, on fewer triangles and half-size
maps. Each part's roughness map becomes its mean, which looks the same on surfaces this matte.
"""

import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
from PIL import Image

from grade_terrain_biome_vegetation import glb_chunks, image_bytes, write_glb
from prepare_savanna_vegetation import add_accessor, read_accessor


ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "art/workbench/terrain-composite/models/runtime"
SOURCE, OUTPUT = RUNTIME / "tree.glb", RUNTIME / "tree-light.glb"
LEDGER = ROOT / "tools/assets/tree_light.sources.json"
LEAVES = "tree_small_02_leaves"
CARDS = 5000
WOOD_TRIANGLES = 1800
WOOD_MAP_SIZE = 512


def leaf_cards(positions, triangles):
    """Groups the triangles that share a corner position."""
    _, corner = np.unique(positions.round(5), axis=0, return_inverse=True)
    corner = corner.ravel()
    parents = np.arange(corner.max() + 1)

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    for a, b, c in corner[triangles]:
        parents[root(a)] = root(b)
        parents[root(c)] = root(b)
    cards = {}
    for triangle in triangles:
        cards.setdefault(root(corner[triangle[0]]), []).append(triangle)
    return [np.array(card) for card in cards.values()]


def visible_area(card, positions, uvs, alpha, cutoff):
    weights = np.array([(i, j, 6 - i - j) for i in range(7) for j in range(7 - i)]) / 6
    area = 0
    for triangle in card:
        a, b, c = positions[triangle]
        columns, rows = ((weights @ uvs[triangle]) * alpha.shape[::-1]).astype(int).T
        area += np.linalg.norm(np.cross(b - a, c - a)) / 2 * (alpha[rows, columns] > cutoff).mean()
    return area


def thin_crown(attributes, indices, alpha, cutoff):
    positions, uvs = attributes["POSITION"], attributes["TEXCOORD_0"]
    cards = leaf_cards(positions, indices.reshape(-1, 3))
    areas = np.array([visible_area(card, positions, uvs, alpha, cutoff) for card in cards])
    kept = np.argsort(-areas)[:CARDS]
    growth = np.sqrt(areas.sum() / areas[kept].sum())
    positions = positions.copy()
    for card in (cards[index] for index in kept):
        corners = np.unique(card)
        middle = positions[corners].mean(axis=0)
        positions[corners] = middle + (positions[corners] - middle) * growth
    used, indices = np.unique(np.concatenate([cards[index] for index in kept]), return_inverse=True)
    return {**{key: rows[used] for key, rows in attributes.items()}, "POSITION": positions[used]}, indices.ravel(), len(cards), growth


def main():
    source, original = glb_chunks(SOURCE.read_bytes())

    def image(texture):
        index = source["textures"][texture["index"]]["extensions"]["EXT_texture_webp"]["source"]
        return image_bytes(source, original, index)

    def pixels(texture, mode):
        return Image.open(io.BytesIO(image(texture))).convert(mode)

    def half_size(texture):
        encoded = io.BytesIO()
        pixels(texture, "RGB").resize((WOOD_MAP_SIZE, WOOD_MAP_SIZE), Image.Resampling.LANCZOS).save(encoded, format="WEBP", quality=85, method=6)
        return encoded.getvalue()

    document = {"asset": {"version": "2.0", "generator": Path(__file__).name}, "extensionsUsed": source["extensionsUsed"], "extensionsRequired": ["EXT_texture_webp"],
        "buffers": [{"byteLength": 0}], "bufferViews": [], "accessors": [], "images": [], "textures": [], "samplers": source["samplers"], "materials": [], "meshes": [], "nodes": [], "scenes": [{"nodes": []}], "scene": 0}

    def add_part(binary, primitive, attributes, indices, encode):
        material = source["materials"][primitive["material"]]
        pbr = material["pbrMetallicRoughness"]

        def add_map(texture):
            encoded = encode(texture)
            binary.extend(b"\x00" * (-len(binary) % 4))
            document["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(encoded)})
            binary.extend(encoded)
            document["images"].append({"mimeType": "image/webp", "bufferView": len(document["bufferViews"]) - 1})
            document["textures"].append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": len(document["images"]) - 1}}})
            return {**texture, "index": len(document["textures"]) - 1}

        roughness = np.asarray(pixels(pbr["metallicRoughnessTexture"], "RGB"))[..., 1].mean() / 255
        document["materials"].append({**material, "normalTexture": add_map(material["normalTexture"]),
            "pbrMetallicRoughness": {"baseColorTexture": add_map(pbr["baseColorTexture"]), "metallicFactor": 0, "roughnessFactor": round(float(roughness), 3)}})
        index = len(document["meshes"])
        document["meshes"].append({"name": material["name"], "primitives": [{"material": index,
            "attributes": {key: add_accessor(document, binary, rows.tolist(), "VEC2" if key == "TEXCOORD_0" else "VEC3") for key, rows in attributes.items()},
            "indices": add_accessor(document, binary, indices.reshape(-1, 1).tolist(), "SCALAR", 5123)}]})
        document["nodes"].append({"name": material["name"], "mesh": index})
        document["scenes"][0]["nodes"].append(index)

    def geometry(primitive):
        return {key: np.array(read_accessor(source, original, index)) for key, index in primitive["attributes"].items()}, np.array(read_accessor(source, original, primitive["indices"])).ravel()

    parts = {source["materials"][primitive["material"]]["name"]: primitive for primitive in source["meshes"][0]["primitives"]}
    leaves = parts.pop(LEAVES)
    binary = bytearray()
    for primitive in parts.values():
        add_part(binary, primitive, *geometry(primitive), half_size)
    write_glb(OUTPUT, document, bytes(binary))
    # The simplifier reduces every mesh in the file, so the leaves join afterwards.
    subprocess.run(["node", str(Path(__file__).with_name("prepare_terrain_runtime.mjs")), sys.argv[1], str(OUTPUT), str(WOOD_TRIANGLES)], check=True)
    document, simplified = glb_chunks(OUTPUT.read_bytes())
    binary = bytearray(simplified)
    material = source["materials"][leaves["material"]]
    alpha = np.asarray(pixels(material["pbrMetallicRoughness"]["baseColorTexture"], "RGBA"))[..., 3]
    attributes, indices, scanned, growth = thin_crown(*geometry(leaves), alpha, material["alphaCutoff"] * 255)
    add_part(binary, leaves, attributes, indices, image)
    write_glb(OUTPUT, document, bytes(binary))

    def summary(path):
        return {"path": str(path.relative_to(ROOT)), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size}

    record = {"recipe": str(Path(__file__).relative_to(ROOT)), "source": summary(SOURCE), "license": "CC0-1.0", "sourceURL": "https://polyhaven.com/a/tree_small_02", "output": summary(OUTPUT),
        "triangles": {mesh["name"]: document["accessors"][mesh["primitives"][0]["indices"]]["count"] // 3 for mesh in document["meshes"]},
        "leafCards": {"scanned": scanned, "kept": CARDS, "grownBy": round(float(growth), 3)}}
    LEDGER.write_text(json.dumps(record, indent=2) + "\n")
    print(json.dumps(record, indent=2))


if __name__ == "__main__":
    main()
