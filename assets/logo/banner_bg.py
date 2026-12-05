"""The README banner's background: a 그물 (net) rolling away into the dark,
with bojagi patches caught in some of its cells. Rendered in Cycles, then
compose.py puts the logo and the name over it.

    blender -b --factory-startup --python assets/logo/banner_bg.py -- \
        --out bg.png [--size 2400x600] [--samples 64] [--seed 7]
"""

import argparse
import math
import random
import sys

import bpy
from mathutils import Vector

PALETTE = {"indigo": "#3d63b8", "red": "#d4553f", "yellow": "#e8b93f", "jade": "#4c9a7a"}
BG = "#0d1117"
FADE = (2.5, 8.0)  # metres from the camera: full strength, then gone


def lin(h):
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def mat(name, colour, emit=0.0, alpha=1.0, rough=0.5):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*lin(colour), 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Alpha"].default_value = alpha
    if emit:
        b.inputs["Emission Color"].default_value = (*lin(colour), 1)
        b.inputs["Emission Strength"].default_value = emit
    # fade to nothing with distance from the camera, so the net rolls away into the dark
    nt = m.node_tree
    cam = nt.nodes.new("ShaderNodeCameraData")
    rng = nt.nodes.new("ShaderNodeMapRange")
    rng.inputs["From Min"].default_value = FADE[0]
    rng.inputs["From Max"].default_value = FADE[1]
    rng.inputs["To Min"].default_value = alpha
    rng.inputs["To Max"].default_value = 0.0
    nt.links.new(cam.outputs["View Distance"], rng.inputs["Value"])
    tp = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(rng.outputs["Result"], mix.inputs["Fac"])
    nt.links.new(tp.outputs["BSDF"], mix.inputs[1])
    nt.links.new(b.outputs["BSDF"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], nt.nodes["Material Output"].inputs["Surface"])
    b.inputs["Alpha"].default_value = 1.0
    return m


def height(x, y):
    """A swell rolling through the net, like cloth lifted by wind."""
    return (0.18 * math.sin(0.9 * x + 0.4 * y)
            + 0.10 * math.sin(1.7 * y - 0.6 * x + 1.3)
            + 0.05 * math.sin(3.1 * x + 2.2 * y))


def build(seed):
    rnd = random.Random(seed)
    sc = bpy.context.scene
    nx, ny, cell = 84, 52, 0.2
    x0, y0 = -nx * cell / 2, -2.0
    verts = [Vector((x0 + i * cell, y0 + j * cell, height(x0 + i * cell, y0 + j * cell)))
             for j in range(ny + 1) for i in range(nx + 1)]
    faces = [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i)
             for j in range(ny) for i in range(nx)]

    # the net: every edge of the grid as a thin glowing cord, knots at the crossings
    me = bpy.data.meshes.new("net")
    me.from_pydata(verts, [], faces)
    net = bpy.data.objects.new("net", me)
    sc.collection.objects.link(net)
    w = net.modifiers.new("cords", "WIREFRAME")
    w.thickness = 0.009
    w.use_even_offset = False
    net.data.materials.append(mat("cord", "#4a68a8", emit=0.12, rough=0.6))

    # bojagi patches: a few cells filled with translucent cloth, in clusters
    pm = {k: mat(f"patch.{k}", v, emit=0.45, alpha=0.6, rough=0.8) for k, v in PALETTE.items()}
    for k in pm.values():
        if hasattr(k, "surface_render_method"):
            k.surface_render_method = "BLENDED"
    keys = list(PALETTE)
    def cell_at(x, y):
        return int((x - x0) / cell), int((y - y0) / cell)
    for _ in range(22):
        # spread through the part of the net the camera sees
        ci, cj = cell_at(rnd.uniform(-3.6, 3.6), rnd.uniform(-1.4, 3.2))
        colour = rnd.choice(keys)
        for _ in range(rnd.randint(2, 6)):
            i, j = ci + rnd.randint(-1, 2), cj + rnd.randint(-1, 1)
            q = [verts[j * (nx + 1) + i], verts[j * (nx + 1) + i + 1],
                 verts[(j + 1) * (nx + 1) + i + 1], verts[(j + 1) * (nx + 1) + i]]
            pme = bpy.data.meshes.new("patch")
            pme.from_pydata([v + Vector((0, 0, 0.004)) for v in q], [], [(0, 1, 2, 3)])
            p = bpy.data.objects.new("patch", pme)
            p.data.materials.append(pm[rnd.choice([colour, colour, rnd.choice(keys)])])
            sc.collection.objects.link(p)


def look(size, samples):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = samples
    sc.cycles.seed = 0
    sc.cycles.use_denoising = True
    sc.view_settings.view_transform = "Khronos PBR Neutral"
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"

    world = bpy.data.worlds.new("w")
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (*lin(BG), 1)
    bg.inputs["Strength"].default_value = 1.0

    cam_d = bpy.data.cameras.new("cam")
    cam_d.lens = 32
    cam_d.dof.use_dof = True
    cam_d.dof.focus_distance = 2.6
    cam_d.dof.aperture_fstop = 2.0
    cam = bpy.data.objects.new("cam", cam_d)
    cam.location = (0.0, -3.6, 1.15)
    target = Vector((0.0, 1.0, -0.2))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    sc.collection.objects.link(cam)
    sc.camera = cam

    # a low rim light from the far side, so the cords catch light along the swells
    for name, energy, loc, colour in (("rim", 900, (0, 6, 1.2), (0.75, 0.85, 1.0)),
                                       ("warm", 250, (-4, 0, 1.5), (1.0, 0.8, 0.6))):
        ld = bpy.data.lights.new(name, "AREA")
        ld.energy, ld.size, ld.color = energy, 3.0, colour
        ob = bpy.data.objects.new(name, ld)
        ob.location = loc
        ob.rotation_euler = (Vector((0, 0.5, 0)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(ob)



def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", default="2400x600")
    ap.add_argument("--samples", type=int, default=64)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build(a.seed)
    look(tuple(int(s) for s in a.size.split("x")), a.samples)
    bpy.context.scene.render.filepath = a.out
    bpy.ops.render.render(write_still=True)


main()
