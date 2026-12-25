# Renders every game sprite except the backdrops (see backdrops.py) and writes sprites/manifest.json.
#   blender -b ../tilt_rush_art.blend --factory-startup --python render_sprites.py
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *

COLOURS = dict(red=(.62, .012, .015), blue=(.008, .10, .60), yellow=(.88, .46, .008), green=(.015, .30, .06),
               white=(.80, .82, .85), purple=(.19, .025, .48), silver=(.42, .45, .49), orange=(.85, .17, .01), teal=(.01, .30, .33))
POSES = dict(L2=16, L1=8, C=0, R1=-8, R2=-16)   # degrees, + = nose to the left
STEER = 1.0                                     # extra front wheel angle per degree of body yaw
manifest = {}


def pose(root, deg):
    root.rotation_euler.z = math.radians(deg)
    for o in root.children:
        if o.name.startswith('Wheel_F'):
            o.rotation_euler.z = math.radians(deg * STEER)
    bpy.context.view_layer.update()


def vehicles(scene_name, root_name, paint, jobs, base=(900, 600)):
    """jobs: [(file, colour, pose)]. One shared crop for the group, so poses and colours swap without jitter."""
    sc = scene(scene_name)
    root = bpy.data.objects[root_name]
    shadows = [o for o in tree_of(root) if 'Shadow' in o.name]
    for o in shadows: o.hide_render = True  # the soft shadow is left out when measuring the car
    boxes = []
    for p in {j[2] for j in jobs}:
        pose(root, POSES[p])
        boxes.append(alpha_box(sc, *base))
    for o in shadows: o.hide_render = False
    l, r = min(b[0] for b in boxes), max(b[1] for b in boxes)
    b, t = min(b[2] for b in boxes), max(b[3] for b in boxes)
    b = max(0, b - (t - b) * 0.06)  # room for the shadow under the tyres
    bsdf = next(n for n in bpy.data.materials[paint].node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    for f, c, p in jobs:
        pose(root, POSES[p])
        bsdf.inputs['Base Color'].default_value = (*COLOURS[c], 1)
        w, h = render_cropped(sc, (l, r, b, t), base, 512, os.path.join(SPR, f + '.png'), pad=4)
        manifest[f + '.png'] = dict(width=w, height=h, anchor='bottom-center')
    pose(root, 0)


def scenery(name, width=510, elevation=6):
    """Front view of one scenery object with an orthographic camera, everything else hidden."""
    sc = scene('TiltRush_Scenery')
    root = bpy.data.objects[name]
    keep = set(tree_of(root))
    hidden = [o for o in sc.objects if o.type != 'LIGHT' and o not in keep and not o.hide_render]
    for o in hidden: o.hide_render = True
    cam = bpy.data.objects.get('SpriteCam') or bpy.data.objects.new('SpriteCam', bpy.data.cameras.new('SpriteCam'))
    if cam.name not in sc.collection.objects: sc.collection.objects.link(cam)
    cam.data.type = 'ORTHO'
    pts = [o.matrix_world @ Vector(c) for o in keep if o.type == 'MESH' for c in o.bound_box]
    lo = Vector([min(p[i] for p in pts) for i in range(3)]); hi = Vector([max(p[i] for p in pts) for i in range(3)])
    mid = (lo + hi) / 2
    e = math.radians(elevation)
    cam.rotation_euler = (math.pi / 2 - e, 0, 0)
    cam.location = mid + Vector((0, -50 * math.cos(e), 50 * math.sin(e)))
    cam.data.clip_end = 200
    cam.data.ortho_scale = max(hi.x - lo.x, hi.z - lo.z) * 1.3
    sc.camera = cam
    box = alpha_box(sc, 800, 800)
    l, r, b, t = box
    if t - b > r - l:  # scale the long side to `width`
        width = round(width * (r - l) / (t - b))
    w, h = render_cropped(sc, box, (800, 800), width, os.path.join(SPR, 'scenery_' + name + '.png'), pad=2)
    manifest['scenery_' + name + '.png'] = dict(width=w, height=h, anchor='bottom-center')
    for o in hidden: o.hide_render = False


def ground(name):
    """Straight-down orthographic view of one 4 x 4 texture tile."""
    sc = scene('TiltRush_Ground')
    tile = bpy.data.objects['Tile_' + name]
    pts = [tile.matrix_world @ Vector(c) for c in tile.bound_box]
    cx = sum(p.x for p in pts) / 8; cy = sum(p.y for p in pts) / 8
    cam = bpy.data.objects.get('TileCam') or bpy.data.objects.new('TileCam', bpy.data.cameras.new('TileCam'))
    if cam.name not in sc.collection.objects: sc.collection.objects.link(cam)
    cam.data.type = 'ORTHO'; cam.data.ortho_scale = max(p.x for p in pts) - min(p.x for p in pts)
    cam.location = (cx, cy, 10); cam.rotation_euler = (0, 0, 0)
    sc.camera = cam
    sc.render.film_transparent = False
    sc.render.resolution_x = sc.render.resolution_y = 512
    sc.render.filepath = os.path.join(SPR, 'tex_' + name + '.png')
    bpy.ops.render.render(write_still=True)
    manifest['tex_' + name + '.png'] = dict(width=512, height=512)


only = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
want = lambda k: not only or k in only
if want('cars'):
    vehicles('TiltRush_PlayerCar', 'Coupe', 'CarPaint', [(f'car_{c}_{p}', c, p) for c in ('red', 'blue', 'yellow', 'green', 'white', 'purple') for p in POSES])
if want('traffic'):
    vehicles('TiltRush_Hatch', 'Hatch', 'HatchPaint', [(f'traffic_hatchback_{c}', c, 'C') for c in ('teal', 'orange', 'silver')])
    vehicles('TiltRush_Van', 'Van', 'VanPaint', [(f'traffic_van_{c}', c, 'C') for c in ('white', 'yellow', 'blue')])
if want('scenery'):
    for n in ('tree', 'pine', 'bush', 'rock', 'cactus', 'street_lamp', 'guard_rail', 'road_sign', 'billboard', 'building', 'finish_gantry'):
        scenery(n)
if want('ground'):
    for n in ('asphalt', 'grass', 'sand', 'snow'):
        ground(n)

path = os.path.join(SPR, 'manifest.json')
old = json.load(open(path)) if os.path.exists(path) else {}
old.update(manifest)
json.dump(old, open(path, 'w'), indent=1)
print('RENDERED', len(manifest), 'manifest', len(old))
