/**
 * Sun and moon position. Direct port of the iOS app's Astronomy.swift so both skies are lit identically.
 */
const RAD = Math.PI / 180;

function horizontal(ra, dec, lst, lat) {
  const H = lst - ra;
  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(H));
  return { alt: alt / RAD, az: (az / RAD + 360) % 360 };
}

export function celestialState(date, latitude, longitude) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const d = jd - 2451545.0;

  const g = ((357.529 + 0.98560028 * d) % 360) * RAD;
  const q = (280.459 + 0.98564736 * d) % 360;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const lst = (((280.46061837 + 360.98564736629 * d) % 360) + longitude) * RAD;
  const lat = latitude * RAD;
  const sun = horizontal(
    Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)),
    Math.asin(Math.sin(e) * Math.sin(L)),
    lst,
    lat
  );

  const moonL = (218.316 + 13.176396 * d) * RAD;
  const moonM = (134.963 + 13.064993 * d) * RAD;
  const moonF = (93.272 + 13.22935 * d) * RAD;
  const lon = moonL + 6.289 * RAD * Math.sin(moonM);
  const bet = 5.128 * RAD * Math.sin(moonF);
  const moon = horizontal(
    Math.atan2(Math.sin(lon) * Math.cos(e) - Math.tan(bet) * Math.sin(e), Math.cos(lon)),
    Math.asin(Math.sin(bet) * Math.cos(e) + Math.cos(bet) * Math.sin(e) * Math.sin(lon)),
    lst,
    lat
  );

  return { sunAltitude: sun.alt, sunAzimuth: sun.az, moonAltitude: moon.alt, moonAzimuth: moon.az };
}

/** Open-Meteo returns local wall-clock time, so undo the location's UTC offset. */
export function parseOpenMeteoDate(iso, utcOffsetSeconds = 0) {
  const ms = Date.parse(`${iso}Z`);
  return new Date(Number.isNaN(ms) ? Date.now() : ms - utcOffsetSeconds * 1000);
}
