# Builds robot-arm.glb (Idle, Wave, Pick) and the mock bouncing ball (Bounce, Squash, Roll):
#   blender -b --factory-startup -P assets/robot-arm/build.py -- <out dir>
# Each clip is an NLA track; the exporter writes one glTF animation per track.
import bpy, math, sys
from mathutils import Vector
OUT = sys.argv[sys.argv.index("--") + 1]
R = math.radians

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = 24

def mat(name, rgb, rough=0.5, metal=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1); b.inputs["Roughness"].default_value = rough; b.inputs["Metallic"].default_value = metal
    return m

def give(o, m):
    o.data.materials.append(m)
    for p in o.data.polygons: p.use_smooth = False
    return o

def clip(ad, name):
    act = ad.action; act.name = name
    tr = ad.nla_tracks.new(); tr.name = name
    s = tr.strips.new(name, int(act.frame_range[0]), act)
    ad.action = None
    return s

def export(path):
    # the rest pose is whatever the scene shows now: mute the clips and clear the pose first
    for o in bpy.data.objects:
        if o.animation_data:
            for tr in o.animation_data.nla_tracks: tr.mute = True
        if o.pose:
            for b in o.pose.bones: b.location = (0, 0, 0); b.rotation_euler = (0, 0, 0)
    bpy.context.scene.frame_set(1)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_animation_mode="NLA_TRACKS", export_yup=True)

# ---------- robot arm ----------
reset()
orange = mat("arm paint", (0.93, 0.45, 0.12), rough=0.45)
steel = mat("steel", (0.55, 0.57, 0.6), rough=0.35, metal=0.9)
base_m = mat("base", (0.36, 0.38, 0.42), rough=0.7)
rubber = mat("grip", (0.2, 0.21, 0.23), rough=0.9)

bpy.ops.object.armature_add(location=(0, 0, 0)); arm = bpy.context.object; arm.name = "rig"
bpy.ops.object.mode_set(mode="EDIT")
eb = arm.data.edit_bones; eb.remove(eb[0])
def bone(n, h, t, parent=None):
    b = eb.new(n); b.head, b.tail = Vector(h), Vector(t); b.roll = 0
    if parent: b.parent = eb[parent]; b.use_connect = False
bone("turret", (0, 0, 0.08), (0, 0, 0.2))
bone("shoulder", (0, 0, 0.2), (0, 0, 0.62), "turret")
bone("elbow", (0, 0, 0.62), (0, 0.42, 0.62), "shoulder")
bone("wrist", (0, 0.42, 0.62), (0, 0.5, 0.62), "elbow")
bone("finger_l", (-0.035, 0.5, 0.62), (-0.035, 0.58, 0.62), "wrist")
bone("finger_r", (0.035, 0.5, 0.62), (0.035, 0.58, 0.62), "wrist")
bpy.ops.object.mode_set(mode="OBJECT")

def part(kind, loc, scale, m, b, **kw):
    if kind == "cyl": bpy.ops.mesh.primitive_cylinder_add(location=loc, vertices=kw.get("v", 24), radius=1, depth=1)
    elif kind == "box": bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    else: bpy.ops.mesh.primitive_uv_sphere_add(location=loc, radius=1, segments=20, ring_count=12)
    o = bpy.context.object; o.scale = scale
    if "rot" in kw: o.rotation_euler = kw["rot"]
    give(o, m); bpy.context.view_layer.update()
    w = o.matrix_world.copy(); o.parent = arm; o.parent_type = "BONE"; o.parent_bone = b; o.matrix_world = w
    return o

part("cyl", (0, 0, 0.04), (0.16, 0.16, 0.08), base_m, "turret", v=32)
part("cyl", (0, 0, 0.14), (0.09, 0.09, 0.12), orange, "turret")
part("sph", (0, 0, 0.21), (0.075, 0.075, 0.075), steel, "shoulder")
part("box", (0, 0, 0.41), (0.08, 0.08, 0.38), orange, "shoulder")
part("cyl", (0, 0, 0.62), (0.06, 0.06, 0.11), steel, "elbow", rot=(0, R(90), 0))
part("box", (0, 0.21, 0.62), (0.06, 0.38, 0.06), orange, "elbow")
part("cyl", (0, 0.45, 0.62), (0.045, 0.045, 0.06), steel, "wrist", rot=(R(90), 0, 0))
part("box", (0, 0.49, 0.62), (0.13, 0.02, 0.05), steel, "wrist")
part("box", (-0.035, 0.54, 0.62), (0.015, 0.08, 0.04), rubber, "finger_l")
part("box", (0.035, 0.54, 0.62), (0.015, 0.08, 0.04), rubber, "finger_r")

pb = arm.pose.bones
for b in pb: b.rotation_mode = "XYZ"
arm.animation_data_create(); ad = arm.animation_data
def key(f, **poses):
    for n, (rot, loc) in poses.items():
        b = pb[n]
        if rot is not None: b.rotation_euler = [R(a) for a in rot]; b.keyframe_insert("rotation_euler", frame=f)
        if loc is not None: b.location = loc; b.keyframe_insert("location", frame=f)
def rest():
    for b in pb: b.rotation_euler = (0, 0, 0); b.location = (0, 0, 0)
FING = lambda o: {"finger_l": (None, (o, 0, 0)), "finger_r": (None, (-o, 0, 0))}

# Idle: a slow sway, 4 s
rest()
for f, a, s in [(1, -8, -3), (49, 8, 3), (97, -8, -3)]:
    key(f, turret=((0, a, 0), None), shoulder=((s, 0, 0), None), elbow=((-s, 0, 0), None))
clip(ad, "Idle")
# Wave: up, and the forearm waves three times, 2 s
rest()
key(1, shoulder=((0, 0, 0), None), elbow=((0, 0, 0), None))
key(9, shoulder=((-15, 0, 0), None), elbow=((40, 0, 0), None))
for i, f in enumerate([17, 25, 33, 41]):
    key(f, elbow=((15 if i % 2 == 0 else 55, 0, 0), None), wrist=((0, 0 if i % 2 else 0, 0), None))
key(49, shoulder=((0, 0, 0), None), elbow=((0, 0, 0), None))
clip(ad, "Wave")
# Pick: turn, reach down, grip, lift, turn back, release, 4 s
rest()
seq = [  # frame, turret, shoulder, elbow, fingers open
    (1, 0, 0, 0, 0.0), (17, 60, 0, 0, 0.0), (33, 60, 35, -55, 0.0), (41, 60, 35, -55, 0.0),
    (49, 60, 35, -55, -0.022), (65, 60, 0, 0, -0.022), (81, -30, 0, 0, -0.022), (89, -30, 20, -30, -0.022),
    (97, -30, 20, -30, 0.0), (113, 0, 0, 0, 0.0)]
for f, t, s, e, g in seq:
    key(f, turret=((0, t, 0), None), shoulder=((s, 0, 0), None), elbow=((e, 0, 0), None), **FING(g))
clip(ad, "Pick")
export(f"{OUT}/robot-arm.glb")

# ---------- bouncing ball ----------
reset()
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.12, location=(0, 0, 0.12), segments=32, ring_count=16)
ball = bpy.context.object; ball.name = "ball"; give(ball, mat("rubber", (0.2, 0.55, 0.85), rough=0.4))
for p in ball.data.polygons: p.use_smooth = True
# pivot at the bottom, so squash keeps it on the floor
bpy.context.scene.cursor.location = (0, 0, 0); bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
ball.animation_data_create(); bd = ball.animation_data
def bk(f, z, sx, sz, x=0.0):
    ball.location = (x, 0, z); ball.scale = (sx, sx, sz)
    ball.keyframe_insert("location", frame=f); ball.keyframe_insert("scale", frame=f)
for f, z, sx, sz in [(1, 0.6, 0.92, 1.12), (13, 0.0, 1.0, 1.0), (16, 0.0, 1.3, 0.62), (19, 0.0, 1.0, 1.0), (31, 0.6, 0.92, 1.12)]: bk(f, z, sx, sz)
clip(bd, "Bounce")
for f, sx, sz in [(1, 1, 1), (9, 1.35, 0.6), (17, 0.85, 1.25), (25, 1, 1)]: bk(f, 0, sx, sz)
clip(bd, "Squash")
for f, x in [(1, -0.3), (49, 0.3)]:
    ball.location = (x, 0, 0); ball.rotation_euler = (0, R((x + 0.3) / 0.12 * 57.3), 0); ball.scale = (1, 1, 1)
    ball.keyframe_insert("location", frame=f); ball.keyframe_insert("rotation_euler", frame=f)
clip(bd, "Roll")
ball.location = (0, 0, 0); ball.rotation_euler = (0, 0, 0); ball.scale = (1, 1, 1)
export(f"{OUT}/ball.glb")
print("ok")
