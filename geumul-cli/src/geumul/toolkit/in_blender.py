# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Runs inside Blender, never in geumul: ``blender -b --factory-startup -P in_blender.py -- <job>``.

geumul runs Blender as a separate process (Blender is GPL, and a crash there can't take geumul
down), so this file imports nothing from geumul. The job is one JSON object:

    {"op": "convert" | "clean" | "decimate" | "export", "in": <file>, "out": <file>, ...the op's settings}

    convert   in: FBX, OBJ, STL, PLY, USD, DAE (Blender 4.x only), Alembic or glTF
    clean     merge (a distance, or null for off), normals, loose, scale: true or false each
    decimate  ratio (0..1), or triangles (a target count, made a ratio here); each part is
              welded first, and the smallest are left whole (WHOLE)
    export    format: "glb" | "usdz" | "stl", scale (times every length), up: "y" | "z";
              out is that format's file, not a .glb. The result adds size: [width, height,
              depth] in meters, as the file holds it (height along its up axis)

It prints one line, ``GEUMUL_RESULT {...}``: what was done, with the triangles and points
before and after; or ``GEUMUL_ERROR <message>`` and exits 1. Operator names were checked
against Blender 4.5.17 and 5.2.5 (research, (d)): Merge by Distance is still
mesh.remove_doubles, and Collada's importer is gone in 5.x.
"""

from __future__ import annotations

import json
import math
import os
import sys
from typing import Any

import bmesh  # ty: ignore[import-not-found]
import bpy  # ty: ignore[import-not-found]

IMPORTERS: dict[str, tuple[str, str]] = {
    ".fbx": ("import_scene", "fbx"),
    ".obj": ("wm", "obj_import"),
    ".stl": ("wm", "stl_import"),
    ".ply": ("wm", "ply_import"),
    ".usd": ("wm", "usd_import"),
    ".usda": ("wm", "usd_import"),
    ".usdc": ("wm", "usd_import"),
    ".usdz": ("wm", "usd_import"),
    ".dae": ("wm", "collada_import"),
    ".abc": ("wm", "alembic_import"),
    ".glb": ("import_scene", "gltf"),
    ".gltf": ("import_scene", "gltf"),
}


class Refused(Exception):
    pass


def meshes() -> list[Any]:
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def counts() -> dict[str, int]:
    """Triangles and points, as the exported file will hold them (modifiers applied)."""
    deps = bpy.context.evaluated_depsgraph_get()
    tris = points = 0
    for o in meshes():
        m = o.evaluated_get(deps).to_mesh()
        try:
            m.calc_loop_triangles()
            tris += len(m.loop_triangles)
            points += len(m.vertices)
        finally:
            o.evaluated_get(deps).to_mesh_clear()
    return {"triangles": tris, "points": points}


def load(path: str) -> None:
    ext = os.path.splitext(path)[1].lower()
    if ext not in IMPORTERS:
        raise Refused(f"Blender can't read {ext or 'a file with no extension'} files here")
    group, name = IMPORTERS[ext]
    op = getattr(getattr(bpy.ops, group), name)
    try:
        op.get_rna_type()
    except (AttributeError, KeyError):
        raise Refused(
            f"Blender {bpy.app.version_string} can't read {ext} files"
            + (
                " (Collada was removed in Blender 5; Blender 4.5 LTS reads it)"
                if ext == ".dae"
                else ""
            )
        ) from None
    if op(filepath=path) != {"FINISHED"}:
        raise Refused(f"Blender couldn't read {os.path.basename(path)}")
    if not meshes():
        raise Refused(f"{os.path.basename(path)} has no meshes")


def file_points(bm: Any) -> int:
    """Points as a .glb holds them: a point is split wherever its normal or UV differs between
    the faces that meet there (the glTF exporter's rule, near enough). So welding a seam the
    exporter splits again doesn't count as merging anything."""
    uvs = list(bm.loops.layers.uv.values())
    keys = set()
    for f in bm.faces:
        for loop in f.loops:
            n = loop.vert.normal if f.smooth else f.normal
            keys.add(
                (
                    loop.vert.index,
                    round(n.x, 4),
                    round(n.y, 4),
                    round(n.z, 4),
                    *(round(c, 5) for uv in uvs for c in loop[uv].uv),
                )
            )
    return len(keys) + sum(1 for v in bm.verts if not v.link_faces)


def clean(job: dict[str, Any]) -> dict[str, Any]:
    """Each step says what it changed, so the note names only those (design, e8ae6942)."""
    done: dict[str, Any] = {}
    if job.get("scale", True):
        # apply scale (not location or rotation): a shared mesh is made single-user first
        scaled = [o for o in meshes() if any(abs(c - 1) > 1e-6 for c in o.scale)]
        if scaled:
            for o in meshes():
                if o.data.users > 1:
                    o.data = o.data.copy()
            bpy.ops.object.select_all(action="DESELECT")
            for o in scaled:
                o.select_set(True)
            bpy.context.view_layer.objects.active = scaled[0]
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        done["scale"] = {"objects": len(scaled)}
    merged = loose = flipped = 0
    for o in meshes():
        bm = bmesh.new()
        bm.from_mesh(o.data)
        if (dist := job.get("merge")) is not None:
            bm.verts.index_update()
            before = file_points(bm)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=float(dist))
            bm.verts.index_update()
            bm.normal_update()
            merged += max(0, before - file_points(bm))
        if job.get("loose", True):
            before = len(bm.verts)
            gone_edges = [e for e in bm.edges if not e.link_faces]
            if gone_edges:
                bmesh.ops.delete(bm, geom=gone_edges, context="EDGES")
            gone_verts = [v for v in bm.verts if not v.link_edges]
            if gone_verts:
                bmesh.ops.delete(bm, geom=gone_verts, context="VERTS")
            loose += before - len(bm.verts)
        if job.get("normals", True) and bm.faces:
            bm.faces.ensure_lookup_table()
            was = [f.normal.copy() for f in bm.faces]
            bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
            bm.normal_update()
            flipped += sum(1 for f, n in zip(bm.faces, was, strict=True) if f.normal.dot(n) < 0)
        bm.to_mesh(o.data)
        bm.free()
        o.data.update()
    if job.get("merge") is not None:
        done["merge"] = {"distance": float(job["merge"]), "points": merged}
    if job.get("loose", True):
        done["loose"] = {"points": loose}
    if job.get("normals", True):
        done["normals"] = {"flipped": flipped}
    return done


#: A part this small is left whole: a box is 12 triangles, and no fewer keep it a box.
WHOLE = 24
#: Faces meeting at more than this are a hard edge, kept sharp where they were smooth.
SHARP_DEGREES = 30
#: The least share of its triangles a part keeps, however low the target.
LEAST = 0.02


def weld(o: Any) -> int:
    """A part's points joined where its faces meet, and its triangles. The glTF importer
    splits a point wherever shading differs (a flat box comes in as six loose squares), and
    collapsing those tears the faces apart. Each face keeps its shading: flat stays flat,
    smooth faces get a sharp edge where they meet at more than SHARP_DEGREES. The file's own
    normals go, since a collapsed face has none; the exporter writes them again."""
    if o.data.users > 1:
        o.data = o.data.copy()
    me = o.data
    bm = bmesh.new()
    bm.from_mesh(me)
    lo = [min(v.co[i] for v in bm.verts) for i in range(3)] if bm.verts else [0, 0, 0]
    hi = [max(v.co[i] for v in bm.verts) for i in range(3)] if bm.verts else [0, 0, 0]
    across = math.dist(lo, hi)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=max(across * 1e-6, 1e-9))
    bm.normal_update()
    sharp = math.radians(SHARP_DEGREES)
    for e in bm.edges:
        if len(e.link_faces) == 2:
            e.smooth = e.calc_face_angle(0) <= sharp
    bm.to_mesh(me)
    bm.free()
    if me.has_custom_normals:
        with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o]):
            bpy.ops.mesh.customdata_custom_splitnormals_clear()
    me.update()
    return sum(len(p.vertices) - 2 for p in me.polygons)


def decimate(job: dict[str, Any]) -> dict[str, Any]:
    """Fewer triangles across the whole model: the share asked for, or the count. Each part is
    welded first, and a part of WHOLE triangles or fewer is left as it is, so the rest go
    down a little further to make up for it."""
    parts = {o.name: weld(o) for o in meshes()}
    total = sum(parts.values())
    if job.get("triangles") is not None:
        if total == 0:
            raise Refused("it has no triangles to decimate")
        target = min(float(total), float(int(job["triangles"])))
    else:
        target = total * float(job["ratio"] if job.get("ratio") is not None else 0.5)
    whole = {n for n, t in parts.items() if t <= WHOLE}
    kept = sum(parts[n] for n in whole)
    rest = total - kept
    ratio = max(LEAST, min(1.0, (target - kept) / rest)) if rest else 1.0
    for o in meshes():
        if o.name in whole or ratio >= 1:
            continue
        m = o.modifiers.new("geumul decimate", "DECIMATE")
        m.decimate_type = "COLLAPSE"
        m.ratio = ratio
    return {
        "ratio": round(target / total, 6) if total else 1.0,
        **({"triangles": int(job["triangles"])} if job.get("triangles") is not None else {}),
        "parts": len(parts),
        "whole": len(whole),
    }


def save(path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    got = bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_apply=True, use_selection=False
    )
    if got != {"FINISHED"} or not os.path.isfile(path):
        raise Refused("Blender couldn't write the .glb")


def known(op: Any, **settings: Any) -> dict[str, Any]:
    """Only the settings this Blender's exporter has: 4.5 LTS and 5.x differ (USD's units
    arrived in 4.4, for one)."""
    have = {p.identifier for p in op.get_rna_type().properties}
    return {k: v for k, v in settings.items() if k in have}


def size() -> list[float]:
    """Width, height, depth in meters: Blender's X, Z (up) and Y across every mesh."""
    from mathutils import Vector  # ty: ignore[import-not-found]

    lo, hi = [float("inf")] * 3, [float("-inf")] * 3
    deps = bpy.context.evaluated_depsgraph_get()
    for o in meshes():
        e = o.evaluated_get(deps)
        for corner in e.bound_box:
            w = e.matrix_world @ Vector(corner)
            for i in range(3):
                lo[i], hi[i] = min(lo[i], w[i]), max(hi[i], w[i])
    if lo[0] == float("inf"):
        return [0.0, 0.0, 0.0]
    x, y, z = (hi[i] - lo[i] for i in range(3))
    return [round(x, 6), round(z, 6), round(y, 6)]


def export(job: dict[str, Any]) -> dict[str, Any]:
    """The model scaled, then written in its format with its up axis. glTF's own is Y up in
    meters; Blender reads it Z up, so each exporter turns it to the up asked for."""
    from mathutils import Matrix  # ty: ignore[import-not-found]

    fmt, up, scale = job["format"], job.get("up", "y"), float(job.get("scale", 1))
    if scale <= 0:
        raise Refused("the scale is above 0")
    if up not in ("y", "z"):
        raise Refused(f"up is y or z, not {up}")
    if abs(scale - 1) > 1e-12:
        for o in bpy.context.scene.objects:
            if o.parent is None:
                o.matrix_world = Matrix.Scale(scale, 4) @ o.matrix_world
        bpy.context.view_layer.update()
    out = job["out"]
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    if fmt == "glb":
        op = bpy.ops.export_scene.gltf
        got = op(
            filepath=out,
            **known(op, export_format="GLB", export_apply=True, export_yup=up == "y"),
        )
    elif fmt == "stl":
        op = bpy.ops.wm.stl_export
        got = op(
            filepath=out,
            **known(
                op,
                ascii_format=False,
                apply_modifiers=True,
                global_scale=1.0,
                use_scene_unit=False,
                forward_axis="NEGATIVE_Z" if up == "y" else "Y",
                up_axis="Y" if up == "y" else "Z",
            ),
        )
    elif fmt == "usdz":
        op = bpy.ops.wm.usd_export
        got = op(
            filepath=out,
            **known(
                op,
                convert_orientation=up == "y",
                export_global_forward_selection="NEGATIVE_Z",
                export_global_up_selection="Y",
                convert_scene_units="METERS",
                meters_per_unit=1.0,
            ),
        )
    else:
        raise Refused(f"export writes glb, usdz or stl, not {fmt}")
    if got != {"FINISHED"} or not os.path.isfile(out):
        raise Refused(f"Blender couldn't write the .{fmt}")
    return {"format": fmt, "scale": scale, "up": up, "size": size()}


def main(argv: list[str]) -> int:
    try:
        job = json.loads(argv[argv.index("--") + 1])
        bpy.ops.wm.read_factory_settings(use_empty=True)
        load(job["in"])
        before = counts()
        op = job["op"]
        if op == "convert":
            done: dict[str, Any] = {}
        elif op == "clean":
            done = clean(job)
        elif op == "decimate":
            done = decimate(job)
        elif op == "export":
            done = export(job)
        else:
            raise Refused(f"no such op {op}")
        after = counts()
        if op != "export":
            save(job["out"])
        result = {
            "op": op,
            "done": done,
            "before": before,
            "after": after,
            "blender": bpy.app.version_string,
        }
        print("GEUMUL_RESULT " + json.dumps(result), flush=True)
        return 0
    except Refused as e:
        print(f"GEUMUL_ERROR {e}", flush=True)
        return 1
    except Exception as e:  # noqa: BLE001 - reported to geumul, which says it in plain words
        print(f"GEUMUL_ERROR Blender failed: {type(e).__name__}: {e}", flush=True)
        return 1


if __name__ == "__main__":
    code = main(sys.argv)
    sys.stdout.flush()
    os._exit(code)  # Blender's own exit would print its quit banner and return 0
