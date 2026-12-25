# Renders the player's car at damage stage 1 (dented and scratched) and 2 (wrecked) as car_<colour>_<pose>_d1 / _d2.
#   blender -b ../tilt_rush_art.blend --factory-startup --python damage_sprites.py -- [colour ...]
# The crop is measured on the undamaged car, so the images line up with the normal car sprites.
import sys, os, random
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from mathutils import noise

COLOURS = dict(red=(.62, .012, .015), blue=(.008, .10, .60), yellow=(.88, .46, .008), green=(.015, .30, .06),
               white=(.80, .82, .85), purple=(.19, .025, .48))
POSES = dict(L2=16, L1=8, C=0, R1=-8, R2=-16)
BASE = (900, 600)

# (centre, radius, push) in car space: x = right, y = forwards, z = up; metres
DENTS = {
    1: [((.78, -2.05, .62), .34, (-.07, .13, .01)), ((-.95, -1.2, .62), .30, (.09, 0, 0)), ((-.45, -1.92, .92), .20, (0, .03, -.04)), ((.95, .1, .6), .3, (-.07, 0, 0))],
    2: [((.80, -2.05, .62), .48, (-.13, .30, .05)), ((-.72, -2.1, .55), .40, (.08, .22, -.05)), ((-.95, -1.1, .62), .42, (.15, 0, .02)), ((.97, -.6, .6), .42, (-.14, 0, 0)),
        ((-.4, -1.88, .94), .30, (.02, .05, -.10)), ((.45, -1.55, .98), .32, (0, 0, .07)), ((.35, -.2, 1.3), .45, (0, 0, -.09))],
}
CRUMPLE = {1: .006, 2: .022}


def dent(p, stage):
    out = p.copy()
    near = 0
    for c, r, push in DENTS[stage]:
        d = (p - Vector(c)).length / r
        if d < 2:
            k = math.exp(-2.5 * d * d)
            out += Vector(push) * k
            near = max(near, k)
    # creased metal, strongest around the dents
    return out + noise.noise_vector(p * 6) * CRUMPLE[stage] * (.25 + near)


def bake(root, stage):
    """Applies the modifiers of every body part and pushes the vertices in."""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    inv = root.matrix_world.inverted()
    parts = [o for o in tree_of(root) if o.type == 'MESH' and not o.name.startswith('Wheel') and 'Shadow' not in o.name]
    made = [(o, bpy.data.meshes.new_from_object(o.evaluated_get(dg), depsgraph=dg)) for o in parts]
    for o, me in made:
        m = inv @ o.matrix_world
        back = m.inverted()
        for v in me.vertices:
            v.co = back @ dent(m @ v.co, stage)
        o.modifiers.clear()
        o.data = me


def swing(o, root, pivot, axis, deg, move=(0, 0, 0)):
    """Turns a part around a point in car space, for pieces hanging loose."""
    from mathutils import Matrix
    r = root.matrix_world
    p = Vector(pivot)
    m = Matrix.Translation(p + Vector(move)) @ Matrix.Rotation(math.radians(deg), 4, axis) @ Matrix.Translation(-p)
    o.matrix_world = r @ m @ r.inverted() @ o.matrix_world


def scratches(mat, stage):
    """Bare metal and dirt showing through the paint."""
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    N = nt.nodes.new; L = nt.links.new
    co = N('ShaderNodeTexCoord')
    co.object = bpy.data.objects['Coupe']
    def mask(scale, stretch, lo, hi, detail=6):
        mp = N('ShaderNodeMapping'); mp.inputs['Scale'].default_value = stretch
        nz = N('ShaderNodeTexNoise'); nz.inputs['Scale'].default_value = scale; nz.inputs['Detail'].default_value = detail
        rp = N('ShaderNodeMapRange'); rp.inputs['From Min'].default_value = lo; rp.inputs['From Max'].default_value = hi
        L(co.outputs['Object'], mp.inputs['Vector']); L(mp.outputs[0], nz.inputs['Vector']); L(nz.outputs[0], rp.inputs['Value'])
        return rp.outputs[0]
    def mix(fac, a, b):
        m = N('ShaderNodeMix'); m.data_type = 'RGBA'
        L(fac, m.inputs[0]); L(a, m.inputs[6]); m.inputs[7].default_value = b
        return m.outputs[2]
    paint = N('ShaderNodeRGB'); paint.name = 'DamagePaint'
    hard = stage == 2
    c = mix(mask(2.2, (1, 1, 1), .52 if hard else .60, .70 if hard else .85), paint.outputs[0], (.035, .028, .022, 1))  # dirt
    c = mix(mask(7, (.6, .6, 7), .60 if hard else .655, .63 if hard else .68, 3), c, (.42, .42, .43, 1))                # long scrapes
    if hard:
        c = mix(mask(3.1, (1, 1, 1), .62, .65), c, (.10, .035, .015, 1))                                                 # torn, rusty patches
    L(c, bsdf.inputs['Base Color'])
    return paint


def cracks(mat, stage):
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    N = nt.nodes.new; L = nt.links.new
    co = N('ShaderNodeTexCoord'); co.object = bpy.data.objects['Coupe']
    vo = N('ShaderNodeTexVoronoi'); vo.feature = 'DISTANCE_TO_EDGE'; vo.inputs['Scale'].default_value = 6 if stage == 1 else 13
    line = N('ShaderNodeMapRange'); line.inputs['From Min'].default_value = .012 if stage == 1 else .004; line.inputs['From Max'].default_value = .03 if stage == 1 else .022
    line.inputs['To Min'].default_value = 1; line.inputs['To Max'].default_value = 0
    # cracks spread from one spot on the rear window
    dist = N('ShaderNodeVectorMath'); dist.operation = 'DISTANCE'; dist.inputs[1].default_value = (.35, -1.0, 1.15)
    reach = N('ShaderNodeMapRange'); reach.inputs['From Min'].default_value = .30 if stage == 1 else .7; reach.inputs['From Max'].default_value = .36 if stage == 1 else 1.3
    reach.inputs['To Min'].default_value = 1; reach.inputs['To Max'].default_value = 0
    both = N('ShaderNodeMath'); both.operation = 'MULTIPLY'
    m = N('ShaderNodeMix'); m.data_type = 'RGBA'
    old = bsdf.inputs['Base Color'].default_value[:]
    m.inputs[6].default_value = old; m.inputs[7].default_value = (.75, .82, .88, 1)
    L(co.outputs['Object'], vo.inputs['Vector']); L(vo.outputs['Distance'], line.inputs['Value'])
    L(co.outputs['Object'], dist.inputs[0]); L(dist.outputs['Value'], reach.inputs['Value'])
    L(line.outputs[0], both.inputs[0]); L(reach.outputs[0], both.inputs[1]); L(both.outputs[0], m.inputs[0]); L(m.outputs[2], bsdf.inputs['Base Color'])


def wreck(root, stage):
    ob = bpy.data.objects
    bake(root, stage)
    dark = bpy.data.materials.new('DeadLight'); dark.use_nodes = True
    dark.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.03, .004, .004, 1)
    # right tail light broken; stage 2 loses the light bar as well
    for o in tree_of(root):
        if o.name.startswith('TailBlade') and (o.matrix_world @ Vector(o.bound_box[0])).x > 0 or (stage == 2 and o.name == 'LightBar'):
            o.data.materials.clear(); o.data.materials.append(dark)
    if stage == 1:
        swing(ob['Plate'], root, (-.25, -2.1, .5), 'Y', 5)
        return
    swing(ob['Plate'], root, (-.25, -2.1, .5), 'Y', 17, (0, -.02, 0))
    swing(ob['Spoiler'], root, (-.8, -1.95, 1.0), 'Y', 9, (0, 0, -.01))          # hanging off its left mount
    for n in ('LowerBumper', 'DiffuserTray', 'Valance'): swing(ob[n], root, (.7, -1.95, .4), 'Y', 6)
    for n in ('Fin.001', 'Fin.004', 'Fin.005', 'Mirror', 'MirrorArm', 'MirrorGlass', 'Exhaust.001', 'ExhaustHole.001', 'Antenna'): ob[n].hide_render = True


def main():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    stages = [s for s in (1, 2) if not any(a.startswith('stage') for a in args) or f'stage{s}' in args]
    colours = [c for c in COLOURS if c in args] or list(COLOURS)
    poses = [p for p in POSES if p in args] or list(POSES)
    engine = 'CYCLES' if 'cycles' in args else 'BLENDER_EEVEE'
    source = bpy.data.filepath
    manifest = {}
    for stage in stages:
        bpy.ops.wm.open_mainfile(filepath=source, load_ui=False)
        sc = scene('TiltRush_PlayerCar')
        root = bpy.data.objects['Coupe']
        if engine == 'CYCLES':  # works without a graphics card
            sc.render.engine = 'CYCLES'; sc.cycles.samples = 1
        def pose(deg):
            root.rotation_euler.z = math.radians(deg)
            for o in root.children:
                if o.name.startswith('Wheel_F'): o.rotation_euler.z = math.radians(deg)
            bpy.context.view_layer.update()
        shadows = [o for o in tree_of(root) if 'Shadow' in o.name]
        for o in shadows: o.hide_render = True
        boxes = []
        for d in POSES.values():
            pose(d); boxes.append(alpha_box(sc, *BASE))
        for o in shadows: o.hide_render = False
        l, r = min(b[0] for b in boxes), max(b[1] for b in boxes)
        b, t = min(b[2] for b in boxes), max(b[3] for b in boxes)
        b = max(0, b - (t - b) * .06)
        pose(0)
        if 'clean' not in args:
            wreck(root, stage)
            paint = scratches(bpy.data.materials['CarPaint'], stage)
            cracks(bpy.data.materials['Glass'], stage)
        if engine == 'CYCLES': sc.cycles.samples = 48; sc.cycles.use_denoising = True
        for p in poses:
            pose(POSES[p])
            for c in colours:
                if 'clean' in args: next(n for n in bpy.data.materials['CarPaint'].node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value = (*COLOURS[c], 1)
                else: paint.outputs[0].default_value = (*COLOURS[c], 1)
                f = f'car_{c}_{p}_d{stage}.png'
                w, h = render_cropped(sc, (l, r, b, t), BASE, 512, os.path.join(SPR, f), pad=4)
                manifest[f] = dict(width=w, height=h, anchor='bottom-center')
    path = os.path.join(SPR, 'manifest.json')
    old = json.load(open(path)) if os.path.exists(path) else {}
    old.update(manifest)
    json.dump(old, open(path, 'w'), indent=1)
    print('RENDERED', len(manifest))


main()
