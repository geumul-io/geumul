"""Render a GLB to a PNG inside Blender. Spike code, not the product.

Cold run (one Blender process per render):

    blender -b --factory-startup --python render.py -- model.glb out.png \
        [--engine workbench|eevee|cycles] [--mode still|sheet] [--size 1024] \
        [--samples 16] [--transparent]

model may also be "builtin:net", a scene built from code (see scenes.py).

server.py imports this module and calls render_job() for each job, so the
cold and warm paths run exactly the same code.
"""

import math
import os
import sys
import time

import bpy
import numpy as np
from mathutils import Vector

ENGINES = {
    "workbench": "BLENDER_WORKBENCH",
    "eevee": "BLENDER_EEVEE",
    "cycles": "CYCLES",
}

SHEET_FRAMES = 8
SHEET_COLS = 4
WORKBENCH_COLOR = "MATERIAL"  # set per model by sync_viewport_colors()
STILL_AZIMUTH = -35  # degrees: a three-quarter view reads shape better than front-on


def reset_scene():
    """Empty the scene without reloading Blender: drop every object and the
    data it used, so the next job starts clean but warm."""
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.cameras, bpy.data.lights, bpy.data.textures,
                 bpy.data.node_groups, bpy.data.actions, bpy.data.armatures):
        for block in list(coll):
            coll.remove(block)
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)
    bpy.data.orphans_purge(do_recursive=True)


def load_model(model):
    """A GLB path, or "builtin:<name>" for a scene built in scenes.py."""
    global WORKBENCH_COLOR
    if model.startswith("builtin:"):
        WORKBENCH_COLOR = "MATERIAL"
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import scenes
        return getattr(scenes, "build_" + model.split(":", 1)[1])()
    return import_glb(model)


def import_glb(path):
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(path))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError(f"no meshes in {path}")
    global WORKBENCH_COLOR
    WORKBENCH_COLOR = sync_viewport_colors()
    return meshes


def sync_viewport_colors():
    """Make Workbench show the model's colors. The glTF importer wires color
    into the Principled BSDF's Base Color, which Workbench never reads: it
    shows the material's viewport color (left white), a vertex color layer,
    or an image texture, one choice for the whole scene. Copy plain base
    colors across, and return the Workbench color mode that fits best."""
    sources = set()
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        for node in mat.node_tree.nodes:
            if node.type != "BSDF_PRINCIPLED":
                continue
            base = node.inputs["Base Color"]
            mat.diffuse_color = base.default_value
            for link in base.links:
                sources.add(link.from_node.type)
            break
    if "VERTEX_COLOR" in sources:
        return "VERTEX"
    if "TEX_IMAGE" in sources:
        return "TEXTURE"
    return "MATERIAL"


def bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return lo, hi


def bounding_radius(objs, center):
    """Farthest vertex from center. Tighter than the box's half-diagonal, which
    leaves round things floating small in the frame."""
    best = 0.0
    c = np.array(center)
    for o in objs:
        n = len(o.data.vertices)
        co = np.empty(n * 3, dtype=np.float64)
        o.data.vertices.foreach_get("co", co)
        m = np.array(o.matrix_world)
        pts = co.reshape(n, 3) @ m[:3, :3].T + m[:3, 3]
        best = max(best, float(np.sqrt(((pts - c) ** 2).sum(axis=1)).max()))
    return best


def setup_stage(meshes):
    """Camera on a pivot (so a turntable is one rotation), a sun, a grey world."""
    scene = bpy.context.scene
    lo, hi = bounds(meshes)
    center = (lo + hi) / 2
    radius = max(bounding_radius(meshes, center), 1e-3)

    pivot = bpy.data.objects.new("pivot", None)
    pivot.location = center
    pivot.rotation_euler = (0, 0, math.radians(STILL_AZIMUTH))
    scene.collection.objects.link(pivot)

    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = 50
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    fov = 2 * math.atan(cam_data.sensor_width / (2 * cam_data.lens))
    dist = radius / math.sin(fov / 2) * 1.15  # padding round the subject
    elev = math.radians(20)
    cam.parent = pivot
    cam.location = (0, -dist * math.cos(elev), dist * math.sin(elev))
    track = cam.constraints.new("TRACK_TO")
    track.target = pivot
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    cam_data.clip_start = dist / 100
    cam_data.clip_end = dist * 10
    scene.camera = cam

    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = 3.0
    sun = bpy.data.objects.new("sun", sun_data)
    sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    scene.collection.objects.link(sun)

    if scene.world is None:
        scene.world = bpy.data.worlds.new("world")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.6, 0.6, 0.6, 1)
        bg.inputs["Strength"].default_value = 0.8
    return pivot


def set_engine(engine, size, samples, transparent=False):
    scene = bpy.context.scene
    scene.render.engine = ENGINES[engine]
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = transparent
    scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    scene.view_settings.view_transform = "Standard"
    if engine == "cycles":
        scene.cycles.device = "CPU"
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.cycles.max_bounces = 4
    elif engine == "eevee":
        scene.eevee.taa_render_samples = samples
    elif engine == "workbench":
        scene.display.shading.light = "STUDIO"
        scene.display.shading.color_type = WORKBENCH_COLOR
        scene.display.render_aa = "8"


def render_to(path):
    bpy.context.scene.render.filepath = os.path.abspath(path)
    bpy.ops.render.render(write_still=True)


def render_sheet(pivot, out, size):
    """Render SHEET_FRAMES views around the model and tile them into one PNG."""
    rows = math.ceil(SHEET_FRAMES / SHEET_COLS)
    sheet = np.zeros((rows * size, SHEET_COLS * size, 4), dtype=np.float32)
    tmp = out + ".frame.png"
    for i in range(SHEET_FRAMES):
        pivot.rotation_euler = (0, 0, 2 * math.pi * i / SHEET_FRAMES)
        render_to(tmp)
        img = bpy.data.images.load(tmp)
        px = np.empty(size * size * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        bpy.data.images.remove(img)
        # Blender image rows run bottom-up; the sheet is assembled the same way.
        r, c = divmod(i, SHEET_COLS)
        y0 = (rows - 1 - r) * size
        sheet[y0:y0 + size, c * size:(c + 1) * size] = px.reshape(size, size, 4)
    os.remove(tmp)
    h, w = sheet.shape[:2]
    out_img = bpy.data.images.new("sheet", w, h, alpha=True)
    out_img.pixels.foreach_set(sheet.ravel())
    out_img.filepath_raw = os.path.abspath(out)
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)


def render_job(model, out, engine="workbench", mode="still", size=1024, samples=16,
               transparent=False):
    """One job. Returns per-phase timings in milliseconds."""
    t = {}
    t0 = time.perf_counter()
    reset_scene()
    t["reset"] = time.perf_counter()
    meshes = load_model(model)
    t["import"] = time.perf_counter()
    pivot = setup_stage(meshes)
    set_engine(engine, size, samples, transparent)
    t["setup"] = time.perf_counter()
    if mode == "still":
        render_to(out)
    else:
        render_sheet(pivot, out, size)
    t["render"] = time.perf_counter()
    ms, prev = {}, t0
    for k, v in t.items():
        ms[k] = round((v - prev) * 1000, 1)
        prev = v
    ms["total"] = round((t["render"] - t0) * 1000, 1)
    return {"out": os.path.abspath(out), "ms": ms}


def parse_args(argv):
    import argparse
    p = argparse.ArgumentParser(prog="render.py")
    p.add_argument("model")
    p.add_argument("out")
    p.add_argument("--engine", choices=list(ENGINES), default="workbench")
    p.add_argument("--mode", choices=["still", "sheet"], default="still")
    p.add_argument("--size", type=int, default=1024)
    p.add_argument("--samples", type=int, default=16)
    p.add_argument("--transparent", action="store_true")
    return p.parse_args(argv)


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    a = parse_args(argv)
    import json
    print("GEUMUL " + json.dumps(render_job(a.model, a.out, a.engine, a.mode, a.size, a.samples, a.transparent)))
