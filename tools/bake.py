"""Bake the light and export the room:
    Blender -b --factory-startup -P tools/bake.py            (about two minutes on an M3)
Three light layers (day, lamp, glow) are baked for two atlases (near: the desk and what is on it;
far: the rest), so the browser can mix daylight, lamplight and the dial's glow at any hour."""
import sys, pathlib; sys.path.insert(0, str(pathlib.Path(__file__).parent))
from room import *
import time
A = ROOT / 'assets'; SIZE = 2048; quick = '--quick' in sys.argv; SPP = 24 if quick else 220
build()
def near(o):
    b = [o.matrix_world @ Vector(c) for c in o.bound_box]; z = min(v.z for v in b); y = min(v.y for v in b); x = [v.x for v in b]
    return z > .70 and y > -.05 and max(x) < 1.0 and min(x) > -1.02 and max(v.y for v in b) < 1.02 or o.name.startswith(('pot', 'soil', 'cactus', 'sill', 'desktop'))
SCALE = {'near_day': 4, 'far_day': 2.5, 'near_lamp': 8, 'far_lamp': 1.5, 'near_glow': .8}; sets = {'near': [], 'far': []}
for o in list(D.collections['static'].objects): sets['near' if near(o) else 'far'].append(o)
sets = {k: join(v, 'room_' + k) for k, v in sets.items()}
for k, o in sets.items():
    me = o.data; uv = me.uv_layers.new(name='UVLight'); me.uv_layers.active = uv; C.view_layer.objects.active = o
    for x in C.scene.objects: x.select_set(x == o)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=.0012, area_weight=0, scale_to_bounds=False)
    bpy.ops.uv.select_all(action='SELECT'); bpy.ops.uv.average_islands_scale(); bpy.ops.uv.pack_islands(margin=.0014, rotate=True, shape_method='AABB' if quick else 'CONCAVE'); bpy.ops.object.mode_set(mode='OBJECT')
    print('baking set', k, len(me.polygons), 'faces')
gpu(SPP); s = C.scene; s.render.bake.margin = 6; s.cycles.max_bounces = 8; s.cycles.sample_clamp_indirect = 4
hide = [o for o in D.objects if o.name.endswith('_glass') or o.name in ('chair', 'pen', 'panel_print', 'aerial_print', 'ledger_label', 'bulb')]
for o in hide: o.hide_render = True
def denoise(im):
    s.use_nodes = True; t = s.node_tree; t.nodes.clear(); a = t.nodes.new('CompositorNodeImage'); a.image = im; d = t.nodes.new('CompositorNodeDenoise'); d.use_hdr = True; c = t.nodes.new('CompositorNodeComposite')
    t.links.new(a.outputs[0], d.inputs[0]); t.links.new(d.outputs[0], c.inputs[0]); s.render.resolution_x = s.render.resolution_y = im.size[0]; s.render.resolution_percentage = 100
    f = pathlib.Path(bpy.app.tempdir) / 'dn.exr'; s.render.image_settings.file_format = 'OPEN_EXR'; s.render.image_settings.color_depth = '32'; s.render.filepath = str(f); bpy.ops.render.render(write_still=True); s.use_nodes = False
    r = D.images.load(str(f)); r.colorspace_settings.name = 'Non-Color'; px = np.empty(im.size[0] ** 2 * 4, np.float32); r.pixels.foreach_get(px); D.images.remove(r); return px.reshape(im.size[0], im.size[0], 4)[..., :3]
def bake(o, name, scale):
    t0 = time.time(); im = D.images.new(name, SIZE, SIZE, float_buffer=True, alpha=False); im.colorspace_settings.name = 'Non-Color'
    for m in o.data.materials:
        nt = m.node_tree; n = nt.nodes.get('BAKE') or nt.nodes.new('ShaderNodeTexImage'); n.name = 'BAKE'; n.image = im; u = nt.nodes.get('BAKEUV') or nt.nodes.new('ShaderNodeUVMap'); u.name = 'BAKEUV'; u.uv_map = 'UVLight'; nt.links.new(u.outputs[0], n.inputs[0]); nt.nodes.active = n
    for x in C.scene.objects: x.select_set(x == o)
    C.view_layer.objects.active = o; bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, use_clear=True)
    px = denoise(im); v = np.clip(px / scale, 0, 1) + (np.random.default_rng(1).random(px.shape) - .5) * 2e-4; v = np.clip(v, 0, 1); e = np.where(v <= .0031308, v * 12.92, 1.055 * np.maximum(v, 1e-9) ** (1 / 2.4) - .055)
    out = D.images.new(name + 'o', SIZE, SIZE, alpha=False); q = np.ones((SIZE, SIZE, 4), np.float32); q[..., :3] = e; out.pixels.foreach_set(q.ravel()); out.file_format = 'JPEG'; f = A / f'light_{name}.jpg'; out.filepath_raw = str(f); out.save(quality=90)
    print('baked', name, f'{time.time() - t0:.0f}s', f'{f.stat().st_size // 1024}KB', 'p50 %.3f p99 %.2f max %.1f' % (np.median(px), np.percentile(px, 99), px.max())); D.images.remove(im)
def clear():
    for o in [o for o in D.objects if o.type == 'LIGHT']: D.objects.remove(o)
if '--nobake' not in sys.argv:
    for name, lamp, day in (('day', False, True), ('lamp', True, False)):
        clear(); a = lights(lamp, day)
        if lamp: a.data.energy = 0
        for k, o in sets.items(): bake(o, f'{k}_{name}', SCALE[f'{k}_{name}'])
    clear() # the dial, meter, counter and scope as the only light
    for n, c, e in (('drum', (1, .74, .42), 2.2), ('meter_face', (1, .74, .42), 2), ('counter_face', (1, .74, .42), 1), ('scope_face', (.35, 1, .5), .6), ('pilot', (1, .15, .04), 4)):
        m = D.materials.new('g' + n); m.use_nodes = True; b = m.node_tree.nodes['Principled BSDF']; b.inputs['Emission Color'].default_value = (*c, 1); b.inputs['Emission Strength'].default_value = e; D.objects[n].data.materials[0] = m
    bake(sets['near'], 'near_glow', SCALE['near_glow'])
    # what the varnish and glass reflect, seen from the desk
    build_env = {'day': (False, True), 'lamp': (True, False)}
    for n, (lamp, day) in build_env.items():
        clear(); lights(lamp, day); D.objects['bulb'].hide_render = False; MATS['bulb'].node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 14 if lamp else 0
        p = D.objects.new('sky', D.meshes.new('sky')); 
        c = camera((-.1, -.15, 1.15), (-.1, 1, 1.15), w=768, h=384); c.data.type = 'PANO'; c.data.panorama_type = 'EQUIRECTANGULAR'; s.cycles.samples = 128; s.view_settings.view_transform = 'Standard'; s.view_settings.exposure = 0 if day else .4; s.render.image_settings.quality = 88; shot(A / f'env_{n}.jpg')
    s.view_settings.exposure = 0
# export: strip the bake nodes, give the browser two UV sets
for o in hide: o.hide_render = False
for m in D.materials:
    if m.node_tree:
        for n in ('BAKE', 'BAKEUV'):
            x = m.node_tree.nodes.get(n)
            if x: m.node_tree.nodes.remove(x)
MATS['screen']; reset_names = {'drum': 'paper', 'meter_face': 'screen', 'counter_face': 'screen', 'scope_face': 'screen', 'pilot': 'jewel'}
for n, m in reset_names.items(): D.objects[n].data.materials[0] = MATS[m]
clear(); [D.objects.remove(o) for o in [o for o in D.objects if o.type == 'CAMERA']]
bpy.ops.export_scene.gltf(filepath=str(A / 'room.glb'), export_format='GLB', export_image_format='WEBP', export_image_quality=84, export_draco_mesh_compression_enable=True, export_draco_position_quantization=16, export_draco_texcoord_quantization=15, export_yup=True, export_apply=True, export_tangents=False, export_cameras=False, export_lights=False, export_animations=False, export_materials='EXPORT', export_texcoords=True, export_normals=True)
print('room.glb', (A / 'room.glb').stat().st_size // 1024, 'KB')
