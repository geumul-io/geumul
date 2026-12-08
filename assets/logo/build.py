"""Build and render geumul's 3D logo in Blender.

그물 means "net". 그 is translucent bojagi patchwork (cloth panels), 물 is a
wireframe mesh: one outline per letter, extruded, drawn as tubes with a
sphere at every vertex. The geometry is the 2D mark's (design/logo-spec in
the geumul room), so the app icon and this render are the same object.

Run it headless:

    blender -b --factory-startup --python assets/logo/build.py -- \
        --variant base --out logo.png [--size 1024|WxH] [--az 30 --el 10]
        [--samples 96] [--turntable 8] [--glb logo.glb] [--ink #rrggbb]

Units: one block unit is 1 cm. A syllable is 10 units wide; 그 sits at
x 0-10, 물 at x 12-22. The 2D spec's y runs down; here z is up.
"""

import argparse
import math
import os
import sys

import bpy
from mathutils import Vector

U = 0.01  # metres per block unit

# The colors 조각보 cloth was dyed in (room memory design/palette-dyes). The keys are the
# slots the geometry names: indigo, safflower (was yellow), persimmon (was red), moss (was jade).
PALETTE = {
    "indigo": "#33437a",
    "red": "#c4602f",  # persimmon
    "yellow": "#d98a9b",  # safflower
    "jade": "#6f8a55",  # moss
    "ink": "#16181d",
}

# 그: five patches (x0, y0, x1, y1, colour), grown by GROW so neighbours overlap
GEU_PATCHES = [
    (1.5, 3.1, 5.2, 5.2, "indigo"),
    (5.2, 3.1, 9.0, 5.2, "yellow"),
    (6.9, 5.2, 9.0, 9.8, "red"),
    (0.0, 11.6, 6.2, 13.8, "jade"),
    (6.2, 11.6, 10.0, 13.8, "indigo"),
]
GROW = 0.175

# 그 outlines (for the fade variant, where 그 also gets a wire)
GEU_OUTLINES = [
    ([[(1.5, 3.1), (9, 3.1), (9, 9.8), (6.9, 9.8), (6.9, 5.2), (1.5, 5.2)]], "indigo"),
    ([[(0, 11.6), (10, 11.6), (10, 13.8), (0, 13.8)]], "jade"),
]

# 물: three outlines, offset by +12 in x
MUL_OUTLINES = [
    ([[(1, 0), (9, 0), (9, 4.8), (1, 4.8)],
      [(2.6, 1.6), (7.4, 1.6), (7.4, 3.2), (2.6, 3.2)]], "indigo"),
    ([[(0, 5.8), (10, 5.8), (10, 7.4), (5.8, 7.4), (5.8, 8.8), (4.2, 8.8), (4.2, 7.4), (0, 7.4)]], "red"),
    ([[(1, 9.8), (9, 9.8), (9, 13.4), (2.3, 13.4), (2.3, 14.4), (9, 14.4), (9, 15.7), (1, 15.7),
       (1, 12.1), (7.7, 12.1), (7.7, 11.1), (1, 11.1)]], "jade"),
]
MUL_X = 12.0

# 물 as cloth patches (for the fade variant)
MUL_PATCHES = [
    (1, 0, 9, 1.6, "indigo"), (1, 1.6, 2.6, 3.2, "indigo"), (7.4, 1.6, 9, 3.2, "indigo"), (1, 3.2, 9, 4.8, "indigo"),
    (0, 5.8, 10, 7.4, "red"), (4.2, 7.4, 5.8, 8.8, "red"),
    (1, 9.8, 9, 11.1, "jade"), (7.7, 11.1, 9, 12.1, "jade"), (1, 12.1, 9, 13.4, "jade"),
    (1, 13.4, 2.3, 14.4, "jade"), (1, 14.4, 9, 15.7, "jade"),
]

DEPTH = 1.5        # extrusion of 물, units
WIRE_R = 0.11      # tube radius, units
KNOT_R = 0.2       # vertex sphere radius, units
CLOTH_T = 0.08     # cloth thickness, units
LAYER_GAP = 0.2    # depth between overlapping cloth layers, units (> CLOTH_T)
SEAM_FLAT = 0.6    # panels stay flat this far in from each edge, units (> 2 * GROW)
TOP = 15.7         # tallest y in the 2D spec, for flipping to z-up


def hex_rgba(h, a=1.0):
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, a)


def p3(x, y, depth=0.0):
    """2D spec point (y down) to Blender metres (z up, depth along +y)."""
    return Vector((x * U, depth * U, (TOP - y) * U))


# ---------- materials ----------

def cloth_material(name, colour, alpha, fade=None):
    """Translucent ramie: diffuse plus translucency, partly see-through.

    fade=(x_from, x_to) makes the cloth vanish from left to right in world x
    (render only; glTF can't carry it)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = hex_rgba(colour)
    bsdf.inputs["Roughness"].default_value = 0.75
    bsdf.inputs["Subsurface Weight"].default_value = 0.0
    bsdf.inputs["Transmission Weight"].default_value = 0.2
    wave_u = nt.nodes.new("ShaderNodeTexWave")
    wave_u.inputs["Scale"].default_value = 900.0
    wave_u.bands_direction = "X"
    wave_v = nt.nodes.new("ShaderNodeTexWave")
    wave_v.inputs["Scale"].default_value = 900.0
    wave_v.bands_direction = "Z"
    weave = nt.nodes.new("ShaderNodeMath")
    weave.operation = "MULTIPLY"
    nt.links.new(wave_u.outputs["Fac"], weave.inputs[0])
    nt.links.new(wave_v.outputs["Fac"], weave.inputs[1])
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.25
    nt.links.new(weave.outputs["Value"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    # translucency lets the rim light glow through the cloth
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent")
    tr.inputs["Color"].default_value = hex_rgba(colour)
    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.inputs["Fac"].default_value = 0.35
    out = nt.nodes["Material Output"]
    nt.links.new(bsdf.outputs["BSDF"], mix.inputs[1])
    nt.links.new(tr.outputs["BSDF"], mix.inputs[2])
    # alpha: a mix with transparency, so overlaps read as darker seam bands
    tp = nt.nodes.new("ShaderNodeBsdfTransparent")
    amix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(tp.outputs["BSDF"], amix.inputs[1])
    nt.links.new(mix.outputs["Shader"], amix.inputs[2])
    if fade:
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        rng = nt.nodes.new("ShaderNodeMapRange")
        rng.inputs["From Min"].default_value = fade[0] * U
        rng.inputs["From Max"].default_value = fade[1] * U
        rng.inputs["To Min"].default_value = alpha
        rng.inputs["To Max"].default_value = 0.0
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        nt.links.new(sep.outputs["X"], rng.inputs["Value"])
        nt.links.new(rng.outputs["Result"], amix.inputs["Fac"])
    else:
        amix.inputs["Fac"].default_value = alpha
    nt.links.new(amix.outputs["Shader"], out.inputs["Surface"])
    # what the glTF exporter sees
    bsdf.inputs["Alpha"].default_value = alpha
    if hasattr(m, "surface_render_method"):
        m.surface_render_method = "BLENDED"
    return m


def wire_material(name, colour, fade=None, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = hex_rgba(colour)
    bsdf.inputs["Roughness"].default_value = 0.4
    bsdf.inputs["Metallic"].default_value = metal
    if fade:
        out = nt.nodes["Material Output"]
        tp = nt.nodes.new("ShaderNodeBsdfTransparent")
        amix = nt.nodes.new("ShaderNodeMixShader")
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        rng = nt.nodes.new("ShaderNodeMapRange")
        rng.inputs["From Min"].default_value = fade[0] * U
        rng.inputs["From Max"].default_value = fade[1] * U
        rng.inputs["To Min"].default_value = 0.0
        rng.inputs["To Max"].default_value = 1.0
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        nt.links.new(sep.outputs["X"], rng.inputs["Value"])
        nt.links.new(rng.outputs["Result"], amix.inputs["Fac"])
        nt.links.new(tp.outputs["BSDF"], amix.inputs[1])
        nt.links.new(bsdf.outputs["BSDF"], amix.inputs[2])
        nt.links.new(amix.outputs["Shader"], out.inputs["Surface"])
    return m


# ---------- geometry ----------

def link(obj, coll):
    coll.objects.link(obj)
    return obj


def cloth_patch(name, rect, ox, layer, mat, coll, sag):
    """A thin, slightly sagging panel, grown so it overlaps its neighbours."""
    x0, y0, x1, y1 = rect
    x0, y0, x1, y1 = x0 - GROW + ox, y0 - GROW, x1 + GROW + ox, y1 + GROW
    nx = max(4, int((x1 - x0) / 0.25))
    nz = max(4, int((y1 - y0) / 0.25))

    def bulge(t, span):
        # 0 along the edge band, where neighbours overlap, rising to 1 inside,
        # so a panel's sag never reaches into the panel it overlaps
        e = SEAM_FLAT
        ramp = max(0.2, min(1.5, span / 2 - e))
        s = min(1.0, max(0.0, (min(t, span - t) - e) / ramp))
        return s * s * (3 - 2 * s)

    verts, faces = [], []
    for j in range(nz + 1):
        for i in range(nx + 1):
            u, v = i / nx, j / nz
            x = x0 + (x1 - x0) * u
            y = y0 + (y1 - y0) * v
            # Layers sit LAYER_GAP apart, more than the cloth is thick, so an
            # overlap is two panels one in front of the other, never one through
            # the other. The sag pushes each panel's middle back, away from the
            # panel in front.
            d = -layer * LAYER_GAP + sag * bulge(x - x0, x1 - x0) * bulge(y - y0, y1 - y0)
            verts.append(p3(x, y, d))
    for j in range(nz):
        for i in range(nx):
            a = j * (nx + 1) + i
            faces.append((a, a + 1, a + nx + 2, a + nx + 1))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    ob = link(bpy.data.objects.new(name, me), coll)
    sol = ob.modifiers.new("thickness", "SOLIDIFY")
    sol.thickness = CLOTH_T * U
    sol.offset = 0
    for p in me.polygons:
        p.use_smooth = True
    ob.data.materials.append(mat)
    return ob


def wire_letter(name, loops, ox, mat, knot_mat, coll, depth=DEPTH):
    """Tubes along the front outline, the back outline and one depth edge per
    vertex, as in the 2D mark. No triangulation edges."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = WIRE_R * U
    cu.bevel_resolution = 4
    cu.use_fill_caps = True
    knots = []
    for loop in loops:
        for d in (0.0, depth):
            sp = cu.splines.new("POLY")
            sp.points.add(len(loop) - 1)
            for k, (x, y) in enumerate(loop):
                v = p3(x + ox, y, d)
                sp.points[k].co = (*v, 1)
                knots.append(v)
            sp.use_cyclic_u = True
        for (x, y) in loop:
            sp = cu.splines.new("POLY")
            sp.points.add(1)
            sp.points[0].co = (*p3(x + ox, y, 0), 1)
            sp.points[1].co = (*p3(x + ox, y, depth), 1)
    ob = link(bpy.data.objects.new(name, cu), coll)
    ob.data.materials.append(mat)
    # vertex knots: one sphere mesh, instanced at each vertex
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=KNOT_R * U)
    sph = bpy.context.active_object
    sph.data.materials.append(knot_mat)
    for p in sph.data.polygons:
        p.use_smooth = True
    for c in sph.users_collection:
        c.objects.unlink(sph)
    for i, v in enumerate(knots):
        k = bpy.data.objects.new(f"{name}.knot{i:02d}", sph.data)
        k.location = v
        link(k, coll)
    return ob


# ---------- scene ----------

def build(variant):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    coll = sc.collection
    fade = (4.0, 18.0) if variant == "fade" else None
    metal = 0.6 if variant == "metal" else 0.0
    sag = 0.6 if variant == "sag" else 0.0  # sag reads as dents at logo size
    alpha = 0.86

    cloth = {c: cloth_material(f"cloth.{c}", PALETTE[c], alpha, fade) for c in ("indigo", "red", "yellow", "jade")}
    if variant == "ink":
        # a monochrome mesh: ink tubes, knots in each letter's colour
        wire = {c: wire_material(f"wire.{c}", PALETTE["ink"], None, 0.0) for c in ("indigo", "red", "jade")}
        knot = wire_material("knot.red", PALETTE["red"], None, 0.0)
    else:
        wire = {c: wire_material(f"wire.{c}", PALETTE[c], fade, metal) for c in ("indigo", "red", "jade")}
        knot = wire_material("knot.ink", PALETTE["ink"], fade, metal)

    for i, (x0, y0, x1, y1, c) in enumerate(GEU_PATCHES):
        cloth_patch(f"geu.patch{i}", (x0, y0, x1, y1), 0, i % 2, cloth[c], coll, sag)
    for i, (loops, c) in enumerate(MUL_OUTLINES):
        wire_letter(f"mul.wire{i}", loops, MUL_X, wire[c], knot, coll)
    if variant == "fade":
        # both layers on both syllables; the materials fade across x
        for i, (x0, y0, x1, y1, c) in enumerate(MUL_PATCHES):
            cloth_patch(f"mul.patch{i}", (x0, y0, x1, y1), MUL_X, i % 2, cloth[c], coll, sag)
        for i, (loops, c) in enumerate(GEU_OUTLINES):
            wire_letter(f"geu.wire{i}", loops, 0, wire.get(c, wire["indigo"]), knot, coll)
    return sc


def look(sc, background):
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = True
    sc.view_settings.view_transform = "Khronos PBR Neutral"
    sc.view_settings.exposure = -2.0
    sc.render.film_transparent = background == "none"
    w = bpy.data.worlds.new("world")
    sc.world = w
    w.use_nodes = True
    nt = w.node_tree
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    hdri = os.path.join(bpy.utils.system_resource("DATAFILES"), "studiolights", "world", "studio.exr")
    env.image = bpy.data.images.load(hdri)
    bg = nt.nodes["Background"]
    bg.inputs["Strength"].default_value = 0.55
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    if background not in ("none", None):
        # solid colour seen by the camera, the HDRI still lights the scene
        lp = nt.nodes.new("ShaderNodeLightPath")
        solid = nt.nodes.new("ShaderNodeBackground")
        solid.inputs["Color"].default_value = hex_rgba(background)
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
        nt.links.new(bg.outputs["Background"], mix.inputs[1])
        nt.links.new(solid.outputs["Background"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], nt.nodes["World Output"].inputs["Surface"])
    centre = p3(11.5, TOP / 2, DEPTH / 2)
    def light(name, energy, loc, size, colour=(1, 1, 1)):
        ld = bpy.data.lights.new(name, "AREA")
        ld.energy = energy
        ld.size = size
        ld.color = colour
        ob = bpy.data.objects.new(name, ld)
        ob.location = centre + Vector(loc)
        ob.rotation_euler = (centre - ob.location).to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(ob)
    light("key", 18, (-0.25, -0.35, 0.30), 0.35)
    light("rim", 26, (0.10, 0.45, 0.15), 0.30, (1.0, 0.96, 0.9))  # behind: cloth glows
    light("fill", 5, (0.35, -0.30, -0.05), 0.5)


def frame_camera(sc, az, el, size, margin=0.9):
    pts = []
    for ob in sc.objects:
        if ob.type in ("MESH", "CURVE"):
            pts += [ob.matrix_world @ Vector(c) for c in ob.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    centre = (lo + hi) / 2
    radius = (hi - lo).length / 2
    cam_d = bpy.data.cameras.new("cam")
    cam_d.lens = 70
    cam = bpy.data.objects.new("cam", cam_d)
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.render.resolution_x = size[0]
    sc.render.resolution_y = size[1]
    # the narrower side of the frame decides the fit
    fov = 2 * math.atan(math.tan(cam_d.angle / 2) * min(size) / max(size))
    dist = radius * margin / math.sin(fov / 2)
    a, e = math.radians(az), math.radians(el)
    # az 0 looks straight at the front (from -y); positive az moves the camera right
    d = Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))
    cam.location = centre + d * dist
    cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", "Y").to_euler()
    return cam, centre


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--variant", default="base", choices=["base", "sag", "fade", "metal", "ink"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", default="1024")
    ap.add_argument("--az", type=float, default=30)
    ap.add_argument("--el", type=float, default=10)
    ap.add_argument("--samples", type=int, default=96)
    ap.add_argument("--turntable", type=int, default=0, help="frames around the up axis; writes out-NN.png")
    ap.add_argument("--swing", type=float, default=60, help="turntable swing in degrees, either side of --az")
    ap.add_argument("--glb")
    ap.add_argument("--background", default="none",
                    help="none, or a hex colour seen by the camera (it goes through the view transform, so it won't be exact)")
    ap.add_argument("--ink", default=PALETTE["ink"], help="vertex knot colour; use a light one on dark backgrounds")
    a = ap.parse_args(argv)
    size = tuple(int(s) for s in a.size.split("x")) if "x" in a.size else (int(a.size),) * 2

    PALETTE["ink"] = a.ink
    sc = build(a.variant)
    look(sc, a.background)
    sc.cycles.samples = a.samples
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    if a.glb:
        bpy.ops.export_scene.gltf(filepath=a.glb, export_format="GLB", export_apply=True,
                                  export_yup=True, export_lights=False, export_cameras=False)
    if a.turntable:
        base, ext = os.path.splitext(a.out)
        for f in range(a.turntable):
            az = a.az + a.swing * math.sin(2 * math.pi * f / a.turntable)
            cam, _ = frame_camera(sc, az, a.el, size, margin=1.2)
            sc.render.filepath = f"{base}-{f:02d}{ext}"
            bpy.ops.render.render(write_still=True)
            bpy.data.objects.remove(cam)
    else:
        frame_camera(sc, a.az, a.el, size)
        sc.render.filepath = a.out
        bpy.ops.render.render(write_still=True)


main()
