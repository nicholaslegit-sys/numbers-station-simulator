// The 3D radio room. A listener walks in, sits at the desk and picks up the
// pen. The radio on the desk is the receiver: its dial, magic-eye tuning
// indicator and knobs show (and drive) the same state as the 2D panel, and
// the pad shows the copy sheet as it is written.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { ParametricGeometry } from 'three/addons/geometries/ParametricGeometry.js';
import { state, now, listener } from './store.js';
import { sunElevation, daylight } from './core/propagation.js';
import { app, transmissions, titleOf } from './context.js';
import { tune, tunedTx, bandFor, BANDS, METER_BANDS } from './receiver.js';
import { catalog, inEighties } from './catalog.js';
import { onCopy } from './services.js';
import { sUnits } from './kiwi.js';
import { fmtKhz, fmtUTC } from './ui.js';
import { HOUR, pad2 } from './core/util.js';

const D = 0.775;            // desk top height (m)
const INTRO_LEN = 10.5;     // seconds
const HAND = '"Bradley Hand","Segoe Print","Chalkboard SE","Comic Sans MS",cursive';
const TYPE = '"Courier Prime","Courier New",monospace';

let renderer, scene, camera, built = false, running = false;
let man, radio, pad, pen, chair, door, hallLight, lampLight, dialLight;
let dial, eye, padTex, board, clockHands, watchHands, dialPtr, valveGlow;
let fly = 0, flyF = 0, flyLast = 0, lastFrame = 0; // the tuning flywheel
// daylight: the room follows the sun where you listen, on the pocket watch's time
let hemi, fill, skyLight, sky, skyline, bulbMat, shadeMat, envNight, envDay, dayK = 0, lampK = 1, skyKey = '';
const pickables = [];
let introStart = -1, introOn = false, viewBlend = 0;
let writeUntil = 0, lastTune = -10, lastTuneF = null, knobTurn = 0, tuneReach = 0;
const pointer = { x: 0, y: 0, ndc: new THREE.Vector2(), drag: null };
const ray = new THREE.Raycaster();
const t0 = performance.now();
const secs = () => (performance.now() - t0) / 1000;

// ---------- small builders ----------

const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...o });
const phys = (color, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.8, ...o });
function mesh(geo, m, x = 0, y = 0, z = 0, parent = scene) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  o.castShadow = o.receiveShadow = true;
  parent.add(o);
  return o;
}
const box = (w, h, d, m, x, y, z, parent) => mesh(new THREE.BoxGeometry(w, h, d), m, x, y, z, parent);
const rbox = (w, h, d, r, m, x, y, z, parent, seg = 3) => mesh(new RoundedBoxGeometry(w, h, d, seg, r), m, x, y, z, parent);
const cyl = (r1, r2, h, m, x, y, z, parent, seg = 24) => mesh(new THREE.CylinderGeometry(r1, r2, h, seg), m, x, y, z, parent);
const v2 = (pts) => pts.map(([r, y]) => new THREE.Vector2(Math.max(1e-4, r), y));
const v3 = (pts) => pts.map((p) => new THREE.Vector3(...p));
const lathe = (pts, m, x, y, z, parent, seg = 48) => mesh(new THREE.LatheGeometry(v2(pts), seg), m, x, y, z, parent);

/** Smooth normals across seams, for shapes bent after they're built. */
function smooth(g) {
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  const m = mergeVertices(g);
  m.computeVertexNormals();
  return m;
}

/** A tapered capsule hanging from its pivot: radius r1 at the pivot, r2 at -len. */
function taper(r1, r2, len, seg = 24) {
  const pts = [];
  for (let i = 0; i <= 8; i++) { const a = -Math.PI / 2 + (i / 8) * (Math.PI / 2); pts.push([Math.cos(a) * r2, -len + Math.sin(a) * r2]); }
  for (let i = 0; i <= 8; i++) { const a = (i / 8) * (Math.PI / 2); pts.push([Math.cos(a) * r1, Math.sin(a) * r1]); }
  return new THREE.LatheGeometry(v2(pts), seg);
}

/** Smooth curve through [y, r] keys (cubic Hermite). */
function profileAt(keys, y) {
  let i = 0;
  while (i < keys.length - 2 && y > keys[i + 1][0]) i++;
  const [y0, r0] = keys[i], [y1, r1] = keys[i + 1];
  const slope = (j) => { const a = keys[Math.max(0, j - 1)], b = keys[Math.min(keys.length - 1, j + 1)]; return (b[1] - a[1]) / (b[0] - a[0]); };
  const h = y1 - y0, t = Math.min(1, Math.max(0, (y - y0) / h)), t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * r0 + (t3 - 2 * t2 + t) * h * slope(i) + (-2 * t3 + 3 * t2) * r1 + (t3 - t2) * h * slope(i + 1);
}

function rrect(w, h, r, s = new THREE.Shape()) {
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** A rounded-rectangle frame (bezel), extruded towards +z. */
function bezel(w, h, border, r, depth) {
  const s = rrect(w, h, r);
  s.holes.push(rrect(w - 2 * border, h - 2 * border, Math.max(0.002, r - border * 0.5), new THREE.Path()));
  return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: 0.0012, bevelSize: Math.min(0.0015, border * 0.3), bevelSegments: 3, curveSegments: 10 });
}

/** A curved slab (part of a ring of radius R), extruded upwards; it bulges towards +z. */
function arcSlab(R, t, ang, h) {
  const s = new THREE.Shape();
  s.absarc(0, 0, R + t / 2, -Math.PI / 2 - ang, -Math.PI / 2 + ang, false);
  s.absarc(0, 0, R - t / 2, -Math.PI / 2 + ang, -Math.PI / 2 - ang, true);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 2, curveSegments: 24 });
  g.rotateX(-Math.PI / 2);
  return g;
}

/** A fluted Bakelite knob with a skirt, axis +y. */
function knobGeo(r, h) {
  const g = new THREE.LatheGeometry(v2([[0, 0], [r * 1.3, 0], [r * 1.32, 0.003], [r * 1.24, 0.0065], [r * 0.98, 0.0075], [r, 0.01], [r, h * 0.78], [r * 0.9, h * 0.95], [r * 0.66, h], [0, h]]), 96);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < 0.0095 || y > h * 0.9) continue;
    const k = 1 - 0.06 * Math.pow(0.5 + 0.5 * Math.cos(Math.atan2(p.getZ(i), p.getX(i)) * 24), 2);
    p.setX(i, p.getX(i) * k);
    p.setZ(i, p.getZ(i) * k);
  }
  return smooth(g);
}

function canvasTex(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return { c, g: c.getContext('2d'), t, key: '' };
}

/** Wood grain running along u. */
function grainTex(light, dark, { w = 512, h = 256, lines = 90 } = {}) {
  const T = canvasTex(w, h), g = T.g;
  g.fillStyle = light; g.fillRect(0, 0, w, h);
  g.fillStyle = dark;
  for (let i = 0; i < 14; i++) { g.globalAlpha = 0.04 + Math.random() * 0.08; g.fillRect(0, Math.random() * h, w, 4 + Math.random() * 26); }
  g.strokeStyle = dark;
  for (let i = 0; i < lines; i++) {
    const y0 = Math.random() * h, amp = 2 + Math.random() * 9, k = ((1 + Math.floor(Math.random() * 3)) * Math.PI * 2) / w, ph = Math.random() * 6.3;
    g.globalAlpha = 0.08 + Math.random() * 0.26; g.lineWidth = 0.5 + Math.random() * 1.8;
    for (const off of [-h, 0, h]) {
      g.beginPath();
      for (let x = 0; x <= w; x += 8) { const y = off + y0 + Math.sin(x * k + ph) * amp; if (x) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
    }
  }
  g.globalAlpha = 1;
  T.t.wrapS = T.t.wrapT = THREE.RepeatWrapping;
  return T.t;
}

/** Greyscale twill and flecks, for cloth bump maps. */
function weaveTex(n = 256) {
  const T = canvasTex(n, n), g = T.g, img = g.createImageData(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = 90 + ((x + y) % 6 < 3 ? 50 : 0) + Math.random() * 80, i = (y * n + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  T.t.colorSpace = THREE.NoColorSpace;
  T.t.wrapS = T.t.wrapT = THREE.RepeatWrapping;
  return T.t;
}

/** Soft diagonal streaks: a reflection on glass, added on top. */
let glare = null;
function glassM(opacity = 0.22) {
  if (!glare) {
    const T = canvasTex(256, 128), g = T.g;
    g.fillStyle = '#000'; g.fillRect(0, 0, 256, 128);
    const grd = g.createLinearGradient(0, 0, 256, 128);
    for (const [a, b, c] of [[0.24, 0.36, 0.44], [0.56, 0.61, 0.66]]) {
      grd.addColorStop(a, 'rgba(255,255,255,0)'); grd.addColorStop(b, `rgba(255,255,255,${a < 0.5 ? 0.6 : 0.3})`); grd.addColorStop(c, 'rgba(255,255,255,0)');
    }
    g.fillStyle = grd; g.fillRect(0, 0, 256, 128);
    glare = T.t;
  }
  return new THREE.MeshBasicMaterial({ map: glare, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
}

function interactive(obj, act, tip) {
  obj.userData = { act, tip };
  pickables.push(obj);
  return obj;
}

const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const span = (t, a, b) => ease((t - a) / (b - a));
const lerp = (a, b, k) => a + (b - a) * k;

// ---------- the room ----------

/** What the room looks like to its shiny things: dark walls, the lamp, the window, the doorway. */
function roomEnv(day) {
  const s = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(5, 2.7, 4.6), new THREE.MeshBasicMaterial({ color: day ? 0x403a33 : 0x0c0a08, side: THREE.BackSide }));
  room.position.set(0, 1.35, 1.4);
  s.add(room);
  const glow = (hex, k, w, h, x, y, z, rx, ry) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, 0);
    s.add(m);
  };
  if (!day) glow(0xffcf94, 14, 0.2, 0.2, 0.36, 1.18, -0.45, Math.PI / 2, 0); // the lamp
  glow(day ? 0xd7e6ff : 0x9fb6ee, day ? 6 : 0.9, 0.9, 1.0, -1.45, 1.55, -0.89, 0, 0); // the window
  glow(0xffd7a0, 0.5, 0.9, 2.0, 2.39, 1.0, 1.2, 0, -Math.PI / 2); // the doorway
  glow(0xffb84a, 0.6, 0.6, 0.3, -0.25, 0.95, -0.4, 0, 0.28);     // the dial
  return s;
}

function buildRoom() {
  scene.background = new THREE.Color(0x0c0e12);
  scene.fog = new THREE.Fog(0x0c0e12, 5, 11);
  const trim = phys(0xffffff, { map: grainTex('#3a2a1c', '#160e07', { w: 256, h: 128, lines: 40 }), roughness: 0.45, clearcoat: 0.3 });
  const brass = mat(0xc9a24a, { metalness: 1, roughness: 0.28 });

  // floorboards
  const planks = canvasTex(1024, 1024);
  { const g = planks.g;
    for (let r = 0; r < 8; r++) {
      for (let k = -1; k < 3; k++) {
        const x = k * 512 + (r % 2) * 256, y = r * 128;
        g.save(); g.beginPath(); g.rect(x, y, 512, 128); g.clip();
        g.fillStyle = `hsl(${22 + Math.random() * 8} ${30 + Math.random() * 12}% ${22 + Math.random() * 12}%)`;
        g.fillRect(x, y, 512, 128);
        g.strokeStyle = '#1e0f05';
        for (let i = 0; i < 18; i++) {
          const yy = y + Math.random() * 128;
          g.globalAlpha = 0.1 + Math.random() * 0.3; g.lineWidth = 0.8 + Math.random() * 2;
          g.beginPath(); g.moveTo(x, yy);
          g.bezierCurveTo(x + 170, yy + (Math.random() - 0.5) * 30, x + 340, yy + (Math.random() - 0.5) * 30, x + 512, yy + (Math.random() - 0.5) * 10);
          g.stroke();
        }
        g.globalAlpha = 1; g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(x, y, 3, 128); g.fillRect(x, y, 512, 3);
        g.restore();
      }
    }
    planks.t.wrapS = planks.t.wrapT = THREE.RepeatWrapping;
    planks.t.repeat.set(3, 3);
  }
  const floor = mesh(new THREE.PlaneGeometry(4.8, 4.6), mat(0xffffff, { map: planks.t, bumpMap: planks.t, bumpScale: 1, roughness: 0.6 }), 0, 0, 1.4);
  floor.rotation.x = -Math.PI / 2;
  floor.castShadow = false;

  // a worn rug under the desk
  const rug = canvasTex(512, 512);
  { const g = rug.g;
    g.fillStyle = '#5a1b1b'; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = '#c4a061'; g.lineWidth = 10; g.strokeRect(20, 20, 472, 472);
    g.strokeStyle = '#1c2a44'; g.lineWidth = 26; g.strokeRect(50, 50, 412, 412);
    g.strokeStyle = '#c4a061'; g.lineWidth = 3; g.strokeRect(72, 72, 368, 368);
    for (let i = 0; i < 14; i++) { const p = 66 + i * 27.5; for (const [x, y] of [[p, 50], [p, 462], [50, p], [462, p]]) { g.fillStyle = '#c4a061'; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); } }
    g.save(); g.translate(256, 256);
    for (const [s, c] of [[120, '#1c2a44'], [96, '#c4a061'], [80, '#7a2626'], [44, '#1c2a44'], [20, '#c4a061']]) {
      g.fillStyle = c; g.beginPath(); g.moveTo(0, -s); g.lineTo(s * 0.75, 0); g.lineTo(0, s); g.lineTo(-s * 0.75, 0); g.closePath(); g.fill();
    }
    g.restore();
    for (const [x, y] of [[130, 130], [382, 130], [130, 382], [382, 382]]) { g.fillStyle = '#1c2a44'; g.beginPath(); g.arc(x, y, 26, 0, 7); g.fill(); g.fillStyle = '#c4a061'; g.beginPath(); g.arc(x, y, 10, 0, 7); g.fill(); }
    for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,230,190'},${Math.random() * 0.08})`; g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2); }
  }
  const nap = weaveTex(128);
  nap.repeat.set(16, 12);
  const rugMesh = mesh(new THREE.PlaneGeometry(2.0, 1.4), mat(0xffffff, { map: rug.t, bumpMap: nap, bumpScale: 2, roughness: 1 }), 0.05, 0.004, 0.08);
  rugMesh.rotation.x = -Math.PI / 2;
  rugMesh.castShadow = false;

  // walls: patterned paper above a dado rail, boarded panelling below
  const paper = canvasTex(256, 256);
  { const g = paper.g;
    g.fillStyle = '#48523f'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = 'rgba(255,240,200,.045)';
    for (let x = 0; x < 256; x += 64) g.fillRect(x + 8, 0, 18, 256);
    g.fillStyle = 'rgba(15,20,12,.3)';
    for (let y = 32; y < 256; y += 64) for (let x = 48; x < 256; x += 64) { g.beginPath(); g.moveTo(x, y - 10); g.quadraticCurveTo(x + 7, y, x, y + 10); g.quadraticCurveTo(x - 7, y, x, y - 10); g.fill(); }
    for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`; g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2); }
    paper.t.wrapS = paper.t.wrapT = THREE.RepeatWrapping;
  }
  const bead = canvasTex(256, 64);
  { const g = bead.g;
    g.fillStyle = '#4a3220'; g.fillRect(0, 0, 256, 64);
    for (let i = 0; i < 60; i++) { g.strokeStyle = 'rgba(20,10,4,.25)'; const x = Math.random() * 256; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + (Math.random() - 0.5) * 6, 64); g.stroke(); }
    for (let x = 0; x < 256; x += 32) { g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(x, 0, 3, 64); g.fillStyle = 'rgba(255,220,170,.09)'; g.fillRect(x + 3, 0, 2, 64); }
    bead.t.wrapS = bead.t.wrapT = THREE.RepeatWrapping;
  }
  const tiled = (T, rx, ry) => { const t = T.t.clone(); t.needsUpdate = true; t.repeat.set(rx, ry); return t; };
  const RAIL = 0.95;
  const paperM = (w, h) => mat(0xffffff, { map: tiled(paper, w / 0.55, h / 0.55), roughness: 0.92 });
  function wall(group, x0, x1) {
    const len = x1 - x0, cx = (x0 + x1) / 2;
    mesh(new THREE.PlaneGeometry(len, 2.7 - RAIL), paperM(len, 2.7 - RAIL), cx, (2.7 + RAIL) / 2, 0, group).castShadow = false;
    box(len, RAIL, 0.012, phys(0xffffff, { map: tiled(bead, len / 1.2, 1), roughness: 0.55, clearcoat: 0.25 }), cx, RAIL / 2, 0.006, group).castShadow = false;
    rbox(len, 0.04, 0.035, 0.008, trim, cx, RAIL, 0.012, group);
    rbox(len, 0.13, 0.025, 0.004, trim, cx, 0.065, 0.012, group);
  }
  const wallGroup = (x, z, ry) => { const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = ry; scene.add(g); return g; };
  wall(wallGroup(0, -0.9, 0), -2.4, 2.4);
  wall(wallGroup(-2.4, 1.4, Math.PI / 2), -2.3, 2.3);
  // right wall (local x = world z - 1.4), with the door from z 0.75 to 1.65
  const rightWall = wallGroup(2.4, 1.4, -Math.PI / 2);
  wall(rightWall, -2.3, -0.65);
  wall(rightWall, 0.25, 2.3);
  mesh(new THREE.PlaneGeometry(0.9, 0.62), paperM(0.9, 0.62), -0.2, 2.39, 0, rightWall).castShadow = false;

  // door frame and door
  rbox(0.07, 2.12, 0.07, 0.01, trim, 2.38, 1.06, 0.715);
  rbox(0.07, 2.12, 0.07, 0.01, trim, 2.38, 1.06, 1.685);
  rbox(0.07, 0.08, 1.04, 0.01, trim, 2.38, 2.1, 1.2);
  door = new THREE.Group();
  door.position.set(2.37, 0, 1.65);
  scene.add(door);
  const doorGrain = grainTex('#4a3322', '#1f140b', { w: 256, h: 512, lines: 60 });
  doorGrain.center.set(0.5, 0.5);
  doorGrain.rotation = Math.PI / 2;
  const doorM = phys(0xffffff, { map: doorGrain, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.3 });
  rbox(0.04, 2.02, 0.88, 0.006, doorM, 0, 1.01, -0.45, door);
  for (const [y, h] of [[0.5, 0.6], [1.45, 0.7]]) for (const z of [-0.24, -0.66]) rbox(0.012, h, 0.3, 0.004, doorM, -0.024, y, z, door);
  const knob = lathe([[0.028, 0], [0.03, 0.004], [0.012, 0.01], [0.01, 0.04], [0.024, 0.05], [0.026, 0.065], [0.016, 0.075], [0, 0.076]], brass, -0.02, 1.0, -0.8, door, 32);
  knob.rotation.z = Math.PI / 2;
  hallLight = new THREE.SpotLight(0xffd7a0, 0, 0, 0.7, 0.6);
  hallLight.position.set(3.0, 2.2, 1.2);
  hallLight.target.position.set(1.2, 0, 1.3);
  hallLight.castShadow = true;
  hallLight.shadow.mapSize.set(1024, 1024);
  hallLight.shadow.bias = -0.0008;
  scene.add(hallLight, hallLight.target);
  // a dark hallway behind the door
  const hall = mesh(new THREE.PlaneGeometry(1.2, 2.2), mat(0x2a2418), 3.2, 1.1, 1.2);
  hall.rotation.y = -Math.PI / 2;

  // window with a night sky, curtains drawn back
  sky = canvasTex(256, 280);
  skyline = {
    stars: Array.from({ length: 90 }, () => [Math.random() * 256, Math.random() * 190, Math.random() * 0.8]),
    clouds: Array.from({ length: 5 }, () => [Math.random() * 256, 20 + Math.random() * 120, 25 + Math.random() * 35]),
    blocks: [],
    windows: [],
  };
  for (let x = 0; x < 256; x += 22) {
    const h = 30 + Math.random() * 60;
    skyline.blocks.push([x, h]);
    for (let y = 280 - h + 6; y < 274; y += 9) for (let wx = x + 3; wx < x + 17; wx += 6) skyline.windows.push([wx, y, Math.random()]);
  }
  drawSky(0);
  const winX = -1.45, winY = 1.55;
  mesh(new THREE.PlaneGeometry(0.9, 1.0), new THREE.MeshBasicMaterial({ map: sky.t, fog: false }), winX, winY, -0.895);
  mesh(new THREE.PlaneGeometry(0.9, 1.0), glassM(0.12), winX, winY, -0.89).castShadow = false;
  rbox(1.0, 0.06, 0.08, 0.01, trim, winX, winY + 0.53, -0.88);
  rbox(1.08, 0.05, 0.17, 0.012, trim, winX, winY - 0.53, -0.84);
  rbox(0.06, 1.1, 0.08, 0.01, trim, winX - 0.48, winY, -0.88);
  rbox(0.06, 1.1, 0.08, 0.01, trim, winX + 0.48, winY, -0.88);
  rbox(0.03, 1.0, 0.04, 0.006, trim, winX, winY, -0.88);
  rbox(0.9, 0.03, 0.04, 0.006, trim, winX, winY + 0.1, -0.88);
  const curtainM = phys(0x5e1f22, { roughness: 0.9, sheen: 1, sheenRoughness: 0.5, sheenColor: 0xb76a6a, side: THREE.DoubleSide });
  for (const s of [-1, 1]) {
    const cg = new THREE.PlaneGeometry(0.36, 1.5, 40, 8);
    const p = cg.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      const gather = 0.6 + 0.4 * Math.abs(y + 0.15) / 0.9; // pinched near the tie-back
      p.setX(i, x * gather + s * (1 - gather) * 0.18);
      p.setZ(i, Math.sin((x + 0.18) * 55) * 0.022 * (1.3 - gather * 0.5));
    }
    cg.computeVertexNormals();
    mesh(cg, curtainM, winX + s * 0.6, winY - 0.1, -0.83);
  }
  const rod = cyl(0.01, 0.01, 1.62, brass, winX, winY + 0.66, -0.83, scene, 16);
  rod.rotation.z = Math.PI / 2;
  for (const s of [-1, 1]) mesh(new THREE.SphereGeometry(0.02, 16, 12), brass, winX + s * 0.82, winY + 0.66, -0.83);

  hemi = new THREE.HemisphereLight(0x7f8fa9, 0x2a2018, 0.85);
  scene.add(hemi);
  fill = new THREE.PointLight(0xffe0b8, 2.0);
  fill.position.set(0.6, 2.4, 1.2);
  scene.add(fill);
  skyLight = new THREE.DirectionalLight(0x9db4ff, 0.6); // moonlight, or daylight, through the window
  skyLight.position.set(winX, 2.4, -2.2);
  skyLight.target.position.set(0.4, 0, 1.2);
  scene.add(skyLight, skyLight.target);
}

const _ca = new THREE.Color(), _cb = new THREE.Color();
const mix = (a, b, k) => _ca.set(a).lerp(_cb.set(b), k).getStyle();

/** The view out of the window for daylight dl (0 night .. 1 day): sky, moon or clouds, and the flats' lights. */
function drawSky(dl) {
  const g = sky.g;
  const dusk = Math.max(0, 1 - Math.abs(dl - 0.3) / 0.3); // the orange band at sunrise and sunset
  const grd = g.createLinearGradient(0, 0, 0, 280);
  grd.addColorStop(0, mix('#08112a', '#3f7cc4', dl));
  grd.addColorStop(1, mix(mix('#1c2b4b', '#c4dcf0', dl), '#f0a060', dusk * 0.7));
  g.fillStyle = grd; g.fillRect(0, 0, 256, 280);
  const night = Math.max(0, 1 - dl * 3);
  for (const [x, y, a] of skyline.stars) { g.fillStyle = `rgba(255,255,255,${a * night})`; g.fillRect(x, y, 1.5, 1.5); }
  if (night > 0) {
    g.fillStyle = `rgba(240,235,210,${0.18 * night})`; g.beginPath(); g.arc(186, 62, 34, 0, 7); g.fill();
    g.fillStyle = `rgba(242,237,214,${night})`; g.beginPath(); g.arc(186, 62, 20, 0, 7); g.fill();
  }
  for (const [x, y, r] of skyline.clouds) {
    g.fillStyle = `rgba(255,255,255,${0.55 * dl})`;
    g.beginPath(); g.ellipse(x, y, r, r * 0.28, 0, 0, 7); g.ellipse(x + r * 0.4, y - r * 0.15, r * 0.6, r * 0.25, 0, 0, 7); g.fill();
  }
  g.fillStyle = mix('#05070c', '#68727d', dl);
  for (const [x, h] of skyline.blocks) g.fillRect(x, 280 - h, 20, h);
  // windows: lit after dark, dark glass by day
  const lit = Math.max(0, 1 - dl * 2.2);
  for (const [x, y, r] of skyline.windows) {
    if (r < 0.22 * lit) g.fillStyle = '#e9b85a';
    else if (dl > 0.15) g.fillStyle = mix('#05070c', '#3d4650', dl);
    else continue;
    g.fillRect(x, y, 3, 3);
  }
  sky.t.needsUpdate = true;
}

/** Once a frame: how light it is where you listen, and what that does to the room. */
function updateDaylight() {
  const here = listener();
  const dl = daylight(sunElevation(now(), here.lat, here.lon));
  dayK = dl;
  const key = Math.round(dl * 20);
  if (key !== skyKey) { skyKey = key; drawSky(dl); }
  // the lamp goes off once it's light, and on again at dusk
  const target = dl < 0.45 ? 1 : 0;
  lampK += (target - lampK) * 0.08;
  if (Math.abs(target - lampK) < 0.002) lampK = target;
  lampLight.intensity = (8 + Math.sin(secs() * 31) * 0.06) * lampK;
  lampLight.visible = lampK > 0.01;
  bulbMat.color.set(0x8f877a).lerp(_cb.set(0xffe9c4), lampK);
  shadeMat.emissiveIntensity = 0.25 * lampK;
  hemi.color.set(0x7f8fa9).lerp(_cb.set(0xd2e2ff), dl);
  hemi.groundColor.set(0x2a2018).lerp(_cb.set(0x6e5c48), dl);
  hemi.intensity = 0.85 + 0.9 * dl;
  fill.intensity = 2 + 0.6 * dl;
  skyLight.color.set(0x9db4ff).lerp(_cb.set(0xfff0d8), dl);
  skyLight.intensity = 0.6 + 2.2 * dl;
  scene.background.set(0x0c0e12).lerp(_cb.set(0x6f7a86), dl);
  scene.fog.color.copy(scene.background);
  const env = dl > 0.5 ? envDay : envNight;
  if (scene.environment !== env) scene.environment = env;
}

// ---------- desk, radio and props ----------

function buildDesk() {
  const brass = mat(0xc9a24a, { metalness: 1, roughness: 0.28 });
  const topM = phys(0xffffff, { map: grainTex('#6a4024', '#2a1508', { w: 1024, h: 256, lines: 140 }), roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.22 });
  const wood = phys(0xffffff, { map: grainTex('#5e3a20', '#28140a'), roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.35 });
  rbox(1.5, 0.045, 0.75, 0.012, topM, 0, D - 0.0225, -0.5);
  rbox(1.4, 0.06, 0.022, 0.006, wood, 0, D - 0.075, -0.14);
  rbox(0.022, 0.06, 0.66, 0.006, wood, -0.69, D - 0.075, -0.5);
  rbox(1.4, 0.4, 0.02, 0.006, wood, 0, 0.53, -0.855);
  // tapered legs on brass shoes
  for (const [x, z] of [[-0.69, -0.83], [-0.69, -0.17], [0.69, -0.83], [0.69, -0.17]]) {
    cyl(0.027, 0.018, D - 0.085, wood, x, 0.04 + (D - 0.085) / 2, z);
    cyl(0.0185, 0.016, 0.04, brass, x, 0.02, z, scene, 20);
  }
  // drawer pedestal
  rbox(0.42, 0.6, 0.68, 0.008, wood, 0.47, 0.43, -0.5);
  const inset = phys(0xffffff, { map: grainTex('#53321c', '#231107'), roughness: 0.45, clearcoat: 0.4 });
  for (const y of [0.62, 0.43, 0.24]) {
    rbox(0.38, 0.17, 0.02, 0.006, wood, 0.47, y, -0.155);
    rbox(0.33, 0.12, 0.006, 0.003, inset, 0.47, y, -0.143);
    const pull = mesh(new THREE.TorusGeometry(0.03, 0.0045, 10, 24, Math.PI), brass, 0.47, y + 0.02, -0.142);
    pull.rotation.x = Math.PI / 2;
    for (const s of [-1, 1]) rbox(0.016, 0.022, 0.006, 0.003, brass, 0.47 + s * 0.03, y + 0.02, -0.142);
  }

  // chair, pulled out at first: spindle back, green leather seat
  chair = new THREE.Group();
  scene.add(chair);
  const leather = phys(0x2c4a36, { roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.4, sheen: 0.4, sheenColor: 0x7a9a82 });
  rbox(0.44, 0.04, 0.42, 0.012, wood, 0, 0.44, 0, chair);
  rbox(0.41, 0.045, 0.39, 0.02, leather, 0, 0.478, -0.005, chair, 5);
  for (const [x, z] of [[-0.19, -0.18], [0.19, -0.18], [-0.19, 0.18], [0.19, 0.18]]) {
    const l = cyl(0.018, 0.013, 0.43, wood, x, 0.215, z, chair, 16);
    l.rotation.set(z * -0.25, 0, x * 0.25);
  }
  for (const x of [-0.2, 0.2]) { const s = cyl(0.008, 0.008, 0.36, wood, x, 0.14, 0, chair, 10); s.rotation.x = Math.PI / 2; }
  const back = new THREE.Group();
  back.position.set(0, 0.46, 0.19);
  back.rotation.x = 0.12;
  chair.add(back);
  for (const x of [-0.19, 0.19]) cyl(0.016, 0.014, 0.46, wood, x, 0.23, 0, back, 16);
  mesh(arcSlab(0.5, 0.022, 0.46, 0.085), wood, 0, 0.35, -0.5, back);
  for (let i = -2; i <= 2; i++) cyl(0.007, 0.007, 0.35, wood, i * 0.07, 0.175, -0.003 * i * i, back, 10);

  // gooseneck lamp lighting the pad
  const bulb = new THREE.Vector3(0.36, D + 0.43, -0.45);
  const aim = new THREE.Vector3(0.05, D, -0.32);
  const dir = aim.clone().sub(bulb).normalize();
  const shadeTop = bulb.clone().addScaledVector(dir, -0.05);
  lathe([[0, 0], [0.085, 0], [0.088, 0.006], [0.078, 0.018], [0.045, 0.03], [0.02, 0.04], [0.015, 0.05], [0, 0.05]], brass, 0.5, D, -0.72);
  const neck = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.5, D + 0.045, -0.72),
    new THREE.Vector3(0.5, D + 0.28, -0.715),
    new THREE.Vector3(0.475, D + 0.46, -0.63),
    new THREE.Vector3(0.42, D + 0.51, -0.52),
    shadeTop.clone().addScaledVector(dir, -0.015),
  ]);
  mesh(new THREE.TubeGeometry(neck, 80, 0.0075, 12), brass);
  const shade = new THREE.Group();
  shade.position.copy(shadeTop);
  shade.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().negate());
  scene.add(shade);
  const bell = [[0.013, 0], [0.026, -0.006], [0.042, -0.026], [0.062, -0.062], [0.086, -0.1], [0.094, -0.112]];
  lathe(bell, phys(0x1d4a31, { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1, side: THREE.DoubleSide }), 0, 0, 0, shade);
  shadeMat = mat(0xf0e6cc, { roughness: 0.6, emissive: 0xffd9a0, emissiveIntensity: 0.25, side: THREE.DoubleSide });
  lathe(bell.map(([r, y]) => [r * 0.96, y - 0.002]), shadeMat, 0, 0, 0, shade).castShadow = false;
  lathe([[0.096, -0.112], [0.098, -0.108], [0.094, -0.104]], brass, 0, 0, 0, shade);
  cyl(0.014, 0.012, 0.03, brass, 0, -0.012, 0, shade, 16);
  bulbMat = new THREE.MeshBasicMaterial({ color: 0xffe9c4 });
  mesh(new THREE.SphereGeometry(0.024, 20, 14), bulbMat, 0, -0.05, 0, shade).castShadow = false;
  lampLight = new THREE.SpotLight(0xffcf94, 8, 0, 0.85, 0.55);
  lampLight.position.copy(bulb);
  lampLight.target.position.copy(aim);
  lampLight.castShadow = true;
  lampLight.shadow.mapSize.set(2048, 2048);
  lampLight.shadow.bias = -0.0006;
  lampLight.shadow.camera.near = 0.05;
  scene.add(lampLight, lampLight.target);

  buildWatch(brass);

  // mug of coffee
  const glaze = phys(0xddd5c0, { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  lathe([[0, 0.001], [0.03, 0], [0.035, 0.004], [0.039, 0.02], [0.04, 0.088], [0.0385, 0.092], [0.0365, 0.089], [0.035, 0.012], [0, 0.012]], glaze, 0.12, D, -0.8, scene, 40);
  const coffee = mesh(new THREE.CircleGeometry(0.035, 32), phys(0x2a1406, { roughness: 0.15, clearcoat: 1 }), 0.12, D + 0.074, -0.8);
  coffee.rotation.x = -Math.PI / 2;
  const handle = mesh(new THREE.TorusGeometry(0.024, 0.0065, 12, 28, Math.PI * 1.15), glaze, 0.158, D + 0.05, -0.8);
  handle.rotation.z = -Math.PI * 0.575;

  // logbook: boards, page block and a rounded spine
  const logCover = canvasTex(256, 340);
  { const g = logCover.g;
    g.fillStyle = '#6b1f1f'; g.fillRect(0, 0, 256, 340);
    for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`; g.fillRect(Math.random() * 256, Math.random() * 340, 2, 2); }
    g.strokeStyle = '#c9a24a'; g.lineWidth = 4; g.strokeRect(24, 24, 208, 292);
    g.lineWidth = 1.5; g.strokeRect(32, 32, 192, 276);
    g.fillStyle = '#d8b35a'; g.font = `bold 34px ${TYPE}`; g.textAlign = 'center';
    g.fillText('LOG', 128, 150); g.font = `18px ${TYPE}`; g.fillText('RECEPTION', 128, 182); g.fillText('1 9 – –', 128, 280);
  }
  const edges = canvasTex(64, 64);
  { const g = edges.g; g.fillStyle = '#e8dfc6'; g.fillRect(0, 0, 64, 64); for (let y = 0; y < 64; y += 2) { g.fillStyle = `rgba(90,70,40,${0.12 + Math.random() * 0.15})`; g.fillRect(0, y, 64, 1); } }
  const pages = mat(0xffffff, { map: edges.t, roughness: 0.95 });
  const cloth = phys(0x6b1f1f, { roughness: 0.75, sheen: 0.5, sheenColor: 0xa05a50 });
  const book = new THREE.Group();
  book.position.set(0.46, D, -0.32);
  book.rotation.y = -0.18;
  scene.add(book);
  rbox(0.2, 0.005, 0.27, 0.002, cloth, 0, 0.0025, 0, book);
  interactive(box(0.188, 0.026, 0.258, pages, 0.004, 0.018, 0, book), 'log', 'Logbook');
  interactive(rbox(0.2, 0.005, 0.27, 0.002, cloth, 0, 0.0335, 0, book), 'log', 'Logbook');
  const spine = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.27, 20, 1, false, Math.PI, Math.PI), cloth, -0.098, 0.018, 0, book);
  spine.rotation.x = Math.PI / 2;
  const cover = mesh(new THREE.PlaneGeometry(0.19, 0.26), mat(0xffffff, { map: logCover.t, roughness: 0.8 }), 0.002, 0.0362, 0, book);
  cover.rotation.x = -Math.PI / 2;
  interactive(cover, 'log', 'Logbook');

  // a stack of reference books
  const stack = new THREE.Group();
  stack.position.set(-0.6, D, -0.24);
  scene.add(stack);
  [[0x22344d, 0.17, 0.24, 0.032, 0.05], [0x4d3a22, 0.155, 0.225, 0.028, -0.08], [0x2f4a2b, 0.145, 0.21, 0.024, 0.12]].reduce((y, [c, w, d, h, rot]) => {
    const b = new THREE.Group();
    b.position.y = y;
    b.rotation.y = rot;
    stack.add(b);
    rbox(w, h, d, 0.003, phys(c, { roughness: 0.7, sheen: 0.4, sheenColor: 0x888888 }), 0, h / 2, 0, b);
    box(w - 0.006, h - 0.007, d - 0.008, pages, 0.004, h / 2, 0, b);
    return y + h;
  }, 0);

  // corkboard with tonight's schedule
  const cork = canvasTex(128, 128);
  { const g = cork.g; g.fillStyle = '#a57c4f'; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 1400; i++) { g.fillStyle = `rgba(${Math.random() > 0.5 ? '60,35,15' : '230,190,130'},.35)`; g.fillRect(Math.random() * 128, Math.random() * 128, 1.5, 1.5); }
    cork.t.wrapS = cork.t.wrapT = THREE.RepeatWrapping; cork.t.repeat.set(3, 2); }
  interactive(box(0.8, 0.52, 0.015, mat(0xffffff, { map: cork.t, bumpMap: cork.t, bumpScale: 3, roughness: 0.95 }), 0.45, 1.5, -0.885), 'schedule', 'Schedule');
  const oak = phys(0xffffff, { map: grainTex('#7a5634', '#3a2412', { w: 256, h: 64, lines: 30 }), roughness: 0.5, clearcoat: 0.3 });
  for (const s of [-1, 1]) {
    rbox(0.86, 0.035, 0.03, 0.006, oak, 0.45, 1.5 + s * 0.2775, -0.88);
    rbox(0.035, 0.52, 0.03, 0.006, oak, 0.45 + s * 0.4175, 1.5, -0.88);
  }
  board = canvasTex(512, 400);
  const sheet = interactive(mesh(new THREE.PlaneGeometry(0.42, 0.33), mat(0xffffff, { map: board.t, roughness: 0.9 }), 0.4, 1.5, -0.877), 'schedule', 'Schedule');
  sheet.rotation.z = 0.025;
  sheet.castShadow = false;
  const pin = (x, y, color) => { const p = lathe([[0, 0], [0.004, 0.001], [0.0045, 0.006], [0.003, 0.009], [0.0075, 0.011], [0.008, 0.015], [0.005, 0.018], [0, 0.0185]], phys(color, { roughness: 0.3, clearcoat: 1 }), x, y, -0.877, scene, 16); p.rotation.x = Math.PI / 2; };
  pin(0.22, 1.645, 0xc1271f); pin(0.58, 1.65, 0xc1271f); pin(0.75, 1.62, 0x2a5fa0);
  const card = mesh(new THREE.PlaneGeometry(0.12, 0.16), mat(0xe9e2cc), 0.74, 1.46, -0.877);
  card.rotation.z = -0.06;
  card.castShadow = false;

  // wall clock, set to UTC
  const face = canvasTex(256, 256);
  { const g = face.g;
    g.fillStyle = '#efe9d8'; g.beginPath(); g.arc(128, 128, 128, 0, 7); g.fill();
    g.fillStyle = '#23262b'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `bold 26px ${TYPE}`;
    for (let i = 1; i <= 12; i++) { const a = (i / 12) * Math.PI * 2; g.fillText(String(i), 128 + Math.sin(a) * 98, 128 - Math.cos(a) * 98); }
    for (let i = 0; i < 60; i++) { const a = (i / 60) * Math.PI * 2; const r0 = i % 5 ? 116 : 110; g.fillRect(128 + Math.sin(a) * r0 - 1, 128 - Math.cos(a) * r0 - 1, 2, 2); }
    g.font = `bold 20px ${TYPE}`; g.fillStyle = '#c1271f'; g.fillText('UTC', 128, 170);
  }
  const clockX = -0.35, clockY = 1.78, clockZ = -0.885;
  const rim = lathe([[0.146, 0], [0.16, 0.002], [0.166, 0.014], [0.16, 0.028], [0.148, 0.03]], phys(0x2b2622, { roughness: 0.3, clearcoat: 1 }), clockX, clockY, clockZ - 0.004, scene, 64);
  rim.rotation.x = Math.PI / 2;
  mesh(new THREE.CircleGeometry(0.15, 48), mat(0xffffff, { map: face.t, roughness: 0.6 }), clockX, clockY, clockZ + 0.004).castShadow = false;
  const hand = (len, w, color, z) => {
    const g = new THREE.BoxGeometry(w, len, 0.003);
    g.translate(0, len / 2 - 0.015, 0);
    const m = mesh(g, mat(color, { roughness: 0.5 }), clockX, clockY, clockZ + z);
    m.castShadow = false;
    return m;
  };
  clockHands = { h: hand(0.08, 0.009, 0x23262b, 0.012), m: hand(0.115, 0.006, 0x23262b, 0.016), s: hand(0.125, 0.003, 0xc1271f, 0.02) };
  mesh(new THREE.SphereGeometry(0.007, 12, 8), brass, clockX, clockY, clockZ + 0.022);
  mesh(new THREE.CircleGeometry(0.15, 48), glassM(0.2), clockX, clockY, clockZ + 0.027).castShadow = false;
}

function buildRadio() {
  radio = new THREE.Group();
  radio.position.set(-0.32, D, -0.6);
  radio.rotation.y = 0.28;
  scene.add(radio);
  const W = 0.56, H = 0.3, Dp = 0.26, Z = Dp / 2, B = 0.014, FY = B + H / 2;
  const walnut = phys(0xffffff, { map: grainTex('#74431f', '#2b1408', { lines: 110 }), roughness: 0.38, clearcoat: 0.85, clearcoatRoughness: 0.14 });
  const brass = mat(0xd4ab52, { metalness: 1, roughness: 0.24 });
  const chrome = mat(0xdedede, { metalness: 1, roughness: 0.12 });
  const bakelite = phys(0x1a0f08, { roughness: 0.35, clearcoat: 0.7, clearcoatRoughness: 0.2 });
  radio.cabinet = interactive(mesh(new RoundedBoxGeometry(W, H, Dp, 6, 0.035), walnut, 0, FY, 0, radio), 'radio', 'Scroll over the radio to tune');
  rbox(W - 0.03, 0.016, Dp - 0.03, 0.006, bakelite, 0, 0.01, 0, radio, 2);
  for (const x of [-0.23, 0.23]) for (const z of [-0.09, 0.09]) lathe([[0, 0], [0.014, 0], [0.016, 0.004], [0.012, 0.009], [0, 0.009]], bakelite, x, 0, z, radio, 20);
  // carrying handle
  const handle = mesh(new THREE.TorusGeometry(0.075, 0.009, 12, 40, Math.PI), bakelite, 0, B + H - 0.004, 0, radio);
  handle.scale.y = 0.55;
  for (const x of [-0.075, 0.075]) rbox(0.03, 0.012, 0.03, 0.005, brass, x, B + H, 0, radio, 2);

  // front panel with a brass trim
  rbox(W - 0.05, H - 0.045, 0.01, 0.01, phys(0x24170f, { roughness: 0.45, clearcoat: 0.4 }), 0, FY, Z - 0.003, radio);
  mesh(bezel(W - 0.045, H - 0.04, 0.006, 0.014, 0.002), brass, 0, FY, Z + 0.0005, radio);

  // speaker grille: cloth behind rounded wooden slats
  const cloth = canvasTex(128, 128);
  { const g = cloth.g; g.fillStyle = '#7a6340'; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 128; i += 2) { g.fillStyle = 'rgba(40,28,14,.35)'; g.fillRect(i, 0, 1, 128); g.fillRect(0, i, 128, 1); }
    for (let i = 0; i < 600; i++) { g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,230,180' : '0,0,0'},.1)`; g.fillRect(Math.random() * 128, Math.random() * 128, 1, 1); }
    cloth.t.wrapS = cloth.t.wrapT = THREE.RepeatWrapping; cloth.t.repeat.set(3, 3); }
  const gx = -0.135, gw = 0.22, gh = 0.21;
  mesh(new THREE.PlaneGeometry(gw, gh), mat(0xffffff, { map: cloth.t, bumpMap: cloth.t, bumpScale: 2, roughness: 1 }), gx, FY, Z + 0.0025, radio);
  for (let i = 0; i < 5; i++) mesh(new THREE.CapsuleGeometry(0.0065, gh - 0.013, 6, 12), walnut, gx - 0.09 + i * 0.045, FY, Z + 0.008, radio).scale.z = 0.7;
  mesh(bezel(gw + 0.016, gh + 0.016, 0.008, 0.014, 0.003), brass, gx, FY, Z + 0.002, radio);

  // dial window behind glass
  dial = canvasTex(1024, 362);
  dial.mat = new THREE.MeshStandardMaterial({ map: dial.t, emissiveMap: dial.t, emissive: 0xffffff, emissiveIntensity: 0.05, roughness: 0.25 });
  const dx = 0.13, dy = FY + 0.053;
  rbox(0.25, 0.092, 0.004, 0.004, mat(0x0d0906), dx, dy, Z + 0.002, radio, 2);
  const dialPlane = mesh(new THREE.PlaneGeometry(0.24, 0.085), dial.mat, dx, dy, Z + 0.0045, radio);
  dialPlane.castShadow = false;
  interactive(dialPlane, 'dial', 'Dial: click or drag to tune');
  // the pointer rides a string behind the glass
  dialPtr = mesh(new THREE.BoxGeometry(0.0016, 0.074, 0.0008), mat(0xb8231a, { roughness: 0.45, emissive: 0x7a140c, emissiveIntensity: 0 }), dx, dy - 0.001, Z + 0.0062, radio);
  dialPtr.castShadow = false;
  dialPtr.userData.dx = dx;
  mesh(new THREE.CylinderGeometry(0.0004, 0.0004, 0.236, 6), mat(0x2a2016, { roughness: 0.8 }), dx, dy - 0.03, Z + 0.0058, radio).rotation.z = Math.PI / 2;
  mesh(bezel(0.262, 0.1, 0.009, 0.012, 0.004), brass, dx, dy, Z + 0.003, radio);
  mesh(new THREE.PlaneGeometry(0.246, 0.09), glassM(0.18), dx, dy, Z + 0.0075, radio).castShadow = false;
  dialLight = new THREE.PointLight(0xffb84a, 0, 0.9);
  dialLight.position.set(dx, dy, Z + 0.12);
  radio.add(dialLight);

  // magic-eye tuning indicator under a glass dome
  eye = canvasTex(128, 128);
  eye.mat = new THREE.MeshBasicMaterial({ map: eye.t });
  const ey = FY - 0.036;
  const ring = lathe([[0.019, 0], [0.024, 0.002], [0.026, 0.005], [0.022, 0.008], [0.019, 0.007]], chrome, dx, ey, Z + 0.001, radio, 40);
  ring.rotation.x = Math.PI / 2;
  interactive(mesh(new THREE.CircleGeometry(0.019, 40), eye.mat, dx, ey, Z + 0.004, radio), 'eye', 'Tuning eye: it closes on a strong signal');
  const dome = mesh(new THREE.SphereGeometry(0.02, 24, 12, 0, Math.PI * 2, 0, 0.9), glassM(0.3), dx, ey, Z + 0.0005, radio);
  dome.rotation.x = Math.PI / 2;
  dome.castShadow = false;

  // knobs: power/volume, band, tuning; fixed scales printed around them
  const ivory = phys(0xe8e0cb, { roughness: 0.28, clearcoat: 0.8, clearcoatRoughness: 0.15 });
  const mark = mat(0x3a2a10);
  const ticks = canvasTex(256, 256);
  { const g = ticks.g; g.strokeStyle = '#e0cf9f'; g.lineWidth = 3; g.translate(128, 128);
    for (let i = 0; i <= 10; i++) { const a = -Math.PI * 0.75 + (i / 10) * Math.PI * 1.5; g.beginPath(); g.moveTo(Math.sin(a) * 104, -Math.cos(a) * 104); g.lineTo(Math.sin(a) * (i % 5 ? 118 : 126), -Math.cos(a) * (i % 5 ? 118 : 126)); g.stroke(); } }
  const tickM = new THREE.MeshStandardMaterial({ map: ticks.t, transparent: true, roughness: 0.5, depthWrite: false });
  const ky = FY - 0.104;
  const knob = (x, r, act, tip) => {
    mesh(new THREE.CircleGeometry(r * 1.62, 48), tickM, x, ky, Z + 0.0028, radio).castShadow = false;
    const g = new THREE.Group();
    g.position.set(x, ky, Z + 0.003);
    radio.add(g);
    const k = mesh(knobGeo(r, 0.024), ivory, 0, 0, 0, g);
    k.rotation.x = Math.PI / 2;
    box(0.0026, r * 0.6, 0.0008, mark, 0, r * 0.32, 0.0244, g);
    box(0.0022, r * 0.2, 0.0012, mark, 0, r * 1.13, 0.0068, g);
    interactive(k, act, tip);
    return g;
  };
  radio.power = knob(0.03, 0.021, 'power', 'Power: click to switch on or off');
  radio.band = knob(0.13, 0.021, 'band', 'Band: click for the next band');
  radio.tune = knob(0.23, 0.027, 'tune', 'Tuning: drag or scroll; flick it to spin');

  // the valves glow through slots in the top and light the wall behind
  radio.vents = new THREE.MeshBasicMaterial({ color: 0x120a05 });
  for (const sx of [-1, 1]) for (let i = 0; i < 5; i++) {
    const v = mesh(new THREE.PlaneGeometry(0.007, 0.075), radio.vents, sx * (0.12 + i * 0.022), B + H + 0.0004, -0.055, radio);
    v.rotation.x = -Math.PI / 2;
    v.castShadow = false;
  }
  valveGlow = new THREE.PointLight(0xff7b2e, 0, 0.75, 2);
  valveGlow.position.set(0, 0.2, -0.24);
  radio.add(valveGlow);

  // maker's badge on the grille
  const badge = canvasTex(256, 72);
  { const b = badge.g;
    const grd = b.createLinearGradient(0, 0, 0, 72);
    grd.addColorStop(0, '#f3d58a'); grd.addColorStop(0.5, '#b8862f'); grd.addColorStop(1, '#e2bd68');
    b.fillStyle = grd; b.beginPath(); b.roundRect(4, 4, 248, 64, 30); b.fill();
    b.strokeStyle = '#6b4a14'; b.lineWidth = 3; b.beginPath(); b.roundRect(13, 13, 230, 46, 22); b.stroke();
    b.fillStyle = '#3d2608'; b.textAlign = 'center'; b.textBaseline = 'middle';
    b.font = 'italic 700 40px "Snell Roundhand","Apple Chancery","Brush Script MT",Georgia,serif';
    b.fillText('Vespera', 128, 38); }
  mesh(new THREE.PlaneGeometry(0.08, 0.0225), new THREE.MeshStandardMaterial({ map: badge.t, transparent: true, metalness: 0.6, roughness: 0.32 }), gx, FY - 0.072, Z + 0.0135, radio).castShadow = false;
}

/** A pocket watch lying face up, on local time: click it to set or speed up the time. */
function buildWatch(brass) {
  const g = new THREE.Group();
  g.position.set(0.63, D, -0.19);
  g.rotation.y = 0.5;
  scene.add(g);
  const R = 0.024;
  const gold = phys(0xd4a845, { metalness: 1, roughness: 0.22, clearcoat: 0.5 });
  const body = lathe([[0, 0], [R * 0.9, 0], [R, 0.003], [R * 1.02, 0.006], [R, 0.0085], [R * 0.93, 0.0095], [0, 0.0095]], gold, 0, 0, 0, g, 48);
  interactive(body, 'watch', 'Pocket watch: set the time, or speed it up');
  const face = canvasTex(256, 256);
  { const c = face.g;
    c.fillStyle = '#f6efdc'; c.beginPath(); c.arc(128, 128, 128, 0, 7); c.fill();
    c.strokeStyle = '#2a2116'; c.fillStyle = '#2a2116'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = 'bold 30px Georgia, serif';
    ['XII', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'].forEach((n, i) => {
      const a = (i / 12) * Math.PI * 2;
      c.save(); c.translate(128 + Math.sin(a) * 96, 128 - Math.cos(a) * 96); c.rotate(a); c.fillText(n, 0, 0); c.restore();
    });
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      c.lineWidth = i % 5 ? 1.5 : 3;
      c.beginPath(); c.moveTo(128 + Math.sin(a) * 118, 128 - Math.cos(a) * 118); c.lineTo(128 + Math.sin(a) * (i % 5 ? 112 : 108), 128 - Math.cos(a) * (i % 5 ? 112 : 108)); c.stroke();
    }
    c.beginPath(); c.arc(128, 175, 22, 0, 7); c.lineWidth = 1.5; c.stroke(); // seconds sub-dial
  }
  const dialM = new THREE.MeshStandardMaterial({ map: face.t, roughness: 0.5 });
  const disc = mesh(new THREE.CircleGeometry(R * 0.86, 48), dialM, 0, 0.0096, 0, g);
  disc.rotation.x = -Math.PI / 2;
  interactive(disc, 'watch', 'Pocket watch: set the time, or speed it up');
  const rs = (R * 0.86) / Math.sin(0.35); // a shallow domed glass over the dial
  const crystal = mesh(new THREE.SphereGeometry(rs, 32, 6, 0, Math.PI * 2, 0, 0.35), glassM(0.18), 0, 0.0096 - rs * Math.cos(0.35), 0, g);
  crystal.castShadow = false;
  // crown and bow at twelve o'clock
  cyl(0.0035, 0.0035, 0.006, gold, 0, 0.005, -R - 0.003, g, 16).rotation.x = Math.PI / 2;
  const bow = mesh(new THREE.TorusGeometry(0.0075, 0.0013, 8, 24), gold, 0, 0.0016, -R - 0.012, g);
  bow.rotation.x = Math.PI / 2;
  // a few links of chain curling across the desk
  const chain = new THREE.CatmullRomCurve3([[0, 0.0015, -R - 0.019], [0.02, 0.0012, -R - 0.05], [0.06, 0.0012, -R - 0.045], [0.07, 0.0012, -R - 0.01], [0.1, 0.0012, 0.01]].map((v) => new THREE.Vector3(...v)));
  mesh(new THREE.TubeGeometry(chain, 60, 0.0012, 6), brass, 0, 0, 0, g);
  const hand = (len, w, color, y) => {
    const geo = new THREE.BoxGeometry(w, 0.0004, len);
    geo.translate(0, 0, -len / 2 + len * 0.12);
    const m = mesh(geo, new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: 0.4 }), 0, y, 0, g);
    m.castShadow = false;
    return m;
  };
  watchHands = { h: hand(0.011, 0.0016, 0x1b1d22, 0.0099), m: hand(0.017, 0.0011, 0x1b1d22, 0.0101), s: hand(0.0045, 0.0005, 0x8a1a14, 0.0099) };
  watchHands.s.position.z = 0.0105;  // the small seconds dial
  mesh(new THREE.CylinderGeometry(0.0009, 0.0009, 0.0006, 12), gold, 0, 0.0103, 0, g);
}

function drawWatch() {
  const d = new Date(now());
  const s = d.getSeconds() + d.getMilliseconds() / 1000;
  const m = d.getMinutes() + s / 60;
  const h = (d.getHours() % 12) + m / 60;
  watchHands.s.rotation.y = -(s / 60) * Math.PI * 2;
  watchHands.m.rotation.y = -(m / 60) * Math.PI * 2;
  watchHands.h.rotation.y = -(h / 12) * Math.PI * 2;
}

// ---------- the cat, the steam and the dust ----------

let cat, steam, motes;
const CAT_AT = new THREE.Vector3(0.285, D, -0.665);

/** A ginger tabby asleep in the lamp's warm spot, curled nose to tail. */
function buildCat() {
  const g = new THREE.Group();
  g.position.copy(CAT_AT);
  g.rotation.y = -0.87; // face to the room
  scene.add(g);
  const fur = canvasTex(256, 128);
  { const c = fur.g;
    c.fillStyle = '#b06a30'; c.fillRect(0, 0, 256, 128);
    const belly = c.createLinearGradient(0, 0, 0, 128);
    belly.addColorStop(0.08, 'rgba(242,222,190,0)'); belly.addColorStop(0.25, 'rgba(242,222,190,.95)'); belly.addColorStop(0.42, 'rgba(242,222,190,0)');
    c.fillStyle = belly; c.fillRect(0, 0, 256, 128);
    c.strokeStyle = 'rgba(92,44,14,.8)';
    for (let x = 6; x < 256; x += 15 + Math.random() * 6) {
      c.lineWidth = 3 + Math.random() * 4;
      c.beginPath();
      for (let y = 50; y <= 132; y += 4) c.lineTo(x + Math.sin(y * 0.14 + x) * 3, y);
      c.stroke();
    }
    for (let i = 0; i < 3000; i++) { c.fillStyle = `rgba(${Math.random() < 0.5 ? '255,235,200' : '90,45,15'},.12)`; c.fillRect(Math.random() * 256, Math.random() * 128, 1, 2); }
  }
  const furM = phys(0xffffff, { map: fur.t, roughness: 0.9, sheen: 1, sheenRoughness: 0.55, sheenColor: 0xffd3a0 });
  const plain = phys(0xb06a30, { roughness: 0.9, sheen: 1, sheenRoughness: 0.55, sheenColor: 0xffd3a0 });
  const R = 0.05, arc = Math.PI * 1.55;
  const cap = (x) => Math.sqrt(Math.sin(Math.min(1, x) * Math.PI / 2));
  const rad = (u) => 0.062 * (1.08 - 0.4 * u) * cap(u / 0.08) * cap((1 - u) / 0.05);
  const body = new ParametricGeometry((u, v, out) => {
    const phi = u * arc, th = v * Math.PI * 2, r = rad(u);
    const ring = R + r * Math.cos(th);
    out.set(ring * Math.cos(phi), Math.max(0.002, r * 0.85 * (1 + Math.sin(th))), -ring * Math.sin(phi));
  }, 72, 24);
  const bodyM = mesh(body, furM, 0, 0, 0, g);
  interactive(bodyM, 'cat', 'The cat');
  // head at the end of the curl, nose tucked towards the tail
  const pe = arc, tx = -Math.sin(pe), tz = -Math.cos(pe);
  const head = new THREE.Group();
  head.position.set(R * Math.cos(pe) * 1.1, 0.062, -R * Math.sin(pe) * 1.1);
  head.rotation.y = Math.atan2(tx, tz);
  g.add(head);
  const skull = new THREE.SphereGeometry(0.043, 28, 20);
  skull.scale(1.05, 0.86, 1);
  interactive(mesh(skull, plain, 0, 0, 0, head), 'cat', 'The cat');
  const cream = phys(0xf0dcc0, { roughness: 0.9, sheen: 1, sheenColor: 0xffffff });
  for (const sx of [-1, 1]) mesh(new THREE.SphereGeometry(0.014, 14, 10), cream, sx * 0.01, -0.012, 0.034, head);
  mesh(new THREE.SphereGeometry(0.006, 10, 8), mat(0xc86e6e, { roughness: 0.5 }), 0, -0.004, 0.043, head);
  const ears = [-1, 1].map((sx) => {
    const ear = new THREE.Group();
    ear.position.set(sx * 0.022, 0.03, -0.004);
    ear.rotation.set(-0.15, 0, -sx * 0.32);
    head.add(ear);
    mesh(new THREE.ConeGeometry(0.017, 0.032, 14), plain, 0, 0.012, 0, ear);
    mesh(new THREE.ConeGeometry(0.011, 0.022, 10), mat(0xd99a8a, { roughness: 0.8 }), 0, 0.01, 0.006, ear).castShadow = false;
    return ear;
  });
  const eyes = [-1, 1].map((sx) => {
    const shut = mesh(new THREE.CapsuleGeometry(0.0018, 0.012, 4, 8), mat(0x2a1a10, { roughness: 0.6 }), sx * 0.018, 0.006, 0.037, head);
    shut.rotation.z = Math.PI / 2 + sx * 0.25;
    shut.castShadow = false;
    const open = mesh(new THREE.SphereGeometry(0.0075, 14, 10), phys(0x9bb43a, { roughness: 0.1, clearcoat: 1 }), sx * 0.018, 0.007, 0.034, head);
    open.scale.set(1.1, 0.75, 0.5);
    open.visible = false;
    return { shut, open };
  });
  // tail round the outside of the curl and under the chin
  const pts = [0.04, -0.12, -0.3, -0.48, -0.62].map((a, i) => {
    const phi = a * Math.PI, r = R + 0.07 - i * 0.004;
    return new THREE.Vector3(r * Math.cos(phi), 0.017 + i * 0.002, -r * Math.sin(phi));
  });
  const tg = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.017, 12);
  { const pa = tg.attributes.position, n = 13, c = new THREE.Vector3(), curve = new THREE.CatmullRomCurve3(pts);
    for (let i = 0; i < pa.count; i++) {
      const seg = Math.floor(i / n), k = seg / 40;
      curve.getPointAt(k, c);
      _v.fromBufferAttribute(pa, i).sub(c).multiplyScalar(1 - 0.45 * k).add(c);
      pa.setXYZ(i, _v.x, _v.y, _v.z);
    }
    tg.computeVertexNormals(); }
  const tail = mesh(tg, furM, 0, 0, 0, g);
  cat = { g, body: bodyM, head, ears, eyes, tail, wake: -99, twitch: { ear: 0, at: 6 } };
}

/** Soft round dot for steam and dust. */
function softDot() {
  const t = canvasTex(64, 64);
  const grd = t.g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.4, 'rgba(255,255,255,.45)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  t.g.fillStyle = grd; t.g.fillRect(0, 0, 64, 64);
  return t.t;
}

function buildAmbience() {
  const dot = softDot();
  // steam off the coffee: a few soft puffs, recycled
  steam = Array.from({ length: 14 }, (_, i) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: 0xfff4e6, transparent: true, opacity: 0, depthWrite: false }));
    sp.userData.age = i / 14;
    scene.add(sp);
    return sp;
  });
  // dust drifting through the light
  const N = 180;
  const pos = new Float32Array(N * 3);
  const seed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    pos.set([-0.25 + Math.random() * 0.95, D + 0.05 + Math.random() * 0.6, -0.8 + Math.random() * 0.7], i * 3);
    seed[i] = Math.random() * 100;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  motes = new THREE.Points(geo, new THREE.PointsMaterial({ map: dot, color: 0xffe2b0, size: 0.0055, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
  motes.userData.seed = seed;
  scene.add(motes);
}

let lastAmb = 0;
function tickAmbience() {
  const t = secs();
  const dt = Math.min(0.1, t - lastAmb);
  lastAmb = t;
  // steam: rises, spreads and fades; thinner by day
  for (const sp of steam) {
    let a = sp.userData.age + dt / 3.2;
    if (a >= 1) a -= 1;
    sp.userData.age = a;
    const sway = Math.sin(t * 1.3 + a * 9 + sp.id) * 0.012 * a;
    sp.position.set(0.12 + sway, D + 0.1 + a * 0.2, -0.8 + Math.cos(t * 0.9 + sp.id) * 0.008 * a);
    sp.scale.setScalar(0.02 + a * 0.07);
    sp.material.opacity = Math.sin(a * Math.PI) * (0.16 - 0.08 * dayK);
  }
  // dust: slow Brownian drift, lit by the lamp at night and the window by day
  const p = motes.geometry.attributes.position, sd = motes.userData.seed;
  for (let i = 0; i < sd.length; i++) {
    const k = sd[i];
    let y = p.getY(i) + dt * (0.004 + 0.003 * Math.sin(t * 0.2 + k));
    if (y > D + 0.65) y = D + 0.05;
    p.setXYZ(i, p.getX(i) + Math.sin(t * 0.37 + k) * dt * 0.006, y, p.getZ(i) + Math.cos(t * 0.29 + k * 1.3) * dt * 0.006);
  }
  p.needsUpdate = true;
  motes.material.opacity = 0.55 * lampK + 0.25 * dayK;
  // the cat breathes slowly, flicks an ear now and then, and looks up when a station comes in
  const c = cat;
  const br = Math.sin(t * 2.3);
  c.body.scale.set(1 + 0.012 * br, 1 + 0.035 * br, 1 + 0.012 * br);
  c.tail.scale.y = 1 + 0.02 * br;
  if (life.act === 'perk' && life.t0 > c.wake + 8) c.wake = life.t0;
  const w = Math.max(0, Math.min(1, (t - c.wake) / 0.6)) * (1 - Math.max(0, Math.min(1, (t - c.wake - 4) / 1.2)));
  c.head.rotation.x = -0.55 * ease(w);
  c.head.position.y = 0.062 + 0.03 * ease(w) + 0.002 * br;
  c.eyes.forEach((e) => { e.open.visible = w > 0.5; e.shut.visible = w <= 0.5; });
  if (t > c.twitch.at) { c.twitch = { ear: Math.random() < 0.5 ? 0 : 1, at: t + 5 + Math.random() * 10, from: t }; }
  c.ears.forEach((e, i) => { e.rotation.y = i === c.twitch.ear && t - (c.twitch.from || 0) < 0.35 ? Math.sin((t - c.twitch.from) * 40) * 0.5 : 0; });
}

function buildPadAndPen(at) {
  pad = new THREE.Group();
  pad.position.set(at.x, D, at.z);
  pad.rotation.y = 0.12;
  scene.add(pad);
  const edges = canvasTex(64, 64);
  { const g = edges.g; g.fillStyle = '#efe7d2'; g.fillRect(0, 0, 64, 64); for (let y = 0; y < 64; y += 2) { g.fillStyle = 'rgba(90,70,40,.18)'; g.fillRect(0, y, 64, 1); } }
  interactive(rbox(0.215, 0.004, 0.295, 0.0015, mat(0x7a6a4c, { roughness: 0.9 }), 0, 0.002, 0, pad, 2), 'pad', 'Copy sheet');
  interactive(box(0.205, 0.006, 0.282, mat(0xffffff, { map: edges.t, roughness: 0.95 }), 0, 0.007, 0.004, pad), 'pad', 'Copy sheet');
  padTex = canvasTex(512, 704);
  const top = mesh(new THREE.PlaneGeometry(0.205, 0.282), mat(0xffffff, { map: padTex.t, roughness: 0.95 }), 0, 0.0102, 0.004, pad);
  top.rotation.x = -Math.PI / 2;
  top.castShadow = false;
  interactive(top, 'pad', 'Copy sheet');
  const wire = mat(0xaaaaaa, { metalness: 1, roughness: 0.25 });
  for (let i = 0; i < 12; i++) {
    const r = mesh(new THREE.TorusGeometry(0.0075, 0.0011, 8, 20), wire, -0.0935 + i * 0.017, 0.009, -0.137, pad);
    r.rotation.y = Math.PI / 2;
  }

  // fountain pen, tip at the origin pointing down -y
  pen = new THREE.Group();
  const lacquer = phys(0x0e0e10, { roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.05 });
  const gold = mat(0xd4ab52, { metalness: 1, roughness: 0.22 });
  lathe([[0, -0.018], [0.0012, -0.016], [0.0032, -0.006], [0.0042, 0]], gold, 0, 0, 0, pen, 16);
  lathe([[0.0042, 0], [0.0048, 0.004], [0.0052, 0.03], [0.0056, 0.032], [0.0056, 0.1], [0.0052, 0.112], [0.0035, 0.12], [0, 0.121]], lacquer, 0, 0, 0, pen, 24);
  for (const y of [0.032, 0.1]) mesh(new THREE.TorusGeometry(0.0057, 0.0007, 6, 24), gold, 0, y, 0, pen).rotation.x = Math.PI / 2;
  box(0.0014, 0.045, 0.0016, gold, 0, 0.085, 0.0064, pen);
  mesh(new THREE.SphereGeometry(0.0013, 8, 6), gold, 0, 0.0625, 0.0064, pen);
  pen.rest = { pos: new THREE.Vector3(at.x + 0.15, D + 0.006, at.z + 0.02), rot: new THREE.Euler(0, 0.3, Math.PI / 2) };
  scene.add(pen);
}

// ---------- the listener ----------

const TORSO = [[-0.14, 0.185], [-0.04, 0.19], [0.12, 0.172], [0.3, 0.185], [0.44, 0.195], [0.54, 0.19], [0.59, 0.165], [0.62, 0.12], [0.64, 0.07], [0.65, 0]];
const TSX = 1.2, TSZ = 0.68;

function torsoProfile() {
  const ys = [];
  for (let i = 0; i < 37; i++) ys.push(-0.14 + i * 0.02);
  ys.push(0.6, 0.612, 0.624, 0.634, 0.642, 0.647, 0.65);
  return [[0, -0.14], ...ys.map((y) => [profileAt(TORSO, y), y])];
}

/** The jacket's front, painted onto the torso: shirt, tie, lapels, buttons, pockets. */
function paintSuit(pts) {
  const W = 1024, H = 512, T = canvasTex(W, H), g = T.g, n = pts.length;
  const vOf = (y) => { for (let i = 1; i < n; i++) if (y <= pts[i][1]) return (i - 1 + (y - pts[i - 1][1]) / Math.max(1e-6, pts[i][1] - pts[i - 1][1])) / (n - 1); return 1; };
  const P = ([x, y]) => [(0.5 + x / (2 * Math.PI * Math.max(0.05, profileAt(TORSO, y)) * TSX)) * W, (1 - vOf(y)) * H];
  const path = (list, close = true) => { g.beginPath(); list.forEach((p, i) => { const [a, b] = P(p); if (i) g.lineTo(a, b); else g.moveTo(a, b); }); if (close) g.closePath(); };
  const fill = (list, color, stroke) => { path(list); g.fillStyle = color; g.fill(); if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; g.stroke(); } };

  g.fillStyle = '#5b4a37'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 14000; i++) { g.fillStyle = Math.random() < 0.5 ? 'rgba(25,18,10,.2)' : 'rgba(160,140,110,.13)'; g.fillRect(Math.random() * W, Math.random() * H, 2, 1); }
  for (const u of [0.25, 0.75]) {
    const grd = g.createLinearGradient((u - 0.08) * W, 0, (u + 0.08) * W, 0);
    grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(0.5, 'rgba(0,0,0,.22)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; g.fillRect((u - 0.08) * W, 0, 0.16 * W, H);
  }
  g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, 2, H); g.fillRect(W - 2, 0, 2, H);
  // the cutaway below the last button shows the trousers
  fill([[0, 0.03], [0.085, -0.14], [-0.085, -0.14]], '#2c2c33');
  // shirt and tie
  fill([[-0.05, 0.652], [0.05, 0.652], [0, 0.32]], '#e7e2d6');
  const tie = [[-0.012, 0.645], [0.012, 0.645], [0.009, 0.605], [0.024, 0.37], [0, 0.335], [-0.024, 0.37], [-0.009, 0.605]];
  fill(tie, '#7a1f24');
  g.save(); path(tie); g.clip();
  g.strokeStyle = 'rgba(225,185,115,.55)'; g.lineWidth = 3;
  for (let k = 0; k < 14; k++) { const [a, b] = P([-0.04, 0.33 + k * 0.025]); const [c, d] = P([0.04, 0.37 + k * 0.025]); g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.stroke(); }
  g.restore();
  // lapels with pick stitching
  for (const s of [-1, 1]) {
    fill([[s * 0.048, 0.652], [s * 0.105, 0.53], [s * 0.088, 0.508], [s * 0.112, 0.49], [s * 0.012, 0.285], [0, 0.32]], '#514130', 'rgba(15,10,5,.8)');
    g.setLineDash([3, 4]); g.strokeStyle = 'rgba(200,180,150,.4)'; g.lineWidth = 1.2;
    path([[s * 0.099, 0.528], [s * 0.104, 0.493], [s * 0.017, 0.298]], false); g.stroke();
    g.setLineDash([]);
  }
  // front edge and buttons
  g.strokeStyle = 'rgba(15,10,5,.85)'; g.lineWidth = 2.5;
  path([[0.004, 0.29], [0.004, 0.03], [0.085, -0.14]], false); g.stroke();
  for (const y of [0.24, 0.13]) {
    const [a, b] = P([-0.008, y]);
    g.fillStyle = '#21160d'; g.beginPath(); g.arc(a, b, 8, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,230,190,.25)'; g.beginPath(); g.arc(a - 2, b - 2, 3, 0, 7); g.fill();
  }
  // flap pockets, breast pocket and handkerchief on his left
  for (const s of [-1, 1]) fill([[s * 0.06, 0.075], [s * 0.165, 0.075], [s * 0.168, 0.035], [s * 0.062, 0.035]], '#56452f', 'rgba(15,10,5,.6)');
  fill([[0.085, 0.43], [0.092, 0.456], [0.102, 0.438], [0.112, 0.46], [0.124, 0.432]], '#eee9dd');
  fill([[0.078, 0.432], [0.15, 0.437], [0.15, 0.425], [0.078, 0.42]], '#4d3d2c', 'rgba(15,10,5,.6)');
  const hem = g.createLinearGradient(0, H - 14, 0, H);
  hem.addColorStop(0, 'rgba(0,0,0,0)'); hem.addColorStop(1, 'rgba(0,0,0,.45)');
  g.fillStyle = hem; g.fillRect(0, H - 14, W, 14);
  return T.t;
}

/** A hand on the wrist pivot: palm toward the body, thumb forward, fingers loosely curled. */
function buildHand(lower, side, skin) {
  const h = new THREE.Group();
  h.position.set(0, -0.27, 0);
  lower.add(h);
  const inward = -side;
  h.inward = inward;
  h.fingers = [];
  // palm: narrower and thicker towards the wrist, a domed back, the knuckles in an arc
  const pg = new RoundedBoxGeometry(0.03, 0.085, 0.072, 5, 0.0145);
  const pp = pg.attributes.position;
  for (let i = 0; i < pp.count; i++) {
    const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i);
    const w = (y + 0.0425) / 0.085; // 0 at the knuckles, 1 at the wrist
    const across = Math.max(0, 1 - (z / 0.036) ** 2);
    pp.setZ(i, z * (1 - 0.22 * w));
    pp.setX(i, x * (1 + 0.15 * w) - inward * 0.007 * across * Math.max(0, -x * inward / 0.015));
    pp.setY(i, y - 0.006 * across * (1 - w) ** 3);
  }
  mesh(smooth(pg), skin, 0, -0.045, 0, h);
  for (const [z, l1, l2] of [[0.026, 0.044, 0.032], [0.009, 0.05, 0.036], [-0.009, 0.047, 0.034], [-0.026, 0.038, 0.028]]) {
    const f1 = new THREE.Group();
    f1.position.set(0, -0.083, z);
    f1.rotation.z = inward * 0.5;
    h.add(f1);
    mesh(taper(0.0095, 0.0088, l1, 10), skin, 0, 0, 0, f1);
    const f2 = new THREE.Group();
    f2.position.y = -l1;
    f2.rotation.z = inward * 0.7;
    f1.add(f2);
    mesh(taper(0.0088, 0.0078, l2, 10), skin, 0, 0, 0, f2);
    const tip = new THREE.Object3D();
    tip.position.y = -l2;
    f2.add(tip);
    h.fingers.push([f1, f2, tip]);
  }
  const th = new THREE.Group();
  th.position.set(inward * 0.006, -0.022, 0.032);
  th.rotation.set(-0.7, 0, inward * 0.35);
  h.add(th);
  mesh(taper(0.0115, 0.0098, 0.036, 10), skin, 0, 0, 0, th);
  const th2 = new THREE.Group();
  th2.position.y = -0.036;
  th2.rotation.z = inward * 0.3;
  th.add(th2);
  mesh(taper(0.0098, 0.0088, 0.028, 10), skin, 0, 0, 0, th2);
  h.thumbTip = new THREE.Object3D();
  h.thumbTip.position.y = -0.028;
  th2.add(h.thumbTip);
  h.thumb = th;
  h.thumbRest = th.quaternion.clone();
  return h;
}

/** An Oxford shoe under the ankle (knee frame), toe towards +z. */
function buildShoe(knee, leather, soleM) {
  const g = new RoundedBoxGeometry(0.092, 0.07, 0.26, 4, 0.03);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i), y = p.getY(i), toe = Math.max(0, (z - 0.02) / 0.11);
    if (y > -0.012) p.setY(i, y - (y + 0.012) * 0.55 * toe);
    p.setX(i, p.getX(i) * (1 - 0.2 * toe * toe));
  }
  mesh(smooth(g), leather, 0, -0.431, 0.06, knee);
  rbox(0.095, 0.014, 0.268, 0.006, soleM, 0, -0.473, 0.062, knee, 2);
  rbox(0.07, 0.022, 0.07, 0.006, soleM, 0, -0.464, -0.035, knee, 2);
}

/**
 * His head: one dense sphere pushed into shape, so nose, lips and jaw are a single
 * skin, coloured by vertex; and his hair, the same shell a few millimetres out,
 * dipping under the skin where it is shaved to nothing.
 */
function sculptHead() {
  const bump = (x, y, cx, cy, sx, sy) => Math.exp(-(((x - cx) / sx) ** 2) - ((y - cy) / sy) ** 2);
  const base = (g, fn) => {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      // crowd the vertices to the front, where the detail is
      const r = Math.hypot(p.getX(i), p.getZ(i));
      const a = Math.atan2(p.getX(i), p.getZ(i)) || 0;
      const az = a - 0.6 * Math.sin(a);
      let x = Math.sin(az) * r * 0.9, y = p.getY(i) * 1.06, z = Math.cos(az) * r;
      if (y < 0) { // jaw and chin
        const k = -y / 0.106;
        x *= 1 - 0.22 * k ** 1.5;
        z += 0.018 * k * Math.max(0, z / 0.1);
        y *= 1 + 0.18 * k;
      }
      if (z > 0.06) z = 0.06 + (z - 0.06) * 0.8; // flatter face
      fn(i, x, y, z, az);
    }
  };

  const face = new THREE.SphereGeometry(0.1, 132, 150);
  const col = new Float32Array(face.attributes.position.count * 3);
  base(face, (i, x, y, z) => {
    let lips = 0, stubble = 0, socket = 0, flush = 0;
    if (z > 0.02) {
      const f = Math.min(1, (z - 0.02) / 0.03), ax = Math.abs(x);
      const ridge = ease((0.03 - y) / 0.042); // down the nose, 0 to 1
      const nose = y > -0.0135 ? 1 : Math.exp(-(((y + 0.0135) / 0.0088) ** 2));
      const top = y < 0.026 ? 1 : Math.exp(-(((y - 0.026) / 0.012) ** 2));
      let d = nose * top * (0.004 + 0.017 * ridge) * Math.exp(-((x / (0.0068 + 0.0045 * ridge)) ** 2));
      d += 0.0085 * bump(ax, y, 0.0115, -0.0195, 0.0055, 0.0065);              // nostrils
      d -= 0.0025 * bump(ax, y, 0.0062, -0.0275, 0.0032, 0.0028);
      d += 0.0062 * bump(ax, y, 0.031, 0.0265, 0.021, 0.0085);                 // brow
      socket = bump(ax, y, 0.031, 0.0085, 0.0155, 0.0095);
      d -= 0.0115 * socket;
      flush = bump(ax, y, 0.046, -0.017, 0.018, 0.013);
      d += 0.0048 * flush;                                                      // cheekbones
      d -= 0.0035 * bump(ax, y, 0.043, -0.05, 0.014, 0.018);                   // and the hollow below
      d -= 0.0022 * bump(ax - 0.55 * (-0.03 - y), y, 0.02, -0.04, 0.0035, 0.014); // crease from nose to mouth
      d += 0.0028 * bump(x, y, 0, -0.055, 0.026, 0.018);
      const curve = -0.0565 + 1.6 * ax * ax;                                    // the mouth, corners a touch up
      const w = Math.exp(-((ax / 0.0175) ** 4));
      d += w * (0.0032 * Math.exp(-(((y - curve - 0.0042) / 0.0032) ** 2)) + 0.0042 * Math.exp(-(((y - curve + 0.0052) / 0.0038) ** 2)) - 0.0034 * Math.exp(-(((y - curve) / 0.0014) ** 2)));
      lips = w * Math.exp(-(((y - curve + 0.0005) / 0.0068) ** 4));
      d -= 0.0032 * bump(x, y, 0, -0.0745, 0.016, 0.005);
      d += 0.0085 * bump(x, y, 0, -0.096, 0.019, 0.014);                       // chin
      d -= 0.0012 * bump(x, y, 0, -0.037, 0.0028, 0.007);                      // philtrum
      z += d * f;
      stubble = f * Math.min(1, Math.max(0, (-0.03 - y) / 0.03)) * (1 - lips);
    }
    face.attributes.position.setXYZ(i, x, y, z);
    const shade = 1 - 0.2 * socket - 0.17 * stubble;
    col[i * 3] = shade * (1 - 0.06 * lips - 0.05 * stubble);
    col[i * 3 + 1] = shade * (1 - 0.32 * lips - 0.09 * flush);
    col[i * 3 + 2] = shade * (1 - 0.28 * lips - 0.09 * flush + 0.05 * stubble);
  });
  face.setAttribute('color', new THREE.BufferAttribute(col, 3));

  const hair = new THREE.SphereGeometry(0.1, 160, 90);
  base(hair, (i, x, y, z, az) => {
    const a = Math.abs(az);
    const st = (v, lo, hi) => ease((v - lo) / (hi - lo));
    // how low it grows: short sideburns, over the ear, then down to the nape
    const low = -0.006 + 0.014 * st(a, 1.38, 1.52) - 0.02 * st(a, 1.72, 1.95) - 0.036 * st(a, 1.95, 2.7);
    const edge = 1.16 + 0.12 * st(-y, -0.03, 0.01); // the sideburn narrows as it comes down
    const h = st(y, low - 0.014, low + 0.014) * st(a, edge, edge + 0.1);
    const strand = 0.006 * h * Math.sin(az * 95 + 3 * Math.sin(y * 160)) * Math.sin(az * 41);
    const k = lerp(0.84, 0.975, st(a, 0.8, 1.1)) + 0.06 * h + strand; // well inside the skin at the front, clear of the eye sockets
    hair.attributes.position.setXYZ(i, x * k, y * k, z * k);
  });
  return { face: smooth(face), hair: smooth(hair) };
}

function buildMan() {
  const tweed = weaveTex(256);
  tweed.repeat.set(10, 10);
  const cloth = { roughness: 0.88, sheen: 0.45, sheenRoughness: 0.6, sheenColor: 0x6e604f, bumpMap: tweed, bumpScale: 1.2 };
  const coat = phys(0x5b4a37, cloth);
  const trousers = phys(0x2c2c33, { ...cloth, sheenColor: 0x5a5a66 });
  const leather = phys(0x1c120c, { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12 });
  const soleM = mat(0x0d0a08, { roughness: 0.7 });
  const skin = phys(0xb88068, { roughness: 0.55, sheen: 0.25, sheenColor: 0xff9a80, sheenRoughness: 0.5 });
  const felt = phys(0x2b2622, { roughness: 0.95, sheen: 1, sheenRoughness: 0.45, sheenColor: 0x6a5e52 });
  const shirt = mat(0xe7e2d6, { roughness: 0.7 });
  const hairM = phys(0x2a1d14, { roughness: 0.7, sheen: 0.6, sheenColor: 0x6b5040 });
  const dark = mat(0x16100c, { roughness: 0.4 });

  const limb = (parent, x, y, len, r1, r2, m) => {
    const p = new THREE.Group();
    p.position.set(x, y, 0);
    parent.add(p);
    mesh(taper(r1, r2, len), m, 0, 0, 0, p);
    return p;
  };

  const root = new THREE.Group();
  scene.add(root);
  const hips = new THREE.Group();
  root.add(hips);
  const legs = [-1, 1].map((side) => {
    const hip = limb(hips, side * 0.1, 0, 0.44, 0.088, 0.062, trousers);
    const knee = limb(hip, 0, -0.44, 0.42, 0.062, 0.05, trousers);
    buildShoe(knee, leather, soleM);
    return { hip, knee };
  });

  // torso: one lathed jacket, with the front painted on
  const torso = new THREE.Group();
  hips.add(torso);
  const prof = torsoProfile();
  const jacket = mesh(new THREE.LatheGeometry(v2(prof), 56, Math.PI), phys(0xffffff, { ...cloth, map: paintSuit(prof) }), 0, 0, 0, torso);
  jacket.scale.set(TSX, 1, TSZ);
  // the neck's lower half stays with the shoulders, so the collar fits however he holds his head
  mesh(taper(0.049, 0.052, 0.1, 32), skin, 0, 0.72, 0, torso);
  // shirt collar: a band with some thickness around the neck, open at the front, points either side of the knot
  const band = new THREE.LatheGeometry(v2([[0.053, 0.632], [0.0556, 0.632], [0.0568, 0.66], [0.0559, 0.687], [0.0541, 0.692], [0.0529, 0.687], [0.053, 0.632]]), 48, 0.3, Math.PI * 2 - 0.6);
  mesh(band, mat(0xe7e2d6, { roughness: 0.7, side: THREE.DoubleSide }), 0, 0, 0.002, torso);
  for (const s of [-1, 1]) {
    const pt = rbox(0.022, 0.03, 0.004, 0.0015, shirt, s * 0.024, 0.638, 0.05, torso, 2);
    pt.rotation.set(-0.35, s * 0.35, s * 0.5);
  }
  const roll = mesh(new THREE.TorusGeometry(0.062, 0.016, 10, 24, Math.PI), coat, 0, 0.642, -0.004, torso);
  roll.rotation.x = -Math.PI / 2;
  const knot = rbox(0.024, 0.022, 0.014, 0.005, mat(0x7a1f24, { roughness: 0.6 }), 0, 0.64, 0.05, torso);
  knot.rotation.x = -0.25;

  // head: neck, skull and jaw, features, hair, fedora
  const head = new THREE.Group();
  head.position.set(0, 0.68, 0);
  torso.add(head);
  mesh(taper(0.046, 0.047, 0.08, 32), skin, 0, 0.08, 0, head); // upper neck, turns with the head
  const { face, hair } = sculptHead();
  const faceM = skin.clone();
  faceM.vertexColors = true;
  mesh(face, faceM, 0, 0.11, 0.008, head);
  mesh(hair, hairM, 0, 0.11, 0.008, head);
  // eyes set into the sockets, behind lids that blink
  const eyeWhite = phys(0xd9d2c6, { roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.1 });
  const iris = phys(0x4a3a26, { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 });
  const cap = (r, a) => new THREE.SphereGeometry(r, 28, 12, 0, Math.PI * 2, 0, a).rotateX(Math.PI / 2); // a cap facing forward
  const eyes = [-1, 1].map((s) => {
    const e = new THREE.Group();
    e.position.set(s * 0.0315, 0.119, 0.0775);
    head.add(e);
    const ball = new THREE.Group();
    e.add(ball);
    mesh(new THREE.SphereGeometry(0.0118, 28, 20), eyeWhite, 0, 0, 0, ball);
    mesh(cap(0.0121, 0.45), iris, 0, 0, 0, ball);
    mesh(cap(0.0123, 0.2), dark, 0, 0, 0, ball);
    const lid = mesh(new THREE.SphereGeometry(0.0131, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), skin, 0, 0, 0, e);
    const under = mesh(new THREE.SphereGeometry(0.0128, 28, 14, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), skin, 0, 0, 0, e);
    under.rotation.x = 0.42;
    lid.rotation.z = s * -0.1; // the outer corners droop: he's tired
    // eyebrow: a tapering curve along the ridge
    const brow = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(v3([[s * 0.0125, 0.1365, 0.101], [s * 0.03, 0.1415, 0.0985], [s * 0.05, 0.1355, 0.0835]])), 20, 0.0034, 8);
    { const q = brow.attributes.position, c = new THREE.Vector3();
      for (let i = 0; i < q.count; i++) { // thinner towards the temple, flat against the skin
        const k = Math.floor(i / 9) / 20;
        c.fromBufferAttribute(q, i);
        q.setY(i, lerp(0.1365 + 0.02 * k * (1 - k) - 0.001 * k, c.y, 1.15 - 0.75 * k));
      } }
    mesh(smooth(brow), hairM, 0, 0, 0, head);
    // ear: a shell with a rolled rim
    const ear = new THREE.Group();
    ear.position.set(s * 0.089, 0.103, -0.002);
    ear.rotation.set(-0.18, s * 0.35, s * -0.12);
    head.add(ear);
    mesh(new THREE.SphereGeometry(0.018, 20, 14), skin, 0, -0.001, 0, ear).scale.set(0.24, 1.28, 0.7);
    const rim = mesh(new THREE.TorusGeometry(0.0145, 0.0034, 10, 28, Math.PI * 1.45), skin, s * 0.0025, 0.003, 0, ear);
    rim.rotation.y = Math.PI / 2;
    rim.scale.set(0.78, 1.28, 1);
    rim.geometry.rotateZ(-1.75); // open towards the cheek
    return { ball, lid };
  });

  const hat = new THREE.Group();
  hat.position.set(0, 0.165, 0.005);
  hat.scale.set(0.96, 1, 1.06);
  head.add(hat);
  const crown = new THREE.LatheGeometry(v2([[0.096, 0.003], [0.099, 0.03], [0.097, 0.065], [0.088, 0.095], [0.066, 0.113], [0.035, 0.108], [0, 0.1]]), 56, Math.PI);
  { const p = crown.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), z = p.getZ(i);
      if (z > 0 && y > 0.05) p.setX(i, p.getX(i) * (1 - 0.22 * Math.min(1, z / 0.1) * Math.min(1, (y - 0.05) / 0.06)));
    } }
  mesh(smooth(crown), felt, 0, 0, 0, hat);
  lathe([[0.0985, 0], [0.1008, 0.013], [0.0998, 0.027]], dark, 0, 0, 0, hat, 56);
  rbox(0.008, 0.02, 0.026, 0.003, dark, 0.1, 0.013, -0.02, hat);
  const brim = new THREE.LatheGeometry(v2([[0.094, 0.004], [0.125, 0], [0.158, 0.006], [0.168, 0.014], [0.17, 0.018], [0.164, 0.017], [0.155, 0.012], [0.125, 0.006], [0.094, 0.01]]), 64, Math.PI);
  { const p = brim.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i);
      p.setY(i, p.getY(i) - 0.028 * Math.max(0, (z - 0.06) / 0.11) ** 2 + 0.012 * Math.max(0, (-z - 0.06) / 0.11) ** 2);
    } }
  mesh(smooth(brim), felt, 0, 0, 0, hat);

  // arms: shoulder to elbow 0.3, elbow to palm 0.31 (the IK lengths)
  const arms = [-1, 1].map((side) => {
    const upper = limb(torso, side * 0.22, 0.54, 0.3, 0.064, 0.052, coat);
    const lower = limb(upper, 0, -0.3, 0.24, 0.052, 0.043, coat);
    cyl(0.039, 0.037, 0.016, shirt, 0, -0.281, 0, lower, 24); // shirt cuff showing past the sleeve
    const hand = buildHand(lower, side, skin);
    return { upper, lower, hand, a: 0.3, b: 0.31, side, qU: new THREE.Quaternion(), qL: new THREE.Quaternion() };
  });
  // arms[0] is his right (local -x), arms[1] his left
  return { root, hips, torso, head, legs, eyes, right: arms[0], left: arms[1] };
}

// two-bone IK for an arm, in the torso's frame
const DOWN = new THREE.Vector3(0, -1, 0);
const _v = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3(), _f = new THREE.Vector3(), _q = new THREE.Quaternion();
function solveArm(arm, target, pole) {
  const torso = arm.upper.parent;
  torso.updateWorldMatrix(true, false);
  const t = torso.worldToLocal(_v.copy(target)).sub(arm.upper.position);
  const d = Math.max(0.05, Math.min(t.length(), (arm.a + arm.b) * 0.995));
  const dir = t.normalize();
  const A = Math.acos(Math.max(-1, Math.min(1, (arm.a * arm.a + d * d - arm.b * arm.b) / (2 * arm.a * d))));
  _p.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
  _u.copy(dir).multiplyScalar(Math.cos(A)).addScaledVector(_p, Math.sin(A));
  arm.qU.setFromUnitVectors(DOWN, _u);
  _f.copy(dir).multiplyScalar(d).addScaledVector(_u, -arm.a).normalize().applyQuaternion(_q.copy(arm.qU).invert());
  arm.qL.setFromUnitVectors(DOWN, _f);
}
const _rest = new THREE.Quaternion(), _e = new THREE.Euler();
function poseArm(arm, swing, target, w, pole) {
  _rest.setFromEuler(_e.set(swing, 0, arm.side * -0.08));
  if (w > 0 && target) {
    solveArm(arm, target, pole);
    arm.upper.quaternion.slerpQuaternions(_rest, arm.qU, w);
    arm.lower.quaternion.slerpQuaternions(_rest.setFromEuler(_e.set(-0.2, 0, 0)), arm.qL, w);
  } else {
    arm.upper.quaternion.copy(_rest);
    arm.lower.quaternion.setFromEuler(_e.set(-0.2, 0, 0));
  }
}

// ---------- the intro, as a function of time ----------

const PATH = [new THREE.Vector2(2.9, 1.2), new THREE.Vector2(0.85, 0.55), new THREE.Vector2(0.05, 0.18)];
const PATH_LEN = PATH[0].distanceTo(PATH[1]) + PATH[1].distanceTo(PATH[2]);
const WALK = [1.0, 4.4];
const CAM_A = { pos: new THREE.Vector3(-1.75, 1.65, 2.95), look: new THREE.Vector3(0.6, 0.95, 0.6) };
const CAM_F = { pos: new THREE.Vector3(1.2, 1.8, 1.22), look: new THREE.Vector3(-0.14, 0.88, -0.44) };
const POLE_R = new THREE.Vector3(-0.6, -1, -0.5);
const POLE_L = new THREE.Vector3(0.6, -1, -0.5);
const _lh = new THREE.Vector3(), _rh = new THREE.Vector3(), _look = new THREE.Vector3(), _cam = new THREE.Vector3();
let leftRest, rightWrite, grip;
let penGrip;

/**
 * Curl his right hand (palm +x) round a pen: thumb and index tips pinch it, the middle finger
 * under it, ring and little fingers tucked. Returns the pen's pose in hand space: through the
 * pinch, back over the web of the thumb, the nib a little past the fingertips.
 */
function writingGrip(h) {
  const th = h.thumb;
  th.position.set(0.011, -0.042, 0.035);
  th.rotation.set(0.17, -0.05, 0.56);
  th.children.find((c) => c.isGroup).rotation.z = 0.29;
  [[0.71, 0.97], [0.8, 1.0], [1.05, 1.3], [1.15, 1.4]].forEach(([a, b], i) => {
    h.fingers[i][0].rotation.z = a;
    h.fingers[i][1].rotation.z = b;
  });
  h.updateMatrixWorld(true);
  const at = (o) => h.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
  const pinch = at(h.fingers[0][2]).add(at(h.thumbTip)).multiplyScalar(0.5);
  const dir = pinch.clone().sub(new THREE.Vector3(0, -0.07, 0.042)).normalize();
  return { pos: pinch.addScaledVector(dir, 0.035), q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir) };
}

/**
 * His left hand on the tuning knob, in world space: the palm just off the knob's near
 * side, fingers across its face and hooked round the far rim, thumb on the near rim.
 */
function gripPose(inward) {
  const k = radio.tune, q = k.getWorldQuaternion(new THREE.Quaternion());
  const n = new THREE.Vector3(0, 0, 1).applyQuaternion(q); // out of the panel
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const face = k.localToWorld(new THREE.Vector3(0, 0, 0.024));
  // fingers carry on the way his forearm meets the panel: across and a little down, leaning in
  const A = new THREE.Vector3(1, 0, 0).applyQuaternion(q).multiplyScalar(Math.cos(0.5)).addScaledVector(up, -Math.sin(0.5));
  A.multiplyScalar(Math.cos(0.15)).addScaledVector(n, -Math.sin(0.15)).normalize();
  const P = n.clone().negate().addScaledVector(A, n.dot(A)).normalize(); // the way the palm faces
  const X = P.clone().multiplyScalar(inward), Y = A.clone().negate(), Z = new THREE.Vector3().crossVectors(X, Y);
  const wrist = face.clone().addScaledVector(P, -0.025).addScaledVector(A, -0.105).addScaledVector(up, 0.008);
  // thumb: from its root on the hand to the knob's near rim
  const rim = Z.clone().multiplyScalar(0.3).addScaledVector(A, -0.9);
  rim.addScaledVector(n, -rim.dot(n)).normalize();
  const target = k.localToWorld(new THREE.Vector3(0, 0, 0.01)).addScaledVector(rim, 0.036);
  const root = wrist.clone().addScaledVector(X, inward * 0.006).addScaledVector(Y, -0.022).addScaledVector(Z, 0.032);
  const d = target.sub(root).normalize();
  return {
    wrist,
    q: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z)),
    thumb: new THREE.Quaternion().setFromUnitVectors(DOWN, new THREE.Vector3(d.dot(X), d.dot(Y), d.dot(Z))),
  };
}

/** Close a hand from its loose rest (0) to the knob grip (1). */
function curl(h, k) {
  for (const [f1, f2] of h.fingers) {
    f1.rotation.z = h.inward * lerp(0.5, 0.2, k);
    f2.rotation.z = h.inward * lerp(0.7, 1.2, k);
  }
  h.thumb.quaternion.slerpQuaternions(h.thumbRest, grip.thumb, k);
}

function pathAt(dist) {
  const l1 = PATH[0].distanceTo(PATH[1]);
  if (dist <= l1) return { p: PATH[0].clone().lerp(PATH[1], dist / l1), dir: PATH[1].clone().sub(PATH[0]) };
  const k = Math.min(1, (dist - l1) / PATH[1].distanceTo(PATH[2]));
  return { p: PATH[1].clone().lerp(PATH[2], k), dir: PATH[2].clone().sub(PATH[1]) };
}

// ---------- his life at the desk ----------
// Between transmissions he looks round the room, taps his pen, checks the watch and,
// late at night, nods off. When a signal comes in clearly he sits up and leans towards it.

const SPOTS = {
  watch: new THREE.Vector3(0.63, D + 0.01, -0.19),
  clock: new THREE.Vector3(-0.35, 1.78, -0.885),
  window: new THREE.Vector3(-1.45, 1.45, -0.9),
  mug: new THREE.Vector3(0.12, D + 0.07, -0.8),
  cat: new THREE.Vector3(0.285, D + 0.06, -0.665),
  radio: new THREE.Vector3(-0.3, D + 0.2, -0.52),
  pad: new THREE.Vector3(0.1, D, -0.28),
};
const life = { act: 'rest', t0: 0, until: 0, heard: false, yaw: 0.2, pitch: 0.35, roll: 0, lean: 0 };
const pickW = (opts) => { let r = Math.random() * opts.reduce((a, o) => a + o[1], 0); return opts.find((o) => (r -= o[1]) < 0) || opts[0]; };

function chooseAct(t) {
  const heard = !!app.radio?.on && (app.clarity || 0) >= 0.5;
  const start = (act, a, b) => Object.assign(life, { act, t0: t, until: t + a + Math.random() * (b - a) });
  if (heard && !life.heard) { life.heard = true; start('perk', 2.2, 2.8); return; }
  if (!heard) life.heard = false;
  if (t < life.until) return;
  const hour = new Date(now()).getHours();
  const late = hour >= 23 || hour < 5;
  if (heard) {
    const [act] = pickW([['listen', 8], ['watch', 1], ['pad', 2]]);
    start(act, ...(act === 'listen' ? [6, 11] : [1.6, 3]));
    return;
  }
  const [act] = pickW([['rest', 5], ['window', dayK > 0.3 ? 2.5 : 1.2], ['clock', 1], ['watch', 1.4], ['tap', 1.6], ['cat', 1.2], ['mug', 0.6], ['doze', late && app.radio?.on ? 1.6 : late ? 0.8 : 0]]);
  const len = { rest: [4, 9], window: [2.5, 5], clock: [1.4, 2.2], watch: [1.5, 2.4], tap: [2, 3.5], cat: [2, 3.5], mug: [1.2, 2], doze: [7, 9] }[act];
  start(act, ...len);
}

/** How he holds himself now: where he looks, how far he leans, a tilt of the head, a pen tap. */
function lifePose(t, writing) {
  chooseAct(t);
  const a = life.act;
  const k = (t - life.t0) / Math.max(0.1, life.until - life.t0);
  const pose = { at: SPOTS.pad, lean: 0, roll: 0, droop: 0, tap: false, speed: 0.06 };
  if (writing) return { ...pose, droop: 0.12, speed: 0.1 };
  if (a === 'perk') return { ...pose, at: SPOTS.radio, lean: 0.09, speed: 0.14 };
  if (a === 'listen') return { ...pose, at: SPOTS.radio, lean: 0.05, roll: -0.13 * Math.min(1, k * 4) };
  if (a === 'tap') return { ...pose, tap: true };
  if (a === 'doze') {
    // head sinks for most of it, then he jerks awake
    const sink = k < 0.82 ? ease(k / 0.82) : 0;
    return { ...pose, droop: 0.55 * sink, lean: 0.07 * sink, speed: k < 0.82 ? 0.03 : 0.3 };
  }
  if (a === 'rest') return { ...pose, at: k < 0.5 ? SPOTS.pad : SPOTS.radio, lean: -0.03 };
  return { ...pose, at: SPOTS[a] || SPOTS.pad, lean: a === 'window' ? -0.04 : 0 };
}

/** Head yaw and pitch (in the torso's frame) that turn him towards p; his eyes do the rest. */
function lookAt(m, p) {
  const d = m.torso.worldToLocal(_v.copy(p)).sub(m.head.position);
  d.y -= 0.11;
  return {
    yaw: 0.85 * Math.max(-1.15, Math.min(1.15, Math.atan2(d.x, d.z))),
    pitch: 0.6 * Math.max(-0.6, Math.min(0.8, Math.atan2(-d.y, Math.hypot(d.x, d.z)))),
  };
}

/** Pose everything for intro time t (seconds); t >= INTRO_LEN is the resting desk scene. */
function applyScene(t, live) {
  const m = man;
  // door and hall light
  const open = span(t, 0.1, 1.4) * (1 - span(t, 6, 7.5) * 0.85);
  door.rotation.y = 1.35 * open;
  hallLight.intensity = 30 * open * (1 - 0.85 * dayK); // by day the hall light is off

  // walking
  const wk = (t - WALK[0]) / (WALK[1] - WALK[0]);
  const walking = wk > 0 && wk < 1;
  const dist = Math.max(0, Math.min(1, wk)) * PATH_LEN;
  const { p, dir } = pathAt(dist);
  const heading = Math.atan2(dir.x, dir.y);
  const phase = dist / 0.36 * Math.PI;
  const turn = span(t, 4.2, 5.0);
  const faceDesk = Math.PI;
  let yaw = heading + (((faceDesk - heading + Math.PI) % (2 * Math.PI)) - Math.PI) * turn;

  // sitting down and scooting in
  const sit = span(t, 5.0, 6.3);
  const scoot = span(t, 6.3, 7.1);
  const hipZ = lerp(lerp(p.y, 0.4, sit), 0.28, scoot);
  const hipX = lerp(p.x, 0.02, sit);
  m.root.position.set(hipX, 0, hipZ);
  m.root.rotation.y = yaw;
  chair.position.set(lerp(-0.14, 0.02, span(t, 4.4, 5.2)), 0, lerp(lerp(0.52, 0.44, span(t, 4.4, 5.2)), 0.3, scoot));
  chair.rotation.y = lerp(-0.45, 0, span(t, 4.4, 5.2));

  const sw = walking ? Math.sin(phase) : 0;
  const cw = walking ? Math.cos(phase) : 0;
  const breathe = Math.sin(secs() * 1.7) * 0.012;
  const writing = live && (secs() < writeUntil);
  const lp = live ? lifePose(secs(), writing) : null;
  if (lp) life.lean = lerp(life.lean, lp.lean, 0.04);
  m.hips.rotation.z = live ? Math.sin(secs() * 0.31) * 0.012 : 0; // shifting his weight
  // the knob is past arm's length: he leans in and brings his left shoulder round to reach it
  const reachKnob = span(t, 7.0, 7.7) * (1 - span(t, 8.6, 9.4));
  tuneReach = lerp(tuneReach, live && secs() - lastTune < 1.3 ? 1 : 0, 0.12);
  const reach = ease(Math.max(reachKnob, tuneReach));
  m.hips.position.y = lerp(0.92 + (walking ? 0.02 * Math.abs(cw) : 0), 0.53, sit);
  m.torso.rotation.x = lerp(0.04, 0.24, sit) + breathe + 0.3 * reach + (live ? life.lean : 0);
  m.torso.rotation.y = -0.22 * reach;
  m.legs[0].hip.rotation.x = lerp(0.42 * sw, -1.52, sit);
  m.legs[1].hip.rotation.x = lerp(-0.42 * sw, -1.52, sit);
  m.legs[0].knee.rotation.x = lerp(0.05 + 0.65 * Math.max(0, -cw), 1.5, sit);
  m.legs[1].knee.rotation.x = lerp(0.05 + 0.65 * Math.max(0, cw), 1.5, sit);

  // hands: rest -> reach for the pen and the tuning knob -> desk pose
  m.root.updateMatrixWorld(true);
  const armsW = span(t, 6.0, 7.2);
  _lh.copy(leftRest).lerp(grip.wrist, reach);
  m.left.b = 0.31 - 0.04 * reach; // aim the wrist, not the palm, while he holds the knob
  _f.copy(pen.rest.pos).add(_v.set(0, 0.06, 0));
  _rh.copy(rightWrite).lerp(_f, span(t, 6.9, 7.7)).lerp(rightWrite, span(t, 8.0, 8.8));
  if (lp?.tap) _rh.y += 0.014 * Math.max(0, Math.sin(secs() * 9)) ** 3; // drumming the pen on the pad
  if (writing) _rh.add(_v.set(0.012 * Math.sin(secs() * 13), 0.006 * Math.abs(Math.sin(secs() * 26)), 0.005 * Math.sin(secs() * 7)));
  poseArm(m.left, -0.35 * sw, _lh, armsW, POLE_L);
  poseArm(m.right, 0.35 * sw, _rh, armsW, POLE_R);
  // wrists turn palm-down once his hands are on the desk
  m.right.hand.rotation.y = 1.0 * armsW;
  m.left.hand.rotation.set(0, -1.2 * armsW, 0);
  if (reach > 0) m.left.hand.quaternion.slerp(m.left.lower.getWorldQuaternion(_q).invert().multiply(grip.q), reach);
  curl(m.left.hand, reach);
  radio.tune.rotation.z = -knobTurn - span(t, 7.7, 8.4) * 0.8;

  // the pen: on the desk until he picks it up
  if (t >= 7.9 && pen.parent !== m.right.hand) {
    m.right.hand.add(pen);
    pen.position.copy(penGrip.pos);
    pen.quaternion.copy(penGrip.q);
  } else if (t < 7.9 && pen.parent !== scene) {
    scene.add(pen);
    pen.position.copy(pen.rest.pos);
    pen.rotation.copy(pen.rest.rot);
  }

  // head: follows the walk, then looks at the radio or the pad; at the desk, wherever his mind is
  if (lp) {
    const aim = lookAt(m, reach > 0.3 ? SPOTS.radio : lp.at);
    life.yaw = lerp(life.yaw, aim.yaw, lp.speed);
    life.pitch = lerp(life.pitch, aim.pitch + lp.droop, lp.speed);
    life.roll = lerp(life.roll, lp.roll, 0.05);
    m.head.rotation.set(life.pitch - 0.25 * reach, life.yaw, life.roll);
    for (const e of m.eyes) { // the eyes get there first, and go the rest of the way
      e.ball.rotation.y = lerp(e.ball.rotation.y, Math.max(-0.5, Math.min(0.5, aim.yaw / 0.85 - life.yaw)), 0.2);
      e.ball.rotation.x = lerp(e.ball.rotation.x, Math.max(-0.3, Math.min(0.35, aim.pitch / 0.6 - life.pitch)), 0.2);
    }
  } else {
    const lookRadio = lerp(0, 0.38, span(t, 7.0, 7.4)) * (1 - span(t, 8.6, 9.2));
    m.head.rotation.y = lerp(m.head.rotation.y, lookRadio, 0.08);
    m.head.rotation.x = lerp(0, 0.35, sit) - 0.25 * reach;
    life.yaw = m.head.rotation.y;
    life.pitch = m.head.rotation.x;
  }

  // eyelids: a blink every few seconds, heavy when he nods off
  const nap = lp?.droop > 0.2 ? Math.min(1, lp.droop / 0.4) : 0;
  const bt = secs() % 4.3, blink = Math.max(0, 1 - Math.abs(bt - 0.09) / 0.09) + (secs() % 12.9 > 8.6 ? Math.max(0, 1 - Math.abs(bt - 0.42) / 0.09) : 0);
  for (const e of m.eyes) e.lid.rotation.x = lerp(-0.2, 0.42, Math.max(nap, blink));

  // camera: wide shot following him in, then over to the desk
  const mv = span(t, 4.6, 10.2);
  m.head.getWorldPosition(_look);
  _look.lerp(CAM_A.look, 0.45);
  _cam.copy(CAM_A.pos).lerp(CAM_F.pos, mv);
  _look.lerp(CAM_F.look, mv);
  if (mv >= 1) {
    _cam.x += pointer.x * 0.05;
    _cam.y += pointer.y * 0.03;
  }
  camera.position.copy(_cam);
  camera.lookAt(_look);
  viewBlend = mv;
}

// ---------- live textures ----------

// The dial is printed glass, lit from behind: wavebands in metres along the top, the MHz
// scale, and the broadcasters at their frequencies, as the old sets printed their cities.
// Numbers stations are never printed: those you find yourself.
const DIAL_FONT = '"Futura","Century Gothic","Avenir Next","Trebuchet MS",sans-serif';
const DIAL_M = 44; // px of the 1024 either side of the scale

function dialNames(band) {
  const era = state.settings.era || 'now';
  const out = [];
  for (const b of catalog.broadcasters) {
    if (era === '1980s' ? !(b.closed && inEighties(b.yearsOnAir)) : b.closed) continue;
    for (const f of b.freqsKhz || []) if (f >= band.lo && f <= band.hi) out.push({ f, name: b.short });
  }
  return out.sort((a, b) => a.f - b.f);
}

function drawDial() {
  const on = !!app.radio?.on;
  const band = bandFor(state.settings.tune);
  const key = `${on}|${band.id}|${state.settings.era}`;
  if (key === dial.key) return;
  dial.key = key;
  const { g, c } = dial;
  const W = c.width, H = c.height, M = DIAL_M;
  const x = (v) => M + ((v - band.lo) / (band.hi - band.lo)) * (W - 2 * M);
  const grd = g.createRadialGradient(W / 2, H * 0.55, 40, W / 2, H * 0.55, W * 0.62);
  grd.addColorStop(0, on ? '#f4d08a' : '#5a4a30');
  grd.addColorStop(1, on ? '#bd7a30' : '#2e2416');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  const ink = on ? '#1c1005' : '#17110a';
  g.globalAlpha = 0.45; g.strokeStyle = ink; g.lineWidth = 2; g.strokeRect(14, 14, W - 28, H - 28); g.globalAlpha = 1;
  g.textAlign = 'center';
  // wavebands in metres
  g.fillStyle = on ? '#7d1408' : '#3a140e';
  g.font = `600 22px ${DIAL_FONT}`;
  for (const [name, a, b] of METER_BANDS) {
    if (b < band.lo || a > band.hi) continue;
    const x1 = x(Math.max(a, band.lo)), x2 = x(Math.min(b, band.hi));
    g.fillRect(x1, 64, Math.max(5, x2 - x1), 9);
    g.fillText(name.replace('m', ' m'), (x1 + x2) / 2, 54);
  }
  // the MHz scale: at most seven figures, tenths between them
  const lab = [100, 200, 250, 500, 1000, 2000, 5000].find((st) => (band.hi - band.lo) / st <= 6.5) || 5000;
  const minor = lab / 10;
  g.strokeStyle = g.fillStyle = ink;
  g.lineWidth = 2;
  g.beginPath(); g.moveTo(M, 176); g.lineTo(W - M, 176); g.stroke();
  g.font = `600 46px ${DIAL_FONT}`;
  for (let i = Math.ceil(band.lo / minor); i * minor <= band.hi; i++) {
    const v = i * minor, big = i % 10 === 0, mid = i % 5 === 0;
    g.lineWidth = big ? 4 : 2;
    g.beginPath(); g.moveTo(x(v), 176); g.lineTo(x(v), big ? 112 : mid ? 132 : 152); g.stroke();
    if (big) g.fillText(String(+(v / 1000).toFixed(2)), x(v), 228);
  }
  // broadcasters, staggered in two rows so the names don't collide
  g.font = `italic 600 28px ${DIAL_FONT}`;
  const rowEnd = [-1e9, -1e9];
  for (const { f, name } of dialNames(band)) {
    const w = g.measureText(name).width, cx = x(f);
    const row = rowEnd.findIndex((e) => cx - w / 2 > e + 12);
    if (row < 0) continue;
    rowEnd[row] = cx + w / 2;
    g.beginPath(); g.arc(cx, 186, 3.5, 0, 7); g.fill();
    g.fillText(name, cx, 272 + row * 32);
  }
  g.font = `600 20px ${DIAL_FONT}`;
  g.globalAlpha = 0.7;
  g.fillText(`${band.label} MHz`, W / 2, 340);
  g.globalAlpha = 1;
  dial.t.needsUpdate = true;
}

/** Where the pointer sits for frequency f, in the radio's frame. */
function pointerX(f) {
  const band = bandFor(f), M = DIAL_M / 1024;
  return dialPtr.userData.dx + (M + ((f - band.lo) / (band.hi - band.lo)) * (1 - 2 * M) - 0.5) * 0.24;
}

/** The dial lamp, the valves and the magic eye glow up as the set warms. */
function warmUp() {
  const w = app.radio?.warmth?.() ?? 0;
  dial.mat.emissiveIntensity = 0.04 + 0.5 * w; // more than this and the printing washes out
  dial.mat.color.setScalar(1 - 0.6 * w);
  dialLight.intensity = 0.35 * w;
  eye.mat.color.setScalar(0.25 + 0.75 * w);
  dialPtr.material.emissiveIntensity = w;
  const glow = w * (1 - 0.6 * dayK);
  radio.vents.color.setRGB(0.07 + 0.55 * glow, 0.04 + 0.22 * glow, 0.02 + 0.05 * glow);
  valveGlow.intensity = 0.5 * glow * (1 + 0.04 * Math.sin(secs() * 11) * Math.sin(secs() * 2.3));
}

let eyeLevel = -1;
function drawEye() {
  const on = !!app.radio?.on;
  const s = tunedTx();
  const level = !on ? 0 : app.live ? (app.live.dBm == null ? 0 : sUnits(app.live.dBm) / 9) : s ? s.level * (0.55 + 0.45 * app.radio.fade) : 0;
  const lv = on ? Math.round(level * 40) / 40 : -2;
  if (lv === eyeLevel) return;
  eyeLevel = lv;
  const { g } = eye;
  g.fillStyle = '#060a06'; g.fillRect(0, 0, 128, 128);
  if (on) {
    const shadow = (1 - level) * 1.1 + 0.08; // half-angle of the dark wedge
    g.fillStyle = '#62f08a';
    g.shadowColor = '#62f08a'; g.shadowBlur = 10;
    g.beginPath(); g.moveTo(64, 64);
    g.arc(64, 64, 60, -Math.PI / 2 + shadow, -Math.PI / 2 - shadow + 2 * Math.PI);
    g.closePath(); g.fill();
    g.shadowBlur = 0;
  }
  g.fillStyle = '#0c120c'; g.beginPath(); g.arc(64, 64, 16, 0, 7); g.fill();
  eye.t.needsUpdate = true;
}

function drawPad() {
  const c = app.copy || app.lastCopy;
  const filled = c ? c.groups.filter(Boolean).length : 0;
  const key = c ? `${c.key}|${filled}|${[...c.callups.keys()].join()}|${c.plaintext || ''}` : 'empty';
  if (key === padTex.key) return;
  if (c && filled > (drawPad.lastFilled || 0) && c.key === drawPad.lastKey) writeUntil = secs() + 1.4;
  drawPad.lastFilled = filled; drawPad.lastKey = c?.key;
  padTex.key = key;
  const { g, c: cv } = padTex;
  g.fillStyle = '#f1ead6'; g.fillRect(0, 0, cv.width, cv.height);
  g.strokeStyle = '#a9bdd3'; g.lineWidth = 2;
  for (let y = 112; y < cv.height; y += 40) { g.beginPath(); g.moveTo(0, y); g.lineTo(cv.width, y); g.stroke(); }
  g.strokeStyle = '#d0706a'; g.beginPath(); g.moveTo(62, 0); g.lineTo(62, cv.height); g.stroke();
  g.fillStyle = '#1d2a5a';
  g.textBaseline = 'alphabetic';
  const line = (i, text, font = `30px ${HAND}`, color = '#1d2a5a') => { g.font = font; g.fillStyle = color; g.fillText(text, 76, 104 + i * 40, cv.width - 90); };
  if (!c) {
    line(0, 'Copy sheet', `bold 34px ${HAND}`);
    line(2, 'Tune in a station.');
    line(3, 'What you hear gets');
    line(4, 'written down here.');
  } else {
    line(0, `${fmtUTC(c.start)} UTC  ${fmtKhz(c.freq)} kHz`, `26px ${HAND}`);
    line(1, c.title, `bold 30px ${HAND}`);
    const calls = [...c.callups.keys()];
    const byEar = c.recording && !c.tx.continuous;
    line(2, byEar ? 'Real recording:' : calls.length ? `Call ${calls.join(' ')}` : '');
    if (byEar) line(3, 'copying by ear');
    let row = 3;
    for (let i = 0; i < c.groups.length && row < 15; i += 3, row++) {
      line(row, c.groups.slice(i, i + 3).map((x) => x || '_____').join('  '), `32px ${TYPE}`, '#1d2a5a');
    }
    if (c.plaintext) line(Math.min(row + 1, 15), c.plaintext.slice(0, 34), `bold 28px ${HAND}`, '#a3202b');
    if (c.ended && !c.groups.length && !c.recording) line(row, '(no message)');
  }
  padTex.t.needsUpdate = true;
}

function drawBoard() {
  const t = now();
  const minute = Math.floor(t / 30000);
  if (board.key === minute) return;
  board.key = minute;
  const { g, c } = board;
  g.fillStyle = '#ece5d0'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#23262b'; g.font = `bold 28px ${TYPE}`; g.textAlign = 'left';
  g.fillText('ON THE AIR (UTC)', 24, 44);
  g.fillRect(24, 54, 464, 2);
  g.font = `22px ${TYPE}`;
  const list = transmissions(t, t + 4 * HOUR).filter((x) => x.start >= t - 60000).slice(0, 11);
  list.forEach((x, i) => {
    const d = new Date(x.start);
    const f = x.freqs?.[0] ?? x.freq;
    g.fillText(`${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())} ${f != null ? String(Math.round(f)).padStart(5) : '  ?  '} ${titleOf(x).slice(0, 22)}`, 24, 88 + i * 28);
  });
  if (!list.length) g.fillText('Nothing in the next 4 hours.', 24, 88);
  board.t.needsUpdate = true;
}

function drawClock() {
  const d = new Date(now());
  const s = d.getUTCSeconds() + d.getUTCMilliseconds() / 1000;
  const m = d.getUTCMinutes() + s / 60;
  const h = (d.getUTCHours() % 12) + m / 60;
  clockHands.s.rotation.z = -(s / 60) * Math.PI * 2;
  clockHands.m.rotation.z = -(m / 60) * Math.PI * 2;
  clockHands.h.rotation.z = -(h / 12) * Math.PI * 2;
}

// ---------- interaction ----------

const tip = document.createElement('div');
tip.className = 'scene-tip';
tip.hidden = true;
const hint = document.createElement('button');
hint.type = 'button';
hint.className = 'scene-hint';
hint.textContent = 'Switch on';
hint.hidden = true;
hint.addEventListener('click', () => document.getElementById('power').click());

function hit(e) {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(pointer.ndc, camera);
  return ray.intersectObjects(pickables, false)[0] || null;
}

function freqFromDial(uvx) {
  const band = bandFor(state.settings.tune);
  const M = 44 / 1024;
  const k = Math.min(1, Math.max(0, (uvx - M) / (1 - 2 * M)));
  return band.lo + k * (band.hi - band.lo);
}

function doTune(f) {
  tune(f);
}

function bindPointer(cv) {
  cv.addEventListener('pointermove', (e) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1;
    pointer.y = -((e.clientY / innerHeight) * 2 - 1);
    if (introOn) return;
    if (pointer.drag) {
      const dr = pointer.drag;
      if (dr.act === 'tune') {
        const nf = dr.f + (e.clientX - dr.x - (e.clientY - dr.y)) * (e.shiftKey ? 0.02 : 0.25);
        const ms = performance.now();
        if (dr.lt) dr.v = 0.6 * (dr.v || 0) + 0.4 * ((nf - dr.lf) / Math.max(1, ms - dr.lt)) * 1000; // kHz/s
        dr.lf = nf; dr.lt = ms;
        doTune(nf);
      } else if (dr.act === 'dial') {
        const h = hit(e);
        if (h?.object.userData.act === 'dial' && h.uv) doTune(freqFromDial(h.uv.x));
      }
      return;
    }
    const h = hit(e);
    cv.style.cursor = h ? 'pointer' : '';
    if (h) {
      tip.textContent = h.object.userData.tip;
      tip.style.left = `${e.clientX + 14}px`;
      tip.style.top = `${e.clientY + 14}px`;
      tip.hidden = false;
    } else tip.hidden = true;
  });
  cv.addEventListener('pointerleave', () => { tip.hidden = true; });
  cv.addEventListener('pointerdown', (e) => {
    if (introOn) return;
    const h = hit(e);
    if (!h) return;
    const act = h.object.userData.act;
    fly = 0;
    if (act === 'tune' || act === 'dial') {
      cv.setPointerCapture(e.pointerId);
      pointer.drag = { act, x: e.clientX, y: e.clientY, f: state.settings.tune };
      if (act === 'dial' && h.uv) doTune(freqFromDial(h.uv.x));
    } else if (act === 'power') document.getElementById('power').click();
    else if (act === 'band') {
      const i = BANDS.indexOf(bandFor(state.settings.tune));
      const nb = BANDS[(i + 1) % BANDS.length];
      doTune((nb.lo + nb.hi) / 2);
    } else if (act === 'pad') app.hooks.goto('#/listen');
    else if (act === 'log') app.hooks.goto('#/log');
    else if (act === 'schedule') app.hooks.goto('#/schedule');
    else if (act === 'watch') app.hooks.openWatch?.();
    else if (act === 'cat') cat.wake = secs();
  });
  cv.addEventListener('pointerup', () => {
    const dr = pointer.drag;
    pointer.drag = null;
    // let go while still turning: the flywheel carries on
    if (dr?.act === 'tune' && performance.now() - (dr.lt || 0) < 80 && Math.abs(dr.v || 0) > 5) {
      fly = Math.max(-400, Math.min(400, dr.v));
      flyF = flyLast = state.settings.tune;
    }
  });
  cv.addEventListener('wheel', (e) => {
    if (introOn) return;
    const h = hit(e);
    if (!h || !['tune', 'dial', 'radio', 'band', 'power', 'eye'].includes(h.object.userData.act)) return;
    e.preventDefault();
    fly = 0;
    const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    doTune(state.settings.tune + (e.deltaY > 0 ? -step : step));
  }, { passive: false });
}

// ---------- frame loop ----------

function layoutOffsets() {
  const w = innerWidth, h = innerHeight;
  if (w >= 1000) {
    const sheet = document.querySelector('.sheet')?.getBoundingClientRect();
    const rec = document.querySelector('.receiver')?.getBoundingClientRect();
    return { x: state.settings.roomOnly ? 0 : (sheet?.width || 0) / 2, y: Math.min(rec?.height || 0, h * 0.45) / 2 };
  }
  return { x: 0, y: h * 0.24 };
}

let offsets = { x: 0, y: 0 };
const still = matchMedia('(prefers-reduced-motion: reduce)');
const off = { x: null, y: 0 }; // where the picture is now, gliding to offsets as panels come and go
function onResize() {
  if (!renderer) return;
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.fov = innerWidth < 700 ? 55 : 42;
  offsets = layoutOffsets();
  camera.updateProjectionMatrix();
}

function frame() {
  const t = introOn ? secs() - introStart : INTRO_LEN;
  if (introOn && t >= INTRO_LEN) finishIntro();
  applyScene(Math.min(t, INTRO_LEN), !introOn);
  const k = ease(viewBlend);
  const now_ = secs(), dt = Math.min(0.1, now_ - lastFrame);
  lastFrame = now_;
  const g = off.x === null || still.matches ? 1 : 1 - Math.exp(-6 * dt);
  off.x += (offsets.x - off.x) * g;
  off.y += (offsets.y - off.y) * g;
  camera.setViewOffset(innerWidth, innerHeight, off.x * k, off.y * k, innerWidth, innerHeight);
  // knob follows the frequency
  if (fly) { // a flicked tuning knob runs on, slowing
    if (Math.abs(state.settings.tune - flyLast) > 0.02) fly = 0; // tuned some other way
    else {
      flyF += fly * dt;
      fly *= Math.exp(-2.2 * dt);
      if (Math.abs(fly) < 2) fly = 0;
      doTune(flyF);
      flyLast = state.settings.tune;
    }
  }
  const f = state.settings.tune;
  dialPtr.position.x += (pointerX(f) - dialPtr.position.x) * Math.min(1, dt * 9);
  if (lastTuneF !== null && f !== lastTuneF) { lastTune = secs(); knobTurn += (f - lastTuneF) * 0.15; }
  lastTuneF = f;
  updateDaylight();
  tickAmbience();
  drawDial(); warmUp(); drawEye(); drawPad(); drawBoard(); drawClock(); drawWatch();
  radio.power.rotation.z = app.radio?.on ? -0.9 : 0;
  // "switch on" label next to the power knob
  const showHint = !introOn && !app.radio?.on && document.body.classList.contains('mode-3d');
  hint.hidden = !showHint;
  if (showHint) {
    radio.power.getWorldPosition(_v).project(camera);
    hint.style.left = `${((_v.x + 1) / 2) * innerWidth}px`;
    hint.style.top = `${((1 - _v.y) / 2) * innerHeight}px`;
  }
  renderer.render(scene, camera);
}

function build() {
  const cv = document.getElementById('scene');
  renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.03, 30);
  // reflections for the varnish, brass and glass: a dark copy of this room
  const pmrem = new THREE.PMREMGenerator(renderer);
  envNight = pmrem.fromScene(roomEnv(false), 0.03).texture;
  envDay = pmrem.fromScene(roomEnv(true), 0.03).texture;
  scene.environment = envNight;
  pmrem.dispose();

  buildRoom();
  buildDesk();
  buildCat();
  buildAmbience();
  buildRadio();
  man = buildMan();
  // Put the pad where his writing hand naturally lands.
  rightWrite = new THREE.Vector3(0.14, D + 0.067, -0.3); // resting on his curled little finger
  penGrip = writingGrip(man.right.hand);
  leftRest = new THREE.Vector3(-0.12, D + 0.03, -0.3);
  radio.updateMatrixWorld(true);
  grip = gripPose(man.left.hand.inward);
  buildPadAndPen({ x: rightWrite.x - 0.01, z: rightWrite.z + 0.02 });

  document.body.append(tip, hint);
  bindPointer(cv);
  addEventListener('resize', onResize);
  const panels = new ResizeObserver(() => { offsets = layoutOffsets(); });
  panels.observe(document.querySelector('.receiver'));
  panels.observe(document.querySelector('.nameplate')); // changes width when the papers slide away
  onCopy(() => drawPad());
  built = true;
}

function startIntro() {
  introOn = true;
  introStart = secs();
  document.body.classList.add('intro');
  const ui = document.getElementById('intro-ui');
  ui.hidden = false;
  const d = new Date(now());
  document.getElementById('intro-caption').textContent = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC. Time to listen.`;
}

export function finishIntro() {
  introOn = false;
  document.body.classList.remove('intro');
  document.getElementById('intro-ui').hidden = true;
  onResize();
}

export function show({ intro = false } = {}) {
  if (!built) build();
  running = true;
  onResize();
  if (intro) startIntro(); else finishIntro();
  renderer.setAnimationLoop(frame);
}

export function hide() {
  if (!built) return;
  running = false;
  renderer.setAnimationLoop(null);
  tip.hidden = hint.hidden = true;
  if (introOn) finishIntro();
}

export function relayout() {
  if (running) onResize();
}


