"""Scenes built from code instead of loaded from a file. Spike code.

render.py treats a model named "builtin:<name>" as a call to build_<name>().
Each builder adds its objects to the current scene and returns the meshes to
frame.
"""

import bpy


def _material(name, rgb, metallic=0.0, roughness=0.4):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb, 1)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    mat.diffuse_color = (*rgb, 1)  # what Workbench shows
    return mat


def build_net():
    """geumul's first logo idea: an icosphere drawn as a net. The Wireframe
    modifier turns every edge into a strut, and small spheres sit at the knots."""
    scene = bpy.context.scene
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=1.0)
    net = bpy.context.active_object
    net.name = "net"
    wire = net.modifiers.new("wire", "WIREFRAME")
    wire.thickness = 0.03
    wire.use_even_offset = True
    wire.use_relative_offset = False
    wire.use_replace = True
    net.data.materials.append(_material("net", (0.05, 0.45, 0.55), metallic=0.6, roughness=0.3))

    knot_mat = _material("knot", (0.95, 0.62, 0.15), roughness=0.35)
    knots = []
    for v in net.data.vertices:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.055, location=v.co, segments=16, ring_count=8)
        k = bpy.context.active_object
        k.data.materials.append(knot_mat)
        bpy.ops.object.shade_smooth()
        knots.append(k)

    # A soft key and a rim so the struts read against a transparent background.
    for name, energy, loc in (("key", 600, (3, -3, 4)), ("rim", 400, (-3, 3, 2))):
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy
        data.size = 3
        light = bpy.data.objects.new(name, data)
        light.location = loc
        track = light.constraints.new("TRACK_TO")
        track.target = net
        track.track_axis = "TRACK_NEGATIVE_Z"
        track.up_axis = "UP_Y"
        scene.collection.objects.link(light)
    return [net, *knots]
