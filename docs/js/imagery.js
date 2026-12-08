// "What it sees": real public imagery of the visitor's location, or an honest simulation.
//
//  * Sentinel-2 / Landsat  - the actual latest scenes, cropped around the visitor
//                            (Microsoft Planetary Computer STAC + data API, open data)
//  * MODIS / VIIRS         - today's / yesterday's global daily mosaic (NASA GIBS)
//  * GOES / Himawari       - the geostationary view, ~10-minute cadence (NASA GIBS)
//  * everything else       - sharpest public imagery (Esri World Imagery) re-sampled
//                            to that satellite's ground resolution: a simulation.

const PC_STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search";
const PC_DATA = "https://planetarycomputer.microsoft.com/api/data/v1/item/bbox";
const GIBS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi";

function bboxAround(lat, lon, halfKm) {
  const dLat = halfKm / 111.32;
  const dLon = halfKm / (111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

async function stacLatest(collection, lat, lon, limit = 20) {
  const body = {
    collections: [collection],
    intersects: { type: "Point", coordinates: [lon, lat] },
    limit,
    sortby: [{ field: "properties.datetime", direction: "desc" }],
  };
  const r = await fetch(PC_STAC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`STAC ${r.status}`);
  return (await r.json()).features || [];
}

function loadImage(url) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("image failed: " + url.slice(0, 80)));
    img.src = url;
  });
}

const PC_RENDER = {
  // radar backscatter as false colour: VV red, VH green, VV/VH blue (water dark, cities bright)
  "sentinel-1-rtc": {
    half: 4.0,
    q: "expression=" + encodeURIComponent("vv;vh;vv/vh") + "&rescale=0,0.7&rescale=0,0.14&rescale=0,24&asset_as_band=true&nodata=-32768",
  },
  "sentinel-2-l2a": { half: 2.56, q: "assets=visual&nodata=0" },
  "landsat-c2-l2": {
    half: 4.0,
    q: "assets=red&assets=green&assets=blue&nodata=0&color_formula=" + encodeURIComponent("gamma RGB 2.7, saturation 1.5, sigmoidal RGB 15 0.55"),
  },
};

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** does the scene footprint cover every corner of our crop? (no black wedges) */
function covers(f, box) {
  const g = f.geometry;
  if (!g) return true;
  const polys = g.type === "MultiPolygon" ? g.coordinates : g.type === "Polygon" ? [g.coordinates] : null;
  if (!polys) return true;
  const [w, s, e, n] = box;
  return [[w, s], [w, n], [e, s], [e, n]].every(([x, y]) => polys.some((p) => inRing(x, y, p[0])));
}

/** Latest scene + latest clear scene of a point, as cropped images. */
function scene(collection, f, lat, lon, clear) {
  const cfg = PC_RENDER[collection];
  const [w, s, e, n] = bboxAround(lat, lon, cfg.half);
  return {
    url: `${PC_DATA}/${w.toFixed(5)},${s.toFixed(5)},${e.toFixed(5)},${n.toFixed(5)}.png?collection=${collection}&item=${f.id}&${cfg.q}&width=512&height=512`,
    when: new Date(f.properties.datetime), cloud: f.properties["eo:cloud_cover"], platform: f.properties.platform,
    id: f.id, widthKm: cfg.half * 2, clear,
  };
}
export async function realScenes(collection, lat, lon, platformFilter, allCandidates = false) {
  let feats = await stacLatest(collection, lat, lon, 40);
  if (platformFilter) feats = feats.filter((f) => platformFilter(f.properties));
  const box = bboxAround(lat, lon, PC_RENDER[collection].half);
  const full = feats.filter((f) => covers(f, box));
  if (full.length) feats = full;
  if (!feats.length) return [];
  if (allCandidates) return feats.slice(0, 8).map((f) => scene(collection, f, lat, lon, false));
  const latest = feats[0];
  const clear = feats.find((f) => (f.properties["eo:cloud_cover"] ?? 100) < 15);
  const picks = [latest];
  if (clear && clear.id !== latest.id) picks.push(clear);
  const cfg = PC_RENDER[collection];
  const [w, s, e, n] = bboxAround(lat, lon, cfg.half);
  return picks.map((f) => ({
    url: `${PC_DATA}/${w.toFixed(5)},${s.toFixed(5)},${e.toFixed(5)},${n.toFixed(5)}.png?collection=${collection}&item=${f.id}&${cfg.q}&width=512&height=512`,
    when: new Date(f.properties.datetime),
    cloud: f.properties["eo:cloud_cover"],
    platform: f.properties.platform,
    id: f.id,
    widthKm: cfg.half * 2,
    clear: f === clear,
  }));
}

/** One clear Sentinel-2 crop per month for the past year: your spot through the seasons. */
export async function seasons(lat, lon) {
  const end = new Date(), start = new Date(end.getTime() - 365 * 86400e3);
  const body = {
    collections: ["sentinel-2-l2a"],
    intersects: { type: "Point", coordinates: [lon, lat] },
    datetime: `${start.toISOString()}/${end.toISOString()}`,
    query: { "eo:cloud_cover": { lt: 12 }, "s2:nodata_pixel_percentage": { lt: 5 } },
    limit: 150,
    sortby: [{ field: "properties.datetime", direction: "asc" }],
    fields: { include: ["id", "properties.datetime", "properties.eo:cloud_cover"], exclude: ["assets", "links", "geometry", "bbox"] },
  };
  const r = await fetch(PC_STAC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`STAC ${r.status}`);
  const feats = (await r.json()).features || [];
  const byMonth = new Map();
  for (const f of feats) {
    const k = f.properties.datetime.slice(0, 7);
    const best = byMonth.get(k);
    if (!best || f.properties["eo:cloud_cover"] < best.properties["eo:cloud_cover"]) byMonth.set(k, f);
  }
  const cfg = PC_RENDER["sentinel-2-l2a"];
  const [w, s, e, n] = bboxAround(lat, lon, cfg.half);
  return [...byMonth.values()].map((f) => ({
    url: `${PC_DATA}/${w.toFixed(5)},${s.toFixed(5)},${e.toFixed(5)},${n.toFixed(5)}.png?collection=sentinel-2-l2a&item=${f.id}&${cfg.q}&width=512&height=512`,
    when: new Date(f.properties.datetime),
    cloud: f.properties["eo:cloud_cover"],
  }));
}

function gibsUrl(layer, lat, lon, halfDeg, time, px = 512) {
  const bbox = [lat - halfDeg, lon - halfDeg, lat + halfDeg, lon + halfDeg].map((v) => v.toFixed(4)).join(",");
  return `${GIBS}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=${layer}&CRS=EPSG:4326&BBOX=${bbox}&WIDTH=${px}&HEIGHT=${px}&FORMAT=image/jpeg&TIME=${time}`;
}

const ymd = (d) => d.toISOString().slice(0, 10);

/** Daily polar-orbiter mosaics (whole Earth photographed every day). */
export function dailyScenes(sensor, sat, lat, lon) {
  const layer =
    sensor === "modis"
      ? (/AQUA/.test(sat) ? "MODIS_Aqua_CorrectedReflectance_TrueColor" : "MODIS_Terra_CorrectedReflectance_TrueColor")
      : /NOAA 21/.test(sat) ? "VIIRS_NOAA21_CorrectedReflectance_TrueColor"
      : /NOAA 20/.test(sat) ? "VIIRS_NOAA20_CorrectedReflectance_TrueColor"
      : "VIIRS_SNPP_CorrectedReflectance_TrueColor";
  const now = new Date();
  return [0, 1].map((k) => {
    const d = new Date(now.getTime() - k * 86400e3);
    return { url: gibsUrl(layer, lat, lon, 1.2, ymd(d)), when: d, dayOnly: true, widthKm: 2.4 * 111, label: k ? "yesterday" : "today" };
  });
}

/** Geostationary weather satellites: their view of your region, a few minutes ago. */
export function geoScene(sat, lat, lon) {
  // operational slots as of late 2026: GOES-19 = East, GOES-18 = West (16/17 in storage)
  const layer = /GOES[- ]?18/.test(sat) ? "GOES-West_ABI_GeoColor"
    : /GOES[- ]?19/.test(sat) ? "GOES-East_ABI_GeoColor"
    : /HIMAWARI/.test(sat) ? "Himawari_AHI_Band13_Clean_Infrared" : null;
  if (!layer) return [];
  // GIBS publishes geostationary frames every 10 min, typically 1-2 h behind real time:
  // offer a ladder of candidate times, newest first; the caller keeps the first non-blank one
  const base = Math.floor((Date.now() - 40 * 60e3) / 600e3) * 600e3;
  return [0, 3, 6, 9, 12, 18, 24].map((k) => {
    const t = new Date(base - k * 600e3);
    return { url: gibsUrl(layer, lat, lon, 9, t.toISOString().slice(0, 16) + ":00Z"), when: t, widthKm: 18 * 111, label: "geostationary" };
  });
}

// ---- simulation ------------------------------------------------------------
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";

function tileXY(lat, lon, z) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const lr = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2) * n;
  return [x, y];
}

/** Draws sharp reference imagery around lat/lon, re-sampled to `gsd` metres per pixel.
 *  Returns the native metres-per-pixel of the reference so the UI can say when the
 *  satellite out-resolves our reference (e.g. KH-11). */
export async function simulate(canvas, lat, lon, gsd, zoom = 18) {
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  const [fx, fy] = tileXY(lat, lon, zoom);
  const tx = Math.floor(fx), ty = Math.floor(fy);
  const mpp = (156543.034 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom; // metres per pixel
  // compose 3x3 tiles into an offscreen canvas centred on the point
  const off = document.createElement("canvas");
  off.width = W; off.height = H;
  const octx = off.getContext("2d");
  octx.fillStyle = "#000"; octx.fillRect(0, 0, W, H);
  const ox = W / 2 - (fx - tx) * 256, oy = H / 2 - (fy - ty) * 256;
  const jobs = [];
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
    const url = `${ESRI}/${zoom}/${ty + dy}/${tx + dx}`;
    jobs.push(loadImage(url).then((img) => octx.drawImage(img, ox + dx * 256, oy + dy * 256)).catch(() => {}));
  }
  await Promise.all(jobs);
  const factor = Math.max(1, gsd / mpp);
  const sw = Math.max(2, Math.round(W / factor)), sh = Math.max(2, Math.round(H / factor));
  const small = document.createElement("canvas");
  small.width = sw; small.height = sh;
  const sctx = small.getContext("2d");
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(off, 0, 0, sw, sh);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(small, 0, 0, W, H);
  return { mpp, widthM: W * mpp };
}

/** First candidate whose image isn't blank (GIBS returns black for missing data). */
export async function firstNonBlank(cands) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 32;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  for (const c of cands) {
    try {
      const img = await loadImage(c.url);
      ctx.clearRect(0, 0, 32, 32);
      ctx.drawImage(img, 0, 0, 32, 32);
      const d = ctx.getImageData(0, 0, 32, 32).data;
      let sum = 0, lit = 0;
      for (let k = 0; k < d.length; k += 4) { const v = d[k] + d[k + 1] + d[k + 2]; sum += v; if (v > 30) lit++; }
      if (sum / (d.length / 4) > 12 && lit > 64) return c;
    } catch { /* try the next one */ }
  }
  return null;
}

/** fraction of the crop that has data (no-data pixels come back transparent) */
export async function filled(url) {
  const img = await loadImage(url);
  const cv = document.createElement("canvas");
  cv.width = cv.height = 48;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, 48, 48);
  const d = ctx.getImageData(0, 0, 48, 48).data;
  let ok = 0;
  for (let k = 3; k < d.length; k += 4) if (d[k] > 200) ok++; // alpha only: radar water is legitimately black
  return ok / (48 * 48);
}

export { loadImage };
