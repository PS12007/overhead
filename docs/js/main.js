import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import * as G from "./geo.js";
import * as IMG from "./imagery.js";
import { sound } from "./sound.js";

const $ = (id) => document.getElementById(id);
const isMobile = matchMedia("(max-width: 820px)").matches;

// ---------------------------------------------------------------------------
// categories
const CATS = [
  { k: "spy", label: "Spy", color: "#ff4d3d", size: 7.5 },
  { k: "imaging", label: "Imaging", color: "#7ff3ff", size: 4.4 },
  { k: "military", label: "Military", color: "#ff9a6b", size: 3.8 },
  { k: "classified", label: "Classified", color: "#e0607f", size: 3.4 },
  { k: "weather", label: "Weather", color: "#9dff9a", size: 4.2 },
  { k: "station", label: "Crewed", color: "#ffffff", size: 8 },
  { k: "navigation", label: "GPS & co", color: "#ff8ae2", size: 3.4 },
  { k: "comms", label: "Comms", color: "#7aa7ff", size: 2.8 },
  { k: "starlink", label: "Starlink", color: "#ffb562", size: 2.0 },
  { k: "science", label: "Science", color: "#f5f0a0", size: 3.4 },
  { k: "other", label: "Other", color: "#c9b991", size: 2.6 },
  { k: "debris", label: "Debris", color: "#8f8a80", size: 1.6 },
];
const RADAR_COLOR = "#c19bff";
const catIndex = Object.fromEntries(CATS.map((c, i) => [c.k, i]));
const catOn = CATS.map(() => 1);

// ---------------------------------------------------------------------------
// renderer / scene
const canvas = $("globe");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
const PR = Math.min(devicePixelRatio, isMobile ? 1.5 : 2);
renderer.setPixelRatio(PR);
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x050403, 1);
// shader colours are authored directly in display space: skip the sRGB encode
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.01, 400);
camera.position.set(1.5, 4.0, 11.5); // dollies in during the intro
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.enablePan = false;
controls.minDistance = 1.3;
controls.maxDistance = 16;
controls.rotateSpeed = 0.45;
controls.zoomSpeed = 0.7;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.35;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.75, 0.45, 0.22);
composer.addPass(bloom);
const Q = new URLSearchParams(location.search);
if (Q.has("nobloom")) bloom.enabled = false;
composer.addPass(new OutputPass());

const U = {
  uTime: { value: 0 },
  uPR: { value: PR * (innerHeight / 900) },
  uSun: { value: new THREE.Vector3(1, 0, 0) },
  uTheme: { value: 0 },
  uAssemble: { value: 0 },
  uNear: { value: 1 },
};

const GLSL_HSV = /* glsl */ `
vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(0.,2./3.,1./3.))*6.-3.); return c.z*mix(vec3(1.),clamp(p-1.,0.,1.),c.y); }`;

// ---------------------------------------------------------------------------
// starfield (rotates with sidereal time)
const stars = (() => {
  const N = 5000, pos = new Float32Array(N * 3), mag = new Float32Array(N), tint = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = 120;
    const s = Math.sqrt(1 - u * u);
    pos.set([r * s * Math.cos(th), r * u, r * s * Math.sin(th)], i * 3);
    mag[i] = Math.pow(Math.random(), 6);
    tint[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aMag", new THREE.BufferAttribute(mag, 1));
  g.setAttribute("aTint", new THREE.BufferAttribute(tint, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float aMag; attribute float aTint; uniform float uPR; uniform float uTime; varying vec3 vC;
      void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); gl_Position = projectionMatrix*mv;
        float tw = 0.8+0.2*sin(uTime*1.7+aTint*60.);
        gl_PointSize = (0.8 + aMag*3.2)*uPR*tw;
        vC = mix(vec3(1.,.86,.62), vec3(.75,.85,1.), aTint)*(0.25+aMag*0.9); }`,
    fragmentShader: `varying vec3 vC; void main(){ float r=length(gl_PointCoord-.5); if(r>.5) discard; gl_FragColor=vec4(vC*smoothstep(.5,0.,r),1.); }`,
  });
  const p = new THREE.Points(g, m);
  scene.add(p);
  return p;
})();

// ---------------------------------------------------------------------------
// planet body: dark occluder with a faint gold graticule
const body = new THREE.Mesh(
  new THREE.SphereGeometry(0.992, 96, 64),
  new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: `varying vec3 vP; varying vec3 vN; varying vec3 vV;
      void main(){ vP = position; vN = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `${GLSL_HSV}
      uniform vec3 uSun; uniform float uTheme; uniform float uTime; varying vec3 vP; varying vec3 vN; varying vec3 vV;
      void main(){
        vec3 p = normalize(vP);
        float lat = asin(p.y)*57.2958; float lon = atan(-p.z, p.x)*57.2958;
        float gl = 1. - smoothstep(0., 0.18, abs(fract(lat/15.+.5)-.5)*15.);
        float gn = 1. - smoothstep(0., 0.18*max(0.2,cos(radians(lat))), abs(fract(lon/15.+.5)-.5)*15.*max(0.2,cos(radians(lat))));
        float grid = max(gl, gn);
        float day = smoothstep(-0.1, 0.4, dot(p, uSun));
        vec3 gold = vec3(0.95, 0.72, 0.32);
        vec3 prism = hsv2rgb(vec3(fract(lon/360. + uTime*0.015), .5, 1.));
        vec3 lc = mix(gold, prism, uTheme);
        vec3 ocean = mix(vec3(0.010,0.008,0.012), vec3(0.035,0.026,0.016), day);
        float fres = pow(1.-max(dot(vN,vV),0.), 3.);
        vec3 c = ocean + lc*grid*(0.035 + 0.05*day) + lc*fres*0.10;
        gl_FragColor = vec4(c, 1.);
      }`,
  })
);
body.renderOrder = -1;
scene.add(body);

// atmosphere halo (thin-film iridescence on the limb)
const halo = new THREE.Mesh(
  new THREE.SphereGeometry(1.0, 96, 64),
  new THREE.ShaderMaterial({
    uniforms: U, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vN; varying vec3 vW; void main(){ vN = normalize(normalMatrix*normal); vW = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position*1.16,1.); }`,
    fragmentShader: `${GLSL_HSV}
      uniform float uTheme; uniform float uTime; uniform vec3 uSun; uniform float uNear; varying vec3 vN; varying vec3 vW;
      void main(){
        // back faces: vN.z runs from about -0.5 at the planet's limb to 0 at the halo's edge
        float i = smoothstep(0.0, 0.5, -vN.z);
        i = pow(i, 2.6);
        float lit = 0.45 + 0.55*smoothstep(-0.4, 0.6, dot(vW, uSun));
        vec3 gold = mix(vec3(1.,.62,.2), vec3(1.,.9,.6), i);
        vec3 film = hsv2rgb(vec3(fract(i*0.9 + atan(vW.y, vW.x)*0.08 + uTime*0.02), .55, 1.));
        vec3 c = mix(gold, film, 0.35 + 0.65*uTheme);
        gl_FragColor = vec4(c*i*lit*0.42*uNear, 1.);
      }`,
  })
);
scene.add(halo);

// ---------------------------------------------------------------------------
// particle Earth
let earthPts = null;
async function buildEarth() {
  const buf = await (await fetch("data/earth.bin")).arrayBuffer();
  const dv = new DataView(buf);
  const n = dv.getUint32(0, true);
  const pos = new Float32Array(n * 3), scat = new Float32Array(n * 3);
  const light = new Float32Array(n), coast = new Float32Array(n), rnd = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = 4 + i * 6;
    const lat = dv.getInt16(o, true) / 100, lon = dv.getInt16(o + 2, true) / 100;
    const p = G.latLonToScene(lat, lon, 1.0);
    pos.set(p, i * 3);
    light[i] = dv.getUint8(o + 4) / 255;
    coast[i] = dv.getUint8(o + 5);
    rnd[i] = Math.random();
    const r = 2.5 + Math.random() * 9;
    const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    scat.set([p[0] * 0.3 + r * s * Math.cos(th), p[1] * 0.3 + r * u, p[2] * 0.3 + r * s * Math.sin(th)], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aScatter", new THREE.BufferAttribute(scat, 3));
  g.setAttribute("aLight", new THREE.BufferAttribute(light, 1));
  g.setAttribute("aCoast", new THREE.BufferAttribute(coast, 1));
  g.setAttribute("aRand", new THREE.BufferAttribute(rnd, 1));
  const m = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `${GLSL_HSV}
      uniform float uTime, uAssemble, uPR, uTheme; uniform vec3 uSun;
      attribute vec3 aScatter; attribute float aLight, aCoast, aRand;
      varying vec3 vC; varying float vA;
      void main(){
        float d = clamp(uAssemble*1.7 - aRand*0.7, 0., 1.); d = d*d*(3.-2.*d);
        vec3 p = mix(aScatter, position, d);
        vec4 mv = modelViewMatrix*vec4(p,1.);
        vec3 n = normalize(normalMatrix*position);
        float facing = dot(n, normalize(-mv.xyz));
        float fres = pow(1.-clamp(facing,0.,1.), 2.4);
        float dayK = smoothstep(-0.12, 0.3, dot(position, uSun));
        float tw = 0.72 + 0.28*sin(uTime*2.3 + aRand*50.);
        float lat = asin(position.y);
        float lon = atan(-position.z, position.x);
        vec3 goldDay = mix(vec3(.66,.42,.11), vec3(1.,.82,.42), 0.35 + aCoast*0.55 + 0.1*sin(lon*7.+lat*5.));
        vec3 goldNight = vec3(.20,.12,.045);
        vec3 c = mix(goldNight, goldDay, dayK);
        float lit = aLight*(1.-dayK*0.85);
        c += vec3(1.,.86,.55)*lit*1.7*tw;
        float hue = fract(lon/6.2831 + lat*0.18 + uTime*0.012);
        vec3 prism = hsv2rgb(vec3(hue, .62, 1.))*(.28 + .8*dayK) + vec3(1.,.95,.9)*lit*1.4*tw;
        c = mix(c, prism, uTheme);
        c += hsv2rgb(vec3(fract(fres*1.4 + uTime*0.03 + lon*0.05), .6, 1.))*fres*0.6;
        vC = c * (0.55 + 0.45*d);
        vA = 1.;
        gl_PointSize = min((1.25 + aCoast*0.75 + lit*2.4)*uPR*(3.0/-mv.z)*(1. + (1.-d)*2.), 7.*uPR);
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: `varying vec3 vC; varying float vA;
      void main(){ float r = length(gl_PointCoord-.5); if(r>.5) discard; float a = smoothstep(.5, .05, r); gl_FragColor = vec4(vC*a, a*vA); }`,
  });
  earthPts = new THREE.Points(g, m);
  scene.add(earthPts);
}

// ---------------------------------------------------------------------------
// satellites (points + comet trails), positions interpolated between worker frames
let meta = [];      // per-satellite info from the worker
let N = 0;
let satPts, satTrails, satGeo, trailGeo;
let frameA = null, frameB = null;
const attrA = { pts: null, trail: null }, attrB = { pts: null, trail: null };
let flagAttr = null;
let watchingNow = [];

function hexToRgb(h) { const c = new THREE.Color(h); return [c.r, c.g, c.b]; }

function buildSats() {
  N = meta.length;
  const col = new Float32Array(N * 3), size = new Float32Array(N), cat = new Float32Array(N), flag = new Float32Array(N), rnd = new Float32Array(N);
  meta.forEach((s, i) => {
    const ci = catIndex[s.cat] ?? catIndex.other;
    const c = CATS[ci];
    col.set(hexToRgb(s.kind === "radar" && s.cat === "imaging" ? RADAR_COLOR : c.color), i * 3);
    size[i] = c.size * (s.geo ? 1.15 : 1);
    cat[i] = ci;
    rnd[i] = Math.random();
  });
  satGeo = new THREE.BufferGeometry();
  attrA.pts = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
  attrB.pts = new THREE.BufferAttribute(new Float32Array(N * 3), 3);
  flagAttr = new THREE.BufferAttribute(flag, 1);
  satGeo.setAttribute("position", attrA.pts);
  satGeo.setAttribute("aB", attrB.pts);
  satGeo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
  satGeo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
  satGeo.setAttribute("aCat", new THREE.BufferAttribute(cat, 1));
  satGeo.setAttribute("aFlag", flagAttr);
  satGeo.setAttribute("aRand", new THREE.BufferAttribute(rnd, 1));
  satGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100);

  const lerp = /* glsl */ `
    uniform float uF; uniform float uCatOn[${CATS.length}];
    attribute vec3 aB;
    vec3 satPos(vec3 a, vec3 b){
      float la = length(a), lb = length(b);
      if (la < 0.5 || lb < 0.5) return vec3(0.);
      vec3 p = mix(a, b, uF);
      return normalize(p)*mix(la, lb, uF);
    }`;

  const satMat = new THREE.ShaderMaterial({
    uniforms: { ...U, uF: { value: 0 }, uCatOn: { value: catOn }, uSel: { value: -1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `${lerp}
      uniform float uPR, uTime;
      attribute vec3 aColor; attribute float aSize, aCat, aFlag, aRand;
      varying vec3 vC; varying float vCore;
      void main(){
        vec3 p = satPos(position, aB);
        float on = uCatOn[int(aCat + .5)];
        vec4 mv = modelViewMatrix*vec4(p,1.);
        gl_Position = projectionMatrix*mv;
        float s = aSize * clamp(3.4/-mv.z, .45, 1.8);
        float pulse = 0.;
        if (aCat < .5) pulse = .5 + .5*sin(uTime*4. + aRand*6.);
        bool fresh = aFlag > 2.5;
        if (aFlag > .5 && !fresh) { s *= 1.9 + 0.5*sin(uTime*5.); }
        if (aFlag > 1.5 && !fresh) { s *= 1.6; }
        if (fresh) { s = max(s, 4.) * (1.6 + 0.8*max(0., sin(uTime*6. + aRand*30.))); }
        s *= 1. + pulse*.6;
        gl_PointSize = (length(p) < .5 || on < .5) ? 0. : s*uPR;
        vC = fresh ? mix(aColor, vec3(1.), .7)*1.8 : aColor*(1.0 + pulse*.8 + step(.5, aFlag)*.8);
        vCore = aFlag;
      }`,
    fragmentShader: `varying vec3 vC; varying float vCore;
      void main(){ vec2 d = gl_PointCoord-.5; float r2 = dot(d,d)*4.;
        if (r2 > 1.) discard;
        float a = exp(-r2*7.) + .18*exp(-r2*1.6);
        vec3 c = vC*a + vec3(1.)*exp(-r2*30.)*.8;
        if (vCore > 1.5 && vCore < 2.5) { float ring = smoothstep(.06,.0,abs(sqrt(r2)-.8)); c += vec3(1.,.9,.6)*ring; }
        gl_FragColor = vec4(c, a); }`,
  });
  satPts = new THREE.Points(satGeo, satMat);
  satPts.frustumCulled = false;
  scene.add(satPts);

  // trails: 2 vertices per satellite (head, tail); tail extrapolated backwards along motion
  trailGeo = new THREE.BufferGeometry();
  const tCol = new Float32Array(N * 6), tCat = new Float32Array(N * 2), tEnd = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    tCol.set(col.subarray(i * 3, i * 3 + 3), i * 6);
    tCol.set(col.subarray(i * 3, i * 3 + 3), i * 6 + 3);
    tCat[i * 2] = tCat[i * 2 + 1] = cat[i];
    tEnd[i * 2 + 1] = 1;
  }
  attrA.trail = new THREE.BufferAttribute(new Float32Array(N * 6), 3);
  attrB.trail = new THREE.BufferAttribute(new Float32Array(N * 6), 3);
  trailGeo.setAttribute("position", attrA.trail);
  trailGeo.setAttribute("aB", attrB.trail);
  trailGeo.setAttribute("aColor", new THREE.BufferAttribute(tCol, 3));
  trailGeo.setAttribute("aCat", new THREE.BufferAttribute(tCat, 1));
  trailGeo.setAttribute("aEnd", new THREE.BufferAttribute(tEnd, 1));
  const trailMat = new THREE.ShaderMaterial({
    uniforms: { ...U, uF: satMat.uniforms.uF, uCatOn: satMat.uniforms.uCatOn, uTrail: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `${lerp}
      uniform float uTrail; attribute vec3 aColor; attribute float aCat, aEnd; varying vec3 vC; varying float vA;
      void main(){
        vec3 p = satPos(position, aB);
        if (aEnd > .5 && length(p) > .5) {
          vec3 v = aB - position;
          vec3 q = p - v*uTrail;
          p = normalize(q)*length(p);
        }
        float on = uCatOn[int(aCat + .5)];
        float starlink = step(7.5, aCat)*step(aCat, 8.5) + step(10.5, aCat);
        vA = (1.-aEnd) * on * (length(p) < .5 ? 0. : 1.) * (starlink > .5 ? .22 : .6);
        vC = aColor;
        gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.);
      }`,
    fragmentShader: `varying vec3 vC; varying float vA; void main(){ gl_FragColor = vec4(vC*vA, vA); }`,
  });
  satTrails = new THREE.LineSegments(trailGeo, trailMat);
  satTrails.frustumCulled = false;
  scene.add(satTrails);
}

function uploadFrames() {
  attrA.pts.array.set(frameA.pos);
  attrB.pts.array.set((frameB || frameA).pos);
  attrA.pts.needsUpdate = attrB.pts.needsUpdate = true;
  const ta = attrA.trail.array, tb = attrB.trail.array, a = frameA.pos, b = (frameB || frameA).pos;
  for (let i = 0; i < N; i++) {
    const i3 = i * 3, i6 = i * 6;
    ta[i6] = ta[i6 + 3] = a[i3]; ta[i6 + 1] = ta[i6 + 4] = a[i3 + 1]; ta[i6 + 2] = ta[i6 + 5] = a[i3 + 2];
    tb[i6] = tb[i6 + 3] = b[i3]; tb[i6 + 1] = tb[i6 + 4] = b[i3 + 1]; tb[i6 + 2] = tb[i6 + 5] = b[i3 + 2];
  }
  attrA.trail.needsUpdate = attrB.trail.needsUpdate = true;
}

let curF = 0;
/** current interpolated scene position of satellite i (same maths as the shader) */
function satPos(i, out = new THREE.Vector3()) {
  if (!frameA) return out.set(0, 0, 0);
  const a = frameA.pos, b = (frameB || frameA).pos, k = i * 3;
  const ax = a[k], ay = a[k + 1], az = a[k + 2], bx = b[k], by = b[k + 1], bz = b[k + 2];
  const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
  if (la < 0.5 || lb < 0.5) return out.set(0, 0, 0);
  out.set(ax + (bx - ax) * curF, ay + (by - ay) * curF, az + (bz - az) * curF);
  return out.setLength(la + (lb - la) * curF);
}

// ---------------------------------------------------------------------------
// time
let warp = 1, simAnchor = Date.now(), realAnchor = performance.now();
const simNow = () => simAnchor + (performance.now() - realAnchor) * warp;
/** jump simulated time to t (ms), keeping the current speed */
function jumpTo(t) {
  simAnchor = t;
  realAnchor = performance.now();
  flushFrames();
}
function setWarp(w, live = false) {
  simAnchor = live ? Date.now() : simNow();
  realAnchor = performance.now();
  warp = w;
  document.querySelectorAll(".warp [data-warp]").forEach((b) => b.classList.toggle("on", +b.dataset.warp === w));
  flushFrames();
}

// frame pipeline
const worker = new Worker(new URL("./orbits.worker.js", import.meta.url), { type: "module" });
// a second instance does the slow 24-hour pass search so the globe never stalls
const passWorker = new Worker(new URL("./orbits.worker.js", import.meta.url), { type: "module" });
let seq = 0, queue = [], requestedUntil = 0;
const stepSim = () => Math.max(1000, 250 * warp);
function flushFrames() {
  seq++;
  queue = [];
  requestedUntil = simNow() - stepSim();
  pump();
}
function pump() {
  const target = simNow() + 3 * stepSim();
  while (requestedUntil < target) {
    requestedUntil += stepSim();
    worker.postMessage({ type: "frame", t: requestedUntil, seq });
  }
}

// ---------------------------------------------------------------------------
// observer
let me = null; // {lat, lon, label}
const meGroup = new THREE.Group();
scene.add(meGroup);
const meMat = new THREE.ShaderMaterial({
  uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform float uTime; varying vec2 vUv;
    void main(){ float r = length(vUv-.5)*2.; float c = 0.;
      for (int k=0;k<3;k++){ float ph = fract(uTime*.45 + float(k)/3.); c += smoothstep(.05,0.,abs(r-ph))*(1.-ph); }
      c += smoothstep(.12,.0,r)*1.5;
      gl_FragColor = vec4(vec3(1.,.85,.5)*c, c); }`,
});
const meRing = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.16), meMat);
meGroup.add(meRing);
const beamGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0.22)]);
const beam = new THREE.Line(beamGeo, new THREE.LineBasicMaterial({ color: 0xffe7a3, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending }));
meGroup.add(beam);
meGroup.visible = false;

// laser links from you to everything that can image you
const MAX_LINKS = 128;
const linkGeo = new THREE.BufferGeometry();
linkGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_LINKS * 6), 3));
linkGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(MAX_LINKS * 6), 3));
const links = new THREE.LineSegments(linkGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
links.frustumCulled = false;
scene.add(links);

// selected satellite: orbit, footprint ring and a light cone to the ground
let sel = -1;
const orbitLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
  uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `${GLSL_HSV} attribute float aT; varying vec3 vC; uniform float uTime;
    void main(){ vC = hsv2rgb(vec3(fract(aT + uTime*.05), .55, 1.)) * (0.25 + 0.75*smoothstep(0., 1., 1.-abs(aT-.5)*2.)); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `varying vec3 vC; void main(){ gl_FragColor = vec4(vC, 1.); }`,
}));
orbitLine.frustumCulled = false;
scene.add(orbitLine);
const FP_N = 96;
const fpRing = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffe7a3, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending }));
fpRing.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(FP_N * 3), 3));
fpRing.frustumCulled = false;
scene.add(fpRing);
const coneGeo = new THREE.BufferGeometry();
coneGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array((FP_N + 1) * 3), 3));
coneGeo.setAttribute("aT", new THREE.BufferAttribute(new Float32Array(FP_N + 1).map((_, i) => (i === 0 ? 0 : 1)), 1));
const coneIdx = [];
for (let k = 0; k < FP_N; k++) coneIdx.push(0, 1 + k, 1 + ((k + 1) % FP_N));
coneGeo.setIndex(coneIdx);
const cone = new THREE.Mesh(coneGeo, new THREE.ShaderMaterial({
  uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  vertexShader: `attribute float aT; varying float vT; void main(){ vT = aT; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform float uTime; varying float vT; void main(){ float a = .05 + .16*vT*vT; a *= .85 + .15*sin(vT*40. - uTime*6.); gl_FragColor = vec4(vec3(1.,.86,.5)*a, a); }`,
}));
cone.frustumCulled = false;
scene.add(cone);
fpRing.visible = cone.visible = orbitLine.visible = false;

function updateFootprint() {
  if (sel < 0) return;
  const s = meta[sel];
  const p = satPos(sel);
  const r = p.length();
  if (r < 0.5 || !s.regard || s.geo) { fpRing.visible = cone.visible = false; return; }
  const h = (r - 1) * G.RE;
  const lam = G.groundRadiusAngle(h, Math.max(s.regard, 1));
  const n = p.clone().normalize();
  const a = new THREE.Vector3(0, 1, 0).cross(n);
  if (a.lengthSq() < 1e-6) a.set(1, 0, 0);
  a.normalize();
  const b = n.clone().cross(a);
  const ring = fpRing.geometry.attributes.position.array, cp = coneGeo.attributes.position.array;
  cp[0] = p.x; cp[1] = p.y; cp[2] = p.z;
  for (let k = 0; k < FP_N; k++) {
    const th = (k / FP_N) * Math.PI * 2;
    const v = n.clone().multiplyScalar(Math.cos(lam))
      .add(a.clone().multiplyScalar(Math.sin(lam) * Math.cos(th)))
      .add(b.clone().multiplyScalar(Math.sin(lam) * Math.sin(th)))
      .multiplyScalar(1.004);
    ring.set([v.x, v.y, v.z], k * 3);
    cp.set([v.x, v.y, v.z], (k + 1) * 3);
  }
  fpRing.geometry.attributes.position.needsUpdate = true;
  coneGeo.attributes.position.needsUpdate = true;
  fpRing.visible = cone.visible = true;
}

// ---------------------------------------------------------------------------
// camera flights
let flight = null;
function flyTo(dir, dist = 2.7, ms = 2200) {
  const from = camera.position.clone();
  const to = dir.clone().normalize().multiplyScalar(dist);
  // lift the target a little so the location sits above the panel on mobile
  flight = { from, to, t0: performance.now(), ms };
  controls.autoRotate = false;
}
function stepFlight(now) {
  if (!flight) return;
  let t = Math.min(1, (now - flight.t0) / flight.ms);
  const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const r = flight.from.length() + (flight.to.length() - flight.from.length()) * e;
  const v = flight.from.clone().normalize().lerp(flight.to.clone().normalize(), e);
  if (v.lengthSq() < 1e-6) v.copy(flight.to).normalize();
  camera.position.copy(v.normalize().multiplyScalar(r * (1 + Math.sin(Math.PI * e) * 0.35)));
  if (t >= 1) flight = null;
}

// ---------------------------------------------------------------------------
// UI helpers
function toast(msg, ms = 3200) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast._h);
  toast._h = setTimeout(() => t.classList.remove("on"), ms);
}
const fmtInt = (n) => n.toLocaleString("en-US");
function fmtGsd(m) {
  if (m == null) return "—";
  if (m < 1) return `${Math.round(m * 100)} cm`;
  if (m < 1000) return `${+m.toFixed(m < 10 ? 1 : 0)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}
function catOf(s) { return CATS[catIndex[s.cat] ?? catIndex.other]; }
function colorOf(s) { return s.kind === "radar" && s.cat === "imaging" ? RADAR_COLOR : catOf(s).color; }
// times are shown in the *location's* timezone (tz-lookup, offline, loaded on demand)
const tzo = (o = {}) => (me?.tz ? { ...o, timeZone: me.tz } : o);
function fmtClock(d) { return d.toLocaleTimeString([], tzo({ hour: "2-digit", minute: "2-digit" })); }
const dayKey = (d) => d.toLocaleDateString("en-CA", tzo());
const hourAt = (d) => +d.toLocaleString("en-US", tzo({ hour: "numeric", hourCycle: "h23" }));
async function lookupTz(lat, lon) {
  try {
    const mod = await import("https://cdn.jsdelivr.net/npm/tz-lookup@6.1.25/+esm");
    return (mod.default || mod)(lat, lon);
  } catch { return null; }
}

/** "can photograph you right now" also needs light for optical cameras */
function canPhoto(s, w, sunEl) {
  if (!w.can) return false;
  if (s.kind === "radar" || s.kind === "geo-weather") return true;
  if (s.kind === "military") return true; // radar and optical mixes, unknown
  return sunEl > 0;
}

// legend
function buildLegend() {
  const counts = {};
  meta.forEach((s) => (counts[s.cat] = (counts[s.cat] || 0) + 1));
  const el = $("legend");
  el.innerHTML = "";
  CATS.forEach((c, i) => {
    if (!counts[c.k]) return;
    const b = document.createElement("button");
    b.innerHTML = `<span class="sw" style="background:${c.color};color:${c.color}"></span>${c.label} <span class="ct">${fmtInt(counts[c.k])}</span>`;
    b.dataset.i = i;
    b.onclick = () => { catOn[i] = catOn[i] ? 0 : 1; b.classList.toggle("off", !catOn[i]); };
    el.appendChild(b);
  });
  const nFresh = meta.filter((s) => s.fresh).length;
  if (nFresh) {
    const b = document.createElement("button");
    b.className = "fresh-btn";
    b.innerHTML = `<span class="sw" style="background:#fff;color:#fff"></span>★ New this month <span class="ct">${fmtInt(nFresh)}</span>`;
    b.onclick = () => {
      freshOn = !freshOn;
      b.classList.toggle("on", freshOn);
      if (freshOn) toast(`${fmtInt(nFresh)} objects launched in the last 30 days, sparkling. Fresh batches (Starlink, China's Guowang "Hulianwang Digui"…) still fly in a line: a "train".`, 6000);
    };
    el.appendChild(b);
  }
}
let freshOn = false;

// ---------------------------------------------------------------------------
// location
async function setLocation(lat, lon, label) {
  me = { lat, lon, label: label || `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`, tz: null };
  const mine = me;
  lookupTz(lat, lon).then((tz) => { if (mine === me && tz) { me.tz = tz; renderTimeline(); } });
  worker.postMessage({ type: "observer", lat, lon });
  passWorker.postMessage({ type: "observer", lat, lon });
  const p = new THREE.Vector3(...G.latLonToScene(lat, lon, 1.003));
  meGroup.position.copy(p);
  meGroup.lookAt(p.clone().multiplyScalar(2));
  meGroup.visible = true;
  $("you-empty").classList.add("hidden");
  $("you-live").classList.remove("hidden");
  $("you-place").textContent = me.label;
  flyTo(p, isMobile ? Math.min(5, 3.1 / Math.min(1, (innerWidth / innerHeight) * 1.5)) : 3.1);
  if (isMobile) $("you").classList.add("collapsed");
  requestPasses();
  if (!label) reverseGeocode(lat, lon);
  if (sel >= 0) showEye(sel);
  pickMode = false;
}

async function reverseGeocode(lat, lon) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&lat=${lat}&lon=${lon}`);
    const j = await r.json();
    const a = j.address || {};
    const place = a.city || a.town || a.village || a.county || a.state || j.name;
    if (place && me) { me.label = [place, a.country].filter(Boolean).join(", "); $("you-place").textContent = me.label; }
  } catch { /* keep coordinates */ }
}

$("btn-locate").onclick = () => {
  if (!navigator.geolocation) return toast("This browser can't share its location. Search a place or click the globe.");
  $("btn-locate").lastChild.textContent = " Locating…";
  navigator.geolocation.getCurrentPosition(
    (pos) => setLocation(pos.coords.latitude, pos.coords.longitude),
    () => { $("btn-locate").lastChild.textContent = " Use my location"; toast("Location blocked. Search a place or click the globe instead."); },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 }
  );
};

$("search").onsubmit = async (e) => {
  e.preventDefault();
  const q = $("search-q").value.trim();
  if (!q) return;
  const box = $("search-results");
  box.innerHTML = `<div class="fine">searching…</div>`;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`);
    const list = await r.json();
    box.innerHTML = "";
    if (!list.length) box.innerHTML = `<div class="fine">nothing found</div>`;
    list.forEach((it) => {
      const b = document.createElement("button");
      b.textContent = it.display_name;
      b.onclick = () => { box.innerHTML = ""; setLocation(+it.lat, +it.lon, it.display_name.split(",").slice(0, 2).join(",")); };
      box.appendChild(b);
    });
  } catch { box.innerHTML = `<div class="fine">search failed; try clicking the globe</div>`; }
};

let pickMode = true;

// most-watched places (computed once on the landing screen)
const CITIES = [
  ["New York", 40.71, -74.01], ["London", 51.51, -0.13], ["Tokyo", 35.68, 139.69], ["Beijing", 39.90, 116.41],
  ["Moscow", 55.76, 37.62], ["Kyiv", 50.45, 30.52], ["Tel Aviv", 32.09, 34.78], ["Taipei", 25.03, 121.57],
  ["Pyongyang", 39.04, 125.76], ["Tehran", 35.69, 51.39], ["Washington", 38.90, -77.04], ["Paris", 48.86, 2.35],
  ["São Paulo", -23.55, -46.63], ["Lagos", 6.52, 3.38], ["Mumbai", 19.08, 72.88], ["Sydney", -33.87, 151.21],
].map(([name, lat, lon]) => ({ name, lat, lon }));
function renderBoard(rows, done) {
  $("board").classList.remove("hidden");
  $("board-p").textContent = done < 1 ? `${Math.round(done * 100)}%` : "click one";
  const max = Math.max(...rows.map((r) => r.n), 1);
  $("board-rows").innerHTML = "";
  [...rows].sort((a, b) => b.n - a.n).forEach((r) => {
    const b = document.createElement("button");
    b.className = "board-row";
    b.innerHTML = `<span>${r.name}${r.spies ? `<span class="spy">●${r.spies}</span>` : ""}</span><span><div class="bar" style="width:${(r.n / max) * 100}%"></div></span><span class="n">${r.n}</span>`;
    b.title = `${r.n} different satellites could have photographed ${r.name} in the last 24 hours${r.spies ? `, ${r.spies} of them spy satellites` : ""}`;
    b.onclick = () => setLocation(r.lat, r.lon, r.name);
    $("board-rows").appendChild(b);
  });
}
$("grab").onclick = () => $("you").classList.toggle("collapsed");
$("btn-move").onclick = () => {
  $("you-live").classList.add("hidden");
  $("you-empty").classList.remove("hidden");
  pickMode = true;
};

// ---------------------------------------------------------------------------
// passes (next 24 h)
let passes = [], pastPasses = [], passBase = 0;
/** "in the last 24 hours, N different satellites could have photographed you" */
function updatePast() {
  const ids = new Set(pastPasses.filter((p) => { const s = meta[p.i]; return s.kind === "radar" || s.kind === "military" || s.kind === "spy" ? true : p.sun > 0; }).map((p) => p.i));
  const spies = new Set(pastPasses.filter((p) => meta[p.i].cat === "spy").map((p) => p.i));
  pastStat = { n: ids.size, spies: spies.size, passes: pastPasses.length };
  $("past-n").textContent = ids.size;
  $("past-sub").textContent = `${pastPasses.length} passes${spies.size ? `, including ${spies.size} spy satellite${spies.size > 1 ? "s" : ""}` : ""}`;
  $("past").classList.remove("hidden");
}
let pastStat = null;

// naked-eye passes of the space stations (and Hubble)
let visible = [], visibleReady = false;
function fmtWhen(t) {
  const d = new Date(t), now = new Date(simNow());
  const day = dayKey(d) === dayKey(now) ? (hourAt(d) >= 17 ? "Tonight" : "Today") : dayKey(d) === dayKey(new Date(now.getTime() + 86400e3)) ? "Tomorrow" : d.toLocaleDateString([], tzo({ weekday: "short" }));
  return `${day} ${fmtClock(d)}`;
}
function niceVis(v) {
  if (v.train) return `${v.train.name.replace(/^HULIANWANG DIGUI$/, "Guowang").replace(/^STARLINK$/, "Starlink").replace(/^KUIPER$/, "Kuiper")} train`;
  return meta[v.i].name.replace(/ \(ZARYA\)/, "").replace(/ \(TIANHE\)/, " (Tiangong)").replace(/HUBBLE SPACE TELESCOPE \(HST\)/, "Hubble").replace(/^BLUEWALKER-3$/, "BlueWalker 3");
}
// .ics for a naked-eye pass: works with Apple/Google/Outlook calendars, no account needed
function downloadIcs(v) {
  const z = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const name = niceVis(v);
  const how = `Appears in the ${G.compass(v.azStart)}, highest (${Math.round(v.el)}°) in the ${G.compass(v.azBest)}, disappears in the ${G.compass(v.azEnd)}.`;
  const esc = (s) => s.replace(/[\\;,]/g, (c) => "\\" + c);
  const url = `https://ps12007.github.io/overhead/#@${me.lat.toFixed(4)},${me.lon.toFixed(4)}`;
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Overhead//satellite passes//EN", "BEGIN:VEVENT",
    `UID:${v.i}-${Math.round(v.start)}@overhead`, `DTSTAMP:${z(Date.now())}`, `DTSTART:${z(v.start - 60e3)}`, `DTEND:${z(v.end + 60e3)}`,
    `SUMMARY:${esc(`🛰 Look up: ${name}`)}`,
    `DESCRIPTION:${esc(`${how} Look for a steady moving star (no blinking). ${url}`)}`,
    `LOCATION:${esc(me.label)}`, `URL:${url}`,
    "BEGIN:VALARM", "TRIGGER:-PT5M", "ACTION:DISPLAY", `DESCRIPTION:${esc(`${name} in 5 minutes: look ${G.compass(v.azStart)}`)}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n") + "\r\n";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  a.download = `${name.replace(/\W+/g, "-").toLowerCase()}-pass.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Calendar event saved: ${name}, ${fmtWhen(v.start)}. Reminder 5 min before.`);
}
function renderLookup() {
  const t = simNow();
  const up = visible.filter((v) => v.end > t);
  const box = $("lookup");
  if (!up.length) {
    $("lookup-v").textContent = "No naked-eye passes for 5 days";
    $("lookup-s").textContent = "The ISS, Tiangong and this month's satellite trains all cross your sky in daylight (or in Earth's shadow) this week. Visible spells come and go every few weeks.";
    $("lookup-more").textContent = "";
    box.onclick = null;
    box.classList.remove("hidden");
    return;
  }
  // the stations first if they're up within a day of anything else: they're the brightest
  const v = up[0], s = meta[v.i];
  const nice = niceVis(v);
  const mins = Math.max(1, Math.round((v.end - v.start) / 60e3));
  $("lookup-v").textContent = `${nice} · ${v.start <= t ? "NOW" : fmtWhen(v.start)}`;
  $("lookup-s").textContent = `Appears in the ${G.compass(v.azStart)}, climbs to ${Math.round(v.el)}° in the ${G.compass(v.azBest)}, gone in the ${G.compass(v.azEnd)} · ${mins} min · ${v.train ? `a "string of pearls": ${v.train.n} satellites from one launch this month, still in a line` : /BLUE(WALKER|BIRD)/.test(s.name) ? "one of the brightest things in the night sky (a 64 m² antenna)" : "a bright moving star"}`;
  $("lookup-more").textContent = up.length > 1 ? `then ${up.slice(1, 3).map((x) => `${niceVis(x)} ${fmtWhen(x.start)}`).join(" · ")}` : "";
  $("btn-cal").classList.toggle("hidden", v.start <= t);
  $("btn-cal").onclick = (e) => { e.stopPropagation(); downloadIcs(v); };
  box.onclick = () => {
    selectSat(v.i);
    jumpTo(v.tBest - 60e3);
    if (warp > 60) setWarp(1);
    flyTo(meGroup.position.clone(), isMobile ? 4 : 3.1, 1400);
    toast(`Jumped to ${fmtWhen(v.tBest)}: watch ${nice} cross your sky. Press Now to return.`, 6000);
    if (v.train) { freshOn = true; document.querySelector(".fresh-btn")?.classList.add("on"); updateFlagsOnly(); }
  };
  box.classList.remove("hidden");
}

// spy-pass alerts (only while this tab is open: no server, no push)
let alertTimer = null;
$("btn-bell").onclick = async (e) => {
  e.stopPropagation();
  if (alertTimer) { clearTimeout(alertTimer); alertTimer = null; $("btn-bell").classList.remove("on"); $("btn-bell").textContent = "Alert me"; return; }
  const spy = nextPass((s) => s.cat === "spy");
  if (!spy) return toast("No spy satellite passes in the next 24 hours");
  if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission();
  const s = meta[spy.i];
  const wait = (spy.start - simNow()) / warp - 120e3;
  const fire = () => {
    const msg = `${s.name} passes over you in 2 minutes: look ${G.compass(spy.az)}, ${Math.round(spy.el)}° up.`;
    toast("🛰 " + msg, 12000);
    if ("Notification" in window && Notification.permission === "granted") new Notification("Spy satellite incoming", { body: msg });
    $("btn-bell").classList.remove("on"); $("btn-bell").textContent = "Alert me";
    alertTimer = null;
  };
  alertTimer = setTimeout(fire, Math.max(0, wait));
  $("btn-bell").classList.add("on");
  $("btn-bell").textContent = "Alert set";
  toast(`We'll ping you 2 minutes before ${s.name} (keep this tab open)`);
};
function requestPasses() {
  if (!me) return;
  passBase = simNow();
  passes = [];
  pastPasses = [];
  $("pass-progress").textContent = "0%";
  $("spy-next").textContent = "computing…";
  $("wave-next").textContent = "computing…";
  passWorker.postMessage({ type: "passes", t: passBase - 24 * 3600e3, hours: 48, key: passBase });
  passWorker.postMessage({ type: "visible", t: passBase, hours: 120, key: passBase });
  visibleReady = false;
  $("lookup").classList.add("hidden");
}

function renderTimeline() {
  const el = $("timeline");
  el.innerHTML = "";
  if (!me) return;
  const W = el.clientWidth || 300, H = 92, span = 24 * 3600e3;
  // night shading
  let nightStart = null;
  for (let k = 0; k <= 96; k++) {
    const t = passBase + (span * k) / 96;
    const night = G.sunElevation(me.lat, me.lon, new Date(t)) < 0;
    if (night && nightStart === null) nightStart = k;
    if ((!night || k === 96) && nightStart !== null) {
      const d = document.createElement("div");
      d.className = "night";
      d.style.left = `${(nightStart / 96) * 100}%`;
      d.style.width = `${((k - nightStart) / 96) * 100}%`;
      el.appendChild(d);
      nightStart = null;
    }
  }
  for (let h = 0; h <= 24; h += 6) {
    const d = document.createElement("div");
    d.className = "tick";
    d.style.left = `${(h / 24) * 100}%`;
    d.textContent = h === 0 ? "now" : `+${h}h`;
    if (h > 0 && h < 24) el.appendChild(d);
  }
  passes.forEach((p) => {
    const s = meta[p.i];
    const d = document.createElement("div");
    d.className = "ev";
    const x = ((p.start - passBase) / span) * 100;
    const h = 8 + (Math.max(0, p.el) / 90) * (H - 30);
    d.style.left = `${x}%`;
    d.style.height = `${h}px`;
    d.style.bottom = "14px";
    const c = colorOf(s);
    d.style.background = c;
    d.style.boxShadow = `0 0 6px ${c}`;
    d.style.opacity = s.cat === "spy" ? 1 : 0.65;
    if (s.cat === "spy") d.style.width = "4px";
    d.title = `${s.name}: ${fmtClock(new Date(p.start))}, ${Math.round(p.el)}° up`;
    d.onclick = () => selectSat(p.i);
    el.appendChild(d);
  });
  const now = document.createElement("div");
  now.className = "now";
  now.id = "tl-now";
  el.appendChild(now);
  $("pass-progress").textContent = `${passes.length} imaging passes`;
}

function nextPass(filter) {
  const t = simNow();
  return passes.find((p) => p.end >= t && filter(meta[p.i], p));
}

function updateCards() {
  if (!me) return;
  const t = simNow();
  if (passes.length) {
    const spy = nextPass((s) => s.cat === "spy");
    if (spy) {
      const s = meta[spy.i];
      const now = spy.start <= t;
      const stale = s.age > 10; // amateur elements drift: say so
      $("spy-next").textContent = now ? "NOW" : (stale ? "~" : "") + G.fmtDuration((spy.start - t) / 1000);
      $("spy-sub").textContent = `${s.name} · ${Math.round(spy.el)}° up, look ${G.compass(spy.az)} · ${spy.sun > 0 ? "daylight" : "dark"}${stale ? ` · tracking data ${Math.round(s.age)} d old` : ""}`;
      $("card-spy").onclick = () => selectSat(spy.i);
    } else { $("spy-next").textContent = "none in 24h"; $("spy-sub").textContent = ""; }
    const wave = nextPass((s, p) => s.gsd != null && s.gsd <= 0.5 && s.cat !== "spy" && s.kind !== "radar" && p.sun > 5);
    if (wave) {
      const s = meta[wave.i];
      const now = wave.start <= t;
      $("wave-next").textContent = now ? "NOW" : G.fmtDuration((wave.start - t) / 1000);
      // a person seen from above is ~0.5 m across (shoulders)
      const px = Math.max(1, Math.round(0.5 / s.gsd));
      $("wave-sub").textContent = `${s.name} at ${fmtClock(new Date(wave.tBest))}, look ${G.compass(wave.az)}. You'll be ${px === 1 ? "one pixel" : `~${px} pixels wide`}`;
      $("card-wave").onclick = () => selectSat(wave.i);
    } else { $("wave-next").textContent = "—"; $("wave-sub").textContent = "no sunlit optical pass in the next 24 h"; }
  }
  const tl = $("tl-now");
  if (tl) tl.style.left = `${Math.min(100, ((t - passBase) / (24 * 3600e3)) * 100)}%`;
  if (t - passBase > 20 * 3600e3 || t < passBase - 60e3) requestPasses();
}

// "above you now" list + big number + laser links
function updateWatchers() {
  if (!me || !frameA) return;
  const t = simNow();
  const sunEl = G.sunElevation(me.lat, me.lon, new Date(t));
  const w = watchingNow.map((x) => ({ ...x, s: meta[x.i] }));
  w.forEach((x) => (x.photo = canPhoto(x.s, x, sunEl)));
  const nPhoto = w.filter((x) => x.photo).length;
  $("n-watch").textContent = nPhoto;
  const light = sunEl > 0 ? `Sun ${Math.round(sunEl)}° up: optical cameras can see you.` : sunEl > -6 ? "Twilight: cameras struggle; radar doesn't care." : "Night: only radar and infrared see you now.";
  $("sky-line").textContent = light;
  w.sort((a, b) => (b.photo - a.photo) || ((b.s.cat === "spy") - (a.s.cat === "spy")) || (b.el - a.el));
  $("above-count").textContent = `${w.length} overhead`;
  const ul = $("watchers");
  ul.innerHTML = "";
  w.slice(0, 16).forEach((x) => {
    const li = document.createElement("li");
    li.className = (x.photo ? "can " : "") + (x.s.cat === "spy" ? "spy" : "");
    li.innerHTML = `<span class="sw" style="background:${colorOf(x.s)};box-shadow:0 0 8px ${colorOf(x.s)}"></span><span class="nm">${x.s.name}<small>${x.s.sensor ? fmtGsd(x.s.gsd) : catOf(x.s).label}</small></span><span class="el">${x.photo ? "● " : ""}${Math.round(x.el)}° ${G.compass(x.az)}</span>`;
    li.onclick = () => selectSat(x.i);
    li.onmouseenter = () => (hoverList = x.i);
    li.onmouseleave = () => (hoverList = -1);
    ul.appendChild(li);
  });
  // census of everything above the horizon
  const cen = frameA.census || {};
  const total = Object.values(cen).reduce((a, b) => a + b, 0);
  $("census-n").textContent = fmtInt(total);
  const order = CATS.filter((c) => cen[c.k]).sort((a, b) => cen[b.k] - cen[a.k]);
  $("census-bar").innerHTML = order.map((c) => `<i style="flex-grow:${cen[c.k]};background:${c.color};color:${c.color}" title="${c.label}: ${cen[c.k]}"></i>`).join("");
  $("census-l").innerHTML = order.slice(0, 6).map((c) => `<span><i style="background:${c.color}"></i>${c.label} <b>${fmtInt(cen[c.k])}</b></span>`).join("");

  // flags for the shader
  const f = flagAttr.array;
  f.fill(0);
  if (freshOn) meta.forEach((m, i) => { if (m.fresh) f[i] = 3; });
  if (highlight) for (const i of highlight) f[i] = 3;
  w.forEach((x) => { if (x.photo) f[x.i] = 1; });
  if (sel >= 0) f[sel] = 2;
  flagAttr.needsUpdate = true;
  const nowSet = w.filter((x) => x.photo).map((x) => x.i);
  const prev = new Set(linkSet);
  nowSet.filter((i) => !prev.has(i)).slice(0, 3).forEach((i, k) => setTimeout(() => sound.gained(meta[i].cat === "spy" ? "spy" : "sat"), k * 180));
  linkSet = nowSet;
}
let linkSet = [];
function updateFlagsOnly() {
  const f = flagAttr.array;
  f.fill(0);
  if (freshOn) meta.forEach((m, i) => { if (m.fresh) f[i] = 3; });
  if (highlight) for (const i of highlight) f[i] = 3;
  if (sel >= 0) f[sel] = 2;
  flagAttr.needsUpdate = true;
}

function updateLinks() {
  const pos = linkGeo.attributes.position.array, col = linkGeo.attributes.color.array;
  if (!me) { linkGeo.setDrawRange(0, 0); return; }
  const o = meGroup.position;
  const v = new THREE.Vector3();
  let n = 0;
  for (const i of linkSet) {
    if (n >= MAX_LINKS) break;
    satPos(i, v);
    if (v.lengthSq() < 0.25) continue;
    const c = new THREE.Color(colorOf(meta[i]));
    pos.set([o.x, o.y, o.z, v.x, v.y, v.z], n * 6);
    col.set([c.r * 0.15, c.g * 0.15, c.b * 0.15, c.r, c.g, c.b], n * 6);
    n++;
  }
  linkGeo.attributes.position.needsUpdate = linkGeo.attributes.color.needsUpdate = true;
  linkGeo.setDrawRange(0, n * 2);
}

// ---------------------------------------------------------------------------
// selected satellite panel
function selectSat(i) {
  sel = i;
  const s = meta[i];
  $("sat").classList.remove("hidden");
  $("sat-cat").textContent = `${catOf(s).label}${s.kind === "radar" ? " · radar" : ""} · NORAD ${s.id}`;
  $("sat-cat").style.color = colorOf(s);
  $("sat-name").textContent = s.name;
  $("sat-op").textContent = [s.operator, s.sensor].filter(Boolean).join(" · ");
  $("sat-note").textContent = s.note || "";
  worker.postMessage({ type: "track", i, t: simNow() });
  satPts.material.uniforms.uSel.value = i;
  updateSatPanel();
  showEye(i);
  if (isMobile) $("you").classList.add("hidden");
}
$("sat-close").onclick = () => {
  clearInterval(lapseTimer);
  if (riding) setRide(false);
  sel = -1;
  $("sat").classList.add("hidden");
  orbitLine.visible = fpRing.visible = cone.visible = false;
  if (isMobile) $("you").classList.remove("hidden");
};

function updateSatPanel() {
  if (sel < 0) return;
  const s = meta[sel];
  const p = satPos(sel);
  const alt = (p.length() - 1) * G.RE;
  let speed = 0;
  if (frameA && frameB) {
    const k = sel * 3, a = frameA.pos, b = frameB.pos;
    // ECF speed is close to inertial for LEO; good enough for display
    speed = (Math.hypot(b[k] - a[k], b[k + 1] - a[k + 1], b[k + 2] - a[k + 2]) * G.RE) / ((frameB.t - frameA.t) / 1000);
  }
  const w = watchingNow.find((x) => x.i === sel);
  const sunEl = me ? G.sunElevation(me.lat, me.lon, new Date(simNow())) : 0;
  const st = $("sat-status");
  st.className = "sat-status";
  if (!me) st.textContent = "Set your location to see if it can see you";
  else if (w && canPhoto(s, w, sunEl)) { st.textContent = `● Can photograph you now · ${Math.round(w.el)}° up, ${G.compass(w.az)}`; st.classList.add(s.cat === "spy" ? "spy" : "can"); }
  else if (w && w.can) st.textContent = `Overhead, but it's dark: optical camera blind`;
  else if (w) st.textContent = `Above your horizon · ${Math.round(w.el)}° up, ${G.compass(w.az)}`;
  const npj = me && passes.find((q) => q.i === sel && q.start > simNow() + 30e3);
  $("btn-jump").classList.toggle("hidden", !npj);
  if (npj) $("btn-jump").onclick = () => {
    jumpTo(npj.tBest - 45e3);
    if (warp > 60) setWarp(1);
    if (me) flyTo(meGroup.position.clone(), isMobile ? 4 : 3.1, 1400);
    toast(`Jumped to ${fmtClock(new Date(npj.tBest))}: ${meta[sel].name} passes ${Math.round(npj.el)}° up. Press Now to return.`, 6000);
  };
  if (!me || w) { /* status set above */ }
  else {
    const np = passes.find((q) => q.i === sel && q.end >= simNow());
    st.textContent = np ? `Next pass over you in ${G.fmtDuration((np.start - simNow()) / 1000)}` : (s.watcher ? "Below your horizon" : "Below your horizon");
  }
  const rows = [
    ["Altitude", `${fmtInt(Math.round(alt))} km`],
    ["Speed", speed ? `${speed.toFixed(2)} km/s` : "—"],
    ["Orbit", s.period ? (s.period > 1400 && s.period < 1500 ? "geostationary" : `${Math.round(s.period)} min`) : "—"],
    ["Inclination", `${s.incl?.toFixed(1)}°`],
  ];
  if (s.gsd != null) rows.push(["Resolution", fmtGsd(s.gsd)], ["Swath", s.swath ? `${s.swath} km` : "—"]);
  if (s.fresh) rows.push(["Launched", "this month ★"]);
  rows.push(["Data age", `${s.age} days`], ["Source", s.src === "amateur" ? "amateur observers" : "CelesTrak"]);
  $("sat-stats").innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
}

// ---------------------------------------------------------------------------
// the eye: what does this satellite see of you?
let eyeToken = 0, lapseTimer = null;
async function showEye(i) {
  const s = meta[i];
  const token = ++eyeToken;
  const tabs = $("eye-tabs");
  tabs.innerHTML = "";
  $("res").classList.add("hidden");
  $("eye").classList.remove("hidden");
  const img = $("eye-img"), cv = $("eye-canvas");
  const showLoading = (on, msg = "developing…") => { $("eye-loading").classList.toggle("hidden", !on); $("eye-loading").textContent = msg; };
  if (!me) {
    img.classList.add("hidden"); cv.classList.add("hidden");
    $("eye-tag").innerHTML = "";
    showLoading(true, "set your location first");
    $("eye-title").textContent = "What it sees of you";
    $("eye-meta").textContent = "";
    $("eye-credit").textContent = "";
    return;
  }
  const views = [];
  const credit = { pc: "Real image: Copernicus Sentinel-2 / USGS Landsat via Microsoft Planetary Computer (open data).", gibs: "Real image: NASA GIBS / Worldview.", esri: "Simulation: Esri World Imagery (Esri, Maxar, Earthstar Geographics) resampled to this satellite's resolution." };
  try {
    if (s.imagery === "sentinel-1") {
      showLoading(true, "searching the radar archive…");
      const plat = s.name.toLowerCase().replace(/ .*/, "");
      // radar swaths often clip a city: newest scene that fills the frame, own satellite first,
      // then its twin(s); otherwise the fullest we saw
      let pick = null, best = -1, own = true;
      for (const filt of [(p) => (p.platform || "") === plat, null]) {
        const cands = await IMG.realScenes("sentinel-1-rtc", me.lat, me.lon, filt, true);
        for (const c of cands.slice(0, 5)) {
          if (token !== eyeToken) return;
          let f = 0;
          try { f = await IMG.filled(c.url); } catch { /* next */ }
          if (f > best) { best = f; pick = c; }
          if (f > 0.97) break;
        }
        if (best > 0.97) break;
      }
      if (pick) own = pick.platform === plat;
      if (token !== eyeToken) return;
      (pick ? [pick] : cands.slice(0, 1)).forEach((sc) => views.push({
        label: "Its latest radar image of you", kind: "img", url: sc.url, credit: "Real image: Copernicus Sentinel-1 radar (terrain-corrected) via Microsoft Planetary Computer. False colour: VV red, VH green, VV/VH blue; water is dark, buildings bright.",
        tag: `<b>${own ? s.name : sc.platform.toUpperCase() + " (its twin)"}</b> · radar · ${sc.when.toLocaleString([], tzo({ dateStyle: "medium", timeStyle: "short" }))} · ${sc.widthKm.toFixed(0)} km across · works through cloud & at night`,
        meta: `${Math.round((Date.now() - sc.when) / 86400e3)} days ago`,
      }));
    } else if (s.imagery === "sentinel-2" || s.imagery === "landsat") {
      const coll = s.imagery === "sentinel-2" ? "sentinel-2-l2a" : "landsat-c2-l2";
      const plat = s.name.replace(/^SENTINEL-2/, "Sentinel-2").replace(/^LANDSAT /, "landsat-");
      showLoading(true, "searching the archive…");
      let scenes = await IMG.realScenes(coll, me.lat, me.lon, (p) => (p.platform || "").toLowerCase() === plat.toLowerCase());
      let own = true;
      if (!scenes.length) { scenes = await IMG.realScenes(coll, me.lat, me.lon); own = false; }
      if (token !== eyeToken) return;
      // newest scene is mostly cloud? lead with the newest clear one
      if (scenes.length > 1 && (scenes[0].cloud ?? 0) > 60) scenes.reverse();
      scenes.forEach((sc) => views.push({
        label: sc.clear ? "Latest clear photo" : `Latest photo${(sc.cloud ?? 0) > 60 ? " (cloudy)" : " of you"}`,
        kind: "img", url: sc.url, credit: credit.pc,
        tag: `<b>${own ? s.name : sc.platform}</b> · ${sc.when.toLocaleString([], tzo({ dateStyle: "medium", timeStyle: "short" }))} · ${Math.round(sc.cloud ?? 0)}% cloud · ${sc.widthKm.toFixed(1)} km across`,
        meta: `${Math.round((Date.now() - sc.when) / 86400e3)} days ago`,
      }));
    } else if (s.imagery === "modis" || s.imagery === "viirs") {
      showLoading(true, "fetching today's pass…");
      const days = IMG.dailyScenes(s.imagery, s.name, me.lat, me.lon);
      const okToday = await IMG.firstNonBlank([days[0]]);
      if (token !== eyeToken) return;
      (okToday ? days : [days[1]]).forEach((sc) => views.push({
        label: sc.label === "today" ? "Today" : "Yesterday", kind: "img", url: sc.url, credit: credit.gibs,
        tag: `<b>${s.sensor}</b> · daily mosaic, ${sc.label} · ${Math.round(sc.widthKm)} km across`, meta: sc.label,
      }));
    } else if (s.imagery === "goes" || s.imagery === "himawari") {
      showLoading(true, "tuning in…");
      const latest = await IMG.firstNonBlank(IMG.geoScene(s.name, me.lat, me.lon));
      if (token !== eyeToken) return;
      (latest ? [latest] : []).forEach((sc) => views.push({
        label: "Its view, minutes ago", kind: "img", url: sc.url, credit: credit.gibs,
        tag: `<b>${s.name}</b> · ${fmtClock(sc.when)} (${Math.round((Date.now() - sc.when) / 60e3)} min ago) · ${Math.round(sc.widthKm)} km across`, meta: "near-live",
      }));
    }
  } catch (err) {
    console.warn(err);
  }
  if (s.imagery === "sentinel-2") views.push({ label: "Through the seasons", kind: "lapse", credit: credit.pc });
  if (s.gsd != null && s.gsd < 50) views.push({ label: "Simulated sharpness", kind: "sim", gsd: s.gsd, credit: credit.esri });
  if (!views.length) views.push({ label: "Simulated sharpness", kind: "sim", gsd: null, credit: credit.esri });
  if (token !== eyeToken) return;

  const open = async (v, btn) => {
    tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
    $("eye-credit").textContent = v.credit;
    $("eye-title").textContent = v.kind === "sim" ? "Its resolution, simulated" : "What it saw of you";
    $("eye-meta").textContent = v.meta || "";
    clearInterval(lapseTimer);
    if (v.kind === "lapse") {
      $("res").classList.add("hidden");
      cv.classList.add("hidden");
      img.classList.remove("hidden");
      showLoading(true, "collecting a year of clear days…");
      let frames;
      try { frames = await IMG.seasons(me.lat, me.lon); } catch { frames = []; }
      if (token !== eyeToken) return;
      if (!frames.length) { showLoading(true, "no clear days found"); return; }
      // preload so the flipbook doesn't stutter
      let loaded = 0;
      const imgs = await Promise.all(frames.map((f) => IMG.loadImage(f.url).then((im) => { loaded++; showLoading(true, `developing ${loaded}/${frames.length}…`); return im; }).catch(() => null)));
      if (token !== eyeToken) return;
      const ok = frames.map((f, k) => ({ ...f, im: imgs[k] })).filter((f) => f.im);
      showLoading(false);
      let k = 0;
      const show = () => {
        const f = ok[k % ok.length];
        img.src = f.im.src;
        $("eye-tag").innerHTML = `<b>${f.when.toLocaleDateString([], { month: "long", year: "numeric" })}</b> · Sentinel-2 · ${Math.round(f.cloud)}% cloud · ${ok.map((_, j) => (j === k % ok.length ? "●" : "·")).join("")}`;
        k++;
      };
      show();
      lapseTimer = setInterval(show, 900);
      $("eye-meta").textContent = `${ok.length} clear months`;
      return;
    }
    if (v.kind === "img") {
      $("res").classList.add("hidden");
      cv.classList.add("hidden");
      img.classList.remove("hidden");
      showLoading(true);
      img.onload = () => token === eyeToken && showLoading(false);
      img.onerror = () => token === eyeToken && showLoading(true, "image unavailable");
      img.src = v.url;
      $("eye-tag").innerHTML = v.tag;
    } else {
      img.classList.add("hidden");
      cv.classList.remove("hidden");
      $("res").classList.remove("hidden");
      const slider = $("res-slider");
      const toV = (g) => (Math.log(g / 0.1) / Math.log(300)) * 100;
      const toG = (x) => 0.1 * Math.pow(300, x / 100);
      slider.value = toV(v.gsd ?? 0.5);
      const draw = async () => {
        const g = toG(+slider.value);
        $("res-val").textContent = fmtGsd(g);
        showLoading(true);
        const zoom = g > 4 ? 16 : g > 1.2 ? 17 : 18;
        const info = await IMG.simulate(cv, me.lat, me.lon, g, zoom);
        if (token !== eyeToken) return;
        showLoading(false);
        const out = g < info.mpp * 0.95 ? ` · reference is ${fmtGsd(info.mpp)}: the real thing is sharper still` : "";
        $("eye-tag").innerHTML = `<b>${s.name}</b> at ${fmtGsd(v.gsd)} · slider: ${fmtGsd(g)} · ${Math.round(info.widthM)} m across${out}`;
      };
      slider.oninput = () => { clearTimeout(draw._t); draw._t = setTimeout(draw, 120); };
      await draw();
    }
  };
  views.forEach((v, k) => {
    const b = document.createElement("button");
    b.textContent = v.label;
    b.onclick = () => open(v, b);
    tabs.appendChild(b);
    if (k === 0) open(v, b);
  });
}

// ---------------------------------------------------------------------------
// a small procedural spacecraft for the selected satellite (seen when riding along)
const craft = (() => {
  const g = new THREE.Group();
  // output is linear (see renderer setup), so lit materials need generous light
  const sunLight = new THREE.DirectionalLight(0xfff1d6, 9);
  scene.add(sunLight, sunLight.target, new THREE.AmbientLight(0x8890b0, 2.2));
  // gold multi-layer insulation: crinkly via a noise canvas
  const foil = document.createElement("canvas");
  foil.width = foil.height = 128;
  const fx = foil.getContext("2d");
  for (let k = 0; k < 900; k++) {
    const v = 150 + Math.random() * 105;
    fx.fillStyle = `rgb(${v},${v * 0.78},${v * 0.36})`;
    fx.fillRect(Math.random() * 128, Math.random() * 128, 3 + Math.random() * 10, 2 + Math.random() * 6);
  }
  const foilTex = new THREE.CanvasTexture(foil);
  foilTex.colorSpace = THREE.SRGBColorSpace;
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffd27a, map: foilTex, metalness: 0.85, roughness: 0.32, emissive: 0x5a3a0a, emissiveIntensity: 0.8 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1, 1), bodyMat);
  g.add(body);
  // solar wings with a cell grid
  const cells = document.createElement("canvas");
  cells.width = 256; cells.height = 64;
  const cx2 = cells.getContext("2d");
  const pg = cx2.createLinearGradient(0, 0, 256, 64);
  pg.addColorStop(0, "#1b3f8f"); pg.addColorStop(0.5, "#3a6fd0"); pg.addColorStop(1, "#1b3f8f");
  cx2.fillStyle = pg; cx2.fillRect(0, 0, 256, 64);
  cx2.strokeStyle = "#9fc2ff"; cx2.lineWidth = 1;
  for (let x = 0; x <= 256; x += 16) { cx2.beginPath(); cx2.moveTo(x, 0); cx2.lineTo(x, 64); cx2.stroke(); }
  for (let y = 0; y <= 64; y += 16) { cx2.beginPath(); cx2.moveTo(0, y); cx2.lineTo(256, y); cx2.stroke(); }
  const panelMat = new THREE.MeshStandardMaterial({ map: Object.assign(new THREE.CanvasTexture(cells), { colorSpace: THREE.SRGBColorSpace }), metalness: 0.6, roughness: 0.25, emissive: 0x1a3370, emissiveIntensity: 0.9, side: THREE.DoubleSide });
  const wingGeo = new THREE.BoxGeometry(0.06, 4, 1.1);
  const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 6.5, 6), new THREE.MeshStandardMaterial({ color: 0x999999, metalness: 0.9, roughness: 0.4 }));
  g.add(strut);
  [-1, 1].forEach((sgn) => { const w = new THREE.Mesh(wingGeo, panelMat); w.position.y = sgn * 2.6; g.add(w); });
  // camera lens pointing down (-z in local frame = towards Earth)
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 0.5, 20), new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.95, roughness: 0.1 }));
  lens.rotation.x = Math.PI / 2; lens.position.z = -0.7;
  g.add(lens);
  const glass = new THREE.Mesh(new THREE.CircleGeometry(0.28, 20), new THREE.MeshBasicMaterial({ color: 0x5ab8ff }));
  glass.position.z = -0.96; glass.rotation.y = Math.PI;
  g.add(glass);
  g.visible = false;
  scene.add(g);
  return { g, sunLight, wings: g.children.filter((c) => c.geometry === wingGeo) };
})();
const _cx = new THREE.Vector3(), _cy = new THREE.Vector3(), _cz = new THREE.Vector3(), _m4 = new THREE.Matrix4();
function updateCraft() {
  const near = sel >= 0 && frameA && frameB && (riding || camera.position.distanceTo(satPos(sel)) < 0.6);
  craft.g.visible = !!near;
  if (!near) return;
  const p = satPos(sel);
  const k = sel * 3, a = frameA.pos, b = frameB.pos;
  _cx.set(b[k] - a[k], b[k + 1] - a[k + 1], b[k + 2] - a[k + 2]).normalize(); // along-track
  _cz.copy(p).normalize();                                                    // up (lens faces -z = down)
  _cy.crossVectors(_cz, _cx).normalize();
  _cx.crossVectors(_cy, _cz);
  _m4.makeBasis(_cx, _cy, _cz);
  craft.g.position.copy(p);
  craft.g.quaternion.setFromRotationMatrix(_m4);
  const scale = meta[sel].cat === "station" ? 0.008 : 0.0055; // exaggerated ~20x so you can see it
  craft.g.scale.setScalar(scale);
  craft.wings.forEach((w) => (w.scale.z = meta[sel].cat === "station" ? 2.2 : 1));
  craft.sunLight.position.copy(p).add(U.uSun.value.clone().multiplyScalar(5));
  craft.sunLight.target.position.copy(p);
}

// ---------------------------------------------------------------------------
// ride along: camera flies with the selected satellite
let riding = false;
const _vel = new THREE.Vector3(), _up = new THREE.Vector3(), _look = new THREE.Vector3();
function setRide(on) {
  riding = on && sel >= 0;
  controls.enabled = !riding;
  document.body.classList.toggle("riding", riding);
  $("btn-ride").classList.toggle("on", riding);
  $("btn-ride").textContent = riding ? "Stop riding" : "Ride along";
  orbitLine.visible = !riding && sel >= 0;
  if (riding && warp < 60) setWarp(60);
  if (riding) toast("Riding along at 60× speed");
  if (!riding) { flyTo(camera.position.clone(), Math.max(2.8, camera.position.length() + 1.2), 1600); }
}
function stepRide() {
  if (!riding || sel < 0 || !frameA || !frameB) return;
  const p = satPos(sel);
  if (p.lengthSq() < 0.25) return;
  const k = sel * 3, a = frameA.pos, b = frameB.pos;
  _vel.set(b[k] - a[k], b[k + 1] - a[k + 1], b[k + 2] - a[k + 2]).normalize();
  _up.copy(p).normalize();
  const h = Math.min(p.length() - 1, 1.5);
  // chase camera: behind and above, looking ahead to the horizon it's flying towards
  const back = 0.12 + h * 2.2, lift = 0.05 + h * 1.4;
  camera.position.copy(p).addScaledVector(_vel, -back).addScaledVector(_up, lift);
  _look.copy(p).addScaledVector(_vel, back * 1.6).addScaledVector(_up, -(0.05 + h * 1.1));
  camera.up.copy(_up);
  camera.lookAt(_look);
}
$("btn-ride").onclick = () => setRide(!riding);
$("btn-goto").onclick = () => { if (sel >= 0) { setRide(false); const p = satPos(sel); flyTo(p, Math.max(p.length() + 1.6, 3), 1800); } };

// spy mode: only the secret stuff
let spySaved = null;
$("btn-spy").onclick = () => {
  const on = !spySaved;
  if (on) { spySaved = catOn.slice(); CATS.forEach((c, i) => (catOn[i] = ["spy", "classified", "military"].includes(c.k) ? 1 : 0)); }
  else { spySaved.forEach((v, i) => (catOn[i] = v)); spySaved = null; }
  $("btn-spy").classList.toggle("on", on);
  syncLegend();
  if (on) toast("Spy mode: only reconnaissance, classified and military satellites");
};
function syncLegend() {
  document.querySelectorAll("#legend button").forEach((b) => b.classList.toggle("off", !catOn[+b.dataset.i]));
}

// find a satellite
const findBox = $("find"), findQ = $("find-q"), findRes = $("find-results");
let findHits = [], findHl = 0;
function openFind() { findBox.classList.remove("hidden"); findQ.value = ""; findRes.innerHTML = ""; findQ.focus(); }
function closeFind() { findBox.classList.add("hidden"); }
$("btn-find").onclick = () => (findBox.classList.contains("hidden") ? openFind() : closeFind());
findQ.oninput = () => {
  const q = findQ.value.trim().toUpperCase();
  findRes.innerHTML = "";
  findHits = [];
  highlight = null;
  if (!q) return;
  const yr = q.match(/^(19[5-9]\d|20[0-2]\d)$/);
  if (yr) return yearMode(yr[1]);
  const exact = [], starts = [], has = [];
  for (const s of meta) {
    const n = s.name.toUpperCase();
    if (n === q || String(s.id) === q) exact.push(s);
    else if (n.startsWith(q)) starts.push(s);
    else if (n.includes(q)) has.push(s);
    if (exact.length + starts.length > 40) break;
  }
  findHits = [...exact, ...starts, ...has].slice(0, 8);
  findHl = 0;
  findHits.forEach((s, k) => {
    const b = document.createElement("button");
    if (k === 0) b.className = "hl";
    b.innerHTML = `<span class="sw" style="background:${colorOf(s)}"></span><span>${s.name}</span><small>${catOf(s).label}${s.gsd != null ? " · " + fmtGsd(s.gsd) : ""}</small>`;
    b.onclick = () => goFind(s.i);
    findRes.appendChild(b);
  });
};
findQ.onkeydown = (e) => {
  if (e.key === "Enter" && findHits[findHl]) goFind(findHits[findHl].i);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    findHl = (findHl + (e.key === "ArrowDown" ? 1 : -1) + findHits.length) % Math.max(1, findHits.length);
    findRes.querySelectorAll("button").forEach((b, k) => b.classList.toggle("hl", k === findHl));
    e.preventDefault();
  }
  if (e.key === "Escape") closeFind();
};
// ---------------------------------------------------------------------------
// near misses: spatial hash over every current position, closest unrelated pairs
const KM = 1 / G.RE;
const missLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff5a4a, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
missLines.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6 * 8), 3));
missLines.visible = false;
missLines.frustumCulled = false;
scene.add(missLines);
let misses = [];
const family = (s) => {
  const w = s.name.split(/[ -]/)[0];
  return /^(STARLINK|ONEWEB|HULIANWANG|QIANFAN|KUIPER|IRIDIUM|GLOBALSTAR|ORBCOMM|FLOCK|LEMUR|SPACEBEE|YAOGAN|JILIN|ICEYE|O3B|GPS|BEIDOU|GALILEO|COSMOS|SKYSAT|PLANET|TIANQI|SATELLOGIC)$/.test(w) ? w : null;
};
function findMisses() {
  if (!frameA) return [];
  const p = frameA.pos, cell = 60 * KM, grid = new Map();
  for (let i = 0; i < N; i++) {
    const k = i * 3, x = p[k], y = p[k + 1], z = p[k + 2];
    if (x * x + y * y + z * z < 0.25) continue;
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    let b = grid.get(key);
    if (!b) grid.set(key, (b = []));
    b.push(i);
  }
  const out = [];
  for (const [key, b] of grid) {
    const [cx, cy, cz] = key.split(",").map(Number);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const o = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!o) continue;
      for (const i of b) for (const j of o) {
        if (j <= i) continue;
        const a = meta[i], c = meta[j];
        if (a.cospar && c.cospar && a.cospar.slice(0, 8) === c.cospar.slice(0, 8)) continue; // same launch
        const fa = family(a);
        if (fa && fa === family(c)) continue; // constellation-mates fly in formation on purpose
        const rx = (p[j * 3] - p[i * 3]) / KM, ry = (p[j * 3 + 1] - p[i * 3 + 1]) / KM, rz = (p[j * 3 + 2] - p[i * 3 + 2]) / KM;
        const d = Math.hypot(rx, ry, rz);
        if (d > 60) continue;
        const v = relVel(i, j);
        if (!v) continue;
        const v2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
        if (v2 < 0.05 * 0.05) continue; // flying together: docked, formation, duplicate element sets
        // straight-line closest approach over the next 30 s (orbits barely curve in that time)
        const tca = Math.min(30, Math.max(0, -(rx * v[0] + ry * v[1] + rz * v[2]) / v2));
        const dmin = Math.hypot(rx + v[0] * tca, ry + v[1] * tca, rz + v[2] * tca);
        if (dmin > 20) continue;
        out.push({ i, j, d: dmin, tca, at: frameA.t + tca * 1000, v: Math.sqrt(v2) });
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out.slice(0, 8);
}
const _ma = new THREE.Vector3(), _mb = new THREE.Vector3();
/** relative velocity of j w.r.t. i in km/s (sim time) */
function relVel(i, j) {
  if (!frameA || !frameB) return null;
  const a = frameA.pos, b = frameB.pos, dt = (frameB.t - frameA.t) / 1000;
  if (!(dt > 0)) return null;
  const v = [0, 0, 0];
  for (let c = 0; c < 3; c++) v[c] = ((b[j * 3 + c] - a[j * 3 + c]) - (b[i * 3 + c] - a[i * 3 + c])) / KM / dt;
  return v;
}
function renderMisses() {
  const box = $("miss-rows");
  box.innerHTML = "";
  if (!misses.length) { box.innerHTML = `<p class="miss-f">Nothing unrelated within 25 km right now. Space is big.</p>`; return; }
  misses.forEach((m, k) => {
    const a = meta[m.i], c = meta[m.j];
    const b = document.createElement("button");
    b.innerHTML = `<span class="d">${m.d.toFixed(1)}<small> km</small></span><span class="pair"><b>${a.name}</b> × <b>${c.name}</b><br><small>${catOf(a).label} vs ${catOf(c).label} · ${m.v.toFixed(1)} km/s apart</small></span><small id="mv${k}"></small>`;
    b.onclick = () => { selectSat(m.i); flyTo(satPos(m.i).clone().multiplyScalar(1.6)); };
    box.appendChild(b);
  });
}
function updateMisses() {
  if (!missLines.visible) return;
  const arr = missLines.geometry.attributes.position.array;
  arr.fill(0);
  misses.forEach((m, k) => {
    satPos(m.i, _ma); satPos(m.j, _mb);
    // stretch each link a little so a 2 km gap is visible from orbit
    const mid = _ma.clone().add(_mb).multiplyScalar(0.5), dir = _mb.clone().sub(_ma).normalize().multiplyScalar(0.012);
    mid.clone().sub(dir).toArray(arr, k * 6);
    mid.clone().add(dir).toArray(arr, k * 6 + 3);
    const ev = document.getElementById("mv" + k);
    if (ev) {
      const dt = (m.at - simNow()) / 1000, d = _ma.distanceTo(_mb) / KM;
      ev.textContent = dt > 0.5 ? `closest in ${Math.round(dt)} s` : dt > -3 ? "passing now" : `${d < 100 ? d.toFixed(0) : Math.round(d).toLocaleString()} km apart now`;
    }
  });
  missLines.geometry.attributes.position.needsUpdate = true;
}
$("btn-miss").onclick = () => {
  const box = $("miss");
  const open = box.classList.contains("hidden");
  box.classList.toggle("hidden", !open);
  $("btn-miss").classList.toggle("on", open);
  missLines.visible = open;
  if (open) { closeFind(); misses = findMisses(); renderMisses(); }
};
$("miss-rows").addEventListener("click", () => $("miss").classList.add("hidden")); // links stay on the globe
// keep the centred legend clear of the toolbar, whatever its width
const fitLegend = () => document.documentElement.style.setProperty("--tools-w", `${$("btn-about").parentElement.offsetWidth + 56}px`);
addEventListener("resize", fitLegend);
fitLegend();

// "born in 1998?": everything in the map launched that year, sparkling on the globe
const RANK = ["station", "science", "spy", "imaging", "weather", "navigation", "military", "classified", "comms", "other", "starlink", "debris"];
function yearMode(year) {
  const hits = meta.map((s, i) => ({ s, i })).filter(({ s }) => (s.cospar || "").startsWith(year + "-"));
  const debris = hits.filter(({ s }) => s.cat === "debris").length;
  highlight = new Set(hits.map((h) => h.i));
  const sum = document.createElement("div");
  sum.className = "year-sum";
  const live = hits.length - debris;
  sum.innerHTML = hits.length
    ? `<em>${fmtInt(hits.length)}</em> object${hits.length > 1 ? "s" : ""} launched in ${year} ${hits.length > 1 ? "are" : "is"} still up there${debris ? `, ${fmtInt(debris)} of them debris` : ""}. They're sparkling on the globe.<small>${live ? `oldest-surviving working hardware from your year, still circling ~16 times a day` : "all of it wreckage"} · press Esc to clear</small>`
    : `Nothing launched in ${year} is in this map.<small>It tracks active satellites and the big debris clouds; long-dead satellites from ${year} may still be up there, just not shown.</small>`;
  findRes.appendChild(sum);
  hits.sort((a, b) => RANK.indexOf(a.s.cat) - RANK.indexOf(b.s.cat) || (a.s.cospar < b.s.cospar ? -1 : 1));
  findHits = hits.filter((h) => h.s.cat !== "debris").slice(0, 7).map((h) => h.s);
  findHl = 0;
  findHits.forEach((s, k) => {
    const b = document.createElement("button");
    if (k === 0) b.className = "hl";
    b.innerHTML = `<span class="sw" style="background:${colorOf(s)}"></span><span>${s.name}</span><small>${catOf(s).label} · ${s.cospar}</small>`;
    b.onclick = () => goFind(s.i);
    findRes.appendChild(b);
  });
}
let highlight = null;

function goFind(i) {
  closeFind();
  const c = catIndex[meta[i].cat] ?? catIndex.other;
  if (!catOn[c]) { catOn[c] = 1; syncLegend(); }
  selectSat(i);
  const p = satPos(i);
  if (p.lengthSq() > 0.25) flyTo(p, Math.max(p.length() + 1.6, 3), 1800);
}

// ---------------------------------------------------------------------------
// share card (1080x1350, the portrait size feeds like best)
async function makeCard() {
  // frame the shot on you, whatever the camera was doing, then put it back
  const savedPos = camera.position.clone(), savedUp = camera.up.clone();
  camera.up.set(0, 1, 0);
  camera.position.copy(meGroup.position).normalize().multiplyScalar(isMobile ? 3.4 : 3.0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  composer.render();
  const snap = renderer.domElement; // read in the same task as the render
  const W = 1080, H = 1350;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const x = c.getContext("2d");
  x.fillStyle = "#050403"; x.fillRect(0, 0, W, H);
  // centre-crop the globe around your marker
  const sp = meGroup.position.clone().project(camera);
  const mx = ((sp.x + 1) / 2) * snap.width, my = ((1 - sp.y) / 2) * snap.height;
  const scale = Math.max(W / snap.width, (H * 0.8) / snap.height) * 1.25;
  const sw = W / scale, sh = H / scale;
  x.drawImage(snap, mx - sw / 2, my - sh * 0.42, sw, sh, 0, 0, W, H);
  camera.position.copy(savedPos); camera.up.copy(savedUp); camera.lookAt(0, 0, 0);
  const g = x.createLinearGradient(0, H * 0.38, 0, H);
  g.addColorStop(0, "rgba(5,4,3,0)"); g.addColorStop(0.45, "rgba(5,4,3,.88)"); g.addColorStop(1, "rgba(5,4,3,.98)");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  const top = x.createLinearGradient(0, 0, 0, 220);
  top.addColorStop(0, "rgba(5,4,3,.85)"); top.addColorStop(1, "rgba(5,4,3,0)");
  x.fillStyle = top; x.fillRect(0, 0, W, 220);
  await document.fonts.ready;
  const gold = x.createLinearGradient(0, 0, 0, 1);
  const goldText = (txt, px, py, size, italic = true) => {
    x.font = `${italic ? "italic " : ""}${size}px 'Instrument Serif'`;
    const gr = x.createLinearGradient(0, py - size, 0, py);
    gr.addColorStop(0, "#ffe7a3"); gr.addColorStop(0.6, "#f3c969"); gr.addColorStop(1, "#9a6b1c");
    x.fillStyle = gr; x.fillText(txt, px, py);
  };
  void gold;
  x.textBaseline = "alphabetic";
  goldText("Overhead", 64, 118, 84);
  x.font = "300 26px 'IBM Plex Mono'"; x.fillStyle = "#b9ab8a";
  x.fillText(new Date(simNow()).toLocaleString([], tzo({ day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" })), 66, 166);
  // the number
  const n = $("n-watch").textContent;
  goldText(n, 60, 930, 300, false);
  const nW = x.measureText(n).width;
  x.font = "54px 'Instrument Serif'"; x.fillStyle = "#f4ead2";
  x.fillText("satellites can", 90 + nW, 800);
  x.fillText("photograph me", 90 + nW, 860);
  x.font = "italic 54px 'Instrument Serif'"; x.fillStyle = "#f3c969";
  x.fillText("right now", 90 + nW, 920);
  x.font = "400 26px 'IBM Plex Mono'"; x.fillStyle = "#f3c969";
  x.fillText((me?.label || "").toUpperCase().slice(0, 52), 66, 1000);
  // details
  x.font = "300 27px 'IBM Plex Mono'";
  let y = 1070;
  const line = (k, v, col = "#f4ead2") => { x.fillStyle = "#6f6450"; x.fillText(k, 66, y); x.fillStyle = col; x.fillText(v, 380, y); y += 46; };
  const spy = nextPass((s) => s.cat === "spy");
  if (spy) line("next spy sat", `${meta[spy.i].name} in ${G.fmtDuration((spy.start - simNow()) / 1000)}`, "#ff6b5e");
  const sharp = linkSet.map((i) => meta[i]).filter((s) => s.gsd != null).sort((a, b) => a.gsd - b.gsd)[0];
  if (sharp) line("sharpest on me", `${sharp.name.slice(0, 22)} · ${fmtGsd(sharp.gsd)}`);
  if (pastStat) line("last 24 hours", `${pastStat.n} different satellites could`, "#f3c969");
  line("overhead now", `${watchingNow.length} imaging & weather sats`);
  x.font = "300 24px 'IBM Plex Mono'"; x.fillStyle = "#6f6450";
  x.fillText("who's watching you?  ps12007.github.io/overhead", 66, H - 56);
  return c;
}

$("btn-share").onclick = async () => {
  if (!me) return;
  const c = await makeCard();
  const url = c.toDataURL("image/png");
  $("share-img").src = url;
  $("share-dl").href = url;
  $("share").classList.remove("hidden");
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  const file = new File([blob], "overhead.png", { type: "image/png" });
  const can = navigator.canShare && navigator.canShare({ files: [file] });
  $("share-native").classList.toggle("hidden", !can);
  $("share-native").onclick = () => navigator.share({ files: [file], text: `${$("n-watch").textContent} satellites can photograph me right now. Who's watching you?`, url: location.origin + location.pathname }).catch(() => {});
};
$("share-link").onclick = async () => {
  try { await navigator.clipboard.writeText(location.origin + location.pathname); toast("Link copied"); } catch { toast(location.origin + location.pathname); }
};
$("share-close").onclick = () => $("share").classList.add("hidden");

// ---------------------------------------------------------------------------
// sky dome view: everything above your horizon, with fading trails
let skyOpen = false;
const skyTrails = new Map(); // i -> [[x,y], ...]
$("btn-sky").onclick = () => { skyOpen = true; skyTrails.clear(); worker.postMessage({ type: "sky", on: true }); $("sky").classList.remove("hidden"); };
$("sky-close").onclick = () => { skyOpen = false; worker.postMessage({ type: "sky", on: false }); $("sky").classList.add("hidden"); };
function drawSky() {
  const c = $("sky-canvas"), ctx = c.getContext("2d");
  const W = c.width, R = W / 2 - 34, cx = W / 2, cy = W / 2;
  const toXY = (el, az) => { const r = R * (1 - el / 90), a = (az * Math.PI) / 180; return [cx + r * Math.sin(a), cy - r * Math.cos(a)]; };
  ctx.clearRect(0, 0, W, W);
  const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
  bg.addColorStop(0, "rgba(20,26,60,.55)"); bg.addColorStop(1, "rgba(8,8,16,.2)");
  ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(243,201,105,.16)"; ctx.lineWidth = 1;
  [0, 30, 60].forEach((el) => { ctx.beginPath(); ctx.arc(cx, cy, R * (1 - el / 90), 0, Math.PI * 2); ctx.stroke(); });
  for (let a = 0; a < 360; a += 45) { const [x, y] = toXY(0, a); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(x, y); ctx.stroke(); }
  ctx.fillStyle = "rgba(243,201,105,.85)"; ctx.font = "15px 'IBM Plex Mono'"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ["N", "E", "S", "W"].forEach((d, k) => { const [x, y] = toXY(-9, k * 90); ctx.fillText(d, x, y); });
  ctx.fillStyle = "rgba(185,171,138,.5)"; ctx.font = "11px 'IBM Plex Mono'";
  [30, 60].forEach((el) => ctx.fillText(`${el}°`, cx + 12, cy - R * (1 - el / 90) + 9));
  // sun
  const date = new Date(simNow());
  const sEcf = G.sunEcf(date), up = G.upVec(me.lat, me.lon);
  const sunEl = Math.asin(sEcf[0] * up[0] + sEcf[1] * up[1] + sEcf[2] * up[2]) * 180 / Math.PI;
  if (sunEl > -1) {
    const la = me.lat * Math.PI / 180, lo = me.lon * Math.PI / 180;
    const east = [-Math.sin(lo), Math.cos(lo), 0], north = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
    const az = (Math.atan2(sEcf[0] * east[0] + sEcf[1] * east[1], sEcf[0] * north[0] + sEcf[1] * north[1] + sEcf[2] * north[2]) * 180 / Math.PI + 360) % 360;
    const [x, y] = toXY(Math.max(0, sunEl), az);
    const g = ctx.createRadialGradient(x, y, 0, x, y, 40);
    g.addColorStop(0, "rgba(255,231,163,.95)"); g.addColorStop(0.25, "rgba(243,201,105,.5)"); g.addColorStop(1, "rgba(243,201,105,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 40, 0, Math.PI * 2); ctx.fill();
  }
  // everything else in the sky, small
  const pts = [];
  const sky = frameA?.sky;
  if (sky) for (let k = 0; k < sky.length; k += 3) pts.push({ i: sky[k], el: sky[k + 1], az: sky[k + 2], minor: true });
  watchingNow.forEach((x) => pts.push(x));
  const seen = new Set();
  for (const x of pts) {
    const s = meta[x.i];
    if (!catOn[catIndex[s.cat] ?? catIndex.other]) continue;
    const [px, py] = toXY(x.el, x.az);
    seen.add(x.i);
    let tr = skyTrails.get(x.i);
    if (!tr) skyTrails.set(x.i, (tr = []));
    const lastP = tr[tr.length - 1];
    if (!lastP || Math.hypot(lastP[0] - px, lastP[1] - py) > 1.5) { tr.push([px, py]); if (tr.length > 24) tr.shift(); }
    const col = colorOf(s);
    if (tr.length > 1) {
      ctx.strokeStyle = col; ctx.lineWidth = x.minor ? 0.8 : 1.6;
      for (let k = 1; k < tr.length; k++) {
        if (Math.hypot(tr[k][0] - tr[k - 1][0], tr[k][1] - tr[k - 1][1]) > 60) continue; // jumped
        ctx.globalAlpha = (k / tr.length) * (x.minor ? 0.35 : 0.8);
        ctx.beginPath(); ctx.moveTo(tr[k - 1][0], tr[k - 1][1]); ctx.lineTo(tr[k][0], tr[k][1]); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    const photo = !x.minor && canPhoto(s, x, sunEl);
    ctx.fillStyle = col;
    ctx.shadowColor = col; ctx.shadowBlur = photo ? 18 : x.minor ? 0 : 6;
    ctx.beginPath(); ctx.arc(px, py, photo ? 5.5 : x.minor ? 1.6 : 3.2, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    if (!x.minor && (photo || s.cat === "spy" || s.cat === "station" || x.el > 35)) {
      ctx.fillStyle = s.cat === "spy" ? "#ff6b5e" : "rgba(244,234,210,.9)";
      ctx.font = `${photo ? 12 : 11}px 'IBM Plex Mono'`; ctx.textAlign = "left";
      ctx.fillText(s.name, px + 9, py);
    }
  }
  for (const k of skyTrails.keys()) if (!seen.has(k)) skyTrails.delete(k);
  $("sky-count").textContent = `${pts.length} objects above you`;
}

// ---------------------------------------------------------------------------
// picking and hover
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let mouse = null, downAt = null;
canvas.addEventListener("pointermove", (e) => { mouse = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener("pointerleave", () => { mouse = null; $("hover").classList.remove("on"); });
canvas.addEventListener("pointerdown", (e) => { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; controls.autoRotate = false; });
canvas.addEventListener("pointerup", (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 6) return;
  const hit = pickSat(e.clientX, e.clientY);
  if (hit >= 0) return selectSat(hit);
  if (pickMode || !me) {
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hitE = ray.intersectObject(body)[0];
    if (hitE) { const [lat, lon] = G.sceneToLatLon(hitE.point.x, hitE.point.y, hitE.point.z); setLocation(lat, lon); }
  }
});

const _v = new THREE.Vector3();
function pickSat(x, y) {
  if (!frameA) return -1;
  const cam = camera.position;
  let best = -1, bestD = 14 * 14;
  for (let i = 0; i < N; i++) {
    if (!catOn[catIndex[meta[i].cat] ?? catIndex.other]) continue;
    satPos(i, _v);
    if (_v.lengthSq() < 0.25) continue;
    // occluded by Earth?
    const dx = _v.x - cam.x, dy = _v.y - cam.y, dz = _v.z - cam.z;
    const L = Math.hypot(dx, dy, dz);
    const ux = dx / L, uy = dy / L, uz = dz / L;
    const b = cam.x * ux + cam.y * uy + cam.z * uz;
    const c = cam.lengthSq() - 1;
    const disc = b * b - c;
    if (disc > 0 && -b - Math.sqrt(disc) < L && -b - Math.sqrt(disc) > 0) continue;
    _v.project(camera);
    if (_v.z > 1) continue;
    const sx = ((_v.x + 1) / 2) * innerWidth, sy = ((1 - _v.y) / 2) * innerHeight;
    let d = (sx - x) ** 2 + (sy - y) ** 2;
    if (meta[i].cat === "starlink") d *= 2.2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

let hoverClock = 0;
function updateHover(now) {
  if (!mouse || now - hoverClock < 80 || flight) return;
  hoverClock = now;
  const i = pickSat(mouse.x, mouse.y);
  const h = $("hover");
  if (i < 0) { h.classList.remove("on"); canvas.style.cursor = ""; return; }
  const s = meta[i];
  const alt = (satPos(i).length() - 1) * G.RE;
  h.innerHTML = `<b>${s.name}</b><span style="color:${colorOf(s)}">${catOf(s).label}</span>${s.sensor ? ` · ${s.sensor}` : ""}<br>${fmtInt(Math.round(alt))} km up${s.gsd != null ? ` · sees ${fmtGsd(s.gsd)}` : ""}`;
  h.style.left = `${mouse.x}px`;
  h.style.top = `${mouse.y}px`;
  h.classList.add("on");
  canvas.style.cursor = "pointer";
}

// ---------------------------------------------------------------------------
// controls wiring
document.querySelectorAll(".warp [data-warp]").forEach((b) => (b.onclick = () => setWarp(+b.dataset.warp)));
$("btn-live").onclick = () => setWarp(1, true);
let themeTarget = 0;
document.querySelectorAll(".themes [data-theme]").forEach((b) => (b.onclick = () => {
  themeTarget = +b.dataset.theme;
  document.querySelectorAll(".themes [data-theme]").forEach((x) => x.classList.toggle("on", x === b));
}));
$("btn-sound").onclick = () => { const on = sound.toggle(); $("btn-sound").classList.toggle("on", on); if (on) toast("Sound on: a chime each time a satellite gains sight of you"); };
$("btn-about").onclick = () => $("about").classList.remove("hidden");
$("about-close").onclick = () => $("about").classList.add("hidden");
$("about").onclick = (e) => { if (e.target === $("about")) $("about").classList.add("hidden"); };
addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement.tagName !== "INPUT") { e.preventDefault(); openFind(); return; }
  if (e.key === "Escape") { if (findBox.classList.contains("hidden")) highlight = null; closeFind(); if (riding) setRide(false); $("about").classList.add("hidden"); $("share").classList.add("hidden"); if (skyOpen) $("sky-close").click(); else if (sel >= 0) $("sat-close").click(); }
});
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  U.uPR.value = PR * (innerHeight / 900);
  renderTimeline();
});

// ---------------------------------------------------------------------------
// worker replies
passWorker.onmessage = (e) => worker.onmessage(e);
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === "ready") {
    if (e.target === passWorker) return;
    meta = m.meta;
    buildSats();
    buildLegend();
    $("n-total").textContent = fmtInt(N);
    $("about-gen").textContent = `Orbital data generated ${new Date(m.generated).toUTCString()}. ${N.toLocaleString()} objects. Sources: ${m.sources.join("; ")}.`;
    flushFrames();
    $("veil-status").textContent = `${fmtInt(N)} satellites`;
    setTimeout(() => $("veil").classList.add("gone"), 400);
    const h = location.hash.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (h) setTimeout(() => setLocation(+h[1], +h[2]), 1800);
    const hs = location.hash.match(/sat=([^&]+)/);
    if (hs) setTimeout(() => { const i = findSat(decodeURIComponent(hs[1])); if (i >= 0) goFind(i); }, h ? 4200 : 2000);
  } else if (m.type === "frame") {
    if (m.seq !== seq) return;
    queue.push(m);
    queue.sort((a, b) => a.t - b.t);
  } else if (m.type === "passes") {
    if (m.key !== passBase) return;
    pastPasses = m.list.filter((p) => p.end < passBase);
    passes = m.list.filter((p) => p.end >= passBase);
    updatePast();
    renderTimeline();
    updateCards();
  } else if (m.type === "leaderboard") {
    renderBoard(m.rows, m.done);
  } else if (m.type === "visible") {
    if (m.key !== passBase) return;
    visible = m.list;
    visibleReady = true;
    renderLookup();
  } else if (m.type === "progress") {
    $("pass-progress").textContent = `${Math.round(m.done * 100)}%`;
  } else if (m.type === "track") {
    if (m.i !== sel) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(m.pts, 3));
    const n = m.pts.length / 3;
    g.setAttribute("aT", new THREE.BufferAttribute(new Float32Array(n).map((_, k) => k / (n - 1)), 1));
    orbitLine.geometry.dispose();
    orbitLine.geometry = g;
    orbitLine.visible = !riding;
    trackT = simNow();
    trackPeriod = m.period;
  }
};
let trackT = 0, trackPeriod = 0;
const dataUrl = new URL("../data/sats.json", import.meta.url).href;
(async () => {
  // one download for both workers, with progress on the veil
  try {
    const res = await fetch(dataUrl);
    if (!res.ok || !res.body) throw new Error(res.status);
    const total = +res.headers.get("content-length") || 0; // compressed size on most hosts: shown only if sane
    const reader = res.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      $("veil-status").textContent = total && got <= total ? `loading orbits ${Math.round((got / total) * 100)}%` : `loading orbits ${(got / 1e6).toFixed(1)} MB`;
    }
    const buf = new Uint8Array(got);
    let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    $("veil-status").textContent = "computing orbits…";
    const copy = buf.slice();
    worker.postMessage({ type: "init", buf: buf.buffer }, [buf.buffer]);
    passWorker.postMessage({ type: "init", buf: copy.buffer }, [copy.buffer]);
  } catch {
    worker.postMessage({ type: "init", url: dataUrl });
    passWorker.postMessage({ type: "init", url: dataUrl });
  }
})();
if (!location.hash.includes("@")) passWorker.postMessage({ type: "leaderboard", t: Date.now(), cities: CITIES });

// ---------------------------------------------------------------------------
// floating labels: selected satellite, list hover, and spy satellites in view
let hoverList = -1;
const labelLayer = document.createElement("div");
labelLayer.className = "labels";
document.body.appendChild(labelLayer);
const labelEls = new Map();
const _lp = new THREE.Vector3();
function updateLabels() {
  const want = new Map();
  if (sel >= 0) want.set(sel, "sel");
  if (hoverList >= 0) want.set(hoverList, "hov");
  if (catOn[catIndex.spy]) meta.forEach((s, i) => { if (s.cat === "spy" && !want.has(i)) want.set(i, "spy"); });
  const cam = camera.position;
  for (const [i, kind] of want) {
    satPos(i, _lp);
    let el = labelEls.get(i);
    const hidden = _lp.lengthSq() < 0.25 || (() => {
      // behind the Earth?
      const d = _lp.clone().sub(cam), L = d.length(); d.divideScalar(L);
      const b = cam.dot(d), c = cam.lengthSq() - 1, disc = b * b - c;
      return disc > 0 && -b - Math.sqrt(disc) > 0 && -b - Math.sqrt(disc) < L;
    })();
    _lp.project(camera);
    if (hidden || _lp.z > 1 || Math.abs(_lp.x) > 1.1 || Math.abs(_lp.y) > 1.1) { if (el) el.style.opacity = 0; continue; }
    if (!el) {
      el = document.createElement("div");
      labelLayer.appendChild(el);
      labelEls.set(i, el);
    }
    const s = meta[i];
    el.className = `lbl ${kind}`;
    const alt = Math.round((satPos(i).length() - 1) * G.RE);
    el.innerHTML = `<span class="ln" style="--c:${colorOf(s)}"></span><b>${s.name}</b><small>${alt.toLocaleString()} km${s.gsd != null ? " · " + fmtGsd(s.gsd) : ""}</small>`;
    el.style.transform = `translate(${((_lp.x + 1) / 2) * innerWidth}px, ${((1 - _lp.y) / 2) * innerHeight}px)`;
    el.style.opacity = riding && i === sel ? 0 : 1;
  }
  for (const [i, el] of labelEls) if (!want.has(i)) { el.remove(); labelEls.delete(i); }
}

// ---------------------------------------------------------------------------
// adaptive quality: slow device? drop bloom, then resolution
let slowFrames = 0, quality = 2, adaptT = 0;
function adapt(dt) {
  if (document.hidden || dt <= 0) return;
  adaptT += dt;
  if (adaptT < 4) return; // let the intro settle
  slowFrames = dt > 0.034 ? slowFrames + 1 : Math.max(0, slowFrames - 0.5);
  if (slowFrames > 90 && quality > 0) {
    quality--;
    slowFrames = 0;
    if (quality === 1) bloom.enabled = false;
    if (quality === 0) { renderer.setPixelRatio(1); composer.setPixelRatio?.(1); composer.setSize(innerWidth, innerHeight); }
    console.info("overhead: lowered quality to", quality);
  }
}

// ---------------------------------------------------------------------------
// main loop
let last = performance.now(), uiClock = 0, skyClock = 0, t0 = performance.now();
let lastA = null, lastB = null;
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  adapt(dt);
  U.uTime.value += dt;
  U.uAssemble.value = Math.min(1, (now - t0) / 3200);
  U.uTheme.value += (themeTarget - U.uTheme.value) * Math.min(1, dt * 3);
  const sim = simNow();
  const date = new Date(sim);

  // frames
  if (N) {
    pump();
    while (queue.length > 2 && queue[1].t <= sim) queue.shift();
    frameA = queue[0] || frameA;
    frameB = queue[1] && queue[0].t <= sim + 1 ? queue[1] : null;
    if (frameA && (frameA !== lastA || frameB !== lastB)) {
      uploadFrames();
      lastA = frameA; lastB = frameB;
      if (frameA.watching) watchingNow = frameA.watching;
    }
    curF = frameA && frameB ? Math.min(1, Math.max(0, (sim - frameA.t) / (frameB.t - frameA.t))) : 0;
    satPts.material.uniforms.uF.value = curF;
    // trail length in sim seconds, scaled into the A->B step
    const trailSec = Math.min(240, Math.max(70, warp * 0.4)); // <= ~15 deg of LEO arc: chords stay on the orbit
    const stepS = frameA && frameB ? (frameB.t - frameA.t) / 1000 : 1;
    satTrails.material.uniforms.uTrail.value = trailSec / stepS;
    if (sel >= 0 && trackPeriod && Math.abs(sim - trackT) > Math.min(trackPeriod * 60e3 * 0.08, 600e3)) {
      trackT = sim;
      worker.postMessage({ type: "track", i: sel, t: sim });
    }
  }

  // sun + sky
  const s = G.sunEcf(date);
  U.uSun.value.set(s[0], s[2], -s[1]);
  stars.rotation.y = G.gmst(date);

  if (now - uiClock > 250) {
    uiClock = now;
    $("clock-time").textContent = date.toLocaleTimeString([], tzo({ hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    $("clock-date").textContent = date.toLocaleDateString([], tzo({ day: "numeric", month: "short", year: "numeric" })) + (me?.tz && me.tz !== Intl.DateTimeFormat().resolvedOptions().timeZone ? ` · ${me.tz.split("/").pop().replace(/_/g, " ")} time` : "");
    const live = warp === 1 && Math.abs(sim - Date.now()) < 5000;
    const mode = $("clock-mode");
    mode.textContent = live ? "LIVE" : `${warp}× ${sim > Date.now() ? "AHEAD" : "BEHIND"}`;
    mode.className = live ? "live" : "warped";
    if (!me && flagAttr) updateFlagsOnly();
    if (me) { updateWatchers(); updateCards(); if (visibleReady) renderLookup(); }
    updateSatPanel();
  }
  if (skyOpen && me && now - skyClock > 100) { skyClock = now; drawSky(); }
  updateLinks();
  updateFootprint();
  updateHover(now);
  updateLabels();
  stepFlight(now);
  stepRide();
  updateCraft();
  updateMisses();
  U.uNear.value = THREE.MathUtils.clamp((camera.position.length() - 1.08) / 1.2, 0.12, 1);
  meRing.scale.setScalar(1 + 0.05 * Math.sin(U.uTime.value * 3));
  if (!riding) { camera.up.set(0, 1, 0); controls.update(); }
  composer.render();
}

// handy for debugging and for links like #sat=25544
function findSat(q) {
  if (typeof q === "number") return q;
  const Q = String(q).toUpperCase();
  let i = meta.findIndex((s) => s.name.toUpperCase() === Q || String(s.id) === Q);
  if (i < 0) i = meta.findIndex((s) => s.name.toUpperCase().startsWith(Q));
  return i;
}
window.overhead = { selectSat: (q) => { const i = findSat(q); if (i >= 0) selectSat(i); return i; }, meta: () => meta, setWarp, setLocation };

buildEarth().then(() => {
  t0 = performance.now();
  if (!location.hash) {
    flyTo(new THREE.Vector3(0.6, 1.6, 4.6), 4.9, 4200);
    setTimeout(() => { if (!me && !downAt) controls.autoRotate = true; }, 4300);
  }
  else camera.position.set(0.6, 1.6, 4.6);
  controls.autoRotate = !location.hash;
  requestAnimationFrame(tick);
});
