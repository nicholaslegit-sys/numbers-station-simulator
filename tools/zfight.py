# Finds surfaces that lie on the same plane, face the same way and overlap: they flicker on screen.
# Blender -b --factory-startup -P tools/zfight.py
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy, numpy as np, room
from collections import defaultdict
room.build()
planes = defaultdict(list); dg = bpy.context.evaluated_depsgraph_get()
for o in bpy.context.scene.objects:
    if o.type != 'MESH' or o.hide_render: continue
    me = o.evaluated_get(dg).to_mesh(); M = o.matrix_world; R = M.to_3x3()
    for f in me.polygons:
        n = (R @ f.normal).normalized(); a = max(range(3), key=lambda i: abs(n[i]))
        if abs(n[a]) < .9995 or f.area < 2e-5: continue
        P = np.array([M @ me.vertices[v].co for v in f.vertices]); q = [i for i in range(3) if i != a]
        planes[(a, n[a] > 0)].append((P[:, a].mean(), o.name, P[:, q]))
def inside(pt, poly):
    x, y = pt; c = False; j = len(poly) - 1
    for i in range(len(poly)):
        (xi, yi), (xj, yj) = poly[i], poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi: c = not c
        j = i
    return c
hits = defaultdict(float)
for (a, s), fs in planes.items():
    fs.sort(key=lambda f: f[0])
    for i, (d, n, P) in enumerate(fs):
        lo, hi = P.min(0), P.max(0)
        for d2, n2, P2 in fs[i + 1:]:
            if d2 - d > 1e-4: break
            if n2 == n: continue
            l, h = np.maximum(lo, P2.min(0)), np.minimum(hi, P2.max(0))
            if (h - l).min() < 1e-3: continue
            g = [l + (h - l) * np.array([(u + .5) / 8, (v + .5) / 8]) for u in range(8) for v in range(8)]
            k = sum(inside(p, P) and inside(p, P2) for p in g) / 64 * float(np.prod(h - l))
            if k > 2e-5: hits[tuple(sorted((n, n2))) + ('xyz'[a], round(float(d), 4))] += k
for k, v in sorted(hits.items(), key=lambda t: -t[1]): print('ZFIGHT', *k, f'{v * 1e4:.1f} cm2')
print('ZFIGHT total', len(hits))
