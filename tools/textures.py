"""Surface textures, made from filtered noise so they tile and nothing is downloaded.
    Blender -b -P tools/textures.py"""
import bpy, numpy as np, pathlib
OUT = pathlib.Path(__file__).parent.parent / 'assets/tex'; OUT.mkdir(parents=True, exist_ok=True)
N = 1024
def noise(seed, beta=2.0, sx=1.0, sy=1.0, lo=0, n=N):
    """Periodic noise with a 1/f^beta spectrum; sx, sy stretch it along x, y. Unit variance."""
    r = np.random.default_rng(seed); f = np.fft.fft2(r.standard_normal((n, n)))
    kx = np.fft.fftfreq(n)[None, :] * n * sx; ky = np.fft.fftfreq(n)[:, None] * n * sy
    k = np.sqrt(kx**2 + ky**2); k[0, 0] = 1e9
    f = f / np.maximum(k, max(lo, 1e-6)) ** (beta / 2 + 0.5); f[0, 0] = 0
    if lo: f[k < lo] = 0
    a = np.real(np.fft.ifft2(f)); return a / a.std()
def ramp(v, stops):
    v = np.clip(v, 0, 1); xs = [s[0] for s in stops]
    return np.stack([np.interp(v, xs, [int(s[1][i:i+2], 16) / 255 for s in stops]) for i in (0, 2, 4)], -1)
def save(name, rgb, q=86):
    n = rgb.shape[0]; im = bpy.data.images.new(name, n, n, alpha=False)
    px = np.ones((n, n, 4), np.float32); px[..., :3] = np.clip(rgb, 0, 1); im.pixels.foreach_set(px[::-1].ravel())
    im.file_format = 'JPEG'; sc = bpy.context.scene; sc.render.image_settings.quality = q
    im.filepath_raw = str(OUT / f'{name}.jpg'); im.save(quality=q); print(name, (OUT / f'{name}.jpg').stat().st_size // 1024, 'KB')
def normal(name, h, k):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * k; dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * k
    v = np.stack([-dx, dy, np.ones_like(h)], -1); v /= np.linalg.norm(v, axis=-1, keepdims=True); v = v.reshape(N//2, 2, N//2, 2, 3).mean((1, 3)); save(name, v / np.linalg.norm(v, axis=-1, keepdims=True) * .5 + .5, 80)
y, x = np.mgrid[0:N, 0:N] / N

# walnut veneer, grain along x: warped rings, long streaks and open pores
def wood(seed, rings, stops, pores, warp=1.0):
    w = noise(seed, 3, 9, 1) * .13 * warp + noise(seed + 1, 2, 24, 1) * .015
    r = (y + w * .55) * rings; fig = .5 + .5 * np.sin(2 * np.pi * r + 1.4 * np.sin(2 * np.pi * r * .5))
    streak = noise(seed + 2, 1.2, 40, 1.5); fine = noise(seed + 3, .4, 90, 1, lo=60)
    v = .30 + .34 * fig ** 1.6 + .085 * streak + .05 * fine + .07 * noise(seed + 5, 2.4, 1, 1)
    p = np.clip((noise(seed + 4, .1, 22, 1, lo=90) - 1.5) * 1.1, 0, 1)
    return ramp(v, stops) * (1 - pores * p[..., None])
save('walnut', wood(3, 9, [(0, '1f0f07'), (.35, '4a2814'), (.65, '7a4a28'), (1, 'a87445')], .55))
save('oak', wood(21, 5, [(0, '4a3018'), (.4, '7d5630'), (.7, 'a57b4a'), (1, 'c9a36c')], .4, .8))
# floorboards: eight planks, each its own piece of wood, with butt joints
base = wood(41, 6, [(0, '2a1a0e'), (.4, '51351d'), (.7, '6e4b2c'), (1, '8d6540')], .5); f = np.zeros_like(base); h = np.zeros((N, N)); P = 8; s = N // P
rng = np.random.default_rng(5)
for i in range(P):
    o = rng.integers(0, N); pl = np.roll(np.roll(base, o, 1), rng.integers(0, N), 0)[i*s:(i+1)*s] * (.78 + .4 * rng.random()); e = np.minimum(np.arange(s), np.arange(s)[::-1]); hh = np.clip(e / 5, 0, 1)
    row = np.repeat(hh[:, None], N, 1); j = rng.integers(0, N); d = np.abs((np.arange(N) - j + N // 2) % N - N // 2); row = np.minimum(row, np.clip(d / 4, 0, 1)[None, :])
    f[i*s:(i+1)*s] = pl * (.25 + .75 * row[..., None]); h[i*s:(i+1)*s] = row * .6
save('floor', f); normal('floor_n', h + noise(44, 1.2, 40, 1.5) * .03, 5)
# distempered plaster: old roller marks, faint stains, hairline cracks
st = noise(60, 2.8); cr = np.abs(noise(62, 2.2, 1, 1)); line = np.clip(1 - cr / .012, 0, 1) * np.clip(noise(63, 2.6) - .9, 0, 1)
v = .62 + .07 * st + .03 * noise(61, 1.4) - .1 * np.clip(noise(64, 3) - 1, 0, 2); save('plaster', ramp(v, [(0, '8a7c5e'), (.5, 'c2b592'), (1, 'e6dcc0')]) * (1 - .35 * line[..., None])); normal('plaster_n', noise(65, 1.3) * .28 + noise(66, .6, lo=80) * .12 - line, 2.2)
# wrinkle enamel, for the radio's panel
w = noise(70, .2, lo=34); w = np.abs(w) ** .7; normal('wrinkle_n', w, 1.3)
# herringbone tweed
u = 48; X, Y = x * u, y * u * 2; col = np.floor(X) % 2; d = ((Y + np.where(col == 0, X % 1, 1 - X % 1) * 2) % 1); tw = .5 + .5 * np.sin(2 * np.pi * d); fz = noise(80, .5, lo=40)
v = .42 + .26 * (tw - .5) + .1 * fz + .05 * noise(81, 2); save('tweed', ramp(v, [(0, '2b241c'), (.45, '5f513e'), (.75, '86755a'), (1, 'b09c7c')])); normal('tweed_n', tw * .5 + fz * .16, 2.4)
# printed cotton curtain: a sixties leaf, two colours on ochre
c = np.zeros((N, N, 3)) + ramp(np.full((N, N), .5) + .04 * noise(90, 1), [(0, '6d4a1c'), (1, 'b98a3a')]); wv = .5 + .5 * np.sin(2 * np.pi * x * 256) * np.sin(2 * np.pi * y * 256)
for i in range(4):
    for j in range(4):
        cx, cy = (i + .5 * (j % 2)) / 4, (j + .5) / 4; dx = (x - cx + .5) % 1 - .5; dy = (y - cy + .5) % 1 - .5; t = (-.6 if (i + j) % 2 else .6); a = dx * np.cos(t) + dy * np.sin(t); b = -dx * np.sin(t) + dy * np.cos(t)
        leaf = np.abs(a) < .042 * np.sqrt(np.clip(1 - (b / .115) ** 2, 0, 1)); vein = (np.abs(a) < .003) | (np.abs((np.abs(a) * 1.2 - b) % .028) < .0035); c[leaf] = [.36, .16, .08] if (i % 2) else [.20, .24, .17]; c[leaf & vein] = [.70, .52, .24]
save('curtain', c * (.86 + .14 * wv[..., None]))
# rug: worn wool kilim bands
k = np.floor(y * 16); zig = np.abs(((x * 12 + (k % 2) * .5) % 1) - .5) * 2; band = (y * 16) % 1; pal = np.array([[.36, .10, .07], [.55, .40, .22], [.12, .16, .18], [.42, .16, .09]]); r = pal[(k.astype(int) % 4)]; m = zig > band; r = np.where(m[..., None], pal[((k.astype(int) + 1) % 4)], r)
save('rug', r * (.8 + .1 * noise(95, .6, lo=30) + .12 * noise(96, 2.2))[..., None]); normal('weave_n', np.sin(2 * np.pi * x * 128) * np.sin(2 * np.pi * y * 128) * .5 + noise(97, .4, lo=50) * .2, 1.6)
# laid paper and book cloth
save('paper', ramp(.72 + .035 * noise(100, 1.6) + .02 * noise(101, .3, lo=60) + .012 * np.sin(2 * np.pi * y * 128), [(0, 'a89670'), (1, 'f6eed8')]))

# ribbed knitting: columns of V stitches
u = 32; X, Y = x * u, y * u * 1.4; lx = np.abs((X % 1) - .5) * 2; st = .5 + .5 * np.cos(2 * np.pi * (Y - lx * .55)); rib = np.sqrt(np.clip(1 - (lx * .96) ** 2, 0, 1)); hk = rib * .8 + st * .35 * rib + noise(110, .5, lo=60) * .06
save('knit', ramp(.30 + .42 * rib * (.6 + .4 * st) + .05 * noise(111, .5, lo=40) + .04 * noise(112, 2), [(0, '11151a'), (.45, '2f3a45'), (.8, '4c5a66'), (1, '6d7a84')])); normal('knit_n', hk, 4)
save('skin', np.clip(.90 + .05 * noise(120, .8, lo=20)[..., None] * [.8, 1.1, 1.1] + .04 * noise(121, 1.8)[..., None] * [.4, 1.2, 1.1], 0, 1)); normal('skin_n', np.abs(noise(122, .3, lo=45)) * .5 + noise(123, 1.4, lo=6) * .15, 1.2)
