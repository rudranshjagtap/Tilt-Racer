# Shared helpers for the Tilt Rush art scripts. Blender runs them in the background:
#   blender -b ../tilt_rush_art.blend --factory-startup --python render_sprites.py
import bpy, os, json, math, tempfile
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.dirname(os.path.dirname(HERE))
SPR = os.path.join(ASSETS, 'sprites')
os.makedirs(SPR, exist_ok=True)
TMP = os.path.join(tempfile.gettempdir(), 'tilt_rush_probe.png')


def scene(name):
    sc = bpy.data.scenes[name]
    bpy.context.window.scene = sc
    r = sc.render
    r.engine = 'BLENDER_EEVEE'
    r.film_transparent = True
    r.image_settings.file_format = 'PNG'
    r.image_settings.color_mode = 'RGBA'
    r.resolution_percentage = 100
    r.use_border = r.use_crop_to_border = False
    sc.eevee.taa_render_samples = 32
    sc.view_settings.view_transform = 'Khronos PBR Neutral'
    return sc


def alpha_box(sc, w, h):
    """Render at w x h and return the opaque area as fractions (left, right, bottom, top), y measured from the bottom."""
    r = sc.render
    r.resolution_x, r.resolution_y = w, h
    r.use_border = False
    r.filepath = TMP
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(TMP)
    px = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    a = px.reshape(h, w, 4)[..., 3] > 0.02  # row 0 = bottom
    ys, xs = np.nonzero(a)
    assert len(xs), 'nothing rendered'
    return xs.min() / w, (xs.max() + 1) / w, ys.min() / h, (ys.max() + 1) / h


def render_cropped(sc, box, base, width, path, pad=6):
    """Render the area `box` (from alpha_box at resolution `base`) so it comes out `width` px wide plus padding."""
    l, rgt, b, t = box
    k = (width - 2 * pad) / ((rgt - l) * base[0])
    W, H = round(base[0] * k), round(base[1] * k)
    p = pad / W, pad / H
    r = sc.render
    r.resolution_x, r.resolution_y = W, H
    r.use_border = r.use_crop_to_border = True
    r.border_min_x, r.border_max_x = max(0, l - p[0]), min(1, rgt + p[0])
    r.border_min_y, r.border_max_y = max(0, b - p[1]), min(1, t + p[1])
    r.filepath = path
    bpy.ops.render.render(write_still=True)
    return round(W * (r.border_max_x - r.border_min_x)), round(H * (r.border_max_y - r.border_min_y))


def tree_of(root):
    return [root, *root.children_recursive]
