// Shared geometry: Earth-fixed (ECF) frame, sun position, scene mapping.
// Scene convention: Earth radius = 1, three.js Y axis = Earth's north pole.
// ECF (x, y, z) km  ->  scene (x, z, -y) / RE.

export const RE = 6371.0; // mean Earth radius, km
const D2R = Math.PI / 180;

export function julianDays2000(date) {
  return date.getTime() / 86400000 + 2440587.5 - 2451545.0;
}

/** Greenwich mean sidereal angle, radians. */
export function gmst(date) {
  const n = julianDays2000(date);
  return (((280.46061837 + 360.98564736629 * n) % 360) + 360) % 360 * D2R;
}

/** Unit vector to the Sun in ECF (low-precision almanac, ~0.01 deg). */
export function sunEcf(date) {
  const n = julianDays2000(date);
  const L = (280.46 + 0.9856474 * n) * D2R;
  const g = (357.528 + 0.9856003 * n) * D2R;
  const lam = L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const eps = (23.439 - 0.0000004 * n) * D2R;
  const x = Math.cos(lam), y = Math.cos(eps) * Math.sin(lam), z = Math.sin(eps) * Math.sin(lam);
  const th = gmst(date);
  return [x * Math.cos(th) + y * Math.sin(th), -x * Math.sin(th) + y * Math.cos(th), z];
}

/** Geodetic normal ("up") at lat/lon degrees, ECF unit vector. */
export function upVec(lat, lon) {
  const la = lat * D2R, lo = lon * D2R;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
}

/** Sun elevation in degrees at a place and time. */
export function sunElevation(lat, lon, date) {
  const s = sunEcf(date), u = upVec(lat, lon);
  return Math.asin(s[0] * u[0] + s[1] * u[1] + s[2] * u[2]) / D2R;
}

export function ecfToScene(x, y, z) {
  return [x / RE, z / RE, -y / RE];
}

export function latLonToScene(lat, lon, r = 1) {
  const u = upVec(lat, lon);
  return [u[0] * r, u[2] * r, -u[1] * r];
}

export function sceneToLatLon(x, y, z) {
  const ex = x, ey = -z, ez = y;
  const r = Math.hypot(ex, ey, ez);
  return [Math.asin(ez / r) / D2R, Math.atan2(ey, ex) / D2R];
}

/** Earth central angle (radians) of the ground circle an instrument at
 *  altitude h (km) covers when it can point up to `offNadir` degrees. */
export function groundRadiusAngle(h, offNadir) {
  const eta = Math.min(offNadir * D2R, Math.asin(RE / (RE + h)) - 1e-4);
  return Math.asin(((RE + h) / RE) * Math.sin(eta)) - eta;
}

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function compass(azDeg) {
  const d = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return d[Math.round((((azDeg % 360) + 360) % 360) / 45) % 8];
}
