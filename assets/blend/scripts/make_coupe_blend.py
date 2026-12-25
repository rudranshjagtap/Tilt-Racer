# Makes coupe.blend: only the player's coupe (red), its studio lights and camera, from tilt_rush_art.blend.
#   blender -b --factory-startup --python make_coupe_blend.py -- ../tilt_rush_art.blend ../coupe.blend
import bpy, sys
from mathutils import Vector
src, dst = sys.argv[-2:]
old = bpy.context.window.scene
with bpy.data.libraries.load(src, link=False) as (a, b): b.scenes = ['TiltRush_PlayerCar']
sc = b.scenes[0]
bpy.context.window.scene = sc
bpy.data.scenes.remove(old)
sc.name = 'Coupe'
root = bpy.data.objects['Coupe']
def coll(n, obs):
    c = bpy.data.collections.new(n); sc.collection.children.link(c)
    for o in obs:
        for u in list(o.users_collection): u.objects.unlink(o)
        c.objects.link(o)
car = [root, *root.children_recursive]
coll('Coupe', car); coll('Studio', [o for o in list(sc.objects) if o not in car])
for m in bpy.data.materials:
    if 'paint' in m.name.lower():
        next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value = (.62, .012, .015, 1)  # game red
        print('PAINT', m.name)
bpy.ops.object.select_all(action='DESELECT'); bpy.context.view_layer.objects.active = root
for s in bpy.data.screens:
    for ar in s.areas:
        if ar.type == 'VIEW_3D':
            v = ar.spaces.active; v.shading.type = 'MATERIAL'
            r = v.region_3d; r.view_perspective = 'PERSP'; r.view_location = (0, 0, .6); r.view_distance = 7
            r.view_rotation = Vector((2.2, -3.6, 1.6)).to_track_quat('Z', 'Y')
bpy.ops.outliner.orphans_purge(do_recursive=True)
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=dst)
