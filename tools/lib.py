"""Modelling helpers shared by the Blender scripts."""
import bpy, bmesh, math, json, pathlib
import numpy as np
from mathutils import Vector, Matrix, Euler
ROOT = pathlib.Path(__file__).parent.parent
TEX = ROOT / 'assets/tex'
C, D = bpy.context, bpy.data
def js(path):
    s = (ROOT / path).read_text(); return json.loads(s[s.index('{', s.index('export default')):s.rindex('}') + 1])
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    C.scene.unit_settings.system = 'METRIC'
def hexc(h):
    c = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]; return tuple(((v + .055) / 1.055) ** 2.4 if v > .04045 else v / 12.92 for v in c) + (1,)
MATS = {}
def mat(name, color='808080', rough=.6, metal=0, tex=None, nrm=None, nk=1.0, coat=0, sheen=0, emit=None, ek=0, alpha=1, ior=None):
    if name in MATS: return MATS[name]
    m = D.materials.new(name); m.use_nodes = True; nt = m.node_tree; b = nt.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = hexc(color); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    b.inputs['Coat Weight'].default_value = coat; b.inputs['Coat Roughness'].default_value = .12; b.inputs['Sheen Weight'].default_value = sheen
    if alpha < 1: b.inputs['Alpha'].default_value = alpha
    if emit: b.inputs['Emission Color'].default_value = hexc(emit); b.inputs['Emission Strength'].default_value = ek
    def img(f, data):
        n = nt.nodes.new('ShaderNodeTexImage'); n.image = D.images.load(str(TEX / f'{f}.jpg'), check_existing=True)
        if data: n.image.colorspace_settings.name = 'Non-Color'
        return n
    if tex: nt.links.new(img(tex, False).outputs['Color'], b.inputs['Base Color'])
    if nrm:
        nm = nt.nodes.new('ShaderNodeNormalMap'); nm.inputs['Strength'].default_value = nk
        nt.links.new(img(nrm, True).outputs['Color'], nm.inputs['Color']); nt.links.new(nm.outputs['Normal'], b.inputs['Normal'])
    MATS[name] = m; return m
def link(ob, col='static'):
    c = D.collections.get(col)
    if not c: c = D.collections.new(col); C.scene.collection.children.link(c)
    for x in list(ob.users_collection): x.objects.unlink(ob)
    c.objects.link(ob); return ob
def obj(name, bm, m, col='static', smooth=True, angle=.6):
    me = D.meshes.new(name); bm.normal_update(); bm.to_mesh(me); bm.free()
    ob = D.objects.new(name, me); link(ob, col)
    for x in (m if isinstance(m, (list, tuple)) else [m]): me.materials.append(x)
    if smooth: shade(ob, angle)
    return ob
def shade(ob, angle=.6):
    me = ob.data; me.shade_smooth(); me.set_sharp_from_angle(angle=angle)
def uvbox(ob, scale=1.0, grain='x', off=None):
    """Box-map UVs in metres/scale; grain is the axis the texture's x runs along."""
    me = ob.data; uv = me.uv_layers.get('UVMap') or me.uv_layers.new(name='UVMap'); o = off or (hash(ob.name) % 97 / 97, hash(ob.name[::-1]) % 89 / 89)
    ax = 'xyz'.index(grain)
    for p in me.polygons:
        n = [abs(c) for c in p.normal]; k = n.index(max(n)); a, b = [i for i in range(3) if i != k]
        if b == ax: a, b = b, a
        for li in p.loop_indices:
            v = me.vertices[me.loops[li].vertex_index].co; uv.data[li].uv = (v[a] / scale + o[0], v[b] / scale + o[1])
    return ob
def box(name, size, at, m, bev=.004, seg=2, col='static', rot=None, uv=1.0, grain='x', origin=False):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1); bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bev: bmesh.ops.bevel(bm, geom=bm.edges[:], offset=min(bev, min(size) * .49), segments=seg, profile=.5, affect='EDGES')
    ob = obj(name, bm, m, col); uvbox(ob, uv, grain); place(ob, at, rot, origin); return ob
def place(ob, at, rot=None, origin=False):
    M = Matrix.Translation(at) @ (Euler(rot).to_matrix().to_4x4() if rot else Matrix())
    if origin: ob.matrix_world = M
    else: ob.data.transform(M)
    return ob
def lathe(name, prof, at, m, seg=48, col='static', rot=None, origin=False, uv=.5, angle=.7, axis='z', arc=2 * math.pi):
    """Turn a profile [(r, h), ...] round an axis."""
    bm = bmesh.new(); vs = [bm.verts.new((r, 0, h)) for r, h in prof]; es = [bm.edges.new((vs[i], vs[i+1])) for i in range(len(vs) - 1)]
    bmesh.ops.spin(bm, geom=vs + es, cent=(0, 0, 0), axis=(0, 0, 1), angle=arc, steps=seg, use_merge=arc > 6.28)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = obj(name, bm, m, col, angle=angle)
    if axis == 'y': ob.data.transform(Matrix.Rotation(math.pi / 2, 4, 'X'))   # the profile's height points at -y, out of a panel
    uvbox(ob, uv); place(ob, at, rot, origin); return ob
def rrect(x0, y0, x1, y1, r=.004, n=6):
    r = min(r, (x1 - x0) / 2 - 1e-5, (y1 - y0) / 2 - 1e-5); out = []
    for cx, cy, a in ((x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180), (x1 - r, y0 + r, 270)):
        out += [(cx + r * math.cos(math.radians(a + 90 * k / n)), cy + r * math.sin(math.radians(a + 90 * k / n))) for k in range(n + 1)]
    return out
def circ(x, y, r, n=40): return [(x + r * math.cos(2 * math.pi * k / n), y + r * math.sin(2 * math.pi * k / n)) for k in range(n)]
def plate(name, outer, holes, depth, m, at=(0, 0, 0), bev=.001, col='static', stand=True, uv=1.0, grain='x', rot=None, origin=False):
    """A flat sheet cut to an outline with holes. stand=True stands it up facing -y."""
    cu = D.curves.new(name, 'CURVE'); cu.dimensions = '2D'; cu.fill_mode = 'BOTH'; cu.extrude = depth / 2 - bev; cu.bevel_depth = bev; cu.bevel_resolution = 2; cu.offset = -bev
    for pts in [outer] + holes:
        sp = cu.splines.new('POLY'); sp.points.add(len(pts) - 1); sp.use_cyclic_u = True
        for p, q in zip(sp.points, pts): p.co = (q[0], q[1], 0, 1)
    t = D.objects.new(name, cu); C.scene.collection.objects.link(t); dg = C.evaluated_depsgraph_get(); me = D.meshes.new_from_object(t.evaluated_get(dg)); D.objects.remove(t)
    ob = D.objects.new(name, me); link(ob, col); me.materials.clear(); me.materials.append(m)
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6); bm.to_mesh(me); bm.free()
    if stand: me.transform(Matrix.Rotation(math.pi / 2, 4, 'X'))
    shade(ob); uvbox(ob, uv, grain); place(ob, at, rot, origin); return ob
def tube(name, pts, r, m, col='static', seg=12, smooth=True, taper=None, uv=.3, caps=True):
    cu = D.curves.new(name, 'CURVE'); cu.dimensions = '3D'; cu.bevel_depth = r; cu.bevel_resolution = seg // 4; cu.use_fill_caps = caps; cu.resolution_u = 10
    sp = cu.splines.new('NURBS' if smooth else 'POLY'); sp.points.add(len(pts) - 1)
    for i, (p, q) in enumerate(zip(sp.points, pts)): p.co = (*q, 1); p.radius = taper[i] if taper else 1
    sp.use_endpoint_u = True; sp.order_u = 3
    t = D.objects.new(name, cu); C.scene.collection.objects.link(t); dg = C.evaluated_depsgraph_get(); me = D.meshes.new_from_object(t.evaluated_get(dg)); D.objects.remove(t)
    ob = D.objects.new(name, me); link(ob, col); me.materials.clear(); me.materials.append(m); shade(ob, 1.0); uvbox(ob, uv); return ob
def plane(name, w, h, at, m, col='dyn', rot=(math.pi / 2, 0, 0), origin=True):
    """A canvas for the browser to draw on: UV 0..1, facing -y unless turned."""
    bm = bmesh.new(); vs = [bm.verts.new((x * w, y * h, 0)) for x, y in ((-.5, -.5), (.5, -.5), (.5, .5), (-.5, .5))]; f = bm.faces.new(vs); uv = bm.loops.layers.uv.new('UVMap')
    for l, c in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))): l[uv].uv = c
    ob = obj(name, bm, m, col, smooth=False); place(ob, at, rot, origin); return ob
def join(obs, name, col='static'):
    for o in C.scene.objects: o.select_set(False)
    for o in obs: o.select_set(True)
    C.view_layer.objects.active = obs[0]; bpy.ops.object.join(); o = C.view_layer.objects.active; o.name = o.data.name = name; return link(o, col)
def gpu(samples=64):
    s = C.scene; s.render.engine = 'CYCLES'; p = C.preferences.addons['cycles'].preferences; p.compute_device_type = 'METAL'; p.get_devices()
    for d in p.devices: d.use = d.type == 'METAL'
    s.cycles.device = 'GPU'; s.cycles.samples = samples; s.cycles.use_denoising = True
def camera(eye, at, lens=28, w=960, h=540):
    c = D.objects.new('Cam', D.cameras.new('Cam')); C.scene.collection.objects.link(c); c.location = eye; c.rotation_euler = (Vector(at) - Vector(eye)).to_track_quat('-Z', 'Y').to_euler(); c.data.lens = lens; c.data.clip_start = .02
    C.scene.camera = c; C.scene.render.resolution_x, C.scene.render.resolution_y = w, h; return c
def shot(path): C.scene.render.image_settings.file_format = 'JPEG'; C.scene.render.filepath = str(path); bpy.ops.render.render(write_still=True)
