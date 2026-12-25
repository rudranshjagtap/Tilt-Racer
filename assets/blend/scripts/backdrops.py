# Builds the parallax backdrops: one scene per theme and layer in ../tilt_rush_backdrops.blend,
# rendered to sprites/bg_<theme>_<far|near>.png (2048 x 512, transparent sky).
# They tile sideways: the terrain repeats every L units and an orthographic camera sees exactly L.
#   blender -b --factory-startup --python backdrops.py [-- valley_far ...]
import sys, os, bmesh
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *

L = 100.0                 # one tile of terrain, in world units (= image width)
NX, NY = 512, 160         # height grid per tile
BLEND = os.path.join(HERE, '..', 'tilt_rush_backdrops.blend')


def lin(hexs):
    c = [int(hexs[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return np.array([x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c])


def noise(rng, ny, lo, hi, beta=1.0, ylen=L):
    """Noise periodic in x (NX samples per tile), features between lo and hi cycles per L units, -1..1."""
    fx = np.fft.fftfreq(NX) * NX; fy = np.fft.fftfreq(ny) * ny * L / ylen
    FR = np.hypot(*np.meshgrid(fx, fy))
    w = ((FR >= lo) & (FR <= hi)) / np.maximum(FR, 1) ** beta
    n = np.real(np.fft.ifft2(np.fft.fft2(rng.standard_normal((ny, NX))) * w))
    return n / np.abs(n).max()


def terrain(name, z, ys, colour):
    """Heightfield mesh, z[ny, NX] over one tile of x plus a margin on both sides for shadows."""
    pad = NX // 5
    xi = np.arange(-NX // 2 - pad, NX // 2 + pad + 1)
    X = xi * L / NX
    zz = z[:, xi % NX]; cc = colour[:, xi % NX]
    # skirt: a steep drop in front of the first row, so the image's bottom edge is always solid
    zz = np.vstack([zz[:1] - 30, zz]); cc = np.vstack([cc[:1], cc]); ys = np.concatenate([[ys[0] - .5], ys])
    nyy, nxx = zz.shape
    verts = np.stack([np.broadcast_to(X, zz.shape), np.broadcast_to(ys[:, None], zz.shape), zz], -1).reshape(-1, 3)
    idx = np.arange(nyy * nxx).reshape(nyy, nxx)
    faces = np.stack([idx[:-1, :-1], idx[:-1, 1:], idx[1:, 1:], idx[1:, :-1]], -1).reshape(-1, 4)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts.tolist(), [], faces.tolist())
    me.shade_smooth()
    col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    rgba = np.ones((len(verts), 4), np.float32); rgba[:, :3] = cc.reshape(-1, 3)
    col.data.foreach_set('color', rgba.ravel())
    return me


def scatter(name, rng, n, hfun, kinds, haze):
    """Trees/shrubs: kinds = [(weight, shape, size, colour)], placed over one tile and copied across the seam."""
    bm = bmesh.new()
    cl = bm.loops.layers.color.new('Col')
    w = np.array([k[0] for k in kinds], float)
    for _ in range(n):
        x, y = rng.uniform(0, L), rng.uniform(*hfun.yrange)
        if not hfun.ok(x, y): continue
        _, shape, size, colour = kinds[rng.choice(len(kinds), p=w / w.sum())]
        s = size * rng.uniform(.7, 1.3)
        c = np.append(haze(colour * rng.uniform(.8, 1.15), y), 1)
        for dx in (-L, 0, L):
            if abs(x + dx) > L / 2 + 15: continue
            base = Vector((x + dx, y, hfun(x, y) - s * .1))
            if shape == 'pine':
                g = bmesh.ops.create_cone(bm, cap_ends=True, segments=7, radius1=s * .45, radius2=0, depth=s * 1.6,
                                          matrix=Matrix.Translation(base + Vector((0, 0, s * .8))))
            elif shape == 'round':
                g = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=s * .55,
                                               matrix=Matrix.Translation(base + Vector((0, 0, s * .6))) @ Matrix.Diagonal((1, 1, .9, 1)))
            else:  # 'bush' / rock lump
                g = bmesh.ops.create_icosphere(bm, subdivisions=1, radius=s * .5,
                                               matrix=Matrix.Translation(base) @ Matrix.Diagonal((1.3, 1, .6, 1)))
            for v in g['verts']:
                for lp in v.link_loops: lp[cl] = c
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    return me


class Height:
    def __init__(self, z, ys): self.z, self.ys, self.yrange = z, ys, (ys[0] + 2, ys[-1] - 2)
    def __call__(self, x, y):
        i = int(round(x / L * NX)) % NX; j = int(np.clip(np.searchsorted(self.ys, y), 0, len(self.ys) - 1))
        return float(self.z[j, i])
    ok = lambda self, x, y: True


def setup_scene(name, sun_dir, sun_col, sun_e, sky_col, tilt, cam_z):
    sc = bpy.data.scenes.get(name) or bpy.data.scenes.new(name)
    for o in list(sc.objects): bpy.data.objects.remove(o, do_unlink=True)
    bpy.context.window.scene = sc
    r = sc.render
    r.engine = 'BLENDER_EEVEE'; r.film_transparent = True; r.resolution_x, r.resolution_y = 2048, 512
    r.image_settings.file_format = 'PNG'; r.image_settings.color_mode = 'RGBA'; r.resolution_percentage = 100
    sc.view_settings.view_transform = 'Khronos PBR Neutral'; sc.eevee.taa_render_samples = 32
    w = sc.world or bpy.data.worlds.new(name); sc.world = w
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs['Color'].default_value = (*sky_col, 1)
    w.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.9
    sun = bpy.data.objects.new(name + '_sun', bpy.data.lights.new(name + '_sun', 'SUN'))
    sun.data.energy = sun_e; sun.data.color = sun_col; sun.data.angle = math.radians(3)
    sun.rotation_euler = Vector(sun_dir).to_track_quat('-Z', 'Y').to_euler()  # pointing along sun_dir
    cam = bpy.data.objects.new(name + '_cam', bpy.data.cameras.new(name + '_cam'))
    cam.data.type = 'ORTHO'; cam.data.ortho_scale = L; cam.data.clip_end = 1000
    t = math.radians(tilt)
    cam.rotation_euler = (math.pi / 2 - t, 0, 0)
    up = Vector((0, math.sin(t), math.cos(t))); fwd = Vector((0, math.cos(t), -math.sin(t)))
    cam.location = up * (cam_z + L / 8) - fwd * 300  # the image's bottom edge sits at height cam_z on the up axis
    for o in (sun, cam): sc.collection.objects.link(o)
    sc.camera = cam
    return sc


def material():
    m = bpy.data.materials.get('BackdropVC') or bpy.data.materials.new('BackdropVC')
    m.use_nodes = True
    nt = m.node_tree
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    a = nt.nodes.get('VC') or nt.nodes.new('ShaderNodeAttribute'); a.name = 'VC'; a.attribute_name = 'Col'
    nt.links.new(a.outputs['Color'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = .95
    return m


def add(sc, name, me):
    o = bpy.data.objects.new(name, me); o.data.materials.append(material()); sc.collection.objects.link(o)


THEMES = {
    'valley': dict(fog='#bfe3ff', sky='#9cc8f0', sun=(1, .97, .9), sun_dir=(.5, .7, -.55), seed=1,
                   rock='#566070', peak='#f4f7fb', ground='#5fa83a', ground2='#3c8a2e', trees=[(3, 'pine', 1.5, '#2f6e3f'), (4, 'round', 1.5, '#5aa83e')], snowline=.45),
    'snow':   dict(fog='#e9f2f9', sky='#b7cbe0', sun=(1, .98, .95), sun_dir=(.45, .75, -.5), seed=2,
                   rock='#a9b6c6', peak='#ffffff', ground='#eef3f8', ground2='#d4dfeb', trees=[(1, 'pine', 1.6, '#2c5a44')], snowline=0.05),
    'desert': dict(fog='#ffe1a8', sky='#f6c58c', sun=(1, .9, .75), sun_dir=(.55, .6, -.55), seed=3,
                   rock='#c0643a', peak='#d98a55', ground='#e8c07a', ground2='#d6a560', trees=[(2, 'bush', 1.2, '#7c8a42'), (1, 'bush', 1.0, '#9a7a5a')], snowline=None),
    'dusk':   dict(fog='#c2457a', sky='#7a3a7a', sun=(1, .55, .6), sun_dir=(-.55, .55, -.35), seed=4,
                   rock='#5a3062', peak='#d77aa8', ground='#4a3a5a', ground2='#2e2440', trees=[(3, 'pine', 1.5, '#2a1f3a'), (1, 'round', 1.5, '#3a2a4a')], snowline=.6),
}


def ridge_line(rng, n_peaks):
    """Periodic skyline 0..1: a few big peaks with smaller shoulders."""
    x = np.arange(NX) / NX * 2 * np.pi
    h = sum(rng.uniform(.4, 1) / k ** 1.3 * np.cos(k * x + rng.uniform(0, 2 * np.pi)) for k in range(1, 4 * n_peaks))
    h = (h - h.min()) / np.ptp(h)
    return h ** 1.5


def far(theme, t):
    rng = np.random.default_rng(t['seed'])
    ys = np.linspace(30, 130, NY)
    d = np.clip(1 - np.abs(ys - 80) / 50, 0, 1)[:, None] ** .7  # mountain range runs along y = 80
    detail = noise(rng, NY, 10, 60, 1.0, 100); fine = noise(rng, NY, 60, 250, .7, 100)
    if theme == 'desert':  # mesas: flat tops and steep stepped cliffs
        h = ridge_line(rng, 5) ** .6 * d + detail * .08
        h = np.floor(h * 4) / 4 + np.clip((h * 4 - np.floor(h * 4) - .8) * 5, 0, 1) / 4
        z = h * 13 + fine * .15 - 3
    else:
        z = (ridge_line(rng, 6)[None] * .8 + .2) * d * 17 * (1 + detail * .25) + fine * .4 - 3
    zn = np.clip((z + 3) / 17, 0, 1)
    gy, gx = np.gradient(z, ys, np.arange(NX) * L / NX); steep = np.clip(np.hypot(gx, gy) / 2.5, 0, 1)
    c = lin(t['rock'])[None, None] * (0.85 + .3 * (fine[..., None] * .5 + .5))
    if t['snowline'] is not None:
        snow = np.clip((zn - t['snowline'] + .1 * detail) * 6, 0, 1) * (1 - steep * .5)
        c = c * (1 - snow[..., None]) + lin(t['peak'])[None, None] * snow[..., None]
    else:  # sandstone bands
        band = .5 + .5 * np.sin(z * 3 + fine * 2)
        c = c * (1 - .35 * band[..., None]) + lin(t['peak'])[None, None] * (.35 * band[..., None])
    c = c * (1 - .22) + lin(t['fog'])[None, None] * .22  # far away: hazy
    return terrain('far', z, ys, c)


def near(theme, t):
    rng = np.random.default_rng(t['seed'] + 10)
    ys = np.linspace(0, 60, NY)
    big = noise(rng, NY, 2, 7, 1.0, 60); mid = noise(rng, NY, 7, 30, 1.2, 60); fine = noise(rng, NY, 30, 160, .6, 60)
    depth = (ys / 60)[:, None]
    amp = 3.5 if theme != 'desert' else 2.5
    z = (big * .8 + mid * .35) * amp * (0.4 + depth) + fine * .25 + depth * 3
    if theme == 'desert':
        z += (1 - np.abs(noise(rng, NY, 4, 14, 1.0, 60))) ** 3 * 2.5  # dune crests
    shade = (mid * .5 + .5)[..., None]
    c = lin(t['ground'])[None, None] * (1 - shade) + lin(t['ground2'])[None, None] * shade
    c *= (0.9 + .2 * (fine[..., None] * .5 + .5))
    haze = lambda col, y: col * (1 - .15 * y / 60) + lin(t['fog']) * .15 * y / 60
    c = c * (1 - .25 * depth[..., None]) + lin(t['fog'])[None, None] * .15 * depth[..., None]
    me = terrain('near', z, ys, c)
    kinds = [(w, s, size, lin(col)) for w, s, size, col in t['trees']]
    trees = scatter('near_trees', rng, 450 if theme != 'desert' else 250, Height(z, ys), kinds, haze)
    return me, trees


def build(theme, layer):
    t = THEMES[theme]
    name = f'{theme}_{layer}'
    sun_e = 3.5 if theme != 'dusk' else 2.5
    if layer == 'far':
        sc = setup_scene(name, t['sun_dir'], t['sun'], sun_e, lin(t['sky']), 4, -2)
        add(sc, 'far_terrain', far(theme, t))
    else:
        sc = setup_scene(name, t['sun_dir'], t['sun'], sun_e, lin(t['sky']), 9, -1)
        ground, trees = near(theme, t)
        add(sc, 'near_terrain', ground); add(sc, 'near_trees', trees)
    sc.render.filepath = os.path.join(SPR, f'bg_{name}.png')
    bpy.ops.render.render(write_still=True)
    print('BG', name)


from mathutils import Matrix
if os.path.exists(BLEND): bpy.ops.wm.open_mainfile(filepath=BLEND)
only = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
for theme in THEMES:
    for layer in ('far', 'near'):
        if not only or f'{theme}_{layer}' in only:
            build(theme, layer)
for s in list(bpy.data.scenes):
    if s.name == 'Scene' and len(bpy.data.scenes) > 1: bpy.data.scenes.remove(s)
bpy.ops.outliner.orphans_purge(do_recursive=True)
bpy.ops.wm.save_as_mainfile(filepath=BLEND)
path = os.path.join(SPR, 'manifest.json')
m = json.load(open(path)) if os.path.exists(path) else {}
for theme in THEMES:
    for layer in ('far', 'near'): m[f'bg_{theme}_{layer}.png'] = dict(width=2048, height=512)
json.dump(m, open(path, 'w'), indent=1)
