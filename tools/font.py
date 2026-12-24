"""Build css/lauscher*.woff from the pen strokes in js/core/glyphs.js. Plain Python, no packages:
    python3 tools/font.py
Each stroke becomes one round-ended outline; overlaps are fine, TrueType fills by winding."""
import json, math, re, struct, zlib, pathlib
ROOT = pathlib.Path(__file__).parent.parent
SRC = (ROOT / 'js/core/glyphs.js').read_text()
GLYPHS = json.loads(SRC[SRC.index('{'):SRC.rindex('}') + 1])
U, GAP, SPACE = 100, 1.85, 2.9  # font units per grid unit, side gap, space width

def points(stroke):
    out = []
    for tok in re.findall(r'\([^)]*\)|[^ ]+', stroke):
        if tok[0] == '(':
            cx, cy, rx, ry, a, b = map(float, tok[1:-1].split(','))
            n = max(2, math.ceil(abs(b - a) / 11))
            pts = [(cx + rx * math.cos(math.radians(a + (b - a) * i / n)), cy + ry * math.sin(math.radians(a + (b - a) * i / n))) for i in range(n + 1)]
        else:
            pts = [tuple(map(float, tok.split(',')))]
        for p in pts:
            if not out or math.dist(out[-1], p) > 1e-3: out.append(p)
    return out

def smooth_runs(p):
    """Split at sharp corners, so an offset outline never folds over itself."""
    run, runs = [p[0]], []
    for i in range(1, len(p)):
        run.append(p[i])
        if i + 1 < len(p):
            a = math.atan2(p[i][1] - p[i-1][1], p[i][0] - p[i-1][0]); b = math.atan2(p[i+1][1] - p[i][1], p[i+1][0] - p[i][0])
            if abs((b - a + math.pi) % (2 * math.pi) - math.pi) > 0.5: runs.append(run); run = [p[i]]
    return runs + [run]

def outline(p, r):
    n = len(p); left, right = [], []
    for i in range(n):
        a, b = p[max(0, i - 1)], p[min(n - 1, i + 1)]
        d = math.dist(a, b) or 1; nx, ny = -(b[1] - a[1]) / d, (b[0] - a[0]) / d
        left.append((p[i][0] + nx * r, p[i][1] + ny * r)); right.append((p[i][0] - nx * r, p[i][1] - ny * r))
    def cap(c, a0): return [(c[0] + r * math.cos(a0 - math.pi * k / 8), c[1] + r * math.sin(a0 - math.pi * k / 8)) for k in range(1, 8)]
    e = math.atan2(p[-1][1] - p[-2][1], p[-1][0] - p[-2][0]); s = math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0])
    return left + cap(p[-1], e + math.pi / 2) + right[::-1] + cap(p[0], s - math.pi / 2)

def glyf(contours):
    if not contours: return b'', (0, 0, 0, 0)
    pts = [[(round(x * U), round(y * U)) for x, y in c] for c in contours]
    xs = [x for c in pts for x, _ in c]; ys = [y for c in pts for _, y in c]; box = (min(xs), min(ys), max(xs), max(ys))
    ends, k = [], -1
    for c in pts: k += len(c); ends.append(k)
    body = struct.pack('>hhhhh', len(pts), *box) + b''.join(struct.pack('>H', e) for e in ends) + b'\0\0'
    fl, xb, yb, px, py = b'', b'', b'', 0, 0
    for c in pts:
        for x, y in c:
            f = 1
            for d, short, same, which in ((x - px, 2, 16, 0), (y - py, 4, 32, 1)):
                enc = b''
                if d == 0: f |= same
                elif -256 < d < 256: f |= short | (same if d > 0 else 0); enc = bytes([abs(d)])
                else: enc = struct.pack('>h', d)
                if which: yb += enc
                else: xb += enc
            fl += bytes([f]); px, py = x, y
    data = body + fl + xb + yb
    return data + b'\0' * (-len(data) % 4), box

def build(name, style, weight, r, path):
    chars = [' '] + sorted(GLYPHS)
    out, met, boxes = [b''], [(500, 0)], []
    for ch in chars:
        w, *strokes = GLYPHS.get(ch, [SPACE - GAP])
        cs = [[(x + GAP / 2, y) for x, y in outline(run, r)] for s in strokes for run in smooth_runs(points(s))]
        g, box = glyf(cs); out.append(g); met.append((round((w + GAP) * U), box[0])); boxes.append(box)
    loca, off = [], 0
    for g in out: loca.append(off); off += len(g)
    loca.append(off)
    x0, y0, x1, y1 = min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)
    codes = [ord(c) for c in chars]; order = sorted(range(len(codes)), key=lambda i: codes[i]); segs = [(codes[i], codes[i], (i + 1 - codes[i]) & 0xffff) for i in order] + [(0xffff, 0xffff, 1)]
    n = len(segs); e = int(math.log2(n)); sr = 2 * 2 ** e
    sub = struct.pack('>HHHHHHH', 4, 16 + 8 * n, 0, n * 2, sr, e, n * 2 - sr) + b''.join(struct.pack('>H', s[1]) for s in segs) + b'\0\0' + b''.join(struct.pack('>H', s[0]) for s in segs) + b''.join(struct.pack('>H', s[2]) for s in segs) + b'\0\0' * n
    names = [(1, name), (2, style), (3, f'{name} {style}'), (4, f'{name} {style}'), (5, 'Version 1.0'), (6, f'{name}-{style}')]
    rec, strs = b'', b''
    for i, s in names: b = s.encode('utf-16-be'); rec += struct.pack('>HHHHHH', 3, 1, 0x409, i, len(b), len(strs)); strs += b
    aw = max(m[0] for m in met); bold = weight > 500
    T = {
        b'OS/2': struct.pack('>HhHHHhhhhhhhhhhh', 4, 600, weight, 5, 0, 650, 700, 0, 140, 650, 700, 0, 480, 50, 250, 0) + bytes(10) + struct.pack('>IIII', 3, 0, 0, 0) + b'NSS ' + struct.pack('>HHHhhhHH', 0x20 if bold else 0x40, 0x20, 0x2212, 800, -240, 160, 960, 300) + struct.pack('>II', 1, 0) + struct.pack('>hhHHH', 490, 700, 0, 0x20, 1),
        b'cmap': struct.pack('>HHHHI', 0, 1, 3, 1, 12) + sub, b'glyf': b''.join(out),
        b'head': struct.pack('>IIIIHHQQhhhhHHhhh', 0x10000, 0x10000, 0, 0x5F0F3CF5, 3, 1000, 0, 0, x0, y0, x1, y1, 1 if bold else 0, 8, 2, 1, 0),
        b'hhea': struct.pack('>IhhhHhhhhhhhhhhhH', 0x10000, 800, -240, 160, aw, 0, 0, x1, 1, 0, 0, 0, 0, 0, 0, 0, len(met)),
        b'hmtx': b''.join(struct.pack('>Hh', *m) for m in met), b'loca': b''.join(struct.pack('>I', o) for o in loca),
        b'maxp': struct.pack('>IHHHHHHHHHHHHHH', 0x10000, len(out), 2000, 40, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0),
        b'name': struct.pack('>HHH', 0, len(names), 6 + 12 * len(names)) + rec + strs, b'post': struct.pack('>IIhhIIIII', 0x30000, 0, -100, 50, 0, 0, 0, 0, 0),
    }
    def csum(d): d += b'\0' * (-len(d) % 4); return sum(struct.unpack(f'>{len(d)//4}I', d)) & 0xffffffff
    tags = sorted(T); nt = len(tags); head_off = 12 + 16 * nt; pos, dirs = head_off, b''
    for t in tags: dirs += t + struct.pack('>III', csum(T[t]), pos, len(T[t])); pos += len(T[t]) + (-len(T[t]) % 4)
    e = int(math.log2(nt)); sfnt = struct.pack('>IHHHH', 0x10000, nt, 16 * 2 ** e, e, nt * 16 - 16 * 2 ** e) + dirs
    total = csum(sfnt + b''.join(T[t] + b'\0' * (-len(T[t]) % 4) for t in tags))
    T[b'head'] = T[b'head'][:8] + struct.pack('>I', (0xB1B0AFBA - total) & 0xffffffff) + T[b'head'][12:]
    wdir, data, pos = b'', b'', 44 + 20 * nt
    for t in tags:
        raw = T[t]; z = zlib.compress(raw, 9); z = z if len(z) < len(raw) else raw
        ck = csum(raw[:8] + b'\0\0\0\0' + raw[12:]) if t == b'head' else csum(raw)
        wdir += t + struct.pack('>IIII', pos, len(z), len(raw), ck); pad = z + b'\0' * (-len(z) % 4); data += pad; pos += len(pad)
    size = head_off + sum(len(T[t]) + (-len(T[t]) % 4) for t in tags)
    path.write_bytes(struct.pack('>4sIIHHIHHIIIII', b'wOFF', 0x10000, pos, nt, 0, size, 1, 0, 0, 0, 0, 0, 0) + wdir + data)
    print(path.name, path.stat().st_size, 'bytes,', len(chars), 'glyphs')

build('Lauscher', 'Regular', 400, 0.36, ROOT / 'css/lauscher.woff')
build('Lauscher', 'Bold', 700, 0.58, ROOT / 'css/lauscher-bold.woff')
