# FALLBACK ONLY: generates new seamless ground textures. The originals were copied from PhoneRacer/Game/textures;
# running this overwrites them with generated ones. sprites/tex_<name>.png, 512 x 512.
# Noise is shaped in the frequency domain, which makes it wrap perfectly at the edges.
#   blender -b --factory-startup --python ground_textures.py
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *

N = 512
rng = np.random.default_rng(7)
f = np.fft.fftfreq(N) * N
FR = np.hypot(*np.meshgrid(f, f))


def noise(lo, hi=None, beta=1.0):
    """Tileable noise with features between `lo` and `hi` cycles per tile, scaled to 0..1."""
    spec = np.fft.fft2(rng.standard_normal((N, N)))
    w = np.where(FR >= lo, 1, 0) * (np.where(FR <= hi, 1, 0) if hi else 1) / np.maximum(FR, 1) ** beta
    n = np.real(np.fft.ifft2(spec * w))
    return (n - n.min()) / (n.max() - n.min())


def mix(a, b, t):
    return np.asarray(a)[None, None] * (1 - t[..., None]) + np.asarray(b)[None, None] * t[..., None]


def save(name, rgb):
    rgb = np.clip(rgb, 0, 1)
    img = bpy.data.images.new('tex_' + name, N, N, alpha=False)
    img.colorspace_settings.name = 'sRGB'
    px = np.ones((N, N, 4), np.float32); px[..., :3] = rgb
    img.pixels.foreach_set(px.ravel())
    img.filepath_raw = os.path.join(SPR, f'tex_{name}.png'); img.file_format = 'PNG'
    img.save()
    print('TEX', name, rgb.mean(axis=(0, 1)).round(3))


# asphalt: grey with fine grain, pale stones and soft stains
grain = noise(60, beta=0.2); blot = noise(2, 10, 1.2); stones = noise(90, beta=0) > 0.80
a = 0.20 + 0.07 * (grain - .5) + 0.05 * (blot - .5) + 0.10 * stones
save('asphalt', np.stack([a, a, a * 1.04], -1))

# grass: two greens by large patches, short-blade speckle, darker dips
patch = noise(2, 12, 1.0); blades = noise(80, beta=0.1); dips = noise(6, 30, 1.0)
g = mix((0.22, 0.48, 0.12), (0.36, 0.60, 0.18), patch) * (0.80 + 0.35 * blades[..., None]) * (0.85 + 0.25 * dips[..., None])
save('grass', g)

# sand: wind ripples (whole cycles across the tile so they wrap) bent by noise, plus grain
yy, xx = np.mgrid[0:N, 0:N] / N
warp = noise(1, 4, 1.0)
rip = 0.5 + 0.5 * np.sin(2 * np.pi * (14 * yy + 2 * xx + 1.2 * warp))
s = mix((0.80, 0.64, 0.40), (0.90, 0.76, 0.52), 0.6 * noise(2, 10, 1.0) + 0.4 * rip) * (0.90 + 0.18 * noise(100, beta=0)[..., None])
save('sand', s)

# snow: bright with soft blue drifts and a few sparkles
drift = noise(2, 16, 1.2); sparkle = noise(120, beta=0) > 0.86
w = mix((0.80, 0.86, 0.94), (0.97, 0.98, 1.0), drift) + 0.05 * sparkle[..., None]
save('snow', w)
