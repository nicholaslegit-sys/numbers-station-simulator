"""The radio room. Run through tools/bake.py (to export) or with --shot to look at it:
    Blender -b --factory-startup -P tools/room.py -- --shot out/dir
Blender axes: x right, y away from you, z up. You sit at y = -0.2 facing the window at y = 1."""
import sys, pathlib; sys.path.insert(0, str(pathlib.Path(__file__).parent))
from lib import *
P = js('js/panel-layout.js'); DT = .75; WY = 1.0; TILT = (.16, .34, 0); LAMP = (.462, .385, .75 + .478)
rnd = np.random.default_rng(11)

def materials():
    mat('walnut', rough=.36, tex='walnut', coat=.35); mat('oak', rough=.5, tex='oak', coat=.12); mat('floor', rough=.5, tex='floor', nrm='floor_n')
    mat('plaster', rough=.95, tex='plaster', nrm='plaster_n', nk=.7); mat('dado', '4c6a5d', .38, nrm='plaster_n', nk=.35); mat('dadoline', '3a2318', .5)
    mat('white', 'd3c9b0', .45); mat('enamel', '262e2b', .5, nrm='wrinkle_n', nk=.55); mat('brass', 'b18c48', .3, 1); mat('chrome', 'cfccc4', .18, 1)
    mat('bakelite', '140e0b', .25, coat=.5); mat('alu', 'bdb9ae', .36, 1); mat('dark', '0d0c0b', .8); mat('lampred', '86261a', .28, coat=.7); mat('lampin', 'f2ead6', .6)
    mat('iron', 'b9ae95', .5); mat('curtain', rough=.95, tex='curtain', nrm='weave_n', sheen=.3); mat('rug', rough=1, tex='rug', nrm='weave_n', nk=1.6, sheen=.3)
    mat('paper', 'efe6cd', .85, tex='paper'); mat('card', 'cdb98d', .8, tex='paper'); mat('ledger', '1d2733', .7, nrm='weave_n'); mat('ledgerred', '7a2018', .65, nrm='weave_n')
    mat('china', 'e9e4d6', .15, coat=.6); mat('chinablue', '24406b', .2, coat=.6); mat('coffee', '1c0f07', .08); mat('cork', '8a6238', .95, nrm='plaster_n'); mat('green', '2d3b30', .6)
    mat('tin', '5d1f1a', .35, metal=.3, coat=.4); mat('hall', 'a3957a', .9); mat('soil', '2a1c12', 1); mat('cactus', '4d6b3c', .7); mat('clay', 'a4553a', .85); mat('leather', '2a1a12', .45, coat=.2)

def knob(name, at, r, h, flutes=18, skirt=0, face='alu', dimple=False, line=True):
    """A turned knob, axis out of the panel; its pointer is at the top when unturned."""
    rings = ([(r + skirt, 0), (r + skirt, .0025), (r + skirt * .25, .005)] if skirt else [(r, 0)]) + [(r, h * .25), (r * .985, h * .86), (r * .95, h * .96), (r * .86, h)]
    n = max(72, flutes * 6); bm = bmesh.new(); rows = []
    for i, (rr, z) in enumerate(rings):
        fl = 1 if z > h * .2 and z < h * .97 else 0
        rows.append([bm.verts.new(((rr - fl * r * .05 * (.5 + .5 * math.cos(a * flutes)) ** 3) * math.sin(a), -z, (rr - fl * r * .05 * (.5 + .5 * math.cos(a * flutes)) ** 3) * math.cos(a))) for a in (2 * math.pi * k / n for k in range(n))])
    for a, b in zip(rows, rows[1:]):
        for k in range(n): bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
    bm.faces.new(rows[-1]); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    k = obj(name, bm, MATS['bakelite'], 'dyn', angle=.9); parts = [k]
    f = r * .8; pr = [(0, h - .0006), (f * .55, h - .0002), (f * .9, h + .0008), (f, h + .0004), (f, h - .003)]
    parts.append(lathe(name + 'f', pr, (0, 0, 0), MATS[face], 56, 'dyn', axis='y'))
    if dimple: parts.append(lathe(name + 'd', [(0, h - .0005), (r * .12, h + .0002), (r * .2, h + .0022), (r * .235, h + .001)], (r * .46, 0, 0), MATS['bakelite'], 28, 'dyn', axis='y'))
    if line: parts.append(box(name + 'l', (r * .07, .0012, r * .5), (0, -h - .0006, f * .62), MATS['ledgerred' if face == 'alu' else 'white'], .0002, 1, 'dyn'))
    k = join(parts, name, 'dyn'); k.matrix_world = Matrix.Translation(at); return k

def disc(name, r, at, m, dome=0.0, n=48, col='dyn'):
    """A round picture for the browser to draw on, slightly domed."""
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap'); R = 8; rows = [[bm.verts.new((0, -dome, 0))]]
    for i in range(1, R + 1):
        q = r * i / R; rows.append([bm.verts.new((q * math.cos(2 * math.pi * k / n), -dome * (1 - (i / R) ** 2), q * math.sin(2 * math.pi * k / n))) for k in range(n)])
    for k in range(n): bm.faces.new((rows[0][0], rows[1][k], rows[1][(k + 1) % n]))
    for a, b in zip(rows[1:], rows[2:]):
        for k in range(n): bm.faces.new((a[k], b[k], b[(k + 1) % n], a[(k + 1) % n]))
    for f in bm.faces:
        for l in f.loops: l[uv].uv = (.5 + l.vert.co.x / (2 * r), .5 + l.vert.co.z / (2 * r))
    o = obj(name, bm, m, col); place(o, at, None, True); return o

def radio():
    ox, oy, oz = P['origin']; W, H = P['w'], P['h']; t = .022; w = MATS['walnut']
    at = lambda x, y, d=0: (ox + x, oy - d, oz + y)
    R = lambda k: (P[k]['x0'], P[k]['y0'], P[k]['x1'], P[k]['y1'])
    shell = plate('cabinet', rrect(-t, -t, W + t, H + t, .034, 10), [rrect(0, 0, W, H, .012)], .30, w, (ox, .59, oz), .004, uv=.55)
    plate('back', rrect(0, 0, W, H, .012), [], .008, MATS['dark'], (ox, .72, oz), .001)
    for x in (.04, W - .04):
        for y in (.48, .70): lathe('foot', [(0, 0), (.014, 0), (.015, .010), (0, .012)], (ox + x, y, DT), MATS['bakelite'], 20)
    # vents along the top, for the valves
    for i in range(9): box('vent', (.036, .1, .002), (ox + .1 + i * .05, .62, oz + H + t + .0002), MATS['dark'], .0008, 1)
    s = P['scope']; holes = [circ(s['x'], s['y'], s['r']), rrect(*R('grille'), .006), rrect(*R('counter'), .003), rrect(*R('meter'), .009), rrect(*R('drum'), .005)]
    plate('panel', rrect(.0005, .0005, W - .0005, H - .0005, .011), holes, .004, MATS['enamel'], (ox, oy + .002, oz), .0008, uv=.16)
    def bezel(k, g, m, d=.006, r=.006):
        x0, y0, x1, y1 = R(k); plate(k + '_bezel', rrect(x0 - g, y0 - g, x1 + g, y1 + g, r + g), [rrect(x0, y0, x1, y1, r)], d, MATS[m], (ox, oy - d / 2 + .001, oz), .0012)
        # a dark well behind the opening, so you look into the set
        dep = {'drum': .03, 'counter': .012, 'meter': .012, 'grille': .02}[k]; plate(k + '_well', rrect(x0 - .002, y0 - .002, x1 + .002, y1 + .002, r), [rrect(x0, y0, x1, y1, r)], dep, MATS['dark'], (ox, oy + dep / 2 + .001, oz), .0002)
    bezel('drum', .0065, 'brass', .008); bezel('meter', .005, 'bakelite', .009, .009); bezel('counter', .004, 'brass', .005, .003); bezel('grille', .003, 'brass', .004)
    lathe('scope_ring', [(s['r'] - .0015, -.014), (s['r'] - .0012, .004), (s['r'] + .002, .0095), (s['r'] + .007, .0085), (s['r'] + .0085, 0)], at(s['x'], s['y']), MATS['bakelite'], 64, axis='y')
    gx0, gy0, gx1, gy1 = R('grille'); box('grillecloth', (gx1 - gx0 + .004, .002, gy1 - gy0 + .004), at((gx0 + gx1) / 2, (gy0 + gy1) / 2, -.016), MATS['ledgerred'], 0)
    n = 7
    for i in range(n): box('louvre', (gx1 - gx0, .0125, .0022), at((gx0 + gx1) / 2, gy0 + (i + .5) * (gy1 - gy0) / n, -.004), MATS['brass'], .0008, 2, rot=(.55, 0, 0))
    bx0, by0, bx1, by1 = R('badge'); plate('badge', rrect(bx0, by0, bx1, by1, .002), [], .002, MATS['brass'], (ox, oy - .001, oz), .0006)
    for x in (.012, W - .012):
        for y in (.012, H - .012): lathe('screw', [(0, .0022), (.0028, .0018), (.0036, 0)], at(x, y), MATS['chrome'], 16, axis='y')
    # what moves, and what the browser draws
    dx = (P['drum']['x0'] + P['drum']['x1']) / 2; dy = (P['drum']['y0'] + P['drum']['y1']) / 2; dl = P['drum']['x1'] - P['drum']['x0']; rr = 7 * .0672 / (2 * math.pi)
    bm = bmesh.new(); uv = bm.loops.layers.uv.new('UVMap'); n = 84; a = [[bm.verts.new((sx * dl / 2, -rr * math.cos(2 * math.pi * k / n), rr * math.sin(2 * math.pi * k / n))) for k in range(n)] for sx in (-1, 1)]
    for k in range(n):
        f = bm.faces.new((a[0][k], a[1][k], a[1][(k + 1) % n], a[0][(k + 1) % n]))
        for l, (u, v) in zip(f.loops, ((0, k), (1, k), (1, k + 1), (0, k + 1))): l[uv].uv = (u, v / n)
    place(obj('drum', bm, MATS['paper'], 'dyn'), at(dx, dy, -.0085 - rr), None, True)
    box('drum_needle', (.0011, .0008, .064), at(dx, dy, -.0045), mat('needle', 'c0281a', .4, emit='c0281a', ek=.25), 0, col='dyn', origin=True)
    c = R('counter'); plane('counter_face', c[2] - c[0], c[3] - c[1], at((c[0] + c[2]) / 2, (c[1] + c[3]) / 2, -.006), mat('screen', '777777', .7))
    m = R('meter'); plane('meter_face', m[2] - m[0], m[3] - m[1], at((m[0] + m[2]) / 2, (m[1] + m[3]) / 2, -.009), MATS['screen'])
    nd = box('meter_needle', (.0008, .0006, .058), (0, 0, .029), MATS['dark'], 0, col='dyn'); nd.matrix_world = Matrix.Translation(at((m[0] + m[2]) / 2, m[1] - .002, -.006))
    for k, d in (('drum', 0), ('meter', .001), ('counter', .0005)):
        x0, y0, x1, y1 = R(k); plane(k + '_glass', x1 - x0, y1 - y0, at((x0 + x1) / 2, (y0 + y1) / 2, d - .002), mat('glass', 'ffffff', .04, alpha=.06, coat=1))
    disc('scope_face', s['r'] - .001, at(s['x'], s['y'], -.004), MATS['screen'], .006)
    plane('panel_print', W, H, at(W / 2, H / 2, .0006), MATS['screen'])
    knob('knob_tune', at(P['tune']['x'], P['tune']['y']), P['tune']['r'], .026, 36, .004, dimple=True, line=False)
    knob('knob_fine', at(P['fine']['x'], P['fine']['y']), P['fine']['r'], .02, 22, 0, line=False)
    for k in ('volume', 'static', 'band', 'mode'): knob('knob_' + k, at(P[k]['x'], P[k]['y']), P[k]['r'] * .86, .018, 14, .0025, face='bakelite')
    p = P['power']; lathe('toggle_nut', [(0, .003), (.0055, .003), (.0065, .002), (.0065, 0)], at(p['x'], p['y']), MATS['chrome'], 6, axis='y')
    lathe('toggle', [(0, 0), (.0022, 0), (.0026, .008), (.0040, .018), (.0036, .0205), (0, .0215)], at(p['x'], p['y'], .001), MATS['chrome'], 20, 'dyn', axis='y', origin=True)
    p = P['pilot']; lathe('pilot_ring', [(.0055, .003), (.0075, .0025), (.008, 0)], at(p['x'], p['y']), MATS['chrome'], 28, axis='y')
    lathe('pilot', [(0, .0058), (.0028, .005), (.0048, .0028), (.0056, 0)], at(p['x'], p['y']), mat('jewel', 'a81c0c', .12, coat=1, emit='ff4a18', ek=.0), 20, 'dyn', axis='y')

def shell():
    pl, da = MATS['plaster'], MATS['dado']; x0, x1, y0, H, dz = -2.0, 2.0, -2.6, 2.75, 1.30; wx, wz0, wz1 = .66, 1.02, 2.25
    plate('wall_lo', [(x0, 0), (x1, 0), (x1, dz), (wx, dz), (wx, wz0), (-wx, wz0), (-wx, dz), (x0, dz)], [], .02, da, (0, WY + .01, 0), .0005, uv=2)
    plate('wall_up', [(x0, dz), (-wx, dz), (-wx, wz1), (wx, wz1), (wx, dz), (x1, dz), (x1, H), (x0, H)], [], .02, pl, (0, WY + .01, 0), .0005, uv=2)
    for a, b in ((x0, -wx), (wx, x1)): box('line', (b - a, .003, .014), ((a + b) / 2, WY - .001, dz), MATS['dadoline'], 0)
    # reveal, sill, casements
    rv = .20; W = MATS['white']
    # the lining stands 4 mm proud of the wall: flush, the two would flicker through each other (tools/zfight.py)
    for s in (-1, 1): box('reveal', (.026, rv + .004, wz1 - .003 - wz0), (s * (wx + .010), WY + rv / 2 - .002, (wz0 + wz1 - .003) / 2), W, 0)
    box('reveal_t', (2 * wx + .046, rv + .004, .026), (0, WY + rv / 2 - .002, wz1 + .010), W, 0); box('sill', (2 * wx + .16, rv + .07, .032), (0, WY + rv / 2 - .035, wz0 - .012), W, .008, 3)
    fy = WY + .15
    for s in (-1, 1):
        cx = s * wx / 2; o = rrect(-wx / 2 + .004, 0, wx / 2 - .004, wz1 - wz0, .003); b = .052
        plate('casement', o, [rrect(-wx / 2 + b, .06, wx / 2 - b, .86, .002), rrect(-wx / 2 + b, .90, wx / 2 - b, wz1 - wz0 - b, .002)], .042, W, (cx, fy, wz0), .004)
    box('mullion', (.03, .02, wz1 - wz0), (0, fy - .028, (wz0 + wz1) / 2), W, .004); box('catch', (.018, .014, .10), (0, fy - .045, wz0 + .5), MATS['brass'], .004); box('catch2', (.014, .03, .014), (0, fy - .06, wz0 + .545), MATS['brass'], .004)
    # left wall and its door, a stub of hall behind it
    dy0, dy1, dh = -1.75, -.93, 2.02
    def wall(name, pts, m, x=x0 - .01): plate(name, pts, [], .02, m, (0, 0, 0), .0005, uv=2).data.transform(Matrix.Translation((x, 0, 0)) @ Matrix.Rotation(math.pi / 2, 4, 'Z'))
    wall('wl_lo', [(y0, 0), (dy0, 0), (dy0, dz), (y0, dz)], da); wall('wl_lo2', [(dy1, 0), (WY, 0), (WY, dz), (dy1, dz)], da); wall('wl_up', [(y0, dz), (dy0, dz), (dy0, dh), (dy1, dh), (dy1, dz), (WY, dz), (WY, H), (y0, H)], pl)
    for a, b in ((y0, dy0), (dy1, WY)): box('line2', (.003, b - a, .014), (x0 + .001, (a + b) / 2, dz), MATS['dadoline'], 0)
    for y in (dy0, dy1): box('jamb', (.054, .073, dh - .003), (x0 + .005, y + (.0335 if y > dy0 else -.0335), (dh - .003) / 2), W, .004)
    box('lintel', (.054, dy1 - dy0 + .14, .083), (x0 + .005, (dy0 + dy1) / 2, dh + .0385), W, .004)
    for n, sz, at in (('h1', (.02, 1.4, 2.4), (-3.1, -1.34, 1.2)), ('h2', (1.1, .02, 2.4), (-2.56, -.62, 1.2)), ('h3', (1.1, .02, 2.4), (-2.56, -2.05, 1.2)), ('h4', (1.1, 1.45, .02), (-2.56, -1.34, 2.4))): box(n, sz, at, MATS['hall'], 0)
    wall('wr_lo', [(y0, 0), (WY, 0), (WY, dz), (y0, dz)], da, x1 + .01); wall('wr_up', [(y0, dz), (WY, dz), (WY, H), (y0, H)], pl, x1 + .01)
    box('line3', (.003, WY - y0, .014), (x1 - .001, (WY + y0) / 2, dz), MATS['dadoline'], 0)
    plate('wall_back', [(x0, 0), (x1, 0), (x1, H), (x0, H)], [], .02, pl, (0, y0 - .01, 0), .0005, uv=2)
    box('floor', (5.2, 3.8, .02), (-.6, -.8, -.01), MATS['floor'], 0, uv=1.3); box('ceiling', (4.1, 3.7, .02), (0, -.8, H + .01), pl, 0, uv=2)
    for n, sz, at in (('sk1', (4, .018, .11), (0, WY - .009, .055)), ('sk2', (.018, WY - dy1 - .07, .11), (x0 + .009, (WY + dy1 + .07) / 2, .055)), ('sk3', (.018, 3.6, .11), (x1 - .009, -.8, .055))): box(n, sz, at, W, .005)
    # the door swings from its hinge (nearer the window)
    d = [plate('door', rrect(0, 0, dy1 - dy0 - .008, dh - .006, .002), [rrect(.11, .95, .70, 1.88, .004), rrect(.11, .16, .70, .82, .004)], .042, W, (0, 0, 0), .003, 'dyn')]
    for z0, z1 in ((.95, 1.88), (.16, .82)): d.append(plate('dp', rrect(.10, z0 - .01, .71, z1 + .01, .002), [], .016, W, (0, 0, 0), .003, 'dyn')); d.append(plate('dq', rrect(.15, z0 + .04, .66, z1 - .04, .002), [], .026, W, (0, 0, 0), .008, 'dyn'))
    for s in (-1, 1): d.append(tube('dh', [(.755, s * .02, 1.0), (.755, s * .06, 1.0), (.73, s * .066, 1.0), (.65, s * .066, 1.0)], .0085, MATS['brass'], 'dyn'))
    door = join(d, 'door', 'dyn'); door.data.transform(Matrix.Rotation(-math.pi / 2, 4, 'Z')); door.matrix_world = Matrix.Translation((x0 - .012, dy1 - .004, .003))
    # curtains on a rod
    tube('rod', [(-1.22, WY - .07, 2.42), (1.22, WY - .07, 2.42)], .011, MATS['brass'], smooth=False)
    for s in (-1, 1):
        bm = bmesh.new(); nu, nv = 120, 24; vs = []
        for j in range(nv + 1):
            z = .86 + (2.39 - .86) * j / nv; k = j / nv; vs.append([])
            for i in range(nu + 1):
                u = i / nu; wd = .40 + .05 * (1 - k) ** 2; x = s * (.70 + u * wd); ph = u * 2 * math.pi * 7; amp = .026 + .010 * math.sin(3 * k + i * .02)
                vs[-1].append(bm.verts.new((x + .012 * math.sin(ph * 2 + k * 2), WY - .075 + amp * math.sin(ph + .5 * math.sin(k * 4 + u * 5)), z)))
        uv = bm.loops.layers.uv.new('UVMap')
        for j in range(nv):
            for i in range(nu):
                f = bm.faces.new((vs[j][i], vs[j][i+1], vs[j+1][i+1], vs[j+1][i]))
                for l, (a, b) in zip(f.loops, ((i, j), (i+1, j), (i+1, j+1), (i, j+1))): l[uv].uv = (a / nu * 1.5, b / nv * 2.2)
        c = obj('curtain', bm, MATS['curtain'], angle=2); mo = c.modifiers.new('s', 'SOLIDIFY'); mo.thickness = .003; dg = C.evaluated_depsgraph_get(); me = D.meshes.new_from_object(c.evaluated_get(dg)); c.modifiers.clear(); c.data = me

def desk():
    o = MATS['oak']; box('desktop', (1.86, .86, .034), (-.04, .50, DT - .017), o, .007, 3, uv=.95)
    dr = lambda x, z, h: (box('front', (.345, .018, h), (x, .125, z), o, .005, 2, uv=.7), lathe('pull', [(0, .02), (.011, .018), (.0125, .012), (.006, .006), (.006, 0)], (x, .116, z), MATS['brass'], 24, axis='y'))
    for x in (-.755, .675):
        for s in (-1, 1): box('side', (.018, .74, .64), (x + s * .181, .505, .39), o, .003, uv=.7, grain='z')
        box('pback', (.36, .012, .64), (x, .87, .39), o, .002, uv=.7); box('plinth', (.36, .70, .05), (x, .52, .04), MATS['dark'], .003)
        for z, h in ((.42, .20), (.20, .22)): dr(x, z, h)
        box('rail', (.345, .02, .010), (x, .14, .528), o, .002)
    dr(-.755, .624, .178)
    # the top right drawer opens: the code pads live in it
    w, dp, h = .336, .60, .12; x, z = .675, .624; q = [box('drawer', (.345, .018, .178), (0, 0, 0), o, .005, 2, 'dyn', uv=.7), lathe('pull2', [(0, .02), (.011, .018), (.0125, .012), (.006, .006), (.006, 0)], (0, -.009, 0), MATS['brass'], 24, 'dyn', axis='y')]
    for s in (-1, 1): q.append(box('ds', (.010, dp, h), (s * (w / 2 - .005), dp / 2, -.02), o, .001, 1, 'dyn', uv=.7, grain='y'))
    q += [box('db', (w, .010, h), (0, dp, -.02), o, .001, 1, 'dyn', uv=.7), box('dbot', (w, dp, .006), (0, dp / 2, -.078), MATS['green'], 0, 1, 'dyn')]
    q.append(box('tin', (.15, .20, .032), (-.075, .15, -.058), MATS['tin'], .008, 3, 'dyn', rot=(0, 0, .12)))
    for i in range(3): q.append(box('otp', (.085, .115, .014), (.085, .12 + .004 * i, -.068 + .0145 * i), MATS['card' if i % 2 else 'paper'], .001, 1, 'dyn', rot=(0, 0, -.1 + .09 * i)))
    q.append(tube('pencil2', [(.05, .26, -.071), (.13, .30, -.071)], .0036, MATS['lampred'], 'dyn', 8, False)); join(q, 'drawer', 'dyn').matrix_world = Matrix.Translation((x, .125, z))
    # radiator under the window
    for i in range(12): box('fin', (.045, .10, .58), (-.46 + i * .062, .945, .42), MATS['iron'], .02, 4)

def props():
    # writing slope with the copy pad on it
    a = .16; cx, cy = .335, .335; box('slope', (.225, .285, .010), (cx, cy, DT + .029), MATS['walnut'], .003, 2, rot=(a, 0, 0), uv=.5); box('slope_f', (.20, .012, .045), (cx, cy + .118, DT + .0225), MATS['walnut'], .002, uv=.5)
    M = Matrix.Translation((cx, cy, DT + .029)) @ Matrix.Rotation(a, 4, 'X'); 
    pad = box('padblock', (.150, .212, .012), (0, 0, .011), MATS['paper'], .0008, 1); pad.data.transform(M); s = box('padback', (.152, .214, .002), (0, 0, .0055), MATS['card'], .0004, 1); s.data.transform(M)
    f = plane('pad_face', .150, .212, (0, 0, 0), mat('padpaper', 'efe6cd', .9), rot=(0, 0, 0)); f.matrix_world = M @ Matrix.Translation((0, 0, .0174))
    for i in range(17): t = tube('coil', [(-.068 + i * .0085, .103, .004), (-.068 + i * .0085, .111, .010), (-.068 + i * .0085, .108, .020), (-.068 + i * .0085, .099, .0185)], .0007, MATS['chrome'], seg=4); t.data.transform(M)
    # the ledger
    M = Matrix.Translation((.625, .335, DT)) @ Matrix.Rotation(-.16, 4, 'Z')
    for o in (box('led1', (.205, .29, .004), (0, 0, .002), MATS['ledger'], .0015), box('led2', (.205, .29, .004), (0, 0, .034), MATS['ledger'], .0015), box('led3', (.196, .278, .030), (.002, 0, .018), MATS['paper'], .001), box('led4', (.036, .292, .040), (-.092, 0, .018), MATS['ledgerred'], .008, 3)): o.data.transform(M)
    for sx, sy in ((1, 1), (1, -1)): o = plate('corner', [(.104, sy * .147), (.104, sy * .105), (.062, sy * .147)][::sy], [], .0048, MATS['ledgerred'], (0, 0, 0), .0004, stand=False); o.data.transform(M @ Matrix.Translation((0, 0, .034)))
    plate('label', rrect(-.05, -.032, .06, .032, .004), [], .001, MATS['paper'], (0, 0, 0), .0002, stand=False).data.transform(M @ Matrix.Translation((.012, .05, .0365)))
    f = plane('ledger_label', .108, .060, (0, 0, 0), MATS['padpaper'], rot=(0, 0, 0)); f.matrix_world = M @ Matrix.Translation((.017, .05, .0373))
    # the set's instruction manual, by his left hand
    M = Matrix.Translation((-.60, .215, DT)) @ Matrix.Rotation(.13, 4, 'Z')
    for o in (box('man1', (.112, .158, .005), (0, 0, .0025), MATS['paper'], .0006, 1), box('man2', (.114, .160, .0008), (0, 0, .0056), MATS['green'], .0003, 1)): o.data.transform(M)
    f = plane('manual_face', .114, .160, (0, 0, 0), MATS['padpaper'], rot=(0, 0, 0)); f.matrix_world = M @ Matrix.Translation((0, 0, .0062))
    # desk lamp: heavy base, bent arm, enamel shade over the pad
    bx, by = .565, .70; r = MATS['lampred']; lathe('lbase', [(0, .030), (.02, .030), (.03, .022), (.075, .014), (.088, .006), (.088, 0), (0, 0)], (bx, by, DT), r, 56)
    tube('larm', [(bx, by, DT + .02), (bx, by, DT + .18), (bx, by + .03, DT + .38), (bx - .005, by + .01, DT + .57), (bx - .04, by - .12, DT + .66), (bx - .075, by - .275, DT + .615)], .0075, MATS['brass'], seg=16)
    shade_at = (bx - .09, by - .31, DT + .470); prof = [(.022, .118), (.030, .120), (.046, .112), (.075, .092), (.104, .058), (.120, .020), (.125, 0), (.1235, -.0015), (.118, .020), (.102, .056), (.073, .089), (.045, .108), (.024, .112)]
    s = lathe('shade', prof, shade_at, r, 72, rot=TILT); s.data.materials.append(MATS['lampin'])
    mid = Vector(shade_at)
    for p in s.data.polygons:
        c = p.center - mid; p.material_index = 1 if p.normal.dot(Vector((c.x, c.y, c.z - .02))) < 0 else 0
    lathe('lneck', [(.0, .155), (.016, .152), (.020, .140), (.022, .112), (0, .11)], shade_at, MATS['brass'], 28, rot=TILT)
    lathe('bulb', [(0, -.004), (.016, .002), (.026, .018), (.028, .034), (.020, .056), (.013, .075), (.013, .10)], shade_at, mat('bulb', 'fff2d8', .3, emit='ffd9a0', ek=0), 28, 'dyn', rot=TILT)
    # pocket watch on its stand, a mug, the card index, the aerial switch, a cactus on the sill
    wx, wy = .245, .585; lathe('wstand', [(0, .012), (.026, .010), (.032, .004), (.032, 0), (0, 0)], (wx, wy, DT), MATS['walnut'], 40); tube('wpost', [(wx, wy + .012, DT + .008), (wx, wy + .014, DT + .07), (wx, wy + .008, DT + .092), (wx, wy - .004, DT + .090)], .0022, MATS['brass'])
    M = Matrix.Translation((wx, wy - .004, DT + .056)) @ Matrix.Rotation(-.16, 4, 'X'); wt = [lathe('watchcase', [(0, -.005), (.018, -.004), (.0245, .001), (.026, .004), (.0245, .0072), (.0225, .008)], (0, 0, 0), MATS['brass'], 56, axis='y'), lathe('crown', [(0, .008), (.0042, .008), (.0042, .002), (.002, 0), (.002, -.003)], (0, 0, .029), MATS['brass'], 18)]
    bow = tube('bow', [(.0045 * math.cos(q) * 1.4, 0, .037 + .0062 * math.sin(q)) for q in np.linspace(-1.2, 4.35, 16)], .0009, MATS['brass'], seg=8); wt.append(bow)
    for o in wt: o.data.transform(M)
    f = disc('watch_face', .0226, (0, 0, 0), MATS['screen']); f.matrix_world = M @ Matrix.Translation((0, -.0068, 0))
    m = (.60, .66, DT); lathe('mug', [(0, .004), (.034, .004), (.037, .008), (.0385, .07), (.0405, .084), (.0415, .0845), (.0418, .083), (.040, .070), (.0395, .006), (.037, 0), (0, 0)], m, MATS['china'], 56); lathe('mugrim', [(.0405, .0835), (.0418, .0848), (.0428, .0835), (.0424, .080)], m, MATS['chinablue'], 56); lathe('coffee', [(0, .066), (.0384, .066)], m, MATS['coffee'], 40)
    tube('mugh', [(m[0] + .036, m[1], m[2] + .066), (m[0] + .062, m[1] - .004, m[2] + .066), (m[0] + .068, m[1] - .006, m[2] + .042), (m[0] + .058, m[1] - .004, m[2] + .020), (m[0] + .037, m[1], m[2] + .018)], .0052, MATS['china'])
    M = Matrix.Translation((-.735, .56, DT)) @ Matrix.Rotation(.22, 4, 'Z'); parts = [box('ci_b', (.20, .28, .008), (0, 0, .004), MATS['walnut'], .002, uv=.5), box('ci_f', (.20, .010, .092), (0, -.135, .046), MATS['walnut'], .003, uv=.5), box('ci_k', (.20, .010, .125), (0, .135, .062), MATS['walnut'], .003, uv=.5)] + [box('ci_s', (.010, .27, .092), (s * .095, 0, .046), MATS['walnut'], .003, uv=.5, grain='y') for s in (-1, 1)]
    for i in range(30): parts.append(box('card_', (.174, .0014, .098 + .004 * rnd.random()), (0, -.118 + i * .0080, .060), MATS['card' if i % 6 == 0 else 'paper'], 0, rot=(-.10 - .02 * rnd.random(), 0, 0)))
    for i in range(5): parts.append(box('tab_', (.030, .0016, .014), (-.066 + i * .033, -.110 + i * .048, .117), MATS['ledgerred' if i % 2 else 'green'], .0004, 1, rot=(-.12, 0, 0)))
    parts.append(plate('ci_plate', rrect(-.034, .030, .034, .058, .002), [], .0015, MATS['brass'], (0, -.1412, 0), .0004)); [o.data.transform(M) for o in parts]
    M = Matrix.Translation((-.70, .285, DT)) @ Matrix.Rotation(.30, 4, 'Z'); parts = [box('ae', (.125, .085, .055), (0, 0, .0275), MATS['bakelite'], .006, 3), plate('ae_top', rrect(-.055, -.036, .055, .036, .004), [], .0015, MATS['alu'], (0, 0, .0555), .0004, stand=False)]; [o.data.transform(M) for o in parts]
    k = knob('aerial_knob', (0, 0, 0), .014, .014, 12, .002, face='bakelite'); k.data.transform(Matrix.Rotation(-math.pi / 2, 4, 'X')); k.matrix_world = M @ Matrix.Translation((0, -.004, .0565))
    f = plane('aerial_print', .110, .072, (0, 0, 0), MATS['screen'], rot=(0, 0, 0)); f.matrix_world = M @ Matrix.Translation((0, 0, .0566))
    tube('wire1', [(-.72, .325, DT + .03), (-.74, .37, DT + .02), (-.62, .42, DT + .003), (-.56, .50, DT + .003), (-.55, .74, DT + .003), (-.40, .80, DT + .02), (-.36, .78, DT + .08), (-.36, .742, DT + .09)], .0022, MATS['dark']); tube('wire2', [(-.76, .31, DT + .03), (-.86, .40, DT + .004), (-.90, .70, DT + .004), (-.80, .88, DT + .006), (-.69, .915, .87), (-.655, .917, 1.0), (-.648, .936, 1.0275), (-.62, 1.02, 1.0262), (-.60, 1.10, 1.0262), (-.595, 1.15, 1.028)], .0018, MATS['leather'])
    c = (.50, 1.075, 1.026); lathe('pot', [(0, 0), (.030, 0), (.040, .058), (.044, .060), (.044, .072), (.039, .072), (.037, .060), (0, .058)], c, MATS['clay'], 40); lathe('soil', [(0, .061), (.038, .061)], c, MATS['soil'], 24)
    bm = bmesh.new(); n, q = 80, 18; rows = []
    for j in range(q + 1):
        t = j / q; rr = .026 * math.sin(math.pi * (.12 + .88 * t)) ** .55 if j < q else 0; rows.append([bm.verts.new((rr * (1 - .16 * (.5 + .5 * math.cos(10 * 2 * math.pi * k / n))) * math.cos(2 * math.pi * k / n), rr * (1 - .16 * (.5 + .5 * math.cos(10 * 2 * math.pi * k / n))) * math.sin(2 * math.pi * k / n), .058 + .085 * t)) for k in range(n)])
    for r0, r1 in zip(rows, rows[1:]):
        for k in range(n): bm.faces.new((r0[k], r0[(k+1) % n], r1[(k+1) % n], r1[k]))
    place(obj('cactus', bm, MATS['cactus'], angle=1.5), c)
    box('rug', (2.1, 1.35, .008), (.05, -.45, .004), MATS['rug'], .003, 2, uv=1.35)
    # notice board and the UTC clock on the window wall
    bx, bz, bw, bh = 1.44, 1.66, .74, .56; plate('boardframe', rrect(-bw / 2, -bh / 2, bw / 2, bh / 2, .004), [rrect(-bw / 2 + .022, -bh / 2 + .022, bw / 2 - .022, bh / 2 - .022, .001)], .024, MATS['oak'], (bx, WY - .012, bz), .003, uv=.6); box('cork', (bw - .04, .008, bh - .04), (bx, WY - .006, bz), MATS['cork'], 0, uv=.4)
    plane('board_face', .40, .46, (bx - .10, WY - .0125, bz), MATS['padpaper']); box('note', (.13, .0008, .17), (bx + .215, WY - .0118, bz + .10), MATS['card'], 0, rot=(0, .05, 0)); box('note2', (.15, .0008, .11), (bx + .21, WY - .0118, bz - .12), MATS['paper'], 0, rot=(0, -.06, 0))
    for x, z in ((-.10, .215), (.215, .175), (.21, -.075)): lathe('pin', [(0, .012), (.005, .010), (.003, .005), (.006, 0)], (bx + x, WY - .012, bz + z), MATS['lampred'], 16, axis='y')
    cx, cz = -1.36, 1.92; lathe('clockcase', [(.150, 0), (.160, .012), (.160, .038), (.150, .046), (.142, .044), (.140, .030)], (cx, WY, cz), MATS['bakelite'], 72, axis='y'); disc('clock_face', .142, (cx, WY - .030, cz), MATS['screen'])
    # bookcase by the door wall
    x, y0, y1 = -1.86, -.55, .35; W = MATS['walnut']
    for y in (y0, y1): box('bs', (.27, .022, 1.75), (x, y, .875), W, .003, uv=.8, grain='z')
    box('bb', (.012, y1 - y0, 1.75), (x - .125, (y0 + y1) / 2, .875), W, 0, uv=.8, grain='y')
    cols = ['5b1f1a', '233247', '3c4a35', '6b5a3a', '8a7a55', '2b211b', '9a4a2a', '41545a', 'b09a6a', '4a2c3a']
    for i, z in enumerate((.06, .40, .74, 1.08, 1.42, 1.74)):
        box('shelf', (.265, y1 - y0, .022), (x, (y0 + y1) / 2, z), W, .003, uv=.8, grain='y')
        if i == 5: break
        y = y0 + .02
        while y < y1 - .06:
            if rnd.random() < .10: y += .03 + .10 * rnd.random(); continue
            t = .018 + .030 * rnd.random(); h = .19 + .08 * rnd.random(); c = cols[rnd.integers(len(cols))]
            if y + t > y1 - .015: break
            box('book', (.15 + .04 * rnd.random(), t, h), (x + .02, y + t / 2, z + .011 + h / 2), mat('book' + c, c, .75), .003, 2, rot=(-.10 if rnd.random() < .08 else 0, 0, 0)); y += t + .0015
    # hat stand by the door
    hx, hy = -1.70, -.72; tube('hs', [(hx, hy, .02), (hx, hy, 1.78)], .016, MATS['walnut'], smooth=False)
    for k in range(3): a = k * 2.094 + .4; tube('hl', [(hx, hy, .16), (hx + .10 * math.cos(a), hy + .10 * math.sin(a), .10), (hx + .19 * math.cos(a), hy + .19 * math.sin(a), .012)], .012, MATS['walnut'])
    for k in range(4): a = k * 1.571 + .7; tube('hh', [(hx, hy, 1.70), (hx + .09 * math.cos(a), hy + .09 * math.sin(a), 1.66), (hx + .13 * math.cos(a), hy + .13 * math.sin(a), 1.72), (hx + .11 * math.cos(a), hy + .11 * math.sin(a), 1.78)], .008, MATS['walnut'])

def chair():
    w = MATS['walnut']; q = [box('chair', (.43, .42, .035), (0, 0, .455), w, .014, 4, 'dyn', uv=.7)]
    for sx in (-1, 1):
        q.append(tube('cl', [(sx * .175, .165, .44), (sx * .19, .19, 0)], .017, w, 'dyn', smooth=False, taper=[1, .72]))
        q.append(tube('cb', [(sx * .185, -.235, 0), (sx * .175, -.18, .44), (sx * .180, -.20, .70), (sx * .190, -.265, .93)], .017, w, 'dyn', taper=[.75, 1, 1, .8]))
        q.append(tube('cr', [(sx * .182, .17, .20), (sx * .182, -.20, .20)], .010, w, 'dyn', smooth=False))
    for z, d, h in ((.88, -.250, .075), (.74, -.212, .035), (.64, -.196, .035)):
        q.append(tube('cs', [(-.186, d, z), (-.09, d - .026, z + .006), (.09, d - .026, z + .006), (.186, d, z)], .011, w, 'dyn')); q[-1].data.transform(Matrix.Translation((0, 0, z)) @ Matrix.Diagonal((1, 1, h / .022, 1)) @ Matrix.Translation((0, 0, -z)))
    join(q, 'chair', 'dyn').matrix_world = Matrix.Translation((.02, -.32, 0))

def pen():
    q = [lathe('pen', [(0, 0), (.0007, .0008), (.0010, .006), (.0036, .016), (.0044, .030), (.0048, .06), (.0047, .125), (.0030, .138), (0, .140)], (0, 0, 0), MATS['bakelite'], 24, 'dyn'), lathe('pr', [(.0049, .066), (.0053, .067), (.0053, .070), (.0049, .071)], (0, 0, 0), MATS['brass'], 24, 'dyn'), lathe('pn', [(0, -.0003), (.0009, .001), (.0013, .006), (.0037, .0155)], (0, 0, 0), MATS['brass'], 16, 'dyn')]
    join(q, 'pen', 'dyn')

def lights(lamp=True, day=False):
    if lamp:
        l = D.objects.new('Lamp', D.lights.new('Lamp', 'POINT')); C.scene.collection.objects.link(l); l.location = LAMP; l.data.energy = 30; l.data.color = (1, .72, .42); l.data.shadow_soft_size = .028
        f = D.objects.new('Fill', D.lights.new('Fill', 'POINT')); C.scene.collection.objects.link(f); f.location = (1.35, -1.75, 1.75); f.data.energy = 13; f.data.color = (1, .70, .42); f.data.shadow_soft_size = .16
    a = D.objects.new('Sky', D.lights.new('Sky', 'AREA')); C.scene.collection.objects.link(a); a.data.shape = 'RECTANGLE'; a.data.size, a.data.size_y = 1.30, 1.21; a.location = (0, WY + .24, 1.635); a.rotation_euler = (math.pi / 2, 0, 0); a.rotation_euler = Vector((0, -1, -.25)).to_track_quat('-Z', 'Y').to_euler(); a.data.energy = 60 if day else 1.2; a.data.color = (.86, .93, 1) if day else (.45, .6, 1)
    return a

def build():
    reset(); materials(); shell(); desk(); radio(); props(); chair(); pen()

if __name__ == '__main__' and '--shot' in sys.argv:
    out = pathlib.Path(sys.argv[sys.argv.index('--shot') + 1]); build(); lights(True, 'day' in sys.argv); gpu(48); C.scene.view_settings.view_transform = 'AgX'
    ob = D.objects['bulb']; b = MATS['bulb'].node_tree.nodes['Principled BSDF']; b.inputs['Emission Strength'].default_value = 6
    views = {'desk': ((-.01, -.24, 1.23), (-.055, .50, .965), 24.5), 'room': ((1.62, -1.75, 1.58), (-.12, .35, .95), 26), 'close': ((-.17, -.10, 1.05), (-.17, .446, .925), 30)}
    for v in [x for x in views if x in sys.argv] or views:
        camera(*views[v]); shot(out / f'{v}.jpg'); print('shot', v)
