# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul inspect``: a model or a scene as text, for an agent that can't look
at a GLB, as src/scene/inspect.ts writes it. Warnings first, then the tree,
sizes in real units, triangles, materials, lights and camera. ``--json`` gives
the same as data, with the TypeScript's keys in its order."""

from __future__ import annotations

import math
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from geumul.js import fixed, js_round, js_str, to_fixed, to_precision
from geumul.scene.files import SceneRef, load_scene, problem_line
from geumul.scene.gltf import (
    compose,
    empty_box,
    euler_xyz,
    expand_by_box,
    expand_by_corners,
    read_gltf,
)
from geumul.scene.units import LENGTH_UNITS, is_length_unit
from geumul.scene.validate import group_path

Box = dict[str, list[float]]


@dataclass
class InspectReport:
    #: The text ``inspect`` prints.
    text: str
    #: The same, as data, for --json.
    data: dict[str, Any]
    #: The scene's errors (then inspect exits 2).
    errors: list[str] = field(default_factory=list)


def num(n: float) -> str:
    """toLocaleString("en"): thousands separated by commas."""
    return f"{int(n):,}" if float(n).is_integer() else f"{n:,}"


def length(metres: float, unit: str) -> str:
    """A length in ``unit``, with as many digits as it needs and no more."""
    v = metres / (LENGTH_UNITS[unit] if is_length_unit(unit) else 1)
    if abs(v) < 1e-9:
        return "0"
    return js_str(float(to_precision(v, 4 if abs(v) >= 100 else 3)))


def size_of(b: Box) -> list[float]:
    return (
        [b["max"][k] - b["min"][k] for k in range(3)] if math.isfinite(b["min"][0]) else [0, 0, 0]
    )


def dims(b: Box, unit: str) -> str:
    return f"{' × '.join(length(m, unit) for m in size_of(b))} {unit}"


def point(p: list[float], unit: str) -> str:
    return f"({', '.join(length(m, unit) for m in p)})"


def origin(b: Box, unit: str) -> str:
    """Where the origin sits: "floor, centred", or what's off about it."""
    size = size_of(b)
    tol = max(size) * 0.02
    lo, hi = b["min"], b["max"]
    if abs(lo[1]) <= tol:
        y = "floor"
    elif lo[1] > 0:
        y = "below the model"
    elif abs((lo[1] + hi[1]) / 2) <= tol:
        y = "middle"
    else:
        y = "inside"
    cx, cz = (lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2
    centred = abs(cx) <= tol and abs(cz) <= tol
    return f"{y}, {'centred' if centred else f'off centre by {length(cx, unit)}, {length(cz, unit)} {unit} (x, z)'}"


@dataclass
class _Group:
    name: str
    #: In file order: an object's row (its index), or a group under this one.
    items: list[int | _Group] = field(default_factory=list)
    groups: dict[str, _Group] = field(default_factory=dict)
    objects: int = 0
    tris: float = 0


def group_rows(
    rows: list[list[str]], counted: list[tuple[str | None, float, bool]]
) -> list[list[str]]:
    """The objects' rows as a tree of their groups ("Floor 2/Kitchen"): a group's
    row says how many objects it holds and their triangles (the visible ones'),
    and what's in it is indented under it, in file order."""
    root = _Group("")
    for row, (group, tris, visible) in enumerate(counted):
        node = root
        for part in group_path(group):
            nxt = node.groups.get(part)
            if nxt is None:
                nxt = node.groups[part] = _Group(part)
                node.items.append(nxt)
            nxt.objects += 1
            if visible:
                nxt.tris += tris
            node = nxt
        node.items.append(row)
    out: list[list[str]] = []

    def walk(node: _Group, depth: int) -> None:
        pad = "  " * depth
        for item in node.items:
            if isinstance(item, int):
                r = rows[item]
                out.append([pad + r[0], *r[1:]])
            else:
                count = f"{num(item.objects)} {'object' if item.objects == 1 else 'objects'}"
                out.append([f"{pad}{item.name}/", count, f"{num(item.tris)} tris", "", "", "", ""])
                walk(item, depth + 1)

    walk(root, 0)
    return out


def table(rows: list[list[str]], indent: str = "  ") -> list[str]:
    """Lines in aligned columns."""
    widths: list[int] = []
    for r in rows:
        for i, c in enumerate(r):
            if i >= len(widths):
                widths.append(0)
            widths[i] = max(widths[i], len(c))
    return [
        (
            indent
            + "   ".join(c if i == len(r) - 1 else c.ljust(widths[i]) for i, c in enumerate(r))
        ).rstrip()
        for r in rows
    ]


def size_text(n: float) -> str:
    if n >= 1e6:
        return f"{to_fixed(n / 1e6, 1)} MB"
    if n >= 1e3:
        return f"{int(js_round(n / 1e3))} KB"
    return f"{js_str(n)} B"


def _round(n: float) -> str:
    return js_str(fixed(n, 3))


def _read_model(file: str, root: Path | None) -> tuple[dict[str, Any], str]:
    """The model described as read_gltf describes a GLB, and what its first line says of how it
    was read: STL and OBJ here, FBX and USD from the GLB Blender makes (assets/display.py)."""
    from geumul.assets.derived import CONVERTED, MESH

    if MESH.search(file):
        from geumul.scene.meshes import read_mesh

        g = read_mesh(file, root=root or Path(file).parent)
        if file.lower().endswith(".stl"):
            return g, "STL · z-up, shown y-up · read as metres"
        return g, "OBJ · y-up · read as metres"
    if CONVERTED.search(file):
        from geumul.assets.display import FORMATS, display_file

        shown = display_file(root or Path(file).parent, Path(file))
        g = read_gltf(shown)
        g = {**g, "file": file, "bytes": os.path.getsize(file)}
        ext = os.path.splitext(file)[1].lower()
        return g, f"{FORMATS.get(ext, ext)} · read in Blender as glTF · y-up · metres"
    g = read_gltf(file)
    return g, f"glTF {g['version']}"


def inspect_model(file: str, cwd: str, root: Path | None = None) -> InspectReport:
    g, read_as = _read_model(file, root)
    gltf = read_as.startswith("glTF ")
    box = {"min": g["min"], "max": g["max"]}
    # glTF is in metres; sizes read best in the unit that fits the model.
    biggest = max(size_of(box))
    unit = "m" if biggest >= 1 else "cm" if biggest >= 0.01 else "mm"
    objects = sum(1 for n in g["nodes"] if n["triangles"] is not None)
    head = f"{read_as} · y-up · metres" if gltf else read_as
    where = os.path.relpath(file, cwd) or os.path.basename(file)
    lines = [
        f"{where}  · {head.split(' · ', 1)[0]} · {size_text(g['bytes'])} · {head.split(' · ', 1)[1]}",
        f"size       {dims(box, unit)}  (w × h × d)   origin: {origin(box, unit)}",
        f"triangles  {num(g['triangles'])}   vertices {num(g['vertices'])}   objects {objects}   "
        f"materials {len(g['materials'])}   textures {len(g['textures'])}{_tex_sizes(g)}",
    ]
    if g["clips"]:
        lines.append(
            "animation  "
            + " · ".join(
                f"{c['name']} {to_fixed(c['duration'], 2)} s ({c['channels']} channel{'' if c['channels'] == 1 else 's'})"
                for c in g["clips"]
            )
        )
    if g["warnings"]:
        lines += ["", *(f"warn  {w}" for w in g["warnings"])]
    lines += ["", "objects", *model_tree(g, unit)]
    if g["materials"]:
        lines += ["materials", *material_rows(g)]
    if g["extensionsUsed"]:
        lines.append(f"extensions  {', '.join(g['extensionsUsed'])}")
    data = {"kind": "model", **g, "size": size_of(box)}
    if not gltf:
        data["format"] = os.path.splitext(file)[1].lstrip(".").lower()
    return InspectReport("\n".join(lines), data)


def _tex_sizes(g: dict[str, Any]) -> str:
    sized = [t for t in g["textures"] if t.get("width")]
    if not sized:
        return ""
    sizes = dict.fromkeys(
        f"{t['width']}²" if t["width"] == t.get("height") else f"{t['width']}×{t.get('height')}"
        for t in sized
    )
    return f" ({', '.join(sizes)})"


_STEM = re.compile(r"\d+\Z", re.ASCII)


def _stem(name: str) -> str:
    return _STEM.sub("#", name)


def model_tree(g: dict[str, Any], unit: str, indent: str = "  ") -> list[str]:
    """The node tree, one row per node, but a run of siblings named alike but for
    a number (knot00 … knot15) is one row."""
    groups: list[list[dict[str, Any]]] = []
    for n in g["nodes"]:
        head = groups[-1][0] if groups else None
        if (
            head is not None
            and head["depth"] == n["depth"]
            and re.search(r"\d\Z", n["name"], re.ASCII)
            and _stem(head["name"]) == _stem(n["name"])
            and (head["triangles"] is None) == (n["triangles"] is None)
        ):
            groups[-1].append(n)
        else:
            groups.append([n])
    rows = []
    for group in groups:
        n, last = group[0], group[-1]
        prefix = (
            "" if n["depth"] == 0 else "│  " * (n["depth"] - 1) + ("└─ " if last["last"] else "├─ ")
        )
        if len(group) == 1:
            rows.append(
                [
                    prefix + n["name"],
                    "group" if n["triangles"] is None else f"mesh  {num(n['triangles'])} tris",
                    dims(n, unit) if math.isfinite(n["min"][0]) else "",
                    f"at {point(n['at'], unit)}",
                    f"mat: {', '.join(n['materials'])}" if n["materials"] else "",
                ]
            )
            continue
        box = empty_box()
        for m in group:
            expand_by_box(box, m)
        tris = sum(m["triangles"] or 0 for m in group)
        each = (
            f", {num(n['triangles'] or 0)} each"
            if len({m["triangles"] for m in group}) == 1
            else ""
        )
        mats = list(dict.fromkeys(x for m in group for x in m["materials"]))
        kind = "groups" if n["triangles"] is None else f"meshes  {num(tris)} tris{each}"
        rows.append(
            [
                f"{prefix}{n['name']} … {last['name'][len(_stem(n['name'])) - 1 :]}",
                f"{len(group)} {kind}",
                f"{dims(box, unit)} together" if math.isfinite(box["min"][0]) else "",
                "",
                f"mat: {', '.join(mats)}" if mats else "",
            ]
        )
    return table(rows, indent)


def material_rows(g: dict[str, Any], indent: str = "  ") -> list[str]:
    return table(
        [
            [
                m["name"],
                f"baseColor {m['baseColor']}{f' alpha {_round(m["alpha"])}' if m['alpha'] < 1 else ''}",
                f"roughness {_round(m['roughness'])}",
                f"metallic {_round(m['metallic'])}",
                f"texture {m['texture']}" if m.get("texture") else "",
            ]
            for m in g["materials"]
        ],
        indent,
    )


def primitive_box(p: dict[str, Any]) -> Box:
    """The box of a primitive, centred on its origin, metres."""
    kind = p["primitive"]
    if kind == "box":
        half = [p["size"][0] / 2, p["size"][1] / 2, p["size"][2] / 2]
    elif kind == "sphere":
        half = [p["radius"]] * 3
    elif kind in ("cylinder", "cone"):
        half = [p["radius"], p["height"] / 2, p["radius"]]
    elif kind == "torus":
        half = [p["radius"] + p["tube"], p["radius"] + p["tube"], p["tube"]]
    else:
        half = [p["size"][0] / 2, 0, p["size"][1] / 2]
    return {"min": [-h for h in half], "max": half}


def primitive_triangles(p: dict[str, Any]) -> int:
    """Triangles in the studio's mesh for a primitive (the segment counts in scene-view.ts)."""
    return {
        "box": 12,
        "sphere": 2 * 48 * 24 - 2 * 48,
        "cylinder": 2 * 48 + 2 * 48,
        "cone": 2 * 48 + 48,
        "torus": 2 * 24 * 64,
        "plane": 2,
    }[p["primitive"]]


def inspect_scene(root: Path, ref: SceneRef) -> InspectReport:
    loaded = load_scene(root, ref)
    errors = [problem_line(ref, p) for p in loaded.problems if p["level"] == "error"]
    warns = [
        f"{p['path'] + ': ' if p['path'] else ''}{p['message']}"
        for p in loaded.problems
        if p["level"] == "warn"
    ]
    if not loaded.scene:
        text = "\n".join(
            [f"{ref.rel}  · geumul scene · doesn't read", "", *(f"error {e}" for e in errors)]
        )
        return InspectReport(text, {"kind": "scene", "file": ref.rel, "errors": errors}, errors)
    s = loaded.scene
    unit = s["units"]
    total = empty_box()
    triangles = 0
    rows: list[list[str]] = []
    counted: list[tuple[str | None, float, bool]] = []  # each object's group, triangles, visible
    models: list[tuple[str, dict[str, Any]]] = []
    object_data: list[dict[str, Any]] = []

    for name, o in s["objects"].items():
        m = compose(o["at"], euler_xyz(o["rotate"]), o["scale"])
        box = empty_box()
        tris: float = 0
        mat = o.get("material") or ""
        if o.get("build"):
            b = primitive_box(o["build"])
            expand_by_corners(box, b["min"], b["max"], m)
            tris = primitive_triangles(o["build"])
            what = o["build"]["primitive"]
            mat = mat or "default clay"
        elif not o.get("source"):
            what = "script, left out"  # a build made by a script, which v0 leaves out (the check warned)
        else:
            what = o["source"]
            file = next((f["file"] for f in loaded.files if f["ref"] == o["source"]), None)
            try:
                if file is None:
                    # what readFileSync(undefined) says
                    raise ValueError(
                        'The "path" argument must be of type string or an instance of Buffer or URL. Received undefined'
                    )
                info = read_gltf(file)
                models.append((name, info))
                expand_by_corners(box, info["min"], info["max"], m)
                tris = info["triangles"]
                mat = mat or (f"{len(info['materials'])} in the GLB" if info["materials"] else "")
                warns += [f"objects.{name} ({o['source']}): {w}" for w in info["warnings"]]
            except Exception as e:  # noqa: BLE001 - said as a warning, as the TypeScript does
                warns.append(f"objects.{name}: couldn't read {o['source']}: {e}")
        if o["visible"]:
            expand_by_box(total, box)
            triangles += tris
        rows.append(
            [
                name,
                what,
                f"{num(tris)} tris",
                dims(box, unit) if math.isfinite(box["min"][0]) else "",
                f"at {point(o['at'], unit)}",
                f"mat: {mat}" if mat else "",
                "" if o["visible"] else "hidden",
            ]
        )
        entry: dict[str, Any] = {"name": name}
        for k in ("source", "build"):
            if k in o:
                entry[k] = o[k]
        entry |= {
            "triangles": tris,
            "size": size_of(box),
            "at": o["at"],
            "rotate": o["rotate"],
            "scale": o["scale"],
        }
        if "material" in o:
            entry["material"] = o["material"]
        entry["visible"] = o["visible"]
        if "group" in o:
            entry["group"] = o["group"]
        counted.append((o.get("group"), tris, o["visible"]))
        object_data.append(entry)

    # Scene materials that replace a GLB's by name.
    glb_names = {x["name"] for _, info in models for x in info["materials"]}
    materials = [
        [
            name,
            f"baseColor {m['baseColor']}{f' opacity {js_str(m["opacity"])}' if m['opacity'] < 1 else ''}",
            f"roughness {js_str(m['roughness'])}",
            f"metallic {js_str(m['metallic'])}",
            f"emissive {m['emissive']} × {js_str(m['emissiveStrength'])}"
            if m["emissiveStrength"] and m["emissive"] != "#000000"
            else "",
            f"texture {m['baseColorTexture']}" if m.get("baseColorTexture") else "",
            "replaces the GLB's" if name in glb_names else "",
        ]
        for name, m in s["materials"].items()
    ]
    lights = [
        [
            name,
            light["type"],
            f"{js_str(light['intensity'])} {'lx' if light['type'] == 'directional' else 'cd'}",
            f"direction ({', '.join(_round(d) for d in light['direction'])})"
            if light["type"] == "directional"
            else f"at {point(light['at'], unit)}",
            "" if light["color"].lower() == "#ffffff" else light["color"],
            f"cone {js_str(light['angle'])}°" if light["type"] == "spot" else "",
            "shadow" if light["shadow"] else "",
        ]
        for name, light in s["lights"].items()
    ]
    cam, env, look = s["camera"], s["environment"], s["look"]
    view = (
        cam["view"]
        if isinstance(cam["view"], str)
        else f"{js_str(cam['view'][0])},{js_str(cam['view'][1])}"
    )
    env_text = (
        "none"
        if env["hdri"] == "none"
        else f"{env['hdri']} × {js_str(env['intensity'])}{f', turned {js_str(env["rotate"])}°' if env['rotate'] else ''}"
    )
    variants = list(s["variants"])
    lines = [
        f"{ref.rel}  · geumul scene · {unit} · {len(s['objects'])} objects · {len(s['lights'])} lights"
        + (f" · variants {', '.join(variants)}" if variants else ""),
        f"size       {dims(total, unit)}  (w × h × d)",
        f"triangles  {num(triangles)}",
    ]
    if warns:
        lines += ["", *(f"warn  {w}" for w in warns)]
    lines += [
        "",
        "objects",
        *table(group_rows(rows, counted) if any(g for g, _, _ in counted) else rows),
    ]
    for name, info in models:
        if len(info["nodes"]) > 1:
            lines += [f"  {name} holds", *model_tree(info, unit, "    ")]
    if materials:
        lines += ["materials", *table(materials)]
    for _, info in models:
        if info["materials"]:
            lines += [f"materials in {os.path.basename(info['file'])}", *material_rows(info)]
    lines += ["lights", *(table(lights) if lights else ["  none"])]
    lines.append(
        f"camera     {view} · fov {js_str(cam['fov'])}° · fit {js_str(cam['fit'])} · "
        f"{js_str(cam['size'][0])}×{js_str(cam['size'][1])} · background {cam['background']}"
    )
    tone = "PBR Neutral" if look["toneMapping"] == "pbr-neutral" else "no tone mapping"
    lines.append(
        f"look       {tone} · exposure {js_str(look['exposure'])} EV · environment {env_text}"
    )
    return InspectReport(
        "\n".join(lines),
        {
            "kind": "scene",
            "file": ref.rel,
            "units": unit,
            "size": size_of(total),
            "triangles": triangles,
            "warnings": warns,
            "objects": object_data,
            "materials": s["materials"],
            "lights": s["lights"],
            "camera": cam,
            "look": look,
            "environment": env,
            "variants": variants,
        },
    )
