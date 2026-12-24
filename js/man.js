// The man at the desk: his bones, his arms (which reach for real places) and his hands.
// Everything here is in his own upright frame, as he was sculpted: x to his right, y forward, z up.

import * as THREE from 'three';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const Q = () => new THREE.Quaternion();
const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
const rot = (axis, a) => Q().setFromAxisAngle(axis, a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const FINGERS = ['index', 'middle', 'ring', 'pinky'];
const LENGTH = { index: [0.043, 0.026, 0.021], middle: [0.047, 0.029, 0.022], ring: [0.043, 0.027, 0.021], pinky: [0.034, 0.021, 0.019], thumb: [0.046, 0.034, 0.027] };
const THICK = { index: 0.0068, middle: 0.007, ring: 0.0066, pinky: 0.0058, thumb: 0.0078 };
const HEAD_PARTS = ['face', 'hair', 'brows', 'glasses', 'headphones', 'eyeR', 'eyeL', 'lidR', 'lidL', 'lidlowR', 'lidlowL'];

/** The rotation that carries one pair of directions to another. */
function frame(a, b) {
  const x = a.clone().normalize(), y = b.clone().addScaledVector(x, -b.dot(x)).normalize();
  return new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y));
}
const carry = (a0, b0, a1, b1) => Q().setFromRotationMatrix(frame(a1, b1).multiply(frame(a0, b0).transpose()));

export class Man {
  constructor(gltf) {
    this.root = new THREE.Group();
    this.bones = {}; this.at = {}; // each bone, and where it hangs from its parent
    gltf.traverse((o) => { if (o.isBone) this.bones[o.name] = o; });
    const B = this.bones;
    this.up = B.hips.quaternion.clone(); // turns his frame into the scene's
    for (const [k, b] of Object.entries(B)) this.at[k] = b.position.clone();
    this.root.add(gltf);
    this.head = HEAD_PARTS.map((n) => gltf.getObjectByName(n)).filter(Boolean);
    gltf.updateMatrixWorld(true);
    this.eyes = ['R', 'L'].map((s) => ({ ball: gltf.getObjectByName(`eye${s}`), lid: gltf.getObjectByName(`lid${s}`), low: gltf.getObjectByName(`lidlow${s}`) }));
    for (const e of this.eyes) for (const o of Object.values(e)) { B.head.attach(o); o.rest = o.quaternion.clone(); }
    this.arms = Object.fromEntries(['R', 'L'].map((S) => {
      const s = S === 'R' ? 1 : -1, a = this.at;
      const d = a[`fore${S}`].clone().normalize(), t = V(0, 1, 0), n = s > 0 ? t.clone().cross(d) : d.clone().cross(t);
      return [S, { S, s, d, t, n, flex: d.clone().cross(n), upper: a[`fore${S}`].length(), fore: a[`hand${S}`].length() }];
    }));
  }

  // ---- hands ----

  /** Bend one finger's three joints (radians) and lean it sideways towards the thumb. */
  finger(S, f, [a, b, c], lean = 0) {
    const { flex, n, s } = this.arms[S], B = this.bones;
    B[`${f}1${S}`].quaternion.copy(rot(n, lean * -s)).multiply(rot(flex, a));
    B[`${f}2${S}`].quaternion.copy(rot(flex, b)); B[`${f}3${S}`].quaternion.copy(rot(flex, c));
  }

  /** The thumb: swung round to face the palm, in towards it, then bent at its two joints. */
  thumb(S, [swing, inward, b, c]) {
    const { d, t, n, s } = this.arms[S], B = this.bones, along = this.at[`thumb2${S}`].clone().normalize();
    const bend = along.clone().cross(t.clone().multiplyScalar(-0.7).addScaledVector(n, 0.55)).normalize();
    B[`thumb1${S}`].quaternion.copy(rot(d, -s * swing)).multiply(rot(bend, inward));
    B[`thumb2${S}`].quaternion.copy(rot(bend, b)); B[`thumb3${S}`].quaternion.copy(rot(bend, c));
  }

  /** Where a fingertip is, in the hand's frame. */
  tip(S, f) {
    const q = Q(), p = V(0, 0, 0), dir = this.at[`${f}3${S}`].clone().normalize();
    for (let i = 1; i <= 3; i++) { const b = this.bones[`${f}${i}${S}`]; p.add(this.at[`${f}${i}${S}`].clone().applyQuaternion(q)); q.multiply(b.quaternion); }
    return p.addScaledVector(dir.applyQuaternion(q), LENGTH[f][2] - THICK[f]);
  }

  /** Bring the thumb's tip as near as it goes to a point in the hand's frame. */
  aimThumb(S, target, from = [0.5, 0.2, 0.3, 0.3]) {
    let best = [...from], err = 1e9;
    const lim = [[-0.3, 1.5], [-0.6, 0.9], [-0.1, 1.0], [-0.2, 1.1]];
    const score = (v) => { this.thumb(S, v); return this.tip(S, 'thumb').distanceTo(target) + 0.0007 * (Math.abs(v[2] - 0.35) + Math.abs(v[3] - 0.35)); };
    err = score(best);
    for (let step = 0.4; step > 0.01; step *= 0.6) for (let round = 0; round < 6; round++) for (let i = 0; i < 4; i++) for (const sg of [-1, 1]) {
      const v = [...best]; v[i] = clamp(v[i] + sg * step, ...lim[i]);
      const e = score(v); if (e < err) { err = e; best = v; }
    }
    this.thumb(S, best);
    return best;
  }

  /** Hands that hold things: his right with a pen, his left on the tuning knob. */
  learnGrips() {
    // the pen first: thumb and forefinger pinch it, the middle finger supports it, the rest tuck in
    const R = this.arms.R, pen = { index: [0.80, 0.62, 0.30], middle: [0.98, 0.80, 0.42], ring: [1.20, 1.05, 0.55], pinky: [1.28, 1.10, 0.60] };
    for (const f of FINGERS) this.finger('R', f, pen[f], { index: 0.02, middle: 0.06, ring: 0.08, pinky: 0.10 }[f]);
    const it = this.tip('R', 'index'), mt = this.tip('R', 'middle');
    const pinch = it.clone().lerp(mt, 0.35).addScaledVector(R.t, 0.012).addScaledVector(R.n, 0.004);
    pen.thumb = this.aimThumb('R', pinch.clone().addScaledVector(R.t, 0.009).addScaledVector(R.d, -0.004));
    const web = this.at.index1R.clone().addScaledVector(R.t, 0.013).addScaledVector(R.n, -0.012);
    const dir = pinch.clone().sub(web).normalize();
    this.pen = { pose: pen, nib: pinch.clone().addScaledVector(dir, 0.034), dir };
    // solved offline so that each fingertip meets the rim and nothing goes through the knob
    this.knob = { q: new THREE.Quaternion(0.5376, 0.6431, -0.3327, 0.4321), wrist: V(0.016, -0.105, -0.079), index: [-0.15, 1.204, 0.746], indexLean: -0.067, middle: [-0.152, 1.215, 0.753], middleLean: -0.087, ring: [0.034, 0.96, 0.595], ringLean: -0.097, pinky: [0.554, 0.29, 0.18], pinkyLean: -0.07, thumb: [-0.2, 0.039, 0.823, 0.898] };
    this.relaxed = { index: [0.30, 0.42, 0.22], middle: [0.36, 0.46, 0.24], ring: [0.40, 0.50, 0.26], pinky: [0.42, 0.50, 0.26], thumb: [0.35, 0.05, 0.18, 0.18] };
    this.loose = { index: [0.42, 0.60, 0.3], middle: [0.5, 0.64, 0.32], ring: [0.56, 0.68, 0.34], pinky: [0.6, 0.7, 0.34], thumb: [0.45, 0.1, 0.25, 0.25] };
  }

  /** Pose a hand part way (k) from one grip to another. */
  pose(S, a, b = a, k = 0) {
    const mix = (u, v) => u.map((x, i) => x + (v[i] - x) * k);
    for (const f of FINGERS) this.finger(S, f, mix(a[f], b[f]), (a[`${f}Lean`] || 0) * (1 - k) + (b[`${f}Lean`] || 0) * k);
    this.thumb(S, mix(a.thumb, b.thumb));
  }

  /** The rotation that points a hand's fingers along d with its thumb side towards t. */
  aim(S, d, t) { const a = this.arms[S]; return carry(a.d, a.t, d, t); }

  /** From behind his own eyes: no collar, shoulders or shirt front in the way, just his arms. */
  chestOff(on) {
    for (const n of ['shirt', 'tie']) { const o = (this[n] ??= this.root.getObjectByName(n)); if (o) o.visible = !on; }
    const o = (this.cardigan ??= this.root.getObjectByName('cardigan')), g = o.geometry;
    if (!this.sleeves) {
      this.whole = g.index;
      // forearms, and the upper arms from the elbow half way up: the cut end stays out of view
      const { bones, boneInverses } = o.skeleton, { position: P, skinIndex: S, skinWeight: W } = g.attributes, keep = [], v = new THREE.Vector3();
      const rest = (n) => new THREE.Vector3().setFromMatrixPosition(boneInverses[bones.findIndex((b) => b.name === n)].clone().invert());
      const elbow = { R: rest('foreR'), L: rest('foreL') }, reach = elbow.R.distanceTo(rest('upperR')) * 0.55;
      const part = (i, re) => [0, 1, 2, 3].reduce((n, k) => n + (re.test(bones[S.getComponent(i, k)].name) ? W.getComponent(i, k) : 0), 0) > 0.5;
      const onArm = (i) => part(i, /^(fore|hand)/) || (part(i, /^(upper|fore|hand)/) && Math.min(v.fromBufferAttribute(P, i).distanceTo(elbow.R), v.distanceTo(elbow.L)) < reach);
      for (let i = 0; i < g.index.count; i += 3) { const t = [0, 1, 2].map((k) => g.index.getX(i + k)); if (t.some(onArm)) keep.push(...t); }
      this.sleeves = new THREE.BufferAttribute(new Uint32Array(keep), 1);
    }
    const want = on ? this.sleeves : this.whole;
    if (g.index !== want) g.setIndex(want);
  }

  // ---- body ----

  /**
   * Hold him: p.hips where they are, p.sit 0..1, p.lean and p.twist of his back, p.head {yaw, pitch, roll} in the
   * world, p.step for walking, and p.R / p.L, each { at, q, w } for a hand to reach (w 0 hangs loose, 1 is there).
   */
  hold(p) {
    const B = this.bones, A = this.at, lean = p.lean || 0, twist = p.twist || 0, sit = p.sit || 0, sw = p.step ? Math.sin(p.step) : 0, cw = p.step ? Math.cos(p.step) : 0;
    B.hips.position.set(p.hips.x, p.hips.z, -p.hips.y);
    const qh = rot(X, -lean * 0.3 + 0.10 * sit).multiply(rot(Y, p.roll || 0)), qs = rot(X, -lean * 0.35 - 0.10 * sit).multiply(rot(Z, -twist * 0.4)), qc = rot(X, -lean * 0.35 - 0.06 * sit).multiply(rot(Z, -twist * 0.6));
    B.hips.quaternion.copy(this.up).multiply(qh); B.spine.quaternion.copy(qs); B.chest.quaternion.copy(qc);
    const wh = qh.clone(), ws = wh.clone().multiply(qs), wc = ws.clone().multiply(qc);
    const chestAt = p.hips.clone().add(A.spine.clone().applyQuaternion(wh)).add(A.chest.clone().applyQuaternion(ws));
    // head: held level whatever his back does
    const h = p.head || {}, want = rot(Z, -(h.yaw || 0)).multiply(rot(X, -(h.pitch || 0))).multiply(rot(Y, h.roll || 0));
    const neck = Q().slerpQuaternions(wc, want, 0.5);
    B.neck.quaternion.copy(wc.clone().invert().multiply(neck)); B.head.quaternion.copy(neck.clone().invert().multiply(want));
    // legs
    for (const [S, k] of [['R', 1], ['L', -1]]) {
      const thigh = rot(X, (1 - sit) * 0.42 * sw * k + sit * 1.50).multiply(rot(Y, -k * 0.10 * sit)), bend = (1 - sit) * (0.06 + 0.7 * Math.max(0, -cw * k)) + sit * 1.52;
      B[`thigh${S}`].quaternion.copy(wh.clone().invert().multiply(thigh)); B[`shin${S}`].quaternion.copy(rot(X, -bend)); B[`foot${S}`].quaternion.copy(rot(X, (1 - sit) * 0.12 * sw * k));
    }
    // arms
    this.wrist = {};
    for (const S of ['R', 'L']) {
      const a = this.arms[S], g = p[S], w = g ? g.w : 0, s = a.s;
      const reach = g ? clamp((g.at.distanceTo(chestAt) - 0.42) * 1.4, 0, 0.35) * w : 0;
      const qk = rot(Z, s * reach); // the shoulder comes round with a long reach
      const shoulder = chestAt.clone().add(A[`clav${S}`].clone().applyQuaternion(wc)), wk = wc.clone().multiply(qk);
      shoulder.add(A[`upper${S}`].clone().applyQuaternion(wk));
      const hang = rot(Y, s * 0.56).multiply(rot(X, -0.42 * sw * s * (1 - sit) + 0.05)); // from arms-out to arms-down
      let qu = hang.clone(), qf = hang.clone().multiply(rot(X, 0.22)), q = qf.clone();
      if (w > 0) {
        const to = g.at.clone().sub(shoulder), len = clamp(to.length(), 0.12, (a.upper + a.fore) * 0.998), dir = to.normalize();
        const cos = clamp((a.upper ** 2 + len ** 2 - a.fore ** 2) / (2 * a.upper * len), -1, 1);
        const pole = V(s * 0.55, -0.25, -0.8); pole.addScaledVector(dir, -pole.dot(dir)).normalize();
        const u = dir.clone().multiplyScalar(cos).addScaledVector(pole, Math.sin(Math.acos(cos)));
        const f = dir.clone().multiplyScalar(len).addScaledVector(u, -a.upper).normalize();
        const ku = carry(a.d, V(0, -1, 0), u, pole), kf = Q().setFromUnitVectors(u, f).multiply(ku);
        // most of a turned palm is turned forearm
        const rel = kf.clone().invert().multiply(g.q), tw = Q().set(a.d.x * (rel.x * a.d.x + rel.y * a.d.y + rel.z * a.d.z), a.d.y * (rel.x * a.d.x + rel.y * a.d.y + rel.z * a.d.z), a.d.z * (rel.x * a.d.x + rel.y * a.d.y + rel.z * a.d.z), rel.w).normalize();
        kf.multiply(Q().slerp(tw, 0.62));
        qu.slerp(ku, w); qf.slerp(kf, w); q.slerp(g.q, w);
      }
      B[`clav${S}`].quaternion.copy(qk);
      B[`upper${S}`].quaternion.copy(wk.clone().invert().multiply(qu)); B[`fore${S}`].quaternion.copy(qu.clone().invert().multiply(qf)); B[`hand${S}`].quaternion.copy(qf.clone().invert().multiply(q));
      this.wrist[S] = shoulder.add(A[`fore${S}`].clone().applyQuaternion(qu)).add(A[`hand${S}`].clone().applyQuaternion(qf));
    }
  }

  /** Eyes: where they turn beyond the head, and how far the lids are down (0 open, 1 shut). */
  look(yaw, pitch, shut) {
    for (const e of this.eyes) {
      e.ball.quaternion.copy(e.ball.rest).multiply(rot(Y, -clamp(yaw, -0.5, 0.5))).multiply(rot(X, clamp(-pitch, -0.35, 0.3)));
      e.lid.quaternion.copy(e.lid.rest).multiply(rot(X, 0.62 * (1 - shut) - 0.05 - pitch * 0.35 * (1 - shut)));
      e.low.quaternion.copy(e.low.rest).multiply(rot(X, -0.42 * (1 - shut) - 0.05));
    }
  }
}
