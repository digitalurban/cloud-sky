/**
 * Met Office UK radar: 1 km surface rain rate in mm/h, read straight from the Met Office open data
 * archive on AWS (ODIM HDF5, a new file every 15 minutes). No key, converter or server needed.
 * British Crown copyright, Met Office, CC BY-SA 4.0. registry.opendata.aws/met-office-uk-radar-observations
 */
import { File as H5File } from './vendor/jsfive-0.4.2.mjs';

const BUCKET = 'https://met-office-radar-obs-data.s3.eu-west-2.amazonaws.com/';
const RAD = Math.PI / 180;

/** Newest files first: [{ key, time: Date, size }] */
export async function listFrames(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const day = async (d) => {
    const prefix = `radar/${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/`;
    const res = await fetch(`${BUCKET}?list-type=2&prefix=${prefix}`);
    if (!res.ok) throw new Error(`Met Office archive list failed (${res.status})`);
    const xml = new DOMParser().parseFromString(await res.text(), 'text/xml');
    return [...xml.getElementsByTagName('Contents')].flatMap((c) => {
      const key = c.getElementsByTagName('Key')[0].textContent;
      const m = key.match(/(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)_[^/]*rainrate[^/]*\.h5$/);
      if (!m) return [];
      return [{
        key,
        time: new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5])),
        size: Number(c.getElementsByTagName('Size')[0].textContent),
      }];
    });
  };
  const days = await Promise.all([day(now), day(new Date(now.getTime() - 86400000))]);
  return days.flat().sort((a, b) => b.time - a.time);
}

/** Forward transverse Mercator (Snyder), to well under a metre over the UK. */
export function transverseMercator({ lat0, lon0, k, x0, y0, a, b }) {
  const e2 = 1 - (b * b) / (a * a);
  const ep2 = e2 / (1 - e2);
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const arc = (f) =>
    a * ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * f
      - ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * f)
      + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * f)
      - ((35 * e6) / 3072) * Math.sin(6 * f));
  const m0 = arc(lat0 * RAD);
  return (lon, lat) => {
    const f = lat * RAD;
    const s = Math.sin(f);
    const c = Math.cos(f);
    const t = (s / c) ** 2;
    const n = a / Math.sqrt(1 - e2 * s * s);
    const C = ep2 * c * c;
    const A = (lon - lon0) * RAD * c;
    const x = x0 + k * n * (A + ((1 - t + C) * A ** 3) / 6
      + ((5 - 18 * t + t * t + 72 * C - 58 * ep2) * A ** 5) / 120);
    const y = y0 + k * (arc(f) - m0 + n * (s / c) * ((A * A) / 2
      + ((5 - t + 9 * C + 4 * C * C) * A ** 4) / 24
      + ((61 - 58 * t + t * t + 600 * C - 330 * ep2) * A ** 6) / 720));
    return [x, y];
  };
}

const ELLIPSOIDS = {
  airy: [6377563.396, 6356256.909237285],
  WGS84: [6378137, 6356752.314245179],
  GRS80: [6378137, 6356752.314140356],
};

function projectionFrom(projdef) {
  const p = Object.fromEntries([...projdef.matchAll(/\+(\w+)=([^\s+]+)/g)].map((m) => [m[1], m[2]]));
  if (p.proj !== 'tmerc') throw new Error(`Unexpected map projection: ${projdef}`);
  const [ea, eb] = ELLIPSOIDS[p.ellps || p.datum] || ELLIPSOIDS.WGS84;
  const num = (v, d) => (v === undefined ? d : Number(v));
  return transverseMercator({
    lat0: num(p.lat_0, 0), lon0: num(p.lon_0, 0), k: num(p.k ?? p.k_0, 1),
    x0: num(p.x_0, 0), y0: num(p.y_0, 0), a: num(p.a, ea), b: num(p.b, eb),
  });
}

// Attributes can arrive as one-element arrays, BigInts or zero-padded strings
const plain = (v) => {
  const x = v !== null && typeof v === 'object' && v.length === 1 ? v[0] : v;
  if (typeof x === 'bigint') return Number(x);
  return typeof x === 'string' ? x.replace(/\0+$/, '') : x;
};
const attrsOf = (node) => Object.fromEntries(Object.entries(node?.attrs || {}).map(([k, v]) => [k, plain(v)]));

function findRainRate(file) {
  for (const ds of file.keys.filter((k) => /^dataset\d+$/.test(k))) {
    const group = file.get(ds);
    for (const name of group.keys.filter((k) => /^data\d+$/.test(k))) {
      const data = group.get(name);
      const what = {
        ...(group.keys.includes('what') ? attrsOf(group.get('what')) : {}),
        ...(data.keys.includes('what') ? attrsOf(data.get('what')) : {}),
      };
      if (!what.quantity || what.quantity === 'RATE') return { values: data.get('data'), what };
    }
  }
  throw new Error('No rain rate field in the file');
}

/** Outline of a file's groups and attributes, for diagnosing a change of format. */
export function describe(buffer) {
  const out = [];
  const walk = (node, path) => {
    out.push(`${path} ${JSON.stringify(attrsOf(node))}${node.shape ? ` shape ${node.shape} ${node.dtype}` : ''}`);
    for (const k of Array.isArray(node.keys) ? node.keys : []) walk(node.get(k), `${path === '/' ? '' : path}/${k}`);
  };
  walk(new H5File(buffer, 'radar.h5'), '/');
  return out.join('\n');
}

/** Returns { nx, ny, rate: Float32Array (mm/h, NaN outside radar coverage), rateAt(lon, lat) } */
export function parseFrame(buffer) {
  const file = new H5File(buffer, 'radar.h5');
  const where = attrsOf(file.get('where'));
  const { values, what } = findRainRate(file);
  const raw = values.value;
  const nx = Number(where.xsize);
  const ny = Number(where.ysize);
  if (raw.length !== nx * ny) throw new Error(`Grid is ${raw.length} cells, expected ${nx} x ${ny}`);

  const gain = Number(what.gain ?? 1);
  const offset = Number(what.offset ?? 0);
  const rate = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const v = Number(raw[i]);
    if (v === what.nodata || Number.isNaN(v)) rate[i] = NaN;
    else if (v === what.undetect) rate[i] = 0;
    else rate[i] = Math.max(0, v * gain + offset);
  }

  const project = projectionFrom(where.projdef);
  const dx = Number(where.xscale);
  const dy = Number(where.yscale);
  const [left, bottom] = project(Number(where.LL_lon), Number(where.LL_lat)); // outer corner of the grid
  const top = bottom + ny * dy; // row 0 is the northern edge

  const indexAt = (lon, lat) => {
    const [x, y] = project(lon, lat);
    const col = Math.floor((x - left) / dx);
    const row = Math.floor((top - y) / dy);
    return col < 0 || col >= nx || row < 0 || row >= ny ? -1 : row * nx + col;
  };
  return {
    nx, ny, rate, indexAt,
    rateAt(lon, lat) {
      const i = indexAt(lon, lat);
      return i < 0 ? NaN : rate[i];
    },
  };
}

export async function loadFrame(key) {
  const res = await fetch(BUCKET + key);
  if (!res.ok) throw new Error(`Met Office radar file failed (${res.status})`);
  return res.arrayBuffer();
}
