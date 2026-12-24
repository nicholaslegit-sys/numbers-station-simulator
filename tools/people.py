"""The man, his hands and the cat, sculpted as distance fields and skinned to simple bones.
    Blender -b --factory-startup -P tools/people.py [-- --shot dir]
Every bone's rest rotation is the identity, so the browser poses them in plain x right, y forward, z up."""
import sys, pathlib; sys.path.insert(0, str(pathlib.Path(__file__).parent))
from lib import *
import openvdb
V = lambda *a: np.array(a, float)
def nrm(v): v = np.asarray(v, float); return v / np.linalg.norm(v)
# --- distance fields -------------------------------------------------------
def cone(p, a, b, r1, r2):
    a, b = np.asarray(a, float), np.asarray(b, float); ab = b - a; h = np.clip(((p - a) @ ab) / (ab @ ab), 0, 1); return np.linalg.norm(p - a - h[..., None] * ab, axis=-1) - (r1 + (r2 - r1) * h)
def ell(p, c, r, R=None):
    q = p - np.asarray(c, float); q = q @ np.asarray(R) if R is not None else q; r = np.asarray(r, float); k0 = np.linalg.norm(q / r, axis=-1); k1 = np.linalg.norm(q / r ** 2, axis=-1); return k0 * (k0 - 1) / np.maximum(k1, 1e-9)
def smin(a, b, k): h = np.maximum(k - np.abs(a - b), 0) / k; return np.minimum(a, b) - h * h * k * .25
def smax(a, b, k): return -smin(-a, -b, k)
def rot(axis, a): return np.array(Matrix.Rotation(a, 3, axis))
def sculpt(name, f, lo, hi, vox, m, tris, smooth=2):
    lo, hi = np.array(lo, float), np.array(hi, float); n = np.ceil((hi - lo) / vox).astype(int) + 1; ax = [lo[i] + vox * np.arange(n[i]) for i in range(3)]; g = np.stack(np.meshgrid(*ax, indexing='ij'), -1); d = f(g)
    gr = openvdb.FloatGrid(background=1.0); gr.copyFromArray(np.clip(d / vox, -4, 4).astype(np.float32)); pts, tr, qd = gr.convertToPolygons(isovalue=0, adaptivity=0)
    me = D.meshes.new(name); me.from_pydata((lo + pts * vox).tolist(), [], [list(q)[::-1] for q in qd] + [list(t)[::-1] for t in tr]); ob = D.objects.new(name, me); link(ob, 'dyn'); me.materials.append(m)
    for kind, kw in (('SMOOTH', dict(factor=.5, iterations=smooth)), ('DECIMATE', dict(ratio=min(1, tris / max(1, 2 * len(me.polygons)))))):
        mo = ob.modifiers.new(kind, kind); [setattr(mo, k, v) for k, v in kw.items()]
    dg = C.evaluated_depsgraph_get(); e = D.meshes.new_from_object(ob.evaluated_get(dg)); ob.modifiers.clear(); ob.data = e
    bm = bmesh.new(); bm.from_mesh(e); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(e); bm.free(); e.shade_smooth(); print(name, len(e.polygons), 'faces'); return ob
def co(ob): a = np.empty(len(ob.data.vertices) * 3); ob.data.vertices.foreach_get('co', a); return a.reshape(-1, 3)
def paint(ob, rgb):
    a = ob.data.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT'); a.data.foreach_set('color', np.concatenate([np.clip(rgb, 0, 1), np.ones((len(rgb), 1))], 1).ravel().astype(np.float32)); ob.data.color_attributes.active_color = a
def blob(p, c, r): return np.exp(-(np.linalg.norm(p - np.asarray(c, float), axis=-1) / r) ** 2)
def uv_along(ob, a, b, per, scale):
    """Wrap cloth round the line a-b: u runs round it `per` times the texture, v along it."""
    ax = nrm(np.asarray(b) - a); e1 = nrm(np.cross(ax, V(0, 1, .01))); e2 = np.cross(ax, e1); p = co(ob) - a; u = np.arctan2(p @ e2, p @ e1) / (2 * math.pi) * per; v = p @ ax / scale; uv = ob.data.uv_layers.new(name='UVMap').data
    for f in ob.data.polygons:
        u0 = u[f.vertices[0]]
        for li, vi in zip(f.loop_indices, f.vertices): uu = u[vi]; uv[li].uv = (uu - per * round((uu - u0) / per), v[vi])

# --- the skeleton, standing, facing +y, arms a little out ------------------
A40 = math.radians(40); J = {'hips': ((0, 0, .95), None), 'spine': ((0, -.01, 1.08), 'hips'), 'chest': ((0, -.02, 1.24), 'spine'), 'neck': ((0, -.018, 1.465), 'chest'), 'head': ((0, .002, 1.555), 'neck')}
FING = {'index': (.093, .0275, (.043, .026, .021), .0088), 'middle': (.097, .0085, (.047, .029, .022), .0091), 'ring': (.092, -.0105, (.043, .027, .021), .0086), 'pinky': (.083, -.0285, (.034, .021, .019), .0075)}
HAND = {}
for s, S in ((1, 'R'), (-1, 'L')):
    d = V(s * math.sin(A40), 0, -math.cos(A40)); sh = V(s * .185, -.02, 1.415); el = sh + d * .285; wr = el + d * .255; t = V(0, 1, 0); n = V(-s * math.cos(A40), 0, -math.sin(A40))
    J['clav' + S] = ((s * .03, .0, 1.42), 'chest'); J['upper' + S] = (sh, 'clav' + S); J['fore' + S] = (el, 'upper' + S); J['hand' + S] = (wr, 'fore' + S); at = lambda a, b, c: wr + d * a + t * b + n * c; HAND[S] = (wr, d, t, n, {})
    for f, (a, b, L, r) in FING.items():
        p = at(a, b, -.002); sp = nrm(d + t * b * 2.0)
        for i, l in enumerate(L): J[f'{f}{i + 1}{S}'] = (p, f'{f}{i}{S}' if i else 'hand' + S); HAND[S][4][f'{f}{i + 1}'] = (p, p + sp * l, r * (1 - .08 * i), r * (1 - .08 * (i + 1))); p = p + sp * l
    p = at(.018, .026, .010); dr = [nrm(d * .74 + t * .60 + n * .30), nrm(d * .84 + t * .50 + n * .20), nrm(d * .90 + t * .42 + n * .12)]
    for i, (l, r) in enumerate(((.046, .0135), (.034, .0108), (.027, .0098))): J[f'thumb{i + 1}{S}'] = (p, f'thumb{i}{S}' if i else 'hand' + S); HAND[S][4][f'thumb{i + 1}'] = (p, p + dr[i] * l, r, r * (.86 if i < 2 else .8)); p = p + dr[i] * l
    J['thigh' + S] = ((s * .092, 0, .90), 'hips'); J['shin' + S] = ((s * .10, .012, .485), 'thigh' + S); J['foot' + S] = ((s * .102, -.02, .085), 'shin' + S)
P0 = {k: np.array(v[0], float) for k, v in J.items()}

def skin_to(ob, rig, bones, sig=.018, tails=None):
    """Weights fall off with distance from each bone's segment."""
    p = co(ob); D_ = []
    for b in bones:
        a = P0[b]; ch = [P0[k] for k, v in J.items() if v[1] == b and k in bones]; e = (tails or {}).get(b); e = np.asarray(e, float) if e is not None else (np.mean(ch, 0) if ch else a + V(0, 0, -.02)); ab = e - a; h = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-9), 0, 1); D_.append(np.linalg.norm(p - a - h[:, None] * ab, axis=1))
    d = np.stack(D_, 1); w = np.exp(-(d - d.min(1, keepdims=True)) / sig); w[w < .02] = 0
    top = np.argsort(-w, 1)[:, :4]; m = np.zeros_like(w); np.put_along_axis(m, top, 1, 1); w *= m; w /= w.sum(1, keepdims=True)
    for i, b in enumerate(bones):
        g = ob.vertex_groups.new(name=b); nz = np.nonzero(w[:, i] > .004)[0]
        for v in nz: g.add([int(v)], float(w[v, i]), 'REPLACE')
    mo = ob.modifiers.new('rig', 'ARMATURE'); mo.object = rig; ob.parent = rig
def armature(name, joints):
    ar = D.armatures.new(name); ob = D.objects.new(name, ar); link(ob, 'dyn'); C.view_layer.objects.active = ob; bpy.ops.object.mode_set(mode='EDIT')
    for k, (p, par) in joints.items(): b = ar.edit_bones.new(k); b.head = p; b.tail = V(*p) + V(0, .04, 0); b.roll = 0; b.parent = ar.edit_bones[par] if par else None
    bpy.ops.object.mode_set(mode='OBJECT'); return ob

def materials():
    mat('knit', rough=.95, tex='knit', nrm='knit_n', nk=1.1, sheen=.35); mat('trousers', rough=.95, tex='tweed', nrm='tweed_n', nk=.8, sheen=.3); mat('shirt', 'd9d2bf', .8, nrm='weave_n', nk=.3); mat('skin', 'dca78b', .5, nrm='skin_n', nk=.35)
    mat('hair', '6e675d', .75, sheen=.5); mat('eye', 'ddd6ca', .15, coat=1); mat('iris', '4d5a52', .2, coat=1); mat('pupil', '080706', .1, coat=1); mat('horn', '2a170d', .25, coat=.6); mat('steel', 'b9b9b4', .25, 1); mat('phones', '1a1614', .4, coat=.3); mat('shoe', '1b100a', .25, coat=.8); mat('band', '3a2415', .55); mat('tie', '5e2320', .8, nrm='weave_n', nk=.5, sheen=.3); mat('fur', 'ffffff', .9); mat('nose', '9c5a50', .5); mat('cateye', 'a9a23c', .1, coat=1)

def hand(S, rig):
    s = 1 if S == 'R' else -1; wr, d, t, n, F = HAND[S]; at = lambda a, b, c: wr + d * a + t * b + n * c; B = np.stack([d, t, n], 1)
    def f(p):
        o = cone(p, at(-.10, 0, -.001), at(.004, 0, 0), .0285, .0265); q = p - at(-.02, 0, 0); wrist = ell(p, at(-.006, 0, 0), (.05, .0285, .0195), B); o = smin(smax(o, (np.abs(q @ n) - .0205), .012), wrist, .02)
        for f_, (a, b, L, r) in FING.items(): o = smin(o, cone(p, at(.012, b * .62, -.002), at(a - .004, b, -.003), .0128, .0112), .014)
        o = smin(o, ell(p, at(.050, 0, .004), (.052, .036, .0125), B), .012); o = smin(o, ell(p, at(.036, .022, .012), (.036, .0165, .0145), B @ rot('Z', .45)), .013); o = smin(o, ell(p, at(.045, -.027, .009), (.038, .0125, .012), B), .012)
        o = smax(o, -ell(p, at(.056, 0, .026), (.026, .016, .0115), B), .012) # the hollow of the palm
        fi = np.full(p.shape[:-1], 9.0)
        for k, (a, b, r1, r2) in F.items():
            c = cone(p, a, b, r1, r2); knob = ell(p, a - n * r1 * .12, (r1 * .98, r1 * 1.0, r1 * .96), B); c = smin(c, knob, .0022) if k[-1] != '1' else c
            if k.endswith('3'): # fingertip: a soft pad under, a flat nail on top
                dd = nrm(b - a); c = smin(c, ell(p, b - dd * r2 * .9 + n * r2 * .28, (r2 * 1.35, r2 * 1.0, r2 * .85), np.stack([dd, nrm(np.cross(n, dd)), n], 1)), .004)
            if k.startswith('thumb'): o = smin(o, c, .011)
            else: fi = smin(fi, c, .0010)
        o = smin(o, fi, .0085)
        for q_ in (-.019, 0, .019): o = smin(o, cone(p, at(.03, q_ * .5, -.0118), at(.088, q_, -.0128), .0026, .0022), .010) # tendons
        return o
    lo = np.minimum(at(-.075, -.05, -.04), at(.22, .10, .06)) - .035; hi = np.maximum(at(-.075, -.05, -.04), at(.22, .10, .06)) + .035
    clip = lambda p: smax(f(p), -((p - at(-.072, 0, 0)) @ d), .004)
    o = sculpt('hand' + S + '_mesh', clip, lo, hi, .00145, MATS['skin'], 15000, 2); p = co(o); base = np.tile(V(1, 1, 1), (len(p), 1)); red = V(1.03, .80, .74)
    for k, (a, b, r1, r2) in F.items():
        w = blob(p, a - n * r1 * .8, r1 * 1.5) * .55 + (blob(p, b, r2 * 2.0) * .4 if k.endswith('3') else 0); base = base * (1 - w[:, None]) + red * w[:, None]
        if k.endswith('3'):
            dd = nrm(b - a); sd = nrm(np.cross(n, dd)); c = b - dd * r2 * .55 - n * r2 * .95; q = p - c; e = (q @ dd / (r2 * .95)) ** 2 + (q @ sd / (r2 * .78)) ** 2; up = (q @ -n) > -r2 * .62; nl = np.clip((1.0 - e) * 5, 0, 1) * up; base = base * (1 - nl[:, None]) + V(1.16, 1.03, .96) * nl[:, None]
            rim = np.clip(1 - np.abs(e - 1.12) * 6, 0, 1) * up * .35; base *= 1 - rim[:, None] * V(.3, .6, .65)
    paint(o, base * .88); uvbox(o, .12); bones = ['fore' + S, 'hand' + S] + [k + S for k in F]; tl = {'hand' + S: at(.085, 0, 0)}; tl.update({k + S: v[1] for k, v in F.items() if k.endswith('3')}); skin_to(o, rig, bones, .0042, tl); return o

def body(rig):
    c = P0; nz = lambda p, f, a: a * np.sin(p[..., 2] * f + 3 * np.sin(p[..., 0] * 17) + 2 * np.sin(p[..., 1] * 23))
    def torso(p, e=0):
        q = p * V(1, 1, 1); o = ell(q, (0, -.005, 1.29), (.172, .118, .215)); o = smin(o, ell(q, (0, .012, 1.06), (.152, .125, .16)), .10); o = smin(o, ell(q, (0, -.012, 1.42), (.165, .082, .062)), .06)
        for s in (-1, 1): o = smin(o, cone(p, (s * .10, -.018, 1.445), (s * .175, -.02, 1.418), .052, .058), .05)
        return smin(o, cone(p, (0, -.02, 1.44), (0, -.012, 1.50), .066, .058), .03) - e
    def cardigan(p):
        o = torso(p, .012); o = smin(o, ell(p, (0, .004, .965), (.176, .134, .19)), .06); o = o - .0045 * np.clip((.938 - p[..., 2]) / .004, 0, 1)
        for S in 'RL':
            wr, d, t, n, F = HAND[S]; sh, el = c['upper' + S], c['fore' + S]; arm = smin(cone(p, sh, el, .062, .049), cone(p, el, wr - d * .006, .049, .0375), .02)
            along = (p - el) @ d; rad = np.exp(-(along / .055) ** 2); fold = .0035 * rad * np.sin(along * 210 + 2.5 * np.sin((p @ n) * 60)) + .0022 * np.sin(along * 95 + (p @ t) * 60) * np.exp(-((along - .15) / .09) ** 2); arm = arm - fold
            cuff = np.abs((p - wr) @ d + .022); arm = arm - .003 * np.exp(-(np.maximum(cuff - .020, 0) / .003) ** 2); arm = smax(arm, (p - wr) @ d + .002, .003); o = smin(o, arm, .042)
        o = o - .0024 * np.sin(p[..., 2] * 62 + 2.2 * np.sin(p[..., 0] * 21)) * np.exp(-((p[..., 2] - 1.08) / .11) ** 2)
        neck = cone(p, (0, .000, 1.44), (0, -.012, 1.60), .079, .072); o = smax(o, -neck, .008); vee = smax(np.abs(p[..., 0]) - (p[..., 2] - 1.20) * .30, -(p[..., 1] - .02), .004); o = smax(o, -vee, .008); return smax(o, -(p[..., 2] - .885), .008)
    o = sculpt('cardigan', cardigan, (-.62, -.20, .86), (.62, .20, 1.56), .0056, MATS['knit'], 24000, 2); arms = np.abs(co(o)[:, 0]); uv_along(o, V(0, 0, .9), V(0, 0, 1.6), 5, .22)
    # sleeves get their own direction of knitting
    p = co(o); uv = o.data.uv_layers['UVMap'].data
    for S in 'RL':
        wr, d, t, n, F = HAND[S]; sh = c['upper' + S]; q = p - sh; al = q @ d; u = np.arctan2(q @ t, q @ n) / (2 * math.pi) * 2; isarm = (np.sign(p[:, 0]) == (1 if S == 'R' else -1)) & (al > .035) & (np.linalg.norm(np.cross(q, d), axis=1) < .085)
        for f in o.data.polygons:
            if all(isarm[v] for v in f.vertices):
                u0 = u[f.vertices[0]]
                for li, vi in zip(f.loop_indices, f.vertices): uv[li].uv = (u[vi] - 2 * round((u[vi] - u0) / 2), al[vi] / .16)
    B = ['hips', 'spine', 'chest', 'neck'] + [k + S for S in 'RL' for k in ('clav', 'upper', 'fore')]; tails = {'chest': (0, -.02, 1.40), 'neck': (0, -.01, 1.52), 'foreR': HAND['R'][0], 'foreL': HAND['L'][0], 'clavR': P0['upperR'], 'clavL': P0['upperL']}; skin_to(o, rig, B, .020, tails)
    def shirt(p):
        o = smax(smax(torso(p, .003), -(p[..., 2] - 1.12), .004), p[..., 2] - 1.475, .004); R = np.linalg.norm((p - V(0, -.012, 0))[..., :2] * V(1, .95), axis=-1); x, z = np.abs(p[..., 0]), p[..., 2]; back = p[..., 1] < 0
        stand = smax(np.abs(R - .0605) - .0020, np.abs(z - 1.482) - .024, .002); fold = smax(np.abs(R - (.0650 + (1.505 - z) * .30)) - .0017, np.maximum(1.463 - z, z - 1.506), .002); cut = np.where(back, 1, x - .004 - (1.506 - z) * .42); fold = smax(fold, -cut, .002) # a folded collar with its points
        return smin(smin(o, stand, .003), fold, .002)
    o = sculpt('shirt', shirt, (-.2, -.16, 1.10), (.2, .16, 1.54), .0036, MATS['shirt'], 9000, 1); under = cardigan(co(o)[None, None])[0, 0] < -.0045 # what the cardigan hides goes, or it would show through when he bends
    bm = bmesh.new(); bm.from_mesh(o.data); bm.verts.ensure_lookup_table(); bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(under[v.index] for v in f.verts)], context='FACES'); bm.to_mesh(o.data); bm.free(); uvbox(o, .2); skin_to(o, rig, ['spine', 'chest'], .02, {'chest': (0, -.02, 1.52)})
    def tie(p):
        z = p[..., 2]; w = .0105 + np.clip(1.455 - z, 0, 1) * .085; o = smax(smax(smax(shirt(p) - .0055, np.abs(p[..., 0]) - w, .003), -p[..., 1], .002), np.maximum(z - 1.458, 1.17 - z), .003); return smin(o, smax(ell(p, (0, .0800, 1.462), (.0165, .0125, .0185)), np.abs(p[..., 0]) - .008 - (z - 1.452) * .26, .003), .003)
    o = sculpt('tie', tie, (-.06, -.01, 1.15), (.06, .16, 1.51), .0022, MATS['tie'], 1800, 1); uvbox(o, .08); skin_to(o, rig, ['spine', 'chest'], .02, {'chest': (0, -.02, 1.52)})
    def legs(p):
        o = ell(p, (0, -.008, .945), (.160, .118, .105))
        for S in 'RL':
            h, k, a = c['thigh' + S], c['shin' + S], c['foot' + S]; al = p[..., 2] - k[2]; l = smin(cone(p, h, k, .086, .060), cone(p, k, a + V(0, 0, -.02), .060, .054), .03); l = l - .004 * np.exp(-(al / .07) ** 2) * np.sin(al * 130 + p[..., 0] * 40); o = smin(o, l, .035)
        return smax(o, -(p[..., 2] - .055), .006)
    o = sculpt('trousers', legs, (-.22, -.17, .03), (.22, .17, 1.07), .0062, MATS['trousers'], 11000, 2); uvbox(o, .30, 'z'); skin_to(o, rig, ['hips'] + [k + S for S in 'RL' for k in ('thigh', 'shin', 'foot')], .022, {'hips': (0, 0, .99), 'footR': P0['footR'] + V(0, 0, -.05), 'footL': P0['footL'] + V(0, 0, -.05)})
    for S in 'RL':
        a = c['foot' + S]
        def shoe(p, a=a):
            o = cone(p, a + V(0, -.03, -.040), a + V(0, .15, -.052), .038, .036); o = smin(o, cone(p, a + V(0, -.02, -.02), a + V(0, .02, .01), .042, .045), .03); o = smax(o, -(p[..., 2] - .004), .003); s_ = smax(cone(p * V(1, 1, 0) , (a + V(0, -.04, 0)) * V(1, 1, 0), (a + V(0, .155, 0)) * V(1, 1, 0), .040, .040), np.abs(p[..., 2] - .008) - .008, .003); return np.minimum(o, s_)
        o = sculpt('shoe' + S, shoe, a + V(-.07, -.10, -.085), a + V(.07, .23, .04), .0038, MATS['shoe'], 2200, 1); uvbox(o, .2); skin_to(o, rig, ['foot' + S], .02)

def head(rig):
    H = V(0, .012, 1.63)
    def skull(p):
        q = p - H; sx = np.abs(q[..., 0]); m = np.stack([sx, q[..., 1], q[..., 2]], -1); o = ell(q, (0, -.012, .030), (.0765, .0965, .087)); o = smin(o, ell(q, (0, .030, -.030), (.058, .066, .078)), .045); o = smin(o, ell(m, (.030, .050, -.012), (.034, .036, .026)), .022) # cheekbones
        o = smin(o, cone(m, (.0, .090, .024), (.040, .072, .024), .010, .009), .020); o = smin(o, ell(q, (0, .062, -.088), (.026, .022, .019)), .024); o = smin(o, cone(m, (.055, -.012, -.055), (.018, .060, -.090), .018, .015), .028) # brow, chin, jaw
        o = smax(o, -ell(m, (.0315, .098, .004), (.0165, .016, .0115)), .012) # sockets
        no = cone(q, (0, .088, .012), (0, .114, -.028), .0072, .0108); no = smin(no, ell(m, (.0115, .102, -.031), (.0078, .0105, .0075)), .008); no = smax(no, -ell(m, (.0062, .108, -.0415), (.0036, .006, .0042)), .003); o = smin(o, no, .010)
        o = smin(o, ell(q, (0, .083, -.052), (.026, .016, .017)), .014); lip = smin(cone(m, (0, .1005, -.0525), (.019, .090, -.0565), .0042, .0022), cone(m, (0, .0985, -.0625), (.017, .090, -.0590), .0048, .0022), .002); o = smin(o, lip, .004); o = smax(o, -cone(m, (0, .108, -.0578), (.022, .092, -.0578), .0014, .0010), .0022)
        fold = cone(m, (.017, .104, -.030), (.030, .083, -.060), .0012, .0018); o = smax(o, -fold, .007) # laughter lines
        ear = ell(m, (.080, -.012, -.004), (.0075, .019, .032), rot('Z', -.35) @ rot('X', .18)); ear = smax(ear, -ell(m, (.0865, -.008, -.002), (.0055, .011, .020), rot('Z', -.35) @ rot('X', .18)), .004); o = smin(o, ear, .006)
        for z in (.050, .062, .074): o = o + .0007 * np.exp(-((q[..., 2] - z + .003 * np.cos(q[..., 0] * 50)) / .0022) ** 2) * (q[..., 1] > .05) # forehead lines
        nk = cone(q, (0, -.030, -.16), (0, -.018, -.045), .0535, .050); nk = smin(nk, ell(q, (0, .020, -.118), (.013, .014, .016)), .02); return smin(o, nk, .026)
    o = sculpt('face', skull, H - V(.11, .13, .185), H + V(.11, .14, .14), .0019, MATS['skin'], 22000, 2); p = co(o); q = p - H; m = np.abs(q * V(1, 0, 0)) + q * V(0, 1, 1); c = np.tile(V(.86, .86, .86), (len(p), 1))
    def tint(w, col): nonlocal c; c = c * (1 - w[:, None]) + V(*col) * w[:, None]
    for at, r, k in (((0, .118, -.030), .016, .55), ((.043, .068, -.022), .024, .4), ((.082, -.012, .0), .026, .5)): tint(blob(m, at, r) * k, (1.0, .66, .60))
    tint(np.clip(1.5 - np.abs(m[:, 2] + .0575) / .0052, 0, 1) * (m[:, 0] < .021) * (q[:, 1] > .085) * .55, (.86, .52, .48)); tint(blob(m, (.0315, .088, .000), .017) * .35, (.72, .55, .50))
    st = np.clip((-.040 - q[:, 2]) / .02, 0, 1) * np.clip((q[:, 1] - .005) / .03, 0, 1) * np.clip((q[:, 2] + .115) / .02, 0, 1); tint(st * .30, (.55, .53, .52)); paint(o, c); uvbox(o, .10); skin_to(o, rig, ['neck', 'head'], .012, {'neck': (0, -.01, 1.53), 'head': (0, .01, 1.70)})
    def hair(p):
        q = p - H; o = ell(q, (0, -.0165, .030), (.0835, .1000, .0925)); o = o - .0009 * np.sin(np.arctan2(q[..., 0], q[..., 2] + .1) * 90 + 5 * np.sin(q[..., 1] * 45)) - .0008 * np.sin(q[..., 0] * 700 + q[..., 1] * 90)
        line = q[..., 1] - .040 - .032 * np.clip((q[..., 2] - .055) / .05, 0, 1) + .055 * np.exp(-((np.abs(q[..., 0]) - .052) / .018) ** 2) * (q[..., 2] > .02); o = smax(o, line, .010); low = -(q[..., 2] + .040 + .030 * np.clip((q[..., 1] + .02) / -.04, -1, 1)); o = smax(o, low, .008)
        e = ell(np.stack([np.abs(q[..., 0]), q[..., 1], q[..., 2]], -1), (.086, -.004, -.004), (.02, .024, .034)); return smax(o, -e, .005)
    o = sculpt('hair', hair, H - V(.11, .13, .10), H + V(.11, .12, .14), .0021, MATS['hair'], 9000, 1); uvbox(o, .1); skin_to(o, rig, ['head'], .02)
    hd = []
    def rigid(o, name, bone='head'): o.name = o.data.name = name; o.parent = rig; o.parent_type = 'OBJECT'; skin_to(o, rig, [bone], .02); return o
    brow = [tube('b', [H + V(s * .013, .1015, .027), H + V(s * .031, .1005, .033), H + V(s * .052, .080, .026)], .0045, MATS['hair'], 'dyn', 10, taper=[.8, 1.1, .35]) for s in (-1, 1)]; mous = [tube('mo', [H + V(0, .1105, -.0475), H + V(s * .013, .1065, -.0480), H + V(s * .024, .0975, -.0535), H + V(s * .031, .0890, -.0625)], .0068, MATS['hair'], 'dyn', 10, taper=[.95, 1.15, .95, .3]) for s in (-1, 1)]; rigid(join(brow + mous, 'brows', 'dyn'), 'brows')
    for s, S in ((1, 'R'), (-1, 'L')): # eyes: real balls with lids, turned by the browser
        e = H + V(s * .0315, .0790, .004); J_ = [lathe('eb', [(0, -.0118)] + [(.0118 * math.sin(a), -.0118 * math.cos(a)) for a in np.linspace(.15, math.pi - .15, 14)] + [(0, .0118)], (0, 0, 0), MATS['eye'], 24, 'dyn')]; J_[0].data.transform(Matrix.Rotation(-math.pi / 2, 4, 'X'))
        for r, a, mm in ((.01205, .47, 'iris'), (.0123, .20, 'pupil')): x = lathe('ei', [(0, r)] + [(r * math.sin(q), r * math.cos(q)) for q in np.linspace(.04, a, 8)], (0, 0, 0), MATS[mm], 24, 'dyn'); x.data.transform(Matrix.Rotation(-math.pi / 2, 4, 'X')); J_.append(x)
        j = join(J_, 'eye' + S, 'dyn'); j.matrix_world = Matrix.Translation(e); j['head'] = 1
        for nm, lo_ in (('lid', 0), ('lidlow', 1)):
            l = lathe(nm, [(.0130 * math.sin(a), .0130 * math.cos(a)) for a in np.linspace(.02, math.pi / 2, 14)], (0, 0, 0), MATS['skin'], 28, 'dyn'); paint(l, np.tile(V(.80, .72, .70), (len(l.data.vertices), 1)))
            if lo_: l.data.transform(Matrix.Rotation(math.pi, 4, 'X'))
            l.name = l.data.name = nm + S; l.matrix_world = Matrix.Translation(e)
    fr = []; zc = .003 # horn-rimmed glasses, and headphones
    for s in (-1, 1): fr.append(plate('g', [(s * .0325 + .0235 * math.copysign(abs(math.cos(a)) ** .8, math.cos(a)), .0190 * math.copysign(abs(math.sin(a)) ** .8, math.sin(a))) for a in np.linspace(0, 2 * math.pi, 40, endpoint=False)], [[(s * .0325 + .0202 * math.copysign(abs(math.cos(a)) ** .8, math.cos(a)), .0157 * math.copysign(abs(math.sin(a)) ** .8, math.sin(a))) for a in np.linspace(0, 2 * math.pi, 40, endpoint=False)]], .0040, MATS['horn'], H + V(0, .1105, zc), .0012, 'dyn')); fr.append(tube('gt', [H + V(s * .055, .110, zc + .006), H + V(s * .076, .085, zc + .008), H + V(s * .082, .0, zc + .010), H + V(s * .083, -.03, zc - .006)], .0022, MATS['horn'], 'dyn', 8))
    fr.append(tube('gb', [H + V(-.011, .1115, zc + .004), H + V(0, .1150, zc + .008), H + V(.011, .1115, zc + .004)], .0022, MATS['horn'], 'dyn', 8)); rigid(join(fr, 'glasses', 'dyn'), 'glasses')
    ph = []
    for s in (-1, 1): ph += [lathe('cup', [(0, -.004), (.030, -.004), (.037, .002), (.038, .012), (.034, .022), (.020, .026), (0, .027)], H + V(s * .083, -.010, -.002), MATS['phones'], 40, 'dyn', rot=(0, s * math.pi / 2, 0)), lathe('pad_', [(.016, -.010), (.030, -.013), (.037, -.008), (.036, .000), (.020, .000)], H + V(s * .083, -.010, -.002), MATS['band'], 40, 'dyn', rot=(0, s * math.pi / 2, 0)), tube('yoke', [H + V(s * .105, -.010, -.002), H + V(s * .112, -.012, .03), H + V(s * .098, -.014, .075)], .0022, MATS['steel'], 'dyn', 8)]
    arc = [H + V(.098 * math.sin(a), -.014, .040 + .092 * math.cos(a)) for a in np.linspace(-1.35, 1.35, 11)]; b = tube('hb', arc, .0040, MATS['band'], 'dyn', 10); vs = co(b); vs[:, 1] = -.002 + (vs[:, 1] + .002) * 3.0; b.data.vertices.foreach_set('co', vs.ravel()); ph.append(b); rigid(join(ph, 'headphones', 'dyn'), 'headphones')

def cat():
    """Asleep on the warm radio, chin on her paws, tail hanging over the front."""
    J2 = {'cat': ((0, 0, .06), None), 'chest_c': ((.09, 0, .06), 'cat'), 'head_c': ((.125, -.035, .070), 'chest_c'), 'earR_c': ((.150, -.030, .118), 'head_c'), 'earL_c': ((.108, -.052, .120), 'head_c')}; T = [(-.135, -.030, .030), (-.130, -.085, .020), (-.095, -.130, .016), (-.055, -.158, .004), (-.040, -.172, -.034), (-.036, -.176, -.074), (-.024, -.182, -.110)]
    for i, t in enumerate(T[:-1]): J2[f'tail{i + 1}'] = (t, f'tail{i}' if i else 'cat')
    global J, P0; J, P0 = dict(J, **J2), dict(P0, **{k: np.array(v[0], float) for k, v in J2.items()}); rig = armature('catrig', J2); R = rot('Z', -.55); HC = V(.148, -.058, .078)
    def f(p):
        o = ell(p, (-.020, .004, .050), (.125, .070, .056)); o = smin(o, ell(p, (.070, .002, .060), (.062, .060, .060)), .035); o = smin(o, ell(p, (-.095, .004, .058), (.062, .070, .062)), .03); o = smin(o, ell(p, (-.082, -.046, .046), (.056, .034, .044)), .010); o = smin(o, ell(p, (.070, -.046, .046), (.034, .024, .042), rot('Y', .35)), .014); o = smin(o, ell(p, (.045, -.052, .030), (.045, .026, .027)), .02)
        for a, b in (((.060, -.062, .018), (.150, -.105, .013)), ((.095, -.040, .018), (.186, -.072, .013))): o = smin(o, cone(p, a, b, .021, .0145), .012)
        o = smin(o, cone(p, (-.10, -.075, .018), (-.030, -.100, .014), .022, .0155), .015); q = (p - HC) @ R; m = np.stack([np.abs(q[..., 0]), q[..., 1], q[..., 2]], -1); hd = ell(q, (0, .006, .004), (.0435, .043, .037)); hd = smin(hd, ell(m, (.020, -.018, -.008), (.021, .022, .017)), .014); hd = smin(hd, ell(m, (.0085, -.039, -.0115), (.0125, .0125, .0095)), .008); hd = smin(hd, ell(q, (0, -.034, .002), (.0085, .016, .010)), .010); hd = smin(hd, ell(q, (0, -.036, -.021), (.012, .011, .007)), .008); hd = smax(hd, -ell(m, (.0205, -.0385, .0075), (.0105, .006, .0055), rot('Y', .25)), .005)
        w = (m - V(.0270, .004, .024)) @ rot('Y', .30); e_ = w * V(1, 2.1, 1); ear = cone(e_, (0, 0, 0), (.004, 0, .037), .0195, .0022) / 1.5; ear = smax(ear, -cone((w + V(0, .0062, -.003)) * V(1, 2.0, 1), (0, 0, 0), (.003, 0, .027), .0135, .0016) / 1.5, .002)
        hd = smin(hd, ear, .008); o = smin(o, hd, .022)
        for a, b, r1, r2 in [(T[i], T[i + 1], .0145 - .0009 * i, .0136 - .0009 * i) for i in range(len(T) - 1)]: o = smin(o, cone(p, a, b, r1, r2), .012 if a == T[0] else .003)
        flat = smax(o, -(p[..., 2] - .0005), .004); return np.where(p[..., 1] > -.150, flat, o)
    o = sculpt('cat', f, (-.19, -.215, -.135), (.225, .11, .155), .0021, MATS['fur'], 15000, 2); p = co(o); q = (p - HC) @ R; on = np.linalg.norm(q, axis=1) < .062; ginger, dark, pale = V(.66, .33, .12), V(.34, .13, .035), V(.86, .72, .54)
    s = p[:, 0] * 1.0 + .25 * p[:, 1]; band = .5 + .5 * np.sin(s * 210 + 2.2 * np.sin(p[:, 1] * 38) + 1.1 * np.sin(p[:, 2] * 34)); w = np.clip((band - .56) * 4, 0, 1) * np.clip(p[:, 2] / .05, .15, 1); tl = p[:, 1] < -.10; tb = np.clip((.5 + .5 * np.sin((p[:, 2] - p[:, 1] * .6 - p[:, 0] * .3) * 235) - .45) * 4, 0, 1); istail = (p[:, 1] < -.112) & (p[:, 0] < .02) | (p[:, 0] < -.11) & (p[:, 1] < -.06) & (p[:, 2] < .04); w = np.where(istail, tb, w)
    hw = np.clip((np.sin(np.abs(q[:, 0]) * 380 + 1.2) - .25) * 3, 0, 1) * (q[:, 2] > .017) * (q[:, 1] < .02); ck = np.clip((np.sin(q[:, 2] * 420 + np.abs(q[:, 0]) * 160) - .35) * 3, 0, 1) * (np.abs(q[:, 0]) > .024) * (q[:, 2] < .012); w = np.where(on, np.maximum(hw, ck) * .9, w); c = ginger * (1 - w[:, None]) + dark * w[:, None]; pl = np.where(on, np.clip(blob(q, (0, -.040, -.018), .020) * 1.5 + blob(np.abs(q * V(1, 0, 0)) + q * V(0, 1, 1), (.0205, -.034, .016), .0055) * .8, 0, 1), np.clip((.022 - p[:, 2]) / .015, 0, 1) * ~istail * .75); c = c * (1 - pl[:, None]) + pale * pl[:, None]
    inner = np.where(on & (q[:, 2] > .030) & (q[:, 1] < .0005), .75, 0) * (np.abs(q[:, 0]) > .018); c = c * (1 - inner[:, None]) + V(.62, .36, .30) * inner[:, None]
    ln = np.where(on, .35, np.where(istail, .9, 1.0)); ln = np.where(on & (q[:, 1] < -.028), .16, ln); ln = np.where(inner > .1, .1, ln) # how long the fur is
    a = o.data.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT'); a.data.foreach_set('color', np.concatenate([np.clip(c, 0, 1), ln[:, None]], 1).ravel().astype(np.float32)); uvbox(o, .06); skin_to(o, rig, list(J2), .009, {'cat': (-.08, 0, .05), 'chest_c': (.10, 0, .05), 'head_c': HC, 'earR_c': HC + R @ V(.030, 0, .058), 'earL_c': HC + R @ V(-.030, 0, .058), 'tail6': T[-1]})
    M = Matrix.Translation(HC) @ Matrix(R.tolist()).to_4x4(); n = lathe('cat_nose', [(0, .0032), (.0036, .0022), (.0046, 0), (0, -.003)], (0, -.0512, -.0045), MATS['nose'], 16, 'dyn', axis='y'); n.data.transform(M); skin_to(n, rig, ['head_c'], .01)
    for s, S in ((1, 'R'), (-1, 'L')):
        e = D.objects.new('cateye' + S, D.meshes.new('cateye' + S)); link(e, 'dyn'); D.objects.remove(e); e = lathe('cateye' + S, [(0, .0024), (.0045, .0019), (.0074, 0)], (0, 0, 0), MATS['cateye'], 24, 'dyn', axis='y'); pu = box('cp', (.0018, .0006, .0094), (0, -.0026, 0), MATS['pupil'], .0002, 1, 'dyn'); e = join([e, pu], 'cateye' + S, 'dyn'); e.matrix_world = M @ Matrix.Translation((s * .0195, -.0335, .0072)) @ Matrix.Rotation(s * .42, 4, 'Z')
    w = [tube('wh', [M @ Vector((s * .010, -.047, -.011 + .002 * i)), M @ Vector((s * .040, -.052, -.010 + .006 * i)), M @ Vector((s * .066, -.040, -.016 + .010 * i))], .00032, MATS['shirt'], 'dyn', 4, taper=[1, .7, .1]) for s in (-1, 1) for i in range(4)]; skin_to(join(w, 'whiskers', 'dyn'), rig, ['head_c'], .01)

def build(): materials(); rig = armature('manrig', {k: v for k, v in J.items()}); hand('R', rig); hand('L', rig); body(rig); head(rig); return rig
if __name__ == '__main__':
    reset(); 
    if 'cat' not in sys.argv: rig = build()
    else: materials()
    if 'man' not in sys.argv: cat()
    A = ROOT / 'assets'
    if '--shot' in sys.argv:
        out = pathlib.Path(sys.argv[sys.argv.index('--shot') + 1]); gpu(40); C.scene.view_settings.view_transform = 'AgX'
        for loc, e, c, r in (((1.5, 2.2, 2.6), 90, (1, .8, .6), .4), ((-2, 1.5, 1.6), 35, (.6, .75, 1), .8), ((0, -2, 2.4), 40, (1, 1, 1), .5)): l = D.objects.new('l', D.lights.new('l', 'POINT')); C.scene.collection.objects.link(l); l.location = loc; l.data.energy = e; l.data.color = c; l.data.shadow_soft_size = r
        w = D.worlds.new('w'); C.scene.world = w; w.color = (.05, .05, .05)
        for m in ('skin', 'fur'):
            nt = MATS[m].node_tree; b = nt.nodes['Principled BSDF']; v = nt.nodes.new('ShaderNodeVertexColor'); v.layer_name = 'Color'; mx = nt.nodes.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'; mx.inputs[0].default_value = 1; mx.inputs[6].default_value = b.inputs['Base Color'].default_value; nt.links.new(v.outputs[0], mx.inputs[7]); nt.links.new(mx.outputs[2], b.inputs['Base Color'])
        if 'cat' not in sys.argv:
            wr, d, t, n, F = HAND['R']; views = {'man': ((.9, 2.6, 1.5), (0, 0, .95), 45, 540, 800), 'face': ((.30, .72, 1.70), (0, .03, 1.62), 55, 700, 700), 'handB': (wr + d * .09 - n * .34 + t * .10, wr + d * .07, 45, 700, 700), 'handP': (wr + d * .09 + n * .34 + t * .12, wr + d * .07, 45, 700, 700)}
        else: views = {'cat': ((.10, -.62, .22), (.0, -.05, .03), 45, 960, 640), 'catface': ((.24, -.34, .13), (.14, -.05, .07), 45, 700, 600)}
        for k, (e, a, L, w_, h_) in views.items(): camera(e, a, L, w_, h_); C.scene.camera.data.sensor_fit = 'AUTO'; shot(out / f'{k}.jpg')
    else:
        bpy.ops.export_scene.gltf(filepath=str(A / 'people.glb'), export_format='GLB', export_image_format='WEBP', export_image_quality=82, export_yup=True, export_skins=True, export_animations=False, export_influence_nb=4, export_all_influences=False, export_def_bones=False, export_draco_mesh_compression_enable=True, export_draco_position_quantization=15, export_draco_texcoord_quantization=13, export_draco_generic_quantization=14, export_vertex_color='ACTIVE', export_active_vertex_color_when_no_material=True, export_rest_position_armature=True); print('people.glb', (A / 'people.glb').stat().st_size // 1024, 'KB')
