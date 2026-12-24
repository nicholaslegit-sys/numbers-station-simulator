"""The radio seen square on, for the flat view: the set without its knobs, then each knob on its own.
    Blender -b --factory-startup -P tools/flat.py"""
import sys, pathlib; sys.path.insert(0, str(pathlib.Path(__file__).parent))
from room import *
import subprocess
build(); gpu(160); s = C.scene; s.view_settings.view_transform = 'AgX'; s.view_settings.look = 'AgX - Medium High Contrast'; s.render.film_transparent = True
ox, oy, oz = P['origin']; W, H = P['w'], P['h']; m = .03 # m: margin round the panel, enough for the cabinet's edge
keep = {o.name for o in D.objects if o.type == 'MESH' and (o.name.split('.')[0] in ('cabinet', 'back', 'panel', 'scope_ring', 'grillecloth', 'louvre', 'badge', 'screw', 'toggle_nut', 'pilot_ring') or o.name.split('.')[0].endswith(('_bezel', '_well')))}
def light(name, at, size, e, c): l = D.objects.new(name, D.lights.new(name, 'AREA')); C.scene.collection.objects.link(l); l.location = at; l.data.size = size; l.data.energy = e; l.data.color = c; l.rotation_euler = (Vector((ox + W / 2, oy, oz + H / 2)) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
light('key', (.35, -.45, 1.75), .5, 13, (1, .88, .72)); light('fill', (-1.0, -.8, 1.1), 1.2, 8, (.85, .92, 1)); light('rim', (-.2, .1, 1.9), .3, 5, (1, .85, .65))
def ortho(cx, cz, w, h, px, out, names):
    for o in D.objects:
        if o.type == 'MESH': o.hide_render = o.name not in names
    c = camera((cx, -2, cz), (cx, 0, cz), w=px, h=round(px * h / w)); c.data.type = 'ORTHO'; c.data.ortho_scale = max(w, h); s.render.image_settings.file_format = 'PNG'; s.render.image_settings.color_mode = 'RGBA'; t = pathlib.Path(bpy.app.tempdir) / 'f.png'; s.render.filepath = str(t); bpy.ops.render.render(write_still=True)
    subprocess.run(['cwebp', '-quiet', '-q', '88', '-alpha_q', '95', str(t), '-o', str(ROOT / 'assets' / out)], check=True); print(out, (ROOT / 'assets' / out).stat().st_size // 1024, 'KB')
ortho(ox + W / 2, oz + H / 2, W + 2 * m, H + 2 * m, 2048, 'flat.webp', keep)
for k, px in (('tune', 420), ('fine', 200), ('volume', 220)):
    r = P[k]['r'] * 1.2; ortho(ox + P[k]['x'], oz + P[k]['y'], 2 * r, 2 * r, px, f'flat_{k}.webp', {f'knob_{k}'})
