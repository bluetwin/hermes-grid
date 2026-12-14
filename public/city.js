import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CSS, HTML } from './shell.js';

// One city per call. `host` is any sized element; `api` supplies the data: state(), trees(), replay(hours),
// and optionally onContextLost(). Returns a function that tears the city down again.
export function mountCity(host, api) {
if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
const mountEl = document.createElement('div');
mountEl.style.cssText = 'position:absolute;inset:0';
host.appendChild(mountEl);
const root = mountEl.attachShadow({ mode: 'open' });
root.innerHTML = `<style>${CSS}</style><div class="wrap">${HTML}</div>`;
const frameEl = root.querySelector('.wrap');
let dead = false;
const disposers = [];
const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); disposers.push(() => target.removeEventListener(type, fn, opts)); };
const every = (fn, ms) => { const id = setInterval(fn, ms); disposers.push(() => clearInterval(id)); };
const typing = e => { const el = e.composedPath?.()[0] || e.target; return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '')); };

// ---------------------------------------------------------------- constants
const POLL_MS = 3000;
// Tron palette: every city is a tone of blue, red or yellow. grid.json can give a board its own colour
const DISTRICT_COLORS = { default: '#2f8dff' };
const FALLBACK_COLORS = ['#5fb8ff', '#ff7a45', '#ffe680', '#1f6bff', '#ff4040'];
const P = 20, NB = 5, STEP = NB + 1;       // block pitch, blocks per neighbourhood side, neighbourhood pitch in blocks
const CI = 8, CJ = 8;                       // the block at the world origin (the spire's plaza)
const TOWER_W = 2.2, PANEL_H = 4.4;             // a ticket stack's data panel is 3 wide and 6 tall in world units
const STREET_Y = 0.8;
const FOG = 0.0021, FOG_COLOR = '#030a14';
const STATUS = {
  todo:      { h: 3,  glow: 0.35, label: 'Queued' },
  triage:    { h: 3,  glow: 0.35, label: 'Triage' },
  scheduled: { h: 4, glow: 0.45, label: 'Scheduled' },
  ready:     { h: 6, glow: 0.70, label: 'Ready' },
  blocked:   { h: 7, glow: 1.00, label: 'Blocked', color: '#ff2d55' },
  merge:     { h: 14, glow: 1.00, label: 'Built · waiting for your merge', color: '#ffe08a' },
  running:   { h: 11, glow: 1.00, label: 'In progress' },
  review:    { h: 13, glow: 0.95, label: 'In review', color: '#ffb84d' },
  done:      { h: 15, glow: 1.00, label: 'Done' },
  none:      { h: 0.01, glow: 0.0, label: 'Not created yet' },
};
// built, not yet merged: a card in review, or one that passed review and only waits for the founder to merge its pull request
// built and waiting only for the founder to merge its pull request; in a replay the server says so per event (replayMerge)
const awaitsMerge = c => c.status === 'blocked' && (c.replayMerge ?? (!!c.pr && c.blocker?.kind === 'you'));
const atGate = c => c.status === 'review' || awaitsMerge(c);
const lookOf = c => awaitsMerge(c) ? 'merge' : c.status;
const KIND_TEXT = { created: 'NEW', claimed: 'CLAIM', completed: 'DONE', blocked: 'BLOCK', unblocked: 'UNBLOCK',
  review_requested: 'REVIEW', changes_requested: 'CHANGES', crashed: 'CRASH', gave_up: 'GAVE UP',
  commented: 'NOTE', promoted: 'READY', archived: 'ARCHIVE', ask: 'ASK', answer: 'ANSWER' };
const MSG_COLORS = { commented: '#e8fbff', created: '#b48cff', completed: '#3dff8b', unblocked: '#19e6ff',
  blocked: '#ff2d55', ask: '#ffb020', answer: '#ffe08a' };

const $ = id => root.getElementById(id);
const col = c => new THREE.Color(c);
const rand = seed => { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); };
const hash = str => { let h = 2166136261; for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
const bx = i => (i - CI) * P, bz = j => (j - CJ) * P;
const roadNear = v => (Math.round(v / P - 0.5) + 0.5) * P;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------- scene
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();
const scene = new THREE.Scene();
scene.background = col(FOG_COLOR);
scene.fog = new THREE.FogExp2(FOG_COLOR, FOG);
const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 4000);
camera.position.set(-250, 150, 330);
const controls = new OrbitControls(camera, canvas);
// if the graphics context is ever lost, start again cleanly instead of leaving a black scene
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); if (dead) return; setTimeout(() => { if (!dead) (api.onContextLost || (() => location.reload()))(); }, 1500); });
controls.target.set(0, 10, 10);
controls.enableDamping = true;
controls.autoRotate = (() => { try { return localStorage.getItem('grid.rotate') !== 'off'; } catch { return true; } })();      // the viewer's last choice sticks
controls.autoRotateSpeed = 0.3;
controls.maxPolarAngle = Math.PI * 0.492;
controls.minDistance = 12; controls.maxDistance = 900;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.7, 0.6, 0.2);
composer.addPass(bloom);
composer.addPass(new OutputPass());
function resize() {
  const w = Math.max(1, frameEl.clientWidth), h = Math.max(1, frameEl.clientHeight);
  frameEl.classList.toggle('narrow', w < 760);
  renderer.setSize(w, h, false); composer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
const sizeWatch = new ResizeObserver(resize); sizeWatch.observe(frameEl); disposers.push(() => sizeWatch.disconnect()); resize();

// ---------------------------------------------------------------- helpers
const allLabels = new Set();      // every text label: faded by distance, and hidden when a more important one overlaps it on screen
function label(text, color = '#19e6ff', scale = 1, far = 0, onTop = false) {
  const c = document.createElement('canvas'), g = c.getContext('2d');
  const font = '700 46px ui-monospace, Menlo, monospace';
  g.font = font;
  c.width = Math.ceil(g.measureText(text).width) + 40; c.height = 72;
  g.font = font; g.textBaseline = 'middle'; g.fillStyle = color;
  g.fillText(text, 20, 38);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  s.scale.set(c.width / 72 * 6.5 * scale, 6.5 * scale, 1);
  s.userData.far = far; s.userData.pri = scale * (onTop ? 2 : 1); s.userData.dk = 1; allLabels.add(s);
  // headline labels draw over the geometry, so a spire, beacon or tower in front never cuts through the text
  if (onTop) { s.material.depthTest = false; s.renderOrder = 50; }
  return s;
}
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const UNIT_EDGES = new THREE.EdgesGeometry(UNIT_BOX);
const GLSL_FOG = `
  uniform vec3 uFogColor; uniform float uFog;
  vec3 applyFog(vec3 c, float depth) { return mix(c, uFogColor, 1.0 - exp(-uFog * uFog * depth * depth)); }
  float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`;
const fogUniforms = () => ({ uFogColor: { value: col(FOG_COLOR) }, uFog: { value: FOG } });
const workUniform = { value: 0 };
const timeUniform = { value: 0 };

function makePath(points) {
  const pts = points.filter((p, i) => i === 0 || p.distanceToSquared(points[i - 1]) > 0.01);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  return { pts, cum, len: cum[cum.length - 1] || 0.001 };
}
function pathAt(path, s, out, dirOut) {
  const { pts, cum } = path;
  if (pts.length === 1) return out.copy(pts[0]);
  let i = 1; while (i < pts.length - 1 && cum[i] < s) i++;
  const k = Math.min(1, Math.max(0, (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1])));
  out.copy(pts[i - 1]).lerp(pts[i], k);
  if (dirOut) dirOut.copy(pts[i]).sub(pts[i - 1]);
  return out;
}
// ---------------------------------------------------------------- areas: every city, neighbourhood and tower has its own
// position, rotation and ragged set of blocks. Streets are a grid inside an area; curved trunk routes join the areas.
const G = 11, GH = 5, MAXC = 10;      // an area's block grid is G x G cells, centred on cell (GH, GH)
const areas = [];
const areaUniform = { value: Array.from({ length: MAXC }, () => new THREE.Vector4(0, 0, 1, 0)) }, areaCount = { value: 0 };
const maskData = new Uint8Array(G * G * MAXC);
const maskTex = new THREE.DataTexture(maskData, G, G * MAXC, THREE.RedFormat);
maskTex.magFilter = maskTex.minFilter = THREE.NearestFilter; maskTex.needsUpdate = true;
function makeArea(id, x, z, rot, cells) {
  const group = new THREE.Group(); group.position.set(x, 0, z); group.rotation.y = rot; scene.add(group); group.updateMatrixWorld(true);
  const index = areas.length, present = new Set(cells.map(([a, b]) => a + ',' + b));
  const ar = { id, index, group, rot, present, pos: V(x, 0, z), has: (a, b) => present.has(a + ',' + b),
    world: (lx, lz, y = 0) => group.localToWorld(V(lx, y, lz)), local: v => group.worldToLocal(v.clone()),
    cx: a => (a - GH) * P, radius: Math.max(...cells.map(([a, b]) => Math.hypot(a - GH, b - GH))) * P + P };
  // street graph: nodes are block corners, an edge is a street with a block on at least one side
  const nid = (i, j) => i + j * (G + 1), adj = new Map();
  const link = (p, q) => { (adj.get(p) || adj.set(p, []).get(p)).push(q); (adj.get(q) || adj.set(q, []).get(q)).push(p); };
  for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
    if (i < G && (ar.has(i, j - 1) || ar.has(i, j))) link(nid(i, j), nid(i + 1, j));
    if (j < G && (ar.has(i - 1, j) || ar.has(i, j))) link(nid(i, j), nid(i, j + 1));
  }
  ar.adj = adj; ar.nodeLocal = n => [((n % (G + 1)) - G / 2) * P, (Math.floor(n / (G + 1)) - G / 2) * P];
  ar.nearestNode = (lx, lz) => { let best = -1, bd = 1e9; for (const n of adj.keys()) { const [x2, z2] = ar.nodeLocal(n), dd = (x2 - lx) ** 2 + (z2 - lz) ** 2; if (dd < bd) { bd = dd; best = n; } } return best; };
  ar.nodePath = (from, to) => {
    const prev = new Map([[from, -1]]), q = [from];
    for (let k = 0; k < q.length && !prev.has(to); k++) for (const m of adj.get(q[k]) || []) if (!prev.has(m)) { prev.set(m, q[k]); q.push(m); }
    const out = []; if (!prev.has(to)) return [from, to];
    for (let n = to; n !== -1; n = prev.get(n)) out.unshift(n);
    return out;
  };
  areas.push(ar);
  areaUniform.value[index].set(x, z, Math.cos(rot), Math.sin(rot)); areaCount.value = areas.length;
  for (const [a, b] of cells) maskData[index * G * G + b * G + a] = 255;
  maskTex.needsUpdate = true;
  return ar;
}
function areaAt(v) {
  let best = null, bd = 1e9;
  for (const ar of areas) {
    const l = ar.local(v), a = Math.floor(l.x / P + G / 2), b = Math.floor(l.z / P + G / 2);
    if (ar.has(a, b) || ar.has(a + 1, b) || ar.has(a - 1, b) || ar.has(a, b + 1) || ar.has(a, b - 1)) return ar;
    const dd = v.distanceTo(ar.pos) - ar.radius; if (dd < bd) { bd = dd; best = ar; }
  }
  return best;
}
// from a point beside a street to the street's centre line, then to the nearer corner
function streetEntry(ar, v) {
  const l = ar.local(v), a = Math.floor(l.x / P + G / 2), b = Math.floor(l.z / P + G / 2);
  const fx = l.x - ar.cx(a), fz = l.z - ar.cx(b);
  const onX = Math.abs(fx) > Math.abs(fz);
  const acc = onX ? [ar.cx(a) + Math.sign(fx || 1) * P / 2, l.z] : [l.x, ar.cx(b) + Math.sign(fz || 1) * P / 2];
  return { acc, node: ar.nearestNode(acc[0], acc[1]) };
}
// trunk routes between areas
const trunks = new Map(), trunkGroup = new THREE.Group(); scene.add(trunkGroup);
const trunkKey = (a, b) => a.index < b.index ? a.index + ':' + b.index : b.index + ':' + a.index;
function areaChain(from, to) {
  const prev = new Map([[from, null]]), q = [from];
  for (let k = 0; k < q.length && !prev.has(to); k++) for (const t of trunks.values()) {
    const m = t.a === q[k] ? t.b : t.b === q[k] ? t.a : null;
    if (m && !prev.has(m)) { prev.set(m, q[k]); q.push(m); }
  }
  if (!prev.has(to)) return null;
  const out = []; for (let n = to; n; n = prev.get(n)) out.unshift(n);
  return out;
}
// a street-level route between any two points in the world, as world-space points on the ground
function routeWorld(from, to) {
  const A = areaAt(from), B = areaAt(to), pts = [from.clone().setY(0)];
  if (!A || !B) return [from.clone(), to.clone()];
  const chain = A === B ? [A] : areaChain(A, B);
  if (!chain) return [from.clone(), to.clone()];
  const e0 = streetEntry(A, from), e1 = streetEntry(B, to);
  pts.push(A.world(e0.acc[0], e0.acc[1]));
  let node = e0.node;
  for (let i = 0; i < chain.length; i++) {
    const ar = chain[i], next = chain[i + 1];
    const t = next && trunks.get(trunkKey(ar, next));
    const goal = next ? (t.a === ar ? t.gateA : t.gateB) : e1.node;
    for (const n of ar.nodePath(node, goal)) pts.push(ar.world(...ar.nodeLocal(n)));
    if (next) { const c = t.a === ar ? t.curve : [...t.curve].reverse(); for (const p of c) pts.push(p.clone()); node = t.a === ar ? t.gateB : t.gateA; }
  }
  pts.push(B.world(e1.acc[0], e1.acc[1]), to.clone().setY(0));
  return pts;
}
const TRUNK_MAT = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40,
  uniforms: { uTime: timeUniform, ...fogUniforms() },
  vertexShader: `attribute vec2 aRoad; attribute float aSeed; varying vec2 vR; varying float vSeed; varying float vDepth;
    void main() { vR = aRoad; vSeed = aSeed; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec2 vR; varying float vSeed; varying float vDepth; uniform float uTime; ${GLSL_FOG}
    float strip(float d, float w) { float aa = fwidth(d) * 1.5 + 1e-4; return (1.0 - smoothstep(w, w + aa, abs(d))) * min(1.0, 2.0 * w / aa); }
    void main() {
      float d = vR.x, ad = abs(d), h = hash21(vec2(vSeed, 1.7));
      vec3 c = h > 0.7 ? vec3(1.0, 0.45, 0.08) : h > 0.35 ? vec3(0.25, 0.75, 1.0) : vec3(0.1, 0.9, 1.0);
      float edges = strip(ad - 2.7, 0.3), glow = exp(-(ad - 2.7) * (ad - 2.7) * 2.0) * 0.2;
      float dash = strip(d, 0.11) * mix(step(0.45, fract(vR.y / 5.0)), 0.55, clamp(fwidth(vR.y) / 2.0, 0.0, 1.0));
      float per = 260.0 + h * 240.0;
      float f1 = fract((vR.y - uTime * (30.0 + h * 30.0)) / per + h * 5.0), f2 = 1.0 - fract((vR.y + uTime * (30.0 + h * 20.0)) / per + h * 9.0);
      float p1 = smoothstep(1.0 - 16.0 / per, 1.0, f1) * strip(d - 1.35, 0.24), p2 = smoothstep(1.0 - 16.0 / per, 1.0, f2) * strip(d + 1.35, 0.24);
      vec3 o = c * (edges * 0.6 + glow * 0.5 + dash * 0.28) + mix(c, vec3(1.0), 0.65) * (p1 + p2) * 2.8;
      float fogK = exp(-uFog * uFog * vDepth * vDepth);
      gl_FragColor = vec4(o * fogK, 1.0);
    }`,
});
function rebuildTrunks(pairs) {
  trunks.clear(); trunkGroup.clear();
  for (const [a, b] of pairs) {
    if (!a || !b || a === b || trunks.has(trunkKey(a, b))) continue;
    const gateA = a.nearestNode(a.local(b.pos).x, a.local(b.pos).z), gateB = b.nearestNode(b.local(a.pos).x, b.local(a.pos).z);
    const p0 = a.world(...a.nodeLocal(gateA)), p3 = b.world(...b.nodeLocal(gateB)), dist = p0.distanceTo(p3);
    const r = rand(hash(a.id + '>' + b.id)), side = V(-(p3.z - p0.z), 0, p3.x - p0.x).normalize().multiplyScalar((r() - 0.5) * dist * 0.5);
    const p1 = p0.clone().add(p0.clone().sub(a.pos).setY(0).normalize().multiplyScalar(dist * 0.35)).add(side);
    const p2 = p3.clone().add(p3.clone().sub(b.pos).setY(0).normalize().multiplyScalar(dist * 0.35)).add(side);
    const curve = new THREE.CubicBezierCurve3(p0, p1, p2, p3).getSpacedPoints(Math.max(12, Math.round(dist / 6)));
    trunks.set(trunkKey(a, b), { a, b, gateA, gateB, curve });
    // a ribbon of traces along the curve
    const pos = [], road = [], seed = [], idx = [], W = 3.2, sd = r() * 100;
    let along = 0;
    curve.forEach((p, i) => {
      const q = curve[Math.min(curve.length - 1, i + 1)], o = curve[Math.max(0, i - 1)];
      const n = V(-(q.z - o.z), 0, q.x - o.x).normalize();
      if (i) along += p.distanceTo(curve[i - 1]);
      pos.push(p.x + n.x * W, 0.14, p.z + n.z * W, p.x - n.x * W, 0.14, p.z - n.z * W);
      road.push(W, along, -W, along); seed.push(sd, sd);
      if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('aRoad', new THREE.Float32BufferAttribute(road, 2));
    geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1)); geo.setIndex(idx);
    const m = new THREE.Mesh(geo, TRUNK_MAT); m.frustumCulled = false; trunkGroup.add(m);
  }
}

// ---------------------------------------------------------------- ground: circuit-trace roads
{
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: timeUniform, uP: { value: P }, uArea: areaUniform, uAreaN: areaCount, uMask: { value: maskTex }, ...fogUniforms() },
    vertexShader: `varying vec3 vW; varying float vDepth;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vec4 mv = viewMatrix * w; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vW; varying float vDepth; uniform float uTime; uniform float uP; uniform vec4 uArea[10]; uniform int uAreaN; uniform sampler2D uMask; ${GLSL_FOG}
      float present(int ci, vec2 cell) { if (cell.x < 0.0 || cell.y < 0.0 || cell.x > 10.5 || cell.y > 10.5) return 0.0; return step(0.5, texture2D(uMask, (vec2(cell.x, cell.y + float(ci) * 11.0) + 0.5) / vec2(11.0, 110.0)).r); }
      float trace(float d, float w) { float aa = fwidth(d) * 1.2; return (1.0 - smoothstep(w, w + aa, abs(d))) * clamp(w / (aa + 1e-4), 0.25, 1.0); }
      vec3 roadColor(float idx) { float h = hash21(vec2(idx, 3.7)); return h > 0.78 ? vec3(1.0, 0.45, 0.08) : h > 0.5 ? vec3(0.25, 0.75, 1.0) : vec3(0.1, 0.9, 1.0); }
      float strip(float d, float w) { float aa = fwidth(d) * 1.5 + 1e-4; return (1.0 - smoothstep(w, w + aa, abs(d))) * min(1.0, 2.0 * w / aa); }
      // a street: a dark bed between two steady strips of light, a dashed centre line, one sparse pulse per lane
      vec3 road(float d, float along, float idx, float dir, float o) {
        vec3 c = roadColor(idx + dir * 100.0);
        float ad = abs(d), open = smoothstep(2.5, 3.0, abs(o));
        float edges = strip(ad - 2.7, 0.26) * open, glow = exp(-(ad - 2.7) * (ad - 2.7) * 2.2) * 0.14 * open;
        float dash = strip(d, 0.1) * mix(step(0.45, fract(along / 5.0)), 0.55, clamp(fwidth(along) / 2.0, 0.0, 1.0)) * open;
        float h1 = hash21(vec2(idx, dir + 1.0)), h2 = hash21(vec2(idx, dir + 5.0));
        float per1 = 380.0 + h1 * 520.0, per2 = 380.0 + h2 * 520.0;
        float f1 = fract((along - uTime * (26.0 + h2 * 34.0)) / per1 + h1 * 7.0);
        float f2 = 1.0 - fract((along + uTime * (26.0 + h1 * 34.0)) / per2 + h2 * 7.0);
        float p1 = smoothstep(1.0 - 16.0 / per1, 1.0, f1) * strip(d - 1.35, 0.22);
        float p2 = smoothstep(1.0 - 16.0 / per2, 1.0, f2) * strip(d + 1.35, 0.22);
        float bed = (1.0 - smoothstep(2.6, 2.8, ad)) * 0.03;
        return c * (edges * 0.36 + glow * 0.45 + dash * 0.18 + bed) + mix(c, vec3(1.0), 0.65) * (p1 + p2) * 2.6;
      }
      void main() {
        vec2 p = vW.xz;
        vec3 c = vec3(0.004, 0.012, 0.022);
        float offRoad = 1.0, inBlock = 0.0;
        // streets: each area draws its own grid, in its own rotated frame, only beside its own blocks
        for (int i = 0; i < 10; i++) {
          if (i >= uAreaN) break;
          vec4 ct = uArea[i]; vec2 dp = p - ct.xy;
          vec2 l = vec2(dp.x * ct.z - dp.y * ct.w, dp.x * ct.w + dp.y * ct.z);
          if (max(abs(l.x), abs(l.y)) > 5.5 * uP) continue;
          vec2 u = l / uP + 5.5, cell = floor(u), f = fract(u) - 0.5, sg = vec2(f.x < 0.0 ? -1.0 : 1.0, f.y < 0.0 ? -1.0 : 1.0);
          float here = present(i, cell), nx = present(i, cell + vec2(sg.x, 0.0)), nz = present(i, cell + vec2(0.0, sg.y)), nd = present(i, cell + sg);
          if (max(max(here, nx), max(nz, nd)) < 0.5) continue;
          vec2 dr = (fract(u + 0.5) - 0.5) * uP, idx = floor(u + 0.5) + float(i) * 31.0;
          float corner = step(abs(dr.x), 3.2) * step(abs(dr.y), 3.2);
          float mx = max(max(here, nx), nd * corner), mz = max(max(here, nz), nd * corner);
          c += road(dr.x, l.y, idx.x, 0.0, mz > 0.5 ? dr.y : 99.0) * mx + road(dr.y, l.x, idx.y, 1.0, mx > 0.5 ? dr.x : 99.0) * mz;
          offRoad = 1.0 - max(step(abs(dr.x), 3.2) * mx, step(abs(dr.y), 3.2) * mz);
          inBlock = here * offRoad;
          // curved buses: at some junctions inside the area a bundle of traces sweeps round the corner
          if (here * nx * nz * nd > 0.5) {
            vec2 qq = u - 0.5, id = floor(qq) + float(i) * 17.0, ff = fract(qq);
            float h = hash21(id + 11.3);
            if (h > 0.42) {
              vec2 c0 = hash21(id + 4.1) > 0.5 ? vec2(0.0, 0.0) : vec2(1.0, 0.0), c1 = vec2(1.0) - c0;
              vec2 cc = distance(ff, c0) < distance(ff, c1) ? c0 : c1;
              float da = (length(ff - cc) - 0.5) * uP, ang = atan(ff.y - cc.y, ff.x - cc.x);
              float lines = strip(abs(da) - 1.3, 0.2) + exp(-(abs(da) - 1.3) * (abs(da) - 1.3) * 3.0) * 0.15;
              vec3 rc = roadColor(h * 91.0);
              float run = smoothstep(0.9, 1.0, sin(ang + uTime * (0.4 + h * 0.5) + h * 40.0)) * strip(da, 0.2);
              c += rc * lines * 0.3 * offRoad + mix(rc, vec3(1.0), 0.5) * run * 1.4 * offRoad;
            }
          }
          break;
        }
        // the far city beyond the open ground keeps a plain grid
        float far = smoothstep(390.0, 450.0, length(p));
        if (far > 0.0) {
          vec2 q = p / uP, d = (fract(q) - 0.5) * uP, idx = floor(q);
          c += (road(d.x, p.y, idx.x, 0.0, d.y) + road(d.y, p.x, idx.y, 1.0, d.x)) * far;
          offRoad *= 1.0 - far * max(step(abs(d.x), 3.2), step(abs(d.y), 3.2));
        }
        // board layer: fine traces that curve, branch and end in vias, between and beyond the streets
        {
          float S = 5.0; vec2 g = p / S, id = floor(g), f = fract(g);
          float h = hash21(id * 1.31 + 7.0), tr = 0.0;
          if (h < 0.55) {
            vec2 c0 = h < 0.275 ? vec2(0.0, 0.0) : vec2(1.0, 0.0), c1 = vec2(1.0) - c0;
            float da = min(abs(length(f - c0) - 0.5), abs(length(f - c1) - 0.5)) * S;
            tr = trace(da, 0.07);
          } else if (h < 0.8) {
            tr = max(trace((f.x - 0.5) * S, 0.07), trace((f.y - 0.5) * S, 0.07));
          } else {
            // a diagonal jog with a via at its centre
            float dg = abs((f.x - 0.5) - (f.y - 0.5) * (h < 0.9 ? 1.0 : -1.0)) * 0.7071 * S;
            float inner = step(max(abs(f.x - 0.5), abs(f.y - 0.5)), 0.25);
            float stub = max(trace((f.x - 0.5) * S, 0.07), trace((f.y - 0.5) * S, 0.07)) * (1.0 - inner);
            float rr = length(f - 0.5) * S;
            tr = max(max(trace(dg, 0.07) * inner, stub), trace(rr - 0.55, 0.12));
          }
          float sweep = smoothstep(0.75, 1.0, sin((p.x + p.y) * 0.035 - uTime * 0.9 + hash21(floor(g / 6.0)) * 6.0));
          vec3 bc = hash21(floor(g / 4.0) + 2.0) > 0.86 ? vec3(1.0, 0.5, 0.1) : vec3(0.08, 0.55, 0.8);
          c += bc * tr * offRoad * (0.2 + 0.5 * sweep);
        }
        vec2 gq = abs(fract(p / 2.0) - 0.5) * 2.0;   // faint board texture inside the blocks
        c += vec3(0.05, 0.2, 0.28) * (1.0 - smoothstep(0.0, fwidth(p.x) * 1.5, min(gq.x, gq.y))) * 0.05 * inBlock;
        gl_FragColor = vec4(applyFog(c, vDepth), 1.0);
      }`,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), mat);
  ground.rotation.x = -Math.PI / 2; scene.add(ground);
}

// ---------------------------------------------------------------- sky: haze dome and the event-stream rain
{
  const dome = new THREE.Mesh(new THREE.SphereGeometry(2400, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, uniforms: {},
    vertexShader: `varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec3 vP;
      float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() {
        vec3 n = normalize(vP); float y = max(n.y, 0.0);
        vec3 c = mix(vec3(0.008, 0.07, 0.12), vec3(0.0, 0.008, 0.02), pow(y, 0.38));
        float band = sin(atan(n.z, n.x) * 3.0 + y * 9.0) * 0.5 + 0.5;
        c += vec3(0.0, 0.035, 0.05) * band * exp(-y * 7.0);
        vec2 sp = floor(n.xz / (0.004 + y * 0.002)); c += vec3(0.6, 0.9, 1.0) * step(0.9985, h21(sp)) * smoothstep(0.15, 0.5, y) * 0.8;
        gl_FragColor = vec4(c, 1.0);
      }`,
  }));
  dome.renderOrder = -10; scene.add(dome);
}
const rain = (() => {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 512;
  const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c); tex.wrapS = THREE.RepeatWrapping; tex.repeat.x = -1;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1500, 1500, 900, 64, 1, true),
    new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, transparent: true, opacity: 0.16, fog: false,
      blending: THREE.AdditiveBlending, depthWrite: false }));
  mesh.position.y = 520; scene.add(mesh);
  const SIZE = 16, COLS = c.width / SIZE;
  const drops = Array.from({ length: COLS }, () => ({ y: Math.random() * -60, text: '', speed: 0.4 + Math.random() * 0.7 }));
  let pool = ['HERMES GRID ONLINE'], tick = 0;
  const extra = [];
  return {
    canvas: c, mesh, extra,
    feed(lines) { if (lines.length) pool = lines; },
    step() {
      if (++tick % 3) return;
      g.fillStyle = 'rgba(0,0,0,0.085)'; g.fillRect(0, 0, c.width, c.height);
      g.font = `${SIZE - 2}px ui-monospace, Menlo, monospace`;
      for (let i = 0; i < COLS; i++) {
        const d = drops[i];
        if (!d.text) d.text = pool[(Math.random() * pool.length) | 0].toUpperCase();
        const row = Math.floor(d.y);
        if (row >= 0) {
          g.fillStyle = '#d8fff4'; g.fillText(d.text[row % d.text.length] || ' ', i * SIZE + 2, row * SIZE);
          g.fillStyle = '#14c8a0'; g.fillText(d.text[(row - 1 + d.text.length) % d.text.length] || ' ', i * SIZE + 2, (row - 1) * SIZE);
        }
        d.y += d.speed;
        if (d.y * SIZE > c.height + 40) { d.y = Math.random() * -30; d.text = ''; d.speed = 0.4 + Math.random() * 0.7; }
      }
      tex.needsUpdate = true; for (const x of extra) x.needsUpdate = true;
    },
  };
})();

// ---------------------------------------------------------------- skyline: one instanced batch with shader windows
const skyline = (() => {
  const CAP = 7000;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: timeUniform, uWork: workUniform, ...fogUniforms() },
    vertexShader: `attribute float aWork; uniform float uWork; varying float vDim; varying vec3 vL; varying vec3 vS; varying vec3 vC; varying vec3 vN; varying vec2 vSeed; varying float vDepth;
      void main() {
        float squash = mix(1.0, 0.4, uWork * aWork); vDim = mix(1.0, 0.38, uWork);
        vS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz) * squash, length(instanceMatrix[2].xyz));
        vL = position; vN = normal; vSeed = instanceMatrix[3].xz;
        #ifdef USE_INSTANCING_COLOR
          vC = instanceColor;
        #else
          vC = vec3(0.1, 0.6, 0.8);
        #endif
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position.x, position.y * squash, position.z, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying float vDim; varying vec3 vL; varying vec3 vS; varying vec3 vC; varying vec3 vN; varying vec2 vSeed; varying float vDepth; ${GLSL_FOG}
      void main() {
        vec3 c;
        if (abs(vN.y) > 0.5) {
          float e = max(abs(vL.x), abs(vL.z));
          c = vC * 0.05 + vC * smoothstep(0.455, 0.5, e) * 0.8;
        } else {
          bool xf = abs(vN.x) > 0.5;
          float u = xf ? vL.z * vS.z : vL.x * vS.x, v = vL.y * vS.y;
          vec2 cell = vec2(1.5, 2.0), uv = vec2(u, v) / cell, id = floor(uv), f = fract(uv);
          float lit = step(0.52, hash21(id + vSeed * 0.37 + (xf ? 17.0 : 0.0)));
          float m = step(0.2, f.x) * step(f.x, 0.8) * step(0.3, f.y) * step(f.y, 0.72);
          m = mix(m, 0.3, clamp(fwidth(uv.x) * 1.6, 0.0, 1.0));
          c = vC * 0.03 + vC * lit * m * (0.55 + 0.45 * hash21(id * 1.7 + vSeed));
          float edge = smoothstep(0.47, 0.5, abs(xf ? vL.z : vL.x)) + smoothstep(vS.y - 0.4, vS.y, v);
          c += vC * edge * 0.55;
        }
        gl_FragColor = vec4(applyFog(c * vDim, vDepth), 1.0);
      }`,
  });
  const geo = UNIT_BOX.clone(), workAttr = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
  geo.setAttribute('aWork', workAttr);
  const mesh = new THREE.InstancedMesh(geo, mat, CAP);
  mesh.frustumCulled = false; scene.add(mesh);
  const fixed = [];   // the anonymous city beyond the project neighbourhoods
  const r = rand(4242), palette = ['#0f6f9a', '#0b8fa8', '#1668c0', '#0aa3b5', '#274fb0'];
  for (let i = -44; i <= 60; i++) for (let j = -44; j <= 56; j++) {
    const inCity = i >= -2 && i <= 18 && j >= -2 && j <= 16;
    const d = Math.hypot(i - CI, j - CJ);
    if (d < 22 || d > 46 || r() > 0.5 + d * 0.004) continue;
    const out = Math.hypot(Math.max(-2 - i, i - 18, 0), Math.max(-2 - j, j - 15, 0)), near = Math.min(1, 0.12 + out / 16);
    const tall = r() < 0.08;
    fixed.push({ x: bx(i) + (r() - 0.5) * 3, z: bz(j) + (r() - 0.5) * 3, w: 8 + r() * 5, d: 8 + r() * 5,
      h: tall ? 70 + r() * 90 : 10 + r() * r() * 60, c: col(r() < 0.04 ? '#ff7a2b' : palette[(r() * palette.length) | 0]).multiplyScalar(0.55 + r() * 0.5) });
  }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
  return {
    mesh, all: [],
    rebuild(extra) {
      const all = this.all = fixed.concat(extra);
      const n = Math.min(CAP, all.length);
      for (let k = 0; k < n; k++) {
        const b = all[k];
        q.setFromAxisAngle(Y_AXIS, b.rot || 0); m4.compose(V(b.x, 0, b.z), q, V(b.w, b.h, b.d)); mesh.setMatrixAt(k, m4); mesh.setColorAt(k, b.c); workAttr.array[k] = b.info || b.work ? 1 : 0;
      }
      mesh.count = n; workAttr.needsUpdate = true; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
  };
})();
let skylineDirty = true;
let replay = null, follow = null;

// the spire: the founder's tower at the centre plaza. One red beacon orbits for each blocked card.
const spire = (() => {
  const g = new THREE.Group(); scene.add(g);
  const mat = new THREE.MeshBasicMaterial({ color: '#04121c' });
  const lineMat = new THREE.LineBasicMaterial({ color: '#19e6ff' });
  let y = 0;
  for (const [r, h] of [[6.2, 16], [4.6, 26], [3, 36], [1.2, 40]]) {
    const geo = new THREE.CylinderGeometry(r * 0.82, r, h, 6);
    const m = new THREE.Mesh(geo, mat); m.position.y = y + h / 2; g.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo), lineMat); e.position.copy(m.position); g.add(e);
    y += h;
  }
  const tip = new THREE.Mesh(new THREE.SphereGeometry(1.4, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  tip.position.y = y + 1; g.add(tip);
  // one red beacon per blocked card, floating in orbit around the spire of the city the card belongs to
  const MAXB = 64, beaconGeo = new THREE.SphereGeometry(1.15, 12, 8), beaconMat = new THREE.MeshBasicMaterial({ color: '#ff3a5e', fog: false });
  const beacons = Array.from({ length: MAXB }, () => { const b = new THREE.Mesh(beaconGeo, beaconMat); b.visible = false; b.frustumCulled = false; g.add(b); return b; });
  const perSpire = new Map();
  let text = null, shown = -1;
  return {
    top: y, base: V(0, 0, 0),
    set(n) {
      if (n === shown) return; shown = n;
      if (text) g.remove(text);
      text = label(n ? `${n} BLOCKED` : 'ALL CLEAR', n ? '#ff5c7a' : '#3dff8b', 2.0, 0, true);
      text.position.y = y + 12; g.add(text);
    },
    step(t) {
      let k = 0; perSpire.clear();
      for (const tw of towers.values()) {
        if (k >= MAXB) break;
        if (tw.card.status !== 'blocked' || !tw.g.visible) continue;
        const i = perSpire.get(tw.d) || 0; perSpire.set(tw.d, i + 1);
        // three stacked rings per spire, alternating direction; the central spire is taller, so its rings sit wider and lower
        const o = tw.d.spireTop, core = !o, ring = i % 3, dir = ring % 2 ? -1 : 1;
        const a = dir * t * (0.45 + ring * 0.12) + Math.floor(i / 3) * 2.39996 + ring * 0.9;
        const r = (core ? 9 : 6) + ring * (core ? 2.6 : 1.8), cy = (core ? y - 16 : o.y - 5) - ring * (core ? 9 : 5);
        const b = beacons[k++];
        b.visible = true; b.position.set((o ? o.x : 0) + Math.cos(a) * r, cy + Math.sin(t * 1.6 + tw.seed) * 0.9, (o ? o.z : 0) + Math.sin(a) * r);
      }
      for (let i = k; i < MAXB; i++) beacons[i].visible = false;
      tip.scale.setScalar(1 + Math.sin(t * 3) * 0.25);
    },
  };
})();

// ---------------------------------------------------------------- neighbourhoods and data-panel towers
const districts = new Map();     // slug -> neighbourhood
const towers = new Map();        // "slug:cardId" -> tower
const pickables = [];
const fx = [];                   // transient effects: { step(dt) -> alive }
let agentNames = new Map();

let cellsUsed = 0;
// a ragged blob of n blocks grown outward from the middle of the area grid
function growCells(n, seed) {
  const r = rand(seed), has = new Set([GH + ',' + GH]), cells = [[GH, GH]];
  while (cells.length < n) {
    const cand = new Map();
    for (const [a, b] of cells) for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = a + da, z = b + db, k = x + ',' + z;
      if (x < 1 || z < 1 || x > G - 2 || z > G - 2 || has.has(k)) continue;
      cand.set(k, (cand.get(k) || 0) + 1);
    }
    let best = null, bs = -1;
    for (const [k, nb] of cand) {
      const [x, z] = k.split(',').map(Number), sc = nb * 1.1 - Math.hypot(x - GH, z - GH) * 0.55 + r() * 1.9;
      if (sc > bs) { bs = sc; best = [x, z]; }
    }
    if (!best) break;
    has.add(best[0] + ',' + best[1]); cells.push(best);
  }
  return cells;
}
const REPO_ANGLES = [180, 132, 228, 88, 272, 156, 204];     // degrees clockwise from south; the biggest repository goes north
function makeDistrict(board, index) {
  const isCore = board.slug === 'default', files = trees[board.slug]?.files || 0, seed = hash(board.slug);
  const n = isCore ? 13 : files ? Math.max(4, Math.min(27, Math.round(4.2 * Math.log2(files / 60)))) : 9;
  const cells = growCells(n, seed), rs = rand(seed + 3);
  let x = 0, z = 0, rot = 0.12;
  if (!isCore) {
    const rank = Object.keys(trees).sort((p, q) => trees[q].files - trees[p].files).indexOf(board.slug);
    const ang = REPO_ANGLES[(rank >= 0 ? rank : cellsUsed + 3) % REPO_ANGLES.length] * Math.PI / 180 + (rs() - 0.5) * 0.14;
    const dist = 128 + Math.sqrt(n) * P * 0.62 + rs() * 46;
    x = Math.sin(ang) * dist; z = Math.cos(ang) * dist; rot = (rs() - 0.5) * 1.3; cellsUsed++;
  }
  const area = makeArea(board.slug, x, z, rot, cells), g = area.group;
  const color = board.color || DISTRICT_COLORS[board.slug] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];
  const subY = isCore ? 50 : 58;       // repositories leave room under their title for a blocked count above the spire
  const name = label(board.name.toUpperCase(), color, 2.6, 0, true); name.position.set(0, subY + 10, 0); g.add(name);
  const sub = label('', color, 1.1, 0, true); sub.position.set(0, subY, 0); g.add(sub);
  // building lots: four per block. Folders of the repository (or finished work) stand here.
  const lots = [], blocks = [], kerbsOf = (cx, cz) => {
    const out = [];
    for (const k of [0, -4.6, 4.6]) for (const [kx, kz, side] of [[cx + k, cz + 7.7, 'S'], [cx + 7.7, cz + k, 'E'], [cx + k, cz - 7.7, 'N'], [cx - 7.7, cz + k, 'W']])
      out.push({ x: kx, z: kz, side, d: Math.hypot(kx, kz), card: null });
    return out;
  };
  const sorted = [...cells].sort((p, q) => p[1] - q[1] || (p[1] % 2 ? q[0] - p[0] : p[0] - q[0]));   // a snake over the blob
  for (const [ca, cb] of sorted) {
    const a = ca - 3, b = cb - 3, blk = [], cx = area.cx(ca), cz = area.cx(cb), kerbs = kerbsOf(cx, cz);
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(13.6, 13.6), new THREE.MeshBasicMaterial({
      color: col(color).multiplyScalar(0.1), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    plate.rotation.x = -Math.PI / 2; plate.position.set(cx, 0.05, cz); g.add(plate);
    if (!(isCore && ca === GH && cb === GH)) for (const sx of [-3.5, 3.5]) for (const sz of [-3.5, 3.5]) {   // Core's middle block is the spire's plaza
      const lot = { x: cx + sx, z: cz + sz, d: Math.hypot(cx + sx, cz + sz) + ((a * 7 + b * 3) % 5) * 0.01, hist: false, tree: null };
      lots.push(lot); blk.push(lot);
    }
    blocks.push({ a, b, lots: blk, kerbs });
  }
  lots.sort((p, q) => p.d - q.d);
  // edge slots: tickets with no branch yet stand on the far kerb of the streets that bound the city
  const slots = [], edgeCells = [];
  for (let ca = 0; ca < G; ca++) for (let cb = 0; cb < G; cb++) {
    if (area.has(ca, cb)) continue;
    const want = { W: area.has(ca - 1, cb), E: area.has(ca + 1, cb), N: area.has(ca, cb - 1), S: area.has(ca, cb + 1) };
    if (!want.W && !want.E && !want.N && !want.S) continue;
    edgeCells.push({ cx: area.cx(ca), cz: area.cx(cb), want, sides: want.W + want.E + want.N + want.S });
    for (const k of kerbsOf(area.cx(ca), area.cx(cb))) if (want[k.side]) slots.push(k);
  }
  // the review gate: a yard on the outer edge of the city where built work waits for review or for the merge
  const GATE_COLOR = '#ffb84d', gateSlots = [], gate = { sub: null, text: '', g: new THREE.Group() };
  {
    const clean = edgeCells.filter(c => c.sides === 1), pool = clean.length ? clean : edgeCells;
    const score = c => isCore ? c.cz + c.cx * 0.01 : area.world(c.cx, c.cz).length();     // a repository's gate faces away from the centre, clear of the trunk roads
    const cell = pool.sort((p, q) => score(q) - score(p))[0];
    if (cell) {
      for (let i = slots.length - 1; i >= 0; i--) if (Math.abs(slots[i].x - cell.cx) < 9 && Math.abs(slots[i].z - cell.cz) < 9) slots.splice(i, 1);
      for (const sz of [-4.3, 0, 4.3]) for (const sx of [-4.3, 0, 4.3]) gateSlots.push({ x: cell.cx + sx, z: cell.cz + sz, d: 0, card: null });
      const gg = gate.g; gg.position.set(cell.cx, 0, cell.cz); g.add(gg);
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(13.6, 13.6), new THREE.MeshBasicMaterial({ color: col(GATE_COLOR).multiplyScalar(0.16), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      plate.rotation.x = -Math.PI / 2; plate.position.y = 0.06; gg.add(plate);
      const rim = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(13.6, 13.6)), new THREE.LineBasicMaterial({ color: GATE_COLOR })); rim.rotation.x = -Math.PI / 2; rim.position.y = 0.1; gg.add(rim);
      // the arch stands over the street between the yard and the city
      const dx = cell.want.W ? -1 : cell.want.E ? 1 : 0, dz = dx ? 0 : cell.want.N ? -1 : 1, arch = new THREE.Group();
      for (const k of [-5.2, 5.2]) { const py = wire(new THREE.BoxGeometry(1.1, 13, 1.1), GATE_COLOR, 0.12); py.position.set(dz * k, 6.5, dx * k); arch.add(py); }
      const beam = wire(new THREE.BoxGeometry(dz ? 11.5 : 1.1, 1.4, dx ? 11.5 : 1.1), GATE_COLOR, 0.2); beam.position.y = 13.4; arch.add(beam);
      arch.position.set(dx * 10, 0, dz * 10); gg.add(arch);
      const title = label('REVIEW GATE', GATE_COLOR, 1.0, 420, true); title.position.y = 22; gg.add(title);
    }
  }
  slots.sort((p, q) => p.d - q.d);
  const treeGroup = new THREE.Group(); g.add(treeGroup);
  let spireTop = null;
  if (!isCore) {   // each repository has its own slim spire; the red threads to its blocked cards start here
    const sp = wire(new THREE.CylinderGeometry(0.2, 1.7, 46, 6), color, 0.08); sp.position.y = 23; g.add(sp);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.85, 10, 8), new THREE.MeshBasicMaterial({ color: '#ff3a5e', fog: false })); tip.position.y = 46.8; g.add(tip);
    spireTop = area.world(0, 0, 46.8);
  }
  const d = { spireTop, nameLabel: name, slug: board.slug, name: board.name, color, group: g, area, slots, lots, blocks, treeGroup, tree: null, sub, subText: '', subY, blockedN: -1, blockedLabel: null,
    isCore, gateSlots, gate, folderSlots: new Map(), coreSlots: blocks.flatMap(b => b.kerbs).sort((p, q) => p.d - q.d) };
  districts.set(board.slug, d);
  if (trees[board.slug]) applyTree(d, trees[board.slug]);
  return d;
}
function connectAreas() {
  const core = districts.get('default')?.area, pairs = [];
  const repos = [...districts.values()].filter(d => !d.isCore).map(d => d.area).sort((p, q) => Math.atan2(p.pos.x, p.pos.z) - Math.atan2(q.pos.x, q.pos.z));
  for (const r of repos) if (core) pairs.push([core, r]);
  for (let i = 0; i + 1 < repos.length; i++) pairs.push([repos[i], repos[i + 1]]);
  const io = areas.find(a => a.id === 'io'), eng = areas.find(a => a.id === 'eng'), up = areas.find(a => a.id === 'up');
  pairs.push([core || repos[0], io], [io, eng], [io, up]);
  if (repos.length) pairs.push([eng, repos[0]], [up, repos[repos.length - 1]]);
  rebuildTrunks(pairs); rebuildRail();
  outskirts = null; skylineDirty = true;
}

// ---------------------------------------------------------------- repository trees: folders become the buildings
let trees = {};
function applyTree(d, tree) {
  d.tree = tree; d.treeGroup.clear(); d.folderSlots.clear();
  for (const l of d.lots) { l.tree = null; l.hist = false; }
  // top-level folders share the 25 blocks in proportion to (the square root of) their size, walking the grid as a snake
  let dirs = tree.dirs.slice(0, 12);
  const w = dirs.map(x => Math.sqrt(x.files)), sum = w.reduce((p, q) => p + q, 0);
  const NBK = d.blocks.length;
  let n = w.map(x => Math.max(1, Math.round(NBK * x / sum)));
  for (let guard = 0; guard < 400 && n.reduce((p, q) => p + q, 0) !== NBK; guard++) {
    const over = n.reduce((p, q) => p + q, 0) > NBK;
    let pick = -1;
    n.forEach((v, i) => { if (over ? v > 1 && (pick < 0 || v > n[pick]) : (pick < 0 || w[i] / v > w[pick] / n[pick])) pick = i; });
    if (pick < 0) { n.pop(); dirs = dirs.slice(0, n.length); continue; }
    n[pick] += over ? -1 : 1;
  }
  const snake = d.blocks;
  let at = 0;
  dirs.forEach((dir, di) => {
    const mine = snake.slice(at, at + n[di]); at += n[di];
    const tint = col(d.color).offsetHSL(((di % 3) - 1) * 0.012, 0, ((di % 4) - 1.5) * 0.04).multiplyScalar(0.3 + 0.22 * ((di * 2) % 3) / 2);
    const lots = mine.flatMap(b => b.lots);
    d.folderSlots.set(dir.name, mine.flatMap(b => b.kerbs));
    // each sub-folder gets lots in proportion to its size; a folder too big for one lot becomes a cluster
    const kids = dir.kids.slice(0, lots.length), kw = kids.map(k => Math.sqrt(k.files)), ks = kw.reduce((p, q) => p + q, 0) || 1;
    let li = 0, top = 0;
    kids.forEach((kid, ki) => {
      const left = kids.length - ki - 1;
      const take = Math.max(1, Math.min(lots.length - li - left, Math.round(lots.length * kw[ki] / ks)));
      for (let j = 0; j < take && li < lots.length; j++, li++) {
        const h = Math.min(64, 3 + 7.5 * Math.log2(1 + kid.files / take));
        lots[li].tree = { h, c: tint, dir: dir.name, name: kid.name, files: kid.files };
        top = Math.max(top, h);
      }
    });
    for (const b of mine) {
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(13.6, 13.6), new THREE.MeshBasicMaterial({
        color: tint, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
      plate.rotation.x = -Math.PI / 2; plate.position.set((b.a - 2) * P, 0.1, (b.b - 2) * P); d.treeGroup.add(plate);
    }
    const cx = mine.reduce((p, b) => p + (b.a - 2) * P, 0) / mine.length, cz = mine.reduce((p, b) => p + (b.b - 2) * P, 0) / mine.length;
    const tag = label(dir.name.toUpperCase() + '/', d.color, 0.75, 190); tag.position.set(cx, top + 5, cz); d.treeGroup.add(tag);
  });
  skylineDirty = true;
  for (const t of towers.values()) if (t.d === d) placeTower(t);
  rebuildBridges();
}
async function loadTrees() {
  try {
    const t = await api.trees();
    if (t.error) return;
    trees = t;
    for (const d of districts.values()) if (trees[d.slug]) applyTree(d, trees[d.slug]);
  } catch {}
}

function setHistory(d, want) {
  // a board with no repository shows finished work instead: how built-up it is, filled from the edge inward
  if (d.tree) return;
  let have = 0;
  for (let i = d.lots.length - 1; i >= 0; i--) {
    const s = d.lots[i], on = have < want; if (on) have++;
    if (s.hist !== on) { s.hist = on; skylineDirty = true; }
  }
}
// light rail: a beam of light arches over every trunk road and a tram glides along it
const railGroup = new THREE.Group(); scene.add(railGroup);
const trams = [];
const BEAM_MAT = new THREE.MeshBasicMaterial({ color: '#e6fbff' });
const BEAM_GLOW = new THREE.MeshBasicMaterial({ color: '#19c8ff', transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false });
const PYLON_MAT = new THREE.LineBasicMaterial({ color: '#2aa8d8', transparent: true, opacity: 0.55 });
// a smooth path as a dense polyline, safe to sample at and just past its ends
class PolyCurve extends THREE.Curve {
  constructor(pts) { super(); this.pts = pts; }
  getPoint(t, target = new THREE.Vector3()) {
    const f = Math.min(1, Math.max(0, t || 0)) * (this.pts.length - 1), i = Math.min(this.pts.length - 2, Math.floor(f));
    return target.lerpVectors(this.pts[i], this.pts[i + 1], f - i);
  }
}
function makeTram(color) {
  const g = new THREE.Group();
  const body = wire(new THREE.CapsuleGeometry(1.0, 6, 3, 10), color, 0.07, 25); body.rotation.z = Math.PI / 2; body.position.y = 1.25; g.add(body);
  const band = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.22, 2.06), new THREE.MeshBasicMaterial({ color: '#f2fdff' })); band.position.y = 1.35; g.add(band);
  const skid = new THREE.Mesh(new THREE.BoxGeometry(5, 0.12, 0.5), new THREE.MeshBasicMaterial({ color })); skid.position.y = 0.2; g.add(skid);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW_TEX, color, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow.scale.set(11, 11, 1); glow.position.y = 1.2; g.add(glow);
  return g;
}
// One loop of elevated track rings the city: over the trunk roads between the outer cities and neighbourhoods, and above
// the streets through each of them. A few trains run it in the same direction, each to its own timetable, and hold
// their distance, so none ever reverses or passes another.
let railPath = null, railStops = [];
const RAIL_TOP = 20, TRAMS = 3, TRAM_GAP = 30;
function rebuildRail() {
  railGroup.clear(); trams.length = 0; railPath = null; railStops = [];
  // One ring round the outside: every area except Core, taken in order of bearing from the middle of them, so the
  // track goes once around the city and never crosses itself. It does not follow the roads; it spans between areas.
  const core = districts.get('default')?.area;
  const ring = [...new Set([...trunks.values()].flatMap(t => [t.a, t.b]))].filter(a => a && a !== core);
  if (ring.length < 3) return;
  const mid = ring.reduce((m, a) => m.add(a.pos), V(0, 0, 0)).multiplyScalar(1 / ring.length);
  ring.sort((p, q) => Math.atan2(p.pos.x - mid.x, p.pos.z - mid.z) - Math.atan2(q.pos.x - mid.x, q.pos.z - mid.z));
  let pts = [];
  const legs = [], posts = [], stopAt = [], push = v => { if (!pts.length || pts[pts.length - 1].distanceToSquared(v) > 1) pts.push(v); };
  const gate = (a, toward) => { const l = a.local(toward.pos); return a.nearestNode(l.x, l.z); };
  ring.forEach((a, k) => {
    const prev = ring[(k + ring.length - 1) % ring.length], next = ring[(k + 1) % ring.length];
    // through this area along its streets, from the side facing the last area to the side facing the next
    const gIn = gate(a, prev), gOut = gate(a, next);
    const way = (gIn === gOut ? [gIn] : a.nodePath(gIn, gOut)).map(nd => a.world(...a.nodeLocal(nd), RAIL_TOP));
    for (const p of way) { push(p); posts.push(p); }
    stopAt.push(way[Math.floor(way.length / 2)]);
    // then a straight span to the next area, sagging a little in the middle, on A-frames
    const p0 = way[way.length - 1], p1 = next.world(...next.nodeLocal(gate(next, a)), RAIL_TOP), n = Math.max(6, Math.round(p0.distanceTo(p1) / 6));
    const tan = p1.clone().sub(p0).setY(0).normalize(), nx = -tan.z * 4.6, nz = tan.x * 4.6;
    for (let i = 1; i < n; i++) {
      const v = p0.clone().lerp(p1, i / n); v.y = RAIL_TOP - 7 * Math.pow(Math.sin(Math.PI * i / n), 0.6); push(v);
      if (i > 1 && i < n - 1 && i % 5 === 0) legs.push(V(v.x + nx, 0, v.z + nz), v, V(v.x - nx, 0, v.z - nz), v);
    }
  });
  if (pts.length > 1 && pts[0].distanceToSquared(pts[pts.length - 1]) < 1) pts.pop();
  if (pts.length < 8 || pts.some(p => !isFinite(p.x + p.y + p.z))) return;
  // street corners are right angles: cut every corner twice so the beam sweeps round them instead of pivoting
  for (let pass = 0; pass < 2; pass++) pts = pts.flatMap((a, i) => { const b = pts[(i + 1) % pts.length]; return [a.clone().lerp(b, 0.25), a.clone().lerp(b, 0.75)]; });
  const dense = new THREE.CatmullRomCurve3(pts, true, 'centripetal').getPoints(pts.length * 2);
  railPath = makePath(dense);
  for (const p of posts) {                       // a post under the beam where it passes each street corner
    let best = dense[0], bd = 1e9; for (const q of dense) { const dd = (q.x - p.x) ** 2 + (q.z - p.z) ** 2; if (dd < bd) { bd = dd; best = q; } }
    legs.push(V(best.x, 0, best.z), best);
  }
  const curve = new PolyCurve(dense);
  railGroup.add(new THREE.Mesh(new THREE.TubeGeometry(curve, dense.length, 0.17, 5), BEAM_MAT));
  railGroup.add(new THREE.Mesh(new THREE.TubeGeometry(curve, dense.length, 0.75, 6), BEAM_GLOW));
  railGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(legs), PYLON_MAT));
  // a station in each city on the loop: a lit halo around the beam
  for (const p of stopAt) {
    let bi = 0, bd = 1e9; railPath.pts.forEach((q, i) => { const dd = q.distanceToSquared(p); if (dd < bd) { bd = dd; bi = i; } });
    railStops.push(railPath.cum[bi]);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.14, 5, 28), new THREE.MeshBasicMaterial({ color: '#ffb84d' })); halo.rotation.x = Math.PI / 2; halo.position.copy(railPath.pts[bi]); railGroup.add(halo);
  }
  railStops.sort((p, q) => p - q);
  for (let i = 0; i < TRAMS; i++) {
    const g = makeTram(i === 1 ? '#ff8a2b' : '#35d8ff'); railGroup.add(g);
    const sAt = railPath.len * i / TRAMS + 12;
    trams.push({ g, s: sAt, v: 0, cruise: 15 + i * 3.5, wait: 0, dwell: 4 + i * 1.5, next: Math.max(0, railStops.findIndex(x => x > sAt)) });
  }
}
const _tan = new THREE.Vector3(), X_AXIS = new THREE.Vector3(1, 0, 0);
let tramT = 0;
function stepTrams(t) {
  const dt = Math.min(0.1, Math.max(0, t - tramT)); tramT = t;
  if (!railPath) return;
  const L = railPath.len;
  trams.forEach((tr, i) => {
    const ahead = trams[(i + 1) % trams.length], gap = trams.length > 1 ? (ahead.s - tr.s + L) % L : L;
    const toStop = railStops.length ? (railStops[tr.next] - tr.s + L) % L : 1e9;
    if (tr.wait > 0) tr.wait -= dt;
    // cruise, ease off behind the train ahead, brake into the station
    const want = tr.wait > 0 ? 0 : Math.min(tr.cruise * Math.min(1, Math.max(0, (gap - TRAM_GAP) / 50)), 3 + toStop * 0.9);
    tr.v += (want - tr.v) * Math.min(1, dt * 1.6);
    let ds = Math.min(tr.v * dt, Math.max(0, gap - TRAM_GAP * 0.6));      // whatever the timetable says, never closer than this
    if (railStops.length && tr.wait <= 0 && toStop <= ds + 0.05) { ds = toStop; tr.wait = tr.dwell; tr.v = 0; tr.next = (tr.next + 1) % railStops.length; }
    tr.s = (tr.s + ds) % L;
    pathAt(railPath, tr.s, tr.g.position, _tan);
    if (_tan.lengthSq() > 1e-8) tr.g.quaternion.setFromUnitVectors(X_AXIS, _tan.normalize());
  });
}

// landmark buildings on the open board: dark masses traced by strips of light
const landmarkGroup = new THREE.Group(); scene.add(landmarkGroup);
const LANDMARKS = (() => {
  const at = (o, x, y, z) => { o.position.set(x, y, z); return o; };
  const lit = (geo, color = '#eafcff') => new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color }));
  const ring = (rad, y, color, tube = 0.14) => { const m = lit(new THREE.TorusGeometry(rad, tube, 5, 48), color); m.rotation.x = Math.PI / 2; m.position.y = y; return m; };
  const v2 = pts => pts.map(([x, y]) => new THREE.Vector2(x, y));
  return [
    (c, r) => {            // stepped spire
      const h = 62 + r() * 50, g = new THREE.Group();
      g.add(wire(new THREE.LatheGeometry(v2([[8, 0], [8, h * .07], [5, h * .11], [5, h * .3], [3.4, h * .36], [3.4, h * .62], [1.9, h * .7], [1.9, h * .9], [0.15, h]]), 6), c, 0.05, 20));
      g.add(ring(5.6, h * .11, c), ring(3.9, h * .36, c), ring(2.3, h * .7, '#eafcff'));
      for (const a of [0, 1, 2]) { const fin = wire(new THREE.BoxGeometry(9, h * .09, 1.2), c, 0.06); fin.rotation.y = a * Math.PI / 3; fin.position.y = h * .045; g.add(fin); }
      return { g, rad: 11 };
    },
    (c, r) => {            // waisted tower with halo rings
      const h = 36 + r() * 30, pts = [], g = new THREE.Group(), w = k => 3.2 + 9 * Math.pow(Math.abs(k - 0.64), 1.7);
      for (let i = 0; i <= 12; i++) pts.push([w(i / 12), i / 12 * h]);
      g.add(wire(new THREE.LatheGeometry(v2(pts), 12), c, 0.05, 20));
      g.add(ring(w(0.64) + 2.2, h * 0.64, '#eafcff', 0.2), ring(w(1) + 0.3, h, c), ring(w(0) + 0.3, 0.3, c));
      return { g, rad: 9 };
    },
    (c, r) => {            // portal ring
      const R = 11 + r() * 5, g = new THREE.Group();
      g.add(at(wire(new THREE.TorusGeometry(R, 1.5, 6, 40), c, 0.06, 30), 0, R - 1, 0));
      g.add(at(lit(new THREE.TorusGeometry(R - 1.75, 0.16, 5, 64)), 0, R - 1, 0));
      g.add(at(wire(new THREE.BoxGeometry(R * 1.3, 2, 5), c, 0.06), 0, 1, 0));
      return { g, rad: R + 3 };
    },
    (c, r) => {            // chamfered slab with light bands
      const h = 30 + r() * 40, w = 5 + r() * 2, d = 3, k = 1.3, sh = new THREE.Shape(), g = new THREE.Group();
      sh.moveTo(-w + k, -d); sh.lineTo(w - k, -d); sh.lineTo(w, -d + k); sh.lineTo(w, d - k); sh.lineTo(w - k, d); sh.lineTo(-w + k, d); sh.lineTo(-w, d - k); sh.lineTo(-w, -d + k); sh.closePath();
      const geo = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false }); geo.rotateX(-Math.PI / 2);
      g.add(wire(geo, c, 0.05, 20));
      g.add(at(lit(new THREE.BoxGeometry(0.5, h * 0.72, 0.2)), w * 0.35, h * 0.56, d + 0.05), at(lit(new THREE.BoxGeometry(w * 1.2, 0.3, 0.2), c), -w * 0.2, h * 0.2, d + 0.05));
      const wing = wire(new THREE.BoxGeometry(w * 1.1, h * 0.35, d * 1.6), c, 0.05); wing.position.set(-w * 1.25, h * 0.175, 0); g.add(wing);
      return { g, rad: w * 2.2 };
    },
    (c, r) => {            // saucer on a stem
      const h = 26 + r() * 26, g = new THREE.Group();
      g.add(at(wire(new THREE.CylinderGeometry(0.9, 2.2, h, 6), c, 0.06), 0, h / 2, 0));
      g.add(at(wire(new THREE.LatheGeometry(v2([[0.9, 0], [7.5, 1.3], [9, 2], [7.5, 2.8], [2, 4.2], [0.1, 4.4]]), 20), c, 0.05, 24), 0, h - 1, 0));
      g.add(ring(9.1, h + 1, '#eafcff', 0.16));
      return { g, rad: 10 };
    },
    (c, r) => {            // great arch
      const R = 15 + r() * 6, g = new THREE.Group();
      g.add(wire(new THREE.TorusGeometry(R, 1.7, 5, 30, Math.PI), c, 0.06, 30));
      g.add(lit(new THREE.TorusGeometry(R + 1.75, 0.15, 4, 48, Math.PI)));
      g.add(at(wire(new THREE.CylinderGeometry(2.6, 3.2, 7, 8), c, 0.06), 0, 3.5, 0), ring(3.4, 7.2, c));
      return { g, rad: R + 3 };
    },
  ];
})();

// the outskirts: roadside strips along every trunk route and small hamlets on the open board between the cities
let outskirts = null;
function buildOutskirts() {
  const out = [], r = rand(90210), grid = new Map(), key = (x, z) => Math.round(x / 10) + ',' + Math.round(z / 10);
  const palette = ['#1668c0', '#0b8fa8', '#2f8dff', '#274fb0', '#0aa3b5'];
  const inArea = v => areas.some(ar => {
    const l = ar.local(v), a = Math.floor(l.x / P + G / 2), b = Math.floor(l.z / P + G / 2);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (ar.has(a + i, b + j)) return true;
    return false;
  });
  const roadPts = [...trunks.values()].flatMap(t => t.curve);
  const nearRoad = (v, lim) => roadPts.some(p => (p.x - v.x) ** 2 + (p.z - v.z) ** 2 < lim * lim);
  // landmarks first, spaced well apart and clear of the roads
  landmarkGroup.clear(); const marks = power.place(inArea, nearRoad);
  for (let tries = 0; tries < 400 && marks.length < 34; tries++) {
    const ang = r() * Math.PI * 2, rad = 62 + r() * 330, v = V(Math.sin(ang) * rad, 0, Math.cos(ang) * rad);
    const made = LANDMARKS[(r() * LANDMARKS.length) | 0](r() < 0.22 ? '#ff8a2b' : r() < 0.5 ? '#7fe9ff' : '#2fb6ff', r), R = made.rad;
    if ([[0, 0], [R, 0], [-R, 0], [0, R], [0, -R]].some(([dx, dz]) => inArea(V(v.x + dx, 0, v.z + dz))) || nearRoad(v, R + 9) || marks.some(m => m.v.distanceTo(v) < m.R + R + 16)) continue;
    made.g.position.copy(v); made.g.rotation.y = r() * Math.PI; landmarkGroup.add(made.g); marks.push({ v, R });
  }
  const crowded = v => { if (marks.some(m => (m.v.x - v.x) ** 2 + (m.v.z - v.z) ** 2 < (m.R + 5) ** 2)) return true; const gx = Math.round(v.x / 10), gz = Math.round(v.z / 10);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of grid.get((gx + i) + ',' + (gz + j)) || []) if ((o.x - v.x) ** 2 + (o.z - v.z) ** 2 < 64) return true;
    return false; };
  const put = (v, rot, big) => {
    if (Math.hypot(v.x, v.z) > 400 || inArea(v) || nearRoad(v, 7.5) || crowded(v)) return;
    const tall = r() < (big ? 0.18 : 0.07), w = 5 + r() * 3.5, d = 5 + r() * 3.5;
    const b = { rot, work: 1, x: v.x, z: v.z, w, d, h: tall ? 28 + r() * 34 : 6 + r() * r() * 22,
      c: col(r() < 0.05 ? '#ff7a2b' : palette[(r() * palette.length) | 0]).multiplyScalar(0.55 + r() * 0.45) };
    out.push(b); const k = key(v.x, v.z); (grid.get(k) || grid.set(k, []).get(k)).push(b);
  };
  for (const t of trunks.values()) for (let i = 1; i + 1 < t.curve.length; i += 2) {
    const p = t.curve[i], tan = t.curve[i + 1].clone().sub(t.curve[i - 1]).setY(0).normalize(), n = V(-tan.z, 0, tan.x), rot = Math.atan2(-tan.z, tan.x);
    for (const side of [-1, 1]) {
      if (r() < 0.8) put(p.clone().addScaledVector(n, side * (11 + r() * 3)), rot, true);
      if (r() < 0.55) put(p.clone().addScaledVector(n, side * (21 + r() * 4)), rot, false);
      if (r() < 0.3) put(p.clone().addScaledVector(n, side * (31 + r() * 5)), rot, false);
    }
  }
  for (let h = 0; h < 60; h++) {
    const ang = r() * Math.PI * 2, rad = 70 + r() * 300, c = V(Math.sin(ang) * rad, 0, Math.cos(ang) * rad), rot = r() * Math.PI, n = 8 + ((r() * 16) | 0);
    const ux = V(Math.cos(rot), 0, -Math.sin(rot)), uz = V(Math.sin(rot), 0, Math.cos(rot));
    for (let k = 0; k < n; k++) put(c.clone().addScaledVector(ux, (((r() * 7) | 0) - 3) * 9.5).addScaledVector(uz, (((r() * 5) | 0) - 2) * 9.5), rot, k === 0);
  }
  return out;
}
function historyInstances() {
  const out = (outskirts ||= buildOutskirts()).slice();
  for (const d of districts.values()) d.lots.forEach((s, i) => {
    const wp = d.area.world(s.x, s.z), x = wp.x, z = wp.z, rot = d.area.rot, r = rand(hash(d.slug) + i * 97);
    if (s.tree) out.push({ rot, x, z, w: 4.8 + r() * 1.2, d: 4.8 + r() * 1.2, h: s.tree.h, c: s.tree.c,
      info: { board: d.name, repo: d.tree.repo, ...s.tree } });
    else if (s.hist) out.push({ rot, work: 1, x, z, w: 4.6 + r() * 1.4, d: 4.6 + r() * 1.4, h: 5 + r() * r() * 30, c: col(d.color).multiplyScalar(0.34 + r() * 0.2) });
  });
  return out;
}

function wrap(text, n, maxLines) {
  const out = []; let line = '';
  for (const w of String(text).split(/\s+/)) {
    if ((line + ' ' + w).trim().length > n) { if (line) out.push(line); line = w.slice(0, n); } else line = (line + ' ' + w).trim();
    if (out.length >= maxLines) break;
  }
  if (line && out.length < maxLines) out.push(line);
  return out;
}
function drawPanel(t) {
  const c = t.canvas, g = c.getContext('2d'), W = c.width, H = c.height, st = STATUS[t.card.status] || STATUS.todo;
  const title = t.card.title || '';
  const id = (title.match(/^[A-Z]+-\d+/) || title.match(/^PR review/) || [t.card.id])[0];
  const rest = title.replace(/^[A-Z]+-\d+:?\s*/, '');
  g.fillStyle = '#04070b'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 4; g.strokeRect(5, 5, W - 10, H - 10);
  g.fillStyle = '#fff'; g.textBaseline = 'top';
  g.fillRect(5, 5, W - 10, 54); g.fillStyle = '#04070b';
  g.font = '800 34px ui-monospace, Menlo, monospace'; g.fillText(st.label.toUpperCase().slice(0, 11), 14, 14);
  g.fillStyle = '#fff'; g.font = '700 30px ui-monospace, Menlo, monospace'; g.fillText(id.slice(0, 13), 14, 72);
  g.font = '600 21px ui-monospace, Menlo, monospace';
  let y = 114;
  for (const line of wrap(rest, 18, 7)) { g.fillText(line, 14, y); y += 26; }
  y += 8; g.fillRect(14, y, W - 28, 2); y += 12;
  g.font = '700 22px ui-monospace, Menlo, monospace';
  g.fillText('> ' + (agentNames.get(t.card.assignee) || t.card.assignee || 'UNASSIGNED').toUpperCase().slice(0, 15), 14, y); y += 34;
  g.font = '500 15px ui-monospace, Menlo, monospace'; g.fillStyle = 'rgba(255,255,255,.34)';
  const r = rand(t.seed + 11), words = ['STATUS', 'REPORT', 'CONFIRM', 'QUEUE', 'SYNC', 'TRACE', 'ROUTE', 'ACK', 'NODE'];
  for (; y < H - 22; y += 19) {
    const line = r() < 0.4 ? words[(r() * words.length) | 0] + ' ' + ((r() * 0xffff) | 0).toString(16).toUpperCase()
      : Array.from({ length: 4 }, () => ((r() * 0xffff) | 0).toString(16).padStart(4, '0')).join(' ');
    g.fillText(line, 14, y);
  }
  t.tex.needsUpdate = true;
  t.panelKey = t.card.status + '|' + title + '|' + t.card.assignee;
}

const TOP_MAT = new THREE.MeshBasicMaterial({ color: '#03070b' });
// a tower crane of light stands over every ticket that is being worked on
const CRANE_H = 41, CRANE_MAT = new THREE.LineBasicMaterial({ color: '#19b8ff', transparent: true, opacity: 0.95 });
const CRANE_GEO = (() => {
  const mast = [], jib = [], w = 1.5, push = (arr, a, b) => arr.push(V(...a), V(...b));
  for (const [x, z] of [[-w, -w], [w, -w], [w, w], [-w, w]]) push(mast, [x, 0, z], [x, CRANE_H, z]);
  for (let y = 0, k = 0; y + 4 <= CRANE_H + 0.01; y += 4.1, k++) {
    const c = [[-w, -w], [w, -w], [w, w], [-w, w]];
    for (let i = 0; i < 4; i++) {
      const p = c[i], q = c[(i + 1) % 4];
      push(mast, [p[0], y + 4.1, p[1]], [q[0], y + 4.1, q[1]]);
      k % 2 ? push(mast, [p[0], y, p[1]], [q[0], y + 4.1, q[1]]) : push(mast, [q[0], y, q[1]], [p[0], y + 4.1, p[1]]);
    }
  }
  const L = 20, B = -8, top = 5;
  for (const z of [-0.8, 0.8]) push(jib, [B, 0, z], [L, 0, z]);
  push(jib, [B, 1.8, 0], [L - 2, 1.8, 0]); push(jib, [L - 2, 1.8, 0], [L, 0, 0]);
  for (let x = B; x < L - 2; x += 2) for (const z of [-0.8, 0.8]) { push(jib, [x, 0, z], [x + 1, 1.8, 0]); push(jib, [x + 1, 1.8, 0], [x + 2, 0, z]); }
  for (const z of [-0.8, 0.8]) { push(jib, [0, 0, z], [0, top, 0]); }
  push(jib, [0, top, 0], [L - 4, 1.8, 0]); push(jib, [0, top, 0], [B, 1.8, 0]);
  for (const [a, b] of [[[B, 0, -1.2], [B + 3, 0, -1.2]], [[B, 0, 1.2], [B + 3, 0, 1.2]], [[B, -1.6, -1.2], [B + 3, -1.6, -1.2]], [[B, -1.6, 1.2], [B + 3, -1.6, 1.2]],
    [[B, 0, -1.2], [B, -1.6, -1.2]], [[B + 3, 0, -1.2], [B + 3, -1.6, -1.2]], [[B, 0, 1.2], [B, -1.6, 1.2]], [[B + 3, 0, 1.2], [B + 3, -1.6, 1.2]],
    [[B, 0, -1.2], [B, 0, 1.2]], [[B + 3, -1.6, -1.2], [B + 3, -1.6, 1.2]]]) push(jib, a, b);
  return { mast: new THREE.BufferGeometry().setFromPoints(mast), jib: new THREE.BufferGeometry().setFromPoints(jib),
    cable: new THREE.BufferGeometry().setFromPoints([V(0, 0, 0), V(0, -1, 0)]), L };
})();
function makeCrane(seed) {
  const g = new THREE.Group();
  g.add(new THREE.LineSegments(CRANE_GEO.mast, CRANE_MAT));
  const arm = new THREE.Group(); arm.position.y = CRANE_H; g.add(arm);
  arm.add(new THREE.LineSegments(CRANE_GEO.jib, CRANE_MAT));
  const trolley = new THREE.Group(); arm.add(trolley);
  const cable = new THREE.Line(CRANE_GEO.cable, CRANE_MAT); trolley.add(cable);
  const load = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1, 1.6), new THREE.MeshBasicMaterial({ color: '#ffffff' })); trolley.add(load);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.7, 8, 6), new THREE.MeshBasicMaterial({ color: '#ff2b2b' })); lamp.position.y = CRANE_H + 6; g.add(lamp);
  return { g, step(t, stackH) {
    arm.rotation.y = seed + t * 0.22 + Math.sin(t * 0.13 + seed) * 0.8;
    trolley.position.x = 8 + (Math.sin(t * 0.31 + seed) * 0.5 + 0.5) * (CRANE_GEO.L - 10);
    const drop = 6 + (Math.sin(t * 0.47 + seed * 2) * 0.5 + 0.5) * Math.max(2, CRANE_H - stackH - 9);
    cable.scale.y = drop; load.position.y = -drop;
    lamp.visible = Math.sin(t * 4 + seed) > 0;
  } };
}

function setGateText(d, nRev, nMerge) {
  const gText = nRev || nMerge ? [nRev ? `${nRev} IN REVIEW` : '', nMerge ? `${nMerge} TO MERGE` : ''].filter(Boolean).join(' · ') : 'CLEAR';
  if (gText === d.gate.text) return;
  d.gate.text = gText; if (d.gate.sub) d.gate.g.remove(d.gate.sub);
  d.gate.sub = label(gText, nRev || nMerge ? '#ffe08a' : '#5b7a8c', 0.8, 420, true); d.gate.sub.position.y = 17.5; d.gate.g.add(d.gate.sub);
}
// where a ticket stands: beside the folder its branch changes, around the spire for Core, else on the city's edge
function placeKeyOf(d, card) {
  if (atGate(card) && d.gateSlots.length) return '*gate';
  if (d.isCore) return '*core';
  return (card.folders || []).map(f => f.name).find(n => d.folderSlots.has(n)) || '';
}
function slotFor(d, card) {
  const key = placeKeyOf(d, card);
  const pools = key === '*gate' ? [d.gateSlots, d.isCore ? d.coreSlots : d.slots, d.slots] : key === '*core' ? [d.coreSlots, d.slots] : key ? [d.folderSlots.get(key), d.slots] : [d.slots];
  for (const pool of pools) { const s = pool.find(x => !x.card); if (s) return [s, key]; }
  return [null, key];
}
function placeTower(t) {
  if (t.slot) t.slot.card = null;
  const [slot, key] = slotFor(t.d, t.card);
  if (!slot) { if (t.slot) t.slot.card = t; return; }
  t.slot = slot; t.placeKey = key; slot.card = t;
  t.g.position.set(slot.x, 0, slot.z);
  t.world.copy(t.d.area.world(slot.x, slot.z));
}
const CI_LAMP = new THREE.OctahedronGeometry(1.15);      // the light over a card whose pull request has checks: green passing, amber running, red failing
function addTower(d, card) {
  if (!slotFor(d, card)[0]) return null;
  const canvasEl = document.createElement('canvas'); canvasEl.width = 256; canvasEl.height = 512;
  const tex = new THREE.CanvasTexture(canvasEl);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = MAX_ANISO; tex.colorSpace = THREE.SRGBColorSpace;
  const side = new THREE.MeshBasicMaterial({ map: tex });
  const g = new THREE.Group();
  const body = new THREE.Mesh(UNIT_BOX, [side, side, TOP_MAT, TOP_MAT, side, side]);
  const edges = new THREE.LineSegments(UNIT_EDGES, new THREE.LineBasicMaterial({ color: d.color, transparent: true }));
  const cap = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.02, 1.12).translate(0, 1.0, 0),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0 }));
  g.add(body, edges, cap);
  g.scale.set(TOWER_W, 0.01, TOWER_W);
  d.group.add(g);
  const lamp = new THREE.Mesh(CI_LAMP, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true })); lamp.visible = false; d.group.add(lamp);
  const t = { key: `${d.slug}:${card.id}`, d, slot: null, placeKey: null, card, g, body, edges, cap, lamp, side, tex, canvas: canvasEl,
    h: 0.01, targetH: 1, crane: null, seed: hash(card.id) % 1000, panelKey: '', scroll: 0,
    world: V(0, 0, 0) };
  placeTower(t);
  body.userData = { type: 'tower', tower: t };
  pickables.push(body);
  towers.set(t.key, t);
  styleTower(t);
  return t;
}
function styleTower(t) {
  const st = STATUS[lookOf(t.card)] || STATUS.todo;
  const base = col(st.color || t.d.color);
  t.targetH = st.h + (t.seed % 5) * 0.8;
  t.side.color.copy(base).multiplyScalar(0.3 + st.glow * 0.7);
  t.edges.material.color.copy(base);
  t.edges.material.opacity = 0.4 + st.glow * 0.6;
  t.cap.material.opacity = t.card.status === 'done' || t.card.status === 'running' ? 1 : 0;
  t.cap.material.color.copy(t.card.status === 'done' ? base : col('#ffffff'));
  if (t.panelKey !== t.card.status + '|' + (t.card.title || '') + '|' + t.card.assignee) drawPanel(t);
}
function removeTower(t) {
  t.d.group.remove(t.g, t.lamp); t.lamp.material.dispose();
  if (t.crane) scene.remove(t.crane.g);
  t.tex.dispose(); t.side.dispose();
  t.slot.card = null;
  towers.delete(t.key);
  const i = pickables.indexOf(t.body); if (i >= 0) pickables.splice(i, 1);
}
const towerTop = (t, extra = 0) => t.world.clone().setY(t.h + extra);

function pulse(pos, color) {
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.2, 48),
    new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.copy(pos).setY(0.4); scene.add(ring);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 220, 8),
    new THREE.MeshBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  beam.position.copy(pos).setY(110); scene.add(beam);
  let age = 0;
  fx.push({ step(dt) {
    age += dt; const k = age / 3.2;
    ring.scale.setScalar(1 + k * 46); ring.material.opacity = Math.max(0, 1 - k);
    beam.material.opacity = Math.max(0, 0.9 - k * 1.6); beam.scale.x = beam.scale.z = 1 + k * 2;
    if (k >= 1) { scene.remove(ring, beam); return false; }
    return true;
  } });
}

// ---------------------------------------------------------------- circuitry: dependency traces and message pulses
function circuit(from, to, y) {
  // a path that leaves a building, follows the road traces and enters the other building
  return makePath(routeWorld(from, to).map(p => p.setY(y)));
}
const bridges = new THREE.Group(); scene.add(bridges);
const bridgePulses = [];
function rebuildBridges() {
  bridges.clear(); bridgePulses.length = 0;
  const byId = new Map([...towers.values()].map(t => [t.card.id, t]));      // a card can depend on one that is shown in another city
  for (const t of towers.values()) for (const pid of t.card.parents || []) {
    const p = towers.get(`${t.d.slug}:${pid}`) || byId.get(pid); if (!p || t.card.status === 'none' || p.card.status === 'none') continue;
    const path = circuit(p.world, t.world, 0.28);
    bridges.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.pts),
      new THREE.LineBasicMaterial({ color: t.d.color, transparent: true, opacity: 0.9 })));
    if (t.card.status !== 'done') {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
      bridges.add(dot); bridgePulses.push({ dot, path, off: (t.seed % 100) / 100 });
    }
  }
}

const MSG_TRAIL = 40;
const GLOW_TEX = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
})();
function sendMessage(from, to, color, delay = 0, size = 1, opt = {}) {
  if (!from || !to || from.distanceToSquared(to) < 1) { opt.onArrive?.(); return; }
  const path = circuit(from, to, opt.packet ? 1.6 : 0.45);
  const head = new THREE.Mesh(opt.packet ? new THREE.BoxGeometry(1.8, 1.8, 1.8) : new THREE.SphereGeometry(0.75, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  if (opt.packet) head.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.6, 2.6, 2.6)), new THREE.LineBasicMaterial({ color })));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW_TEX, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow.scale.setScalar(11); head.add(glow); head.scale.setScalar(size);
  const pos = new Float32Array(MSG_TRAIL * 3), cols = new Float32Array(MSG_TRAIL * 3), c = col(color);
  for (let i = 0; i < MSG_TRAIL; i++) { path.pts[0].toArray(pos, i * 3); const k = Math.pow(1 - i / MSG_TRAIL, 1.5); cols.set([c.r * k, c.g * k, c.b * k], i * 3); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const trail = new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  trail.frustumCulled = false;
  const wire = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.pts),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false }));
  let s = 0, wait = delay, started = false, tmp = V(0, 0, 0), acc = 0;
  fx.push({ step(dt) {
    if (wait > 0) { wait -= dt; return true; }
    if (!started) { started = true; scene.add(head, trail, wire); }
    s += dt * (replay ? 120 : opt.packet ? 30 : 48); if (opt.packet) head.rotation.y += dt * 3;
    wire.material.opacity = 0.85 * Math.max(0, 1 - s / (path.len + 60));
    pathAt(path, Math.min(s, path.len), tmp); head.position.copy(tmp);
    acc += dt;
    if (acc > 0.016) { acc = 0; pos.copyWithin(3, 0, pos.length - 3); tmp.toArray(pos, 0); geo.attributes.position.needsUpdate = true; }
    if (s >= path.len + 40) { scene.remove(head, trail, wire); geo.dispose(); return false; }
    if (s >= path.len && head.visible) { head.visible = false; ripple(path.pts[path.pts.length - 1], color); opt.onArrive?.(); }
    return true;
  } });
}
function ripple(pos, color) {
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.05, 32),
    new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.copy(pos).setY(0.5); scene.add(ring);
  let age = 0;
  fx.push({ step(dt) { age += dt; const k = age / 1.1; ring.scale.setScalar(1 + k * 9); ring.material.opacity = Math.max(0, 1 - k);
    if (k >= 1) { scene.remove(ring); return false; } return true; } });
}
// a new card: a courier packet brings it by road from its creator (or from the default profile), a footprint is surveyed
// on the lot, then a scan plane rises and leaves the stack behind
const SQ = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]];
function startBuild(tw, stage = 1) {
  if (tw.build) { tw.build.stage = Math.max(tw.build.stage, Math.min(stage, 1)); return; }
  const b = tw.build = { stage, age: 0 }, c = col(tw.d.color).lerp(col('#ffffff'), 0.45);
  const g = new THREE.Group(); g.rotation.y = tw.d.area.rot; scene.add(g);
  const sq = k => new THREE.BufferGeometry().setFromPoints(SQ.map(([x, z]) => V(x * k, 0, z * k)));
  const plot = new THREE.Line(sq(TOWER_W * 0.62), new THREE.LineBasicMaterial({ color: c, transparent: true }));
  const outer = new THREE.Line(sq(TOWER_W * 1.2), new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.55 }));
  plot.position.y = outer.position.y = 0.3;
  const scan = new THREE.Group();
  scan.add(new THREE.Line(sq(TOWER_W * 0.8), new THREE.LineBasicMaterial({ color: '#ffffff' })));
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(TOWER_W * 1.6, TOWER_W * 1.6), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.4,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  sheet.rotation.x = -Math.PI / 2; scan.add(sheet); scan.visible = false; g.add(plot, outer, scan);
  fx.push({ step(dt) {
    if (towers.get(tw.key) !== tw) { scene.remove(g); return false; }
    g.position.copy(tw.world); g.visible = b.stage > 0;
    b.age += dt * (replay ? 3 : 1);
    if (b.stage === 0) { if (b.age > 40) { b.stage = 1; b.age = 0; } return true; }
    if (b.stage === 1) {
      const k = Math.min(1, b.age / 1.2);
      plot.geometry.setDrawRange(0, Math.min(5, 1 + Math.floor(k * 4.01)));
      outer.geometry.setDrawRange(0, Math.min(5, 1 + Math.floor(Math.max(0, k * 2 - 1) * 4.01)));
      if (k >= 1) { b.stage = 2; b.age = 0; }
    } else if (b.stage === 2) {
      scan.visible = true; scan.position.y = tw.h + 0.15;
      if (tw.h >= tw.targetH * 0.94 || b.age > 5) { b.stage = 3; b.age = 0; }
    } else {
      const k = b.age / 0.8; scan.visible = k < 0.3; plot.material.opacity = Math.max(0, 1 - k); outer.material.opacity = Math.max(0, 0.55 - k);
      if (k >= 1) { scene.remove(g); tw.build = null; return false; }
    }
    return true;
  } });
}
function deliverCard(tw, from, delay = 0) {
  if (tw.build) return;
  const ag = agents.get(from) || agents.get('default'), door = ag ? ag.door : io.door;
  startBuild(tw, 0);
  sendMessage(door, tw.world, tw.d.color, delay, 1, { packet: true, onArrive: () => { if (tw.build && tw.build.stage === 0) { tw.build.stage = 1; tw.build.age = 0; } } });
}
// where a message starts or ends: an agent's home, a card's tower, or the spire (the founder and automations)
function endpoint(profile) { const ag = profile && agents.get(profile); return ag ? ag.door : spire.base; }
function messageFor(e, delay = 0) {
  const tw = e.board && towers.get(`${e.board}:${e.task}`), color = MSG_COLORS[e.kind];
  if (!color) return;
  if (e.kind === 'ask' || e.kind === 'answer') return sendMessage(endpoint(e.from), endpoint(e.to), color, delay);
  if (!tw || tw.card.status === 'none') return;
  if (e.kind === 'created') return deliverCard(tw, e.from, delay);
  if (e.kind === 'commented') return sendMessage(endpoint(e.from), tw.world, color, delay);
  if (e.kind === 'unblocked') return sendMessage(spire.base, tw.world, color, delay);
  if (e.kind === 'completed' || e.kind === 'blocked') return sendMessage(tw.world, spire.base, color, delay);
}

// ---------------------------------------------------------------- where the agents live, and the I/O tower between them
const HOODS = {
  eng: { name: 'KERNEL FLATS', sub: 'ENGINEERS · WORKSHOPS AND TANK YARDS', color: '#3fa9ff', count: 0, at: [-178, 150], rot: 0.55 },
  up:  { name: 'LUMEN HEIGHTS', sub: 'PRODUCT · DESIGN · ROUTING · GARDENS AND GLASS', color: '#ffe2a8', count: 0, at: [178, 150], rot: -0.55 },
};
function wire(geo, color, fill = 0.1, angle = 20) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: col(color).multiplyScalar(fill) })));
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, angle), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 })));
  return g;
}
{
  const at = (o, x, y, z) => { o.position.set(x, y, z); return o; };
  const KIT = {
    eng: [
      (c, r) => { const h = 5 + r() * 6; return at(wire(new THREE.CylinderGeometry(2.4, 2.4, h, 14), c), 0, h / 2, 0); },                     // coolant tank
      (c, r) => { const g = new THREE.Group(), h = 18 + r() * 16; g.add(at(wire(new THREE.CylinderGeometry(0.15, 0.5, h, 5), c), 0, h / 2, 0));
        for (const k of [0.55, 0.75, 0.92]) { const t = new THREE.Mesh(new THREE.TorusGeometry(1.6 - k, 0.07, 5, 20), new THREE.MeshBasicMaterial({ color: c })); t.rotation.x = Math.PI / 2; t.position.y = h * k; g.add(t); }
        return g; },                                                                                                                          // antenna mast
      (c, r) => at(wire(new THREE.CylinderGeometry(3.4, 3.8, 4 + r() * 3, 6), c), 0, 2.5, 0),                                                  // hex workshop
      (c) => at(wire(new THREE.IcosahedronGeometry(3.2, 1), c, 0.06, 1), 0, 2.2, 0),                                                           // geodesic dome
      (c) => { const t = wire(new THREE.TorusGeometry(3, 0.5, 6, 16, Math.PI), c, 0.1, 30); return at(t, 0, 0, 0); },                          // pipe arch
    ],
    up: [
      (c) => at(wire(new THREE.SphereGeometry(3.6, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), c, 0.05, 1), 0, 0, 0),                              // glass dome
      (c, r) => { const h = 20 + r() * 22; return at(wire(new THREE.CylinderGeometry(0.9, 2.4, h, 5, 6), c, 0.08, 1), 0, h / 2, 0); },          // slender tower
      (c, r) => { const g = new THREE.Group(), h = 4 + r() * 3; g.add(at(wire(new THREE.CylinderGeometry(0.12, 0.2, h, 4), c), 0, h / 2, 0));
        g.add(at(wire(new THREE.IcosahedronGeometry(1.8 + r(), 0), '#7dffb0', 0.12, 1), 0, h + 1.2, 0)); return g; },                         // light tree
      (c) => { const g = new THREE.Group(); const pool = new THREE.Mesh(new THREE.CircleGeometry(3, 28), new THREE.MeshBasicMaterial({ color: col('#19e6ff').multiplyScalar(0.25) }));
        pool.rotation.x = -Math.PI / 2; pool.position.y = 0.15; g.add(pool);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(3, 0.12, 5, 32), new THREE.MeshBasicMaterial({ color: c })); rim.rotation.x = Math.PI / 2; rim.position.y = 0.2; g.add(rim); return g; },  // pool
      (c, r) => { const g = new THREE.Group(); g.add(at(wire(new THREE.BoxGeometry(6, 2.2, 4), c), 0, 1.1, 0)); g.add(at(wire(new THREE.BoxGeometry(3.4, 1.8, 3), c), 1 - r() * 2, 3.1, 0)); return g; },  // terraced villa
    ],
  };
  for (const [key, hood] of Object.entries(HOODS)) {
    const r = rand(hash(key) + 5), cells = [];
    // a loose 7 x 3 strip of blocks with a few bitten out of the corners
    for (let ca = 2; ca <= 8; ca++) for (let cb = 4; cb <= 6; cb++) if (cb === 5 || r() > 0.22) cells.push([ca, cb]);
    const area = hood.area = makeArea(key, hood.at[0], hood.at[1], hood.rot, cells);
    hood.homes = [2, 4, 6, 8].map(ca => [ca, 5]);
    for (const [ca, cb] of cells) {
      if (cb === 5 && ca % 2 === 0) continue;                 // a home stands here
      for (const [sx, sz] of [[-3.6, -3.6], [3.6, -3.6], [-3.6, 3.6], [3.6, 3.6]]) {
        if (r() < 0.3) continue;
        const o = KIT[key][(r() * KIT[key].length) | 0](hood.color, r);
        o.position.x += area.cx(ca) + sx; o.position.z += area.cx(cb) + sz; o.rotation.y = r() * Math.PI; area.group.add(o);
      }
    }
    const name = label(hood.name, hood.color, 2.2, 0, true); name.position.set(0, 52, 0); area.group.add(name);
    const sub = label(hood.sub, hood.color, 0.9, 260, true); sub.position.set(0, 44, 0); area.group.add(sub);
  }
}
// the I/O tower: everything entering or leaving the grid (tokens, chats, outside events) falls in here and is routed on
const io = (() => {
  const area = makeArea('io', 0, 138, 0.3, [[GH, GH]]), base = V(0, 0, 138), g = new THREE.Group(); g.position.copy(base); scene.add(g);
  const c = '#bff3ff';
  const stem = wire(new THREE.CylinderGeometry(2.2, 6.5, 48, 8, 6), c, 0.07, 1); stem.position.y = 24; g.add(stem);
  const dish = wire(new THREE.CylinderGeometry(11, 2.4, 9, 16, 1, true), c, 0.05, 1); dish.position.y = 52; g.add(dish);
  const rings = [];
  for (let k = 0; k < 4; k++) { const t = new THREE.Mesh(new THREE.TorusGeometry(8, 0.16, 6, 40), new THREE.MeshBasicMaterial({ color: '#19e6ff', transparent: true }));
    t.rotation.x = Math.PI / 2; g.add(t); rings.push(t); }
  const tex = new THREE.CanvasTexture(rain.canvas); tex.wrapS = THREE.RepeatWrapping; tex.repeat.set(-0.14, 1); rain.extra.push(tex);
  const fall = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 190, 32, 1, true), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide,
    transparent: true, opacity: 0.85, fog: false, blending: THREE.AdditiveBlending, depthWrite: false }));
  fall.position.y = 56 + 95; g.add(fall);
  const name = label('I/O TOWER', c, 1.6, 0, true); name.position.y = 82; g.add(name);
  let sub = null, subText = '';
  const flash = new THREE.Mesh(new THREE.TorusGeometry(11, 0.5, 6, 48), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthWrite: false }));
  flash.rotation.x = Math.PI / 2; g.add(flash);
  let flashAge = 9, flashSize = 1;
  // a message from outside: one stream of the falling code turns yellow and runs down the column into the dish
  const MROWS = 64, MCELL = 24, MTRAIL = 26, MSECS = 3.4, MTEXT = 'INCOMING MESSAGE >> ';
  const mc = document.createElement('canvas'); mc.width = MCELL; mc.height = MROWS * MCELL;
  const mg = mc.getContext('2d'), mtex = new THREE.CanvasTexture(mc); mtex.colorSpace = THREE.SRGBColorSpace;
  const msg = new THREE.Mesh(new THREE.CylinderGeometry(9.25, 9.25, 190, 3, 1, true, 0, Math.PI * 2 / 18), new THREE.MeshBasicMaterial({ map: mtex, side: THREE.DoubleSide,
    transparent: true, fog: false, blending: THREE.AdditiveBlending, depthWrite: false }));
  msg.position.y = 56 + 95; msg.visible = false; msg.renderOrder = 2; g.add(msg);
  let msgAge = 99, msgAngle = 0;
  const drawMsg = () => {
    const head = (msgAge / MSECS) * (MROWS + MTRAIL);
    mg.clearRect(0, 0, mc.width, mc.height); mg.font = `700 ${MCELL - 3}px ui-monospace, Menlo, monospace`; mg.textAlign = 'center'; mg.textBaseline = 'top';
    for (let k = 0; k < MTRAIL; k++) {
      const row = Math.floor(head) - k; if (row < 0 || row >= MROWS) continue;
      mg.globalAlpha = k === 0 ? 1 : Math.pow(1 - k / MTRAIL, 1.4); mg.fillStyle = k === 0 ? '#fffbe0' : '#ffd21f';
      mg.fillText(MTEXT[row % MTEXT.length], MCELL / 2, row * MCELL + 1);
    }
    mg.globalAlpha = 1; mtex.needsUpdate = true;
  };
  return { base, area, door: area.world(7.8, 0),
    message() { msgAge = 0; msgAngle = Math.random() * Math.PI * 2; msg.visible = true; },
    // something arrived from outside: a ring drops down the column into the dish (big for a Telegram message, small for tokens)
    arrive(size) { flashAge = 0; flashSize = size; },
    set(text) { if (text === subText) return; subText = text; if (sub) g.remove(sub); sub = label(text, '#19e6ff', 0.9, 320, true); sub.position.y = 75; g.add(sub); },
    step(t) { rings.forEach((r, k) => { const f = ((t * 0.35 + k / 4) % 1); r.position.y = 56 - f * 50; r.scale.setScalar(1.3 - f * 0.75 + 0.05); r.material.opacity = 1 - f; });
      fall.rotation.y = t * 0.05;
      if (msg.visible) { msgAge += 1 / 60; msg.rotation.y = fall.rotation.y + msgAngle; if (msgAge > MSECS) msg.visible = false; else drawMsg(); }
      flashAge += 1 / 60; const k = Math.min(1, flashAge / 1.1);
      flash.position.y = 150 - k * 94; flash.scale.setScalar(flashSize * (1.25 - k * 0.3)); flash.material.opacity = k < 1 ? 0.95 : 0; } };
})();

// ---------------------------------------------------------------- agents: homes and cars that drive the roads
const agents = new Map();
// an agent at work: a figure of light standing on the card's stack
function makeAvatar(color) {
  const g = new THREE.Group();
  const part = (geo, x, y, z) => { const o = wire(geo, color, 0.14, 30); o.position.set(x, y, z); g.add(o); return o; };
  const leg = new THREE.BoxGeometry(0.28, 1.25, 0.3), arm = new THREE.BoxGeometry(0.2, 1.1, 0.22);
  part(leg, -0.24, 0.62, 0); part(leg, 0.24, 0.62, 0);
  const torso = part(new THREE.CylinderGeometry(0.52, 0.34, 1.35, 6), 0, 1.95, 0);
  part(arm, -0.7, 2.0, 0); const reach = part(arm, 0.7, 2.25, 0.35); reach.rotation.x = -1.1;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), new THREE.MeshBasicMaterial({ color })); head.position.y = 3.02; g.add(head);
  const disc = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.07, 5, 20), new THREE.MeshBasicMaterial({ color: '#ffffff' })); disc.position.set(0, 2.05, -0.44); g.add(disc);
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.9, 0.05), new THREE.MeshBasicMaterial({ color: '#ffffff' })); strip.position.set(0, 1.95, 0.5); g.add(strip);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW_TEX, color, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow.scale.set(5, 5, 1); glow.position.y = 2; g.add(glow);
  g.scale.setScalar(1.5);
  return { g, pick: torso.children[0], disc };
}
// what each agent does to the stack while working, by role
function makeTool(id, color) {
  const g = new THREE.Group(), add = THREE.AdditiveBlending;
  const glowMat = (c, o) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: add, depthWrite: false, side: THREE.DoubleSide });
  const lineMat = (c, o = 1) => new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o });
  if (id === 'coder') {                       // builder: welding sparks
    const N = 12, pos = new Float32Array(N * 6), geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const sparks = new THREE.LineSegments(geo, lineMat('#ffffff')); sparks.frustumCulled = false; g.add(sparks);
    const arc = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffffff' })); g.add(arc);
    return { g, step(t, h) { const a = t * 1.3, ox = Math.cos(a) * 1.1, oz = Math.sin(a) * 1.1;
      for (let i = 0; i < N; i++) { const th = Math.random() * 6.28, l = 0.5 + Math.random() * 1.9, up = Math.random() * 1.6;
        pos.set([ox, h + 0.2, oz, ox + Math.cos(th) * l, h + 0.2 + up - l * 0.3, oz + Math.sin(th) * l], i * 6); }
      geo.attributes.position.needsUpdate = true; arc.position.set(ox, h + 0.2, oz); arc.scale.setScalar(0.6 + Math.random() * 0.9); } };
  }
  if (id === 'security-sre') {                // security: a sweeping searchlight
    const spin = new THREE.Group(), cone = new THREE.Mesh(new THREE.ConeGeometry(4.5, 16, 20, 1, true).translate(0, -8, 0), glowMat(color, 0.06));
    cone.rotation.z = 0.5; spin.add(cone); g.add(spin);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.08, 5, 32), new THREE.MeshBasicMaterial({ color })); ring.rotation.x = Math.PI / 2; g.add(ring);
    return { g, step(t, h) { spin.position.y = h + 5.5; spin.rotation.y = t * 0.9; ring.position.y = (0.5 + 0.5 * Math.sin(t * 1.4)) * h; } };
  }
  if (id === 'gardener') {                    // gardener: vines of light climbing the stack
    const vines = new THREE.Group();
    for (let k = 0; k < 3; k++) { const pts = []; for (let i = 0; i <= 60; i++) { const u = i / 60, a = u * 9 + k * 2.1; pts.push(V(Math.cos(a) * 1.75, u, Math.sin(a) * 1.75)); }
      vines.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat(k ? '#7dffb0' : color))); }
    const bud = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 0), new THREE.MeshBasicMaterial({ color: '#7dffb0' })); g.add(vines, bud);
    return { g, step(t, h) { vines.scale.y = h; vines.rotation.y = t * 0.35; const a = t * 0.35 + 9; bud.position.set(Math.cos(a) * 1.75, h, -Math.sin(a) * 1.75); bud.rotation.y = t; } };
  }
  if (id === 'design') {                      // design: bands of colour painted up the facade
    const bands = [0, 1, 2].map(() => { const m = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.55, 2.9), glowMat('#ffffff', 0.3)); g.add(m); return m; });
    return { g, step(t, h) { bands.forEach((m, i) => { const u = (t * 0.22 + i / 3) % 1; m.position.y = u * h; m.material.color.setHSL((t * 0.08 + i * 0.27) % 1, 1, 0.58); m.material.opacity = 0.3 * Math.sin(u * Math.PI); }); } };
  }
  if (id === 'product') {                     // product: a blueprint held over the stack
    const pts = []; for (let i = 0; i <= 4; i++) { const u = i - 2; pts.push(V(u, 0, -2), V(u, 0, 2), V(-2, 0, u), V(2, 0, u)); }
    const sheet = new THREE.Group(); sheet.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), lineMat(color)));
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), glowMat(color, 0.12)); fill.rotation.x = -Math.PI / 2; sheet.add(fill);
    const pin = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(0, 0, 0), V(0, -1, 0)]), lineMat(color, 0.5)); sheet.add(pin); g.add(sheet);
    return { g, step(t, h) { sheet.position.set(0, h + 7 + Math.sin(t * 1.1) * 0.3, 0); sheet.rotation.set(0.3, t * 0.4, 0); pin.scale.y = 1.6; } };
  }
  if (id === 'principal-engineer') {          // principal engineer: a surveyor's frame measuring the stack
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(3.4, 0.9, 3.4)), lineMat('#ffffff'));
    const posts = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([x, z]) => [V(x * 1.7, 0, z * 1.7), V(x * 1.7, 1, z * 1.7)])), lineMat(color, 0.7));
    g.add(frame, posts);
    return { g, step(t, h) { frame.position.y = (0.5 + 0.5 * Math.sin(t * 0.9)) * h; posts.scale.y = h + 1.5; } };
  }
  if (id === 'default') {                     // routing: rings spreading from the stack
    const rings = [0, 1, 2].map(() => { const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 5, 40), new THREE.MeshBasicMaterial({ color, transparent: true })); m.rotation.x = Math.PI / 2; g.add(m); return m; });
    return { g, step(t, h) { rings.forEach((m, i) => { const u = (t * 0.4 + i / 3) % 1; m.position.y = h + 0.3; m.scale.setScalar(1.5 + u * 4.5); m.material.opacity = 1 - u; }); } };
  }
  const sat = new THREE.Mesh(new THREE.OctahedronGeometry(0.6), new THREE.MeshBasicMaterial({ color }));   // anyone else: a small satellite
  const orbit = new THREE.Mesh(new THREE.TorusGeometry(2.8, 0.05, 5, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5 })); orbit.rotation.x = Math.PI / 2;
  g.add(sat, orbit);
  return { g, step(t, h) { orbit.position.y = h + 3.6; sat.position.set(Math.cos(t * 1.5) * 2.8, h + 3.6, Math.sin(t * 1.5) * 2.8); sat.rotation.y = t * 3; } };
}
// the window of a home: a person seen in silhouette against the lit room, pacing, stopping, working at a standing desk.
// The figure has human proportions (7.5 heads tall), tapered limbs, a gait with planted feet, and turns between profile and front.
function makeWindowShow(color, seed) {
  const W = 448, H = 296, FLOOR = 280, U = 27, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'), tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter;
  const r = rand(seed), n = parseInt(color.slice(1), 16), rgb = [n >> 16 & 255, n >> 8 & 255, n & 255];
  const css = (k, a = 1) => `rgba(${rgb.map(v => Math.min(255, v * k) | 0).join()},${a})`, DARK = '#03070b';
  const deskX = 300 + r() * 70, shelfY = 70 + r() * 40, lampX = 60 + r() * 120, hair = (r() * 3) | 0, build = 0.92 + r() * 0.18, tall = 0.95 + r() * 0.1;
  let x = 80 + r() * 160, target = x, pause = 1 + r() * 3, phase = 0, idle = r() * 9, facing = 1, acc = 0, last = '', atDesk = false, turn = 1;
  const lerp = (a, b, k) => a + (b - a) * k;
  // a limb segment that tapers from one joint to the next, with rounded joints
  const seg = (x0, y0, x1, y1, w0, w1) => {
    const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l;
    g.beginPath(); g.moveTo(x0 + nx * w0, y0 + ny * w0); g.lineTo(x1 + nx * w1, y1 + ny * w1); g.lineTo(x1 - nx * w1, y1 - ny * w1); g.lineTo(x0 - nx * w0, y0 - ny * w0); g.closePath(); g.fill();
    g.beginPath(); g.arc(x0, y0, w0, 0, 7); g.arc(x1, y1, w1, 0, 7); g.fill();
  };
  const polar = (x0, y0, a, l) => [x0 + Math.sin(a) * l * facing, y0 + Math.cos(a) * l];
  return { tex, step(dt, out, session) {
    acc += dt; if (acc < 0.066) return; const d = Math.min(acc, 0.2); acc = 0;
    if (out) { if (last !== 'out') { last = 'out'; g.fillStyle = css(0.035); g.fillRect(0, 0, W, H); tex.needsUpdate = true; } return; }
    last = 'in'; idle += d;
    let moving = false;
    if (pause > 0) {
      pause -= d;
      if (pause <= 0) { atDesk = session ? r() < 0.6 : r() < 0.25; target = atDesk ? deskX - 46 : 50 + r() * (W - 100); facing = target > x ? 1 : -1; }
    } else {
      x += facing * (session ? 62 : 46) * d; phase += d * (session ? 6.6 : 5.0); moving = true;
      if ((target - x) * facing <= 0) { x = target; pause = atDesk ? 5 + r() * 10 : session ? 0.6 + r() * 2 : 2 + r() * 7; if (atDesk) facing = 1; }
    }
    const working = !moving && atDesk;
    turn += ((moving || working ? 0 : 1) - turn) * Math.min(1, d * 5);          // 0 = in profile, 1 = facing the window
    // the room: lit wall, lamp glow, shelf, standing desk with a screen
    const k = session ? 0.56 : 0.3, gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, css(k * 1.15)); gr.addColorStop(1, css(k * 0.62));
    g.shadowBlur = 0; g.fillStyle = gr; g.fillRect(0, 0, W, H);
    const glow = g.createRadialGradient(lampX, 60, 4, lampX, 60, 190); glow.addColorStop(0, css(k * 1.7, 0.8)); glow.addColorStop(1, css(k, 0)); g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.fillStyle = css(k * 0.45); g.fillRect(24, shelfY, 120, 7);
    for (const [bx, bw, bh] of [[34, 12, 30], [48, 9, 38], [59, 14, 26], [78, 10, 34], [104, 22, 16]]) g.fillRect(bx, shelfY - bh, bw, bh);
    g.fillStyle = DARK; g.fillRect(deskX - 14, FLOOR - 96, 130, 9); g.fillRect(deskX + 96, FLOOR - 96, 9, 96); g.fillRect(deskX - 6, FLOOR - 96, 7, 96);
    g.fillRect(deskX + 24, FLOOR - 150, 62, 42); g.fillRect(deskX + 51, FLOOR - 110, 8, 16);
    if (session) { g.fillStyle = css(1.2, 0.85); g.fillRect(deskX + 28, FLOOR - 146, 54, 34); }
    g.fillStyle = DARK; g.fillRect(0, FLOOR, W, H - FLOOR);
    // ---- the person
    const u = U * tall, b = build, prof = 1 - turn;
    const sway = moving ? 0 : Math.sin(idle * 0.55) * 0.07 * u, breathe = Math.sin(idle * 1.7) * 0.02 * u;
    const legs = [0, Math.PI].map(off => {            // hip and knee angles for each leg
      if (!moving) return { th: 0.03 * (off ? -1 : 1) * prof, kn: 0.02, side: off ? -1 : 1 };
      const ph = phase + off, th = 0.46 * Math.sin(ph), kn = 0.1 + 0.95 * Math.pow(Math.max(0, Math.cos(ph - 0.55)), 1.6);
      return { th, kn, side: off ? -1 : 1 };
    });
    const TH = 1.85 * u, SH = 1.8 * u, reach = l => Math.cos(l.th) * TH + Math.cos(l.th - l.kn) * SH;
    const hipY = FLOOR - 0.24 * u - Math.max(reach(legs[0]), reach(legs[1]));   // the lower foot stays planted, so the body bobs by itself
    const hipX = x + sway, lean = (moving ? 0.1 : working ? 0.07 : 0) * u * facing;
    const shY = hipY - 2.5 * u + breathe, shX = hipX + lean - sway * 0.5;
    g.fillStyle = DARK; g.shadowColor = DARK; g.shadowBlur = 2.5;
    // contact shadow
    g.save(); g.globalAlpha = 0.35; g.beginPath(); g.ellipse(hipX, FLOOR + 1, 1.3 * u, 0.16 * u, 0, 0, 7); g.fill(); g.restore();
    const arm = (side, far) => {
      const sx = shX + side * lerp(0.05, 0.92, turn) * u * b, sy = shY + 0.22 * u;
      let a1, a2;
      if (moving) { a1 = -0.42 * Math.sin(phase + (side > 0 ? 0 : Math.PI)); a2 = a1 + 0.3 + 0.25 * Math.max(0, Math.sin(phase + (side > 0 ? 0 : Math.PI) + 2.6)); }
      else if (working) { a1 = 0.32 + (far ? 0.08 : 0); a2 = 1.42 + Math.sin(idle * 8 + side * 2) * 0.07; }
      else { a1 = Math.sin(idle * 0.5 + side) * 0.03; a2 = a1 + 0.1; }
      const out = moving || working ? 0 : side * 0.11;                         // arms hang slightly away from the body when seen from the front
      const ex = sx + Math.sin(a1) * 1.42 * u * facing + out * 1.42 * u, ey = sy + Math.cos(a1) * 1.42 * u;
      const hx = ex + Math.sin(a2) * 1.25 * u * facing + out * 1.0 * u, hy = ey + Math.cos(a2) * 1.25 * u;
      seg(sx, sy, ex, ey, 0.2 * u * b, 0.155 * u * b); seg(ex, ey, hx, hy, 0.15 * u * b, 0.105 * u * b);
      g.beginPath(); g.ellipse(hx + Math.sin(a2) * 0.16 * u * facing, hy + Math.cos(a2) * 0.16 * u, 0.12 * u, 0.2 * u, -a2 * facing, 0, 7); g.fill();
    };
    const leg = l => {
      const hx = hipX + l.side * lerp(0.04, 0.36, turn) * u * b;
      const [kx, ky] = polar(hx, hipY, l.th, TH), [ax, ay] = polar(kx, ky, l.th - l.kn, SH);
      seg(hx, hipY, kx, ky, 0.33 * u * b, 0.22 * u * b); seg(kx, ky, ax, ay, 0.21 * u * b, 0.125 * u * b);
      // foot: heel behind the ankle, toes forward; from the front it shortens to a small wedge
      const fl = lerp(0.78, 0.28, turn) * u, pitch = moving ? Math.max(-0.5, Math.min(0.6, (l.th - l.kn) * 0.8)) : 0, fy = ay + 0.2 * u;
      g.beginPath(); g.moveTo(ax - 0.22 * u * facing, ay - 0.02 * u); g.lineTo(ax + 0.16 * u * facing, ay - 0.06 * u);
      g.quadraticCurveTo(ax + fl * 0.7 * facing, fy - 0.2 * u - Math.sin(pitch) * fl * 0.5, ax + fl * facing, fy - Math.sin(pitch) * fl * 0.6);
      g.lineTo(ax - 0.26 * u * facing, fy + Math.sin(pitch) * 0.1 * u); g.closePath(); g.fill();
    };
    arm(-1, true); leg(legs[1]); leg(legs[0]);
    // torso: trapezius slope into the shoulders, chest, waist, hips; narrow and slightly arched in profile, broad from the front
    const sh = lerp(0.36, 1.0, turn) * u * b, ch = lerp(0.5, 0.86, turn) * u * b, wa = lerp(0.4, 0.66, turn) * u * b, hp = lerp(0.46, 0.76, turn) * u * b;
    const chest = prof * 0.14 * u * facing, back = prof * -0.06 * u * facing, nk = lerp(0.2, 0.24, turn) * u, wy = hipY - 0.95 * u;
    g.beginPath(); g.moveTo(shX - nk, shY - 0.34 * u);
    g.quadraticCurveTo(shX - sh * 0.75, shY - 0.1 * u, shX - sh, shY + 0.16 * u);
    g.bezierCurveTo(shX - ch + (facing > 0 ? back : chest), shY + 0.9 * u, hipX - wa, wy - 0.3 * u, hipX - wa, wy);
    g.quadraticCurveTo(hipX - hp, hipY - 0.4 * u, hipX - hp, hipY + 0.16 * u);
    g.lineTo(hipX + hp, hipY + 0.16 * u);
    g.quadraticCurveTo(hipX + hp, hipY - 0.4 * u, hipX + wa, wy);
    g.bezierCurveTo(hipX + wa, wy - 0.3 * u, shX + ch + (facing > 0 ? chest : back), shY + 0.9 * u, shX + sh, shY + 0.16 * u);
    g.quadraticCurveTo(shX + sh * 0.75, shY - 0.1 * u, shX + nk, shY - 0.34 * u); g.closePath(); g.fill();
    // neck and head: an egg-shaped skull, with brow, nose, lips and chin on the facing side in profile
    const look = moving ? 0 : working ? 0 : Math.sin(idle * 0.33) * 0.5, hx = shX + (prof * 0.1 + look * 0.05) * u * facing, hy = shY - 0.98 * u + (moving ? 0 : Math.sin(idle * 0.9) * 0.01 * u);
    seg(shX, shY - 0.2 * u, hx - prof * 0.04 * u * facing, hy + 0.36 * u, nk, nk * 0.92);
    const rx = lerp(0.41, 0.36, turn) * u, ry = 0.5 * u, f = facing * Math.max(prof, Math.abs(look) * 0.6) * (prof > 0.05 ? 1 : Math.sign(look) || 1);
    g.beginPath(); g.ellipse(hx - f * 0.05 * u, hy - 0.04 * u, rx, ry, 0, 0, 7); g.fill();
    g.beginPath(); g.moveTo(hx + f * 0.24 * u, hy - 0.3 * u);                    // face profile
    g.lineTo(hx + f * 0.37 * u, hy - 0.1 * u); g.lineTo(hx + f * 0.47 * u, hy + 0.1 * u); g.lineTo(hx + f * 0.36 * u, hy + 0.15 * u);
    g.lineTo(hx + f * 0.38 * u, hy + 0.26 * u); g.lineTo(hx + f * 0.31 * u, hy + 0.47 * u); g.lineTo(hx - f * 0.02 * u, hy + 0.46 * u); g.closePath(); g.fill();
    g.beginPath(); g.ellipse(hx + f * 0.02 * u, hy + 0.22 * u, lerp(0.3, 0.29, turn) * u, 0.3 * u, 0, 0, 7); g.fill();     // jaw
    if (hair === 1) { g.beginPath(); g.ellipse(hx - f * 0.34 * u - (1 - Math.abs(f)) * 0, hy - 0.42 * u, 0.2 * u, 0.2 * u, 0, 0, 7); g.fill(); }   // bun
    if (hair === 2) { g.beginPath(); g.ellipse(hx - f * 0.16 * u, hy + 0.2 * u, lerp(0.34, 0.42, turn) * u, 0.62 * u, 0, 0, 7); g.fill(); }        // long hair
    arm(1, false);
    // the window frame in front of everything
    g.shadowBlur = 0; g.fillStyle = DARK; g.fillRect(W / 2 - 3, 0, 6, H); g.fillRect(0, H * 0.36, W, 5); g.lineWidth = 10; g.strokeStyle = DARK; g.strokeRect(0, 0, W, H);
    tex.needsUpdate = true;
  } };
}
const SIGILS = { default: () => new THREE.TorusGeometry(1.6, 0.35, 4, 6), coder: () => new THREE.BoxGeometry(2.3, 2.3, 2.3), 'security-sre': () => new THREE.OctahedronGeometry(1.9),
  gardener: () => new THREE.IcosahedronGeometry(1.8, 0), design: () => new THREE.DodecahedronGeometry(1.8, 0), product: () => new THREE.TetrahedronGeometry(2.2),
  'principal-engineer': () => new THREE.ConeGeometry(1.7, 2.8, 4), other: () => new THREE.TorusKnotGeometry(1.1, 0.3, 40, 5) };
// A single furnished 3D home prototype for the product profile. Geometry is deliberately small
// enough to remain legible in the city and does not require external assets.
function makePrototypeHome(parent, color) {
  const g = new THREE.Group(); parent.add(g);
  const mat = c => new THREE.MeshBasicMaterial({ color: c });
  const wall = mat('#172533'), trim = mat('#425263'), floor = mat('#51443d');
  const dark = mat('#111923'), wood = mat('#8a6350'), skin = mat('#c99475');
  const shirt = mat('#52677b'), hair = mat('#211b1b'), glow = mat(color);
  const box = (m, x, y, z, w, h, d) => { const o = new THREE.Mesh(UNIT_BOX, m); o.scale.set(w, h, d); o.position.set(x, y, z); g.add(o); return o; };
  // The upper room opens on two sides; a roof slab and frames retain its building silhouette.
  box(wall, 0, 0, 0, 9, 7, 9);
  box(floor, 0, 7, 0, 9, 0.25, 9);
  box(wall, -4.25, 7.25, 0, 0.5, 5.5, 9);
  box(wall, 0, 7.25, -4.25, 9, 5.5, 0.5);
  box(trim, 0, 12.75, 0, 9.3, 0.25, 9.3);
  for (const x of [-4.35, 4.35]) for (const z of [-4.35, 4.35]) box(trim, x, 7.25, z, 0.22, 5.5, 0.22);
  box(glow, 0, 12.6, 4.5, 9, 0.09, 0.08);
  box(glow, 4.5, 12.6, 0, 0.08, 0.09, 9);
  // Desk, monitor, chair, and a couch establish scale and depth.
  box(wood, 0.5, 8.65, -2.1, 3.2, 0.18, 1.35);
  for (const x of [-0.8, 1.8]) box(dark, x, 7.25, -2.1, 0.14, 1.4, 0.14);
  box(dark, 0.5, 8.83, -2.5, 1.6, 1.1, 0.13);
  box(glow, 0.5, 8.95, -2.42, 1.4, 0.85, 0.04);
  box(dark, 0.5, 7.9, 0.05, 1.25, 0.2, 1.15);
  box(dark, 0.5, 8.1, 0.6, 1.25, 1.25, 0.18);
  box(wood, -2.6, 7.25, 1.55, 1.8, 0.55, 2.1);
  box(shirt, -3.25, 7.8, 1.55, 0.45, 0.85, 2.1);
  // Seated figure faces the desk; all parts are true geometry, visible from different angles.
  const person = new THREE.Group(); person.position.set(0.5, 8.1, 0); g.add(person);
  const part = (geo, material, x, y, z) => { const o = new THREE.Mesh(geo, material); o.position.set(x, y, z); person.add(o); return o; };
  part(new THREE.CylinderGeometry(0.34, 0.27, 1.05, 10), shirt, 0, 0.56, 0);
  part(new THREE.SphereGeometry(0.27, 12, 10), skin, 0, 1.32, -0.03);
  part(new THREE.SphereGeometry(0.275, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.48), hair, 0, 1.39, -0.03);
  for (const x of [-0.2, 0.2]) {
    const thigh = part(new THREE.BoxGeometry(0.23, 0.22, 0.68), dark, x, 0.02, -0.34);
    part(new THREE.BoxGeometry(0.2, 0.64, 0.2), dark, x, -0.34, -0.65);
    part(new THREE.BoxGeometry(0.22, 0.13, 0.36), dark, x, -0.69, -0.73);
  }
  const arms = [-1, 1].map(s => { const arm = part(new THREE.BoxGeometry(0.18, 0.18, 0.75), shirt, s * 0.39, 0.65, -0.38); arm.rotation.x = -0.12; return arm; });
  return { step(dt, out, session) { person.visible = !out; const t = performance.now() * 0.001; arms.forEach((a, i) => { a.rotation.x = session ? -0.12 + Math.sin(t * 7 + i * 2) * 0.08 : -0.12; }); person.rotation.y = out ? 0 : Math.sin(t * 0.35) * 0.025; } };
}
function makeAgent(a, index, total) {
  const hood = HOODS[a.hood] || HOODS.up;
  const inIO = a.id === 'default';          // the default profile routes everything, so it lives in the I/O tower
  if (!inIO) hood.count++;
  const area = inIO ? io.area : hood.area, cell = inIO ? [GH, GH] : hood.homes[(hood.count - 1) % hood.homes.length];
  const lx = area.cx(cell[0]), lz = area.cx(cell[1]);
  const centre = area.world(lx, lz);
  const color = a.color || '#9fb4ff';
  const hg = new THREE.Group(); hg.position.copy(centre); hg.rotation.y = area.rot; scene.add(hg);
  const HOME_H = inIO ? 52 : 13;
  const house = new THREE.Mesh(UNIT_BOX, new THREE.MeshBasicMaterial({ color: col(color).multiplyScalar(0.16) }));
  const prototype = a.id === 'product';
  house.scale.set(9, HOME_H, 9); if (!inIO && !prototype) hg.add(house);
  const he = new THREE.LineSegments(UNIT_EDGES, new THREE.LineBasicMaterial({ color })); he.scale.copy(house.scale); if (!inIO) hg.add(he);
  for (const y of [4, 8]) { const band = new THREE.LineSegments(UNIT_EDGES, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 }));
    band.scale.set(9.05, 0.6, 9.05); band.position.y = y; if (!inIO) hg.add(band); }
  const padRing = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.14, 6, 36), new THREE.MeshBasicMaterial({ color }));
  padRing.rotation.x = Math.PI / 2; padRing.position.y = HOME_H + 0.2; hg.add(padRing);
  const name = label(a.name.toUpperCase(), color, 1.5, 520, inIO); name.position.y = inIO ? 91 : HOME_H + 10.5; hg.add(name);
  // rooftop sigil: steady when idle, spinning in a session, dark while the agent is out
  const sigilMat = new THREE.LineBasicMaterial({ color, transparent: true }), sigilCore = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.25 });
  const sigilGeo = (SIGILS[a.id] || SIGILS.other)(), sigil = new THREE.Group();
  sigil.add(new THREE.Mesh(sigilGeo, sigilCore), new THREE.LineSegments(new THREE.EdgesGeometry(sigilGeo, 10), sigilMat));
  sigil.position.y = inIO ? 100 : HOME_H + 4.6; hg.add(sigil);
  // the home's shell brightens while the agent is in a session there
  const houseDim = col(color).multiplyScalar(0.16), houseLit = col(color).multiplyScalar(0.5);
  // lit windows with a silhouette: bright in a session, dim when idle at home, dark when out
  const win = prototype ? makePrototypeHome(hg, color) : makeWindowShow(color, hash(a.id) + 7);
  if (!inIO && !prototype) for (const sx of [1, -1]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 3.7), new THREE.MeshBasicMaterial({ map: win.tex }));
    w.position.set(sx * 4.56, 9.2, 0); w.rotation.y = sx * Math.PI / 2; hg.add(w);
  }
  // the default profile's control room: a cabin wrapped around the I/O tower's stem, under the dish, with a window on every side
  if (inIO) {
    const RY = 31, RH = 8.4, RW = 11;
    const room = new THREE.Mesh(UNIT_BOX, new THREE.MeshBasicMaterial({ color: col(color).multiplyScalar(0.1) })); room.scale.set(RW, RH, RW); room.position.y = RY; hg.add(room);
    const re = new THREE.LineSegments(UNIT_EDGES, new THREE.LineBasicMaterial({ color })); re.scale.copy(room.scale); re.position.y = RY; hg.add(re);
    for (const y of [RY - 0.5, RY + RH]) { const deck = new THREE.LineSegments(UNIT_EDGES, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }));
      deck.scale.set(RW + 2.4, 0.5, RW + 2.4); deck.position.y = y; hg.add(deck); }
    for (let k = 0; k < 4; k++) {
      const w = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 5.55), new THREE.MeshBasicMaterial({ map: win.tex })), a = k * Math.PI / 2;
      w.position.set(Math.sin(a) * (RW / 2 + 0.06), RY + RH / 2 + 0.2, Math.cos(a) * (RW / 2 + 0.06)); w.rotation.y = a; hg.add(w);
    }
  }
  const avatar = makeAvatar(color); avatar.g.visible = false; scene.add(avatar.g);
  avatar.pick.userData = { type: 'agent', id: a.id }; pickables.push(avatar.pick);
  const tool = makeTool(a.id, color); tool.g.visible = false; scene.add(tool.g);

  const car = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.7, 1.6), new THREE.MeshBasicMaterial({ color }));
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 1.2), new THREE.MeshBasicMaterial({ color: '#06121c' }));
  cabin.position.set(-0.2, 0.55, 0);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.5, 1.6), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  tail.position.set(-1.85, 0, 0);
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 1.2), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  lamp.position.set(1.85, 0, 0);
  car.add(body, cabin, tail, lamp);
  const access = area.world(lx + P / 2, lz);
  const parked = area.world(lx + P / 2 - 2.0, lz, STREET_Y);
  const hover = centre.clone().setY(HOME_H + 6);
  car.position.copy(parked); car.rotation.y = Math.PI / 2 + area.rot; scene.add(car);
  body.userData = { type: 'agent', id: a.id }; pickables.push(body);
  const tag = label(a.name.toUpperCase(), color, 0.9); tag.visible = false; scene.add(tag);
  const drop = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(0, 0, 0), V(0, -1, 0)]),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.4 }));
  drop.visible = false; scene.add(drop);

  const TRAIL = 90;
  const tgeo = new THREE.BufferGeometry();
  const tpos = new Float32Array(TRAIL * 3), tcol = new Float32Array(TRAIL * 3), c = col(color);
  for (let i = 0; i < TRAIL; i++) { parked.toArray(tpos, i * 3); const k = 1 - i / TRAIL; tcol.set([c.r * k, c.g * k, c.b * k], i * 3); }
  tgeo.setAttribute('position', new THREE.BufferAttribute(tpos, 3));
  tgeo.setAttribute('color', new THREE.BufferAttribute(tcol, 3));
  const trail = new THREE.Line(tgeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  trail.frustumCulled = false; scene.add(trail);

  const ag = { ...a, color, centre, door: area.world(lx + (inIO ? 7.8 : 7.8), lz), homeYaw: Math.PI / 2 + area.rot, homeAccess: access, at: access.clone(), parked, hover,
    hg, avatar, tool, sigil, sigilMat, sigilCore, house, houseDim, houseLit, lit: 0, win, nameLabel: name, car, body, trail, tpos, tag, drop, mode: 'home', path: null, s: 0, dest: null, destKey: 'home', destTower: null,
    jobs: [], jobIndex: 0, since: 0, usage: a.usage || {} };
  agents.set(a.id, ag);
  return ag;
}
// A profile that was renamed or deleted leaves the roster: take its home, car and labels out of the city.
function removeAgent(ag) {
  for (const o of [ag.hg, ag.avatar.g, ag.tool.g, ag.car, ag.tag, ag.drop, ag.trail]) scene.remove(o);
  for (const o of [ag.body, ag.avatar.pick]) { const i = pickables.indexOf(o); if (i >= 0) pickables.splice(i, 1); }
  agents.delete(ag.id);
}

function driveTo(ag, key, tower) {
  if (ag.destKey === key) return;
  ag.destKey = key; ag.destTower = tower || null;
  const pos = ag.car.position.clone(), pts = [pos];
  if (pos.y > STREET_Y + 0.5) pts.push(ag.at.clone().setY(pos.y));         // come back over the road, then set down
  const goal = tower ? tower.world.clone() : ag.homeAccess.clone();
  for (const p of routeWorld(ag.at, goal)) pts.push(p.setY(STREET_Y));
  if (tower) {
    if (pts.length > 2) pts.pop();                        // stop at the kerb beside the stack, not inside it
    ag.dest = pts[pts.length - 1].clone();
  } else if (key === 'hover') { pts.push(goal.clone().setY(ag.hover.y), ag.hover.clone()); ag.dest = ag.hover.clone(); }
  else { pts.push(ag.parked.clone()); ag.dest = ag.parked.clone(); }
  ag.at = goal.clone();
  ag.path = makePath(pts); ag.s = 0; ag.mode = 'flying';
}

const _dir = V(0, 0, 0), _look = V(0, 0, 0);
function stepAgent(ag, dt, t) {
  // an agent with several running cards shuttles between them
  if (ag.jobs.length) {
    if (t - ag.since > 26 && ag.mode !== 'flying') { ag.jobIndex++; ag.since = t; }
    const job = ag.jobs[ag.jobIndex % ag.jobs.length];
    const tw = towers.get(`${job.board}:${job.task}`);
    if (tw) driveTo(ag, tw.key, tw);
  } else driveTo(ag, 'home');

  if (ag.mode === 'flying' && ag.path) {
    ag.s = Math.min(ag.path.len, ag.s + (replay ? 130 : 36) * dt);
    pathAt(ag.path, ag.s, ag.car.position, _dir);
    if (_dir.x * _dir.x + _dir.z * _dir.z > 1e-4) ag.car.rotation.set(0, Math.atan2(-_dir.z, _dir.x), 0);
    if (ag.s >= ag.path.len) { ag.mode = ag.destKey === 'home' ? 'home' : ag.destKey === 'hover' ? 'chatting' : 'working'; ag.since = t; }
  } else if (ag.mode === 'working' && ag.dest) {
    ag.car.position.lerp(ag.dest, 0.2);
  } else if (ag.mode === 'chatting') {
    ag.car.position.set(ag.hover.x, ag.hover.y + Math.sin(t * 1.6) * 0.8, ag.hover.z); ag.car.rotation.set(0, t * 0.6, 0);
  } else if (ag.mode === 'home') {
    ag.car.position.lerp(ag.parked, 0.15); ag.car.rotation.set(0, ag.homeYaw, 0);
  }
  ag.body.material.color.set(ag.color).multiplyScalar(ag.mode === 'home' ? 0.35 : 1);
  ag.tpos.copyWithin(3, 0, ag.tpos.length - 3);
  ag.car.position.toArray(ag.tpos, 0);
  ag.trail.geometry.attributes.position.needsUpdate = true;
  const out = ag.mode !== 'home', tw = ag.destTower;
  const atWork = ag.mode === 'working' && tw && towers.get(tw.key) === tw && tw.g.visible;
  ag.avatar.g.visible = ag.tool.g.visible = !!atWork;
  if (atWork) {       // out of the car and standing on the stack, tool running
    ag.avatar.g.position.set(tw.world.x, tw.h, tw.world.z); ag.avatar.g.rotation.y = t * 0.5 + (hash(ag.id) % 6); ag.avatar.disc.rotation.z = t * 4;
    ag.tool.g.position.set(tw.world.x, 0, tw.world.z); ag.tool.g.rotation.y = tw.d.area.rot; ag.tool.step(t, tw.h);
  }
  ag.tag.visible = out; ag.drop.visible = out && !atWork;
  if (out) {
    if (atWork) ag.tag.position.set(tw.world.x, tw.h + 8.5, tw.world.z); else { ag.tag.position.copy(ag.car.position); ag.tag.position.y += 5; }
    ag.drop.position.copy(ag.car.position); ag.drop.scale.y = Math.max(0.01, ag.car.position.y);
  }
  const inSession = !out && ag.state === 'chatting', k = out ? 0.12 : inSession ? 1 : 0.6;
  ag.sigil.rotation.y += dt * (out ? 0 : inSession ? 2.6 : 0.2); ag.sigil.rotation.x = inSession ? Math.sin(t * 1.3) * 0.4 : 0;
  ag.sigil.scale.setScalar(inSession ? 1 + Math.sin(t * 4) * 0.12 : 1);
  ag.sigilMat.opacity = k; ag.sigilCore.opacity = k * 0.25;
  ag.lit += ((inSession ? 1 : 0) - ag.lit) * Math.min(1, dt * 3);
  ag.house.material.color.lerpColors(ag.houseDim, ag.houseLit, ag.lit * (0.75 + Math.sin(t * 3) * 0.25));
  if (out || ag.centre.distanceToSquared(camera.position) < 170 * 170) ag.win.step(dt, out, inSession);   // only animate windows near the camera
  ag.nameLabel.material.color.setScalar(out ? 0.22 : 1);      // the name over an empty home is dimmed
}

// ---------------------------------------------------------------- sync with the server
let state = null, firstSync = true;
const seenEvents = new Set();

let pollCount = 0;
const fmtTokens = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);
function apply(s) {
  state = s;
  agentNames = new Map(s.agents.map(a => [a.id, a.name]));
  $('brand-sub').textContent = (s.brand ? s.brand.toUpperCase() + ' · ' : '') + 'LIVE';
  // districts
  const before = districts.size;
  s.boards.forEach((b, i) => { if (!districts.has(b.slug)) makeDistrict(b, i, s.boards.length); });
  if (districts.size !== before) connectAreas();
  const live = new Set(); let moved = false;
  let work = 0, queue = 0, blocked = 0, done = 0, merge = 0;
  for (const b of s.boards) {
    const d = districts.get(b.slug);
    for (const card of b.cards) {
      const key = `${b.slug}:${card.id}`; live.add(key);
      let t = towers.get(key);
      if (!t) t = addTower(d, card);
      else if (t.card.status !== card.status || lookOf(t.card) !== lookOf(card)) {
        const was = t.card.status; t.card = card; styleTower(t);
        if (!firstSync && card.status === 'done' && was !== 'done') pulse(towerTop(t), d.color);
        if (!firstSync && card.status === 'blocked') pulse(towerTop(t), awaitsMerge(card) ? '#ffe08a' : '#ff2d55');
      } else if (t) t.card = card;
      if (t && t.placeKey !== placeKeyOf(d, card)) {
        const old = t.world.clone(); placeTower(t); moved = true;
        // a card that moves to its folder dissolves where it stood and is surveyed and built again at the new lot
        if (!firstSync && t.card.status !== 'none' && old.distanceToSquared(t.world) > 1) { ripple(old, d.color); startBuild(t, 1); }
      }
    }
    const c = b.counts || {};
    const nMerge = b.cards.filter(awaitsMerge).length; merge += nMerge;
    work += c.running || 0; blocked += Math.max(0, (c.blocked || 0) - nMerge); done += b.done_today || 0;
    queue += (c.todo || 0) + (c.ready || 0) + (c.scheduled || 0) + (c.review || 0);
    const openCount = b.cards.filter(x => x.status !== 'done').length;
    setHistory(d, Math.min(Math.round(Math.sqrt(b.done_total || 0) * 3.2), d.lots.length));
    const text = `${openCount} OPEN · ${b.done_total || 0} BUILT`;
    if (text !== d.subText) {
      d.subText = text; d.group.remove(d.sub);
      d.sub = label(text, d.color, 1.1, 400, true); d.sub.position.set(0, d.subY, 0); d.group.add(d.sub);
    }
    setGateText(d, b.cards.filter(c => c.status === 'review').length, nMerge);
  }
  for (const t of [...towers.values()]) if (!live.has(t.key)) removeTower(t);
  if (moved) rebuildBridges();

  // agents
  s.agents.forEach((a, i) => { if (!agents.has(a.id)) makeAgent(a, i, s.agents.length); });
  if (!replay) { const roster = new Set(s.agents.map(a => a.id)); for (const ag of [...agents.values()]) if (!roster.has(ag.id)) removeAgent(ag); }
  let ioN = 0;
  for (const a of s.agents) {
    const ag = agents.get(a.id); ag.jobs = a.runs || []; ag.state = a.state; ag.usage = a.usage || {};
    const total = ag.usage.total || 0, tg = ag.usage.telegram_at || 0;
    if (!replay && ag.lastTotal != null) {
      if (tg > (ag.lastTg || 0)) {            // a Telegram message came in for this agent: one large pulse in, a reply pulse back
        io.arrive(1.5); io.message(); sendMessage(io.door, ag.door, '#ffffff', 0.9 + ioN * 0.3, 2.6); sendMessage(ag.door, io.door, '#ffe08a', 3.2 + ioN * 0.3, 1.8); ioN++;
      } else if (total > ag.lastTotal) {      // tokens flowed: small pulses
        io.arrive(0.6); sendMessage(io.door, ag.door, '#19e6ff', 0.6 + ioN * 0.3, 0.55); sendMessage(ag.door, io.door, '#ffb020', 1.8 + ioN * 0.3, 0.55); ioN++;
      }
    }
    ag.lastTg = tg;
    ag.lastTotal = total;
  }
  power.feed(s.agents);
  pollCount++;
  io.set(fmtTokens(s.agents.reduce((p, a) => p + (a.usage?.total || 0), 0)) + ' TOKENS · 24H');

  // events: pulses for fresh completions, rain text, feed
  let fresh = 0;
  for (const e of s.events) {
    if (seenEvents.has(e.id)) continue; seenEvents.add(e.id);
    if (firstSync) continue;
    const t = towers.get(`${e.board}:${e.task}`);
    if (t && e.kind === 'claimed') pulse(towerTop(t), '#ffffff');
    messageFor(e, (fresh++ % 8) * 0.35);
  }
  rain.feed(s.events.map(e => `${KIND_TEXT[e.kind] || e.kind} ${e.title}`).filter(Boolean));
  renderHud(s, { work, queue, blocked, done, merge });
  firstSync = false;
  // towers settle before bridges are measured
  setTimeout(rebuildBridges, 1600);
}

let polling = false;
async function poll() {
  if (replay || polling) return;        // one request at a time: a slow answer must not pile more requests onto the server
  polling = true;
  try {
    const fresh = await api.state();
    if (dead || replay) return;
    apply(fresh);
    $('err').style.display = 'none';
    // the server hands out its last good state while a refresh is slow, so the clock shows the data's own time
    const age = Date.now() / 1000 - fresh.at, at = new Date(fresh.at * 1000).toLocaleTimeString([], { hour12: false });
    $('c-sync').textContent = (age > 20 ? 'SLOW · DATA FROM ' : 'SYNCED ') + at;
  } catch (e) {
    $('err').style.display = 'block';
    window.__lastErr = e.stack;
    $('err').textContent = 'DATA LINK LOST · ' + e.message + ' · RETRYING';
  } finally { polling = false; }
}

// ---------------------------------------------------------------- power companies: the model providers that feed the city
// Each provider is a power station on the far side of the city. While an agent is spending tokens, a lit line runs from
// its provider's station to wherever the agent is working: it lights the board's own traces along the streets and trunk roads, then rises up the stack to the agent.
const power = (() => {
  const SITES = [
    { id: 'anthropic', name: 'ANTHROPIC POWER', color: '#ff9a5c', ang: 156 },
    { id: 'openai', name: 'OPENAI POWER', color: '#6dffc4', ang: 204 },
    { id: 'xai', name: 'XAI POWER', color: '#e6efff', ang: 110 },
    { id: 'other', name: 'OTHER PROVIDERS', color: '#b98cff', ang: 250 },
  ];
  const MAST = 46, RAD = 22, GROUND = 0.24;
  const stations = new Map();
  for (const s of SITES) {
    const g = new THREE.Group(), a = s.ang * Math.PI / 180; g.position.set(Math.sin(a) * 300, 0, Math.cos(a) * 300); g.rotation.y = a; scene.add(g);
    const v2 = pts => pts.map(([x, y]) => new THREE.Vector2(x, y));
    const pad = wire(new THREE.CylinderGeometry(RAD - 3, RAD - 2, 1.2, 6), s.color, 0.08); pad.position.y = 0.6; g.add(pad);
    // two cooling towers, a turbine hall and a transformer yard around the mast the lines leave from
    for (const sx of [-1, 1]) { const tw = wire(new THREE.LatheGeometry(v2([[6.2, 0], [4.6, 8], [3.9, 14], [4.4, 20], [5, 22]]), 14), s.color, 0.06, 20); tw.position.set(sx * 9.5, 1.2, -6); g.add(tw); }
    const hall = wire(new THREE.BoxGeometry(15, 7, 7), s.color, 0.08); hall.position.set(0, 4.7, 8); g.add(hall);
    for (let k = -2; k <= 2; k++) { const tr = wire(new THREE.BoxGeometry(1.6, 3, 1.6), s.color, 0.1); tr.position.set(k * 3.2, 2.7, 14.5); g.add(tr); }
    const mast = wire(new THREE.CylinderGeometry(0.5, 2.2, MAST, 4, 5), s.color, 0.05, 1); mast.position.y = 1.2 + MAST / 2; g.add(mast);
    for (const y of [MAST * 0.62, MAST * 0.8]) { const armG = wire(new THREE.BoxGeometry(10 - (y > MAST * 0.7 ? 3 : 0), 0.5, 0.5), s.color, 0.3); armG.position.y = y; g.add(armG); }
    const coreMat = new THREE.MeshBasicMaterial({ color: s.color, transparent: true, fog: false });
    const core = new THREE.Mesh(new THREE.SphereGeometry(1.5, 14, 10), coreMat); core.position.y = MAST + 2.2; g.add(core);
    const steamMat = new THREE.MeshBasicMaterial({ color: s.color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const steam = [-1, 1].map(sx => { const m = new THREE.Mesh(new THREE.CylinderGeometry(6.4, 4.6, 16, 14, 1, true), steamMat); m.position.set(sx * 9.5, 31, -6); g.add(m); return m; });
    const name = label(s.name, s.color, 1.5, 0, true); name.position.y = MAST + 13; g.add(name);
    stations.set(s.id, { ...s, g, core, coreMat, steamMat, steam, name, sub: null, subText: '', tokens: 0, draw: 0, glow: 0, out: V(0, 0, 0), land: null });
  }
  const setSub = (st, text) => { if (text === st.subText) return; st.subText = text; if (st.sub) st.g.remove(st.sub);
    st.sub = label(text, st.color, 0.85, 420, true); st.sub.position.y = MAST + 7.5; st.g.add(st.sub); };
  // a live feed is a bundle of three board traces lit in the provider's colour, with charge running along it toward the work
  const traceMat = color => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -60,
    uniforms: { uTime: timeUniform, uColor: { value: col(color) }, uOpacity: { value: 0 }, uPhase: { value: 0 }, ...fogUniforms() },
    vertexShader: `attribute vec2 aRoad; varying vec2 vR; varying float vDepth;
      void main() { vR = aRoad; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec2 vR; varying float vDepth; uniform float uTime; uniform vec3 uColor; uniform float uOpacity; uniform float uPhase; ${GLSL_FOG}
      float strip(float d, float w) { float aa = fwidth(d) * 1.5 + 1e-4; return (1.0 - smoothstep(w, w + aa, abs(d))) * min(1.0, 2.0 * w / aa); }
      void main() {
        float d = vR.x, lanes = strip(d, 0.2) + strip(d - 0.85, 0.15) + strip(d + 0.85, 0.15);
        float glow = exp(-d * d * 1.1) * 0.3;
        float f = fract((vR.y - uTime * 46.0) / 58.0 + uPhase), charge = smoothstep(0.72, 1.0, f) * (1.0 - smoothstep(0.985, 1.0, f));
        vec3 o = uColor * (lanes * 0.75 + glow) + mix(uColor, vec3(1.0), 0.7) * charge * (lanes * 2.4 + glow);
        gl_FragColor = vec4(o * exp(-uFog * uFog * vDepth * vDepth) * uOpacity, 1.0);
      }`,
  });
  // a flat ribbon along a ground path, mitred at the corners
  const ribbon = (pts, HALF = 1.05, off = 0) => {
    const pos = [], road = [], idx = []; let along = 0;
    pts.forEach((p, i) => {
      const q = pts[Math.min(pts.length - 1, i + 1)], o = pts[Math.max(0, i - 1)];
      const a = V(p.x - o.x, 0, p.z - o.z), b = V(q.x - p.x, 0, q.z - p.z); if (a.lengthSq() < 1e-6) a.copy(b); if (b.lengthSq() < 1e-6) b.copy(a);
      a.normalize(); b.normalize();
      const n = V(-(a.z + b.z), 0, a.x + b.x); if (n.lengthSq() < 1e-6) n.set(-a.z, 0, a.x); n.normalize();
      const w = HALF / Math.max(0.5, n.x * -a.z + n.z * a.x);              // widen at a corner so the lanes keep their width
      if (i) along += p.distanceTo(o);
      const sh = i && i < pts.length - 1 ? off * w / HALF : 0;       // the two ends stay on the station and on the work; the run between shifts to its own lane
      pos.push(p.x + n.x * (sh + w), GROUND, p.z + n.z * (sh + w), p.x + n.x * (sh - w), GROUND, p.z + n.z * (sh - w)); road.push(HALF, along, -HALF, along);
      if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('aRoad', new THREE.Float32BufferAttribute(road, 2)); geo.setIndex(idx);
    return geo;
  };
  // the way the power takes: a short feeder trace from the station to the nearest street corner, then the streets and trunk roads to the work
  const route = (st, to) => {
    const a = st.out, land = st.land || a, dx = land.x - a.x, dz = land.z - a.z, m = Math.min(Math.abs(dx), Math.abs(dz));
    const raw = [a, V(a.x + Math.sign(dx) * m, 0, a.z + Math.sign(dz) * m), land, ...routeWorld(land, to)], pts = [];
    for (const p of raw) if (!pts.length || (p.x - pts[pts.length - 1].x) ** 2 + (p.z - pts[pts.length - 1].z) ** 2 > 0.3) pts.push(p);
    return pts;
  };
  const RISER_GEO = new THREE.CylinderGeometry(0.28, 0.28, 1, 6, 1, true).translate(0, 0.5, 0), VIA_GEO = new THREE.TorusGeometry(1.9, 0.3, 6, 24).rotateX(Math.PI / 2);
  // feeds that share a road run side by side: every live feed and data link gets its own lane, the first one down the middle
  const LANE = 2.2, laneOf = new Map();
  const assignLanes = () => {
    const live = [];
    for (const [id, l] of lines) if (l.on) live.push('p:' + id);
    for (const [id, l] of links) if (l.on) live.push('d:' + id);
    live.sort(); laneOf.clear();
    live.forEach((k, i) => laneOf.set(k, (i % 2 ? 1 : -1) * Math.ceil(i / 2) * LANE));
  };
  // a data link: one thin dashed trace in the agent's colour from the I/O tower to a home, while a message session runs there
  const dataMat = color => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -70,
    uniforms: { uTime: timeUniform, uColor: { value: col(color) }, uOpacity: { value: 0 }, uPhase: { value: 0 }, ...fogUniforms() },
    vertexShader: `attribute vec2 aRoad; varying vec2 vR; varying float vDepth;
      void main() { vR = aRoad; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec2 vR; varying float vDepth; uniform float uTime; uniform vec3 uColor; uniform float uOpacity; uniform float uPhase; ${GLSL_FOG}
      void main() {
        float d = abs(vR.x), aa = fwidth(d) * 1.5 + 1e-4, lane = (1.0 - smoothstep(0.3, 0.3 + aa, d)) * min(1.0, 0.6 / aa);
        float f = fract((vR.y - uTime * 34.0) / 9.0 + uPhase), dash = smoothstep(0.0, 0.08, f) * (1.0 - smoothstep(0.5, 0.58, f));       // packets heading for the home
        vec3 o = uColor * (lane * 0.7 + exp(-d * d * 2.0) * 0.25) + mix(uColor, vec3(1.0), 0.5) * dash * (lane * 2.6 + exp(-d * d * 2.0) * 0.6);
        gl_FragColor = vec4(o * exp(-uFog * uFog * vDepth * vDepth) * uOpacity, 1.0);
      }`,
  });
  const MESSAGE_SOURCES = new Set(['telegram', 'api_server', 'a2a', 'webhook', 'oneshot', 'cli']);     // someone outside sent something in; scheduled and card runs did not
  const links = new Map();      // agent id -> { mesh, via, glow, k }
  const stepLinks = (t, dt) => {
    for (const ag of agents.values()) {
      const on = !replay && ag.id !== 'default' && ag.mode === 'home' && ag.state === 'chatting' && MESSAGE_SOURCES.has(ag.usage?.last_source);
      let l = links.get(ag.id); if (!l && !on) continue;
      if (!l) {
        const pts = []; for (const p of routeWorld(io.door, ag.door)) if (!pts.length || (p.x - pts[pts.length - 1].x) ** 2 + (p.z - pts[pts.length - 1].z) ** 2 > 0.3) pts.push(p);
        const glow = new THREE.MeshBasicMaterial({ color: ag.color, transparent: true, opacity: 0, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
        l = { mesh: new THREE.Mesh(new THREE.BufferGeometry(), dataMat(ag.color)), via: new THREE.Mesh(VIA_GEO, glow), glow, k: 0, pts, off: null, on: false };
        l.via.position.set(ag.door.x, GROUND, ag.door.z); l.via.scale.setScalar(0.7);
        for (const m of [l.mesh, l.via]) { m.frustumCulled = false; scene.add(m); }
        links.set(ag.id, l);
      }
      l.on = on; l.k = Math.max(0, Math.min(1, l.k + (on ? dt : -dt) / 0.8));
      const off = laneOf.get('d:' + ag.id);
      if (on && off != null && off !== l.off && l.pts.length > 1) { l.off = off; l.mesh.geometry.dispose(); l.mesh.geometry = ribbon(l.pts, 0.7, off); l.mesh.material.uniforms.uPhase.value = Math.abs(off) * 0.17 + (off > 0 ? 0.5 : 0); }
      l.mesh.visible = l.via.visible = l.k > 0; l.mesh.material.uniforms.uOpacity.value = l.k; l.glow.opacity = l.k * (0.6 + Math.sin(t * 5) * 0.2);
    }
  };
  const lines = new Map();      // agent id -> line
  const lineFor = ag => {
    let l = lines.get(ag.id); if (l) return l;
    const glow = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
    l = { mesh: new THREE.Mesh(new THREE.BufferGeometry(), traceMat('#ffffff')), riser: new THREE.Mesh(RISER_GEO, glow), via: new THREE.Mesh(VIA_GEO, glow), glow,
      to: V(0, -999, 0), st: null, k: 0, off: null, on: false };
    for (const m of [l.mesh, l.riser, l.via]) { m.frustumCulled = false; m.visible = false; scene.add(m); }
    lines.set(ag.id, l); return l;
  };
  const _to = V(0, 0, 0);
  const target = ag => {        // where the agent is spending: on the card's stack, in the air on the way, or at home in a chat
    if (ag.mode === 'working' && ag.destTower) return _to.copy(towerTop(ag.destTower, 2.5));
    if (ag.mode === 'flying') return _to.copy(ag.car.position);
    if (ag.id === 'default' && ag.mode === 'home') return _to.copy(ag.centre).setY(31);       // up the stem to the control room
    return _to.copy(ag.hover);
  };
  return {
    stations,
    // move each station outward until it stands clear of every city and trunk road; returns the ground it claims
    place(inArea, nearRoad) {
      const claims = [];
      for (const st of stations.values()) {
        const a = st.ang * Math.PI / 180; let rad = 285, v = V(0, 0, 0);
        for (let i = 0; i < 16; i++, rad += 14) {
          v.set(Math.sin(a) * rad, 0, Math.cos(a) * rad);
          if (!nearRoad(v, RAD + 8) && ![[0, 0], [RAD, 0], [-RAD, 0], [0, RAD], [0, -RAD]].some(([dx, dz]) => inArea(V(v.x + dx, 0, v.z + dz)))) break;
        }
        st.g.position.copy(v); const k = 1 - (RAD - 2) / v.length(); st.out.set(v.x * k, 0, v.z * k);       // the feed leaves from the edge of the pad that faces the city
        const ar = areaAt(st.out); st.land = ar ? ar.world(...ar.nodeLocal(ar.nearestNode(ar.local(st.out).x, ar.local(st.out).z))) : null; claims.push({ v: v.clone(), R: RAD + 4 });
      }
      return claims;
    },
    feed(list) {
      for (const st of stations.values()) st.tokens = st.usd = 0;
      for (const a of list) {
        for (const [k, n] of Object.entries(a.usage?.providers || {})) (stations.get(k) || stations.get('other')).tokens += n;
        for (const [k, n] of Object.entries(a.usage?.cost_providers || {})) (stations.get(k) || stations.get('other')).usd += n;
      }
      for (const st of stations.values()) setSub(st, !st.tokens ? 'STANDING BY' : unit === 'usd' ? `ABOUT ${fmtUsd(st.usd)} · 24H` : fmtTokens(st.tokens) + ' TOKENS · 24H');
    },
    step(t, dt) {
      assignLanes(); stepLinks(t, dt);
      for (const st of stations.values()) st.draw = 0;
      for (const ag of agents.values()) {
        const st = stations.get(ag.usage?.provider) || stations.get('other');
        // power follows card work; an agent at home in a chat draws no line, except the default profile, whose sessions light the I/O tower
        const on = !replay && !!ag.usage?.provider && ((ag.state === 'working' && ag.jobs.length > 0) || (ag.id === 'default' && ag.state === 'chatting'));
        const l = lines.get(ag.id) || (on ? lineFor(ag) : null); if (!l) continue;
        l.on = on; const off = laneOf.get('p:' + ag.id) ?? 0;
        l.k = Math.max(0, Math.min(1, l.k + (on ? dt : -dt) / 0.8));
        if (l.k <= 0) { l.mesh.visible = l.riser.visible = l.via.visible = false; continue; }
        if (on) {
          st.draw++;
          const to = target(ag);
          if (l.st !== st || l.off !== off || l.to.distanceToSquared(to) > (ag.mode === 'flying' ? 9 : 0.25)) {       // the work moved: light a new way through the board
            l.st = st; l.to.copy(to); l.off = off;
            l.mesh.geometry.dispose(); l.mesh.geometry = ribbon(route(st, to), 1.05, off); l.mesh.material.uniforms.uPhase.value = Math.abs(off) * 0.17 + (off > 0 ? 0.5 : 0);
            l.mesh.material.uniforms.uColor.value.set(st.color); l.glow.color.set(st.color);
            l.via.position.set(to.x, GROUND, to.z); l.riser.position.set(to.x, GROUND, to.z); l.riser.scale.y = Math.max(0.01, to.y - GROUND);
          }
        }
        const o = l.k * (0.85 + Math.sin(t * 7 + l.to.x) * 0.1);
        l.mesh.visible = l.riser.visible = l.via.visible = true; l.mesh.material.uniforms.uOpacity.value = o; l.glow.opacity = o * 0.9;
        l.via.scale.setScalar(1 + Math.sin(t * 5) * 0.12);
      }
      for (const st of stations.values()) {
        st.glow += ((st.draw ? 1 : st.tokens ? 0.35 : 0.08) - st.glow) * Math.min(1, dt * 2);
        st.coreMat.opacity = Math.min(1, st.glow + (st.draw ? Math.sin(t * 6) * 0.2 : 0)); st.core.scale.setScalar(1 + st.draw * 0.25 + (st.draw ? Math.sin(t * 6) * 0.15 : 0));
        st.steamMat.opacity = st.draw ? 0.1 + Math.sin(t * 1.3) * 0.03 : st.tokens ? 0.035 : 0;
        st.steam.forEach((m, i) => { m.rotation.y = t * 0.2 * (i ? 1 : -1); });
      }
    },
  };
})();

// ---------------------------------------------------------------- HUD
// Hermes session sources, in plain words ("oneshot" = one prompt sent from the command line, answered, then closed)
const SOURCE_NAMES = { oneshot: 'single-prompt', api_server: 'API', a2a: 'agent-to-agent', cron: 'scheduled', kanban: 'card', telegram: 'Telegram', cli: 'terminal', webhook: 'webhook' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function cardOf(board, id) { return state?.boards.find(b => b.slug === board)?.cards.find(c => c.id === id); }
const nameOf = id => id === 'you' ? 'YOU' : (agentNames.get(id) || id || 'unknown').toUpperCase();
let blockedOpen = false, blockedSig = '';
const CI_LOOK = { fail: ['#ff5c7a', 'CI FAILING'], run: ['#ffb000', 'CI RUNNING'], pass: ['#39ffb6', 'CI PASSING'] };
const ciText = ci => ci.state === 'fail' ? `failing · ${ci.failed.join(', ')}` : ci.state === 'run' ? `running · ${ci.pending} of ${ci.total} checks left` : `passing · ${ci.total} checks`;
const ciChip = ci => ci && CI_LOOK[ci.state] ? ` <i class="ci" style="color:${CI_LOOK[ci.state][0]}" title="${esc(ci.ref + ' · ' + ciText(ci))}">● ${CI_LOOK[ci.state][1]}</i>` : '';
function renderBlocked(s) {
  const rows = [];
  for (const b of s.boards) for (const c of b.cards) if (c.status === 'blocked' && !awaitsMerge(c)) rows.push({ b, c, k: c.blocker || { kind: 'unknown', by: ['unknown'] } });
  const rank = { you: 0, agent: 1, cards: 2, parked: 3, unknown: 4 };
  rows.sort((p, q) => rank[p.k.kind] - rank[q.k.kind] || p.b.name.localeCompare(q.b.name));
  const tally = new Map();
  for (const r of rows) for (const who of r.k.by) tally.set(who, (tally.get(who) || 0) + 1);
  const summary = [...tally].sort((p, q) => (q[0] === 'you') - (p[0] === 'you') || q[1] - p[1]).map(([w, n]) => `${nameOf(w)} ${n}`).join(' · ');
  const sig = JSON.stringify(rows.map(r => [r.c.id, r.k, r.c.ci?.state])) + blockedOpen; if (sig === blockedSig) return; blockedSig = sig;
  const why = k => k.kind === 'you' ? 'needs your input' : k.kind === 'cards' ? `waiting on ${k.count} card${k.count > 1 ? 's' : ''} of ${k.by.map(nameOf).join(', ')}`
    : k.kind === 'parked' ? `parked at creation by ${nameOf(k.by[0])}` : k.kind === 'agent' ? `blocked by ${nameOf(k.by[0])}` : 'no blocker recorded';
  $('blocked').innerHTML = `<h4 id="b-head">${blockedOpen ? '▾' : '▸'} BLOCKED · ${rows.length} · BY ${esc(summary || 'NOBODY')}</h4>` + (blockedOpen ? rows.map(r =>
    `<div class="bl ${r.k.kind}" data-key="${esc(r.b.slug + ':' + r.c.id)}"><b>${esc(r.b.name)}</b>${esc(r.c.title)}<small>${esc(why(r.k))}${ciChip(r.c.ci)}</small></div>`).join('') : '');
}
$('blocked').addEventListener('click', e => {
  if (e.target.closest('#b-head')) { blockedOpen = !blockedOpen; if (state) renderBlocked(state); return; }
  const row = e.target.closest('.bl'), t = row && towers.get(row.dataset.key); if (!t) return;
  // look at the card's stack
  const d = t.world.clone().sub(controls.target); controls.target.add(d); camera.position.copy(t.world).add(V(26, 24, 26)); controls.autoRotate = false; follow = null;
  pulse(towerTop(t), '#ff2d55');
});
// ---- what has been waiting, and for how long: an age meter, the longest waits, and an hourglass over each of those stacks
const WAIT_AGES = [[86400, '<1D', '#19e6ff'], [3 * 86400, '1-3D', '#ffe14a'], [7 * 86400, '3-7D', '#ff9a3c'], [Infinity, '7D+', '#ff3a5e']];
const WAIT_FULL = 7 * 86400, WAIT_MARKS = 5;
const waitBand = age => WAIT_AGES.findIndex(b => age < b[0]);
const fmtWait = s => s < 3600 ? Math.max(1, Math.round(s / 60)) + 'M' : s < 86400 ? Math.floor(s / 3600) + 'H' : Math.floor(s / 86400) + 'D ' + Math.floor(s % 86400 / 3600) + 'H';
// an hourglass whose sand has run from the top bulb to the bottom one by `frac`
function drawHourglass(g, w, h, frac, color) {
  const m = w * 0.14, top = h * 0.08, bot = h * 0.92, mid = h / 2, nk = w * 0.06;
  const bulb = () => { g.beginPath(); g.moveTo(m, top); g.lineTo(w - m, top); g.lineTo(w / 2 + nk, mid); g.lineTo(w - m, bot); g.lineTo(m, bot); g.lineTo(w / 2 - nk, mid); g.closePath(); };
  g.clearRect(0, 0, w, h); g.save(); bulb(); g.clip(); g.fillStyle = color;
  const half = mid - top - h * 0.04, up = half * (1 - frac), down = half * frac;
  g.fillRect(0, mid - up, w, up); g.fillRect(0, bot - down, w, down);
  if (frac < 1) g.fillRect(w / 2 - w * 0.025, mid, w * 0.05, bot - mid);
  g.restore(); g.strokeStyle = color; g.lineWidth = Math.max(1.5, w * 0.07); g.lineJoin = 'round'; bulb(); g.stroke();
  g.beginPath(); g.moveTo(m * 0.4, top); g.lineTo(w - m * 0.4, top); g.moveTo(m * 0.4, bot); g.lineTo(w - m * 0.4, bot); g.stroke();
}
const hourglassSvg = (frac, color) => { const u = 5 * (1 - frac), d = 5 * frac;
  return `<svg width="12" height="16" viewBox="0 0 12 16"><path d="M2 1.5H10L6.6 8 10 14.5H2L5.4 8Z" fill="none" stroke="${color}" stroke-width="1.2" stroke-linejoin="round"/>`
    + `<path d="M${6 - u * 0.62} ${7.2 - u}H${6 + u * 0.62}L6 7.2Z" fill="${color}"/><path d="M${6 - 3.2} 14H${6 + 3.2}L${6 + 3.2 - d * 0.5} ${14 - d}H${6 - 3.2 + d * 0.5}Z" fill="${color}"/>`
    + `<path d="M1 1.5H11M1 14.5H11" stroke="${color}" stroke-width="1.2"/></svg>`; };
const waitMarks = Array.from({ length: WAIT_MARKS }, () => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 88;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  s.scale.set(3.6, 4.95, 1); s.visible = false; scene.add(s);
  return { s, c, tex, key: null, sig: '' };
});
function stepWaitMarks(t) {
  waitMarks.forEach((m, i) => {
    const tw = m.key && towers.get(m.key);
    if (!tw || !tw.g.visible || replay) { m.s.visible = false; return; }
    m.s.visible = true; m.s.position.copy(towerTop(tw)); m.s.position.y += 5.5 + Math.sin(t * 1.3 + i) * 0.5;
  });
}
let waitingOpen = false, waitingSig = '';
function renderWaiting(s) {
  const now = s.at || Date.now() / 1000, rows = [];
  for (const b of s.boards) for (const c of b.cards) if (c.waiting_since && c.status !== 'done') rows.push({ b, c, age: Math.max(0, now - c.waiting_since) });
  rows.sort((p, q) => q.age - p.age);
  waitMarks.forEach((m, i) => {
    const r = rows[i]; m.key = r ? r.b.slug + ':' + r.c.id : null;
    const frac = r ? Math.min(1, r.age / WAIT_FULL) : 0, color = r ? WAIT_AGES[waitBand(r.age)][2] : '', sig = color + frac.toFixed(2);
    if (r && sig !== m.sig) { m.sig = sig; drawHourglass(m.c.getContext('2d'), m.c.width, m.c.height, frac, color); m.tex.needsUpdate = true; }
  });
  const bands = WAIT_AGES.map(() => 0); for (const r of rows) bands[waitBand(r.age)]++;
  $('t-waiting').textContent = rows.length || '';
  const shown = rows.slice(0, waitingOpen ? 14 : 4);
  const sig = JSON.stringify([bands, waitingOpen, shown.map(r => [r.c.id, fmtWait(r.age)])]); if (sig === waitingSig) return; waitingSig = sig;
  $('waiting').innerHTML = `<h4 id="w-head" title="Show more or fewer cards">${waitingOpen ? '▾' : '▸'} WAITING · ${rows.length} CARDS${rows.length ? ' · LONGEST ' + fmtWait(rows[0].age) : ''}</h4>`
    + (rows.length ? `<div class="wm">${bands.map((n, i) => n ? `<i style="flex:${n};background:${WAIT_AGES[i][2]}" title="${n} waiting ${WAIT_AGES[i][1]}"></i>` : '').join('')}</div>`
      + `<div class="wk">${bands.map((n, i) => `<span style="color:${WAIT_AGES[i][2]}">${WAIT_AGES[i][1]}<b>${n}</b></span>`).join('')}</div>` : '')
    + shown.map(r => { const color = WAIT_AGES[waitBand(r.age)][2];
      return `<div class="wr" data-key="${esc(r.b.slug + ':' + r.c.id)}" title="${esc(r.c.status)}">${hourglassSvg(Math.min(1, r.age / WAIT_FULL), color)}<b>${esc(r.b.name)}</b><span>${esc(r.c.title)}</span><em style="color:${color}">${fmtWait(r.age)}</em></div>`; }).join('');
}
// ---- what is held up behind what: every waiting card downstream of a card, through the boards' dependency links
const WAITING_STATUS = new Set(['blocked', 'todo', 'ready', 'triage']);
let holds = new Map();        // tower key -> keys of the waiting cards behind it
function computeHolds(s) {
  holds = new Map();
  const kids = new Map(), by = new Map();       // across every board: a card and what waits on it can be shown in different cities
  for (const b of s.boards) for (const c of b.cards) by.set(c.id, { c, key: b.slug + ':' + c.id });
  for (const { c } of by.values()) for (const p of c.parents || []) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(c.id); }
  for (const { c, key } of by.values()) {
    if (!kids.has(c.id) || c.status === 'done') continue;
    const seen = new Set(), stack = [...kids.get(c.id)];
    while (stack.length) { const k = stack.pop(); if (seen.has(k)) continue; seen.add(k); stack.push(...(kids.get(k) || [])); }
    const held = [...seen].filter(k => WAITING_STATUS.has(by.get(k)?.c.status)).map(k => by.get(k).key);
    if (held.length) holds.set(key, held);
  }
}
// rings over the stacks held up by the card (or pull request) in focus
const HELD_MARKS = 40, HELD_COLOR = '#ffe08a';
const heldGeo = new THREE.TorusGeometry(2.6, 0.16, 6, 28).rotateX(Math.PI / 2);
const heldMarks = Array.from({ length: HELD_MARKS }, () => {
  const m = new THREE.Mesh(heldGeo, new THREE.MeshBasicMaterial({ color: HELD_COLOR, transparent: true, depthTest: false, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
  m.renderOrder = 40; m.visible = false; scene.add(m); return m;
});
let heldFocus = null;         // { id, keys: [...], roots: [...] }
function focusHeld(id, roots, keys) {
  heldFocus = heldFocus?.id === id || !keys.length ? null : { id, roots, keys };
  if (heldFocus) for (const k of keys.slice(0, HELD_MARKS)) { const t = towers.get(k); if (t) pulse(towerTop(t), HELD_COLOR); }
  needsSig = ''; if (state) renderNeeds(state);
}
function stepHeld(t) {
  heldMarks.forEach((m, i) => {
    const tw = heldFocus && !replay && towers.get(heldFocus.keys[i]);
    if (!tw || !tw.g.visible) { m.visible = false; return; }
    m.visible = true; m.position.copy(towerTop(tw, 1.2 + Math.sin(t * 3 + i * 0.7) * 0.6)); m.scale.setScalar(1 + Math.sin(t * 3 + i * 0.7) * 0.12); m.material.opacity = 0.75 + Math.sin(t * 3 + i * 0.7) * 0.25;
  });
}
// ---- needs you: the few things only the founder can clear, biggest release first, each with its pull request one click away
let needsSig = '', needRows = [];
function renderNeeds(s) {
  const groups = new Map();
  for (const b of s.boards) for (const c of b.cards) if (c.status === 'blocked' && c.blocker?.kind === 'you') {
    const key = b.slug + ':' + c.id, gid = c.pr?.url || key;
    if (!groups.has(gid)) groups.set(gid, { id: gid, pr: c.pr || null, cards: [], roots: [], held: new Set() });
    const g = groups.get(gid); g.cards.push({ b, c }); g.roots.push(key); g.held.add(key); for (const k of holds.get(key) || []) g.held.add(k);
  }
  needRows = [...groups.values()].sort((p, q) => q.held.size - p.held.size || !!q.pr - !!p.pr);
  const sig = JSON.stringify(needRows.map(g => [g.id, g.held.size, g.cards.length, g.cards[0].c.ci?.state])) + (heldFocus?.id || ''); if (sig === needsSig) return; needsSig = sig;
  $('needs').style.display = needRows.length ? 'block' : 'none';
  $('needs').innerHTML = `<h4>NEEDS YOU · ${needRows.length} ${needRows.length === 1 ? 'ACTION' : 'ACTIONS'} · ${new Set(needRows.flatMap(g => [...g.held])).size} CARDS BEHIND THEM</h4>`
    + needRows.slice(0, 7).map((g, i) => { const first = g.cards[0], n = g.held.size;
      return `<div class="nd ${heldFocus?.id === g.id ? 'sel' : ''}" data-i="${i}" title="Show the ${n} waiting card${n > 1 ? 's' : ''} this releases">`
        + (g.pr ? `<a href="${esc(g.pr.url)}" target="_blank" rel="noopener noreferrer" title="Open the pull request on GitHub">${esc(g.pr.ref)} ↗</a>` : '')
        + `<span>${g.pr ? 'merge · ' : ''}${esc(first.c.title)}</span>${ciChip(first.c.ci)}<em>FREES ${n}</em></div>`; }).join('')
    + (needRows.length > 7 ? `<div class="nd" style="cursor:default;color:var(--dim)"><span>+${needRows.length - 7} more</span></div>` : '');
}
$('needs').addEventListener('click', e => {
  if (e.target.closest('a')) return;        // the link opens GitHub; it does not move the camera
  const row = e.target.closest('.nd'), g = row && needRows[+row.dataset.i]; if (!g) return;
  const t = towers.get(g.roots[0]); if (t) lookAtTower(t, HELD_COLOR);
  focusHeld(g.id, g.roots, [...g.held]);
});
// ---- idle with work: an agent at home while a runnable card of theirs has sat unclaimed for a while
const IDLE_AFTER_S = 300, idleMarks = new Map();      // agent id -> { n, sprite }
function markIdle(s) {
  const now = s.at || Date.now() / 1000, due = new Map();
  for (const b of s.boards) for (const c of b.cards) if (c.status === 'ready' && c.assignee && now - (c.ready_since || now) > IDLE_AFTER_S) due.set(c.assignee, (due.get(c.assignee) || 0) + 1);
  for (const ag of agents.values()) {
    const waitingCards = !replay && ag.state !== 'working' ? due.get(ag.id) || 0 : 0, m = idleMarks.get(ag.id);
    // every worker slot taken: the card is queued, not stuck. Only a free slot with nothing starting is worth a warning.
    const full = s.caps?.total != null && (s.running || 0) >= s.caps.total;
    ag.queued = full ? waitingCards : 0; ag.queueText = full ? `${s.running} of ${s.caps.total} slots busy` : '';
    const n = full ? 0 : waitingCards;
    ag.idleWork = n;
    if (m && m.n === n) continue;
    if (m) { scene.remove(m.sprite); m.sprite.material.map?.dispose(); m.sprite.material.dispose(); idleMarks.delete(ag.id); }
    if (n) { const sprite = label(`! ${n} READY · NOT STARTED`, '#ffb020', 0.7, 520, true); sprite.position.copy(ag.centre).setY(ag.id === 'default' ? 108 : 28.5); scene.add(sprite); idleMarks.set(ag.id, { n, sprite }); }
  }
}
function stepIdle(t) { for (const m of idleMarks.values()) m.sprite.material.opacity = 0.65 + Math.sin(t * 4) * 0.35; }
function lookAtTower(t, color) {
  const d = t.world.clone().sub(controls.target); controls.target.add(d); camera.position.copy(t.world).add(V(26, 24, 26)); controls.autoRotate = false; follow = null;
  pulse(towerTop(t), color);
}
$('waiting').addEventListener('click', e => {
  if (e.target.closest('#w-head')) { waitingOpen = !waitingOpen; if (state) renderWaiting(state); return; }
  const row = e.target.closest('.wr'), t = row && towers.get(row.dataset.key); if (t) lookAtTower(t, '#ffd98a');
});
function renderHud(s, n) {
  computeHolds(s); renderNeeds(s); markIdle(s); renderBlocked(s); renderWaiting(s);
  $('s-work').textContent = n.work; $('s-queue').textContent = n.queue;
  $('s-block').textContent = n.blocked; $('s-merge').textContent = n.merge; $('s-done').textContent = n.done;
  renderPower(s.agents, s.spend);
  $('t-needs').textContent = needRows.length || ''; $('t-blocked').textContent = n.blocked || '';
  $('events').innerHTML = s.events.slice(0, 14).map(e => {
    const tm = new Date(e.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    return `<div class="ev k-${esc(e.kind)}"><time>${tm}</time><b>${esc(KIND_TEXT[e.kind] || e.kind)}</b>${esc(e.title)}</div>`;
  }).join('');
}
const fmtTok = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n || 0);
// The power panel counts in tokens or in dollars. Dollars are Hermes's estimate at list API prices: a like-for-like
// measure of what work costs, not the subscription bill.
let unit = (() => { try { return localStorage.getItem('grid.unit') === 'usd' ? 'usd' : 'tok'; } catch { return 'tok'; } })();
const fmtUsd = n => !n ? '$0' : n >= 100 ? '$' + Math.round(n).toLocaleString() : n >= 10 ? '$' + n.toFixed(0) : '$' + n.toFixed(2);
const fmtUnit = (tok, usd) => unit === 'usd' ? fmtUsd(usd || 0) : fmtTok(tok || 0);
function renderPower(list, spend = {}) {
  const val = a => unit === 'usd' ? a.usage?.cost || 0 : a.usage?.total || 0;
  const max = Math.max(unit === 'usd' ? 0.01 : 1, ...list.map(val));
  $('p-unit').textContent = unit === 'usd' ? 'EST. COST' : 'TOKENS'; $('p-switch').textContent = unit === 'usd' ? 'TOKENS' : '$';
  $('p-total').textContent = fmtUnit(list.reduce((n, a) => n + (a.usage?.total || 0), 0), list.reduce((n, a) => n + (a.usage?.cost || 0), 0));
  $('power').innerHTML = list.map(a => {
    const u = a.usage || {}, tot = u.total || 0, v = val(a);
    const w = v ? Math.max(2, Math.sqrt(v / max) * 100) : 0, fresh = unit === 'usd' ? 100 : tot ? (u.fresh / tot) * 100 : 0;
    return `<div class="pw" title="${esc(a.name)}: ${fmtTok(u.fresh)} new tokens, ${fmtTok(u.cache_read)} re-read from cache, ${u.sessions || 0} sessions started in 24h, about ${fmtUsd(u.cost || 0)} at API prices"><span class="n">${esc(a.name)}</span><span class="bar"><i style="width:${w}%;background:linear-gradient(90deg, ${esc(a.color)} ${fresh}%, ${esc(a.color)}55 ${fresh}%);box-shadow:0 0 8px ${esc(a.color)}"></i></span><span class="v">${fmtUnit(tot, u.cost)}</span></div>`;
  }).join('');
  // the same spend split by the app the work was for
  const rows = Object.entries(spend).map(([k, v]) => ({ k, v, x: unit === 'usd' ? v.usd : v.tokens })).filter(r => r.x > 0).sort((p, q) => q.x - p.x);
  const rmax = Math.max(unit === 'usd' ? 0.01 : 1, ...rows.map(r => r.x));
  $('spend').innerHTML = rows.map(r => { const d = districts.get(r.k), name = r.k === 'chat' ? 'Chats' : d ? d.name : r.k, color = d ? d.color : '#9fc4d6';
    return `<div class="pw" title="${esc(name)}: ${fmtTok(r.v.tokens)} tokens, about ${fmtUsd(r.v.usd)} at API prices, in 24h${r.k === 'chat' ? ' (conversations and scheduled runs outside any repository)' : ''}"><span class="n">${esc(name)}</span><span class="bar"><i style="width:${Math.max(2, Math.sqrt(r.x / rmax) * 100)}%;background:${esc(color)};box-shadow:0 0 8px ${esc(color)}"></i></span><span class="v">${fmtUnit(r.v.tokens, r.v.usd)}</span></div>`; }).join('');
}
$('p-head').onclick = () => {
  unit = unit === 'usd' ? 'tok' : 'usd'; try { localStorage.setItem('grid.unit', unit); } catch {}
  if (state) { renderPower(state.agents, state.spend); power.feed(state.agents); }
};
function whereIs(ag) {
  const tw = towers.get(ag.destKey);
  if (ag.mode === 'flying') return ag.destKey === 'home' ? 'driving home' : ag.destKey === 'hover' ? 'lifting off' : `in transit → ${tw ? tw.d.name : 'city'}`;
  if (ag.mode === 'working') return `${tw ? tw.d.name.toUpperCase() : ''} · ${ag.jobs.length > 1 ? ag.jobs.length + ' cards · ' : ''}${tw ? tw.card.title : ''}`;
  if (ag.mode === 'home' && ag.state === 'chatting') return `in a ${SOURCE_NAMES[ag.usage?.last_source] || ag.usage?.last_source || 'chat'} session now · at home`;
  if (ag.idleWork) return `idle · ${ag.idleWork} ready card${ag.idleWork > 1 ? 's' : ''} not started · slots free`;
  if (ag.queued) return `queued · ${ag.queued} card${ag.queued > 1 ? 's' : ''} waiting for a slot · ${ag.queueText}`;
  return ag.usage?.last_at && !replay ? `at home · last active ${ago(ag.usage.last_at)}` : 'at home';
}
let rosterSig = '';
const shortModel = m => m ? String(m).replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2') : '—';
function renderRoster() {
  const rows = [...agents.values()].map(ag => [ag.id, ag.name, ag.color, ag.mode === 'home' && ag.state === 'chatting' ? 'session' : ag.mode === 'home' && ag.idleWork ? 'stuck' : ag.mode, whereIs(ag), shortModel(ag.usage?.model)]);
  const sig = JSON.stringify(rows) + follow; if (sig === rosterSig) return; rosterSig = sig;
  $('agents').innerHTML = rows.map(([id, name, color, mode, what, model]) =>
    `<div class="agent ${mode === 'home' ? '' : mode === 'stuck' ? 'stuck' : 'working'} ${follow === id ? 'follow' : ''}" data-id="${esc(id)}"><i style="background:${esc(color)};box-shadow:0 0 8px ${esc(color)}"></i><span class="n">${esc(name)}</span><span class="m" title="Model of the latest session">${esc(model)}</span><span class="s" title="${esc(what)}">${esc(what)}</span></div>`).join('');
}
const ago = ts => { if (!ts) return 'n/a'; const m = Math.max(0, (Date.now() / 1000 - ts) / 60);
  return m < 60 ? `${m | 0} min ago` : m < 1440 ? `${(m / 60) | 0} h ago` : `${(m / 1440) | 0} d ago`; };
function inspect(kind, title, rows) {
  $('i-kind').textContent = kind; $('i-title').textContent = title;
  $('i-rows').innerHTML = rows.map(([k, v]) => `<div class="r"><span>${esc(k)}</span>${esc(v)}</div>`).join('');
  $('inspect').style.display = 'block'; if (sheet) setSheet(sheet);
}
function inspectAgent(id) {
  const a = state?.agents.find(x => x.id === id); if (!a) return;
  const jobs = (a.runs || []).map(r => cardOf(r.board, r.task)?.title || r.task);
  inspect('AGENT', `${a.name} · ${a.role || a.id}`, [['Profile', a.id], ['Model', a.usage?.model || 'unknown'], ['Where', whereIs(agents.get(id))], ['Tokens 24h', `${fmtTok(a.usage?.total)} (${fmtTok(a.usage?.fresh)} new)`], ['Camera', 'following · drag the scene to release'],
    ...jobs.map((j, i) => [`Card ${i + 1}`, j])]);
  follow = id; controls.autoRotate = false;
}
$('i-close').onclick = () => { $('inspect').style.display = 'none'; if (heldFocus) focusHeld(heldFocus.id, [], []); };
$('agents').onclick = e => { const el = e.target.closest('.agent'); if (el) inspectAgent(el.dataset.id); };

const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
let downAt = null;
canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; follow = null; });
canvas.addEventListener('pointerup', e => {
  if (view === 'street') return;
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const rc = canvas.getBoundingClientRect();
  mouse.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObjects(pickables, false)[0];
  if (!hit) {
    skyline.mesh.computeBoundingSphere();
    const b = ray.intersectObject(skyline.mesh, false)[0], info = b && skyline.all[b.instanceId]?.info;
    if (info) inspect(`FOLDER · ${info.board.toUpperCase()}`, `${info.dir}/${info.name}`.replace('/(files)', ''),
      [['Repository', info.repo], ['Files', info.files.toLocaleString()], ['Top folder', info.dir]]);
    return;
  }
  const u = hit.object.userData;
  if (u.type === 'agent') return inspectAgent(u.id);
  const c = u.tower.card, st = STATUS[lookOf(c)] || {}, held = holds.get(u.tower.key) || [];
  const who = state?.agents.find(a => a.id === c.assignee);
  inspect(`CARD · ${u.tower.d.name.toUpperCase()}`, c.title, [['Status', st.label || c.status], ['Assignee', who ? `${who.name} (${c.assignee})` : (c.assignee || 'unassigned')],
    ['Card', c.id], ['Created', ago(c.created_at)], ...(c.completed_at ? [['Finished', ago(c.completed_at)]] : []),
    ...(c.block_kind && c.status === 'blocked' ? [['Block', c.block_kind]] : []), ...(c.parents?.length ? [['Depends on', c.parents.length + ' card(s)']] : []),
    ...(c.pr && c.status === 'blocked' ? [['Waiting on', c.pr.ref]] : []), ...(c.ci && !replay ? [['CI', `${c.ci.ref} · ${ciText(c.ci)}${c.ci.draft ? ' · draft' : ''}`]] : []), ...(held.length ? [['Holds up', `${held.length} waiting card${held.length > 1 ? 's' : ''} · ringed in yellow`]] : [])]);
  if (held.length || heldFocus) { if (heldFocus?.id === u.tower.key) heldFocus = null; focusHeld(u.tower.key, [u.tower.key], held); }
});
on(window, 'keydown', e => { if (typing(e)) return; if (e.code === 'Escape') { follow = null; if (heldFocus) focusHeld(heldFocus.id, [], []); } if (e.code === 'Space' && view !== 'street') { controls.autoRotate = !controls.autoRotate; try { localStorage.setItem('grid.rotate', controls.autoRotate ? 'on' : 'off'); } catch {} e.preventDefault(); } });

// ---------------------------------------------------------------- replay
const REPLAY_SECONDS = 90, MIN_RUN_SECONDS = 7;
function setTowerStatus(t, status, effects, merge = false) {
  if (t.card.status === status && !!t.card.replayMerge === merge) return;
  t.card = { ...t.card, status, replayMerge: merge }; styleTower(t);
  if (t.placeKey !== placeKeyOf(t.d, t.card)) placeTower(t);       // to the review gate and back, as in the live view
  if (!effects) return;
  if (status === 'done') pulse(towerTop(t), t.d.color);
  else if (status === 'blocked') pulse(towerTop(t), merge ? '#ffe08a' : '#ff2d55');
  else if (status === 'running') pulse(towerTop(t), '#ffffff');
}
function seekReplay(vt) {
  const r = replay; r.vt = Math.min(r.to, Math.max(r.from, vt)); r.idx = 0;
  r.mIdx = r.msgs.findIndex(m => m.at > r.vt); if (r.mIdx < 0) r.mIdx = r.msgs.length;
  for (const [key, st] of r.initial) { const t = towers.get(key); if (t) setTowerStatus(t, st, false, r.initialMerge.has(key)); }
  while (r.idx < r.events.length && r.events[r.idx].at <= r.vt) {
    const e = r.events[r.idx++], t = towers.get(e.key); if (t) setTowerStatus(t, e.status, false, !!e.merge);
  }
}
async function startReplay(hours) {
  if (replay) exitReplay(true);
  const data = await api.replay(hours);
  const events = [], runs = [], initial = new Map(), titles = new Map(), initialMerge = new Set();
  for (const b of data.boards) {
    const d = districts.get(b.slug); if (!d) continue;
    for (const c of b.cards) {
      const key = `${b.slug}:${c.id}`; titles.set(key, c.title);
      if (!towers.has(key)) { const t = addTower(d, { ...c, status: 'none' }); if (t) t.replayOnly = true; }
      initial.set(key, b.initial[c.id] || (c.created_at < data.from ? 'todo' : 'none'));
      if ((b.initial_merge || []).includes(c.id)) initialMerge.add(key);
    }
    for (const e of b.events) events.push({ ...e, board: b.slug, key: `${b.slug}:${e.task}` });
    for (const x of b.runs) runs.push({ ...x, board: b.slug });
  }
  events.sort((a, b) => a.at - b.at);
  const speed = (data.to - data.from) / REPLAY_SECONDS, minRun = MIN_RUN_SECONDS * speed;
  for (const x of runs) x.until = Math.max(x.end ?? data.to, x.start + minRun);
  replay = { hours, from: data.from, to: data.to, events, runs, initial, initialMerge, titles, speed, vt: data.from, idx: 0, playing: true, msgs: data.messages || [], mIdx: 0 };
  seekReplay(data.from);
  for (const ag of agents.values()) { ag.jobs = []; ag.state = 'home'; }
  frameEl.classList.add('replaying');
  $('r-range').value = 0; $('r-play').textContent = '❚❚';
}
function exitReplay(silent) {
  if (!replay) return;
  for (const t of [...towers.values()]) if (t.replayOnly) removeTower(t);
  for (const ag of agents.values()) { ag.jobs = []; ag.jobSig = null; }
  replay = null; firstSync = true;
  frameEl.classList.remove('replaying');
  if (!silent) poll();
}
const fmtWhen = ts => new Date(ts * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
let replayHudAt = 0;
function stepReplay(dt, t) {
  const r = replay;
  if (r.playing) {
    r.vt = Math.min(r.to, r.vt + dt * r.speed);
    while (r.idx < r.events.length && r.events[r.idx].at <= r.vt) {
      const e = r.events[r.idx++], tw = towers.get(e.key); if (tw) setTowerStatus(tw, e.status, true, !!e.merge);
      messageFor(e);
    }
    while (r.mIdx < r.msgs.length && r.msgs[r.mIdx].at <= r.vt) messageFor(r.msgs[r.mIdx++]);
    if (r.vt >= r.to) { r.playing = false; $('r-play').textContent = '▶'; }
  }
  for (const ag of agents.values()) {
    const jobs = r.runs.filter(x => x.profile === ag.id && x.start <= r.vt && x.until > r.vt);
    const sig = jobs.map(x => x.task).join();
    if (sig !== ag.jobSig) { ag.jobSig = sig; ag.jobs = jobs.map(x => ({ board: x.board, task: x.task })); ag.jobIndex = 0; }
    ag.state = 'home';
  }
  if (Math.abs(t - replayHudAt) < 0.25) return; replayHudAt = t;
  const n = { work: 0, queue: 0, blocked: 0, done: 0, merge: 0 }, gates = new Map();
  for (const [key] of r.initial) {
    const tw = towers.get(key), st = tw?.card.status; if (!tw) continue;
    const g = gates.get(tw.d) || [0, 0]; gates.set(tw.d, g);
    if (st === 'running') n.work++; else if (st === 'blocked') { if (awaitsMerge(tw.card)) { n.merge++; g[1]++; } else n.blocked++; }
    else if (st === 'todo' || st === 'ready' || st === 'review' || st === 'scheduled') { n.queue++; if (st === 'review') g[0]++; }
  }
  for (const d of districts.values()) { const g = gates.get(d) || [0, 0]; setGateText(d, g[0], g[1]); }
  n.done = r.events.slice(0, r.idx).filter(e => e.kind === 'completed').length;
  $('s-work').textContent = n.work; $('s-queue').textContent = n.queue; $('s-block').textContent = n.blocked; $('s-merge').textContent = n.merge; $('s-done').textContent = n.done;
  if (root.activeElement !== $('r-range')) $('r-range').value = Math.round(((r.vt - r.from) / (r.to - r.from)) * 1000);
  $('r-time').textContent = fmtWhen(r.vt);
  $('c-sync').textContent = `REPLAY · LAST ${r.hours >= 48 ? r.hours / 24 + ' DAYS' : r.hours + ' H'}`;
  $('events').innerHTML = r.events.slice(Math.max(0, r.idx - 14), r.idx).reverse().map(e => {
    const tm = new Date(e.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    return `<div class="ev k-${esc(e.kind)}"><time>${tm}</time><b>${esc(KIND_TEXT[e.kind] || e.kind)}</b>${esc(r.titles.get(e.key) || e.task)}</div>`;
  }).join('');
}
$('r-24').onclick = () => startReplay(24);
$('r-7d').onclick = () => startReplay(168);
$('r-live').onclick = () => exitReplay();
$('r-play').onclick = () => { if (!replay) return; if (replay.vt >= replay.to) seekReplay(replay.from); replay.playing = !replay.playing; $('r-play').textContent = replay.playing ? '❚❚' : '▶'; };
$('r-range').oninput = e => { if (replay) seekReplay(replay.from + (e.target.value / 1000) * (replay.to - replay.from)); };

// ---------------------------------------------------------------- camera: overview orbit and street-level cruise
let view = 'orbit', cruiseS = 0, savedCam = null, lookYaw = 0, lookPitch = 0, cruiseSpeed = 9, cruisePaused = false, dragLook = null;
let cruise = null;
function buildCruise() {
  // a lap of the whole grid along real streets and trunk routes
  const anchor = ar => ar.world(...ar.nodeLocal(ar.nearestNode(0, 0)));
  const byId = id => areas.find(a => a.id === id);
  const repos = [...districts.values()].filter(d => !d.isCore).map(d => d.area).sort((p, q) => Math.atan2(p.pos.x, p.pos.z) - Math.atan2(q.pos.x, q.pos.z));
  const stops = [byId('io'), byId('eng'), ...repos, byId('up'), byId('default'), byId('io')].filter(Boolean);
  const pts = [];
  for (let i = 0; i + 1 < stops.length; i++) for (const p of routeWorld(anchor(stops[i]), anchor(stops[i + 1]))) pts.push(p.setY(5.5));
  cruise = makePath(pts);
}
function setView(v) {
  if (v === view) return;
  view = v; follow = null; lookYaw = lookPitch = 0; cruisePaused = false; cruiseSpeed = 9;
  if (v === 'street') { buildCruise(); cruiseS = 0; savedCam = { p: camera.position.clone(), t: controls.target.clone(), rot: controls.autoRotate }; controls.enabled = false; camera.fov = 64; }
  else { controls.enabled = true; camera.fov = 50; if (savedCam) { camera.position.copy(savedCam.p); controls.target.copy(savedCam.t); controls.autoRotate = savedCam.rot; } }
  camera.updateProjectionMatrix();
  $('v-toggle').textContent = v === 'street' ? 'OVERVIEW' : 'STREET VIEW';
}
let workLayer = false;
function setWorkLayer(on) {
  workLayer = on; frameEl.classList.toggle('worklayer', on);
  $('w-toggle').textContent = on ? 'CITY LAYER' : 'WORK LAYER';
}
$('w-toggle').onclick = () => setWorkLayer(!workLayer);
$('v-toggle').onclick = () => setView(view === 'street' ? 'orbit' : 'street');
// phone layout: one bottom sheet at a time, chosen from the tab row; tapping a row in it closes it so the scene shows
let sheet = '';
function setSheet(name) {
  sheet = sheet === name ? '' : name;
  if (sheet) frameEl.dataset.sheet = sheet; else delete frameEl.dataset.sheet;
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.s === sheet);
  if (sheet) $('inspect').style.display = 'none';
  if (sheet === 'blocked' && !blockedOpen) { blockedOpen = true; if (state) renderBlocked(state); }
  if (sheet === 'waiting' && !waitingOpen) { waitingOpen = true; if (state) renderWaiting(state); }
}
$('tabs').onclick = e => { const b = e.target.closest('button'); if (b) setSheet(b.dataset.s); };
for (const id of ['leftcol', 'agents']) $(id).addEventListener('click', e => {
  if (sheet && frameEl.classList.contains('narrow') && e.target.closest('.nd, .bl, .wr, .agent') && !e.target.closest('a')) setSheet(sheet); });
if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(() => frameEl.style.setProperty('--bh', $('replay').offsetHeight + 'px')); ro.observe($('replay')); disposers.push(() => ro.disconnect()); }
// one button for "hold still": the overview's own turning, or the cruise in street view
let rotShown = '';
function syncRotate() {
  const label = view === 'street' ? (cruisePaused ? 'RESUME CRUISE' : 'PAUSE CRUISE') : (controls.autoRotate ? 'STOP ROTATION' : 'START ROTATION');
  if (label !== rotShown) $('r-toggle').textContent = rotShown = label;
}
$('r-toggle').onclick = () => {
  if (view === 'street') cruisePaused = !cruisePaused;
  else { controls.autoRotate = !controls.autoRotate; try { localStorage.setItem('grid.rotate', controls.autoRotate ? 'on' : 'off'); } catch {} }
  syncRotate();
};
on(window, 'keydown', e => {
  if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'KeyV') setView(view === 'street' ? 'orbit' : 'street');
  if (view !== 'street') return;
  if (e.code === 'Space') cruisePaused = !cruisePaused;
  if (e.code === 'KeyR') lookYaw = lookPitch = 0;
  if (e.code === 'ArrowLeft') lookYaw += 0.12; if (e.code === 'ArrowRight') lookYaw -= 0.12;
  if (e.code === 'ArrowUp') lookPitch = Math.min(1.2, lookPitch + 0.08); if (e.code === 'ArrowDown') lookPitch = Math.max(-0.6, lookPitch - 0.08);
});
// street view: drag to look around, scroll to change speed, double-click to face forward again
canvas.addEventListener('pointerdown', e => { if (view === 'street') { dragLook = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointermove', e => {
  if (view !== 'street' || !dragLook) return;
  lookYaw += (e.clientX - dragLook[0]) * 0.005; lookPitch = Math.max(-0.6, Math.min(1.2, lookPitch + (e.clientY - dragLook[1]) * 0.004));
  dragLook = [e.clientX, e.clientY];
});
on(window, 'pointerup', () => { dragLook = null; });
canvas.addEventListener('dblclick', () => { if (view === 'street') lookYaw = lookPitch = 0; });
canvas.addEventListener('wheel', e => { if (view === 'street') { cruiseSpeed = Math.max(-20, Math.min(40, cruiseSpeed - e.deltaY * 0.02)); e.preventDefault(); } }, { passive: false });

// ---------------------------------------------------------------- frame loop
const clock = new THREE.Clock();
let simT = 0, labelTick = 0;
let clip = null, noRender = false;      // set while a timelapse clip is being rendered (see the clip section below)
const _p = V(0, 0, 0), _q = V(0, 0, 0);
const _cl = V(0, 0, 0);
function frame() {
  if (dead || clip) return;                      // a clip is stepped frame by frame from outside (clip/render.mjs)
  step(Math.min(clock.getDelta(), 0.1));
  requestAnimationFrame(frame);
}
// Labels fade with distance; where two would overlap on screen the more important one (then the nearer one) stays and the other fades out.
const _lv = V(0, 0, 0);
function declutterLabels() {
  const f = canvas.clientHeight / (2 * Math.tan(camera.fov * Math.PI / 360)), cand = [];
  for (const l of allLabels) {
    const u = l.userData;
    if (!l.parent) { allLabels.delete(l); continue; }
    let fade = 1;
    l.getWorldPosition(_p);
    if (u.far) { const far = u.far * (workLayer && u.far < 200 ? 0.01 : 1); fade = 1 - Math.min(1, Math.max(0, (_p.distanceTo(camera.position) - far * 0.75) / (far * 0.25))); }
    u.fade = fade; u.want = 1;
    let shown = fade > 0.03, top = l; for (let o = l; shown && o; o = o.parent) { shown = o.visible; top = o; }
    if (!shown || top !== scene) continue;
    _lv.copy(_p).applyMatrix4(camera.matrixWorldInverse); const z = -_lv.z; if (z < 2) continue;
    const k = f / z, hw = l.scale.x * 0.5 * k * 0.94, hh = l.scale.y * 0.5 * k * 0.62;
    if (hh < 2.5) continue;                      // too small to read, too small to matter
    cand.push({ l, z, x0: _lv.x * k - hw, x1: _lv.x * k + hw, y0: _lv.y * k - hh, y1: _lv.y * k + hh });
  }
  cand.sort((a, b) => b.l.userData.pri - a.l.userData.pri || a.z - b.z);
  const kept = [];
  for (const c of cand) {
    if (kept.some(q => c.x0 < q.x1 && c.x1 > q.x0 && c.y0 < q.y1 && c.y1 > q.y0)) c.l.userData.want = 0; else kept.push(c);
  }
  for (const l of allLabels) { const u = l.userData; u.dk += (u.want - u.dk) * 0.4; l.material.opacity = u.fade * u.dk; }
}
function step(dt) {
  const t = (simT += dt);
  timeUniform.value = t;
  if (replay) stepReplay(dt, t);
  workUniform.value += ((workLayer ? 1 : 0) - workUniform.value) * Math.min(1, dt * 4);
  if (++labelTick % 3 === 0) declutterLabels();
  if (skylineDirty) { skylineDirty = false; skyline.rebuild(historyInstances()); }
  if (labelTick % 30 === 0) {       // blocked cards are counted per city: Core's on the central spire, each repository's above its own
    const counts = new Map();
    for (const tw of towers.values()) if (tw.card.status === 'blocked' && !awaitsMerge(tw.card)) counts.set(tw.d, (counts.get(tw.d) || 0) + 1);
    for (const d of districts.values()) {
      const n = counts.get(d) || 0;
      if (d.isCore) { spire.set(n); continue; }
      if (n === d.blockedN) continue; d.blockedN = n;
      if (d.blockedLabel) { d.group.remove(d.blockedLabel); d.blockedLabel = null; }
      if (n) { d.blockedLabel = label(`${n} BLOCKED`, '#ff5c7a', 1.3, 0, true); d.blockedLabel.position.set(0, 51.5, 0); d.group.add(d.blockedLabel); }
    }
  }
  stepTrams(t); landmarkGroup.scale.y = 1 - 0.6 * workUniform.value;
  for (const tw of towers.values()) {
    const s = tw.card.status;
    let target = tw.targetH * (1 + 1.8 * workUniform.value);
    if (s === 'running') target += Math.sin(t * 2.2 + tw.seed) * 0.5;
    if (tw.build && tw.build.stage < 2) { target = 0.01; tw.h = 0.01; }
    tw.h += (target - tw.h) * Math.min(1, dt * (tw.build ? 1.2 : 2.5));
    tw.g.visible = tw.h > 0.2;
    const wide = TOWER_W * (1 + 0.7 * workUniform.value);
    tw.g.scale.set(wide, tw.h, wide);
    const rep = tw.h / (PANEL_H * wide / TOWER_W);
    if (s === 'running') tw.scroll += dt * 0.09;
    tw.tex.repeat.set(1, rep); tw.tex.offset.y = 1 - (rep % 1) + tw.scroll;
    if (s === 'blocked' && !awaitsMerge(tw.card)) tw.edges.material.opacity = Math.sin(t * 31 + tw.seed) > -0.6 ? (Math.sin(t * 5 + tw.seed) > 0 ? 1 : 0.35) : 0.15;
    const ci = !replay && tw.g.visible && CI_LOOK[tw.card.ci?.state];
    if ((tw.lamp.visible = !!ci)) {
      const st = tw.card.ci.state;
      tw.lamp.position.set(tw.g.position.x, tw.h + 3.2 + Math.sin(t * 1.7 + tw.seed) * 0.35, tw.g.position.z); tw.lamp.rotation.y = t * 1.4 + tw.seed;
      tw.lamp.material.color.set(ci[0]);
      tw.lamp.material.opacity = st === 'fail' ? (Math.sin(t * 9 + tw.seed) > 0 ? 1 : 0.2) : st === 'run' ? 0.55 + Math.sin(t * 4 + tw.seed) * 0.4 : 0.85;
      tw.lamp.scale.setScalar(st === 'fail' ? 1.35 : 1);
    }
    if (s === 'running') {
      if (!tw.crane) { tw.crane = makeCrane(tw.seed); scene.add(tw.crane.g); }
      tw.crane.g.position.copy(tw.world); tw.crane.step(t, tw.h);
    } else if (tw.crane) { scene.remove(tw.crane.g); tw.crane = null; }
  }
  for (const ag of agents.values()) stepAgent(ag, dt, t);
  for (const b of bridgePulses) pathAt(b.path, ((t * 0.16 + b.off) % 1) * b.path.len, b.dot.position);
  for (let i = fx.length - 1; i >= 0; i--) if (!fx[i].step(dt)) fx.splice(i, 1);
  spire.step(t); rain.step(); io.step(t); stepWaitMarks(t); power.step(t, 1 / 60); syncRotate(); stepHeld(t); stepIdle(t);
  { // the Core title stands just in front of the spire, whichever side the camera is on
    const core = districts.get('default');
    if (core) {
      const k = 11 / (Math.hypot(camera.position.x, camera.position.z) || 1), l = core.area.local(_p.set(camera.position.x * k, 0, camera.position.z * k));
      core.nameLabel.position.set(l.x, 60, l.z); core.sub.position.set(l.x, core.subY, l.z);
    }
  }
  $('c-time').textContent = new Date(replay ? replay.vt * 1000 : Date.now()).toLocaleTimeString([], { hour12: false });
  renderRoster();
  if (view === 'street') {
    if (!cruisePaused) cruiseS = (((cruiseS + dt * cruiseSpeed) % cruise.len) + cruise.len) % cruise.len;
    pathAt(cruise, cruiseS, _p);
    pathAt(cruise, (cruiseS + 14) % cruise.len, _q);
    _cl.lerp(_q, Math.min(1, dt * 2.5)); if (_cl.distanceTo(_p) > 60) _cl.copy(_q);
    _q.copy(_cl);
    camera.position.copy(_p);
    const yaw = Math.atan2(_p.x - _q.x, _p.z - _q.z) + lookYaw;
    camera.rotation.set(0.14 + lookPitch, yaw, 0, 'YXZ');
  } else {
    if (follow && agents.has(follow)) {
      const p = agents.get(follow).car.position, d = p.clone().sub(controls.target).multiplyScalar(0.08);
      controls.target.add(d); camera.position.add(d);
      if (camera.position.distanceTo(controls.target) > 80) camera.position.lerp(controls.target, 0.03);
    }
    controls.update(dt);
  }
  if (!noRender) composer.render();
}

// ---------------------------------------------------------------- clip: the replay as a fixed-length timelapse
// clip/render.mjs opens this page in headless Chrome, calls startClip() once and clipFrame() for every frame of the video.
// Each frame advances the simulation by a fixed amount, so the result does not depend on how fast the machine renders.
async function startClip({ hours = 24, seconds = 20, fps = 24, hold = 1.5 } = {}) {
  clip = { n: 0 };                               // stops the live frame loop
  await startReplay(hours);
  const r = replay; r.playing = false;
  noRender = true; for (let i = 0; i < 80; i++) step(0.05); noRender = false;      // let the towers settle at their starting heights
  seekReplay(r.from); r.playing = true;
  if (view === 'street') setView('orbit');
  follow = null; controls.autoRotate = true;
  const frames = Math.round(seconds * fps), dt = REPLAY_SECONDS / Math.max(1, frames - Math.round(hold * fps));
  const out = document.createElement('canvas'); out.width = canvas.width; out.height = canvas.height;
  clip = { n: 0, frames, dt, sub: Math.max(1, Math.ceil(dt / 0.07)), out, g: out.getContext('2d'), hours };
  return { frames, fps, width: out.width, height: out.height };
}
function clipFrame() {
  const c = clip, r = replay; if (!c || !r) return null;
  for (let i = 1; i <= c.sub; i++) { noRender = i < c.sub; step(c.dt / c.sub); }
  const g = c.g, W = c.out.width, H = c.out.height, u = H / 720;
  g.drawImage(canvas, 0, 0, W, H);
  const shade = g.createLinearGradient(0, H - 120 * u, 0, H); shade.addColorStop(0, 'rgba(2,6,14,0)'); shade.addColorStop(1, 'rgba(2,6,14,.85)');
  g.fillStyle = shade; g.fillRect(0, H - 120 * u, W, 120 * u);
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.font = `600 ${13 * u}px ui-monospace, Menlo, monospace`; g.fillStyle = '#7fe9ff';
  g.fillText(`HERMES GRID  ·  LAST ${c.hours >= 48 ? c.hours / 24 + ' DAYS' : c.hours + ' H'}`, 28 * u, H - 58 * u);
  g.font = `700 ${26 * u}px ui-monospace, Menlo, monospace`; g.fillStyle = '#eaffff';
  g.fillText(fmtWhen(r.vt).toUpperCase(), 28 * u, H - 26 * u);
  let x = W - 28 * u; g.textAlign = 'right';
  for (const [id, name, color] of [['s-done', 'DONE', '#7dffb0'], ['s-merge', 'TO MERGE', '#ffe08a'], ['s-block', 'BLOCKED', '#ff5c7a'], ['s-queue', 'QUEUED', '#9fb4c8'], ['s-work', 'WORKING', '#ffffff']]) {
    g.font = `600 ${11 * u}px ui-monospace, Menlo, monospace`; g.fillStyle = '#8aa3b8'; g.fillText(name, x, H - 26 * u);
    g.font = `700 ${26 * u}px ui-monospace, Menlo, monospace`; g.fillStyle = color; g.fillText($(id).textContent, x, H - 44 * u);
    x -= 104 * u;
  }
  g.fillStyle = 'rgba(127,233,255,.18)'; g.fillRect(0, H - 5 * u, W, 5 * u);
  g.fillStyle = '#7fe9ff'; g.fillRect(0, H - 5 * u, W * (r.vt - r.from) / (r.to - r.from), 5 * u);
  c.n++;
  return c.out.toDataURL('image/jpeg', 0.92);
}

window.__city = { get railLen() { return railPath?.len; }, get rail() { return { path: railPath, stops: railStops }; }, stepTrams, controls, deliverCard, startBuild, trams, landmarkGroup, setWorkLayer, look(y, p) { lookYaw = y; lookPitch = p; }, skyline, scene, camera, rain, towers, agents, districts, fx, step, startReplay, exitReplay, startClip, clipFrame, get clip() { return clip; }, setView, sendMessage, messageFor, io, power, get replay() { return replay; } };
$('f-head').onclick = e => {
  const less = $('feed').classList.toggle('less');
  e.currentTarget.textContent = less ? '▸ EVENT STREAM · LAST 3' : '▾ EVENT STREAM';
};
loadTrees().finally(() => { if (!dead) poll(); });
every(loadTrees, 600000); every(poll, POLL_MS);
setTimeout(() => { $('hint').style.transition = 'opacity 2s'; $('hint').style.opacity = 0; }, 12000);
frame();
return () => {
  dead = true;
  for (const off of disposers) off();
  if (window.__city && window.__city.scene === scene) delete window.__city;
  controls.dispose(); composer.dispose?.(); renderer.dispose(); renderer.forceContextLoss();
  mountEl.remove();
};
}
