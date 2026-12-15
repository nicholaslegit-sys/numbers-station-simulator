// Shortwave propagation, roughly: the sun ionises the F layer by day, which
// lifts the highest usable frequency (MUF), and the D layer below it soaks up
// low frequencies (LUF). So low bands open at night and high bands by day.
// ponytail: a two-number ionosphere (day/night foF2, a distance factor), no
// solar cycle, season or bearing; good enough to make timing matter.

const RAD = Math.PI / 180;

/** Sun's elevation in degrees at time t (ms) seen from lat/lon. NOAA's low-precision formula. */
export function sunElevation(t, lat, lon) {
  const d = t / 86400000 - 10957.5; // days since J2000
  const g = (357.529 + 0.98560028 * d) * RAD;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) * 15;
  const H = (gmst + lon) * RAD - ra;
  return Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(H)) / RAD;
}

/** 0 at night, 1 in full day, through twilight. */
export const daylight = (elev) => Math.max(0, Math.min(1, (elev + 6) / 16));

/** Great-circle distance (km) and midpoint of a path. */
export function path(a, b) {
  const [p1, l1, p2, l2] = [a.lat * RAD, a.lon * RAD, b.lat * RAD, b.lon * RAD];
  const c = Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(l2 - l1);
  const km = 6371 * Math.acos(Math.max(-1, Math.min(1, c)));
  const bx = Math.cos(p2) * Math.cos(l2 - l1);
  const by = Math.cos(p2) * Math.sin(l2 - l1);
  const lat = Math.atan2(Math.sin(p1) + Math.sin(p2), Math.hypot(Math.cos(p1) + bx, by));
  const lon = l1 + Math.atan2(by, Math.cos(p1) + bx);
  return { km, mid: { lat: lat / RAD, lon: lon / RAD } };
}

/**
 * How well a frequency gets from a transmitter to a listener at time t:
 * 1 is a good signal, near 0 is lost in the noise.
 */
export function propagation(fKhz, tx, rx, t) {
  const { km, mid } = path(tx, rx);
  const f = fKhz / 1000;
  if (km < 120) return f < 10 ? 1 : 0.8; // ground wave
  const day = daylight(sunElevation(t, mid.lat, mid.lon));
  const foF2 = 3.5 + 5.5 * day;                          // MHz, vertical
  const reach = Math.min(1, km / 3000);
  const muf = foF2 * (1 + 2.3 * reach);                  // oblique paths reflect higher frequencies
  const luf = day * (2 + 4.5 * reach);                   // D-layer absorption, by day only
  const loss = Math.max(0.45, 1 - km / 25000);           // spreading over very long paths
  let s = loss;
  if (f > muf) s *= Math.exp(-(((f - muf) / (0.12 * muf)) ** 2)); // goes through the ionosphere
  if (f < luf) s *= (f / luf) ** 3;                                // absorbed
  return Math.max(0.03, Math.min(1, s));
}

// Rough transmitter areas, by country (or the "transmitting from" part).
const SITES = [
  [/cyprus/i, 34.6, 32.9], [/guam/i, 13.4, 144.8], [/australia/i, -23.7, 133.9], [/hawaii/i, 21.4, -158],
  [/east germany|german democratic/i, 52.5, 13.4], [/germany/i, 49.9, 8.6], [/chartres/i, 48.4, 1.5],
  [/poland/i, 52.2, 21], [/ukraine/i, 50.4, 30.5], [/soviet|russia/i, 55.7, 37.6], [/bulgaria/i, 42.7, 23.3],
  [/romania/i, 44.4, 26.1], [/israel/i, 31.8, 35], [/egypt/i, 30, 31.2], [/north africa/i, 32, 4],
  [/north korea/i, 39, 125.7], [/south korea/i, 37.5, 127], [/taiwan/i, 25, 121.5], [/china/i, 39.9, 116.4],
  [/japan/i, 36, 140], [/vietnam/i, 21, 105.8], [/cuba/i, 22.9, -82.5], [/united states|usa/i, 38.9, -77],
  [/canada/i, 45.3, -75.8], [/brazil/i, -15.8, -47.9], [/united kingdom|britain/i, 52.3, -2.7],
  [/france/i, 48.8, 2.3], [/spain/i, 40.4, -3.7], [/switzerland/i, 46.9, 7.4], [/netherlands/i, 52.1, 5.1],
  [/vatican|italy/i, 41.9, 12.45], [/turk/i, 39.9, 32.8], [/albania/i, 41.3, 19.8], [/new zealand/i, -38.5, 176],
];

export function siteFor(country) {
  if (!country) return null;
  const from = /transmitting from ([^)]*)/i.exec(country)?.[1];
  for (const text of [from, country]) {
    const hit = text && SITES.find(([re]) => re.test(text));
    if (hit) return { lat: hit[1], lon: hit[2] };
  }
  return null;
}
