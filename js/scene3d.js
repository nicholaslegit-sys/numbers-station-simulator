// The radio room. You are the listener at the desk: the radio in front of you is the receiver, the
// pad under your hand is the copy sheet, and the things around them are the rest of the site.
// The room, the man and the cat are modelled in tools/*.py; daylight, lamplight and the glow of
// the dial are baked there as three layers of light, mixed here for whatever hour it is.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { now, listener } from './store.js';
import { sunElevation, daylight } from './core/propagation.js';
import { app, transmissions, titleOf } from './context.js';
import { fmtKhz, fmtUTC } from './ui.js';
import { HOUR, pad2 } from './core/util.js';
import { lettering } from './core/lettering.js';
import { drawPanel, faces, layout as L, drumTurn, pointerAt } from './panel.js';
import { PLACES, boxOf, turns, touch } from './controls.js';
import { Man } from './man.js';

const P = (x, y, z) => new THREE.Vector3(x, z, -y);   // from the model's z-up metres to the scene's
const M3 = (x, y, z) => new THREE.Vector3(x, y, z);   // a point in the model's own axes
const lerp = (a, b, k) => a + (b - a) * k;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = (k) => k * k * (3 - 2 * k);
const span = (t, a, b) => ease(clamp((t - a) / (b - a)));
const T0 = performance.now();
const secs = () => (performance.now() - T0) / 1000;
const $ = (s) => document.querySelector(s);
const still = matchMedia('(prefers-reduced-motion: reduce)');
const [ox, oy, oz] = L.origin;
const onPanel = (x, y, out = 0) => P(ox + x, oy - out, oz + y);

let renderer, scene, camera, running = false, ready = null;
let man, cat, node = {}, tex = {};
const light = {}, U = { day: { value: new THREE.Color(0) }, lamp: { value: new THREE.Color(0) }, glow: { value: new THREE.Color(0) }, direct: { value: 0 } };

// ---------- loading ----------

export function load() { return (ready ??= build().catch((e) => { ready = null; throw e; })); }

async function build() {
  const cv = document.getElementById('scene');
  renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.AgXToneMapping;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(45, 1, 0.04, 40);
  const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/libs/draco/gltf/');
  const gltf = new GLTFLoader().setDRACOLoader(draco), images = new THREE.TextureLoader();
  const pic = async (n) => { const t = await images.loadAsync(`assets/${n}.jpg`); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 4; return t; };
  const [room, people, ...maps] = await Promise.all([gltf.loadAsync('assets/room.glb'), gltf.loadAsync('assets/people.glb'),
    ...['light_near_day', 'light_near_lamp', 'light_near_glow', 'light_far_day', 'light_far_lamp', 'env_day', 'env_lamp'].map(pic), document.fonts.load('400 40px Lauscher'), document.fonts.load('700 40px Lauscher')]);
  draco.dispose();
  const [nearDay, nearLamp, nearGlow, farDay, farLamp, envDay, envLamp] = maps;
  room.scene.traverse((o) => { node[o.name] ??= o; });
  // light falls off a scale chosen in tools/bake.py; a baked value of 1 is a surface as bright as itself
  for (const [name, day, lamp, glow, k] of [['room_near', nearDay, nearLamp, nearGlow, [4, 8, 0.8]], ['room_far', farDay, farLamp, null, [2.5, 1.5, 0]]]) {
    node[name].traverse((o) => { if (o.isMesh) { o.material = lit(o.material.clone(), day, lamp, glow, k); o.receiveShadow = true; } });
  }
  scene.add(room.scene);
  for (const n of ['chair', 'drawer', 'door', 'pen', 'knob_tune', 'knob_fine', 'toggle']) node[n].traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  setUpEnvironment(envDay, envLamp);
  setUpLights();
  setUpFaces();
  setUpWindow();
  setUpSteam();
  setUpPeople(people.scene);
  setUpThings(cv);
  addEventListener('resize', measure);
  const ro = new ResizeObserver(measure); ro.observe($('#stage')); ro.observe($('#onair'));
}

/** A material lit by the baked layers, and shaded where the man or the pen comes between it and the lamp. */
function lit(m, day, lamp, glow, k) {
  m.lightMap = day; day.channel = lamp.channel = 1; if (glow) glow.channel = 1;
  m.dithering = true;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { tLamp: { value: lamp }, tGlow: { value: glow }, uDay: U.day, uLamp: U.lamp, uGlow: U.glow, uDirect: U.direct });
    s.fragmentShader = s.fragmentShader
      .replace('#include <lightmap_pars_fragment>', '#include <lightmap_pars_fragment>\nuniform sampler2D tLamp, tGlow; uniform vec3 uDay, uLamp, uGlow; uniform float uDirect;')
      .replace('#include <lights_fragment_maps>', `float inShade = 1.0;
        #if defined( USE_SHADOWMAP ) && NUM_SPOT_LIGHT_SHADOWS > 0
          if ( receiveShadow ) inShade = getShadow( spotShadowMap[ 0 ], spotLightShadows[ 0 ].shadowMapSize, 0.86, spotLightShadows[ 0 ].shadowBias, spotLightShadows[ 0 ].shadowRadius, vSpotLightCoord[ 0 ] );
        #endif
        vec3 baked = uLamp * vec3( 0.045, 0.033, 0.021 ) + texture2D( lightMap, vLightMapUv ).rgb * uDay * ${k[0].toFixed(2)} + texture2D( tLamp, vLightMapUv ).rgb * uLamp * inShade * ${k[1].toFixed(2)}${glow ? ` + texture2D( tGlow, vLightMapUv ).rgb * uGlow * ${k[2].toFixed(2)}` : ''};
        ${THREE.ShaderChunk.lights_fragment_maps.replace('vec4 lightMapTexel = texture2D( lightMap, vLightMapUv );', 'vec4 lightMapTexel = vec4( baked * PI, 1.0 );')}
        iblIrradiance = vec3( 0.0 );
        float lum = clamp( dot( baked, vec3( 0.3, 0.6, 0.1 ) ) * 3.0 + 0.10, 0.0, 1.0 );
        radiance *= lum;
        #ifdef USE_CLEARCOAT
          clearcoatRadiance *= lum; clearcoatSpecularDirect *= uDirect;
        #endif
        reflectedLight.directDiffuse *= uDirect; reflectedLight.directSpecular *= uDirect;`);
  };
  m.customProgramCacheKey = () => `lit${glow ? 1 : 0}${k.join()}`;
  return m;
}

// ---------- light ----------

let env, dayK = 0, lampK = 0, lampWant = null, envKey = -1;
function setUpEnvironment(day, lamp) {
  for (const t of [day, lamp]) { t.flipY = true; t.needsUpdate = true; }
  const pm = new THREE.PMREMGenerator(renderer), s = new THREE.Scene();
  const m = new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: { a: { value: day }, b: { value: lamp }, k: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
    fragmentShader: 'uniform sampler2D a, b; uniform vec2 k; varying vec3 d; void main(){ vec3 n = normalize(d); vec2 u = vec2(atan(n.x, -n.z) / 6.2831853 + .5, asin(clamp(n.y,-1.,1.)) / 3.1415927 + .5); gl_FragColor = vec4(texture2D(a,u).rgb * k.x + texture2D(b,u).rgb * k.y + .002, 1.); }' });
  s.add(new THREE.Mesh(new THREE.SphereGeometry(5, 48, 24), m));
  env = (d, l) => { m.uniforms.k.value.set(d, l); const old = scene.environment; scene.environment = env.rt = pm.fromScene(s, 0, 0.1, 10).texture; old?.dispose(); };
}

const LAMP = P(0.462, 0.385, 1.228);
function setUpLights() {
  const add = (k, l, at, to) => { l.position.copy(at); if (to) { l.target.position.copy(to); scene.add(l.target); } scene.add(l); return (light[k] = l); };
  const lamp = add('lamp', new THREE.SpotLight(0xffb86b, 0, 0, 1.12, 0.45, 2), LAMP, LAMP.clone().add(P(-0.329, 0.159, -0.931)));
  lamp.castShadow = true; lamp.shadow.mapSize.set(2048, 2048); lamp.shadow.camera.near = 0.05; lamp.shadow.camera.far = 3; lamp.shadow.bias = -0.0006; lamp.shadow.normalBias = 0.009; lamp.shadow.radius = 3.5;
  add('hall', new THREE.SpotLight(0xffd9a0, 0, 0, 0.75, 0.6, 1.6), P(-2.75, -1.36, 2.2), P(-0.4, -0.9, 0));
  add('room', new THREE.PointLight(0xffb36b, 0, 0, 2), P(1.35, -1.75, 1.75));
  add('desk', new THREE.PointLight(0xffc88a, 0, 0, 2), P(0.30, 0.20, 0.98));  // lamplight off the paper
  add('dial', new THREE.PointLight(0xffb45e, 0, 1.6, 2), P(-0.17, 0.36, 0.93));
  add('window', new THREE.DirectionalLight(0xe6efff, 0), P(0.1, 1.3, 1.95), P(-0.1, 0, 0.8));
  add('sky', new THREE.HemisphereLight(0x8fa4d8, 0x2a1c10, 0), P(0, 0, 2));
}

/** Once a frame: how light it is where you listen, and what that does to the room. */
function daylightNow(t, dt) {
  const here = listener(), d = daylight(sunElevation(now(), here.lat, here.lon));
  dayK = d;
  const auto = d < 0.42 ? 1 : 0, want = introT !== null && introT < LIGHTS_ON ? 0 : lampWant ? lampWant.on : auto;
  if (lampWant && auto !== lampWant.auto) lampWant = null; // dusk and dawn overrule the switch
  lampK += (want - lampK) * Math.min(1, dt * (want > lampK ? 14 : 9)); if (Math.abs(want - lampK) < 0.003) lampK = want;
  const hum = lampK * (1 + 0.006 * Math.sin(t * 31)), warm = app.radio?.warmth?.() ?? 0;
  U.day.value.setRGB(0.93, 0.97, 1.05).multiplyScalar(d).add(_c.setRGB(0.012, 0.018, 0.040).multiplyScalar(1 - d)); // moonlight and street lamps
  U.lamp.value.setScalar(hum);
  U.glow.value.setScalar(warm * (0.9 + 0.1 * d));
  light.lamp.intensity = 3.0 * hum; light.room.intensity = 0.8 * hum; light.desk.intensity = 0.10 * hum;
  light.dial.intensity = 0.05 * warm;
  light.window.intensity = 5.2 * d + 0.05; light.sky.intensity = 2.6 * d + 0.05;
  light.sky.color.setRGB(1, 0.98, 0.94); light.sky.groundColor.setRGB(0.52, 0.42, 0.30);
  renderer.toneMappingExposure = lerp(1.18, 0.92, d);
  const bulb = node.bulb.material; bulb.emissive.setRGB(1, 0.72, 0.42); bulb.emissiveIntensity = 9 * hum;
  const key = Math.round(d * 24) * 100 + Math.round(lampK * 8);
  if (key !== envKey) { envKey = key; env(d * 1.0 + 0.012, lampK * 0.75); }
  node.pilot.material.emissiveIntensity = 2.6 * warm;
  sky(d);
}
const _c = new THREE.Color();

// ---------- what is drawn: the radio's faces, the pad, clocks and papers ----------

const make = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
function wear(mesh, canvas, o = {}) {
  const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 8;
  mesh.material = new THREE.MeshStandardMaterial({ map: t, roughness: 0.75, ...o }); mesh.receiveShadow = true;
  return t;
}
const FACE = 'Lauscher, sans-serif', INK = '#131f4d';
let pad, board, face;

function setUpFaces() {
  const glowing = (n, c, o) => { const t = wear(node[n], c, { color: 0x8a8a8a, emissive: 0xffffff, emissiveIntensity: 0, ...o }); node[n].material.emissiveMap = t; return t; };
  tex.drum = glowing('drum', faces.drum, { emissive: 0xffa040 });
  tex.counter = glowing('counter_face', faces.counter, { emissive: 0xffd9a8 });
  tex.meter = glowing('meter_face', faces.meter, { emissive: 0xffc27a });
  tex.scope = glowing('scope_face', faces.scope, { color: 0x222222, roughness: 0.2 });
  tex.print = wear(node.panel_print, faces.print, { transparent: true, roughness: 0.6, emissive: 0xe9d9b4, emissiveIntensity: 0.02 }); node.panel_print.material.emissiveMap = tex.print; node.panel_print.receiveShadow = false;
  const badge = new THREE.Mesh(new THREE.PlaneGeometry(L.badge.x1 - L.badge.x0, L.badge.y1 - L.badge.y0)); badge.position.copy(onPanel((L.badge.x0 + L.badge.x1) / 2, (L.badge.y0 + L.badge.y1) / 2, 0.0026)); scene.add(badge);
  tex.badge = wear(badge, faces.badge, { transparent: true, color: 0, emissive: 0xe0b878, emissiveIntensity: 0.32 }); tex.badge.flipY = true;
  node.meter_needle.visible = false; // the meter draws its own
  for (const n of ['drum_glass', 'meter_glass', 'counter_glass']) node[n].material = new THREE.MeshStandardMaterial({ color: 0, transparent: true, opacity: 0.10, roughness: 0.06, envMapIntensity: 2.5, depthWrite: false });

  pad = { c: make(900, 1272), lines: {}, ink: [], key: '' }; pad.t = wear(node.pad_face, pad.c, { roughness: 0.92 }); pad.g = pad.c.getContext('2d'); pad.uv = surface(node.pad_face); blankPad();
  const tag = make(648, 360), g = tag.getContext('2d'); g.fillStyle = '#eee4c9'; g.fillRect(0, 0, 648, 360); g.strokeStyle = '#7a2018'; g.lineWidth = 10; g.strokeRect(22, 22, 604, 316); g.fillStyle = '#241a12'; g.textAlign = 'center'; g.font = `700 104px ${FACE}`; g.fillText('Logbook', 324, 190); g.font = `400 52px ${FACE}`; g.fillText('stations heard', 324, 272); wear(node.ledger_label, tag, { roughness: 0.9 });
  const man_ = make(684, 960), h = man_.getContext('2d'); h.fillStyle = '#d9cfae'; h.fillRect(0, 0, 684, 960); h.fillStyle = '#23483c'; h.fillRect(0, 0, 684, 330); h.fillStyle = '#efe6cb'; h.textAlign = 'center'; h.font = `700 92px ${FACE}`; h.fillText('Lauscher 58', 342, 150); h.font = `400 50px ${FACE}`; h.fillText('Operating manual', 342, 236);
  h.strokeStyle = '#23483c'; h.lineWidth = 8; for (let r = 60; r < 300; r += 44) { h.beginPath(); h.arc(342, 720, r, -2.5, -0.64); h.stroke(); } h.fillStyle = '#a02414'; h.beginPath(); h.arc(342, 720, 26, 0, 7); h.fill(); h.fillRect(336, 720, 12, 180); wear(node.manual_face, man_, { roughness: 0.7 });
  const ae = make(880, 576), a = ae.getContext('2d'); a.fillStyle = '#1b140d'; a.font = `700 58px ${FACE}`; a.textAlign = 'center'; a.fillText('Aerial', 440, 90); a.font = `400 46px ${FACE}`; a.fillText('own', 170, 330); a.fillText('Kiwi', 440, 190); a.fillText('Web', 715, 330); wear(node.aerial_print, ae, { transparent: true });
  board = { c: make(800, 920), key: '' }; board.t = wear(node.board_face, board.c, { roughness: 0.95 }); board.g = board.c.getContext('2d');
  face = {}; for (const [n, mesh] of [['clock', 'clock_face'], ['watch', 'watch_face']]) { face[n] = { c: make(360, 360) }; face[n].g = face[n].c.getContext('2d'); face[n].t = wear(node[mesh], face[n].c, { roughness: 0.4 }); }
}

/** Where a point of a flat picture (0..1 across and down it) is in the room. */
function surface(mesh) {
  const p = mesh.geometry.attributes.position, uv = mesh.geometry.attributes.uv, at = (u, v) => { for (let i = 0; i < p.count; i++) if (Math.abs(uv.getX(i) - u) < 0.01 && Math.abs(uv.getY(i) - v) < 0.01) return M3(0, 0, 0).fromBufferAttribute(p, i); };
  const o = at(0, 0), x = at(1, 0).sub(o), y = at(0, 1).sub(o);
  mesh.updateWorldMatrix(true, false);
  return (u, v) => o.clone().addScaledVector(x, u).addScaledVector(y, v).applyMatrix4(mesh.matrixWorld);
}

function blankPad() {
  const { g, c } = pad;
  g.fillStyle = '#e9ebe4'; g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = 'rgba(96,130,170,.34)'; g.lineWidth = 1.6; g.beginPath(); // squared paper
  for (let x = 30; x < c.width; x += 30) { g.moveTo(x, 0); g.lineTo(x, c.height); } for (let y = 30; y < c.height; y += 30) { g.moveTo(0, y); g.lineTo(c.width, y); } g.stroke();
  g.strokeStyle = 'rgba(178,50,40,.55)'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(90, 0); g.lineTo(90, c.height); g.stroke();
  pad.t.needsUpdate = true; pad.lines = {}; pad.ink = [];
}

/** What should be on the pad: each piece of writing and where it goes. */
function padLines() {
  const c = app.copy || app.lastCopy, out = {};
  if (!c) return { key: '', out: { a: ['Static so far.', 114, 190, 50], b: ['Find a station', 114, 330, 50], c: ['and I will write', 114, 420, 50], d: ['it down.', 114, 510, 50] } };
  out.head = [`${fmtUTC(c.start)}  ${fmtKhz(c.freq)}`, 114, 130, 50];
  out.name = [c.title.slice(0, 17), 114, 220, 50];
  const calls = [...c.callups.keys()], ear = c.recording && !c.tx.continuous;
  if (ear) { out.call = ['Real recording:', 114, 350, 44]; out.call2 = ['copy it by ear.', 114, 430, 44]; } else if (calls.length) out.call = [calls.join(' ').slice(0, 20), 114, 310, 44];
  let i = 0;
  for (; i < c.groups.length && i < 30; i++) if (c.groups[i]) out[`g${i}`] = [c.groups[i], 108 + (i % 3) * 262, 420 + Math.floor(i / 3) * 84, 50];
  if (c.plaintext) out.plain = [c.plaintext.slice(0, 18), 114, Math.min(1240, 440 + Math.ceil(i / 3) * 84), 46];
  return { key: c.key, out };
}

const nib = { at: null, down: false, until: 0 };
function write(t, dt) {
  const { key, out } = padLines();
  if (key !== pad.key) { blankPad(); pad.key = key; }
  for (const [id, [text, x, y, cap]] of Object.entries(out)) {
    if (pad.lines[id] === text) continue;
    pad.lines[id] = text;
    for (const s of lettering(text, x, y, cap, { wobble: 0.35, slant: 0.14 }).strokes) pad.ink.push(s);
  }
  if (!pad.ink.length) { nib.down = false; return; }
  if (!running || introT !== null) return;
  // the more there is to catch up on, the faster he goes
  let go = dt * (1300 + pad.ink.length * 40);
  const { g } = pad; g.strokeStyle = INK; g.lineWidth = 9; g.lineCap = g.lineJoin = 'round';
  while (go > 0 && pad.ink.length) {
    const s = pad.ink[0]; s.i ??= 0;
    const to = s[s.i], from = nib.at || to, d = Math.hypot(to[0] - from[0], to[1] - from[1]), drawing = s.i > 0, k = Math.min(1, go / Math.max(0.01, drawing ? d : d * 0.45));
    const p = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
    if (drawing) { g.beginPath(); g.moveTo(...from); g.lineTo(...p); g.stroke(); }
    nib.at = p; nib.down = drawing; go -= drawing ? d : d * 0.45;
    if (k >= 1) { s.i++; if (s.i >= s.length) pad.ink.shift(); }
  }
  nib.until = t + 0.9; pad.t.needsUpdate = true;
}

function drawBoard() {
  const t = now(), key = Math.floor(t / 30000);
  if (board.key === key) return;
  board.key = key;
  const { g, c } = board, INKS = '#4a2f78'; // spirit-duplicator purple
  g.fillStyle = '#ece8da'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = INKS; g.textAlign = 'left';
  g.font = `700 54px ${FACE}`; g.fillText('On the air today', 50, 96); g.fillRect(50, 122, 700, 4);
  g.font = '400 33px "American Typewriter","Courier New",monospace';
  const list = transmissions(t, t + 4 * HOUR).filter((x) => x.start >= t - 60000).slice(0, 16);
  list.forEach((x, i) => { const d = new Date(x.start), f = x.freqs?.[0] ?? x.freq; g.fillText(`${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`, 50, 180 + i * 46); g.fillText(f != null ? String(Math.round(f)) : '?', 160, 180 + i * 46); g.fillText(titleOf(x).slice(0, 24), 290, 180 + i * 46, 470); });
  if (!list.length) g.fillText('Nothing in the next four hours.', 50, 180);
  board.t.needsUpdate = true;
}

function drawTimes() {
  const d = new Date(now()), key = Math.floor(d / 1000);
  if (drawTimes.key === key) return;
  drawTimes.key = key;
  const dial = ({ g, t }, paper, h, m, s, big) => {
    g.fillStyle = paper; g.fillRect(0, 0, 360, 360); g.save(); g.translate(180, 180); g.fillStyle = g.strokeStyle = '#17120d'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `700 ${big ? 42 : 46}px ${FACE}`;
    for (let i = 0; i < 60; i++) { const a = (i / 60) * 2 * Math.PI; g.lineWidth = i % 5 ? 2 : 6; g.beginPath(); g.moveTo(168 * Math.sin(a), -168 * Math.cos(a)); g.lineTo((i % 5 ? 160 : 152) * Math.sin(a), -(i % 5 ? 160 : 152) * Math.cos(a)); g.stroke(); if (i % 5 === 0) g.fillText(String(i / 5 || 12), 124 * Math.sin(a), -124 * Math.cos(a) + 3); }
    if (big) { g.font = `400 26px ${FACE}`; g.fillText('UTC', 0, 62); }
    for (const [v, r, w, c] of [[h / 12, 84, 13, '#17120d'], [m / 60, 134, 8, '#17120d'], [s / 60, 146, 3, '#a8261a']]) { const a = v * 2 * Math.PI; g.strokeStyle = c; g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); g.moveTo(-22 * Math.sin(a), 22 * Math.cos(a)); g.lineTo(r * Math.sin(a), -r * Math.cos(a)); g.stroke(); }
    g.beginPath(); g.arc(0, 0, 9, 0, 7); g.fill(); g.restore(); t.needsUpdate = true;
  };
  const parts = (h, m, s) => [(h % 12) + m / 60, m + s / 60, s];
  dial(face.clock, '#e8e2cf', ...parts(d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()), true);
  dial(face.watch, '#f2ecd9', ...parts(d.getHours(), d.getMinutes(), d.getSeconds()), false);
}

/** Put the panel's new drawings on the radio, and turn its knobs. */
function drawRadio(ms) {
  for (const f of drawPanel(ms)) if (tex[f]) tex[f].needsUpdate = true;
  const w = app.radio?.warmth?.() ?? 0;
  for (const [n, k] of [['drum', 0.62], ['counter_face', 0.42], ['meter_face', 0.62], ['scope_face', 1.5]]) node[n].material.emissiveIntensity = k * w;
  node.panel_print.material.emissiveIntensity = 0.03 + 0.05 * w;
  node.drum.rotation.x = drumTurn();
  node.drum_needle.position.x = ox + L.drum.x0 + pointerAt() * (L.drum.x1 - L.drum.x0);
  for (const k of ['tune', 'fine', 'volume', 'static', 'band', 'mode']) node[`knob_${k}`].rotation.z = -turns[k];
  node.toggle.rotation.x += ((turns.power ? -0.42 : 0.42) - node.toggle.rotation.x) * 0.4;
}

// ---------- outside the window ----------

let out, snow, town;
function setUpWindow() {
  out = { c: make(1316, 1024), key: null }; out.g = out.c.getContext('2d'); out.t = new THREE.CanvasTexture(out.c); out.t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(9, 7), new THREE.MeshBasicMaterial({ map: out.t, toneMapped: true, fog: false })); m.position.copy(P(-0.7, 5.2, 2.5)); scene.add(m); out.m = m;
  // a small town: roofs in three rows, each window lit or not
  let s = 11; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  town = { stars: Array.from({ length: 170 }, () => [r() * 1316, r() * 560, 0.3 + 0.7 * r()]), rows: [0, 1, 2].map((k) => { const row = []; for (let x = -40; x < 1330;) { const w = 60 + r() * 90, h = 40 + r() * 90 + (r() < 0.12 ? 90 : 0); row.push({ x, w, h, gable: r() < 0.6, stack: r(), lit: Array.from({ length: 40 }, () => r()) }); x += w + (r() < 0.2 ? 20 : -2); } return { base: 700 + k * 90, row }; }) };
  const n = 420, pos = new Float32Array(n * 3); for (let i = 0; i < n; i++) pos.set([r() * 3 - 1.5, r() * 2.4 + 0.6, -(1.5 + r() * 2.4)], i * 3);
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const dot = make(32, 32), g = dot.getContext('2d'), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
  snow = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.022, map: new THREE.CanvasTexture(dot), transparent: true, depthWrite: false, color: 0xb8c4dc })); snow.dot = snow.material.map; scene.add(snow);
}
const wintry = () => { const m = new Date(now()).getMonth(); return listener().lat >= 35 ? m === 11 || m < 2 : listener().lat <= -35 ? m > 4 && m < 8 : false; };

function sky(d) {
  const key = `${Math.round(d * 30)}|${wintry()}|${new Date(now()).getHours()}`;
  if (key === out.key) return;
  out.key = key;
  const g = out.g, mix = (a, b, k) => `#${new THREE.Color(a).lerp(new THREE.Color(b), clamp(k)).getHexString()}`, dusk = Math.max(0, 1 - Math.abs(d - 0.28) / 0.28), white = wintry();
  const grd = g.createLinearGradient(0, 0, 0, 800);
  grd.addColorStop(0, mix('#04070f', white ? '#a9bccd' : '#5a93c9', d)); grd.addColorStop(0.75, mix(mix('#0e1728', white ? '#d5dde2' : '#c5dcea', d), '#d98a4c', dusk * 0.7)); grd.addColorStop(1, mix(mix('#1a2233', '#dfe6e8', d), '#e8a35e', dusk * 0.8));
  g.fillStyle = grd; g.fillRect(0, 0, 1316, 1024);
  const night = clamp(1 - d * 3), hour = new Date(now()).getHours();
  if (!white) for (const [x, y, a] of town.stars) { g.fillStyle = `rgba(255,250,235,${a * night * 0.8})`; g.fillRect(x, y, 2, 2); }
  if (night > 0) { const m = g.createRadialGradient(890, 330, 8, 890, 330, 110); m.addColorStop(0, `rgba(240,234,210,${0.5 * night})`); m.addColorStop(1, 'rgba(240,234,210,0)'); g.fillStyle = m; g.fillRect(760, 200, 260, 260); g.fillStyle = `rgba(243,238,219,${night * (white ? 0.6 : 0.95)})`; g.beginPath(); g.arc(890, 330, 22, 0, 7); g.fill(); }
  const awake = night * (hour >= 17 && hour < 23 ? 0.34 : hour >= 5 && hour < 9 ? 0.22 : 0.07);
  town.rows.forEach(({ base, row }, k) => {
    const wall = mix(['#0b1019', '#080c13', '#05080d'][k], ['#9fa9ae', '#8a8f8d', '#73716a'][k], d), roof = white ? mix('#28344a', '#e4e9ec', d) : mix(['#0d121b', '#0a0d13', '#07090c'][k], ['#8b7a72', '#8a6152', '#6e4536'][k], d);
    for (const b of row) {
      g.fillStyle = wall; g.fillRect(b.x, base - b.h, b.w, 1024);
      g.fillStyle = roof; g.beginPath();
      if (b.gable) { g.moveTo(b.x - 5, base - b.h); g.lineTo(b.x + b.w / 2, base - b.h - b.w * 0.42); g.lineTo(b.x + b.w + 5, base - b.h); } else g.rect(b.x - 4, base - b.h - 9, b.w + 8, 12);
      g.fill(); g.fillStyle = wall; g.fillRect(b.x + b.w * (0.2 + 0.5 * b.stack), base - b.h - b.w * 0.36, 9, 26);
      let i = 0;
      for (let y = base - b.h + 18; y < base + 60 && i < 40; y += 26) for (let x = b.x + 11; x < b.x + b.w - 14; x += 20) { const v = b.lit[i++ % 40]; g.fillStyle = v < awake ? ['#e8b25c', '#f0c987', '#c98f45'][i % 3] : mix('#04060a', '#4a5560', d); g.fillRect(x, y, 8, 12); }
    }
  });
  out.t.needsUpdate = true;
  out.m.material.color.setScalar(lerp(1.0, 1.9, d));
  snow.visible = white; snow.material.color.setScalar(lerp(0.32, 1, d));
}

// ---------- steam, and the cat ----------

let steam;
function setUpSteam() {
  steam = Array.from({ length: 5 }, (_, i) => { const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: snow.dot, transparent: true, depthWrite: false, opacity: 0, color: 0xfff0dc })); m.k = i / 5; scene.add(m); return m; });
}
function drift(t, dt) {
  for (const s of steam) { s.k = (s.k + dt * 0.16) % 1; const k = s.k; s.position.copy(P(0.60 + 0.012 * Math.sin(k * 7 + t * 0.7), 0.66 + 0.008 * Math.cos(k * 5), 0.835 + k * 0.15)); s.scale.setScalar(0.022 + 0.05 * k); s.material.opacity = 0.085 * Math.sin(k * Math.PI) * (lampK + dayK * 0.6); }
  if (snow.visible) { const p = snow.geometry.attributes.position; for (let i = 0; i < p.count; i++) { let y = p.getY(i) - dt * (0.16 + (i % 7) * 0.022); if (y < 0.6) y += 2.4; p.setY(i, y); p.setX(i, p.getX(i) + Math.sin(t * 0.6 + i) * 0.0008); } p.needsUpdate = true; }
}

function setUpPeople(all) {
  const rig = all.getObjectByName('manrig'), tom = all.getObjectByName('catrig');
  const loose = all.children.filter((o) => o !== rig && o !== tom);
  const his = new THREE.Group(), hers = new THREE.Group();
  his.add(rig); hers.add(tom);
  for (const o of loose) (/^cat/.test(o.name) ? hers : his).add(o);
  man = new Man(his); scene.add(man.root);
  man.root.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; o.material.dithering = true; o.material.envMapIntensity = 0.35; if (o.material.sheen) o.material.sheen = 0.12; } });
  for (const o of man.head) o.traverse((x) => { x.castShadow = false; });
  man.learnGrips();
  // the cat, on the warm end of the radio
  cat = { root: hers, bones: {}, wake: -99, eyes: [] };
  hers.traverse((o) => { if (o.isBone) { cat.bones[o.name.replace(/_\d+$/, '')] = o; o.rest = o.quaternion.clone(); } });
  hers.updateMatrixWorld(true);
  for (const s of ['R', 'L']) { const e = hers.getObjectByName(`cateye${s}`); cat.bones.head_c.attach(e); e.open = e.scale.clone(); cat.eyes.push(e); }
  hers.position.copy(P(-0.27, 0.596, 1.0875)); scene.add(hers);
  const skins = []; hers.traverse((o) => { if (o.isSkinnedMesh) { o.frustumCulled = false; o.receiveShadow = true; if (o.material.name === 'fur') skins.push(o); } });
  cat.shells = skins.flatMap(furry);
}

/** Fur: the same skin again and again, each a little further out and a little more moth-eaten. */
function furry(skin) {
  const c = make(256, 256), g = c.getContext('2d'), im = g.createImageData(256, 256);
  for (let i = 0; i < im.data.length; i += 4) { im.data[i] = im.data[i + 1] = im.data[i + 2] = Math.random() * 255; im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0);
  const hair = new THREE.CanvasTexture(c); hair.wrapS = hair.wrapT = THREE.RepeatWrapping; hair.magFilter = THREE.LinearFilter;
  const N = 14, shells = [];
  const dress = (m, k) => {
    m.roughness = 1; m.envMapIntensity = 0.5;
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { uK: { value: k }, tHair: { value: hair } });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uK; varying vec2 vHair;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvHair = uv; transformed += normalize( normal + vec3( -0.35, -0.55, 0.25 ) * uK ) * uK * 0.0085 * color.a;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uK; uniform sampler2D tHair; varying vec2 vHair;').replace('#include <color_fragment>', 'if ( uK > 0.0 && texture2D( tHair, vHair * 0.55 ).r * 0.75 + texture2D( tHair, vHair * 0.23 + 0.3 ).r * 0.25 < uK * 0.92 + 0.06 ) discard;\ndiffuseColor.rgb *= vColor.rgb * mix( 0.42, 1.12, uK );');
    };
    m.customProgramCacheKey = () => 'fur';
    return m;
  };
  for (let i = 1; i <= N; i++) { const s = new THREE.SkinnedMesh(skin.geometry, dress(skin.material.clone(), i / N)); s.bind(skin.skeleton, skin.bindMatrix); s.frustumCulled = false; s.receiveShadow = true; skin.parent.add(s); shells.push(s); }
  dress(skin.material, 0);
  return shells;
}

const qx = new THREE.Quaternion(), ex = new THREE.Euler();
function bend(b, x, y, z) { b.quaternion.copy(b.rest).multiply(qx.setFromEuler(ex.set(x, y, z))); }
function catLife(t, dt) {
  // asleep mostly; a signal, or a hand on her, and she looks up to see what it is
  const heard = !!app.radio?.on && (app.clarity || 0) >= 0.5;
  if (heard && !cat.heard) cat.wake = t; cat.heard = heard;
  const since = t - cat.wake, up = span(since, 0.1, 1.0) * (1 - span(since, 7, 9.5));
  cat.up = lerp(cat.up ?? 0, up, Math.min(1, dt * 5));
  const u = cat.up, br = Math.sin(t * 1.25), B = cat.bones;
  B.cat.scale.set(1 + 0.008 * br, 1 + 0.016 * br, 1 + 0.022 * br);
  bend(B.chest_c, 0, 0.10 * (1 - u), 0.0);
  bend(B.head_c, 0.30 * (1 - u) + 0.04 * Math.sin(t * 0.7) * u, 0.16 * (1 - u), (0.35 * Math.sin(since * 0.9) * u));
  B.head_c.position.z = (B.head_c.z0 ??= B.head_c.position.z) - 0.020 * (1 - u);
  const twitch = Math.max(0, Math.sin(t * 0.83) - 0.985) * 40 * Math.sin(t * 38);
  bend(B.earR_c, 0, 0.25 * twitch, 0); bend(B.earL_c, 0, -0.2 * twitch * u, 0);
  for (let i = 1; i <= 6; i++) bend(B[`tail${i}`], 0.05 * Math.sin(t * 0.9 - i * 0.5) * (i > 3), (i > 3) * (0.05 + 0.13 * u) * Math.sin(t * (0.8 + 1.3 * u) - i * 0.55), 0);
  const blink = Math.sin(t * 0.77) > 0.992 ? 0 : 1;
  for (const e of cat.eyes) e.scale.set(e.open.x, e.open.y * Math.max(0.07, u * blink), e.open.z);
}

// ---------- his life at the desk ----------
// Between transmissions he looks round the room, checks the watch and, late at night, nods off.
// When a signal comes in clearly he sits up and leans towards it.

const SEE = { watch: [0.245, 0.58, 0.81], clock: [-1.36, 1, 1.92], window: [0.35, 3, 1.9], mug: [0.6, 0.66, 0.8], cat: [-0.2, 0.55, 1.15], radio: [-0.2, 0.44, 0.93], pad: [0.33, 0.33, 0.78], book: [0.62, 0.33, 0.78] };
const life = { act: 'rest', t0: 0, until: 0, heard: false, yaw: 0, pitch: 0.4, roll: 0, lean: 0.12, reach: 0, grip: 0, side: 0, regrip: 0, hand: '' };
const pick = (opts) => { let r = Math.random() * opts.reduce((a, o) => a + o[1], 0); return (opts.find((o) => (r -= o[1]) < 0) || opts[0])[0]; };
function mind(t) {
  const heard = !!app.radio?.on && (app.clarity || 0) >= 0.5;
  const start = (act, a, b) => Object.assign(life, { act, t0: t, until: t + a + Math.random() * (b - a) });
  if (heard && !life.heard) { life.heard = true; start('perk', 2.2, 2.8); }
  if (!heard) life.heard = false;
  if (t >= life.until) {
    const h = new Date(now()).getHours(), late = h >= 23 || h < 5;
    if (heard) start(pick([['listen', 8], ['watch', 1], ['pad', 2]]), 3, 8);
    else { const act = pick([['rest', 5], ['window', dayK > 0.3 ? 2.5 : 1.4], ['clock', 1], ['watch', 1.4], ['cat', 1.6], ['mug', 0.6], ['doze', late ? 1.2 : 0]]); start(act, ...({ rest: [4, 9], window: [3, 6], cat: [2.5, 4.5], doze: [7, 9] }[act] || [1.5, 2.5])); }
  }
  const k = (t - life.t0) / Math.max(0.1, life.until - life.t0), a = life.act;
  if (t < nib.until) return { see: 'pad', lean: 0.20, droop: 0.05 };
  if (a === 'perk') return { see: 'radio', lean: 0.27 };
  if (a === 'listen') return { see: 'radio', lean: 0.22, roll: 0.13 };
  if (a === 'doze') return { see: 'pad', lean: 0.16 + 0.05 * k, droop: k < 0.85 ? 0.5 * ease(k / 0.85) : 0, shut: k < 0.85 ? ease(clamp(k * 2.4)) : 0 };
  if (a === 'rest') return { see: k < 0.5 ? 'pad' : 'radio', lean: 0.12 };
  return { see: a, lean: a === 'window' ? 0.06 : 0.14 };
}

const INTRO = 10.6, LIGHTS_ON = 7.0;
let introT = null, introFrom = 0;
const PATH = [[-2.95, -1.36], [-1.2, -1.34], [-0.42, -0.72], [0.02, -0.40]].map(([x, y]) => new THREE.Vector2(x, y));
const STEPS_ = PATH.slice(1).map((p, i) => p.distanceTo(PATH[i])), LONG = STEPS_.reduce((a, b) => a + b);
function along(d) { let i = 0; while (i < STEPS_.length - 1 && d > STEPS_[i]) d -= STEPS_[i++]; const a = PATH[i], b = PATH[i + 1]; return { p: a.clone().lerp(b, clamp(d / STEPS_[i])), h: Math.atan2(b.x - a.x, b.y - a.y) }; }

// where his hands go, in the model's axes
const HAND = {};
function setUpHands() {
  HAND.knob = { q: man.knob.q, off: man.knob.wrist, c: M3(ox + L.tune.x, oy, oz + L.tune.y) };
  HAND.left = { at: M3(-0.235, 0.215, 0.772), q: man.aim('L', M3(0.25, 0.95, -0.02), M3(0.95, -0.25, 0.22)) };
  HAND.lap = { at: M3(-0.16, -0.02, 0.60), q: man.aim('L', M3(0.35, 0.9, -0.1), M3(0.9, -0.3, 0.2)) };
  // right hand with the pen: its side on the paper, nib to the line
  HAND.write = man.aim('R', M3(-0.58, 0.74, -0.34), M3(-0.10, 0.42, 0.90));
  HAND.nib = man.pen.nib.clone().applyQuaternion(HAND.write);
  HAND.lampSwitch = { at: M3(0.445, 0.27, 1.23), q: man.aim('R', M3(-0.05, 0.75, 0.65), M3(-0.9, 0.2, 0.1)) };
  node.pen.quaternion.identity(); node.pen.position.set(0, 0, 0);
}
const model = (v) => M3(v.x, -v.z, v.y); // scene → the model's axes

/** Hold him, his chair and the door for this moment. */
function live(t, dt) {
  const it = introT ?? INTRO, going = introT !== null, m = man;
  const open = span(it, 0.1, 1.3) * (1 - span(it, 4.6, 6.2));
  node.door.rotation.y = 1.5 * open; light.hall.intensity = 18 * open * (1 - 0.8 * dayK); U.direct.value = going ? 0.9 * (1 - lampK) : 0;
  const wk = clamp((it - 0.9) / 3.7), { p, h } = along(wk * LONG), walking = wk > 0 && wk < 1;
  const face_ = span(it, 4.4, 5.1), sit = span(it, 5.0, 6.0), scoot = span(it, 6.0, 6.7);
  const y = lerp(lerp(p.y, -0.50, sit), -0.265, scoot);
  m.root.position.copy(P(p.x, y, 0)); m.root.rotation.y = -lerp(h, 0, face_);
  const cs = span(it, 4.2, 5.0);
  node.chair.position.copy(P(lerp(0.36, 0.02, cs), lerp(lerp(-0.98, -0.56, cs), -0.305, scoot), 0)); node.chair.rotation.y = lerp(0.7, 0, cs);

  const w = going ? { see: it < 7.4 ? (it > 6.2 ? 'book' : 'radio') : 'radio', lean: lerp(0.05, 0.13, sit) } : mind(t);
  // the left hand goes to the knob whenever it's being turned
  const busy = performance.now() - touch.last < 1500 && touch.at === 'tune' && !going;
  const want = going ? span(it, 7.9, 8.6) : busy ? 1 : 0;
  life.reach = going ? want : lerp(life.reach, want, Math.min(1, dt * (busy ? 7 : 2.6))); if (life.reach < 0.002) life.reach = 0;
  life.grip = lerp(life.grip, life.reach > 0.86 ? 1 : 0, Math.min(1, dt * 12));
  life.lean = lerp(life.lean, w.lean + (life.reach * 0.19), Math.min(1, dt * 2.4));
  // he turns the knob as far as his wrist goes, lets go, and takes hold again
  const dk = turns.tune - (life.knob ?? turns.tune); life.knob = turns.tune;
  if (life.regrip > 0) { life.regrip -= dt * 6; life.side = lerp(life.side, 0, Math.min(1, dt * 16)); } else { life.side = clamp(life.side + dk, -0.7, 0.7); if (Math.abs(life.side) > 0.44) life.regrip = 1; }
  const loosen = Math.max(0, life.regrip) * 0.5;

  const reach = ease(clamp(life.reach)), K = HAND.knob, turn = new THREE.Quaternion().setFromAxisAngle(M3(0, 1, 0), life.side); // clockwise seen from the desk
  const inHis = (v) => m.root.worldToLocal(P(v.x, v.y, v.z)); // room → his frame (scene axes)
  const spot = (v) => model(inHis(v));
  const arrive = span(it, 6.2, 7.2);
  const kAt = K.c.clone().add(K.off.clone().applyQuaternion(turn)), kQ = turn.clone().multiply(K.q);
  const idle = HAND.left, br = Math.sin(t * 1.55);
  const L_ = { at: spot(idle.at.clone().lerp(kAt, reach).add(M3(0, 0, 0.05 * Math.sin(reach * Math.PI)))), q: idle.q.clone().slerp(kQ, reach), w: arrive };
  m.pose('L', m.relaxed, m.knob, life.grip * (1 - loosen));
  // the right hand: nib to the paper, or resting there
  const home = pad.uv(0.62, 0.62), writing = t < nib.until && !going, tip = writing && nib.at ? pad.uv(nib.at[0] / 900, nib.at[1] / 1272) : home;
  life.nib ??= home.clone(); life.nib.lerp(tip, writing ? 1 : Math.min(1, dt * 4));
  const lift = writing ? (nib.down ? 0 : 0.004) : 0.006, nibAt = model(life.nib).add(M3(0, 0, lift + 0.0008));
  const wr = nibAt.clone().sub(HAND.nib), up = going ? span(it, 6.3, 6.9) * (1 - span(it, 7.2, 7.8)) : 0;
  const R_ = { at: spot(wr.lerp(HAND.lampSwitch.at, up)), q: HAND.write.clone().slerp(HAND.lampSwitch.q, up), w: arrive };
  m.pose('R', m.pen.pose, m.relaxed, up);
  const see = SEE[w.see] || SEE.radio, eye = M3(m.root.position.x, -m.root.position.z + 0.12, sit > 0.5 ? 1.22 : 1.62), to = M3(...see).sub(eye);
  const yaw = clamp(Math.atan2(to.x, to.y), -1.2, 1.2) * (going ? face_ : 1), pitch = clamp(Math.atan2(-to.z, Math.hypot(to.x, to.y)), -0.6, 0.75);
  const sp = Math.min(1, dt * (w.see === 'pad' ? 4 : 3)), turnedToo = 0.8;
  life.yaw = lerp(life.yaw, yaw * turnedToo, sp); life.pitch = lerp(life.pitch, pitch * 0.62 + (w.droop || 0), Math.min(1, dt * (w.droop ? 1.2 : 3))); life.roll = lerp(life.roll, w.roll || 0, Math.min(1, dt * 2));
  m.hold({ hips: M3(0, 0, lerp(0.945 + (walking ? 0.014 * Math.abs(Math.cos(wk * LONG * 4.4)) : 0), 0.565, sit)), sit, lean: life.lean + 0.007 * br, twist: 0.40 * reach, roll: going ? 0 : 0.01 * Math.sin(t * 0.3), step: walking ? wk * LONG * 4.4 : 0, head: { yaw: life.yaw, pitch: life.pitch, roll: life.roll }, R: R_, L: L_ });
  const bt = t % 4.3, blink = Math.max(0, 1 - Math.abs(bt - 0.09) / 0.09);
  m.look(yaw - life.yaw, pitch - life.pitch, Math.max(blink, w.shut || 0));
  // the pen: in his hand once he has it
  const has = it > 7.75;
  if (has !== life.pen) { life.pen = has; if (has) { m.bones.handR.add(node.pen); node.pen.quaternion.setFromUnitVectors(M3(0, 1, 0), m.pen.dir.clone().negate()); node.pen.position.copy(m.pen.nib); } else { scene.add(node.pen); node.pen.position.copy(pad.uv(0.75, 0.55)).add(M3(0, 0.005, 0)); node.pen.quaternion.setFromUnitVectors(M3(0, 1, 0), M3(0.35, 0.02, -0.94).normalize()); } }
  // things that move when you open them
  node.drawer.position.z = lerp(node.drawer.position.z, -0.125 + (doc === 'pads' ? 0.34 : 0), Math.min(1, dt * 5));
  node.aerial_knob.rotation.y = lerp(node.aerial_knob.rotation.y, app.live ? 0 : 0.9, Math.min(1, dt * 8));
}

// ---------- looking ----------

const VIEWS = {
  desk: { at: [-0.01, -0.27, 1.23], to: [-0.02, 0.5, 0.965], box: [[-0.56, 0.44, 0.76], [0.50, 0.44, 1.19], [0.30, 0.19, 0.77]] },
  radio: { at: [-0.10, -0.22, 1.17], to: [-0.17, 0.5, 0.945], box: [[-0.51, 0.44, 0.75], [0.17, 0.44, 1.15]] },
  room: { at: [1.62, -1.75, 1.60], to: [-0.18, 0.35, 0.98], box: [[-1.15, 0.6, 0.35], [1.0, 0.9, 2.15], [0.1, -0.3, 0.3]] },
  door: { at: [1.35, 0.15, 1.42], to: [-1.3, -1.0, 1.0], box: [[-1.9, -1.8, 0.1], [-1.9, -0.6, 2.1]] },
};
let doc = '', back = false, stage = { w: 1, h: 1, free: [0, 0, 1, 1] };
const cam = { p: M3(0, 0, 0), l: M3(0, 0, 0), k: 1, cx: 0, cy: 0, set: false }, mouse = { x: 0, y: 0, sx: 0, sy: 0 };

function measure() {
  if (!renderer) return;
  const el = $('#stage'), w = el.clientWidth, h = el.clientHeight;
  if (!w || !h) return;
  const r = el.getBoundingClientRect(), full = getComputedStyle(el).position === 'fixed', d = full && doc ? $('#doc').getBoundingClientRect() : null;
  stage = { w, h, full, free: [12, full ? $('.tapes').getBoundingClientRect().bottom + 4 : 6, (d ? d.left - r.left : w) - 12, d ? Math.min(h - 20, $('#onair').getBoundingClientRect().top - 10) : h - (full ? 20 : 6)] };
  if (renderer.w !== w || renderer.h !== h || renderer.q !== quality) { renderer.w = w; renderer.h = h; renderer.q = quality; renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1) * quality); renderer.setSize(w, h, false); }
}

/** Aim a view so that what matters fills the free part of the picture. */
function framing(v) {
  const eye = P(...v.at), look = P(...v.to), m = new THREE.Matrix4().lookAt(eye, look, M3(0, 1, 0)).invert();
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const b of v.box) { const p = P(...b).sub(eye).applyMatrix4(m); x0 = Math.min(x0, p.x / -p.z); x1 = Math.max(x1, p.x / -p.z); y0 = Math.min(y0, p.y / -p.z); y1 = Math.max(y1, p.y / -p.z); }
  const [a, b, c, d] = stage.free, k = Math.min((c - a) / (x1 - x0), (d - b) / (y1 - y0), stage.h / 0.62); // px per unit of tangent
  return { p: eye, l: look, k, cx: (a + c) / 2 - ((x0 + x1) / 2) * k, cy: (b + d) / 2 + ((y0 + y1) / 2) * k };
}

function look(t, dt) {
  const v = back ? 'room' : !stage.full || doc ? 'radio' : 'desk', to = framing(VIEWS[v]);
  let g = !cam.set || still.matches ? 1 : 1 - Math.exp(-4.2 * dt);
  if (introT !== null) {
    const a = framing(VIEWS.door), r = framing(VIEWS.room), k1 = span(introT, 2.6, 5.6), k2 = span(introT, 7.6, INTRO);
    for (const q of ['p', 'l']) to[q] = a[q].clone().lerp(r[q], k1).lerp(to[q], k2);
    for (const q of ['k', 'cx', 'cy']) to[q] = lerp(lerp(a[q], r[q], k1), to[q], k2);
    g = 1;
  }
  cam.p.lerp(to.p, g); cam.l.lerp(to.l, g); for (const q of ['k', 'cx', 'cy']) cam[q] = lerp(cam[q], to[q], g); cam.set = true;
  mouse.sx = lerp(mouse.sx, mouse.x, Math.min(1, dt * 3)); mouse.sy = lerp(mouse.sy, mouse.y, Math.min(1, dt * 3));
  const amp = still.matches || introT !== null ? 0 : back ? 0.09 : 0.018, br = still.matches ? 0 : 0.0016 * Math.sin(t * 1.55);
  camera.position.copy(cam.p).add(_v.set(mouse.sx * amp, mouse.sy * amp * 0.6 + br, 0)); camera.lookAt(cam.l);
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(stage.h / 2 / cam.k)); camera.aspect = stage.w / stage.h;
  camera.setViewOffset(stage.w, stage.h, stage.w / 2 - cam.cx, stage.h / 2 - cam.cy, stage.w, stage.h);
  camera.updateMatrixWorld();
  // from behind his eyes you don't see his face
  const own = camera.position.distanceTo(man.bones.head.getWorldPosition(_v)) < 0.62;
  for (const o of man.head) o.visible = !own; man.chestOff(own);
}
const _v = M3(0, 0, 0);

/** Lay the real controls over the knobs in the picture. */
let laid = '';
function layControls() {
  const px = (x, y) => { _v.copy(onPanel(x, y, 0.012)).project(camera); return [((_v.x + 1) / 2) * stage.w, ((1 - _v.y) / 2) * stage.h]; };
  const key = [...px(0, 0), ...px(L.w, L.h)].map((v) => v.toFixed(1)).join();
  if (key === laid) return;
  laid = key;
  for (const [sel, k] of Object.entries(PLACES)) {
    const [x0, y0, x1, y1] = boxOf(k), xs = [], ys = [];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) { const p = px(x, y); xs.push(p[0]); ys.push(p[1]); }
    const l = Math.min(...xs), r = Math.max(...xs), a = Math.min(...ys), b = Math.max(...ys);
    Object.assign($(sel).style, { left: `${l}px`, top: `${a}px`, width: `${r - l}px`, height: `${b - a}px` });
  }
  const [x, y] = px(L.power.x, 0.016); Object.assign($('#switch-on').style, { left: `${x}px`, top: `${y}px` });
}

// ---------- the things on the desk ----------

const THINGS = [
  ['Copy pad', [0.215, 0.18, 0.755], [0.455, 0.49, 0.81], () => go('listen')], ['Logbook', [0.50, 0.17, 0.75], [0.75, 0.50, 0.80], () => go('log')],
  ['Schedule', [1.07, 0.96, 1.37], [1.82, 1, 1.95], () => go('schedule')], ['Stations', [-0.87, 0.40, 0.75], [-0.60, 0.72, 0.89], () => go('stations')],
  ['Your networks', [0.49, 0.06, 0.53], [0.86, 0.15, 0.72], () => go('pads')], ['Real receivers', [-0.79, 0.21, 0.75], [-0.61, 0.36, 0.83], () => app.hooks.openAerial?.()],
  ['Pocket watch', [0.205, 0.54, 0.75], [0.285, 0.62, 0.86], () => app.hooks.openWatch?.()], ['Clock', [-1.54, 0.94, 1.74], [-1.18, 1, 2.10], () => app.hooks.openWatch?.()],
  ['Manual', [-0.67, 0.12, 0.75], [-0.53, 0.31, 0.765], () => go('settings')], ['The cat', [-0.46, 0.44, 1.09], [-0.04, 0.70, 1.26], () => { cat.wake = secs(); }],
  ['Lamp', [0.32, 0.24, 1.20], [0.62, 0.53, 1.37], () => { lampWant = { on: lampK > 0.5 ? 0 : 1, auto: dayK < 0.42 ? 1 : 0 }; }], ['Back to the radio', [-0.50, 0.44, 0.75], [0.16, 0.74, 1.09], () => $('#room-toggle').click(), () => back],
];
const go = (name) => app.hooks.goto(`#/${name}`);
let picks, tip;
function setUpThings(cv) {
  setUpHands();
  picks = THINGS.map(([label, a, b, act, when]) => { const box = new THREE.Box3().setFromPoints([P(...a), P(...b)]); return { label, box, act, when }; });
  tip = Object.assign(document.createElement('div'), { className: 'tag-label scene-tip', hidden: true }); document.body.append(tip);
  const ray = new THREE.Raycaster(), at = M3(0, 0, 0);
  const hit = (e) => {
    if (introT !== null) return null;
    const r = cv.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    let best = null, d = 1e9;
    for (const p of picks) { if (p.when && !p.when()) continue; if (ray.ray.intersectBox(p.box, at)) { const k = at.distanceTo(ray.ray.origin); if (k < d) { d = k; best = p; } } }
    return best;
  };
  addEventListener('pointermove', (e) => { mouse.x = (e.clientX / innerWidth) * 2 - 1; mouse.y = 1 - (e.clientY / innerHeight) * 2; }, { passive: true });
  cv.addEventListener('pointermove', (e) => { const h = hit(e); cv.style.cursor = h ? 'pointer' : ''; tip.hidden = !h; if (h) { tip.textContent = h.label; tip.style.left = `${Math.min(innerWidth - 130, e.clientX + 14)}px`; tip.style.top = `${e.clientY + 16}px`; } });
  cv.addEventListener('pointerleave', () => { tip.hidden = true; });
  cv.addEventListener('click', (e) => { const h = hit(e); if (h) { tip.hidden = true; h.act(); } });
}

// ---------- every frame ----------

let was = 0, quality = 1, slow = 0, frames = 0;
function frame(ms) {
  const t = secs(), raw = t - was, dt = Math.min(0.06, raw); was = t;
  if (introT !== null) { introT = t - introFrom; if (introT >= INTRO) finishIntro(); }
  // a slow machine gets a softer picture rather than a jerky one
  if (raw < 0.3 && ++frames > 40) { slow = lerp(slow, raw, 0.04); if (slow > 0.030 && quality > 0.5) { quality -= 0.17; frames = 0; slow = 0.016; if (quality < 0.7) cat.shells.forEach((s, i) => { s.visible = i % 2 === 0; }); measure(); } }
  daylightNow(t, dt); drawRadio(ms); write(t, dt); drawBoard(); drawTimes(); live(t, dt); catLife(t, dt); drift(t, dt); look(t, dt); layControls();
  renderer.render(scene, camera);
}

export function show({ intro = false, doc: d = '' } = {}) {
  running = true; doc = d; cam.set = false; laid = '';
  measure();
  introT = null;
  if (intro) {
    introT = 0; introFrom = secs(); lampK = 0;
    const c = new Date(now()); $('#intro-caption').textContent = `${pad2(c.getUTCHours())}:${pad2(c.getUTCMinutes())} UTC. Time to listen.`;
  } else finishIntro();
  was = secs(); renderer.setAnimationLoop(frame);
}
export function finishIntro() { introT = null; document.body.classList.remove('intro'); $('#intro-ui').hidden = true; measure(); }
export function hide() { if (!renderer) return; running = false; renderer.setAnimationLoop(null); if (tip) tip.hidden = true; finishIntro(); laid = ''; }
/** A document was picked up (or put down). */
export function opened(name) { doc = name; if (running) measure(); }
export function sitBack(on) { back = on; }
// for looking at the scene from the console: __room.at([x, y, z], [x, y, z]) in the model's metres
if (location.hostname === 'localhost') window.__room = { VIEWS, app, life, node, light, get cam() { return camera; }, get man() { return man; }, get cat() { return cat; }, HAND, pad, lamp: (v) => { lampWant = v == null ? null : { on: v, auto: dayK < 0.42 ? 1 : 0 }; }, snap() { cam.set = false; } };
