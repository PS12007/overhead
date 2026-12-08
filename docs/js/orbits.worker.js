// Orbit worker: SGP4-propagates every satellite off the main thread.
// Messages in:  init | frame {t} | observer {lat, lon, h} | passes {t, hours} | track {id, t}
// Messages out: ready {meta} | frame {t, pos, look} | passes {...} | track {...}
import * as sat from "https://cdn.jsdelivr.net/npm/satellite.js@6.0.1/+esm";
import { RE, sunElevation, sunEcf } from "./geo.js";

const D2R = Math.PI / 180;
let sats = [];        // {i, id, name, cat, rec, regard, watcher, geo}
let satrecs = [];
let observer = null;
let skyOn = false; // when the sky dome is open, report every object above the horizon  // {lat, lon, h, ecf:[x,y,z], up, east, north}

function buildOmm(s, fields) {
  const o = { OBJECT_NAME: s.name, OBJECT_ID: s.cospar || "", NORAD_CAT_ID: s.id,
              CLASSIFICATION_TYPE: "U", ELEMENT_SET_NO: 999, REV_AT_EPOCH: 0, EPHEMERIS_TYPE: 0 };
  fields.forEach((f, k) => (o[f] = s.el[k]));
  return o;
}

function ecfAt(rec, date, gm) {
  const pv = sat.propagate(rec, date);
  if (!pv || !pv.position || isNaN(pv.position.x)) return null;
  return sat.eciToEcf(pv.position, gm);
}

function setObserver(lat, lon, h = 0) {
  const ecf = sat.geodeticToEcf({ latitude: lat * D2R, longitude: lon * D2R, height: h });
  const la = lat * D2R, lo = lon * D2R;
  observer = {
    lat, lon, h, ecf: [ecf.x, ecf.y, ecf.z],
    up: [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)],
    east: [-Math.sin(lo), Math.cos(lo), 0],
    north: [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)],
  };
}

/** elevation, azimuth (deg), range (km), off-nadir angle (deg) of satellite p from observer */
function look(p) {
  const o = observer;
  const dx = p.x - o.ecf[0], dy = p.y - o.ecf[1], dz = p.z - o.ecf[2];
  const r = Math.hypot(dx, dy, dz);
  const el = Math.asin((dx * o.up[0] + dy * o.up[1] + dz * o.up[2]) / r) / D2R;
  const az = (Math.atan2(dx * o.east[0] + dy * o.east[1], dx * o.north[0] + dy * o.north[1] + dz * o.north[2]) / D2R + 360) % 360;
  const sr = Math.hypot(p.x, p.y, p.z);
  // angle at the satellite between straight down (-p) and the line to the observer (-d)
  const nadir = Math.acos(Math.min(1, (p.x * dx + p.y * dy + p.z * dz) / (sr * r))) / D2R;
  return { el, az, r, nadir, alt: sr - RE };
}

function canImage(s, L) {
  if (L.el <= 0) return false;
  if (s.geo) return L.el > 5;            // geostationary weather: whole disk
  if (s.kind === "crew") return L.el > 25; // astronauts with a long lens
  return L.nadir <= s.regard;
}

function frame(t) {
  const date = new Date(t);
  const gm = sat.gstime(date);
  const n = sats.length;
  const pos = new Float32Array(n * 3);
  const watching = [];
  const sky = [];
  const census = {};
  for (let i = 0; i < n; i++) {
    const p = ecfAt(satrecs[i], date, gm);
    if (!p) continue; // stays at origin = hidden inside the Earth
    pos[i * 3] = p.x / RE; pos[i * 3 + 1] = p.z / RE; pos[i * 3 + 2] = -p.y / RE;
    if (observer) {
      const s = sats[i];
      if (!s.watcher && s.cat !== "station") {
        // cheap horizon test for the census: (p - o) . up > 0
        const o = observer;
        const up = (p.x - o.ecf[0]) * o.up[0] + (p.y - o.ecf[1]) * o.up[1] + (p.z - o.ecf[2]) * o.up[2];
        if (up <= 0) continue;
        census[s.cat] = (census[s.cat] || 0) + 1;
        if (!skyOn) continue;
        const L = look(p);
        if (L.el > 0) sky.push(i, L.el, L.az);
        continue;
      }
      const L = look(p);
      if (L.el > 0) census[s.cat] = (census[s.cat] || 0) + 1;
      if (L.el > 0) watching.push({ i, el: L.el, az: L.az, r: L.r, nadir: L.nadir, alt: L.alt, can: canImage(s, L) });
    }
  }
  return { pos, watching, census, sky: skyOn ? new Float32Array(sky) : null };
}

/** Upcoming windows in which each watcher can image the observer. */
function passes(t0, hours) {
  const out = [];
  const end = t0 + hours * 3600e3;
  const sunCache = new Map();
  const sunAt = (t) => {
    const k = Math.round(t / 60000);
    if (!sunCache.has(k)) sunCache.set(k, sunElevation(observer.lat, observer.lon, new Date(t)));
    return sunCache.get(k);
  };
  const watchers = sats.filter((s) => s.watcher && !s.geo);
  watchers.forEach((s, k) => {
    const rec = satrecs[s.i];
    // coarse 60 s scan for horizon windows, then fine scan inside them
    let inWin = false, winStart = 0;
    for (let t = t0; t <= end; t += 60e3) {
      const d = new Date(t);
      const p = ecfAt(rec, d, sat.gstime(d));
      if (!p) break;
      const up = look(p).el > -3;
      if (up && !inWin) { inWin = true; winStart = t - 60e3; }
      if ((!up || t + 60e3 > end) && inWin) {
        inWin = false;
        // fine scan; step small enough not to skip narrow field of regard
        const step = Math.max(1e3, Math.min(10e3, (s.regard || 5) * 500));
        let cur = null;
        for (let u = Math.max(t0, winStart); u <= t; u += step) {
          const du = new Date(u);
          const q = ecfAt(rec, du, sat.gstime(du));
          if (!q) break;
          const L = look(q);
          const ok = canImage(s, L);
          if (ok && !cur) cur = { i: s.i, start: u, end: u, tBest: u, best: L.nadir, el: L.el, az: L.az, alt: L.alt };
          if (ok) {
            cur.end = u;
            if (L.el > cur.el) { cur.el = L.el; cur.tBest = u; cur.best = L.nadir; cur.az = L.az; }
          } else if (cur) { cur.sun = sunAt(cur.tBest); out.push(cur); cur = null; }
        }
        if (cur) { cur.sun = sunAt(cur.tBest); out.push(cur); }
      }
    }
    if (k % 40 === 0) postMessage({ type: "progress", done: k / watchers.length });
  });
  out.sort((a, b) => a.start - b.start);
  return out;
}

/** Naked-eye passes: the satellite is sunlit while the observer is in twilight/darkness. */
function sunlit(p, sun) {
  const proj = p.x * sun[0] + p.y * sun[1] + p.z * sun[2];
  if (proj > 0) return true;
  const qx = p.x - proj * sun[0], qy = p.y - proj * sun[1], qz = p.z - proj * sun[2];
  return Math.hypot(qx, qy, qz) > RE; // outside Earth's shadow cylinder
}
function visiblePasses(t0, hours, minEl = 10) {
  const targets = sats.filter((s) => s.cat === "station" || /^(HUBBLE SPACE TELESCOPE|BLUEWALKER|BLUEBIRD)/.test(s.name));
  // freshly launched batches still flying as a "train": one middle member per launch
  const launches = new Map();
  for (const s of sats) if (s.fresh && s.cat !== "station") {
    const k = s.cospar.slice(0, 8);
    if (!launches.has(k)) launches.set(k, []);
    launches.get(k).push(s);
  }
  const trains = new Map();
  for (const [k, list] of launches) if (list.length >= 8 && !/^\d/.test(list[0].name)) {
    list.sort((a, b) => (a.cospar < b.cospar ? -1 : 1));
    const rep = list[list.length >> 1];
    // only bright while still low (orbit raising): mean motion -> altitude
    const n = satrecs[rep.i].no / 60; // rad/s
    const alt = Math.cbrt(398600.4418 / (n * n)) - 6378;
    if (!(alt < 650)) continue;
    targets.push(rep);
    trains.set(rep.i, { n: list.length, name: list[0].name.replace(/[- ]?\d+$/, ""), launch: k });
  }
  const out = [];
  for (const s of targets) {
    const rec = satrecs[s.i];
    let cur = null;
    for (let t = t0; t <= t0 + hours * 3600e3; t += 20e3) {
      const d = new Date(t);
      const p = ecfAt(rec, d, sat.gstime(d));
      if (!p) break;
      const L = look(p);
      const sun = sunEcf(d);
      const obsDark = sunElevation(observer.lat, observer.lon, d) < -4;
      const vis = L.el > minEl && obsDark && sunlit(p, sun);
      if (vis) {
        if (!cur) cur = { i: s.i, start: t, end: t, azStart: L.az, azEnd: L.az, el: L.el, tBest: t, azBest: L.az, range: L.r, train: trains.get(s.i) || null };
        cur.end = t; cur.azEnd = L.az;
        if (L.el > cur.el) { cur.el = L.el; cur.tBest = t; cur.azBest = L.az; cur.range = L.r; }
      } else if (cur) { out.push(cur); cur = null; }
    }
    if (cur) out.push(cur);
  }
  return out.filter((v) => v.end - v.start >= 40e3).sort((a, b) => a.start - b.start);
}

/** One orbit centred on t, in scene coordinates (earth-fixed). */
function track(i, t) {
  const rec = satrecs[i];
  const period = (2 * Math.PI / rec.no) * 60e3; // rec.no = rad/min
  const N = 256;
  const pts = new Float32Array(N * 3);
  const span = Math.min(period, 24 * 3600e3);
  for (let k = 0; k < N; k++) {
    const d = new Date(t - span / 2 + (span * k) / (N - 1));
    const p = ecfAt(rec, d, sat.gstime(d));
    if (!p) continue;
    pts[k * 3] = p.x / RE; pts[k * 3 + 1] = p.z / RE; pts[k * 3 + 2] = -p.y / RE;
  }
  return { pts, period };
}

// messages can arrive before the catalogue does (the page downloads it first): queue them
let gotInit;
const initMsg = new Promise((r) => (gotInit = r));
const readyP = initMsg.then(init);
onmessage = async (e) => {
  const m = e.data;
  if (m.type === "init") { gotInit(m); return; }
  await readyP; // every other message waits for the catalog
  handle(m);
};

async function init(m) {
    // the page downloads the catalogue once and hands each worker its own copy
    const data = m.buf ? JSON.parse(new TextDecoder().decode(m.buf)) : await (await fetch(m.url)).json();
    const meta = [];
    for (const s of data.sats) {
      let rec;
      try { rec = sat.json2satrec(buildOmm(s, data.el_fields)); } catch { continue; }
      if (!rec || rec.error) continue;
      const i = sats.length;
      const geo = rec.no < 0.0045 && rec.ecco < 0.05; // ~1 rev/day
      const watcher = !!s.sensor && s.kind !== "atmosphere";
      sats.push({ i, id: s.id, name: s.name, cat: s.cat, regard: s.regard, kind: s.kind, watcher, geo, cospar: s.cospar || "", fresh: !!s.fresh });
      satrecs.push(rec);
      const { el, ...rest } = s;
      meta.push({ ...rest, i, geo, watcher, period: (2 * Math.PI) / rec.no, incl: rec.inclo / D2R, epoch: s.el[0] });
    }
    postMessage({ type: "ready", meta, generated: data.generated, sources: data.sources });
}

function handle(m) {
  if (m.type === "observer") {
    setObserver(m.lat, m.lon, m.h || 0);
  } else if (m.type === "sky") {
    skyOn = m.on;
  } else if (m.type === "frame") {
    const { pos, watching, sky, census } = frame(m.t);
    postMessage({ type: "frame", t: m.t, seq: m.seq, pos, watching, sky, census }, sky ? [pos.buffer, sky.buffer] : [pos.buffer]);
  } else if (m.type === "passes") {
    if (!observer) return;
    postMessage({ type: "passes", t: m.t, list: passes(m.t, m.hours || 24), key: m.key });
  } else if (m.type === "leaderboard") {
    // distinct satellites that could have photographed each city in the last 24 h
    const rows = [];
    for (const c of m.cities) {
      setObserver(c.lat, c.lon);
      const list = passes(m.t - 24 * 3600e3, 24);
      const ids = new Set(), spies = new Set();
      for (const p of list) {
        const s = sats[p.i];
        if (s.kind === "radar" || s.kind === "military" || s.kind === "spy" || p.sun > 0) ids.add(p.i);
        if (s.cat === "spy") spies.add(p.i);
      }
      rows.push({ ...c, n: ids.size, spies: spies.size });
      postMessage({ type: "leaderboard", rows: rows.slice(), done: rows.length / m.cities.length });
    }
    observer = null;
  } else if (m.type === "visible") {
    if (!observer) return;
    postMessage({ type: "visible", key: m.key, list: visiblePasses(m.t, m.hours || 72) });
  } else if (m.type === "track") {
    const { pts, period } = track(m.i, m.t);
    postMessage({ type: "track", i: m.i, pts, period }, [pts.buffer]);
  }
};
