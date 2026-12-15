"""Export a scene to GLB, for the studio to load. Spike code.

    blender -b --factory-startup --python export.py -- builtin:net out.glb

This is the hybrid's return path: Blender builds or changes a model, writes a
GLB with its modifiers applied, and the three.js side loads it. Only meshes
and their materials go; lights and the camera stay with whoever renders.
"""

import json
import os
import sys
import time

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import render  # noqa: E402


def export(model, out):
    t0 = time.perf_counter()
    render.reset_scene()
    render.load_model(model)
    for o in bpy.context.scene.objects:
        o.select_set(o.type == "MESH")
    t1 = time.perf_counter()
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(out), export_format="GLB",
                              use_selection=True, export_apply=True,
                              export_cameras=False, export_lights=False)
    t2 = time.perf_counter()
    return {"out": os.path.abspath(out), "bytes": os.path.getsize(out),
            "ms": {"build": round((t1 - t0) * 1000, 1), "export": round((t2 - t1) * 1000, 1)}}


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:]
    print("GEUMUL " + json.dumps(export(argv[0], argv[1])))
