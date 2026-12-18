/**
 * Rainfall radar:
 * - UK: Met Office 1 km rain rates from its open data archive, every 15 minutes (metoffice-radar.mjs)
 * - Elsewhere, or if that fails: RainViewer zoom 7 tiles, every 10 minutes
 * - Both end up on one 1536x1536 web map grid, with the iOS app's palette (CloudShaders.msl)
 * - Discrete Met Office-style mm/h colour steps, nearest-neighbour sampling
 * - Optical-flow interpolation between frames and a +90 min nowcast
 * - Optional EUMETSAT Meteosat IR cloud overlay, light and dark basemap
 * Change the palette, thresholds or tile decoding in both places together.
 */

import { listFrames } from './metoffice-radar.mjs';
import { parseOpenMeteoDate } from './astronomy.mjs';

// [upper bound of intensity, r, g, b]
const RADAR_STEPS = [
  [0.16, 0.42, 0.72, 0.96], // 0.1 mm/h
  [0.3, 0.2, 0.28, 0.78], // 0.5
  [0.44, 0.14, 0.58, 0.24], // 1
  [0.56, 0.64, 0.88, 0.16], // 2
  [0.68, 0.98, 0.86, 0.12], // 4
  [0.8, 0.96, 0.52, 0.1], // 8
  [0.9, 0.86, 0.14, 0.12], // 16
  [0.96, 0.58, 0.08, 0.48], // 32
  [Infinity, 0.96, 0.32, 0.78], // >64
];
const RADAR_MIN = 0.065;

/** CSS colour for an intensity, or null when it is below the drawn threshold. */
export function radarColorCss(v) {
  if (v < RADAR_MIN) return null;
  const [, r, g, b] = RADAR_STEPS.find(([max]) => v < max);
  return `rgb(${[r, g, b].map((c) => Math.round(c * 255)).join(',')})`;
}

const glsl = (n) => n.toFixed(3);
const PALETTE_GLSL = RADAR_STEPS.map(([max, r, g, b]) => {
  const ret = `return vec3(${glsl(r)}, ${glsl(g)}, ${glsl(b)});`;
  return Number.isFinite(max) ? `  if (v < ${glsl(max)}) ${ret}` : `  ${ret}`;
}).join('\n');

const RADAR_VERT = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

const RADAR_FRAG = `#version 300 es
precision highp float;
uniform sampler2D texA;
uniform sampler2D texB;
uniform vec2 resolution;
uniform vec4 uvRect;       // xy = grid UV at the top-left of the view, zw = UV extent
uniform vec2 velocity;     // UV shift per frame interval
uniform float frac;        // 0..1 blend between A and B (past)
uniform float futureSteps; // > 0 when nowcasting forward from B (in frame intervals)
uniform float decay;       // nowcast fade per frame interval
out vec4 frag;

vec3 radarPalette(float v) {
${PALETTE_GLSL}
}

float cell(sampler2D tex, vec2 uv) {
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) return 0.0;
  return texture(tex, uv).r;
}

void main() {
  // Flip Y so uv=(0,0) is top-left (matching map tiles)
  vec2 screen = vec2(gl_FragCoord.x / resolution.x, 1.0 - gl_FragCoord.y / resolution.y);
  vec2 uv = uvRect.xy + screen * uvRect.zw;

  float val;
  if (futureSteps <= 0.001) {
    val = mix(cell(texA, uv - velocity * frac), cell(texB, uv + velocity * (1.0 - frac)), frac);
  } else {
    val = cell(texB, uv - velocity * futureSteps) * exp(-futureSteps * decay);
  }

  // Grey veil where the Met Office radars cannot see (grid value 1)
  float here = cell(texB, uv);
  if (here > 0.002 && here < 0.006) {
    frag = vec4(vec3(0.42, 0.46, 0.53) * 0.28, 0.28);
    return;
  }

  if (val < ${glsl(RADAR_MIN)}) {
    frag = vec4(0.0);
    return;
  }
  float alpha = 0.84 + clamp(val, 0.0, 1.0) * 0.14;
  frag = vec4(radarPalette(val) * alpha, alpha);
}
`;

const TILE = 512;
const SPAN = 3;
const GRID = TILE * SPAN; // 1536, as in the app

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function latLonToTileFloat(lat, lon, z) {
  const n = Math.pow(2, z);
  const x = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

function tileFloatToLatLon(tx, ty, z) {
  const n = Math.pow(2, z);
  const lon = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lon };
}

// RainViewer Universal Blue, opaque colours: [dBZ from, dBZ to, start RGB, end RGB]. The last colour of a
// segment is excluded. Source: rainviewer.com/api/color-schemes.html. Mirrored in the app's RadarEngine.swift.
const BLUE_SEGMENTS = [
  // rain
  [15, 20, 0x88ddee, 0x00a3e0],
  [20, 25, 0x00a3e0, 0x0077aa],
  [25, 30, 0x0077aa, 0x005588],
  [30, 35, 0x005588, 0x004460],
  [35, 40, 0xffee00, 0xffaa00],
  [40, 45, 0xffaa00, 0xff7700],
  [45, 50, 0xff4400, 0xc10000],
  [50, 55, 0xc10000, 0x440000],
  [55, 60, 0xffaaff, 0xff77ff],
  [60, 65, 0xff77ff, 0xff44ff],
  [65, 66, 0xffffff, 0xffffff],
  // snow
  [10, 25, 0xbfffff, 0x5f9fff],
  [25, 55, 0x5f9fff, 0x003fff],
  [55, 75, 0x003fff, 0x0000ff],
];

const BLUE_COLORS = BLUE_SEGMENTS.flatMap(([from, to, c0, c1]) =>
  Array.from({ length: to - from }, (_, i) => {
    const f = i / (to - from);
    const ch = (shift) => ((c0 >> shift) & 255) * (1 - f) + ((c1 >> shift) & 255) * f;
    return { dbz: from + i, r: ch(16), g: ch(8), b: ch(0) };
  })
);

// [mm/h, intensity]: the palette's step edges, so each legend colour starts at its labelled rate
const RATE_TO_INTENSITY = [
  [0.1, RADAR_MIN], [0.5, 0.16], [1, 0.3], [2, 0.44], [4, 0.56], [8, 0.68], [16, 0.8], [32, 0.9], [64, 0.96], [128, 1],
];

export function rainRateToIntensity(mmh) {
  if (mmh < 0.1) return 0;
  for (let i = 1; i < RATE_TO_INTENSITY.length; i++) {
    const [r1, v1] = RATE_TO_INTENSITY[i];
    if (mmh < r1) {
      const [r0, v0] = RATE_TO_INTENSITY[i - 1];
      return v0 + ((v1 - v0) * Math.log(mmh / r0)) / Math.log(r1 / r0);
    }
  }
  return 1;
}

/** Radar reflectivity to rain rate by Marshall-Palmer: Z = 200 R^1.6 */
export function dbzToRainRate(dbz) {
  return Math.pow(Math.pow(10, dbz / 10) / 200, 1 / 1.6);
}

export function universalBlueToDbz(r, g, b, a) {
  if (a < 255) {
    // Weakest echoes: the colour barely changes and opacity carries the value
    if (b > r) return Math.round(-10 + a / 12.75); // snow
    return Math.round(a <= 100 ? -10 + (a - 20) / (16 / 3) : 5 + (a - 100) / 10);
  }
  let best = Infinity;
  let dbz = 0;
  for (const c of BLUE_COLORS) {
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
    if (d < best) { best = d; dbz = c.dbz; }
  }
  return dbz;
}

const gridValueCache = new Map();

/** RainViewer Universal Blue pixel to a grid value 0..255. */
function universalBlueToGrid(r, g, b, a) {
  if (a < 14) return 0;
  const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
  let v = gridValueCache.get(key);
  if (v === undefined) {
    v = Math.ceil(rainRateToIntensity(dbzToRainRate(universalBlueToDbz(r, g, b, a))) * 255);
    gridValueCache.set(key, v);
  }
  return v;
}

/**
 * Lightweight phase-correlation / block-matching storm velocity estimator between two radar grids.
 */
function estimateStormVelocity(gridPrev, gridCurr) {
  const S = 64;
  const stride = GRID / S;
  const a = new Float32Array(S * S);
  const b = new Float32Array(S * S);
  let energyA = 0;
  let energyB = 0;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const vA = gridPrev[y * stride * GRID + x * stride] / 255;
      const vB = gridCurr[y * stride * GRID + x * stride] / 255;
      a[y * S + x] = vA;
      b[y * S + x] = vB;
      energyA += vA * vA;
      energyB += vB * vB;
    }
  }

  // Not enough rain echo to track optically
  if (energyA < 1.2 || energyB < 1.2) return null;

  let bestDx = 0;
  let bestDy = 0;
  let bestScore = -1;
  const maxShift = 6; // up to ~6/64 of the 3x3 grid per 10 mins (~110 km / 10 min)

  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      let score = 0;
      const x0 = Math.max(0, -dx);
      const x1 = Math.min(S, S - dx);
      const y0 = Math.max(0, -dy);
      const y1 = Math.min(S, S - dy);
      for (let y = y0; y < y1; y++) {
        const rowA = y * S;
        const rowB = (y + dy) * S + dx;
        for (let x = x0; x < x1; x++) {
          score += a[rowA + x] * b[rowB + x];
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  // Convert 64-grid shift to normalized UV velocity per frame interval
  return { vx: bestDx / S, vy: bestDy / S, confidence: clamp(bestScore / Math.sqrt(energyA * energyB), 0, 1) };
}

export class RainfallRadar {
  constructor({ mapCanvas, glCanvas, overlayCanvas, satImage, onSkySync, onMetaUpdate }) {
    this.mapCanvas = mapCanvas;
    this.mapCtx = mapCanvas.getContext('2d');
    this.glCanvas = glCanvas;
    this.overlayCanvas = overlayCanvas;
    this.overlayCtx = overlayCanvas.getContext('2d');
    this.satImage = satImage;
    this.onSkySync = onSkySync;
    this.onMetaUpdate = onMetaUpdate;

    this.zoom = 7;
    this.gridSpan = SPAN;
    this.view = { u0: 0, v0: 0, us: 1, vs: 1 }; // part of the grid on screen
    this.originTileX = 0;
    this.originTileY = 0;

    this.cityLat = 51.5074;
    this.cityLon = -0.1278;
    this.cityU = 0.5;
    this.cityV = 0.5;

    this.pinU = 0.5;
    this.pinV = 0.5;
    this.pinLat = 51.5074;
    this.pinLon = -0.1278;
    this.isCustomPin = false;

    this.frames = []; // [{ time, grid: Uint8Array(GRID*GRID), tex: WebGLTexture }]
    this.stepMin = 10; // minutes between frames: 15 for the Met Office, 10 for RainViewer
    this.source = ''; // 'metoffice' or 'rainviewer'
    this.velocity = { vx: 0.012, vy: 0.004 }; // UV per frame interval
    this.forecastRain = []; // [{ end (ms), mm in the 15 minutes before it }]

    // Timeline offset in minutes relative to the newest frame
    this.offsetMin = 0;
    this.playing = false;
    this.loaded = false;
    this.loading = false;
    this.activeLocationKey = '';

    this.initWebGL();
  }

  initWebGL() {
    const gl = this.glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
    this.gl = gl;
    if (!gl) return;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.error('Radar shader error:', gl.getShaderInfoLog(sh));
      }
      return sh;
    };

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, RADAR_VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, RADAR_FRAG));
    gl.linkProgram(prog);
    this.prog = prog;

    this.uLoc = {
      texA: gl.getUniformLocation(prog, 'texA'),
      texB: gl.getUniformLocation(prog, 'texB'),
      resolution: gl.getUniformLocation(prog, 'resolution'),
      velocity: gl.getUniformLocation(prog, 'velocity'),
      frac: gl.getUniformLocation(prog, 'frac'),
      futureSteps: gl.getUniformLocation(prog, 'futureSteps'),
      decay: gl.getUniformLocation(prog, 'decay'),
      uvRect: gl.getUniformLocation(prog, 'uvRect'),
    };
  }

  createRadarTexture(grid) {
    const gl = this.gl;
    if (!gl) return null;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, GRID, GRID, 0, gl.RED, gl.UNSIGNED_BYTE, grid);
    return tex;
  }

  resize() {
    const rect = this.glCanvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.mapCanvas.width = Math.round(w * dpr);
    this.mapCanvas.height = Math.round(h * dpr);
    this.glCanvas.width = Math.round(w * dpr);
    this.glCanvas.height = Math.round(h * dpr);
    this.overlayCanvas.width = Math.round(w * dpr);
    this.overlayCanvas.height = Math.round(h * dpr);
    this.overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cssW = w;
    this.cssH = h;

    this.updateView();
  }

  /** Show the full grid width (about 580 km over the UK) at true proportions, centred on the city. */
  updateView() {
    const vs = Math.min(1, (this.cssH || 1) / (this.cssW || 1));
    this.view = { u0: 0, v0: clamp(this.cityV - vs / 2, 0, 1 - vs), us: 1, vs };
    this.drawBasemap();
    if (this.satImage) {
      this.satImage.style.height = `${100 / vs}%`;
      this.satImage.style.top = `${(-100 * this.view.v0) / vs}%`;
    }
    this.drawOverlay();
  }

  drawBasemap() {
    const src = this.basemapCache;
    if (!src || !this.mapCanvas.width) return;
    const { u0, v0, us, vs } = this.view;
    this.mapCtx.drawImage(
      src, u0 * src.width, v0 * src.height, us * src.width, vs * src.height,
      0, 0, this.mapCanvas.width, this.mapCanvas.height
    );
  }

  /** Live Meteosat MTG 10.5 um IR for exactly the radar grid's bounds. Shown as an image, so no CORS is needed. */
  loadSatellite() {
    if (!this.satImage) return;
    const half = 20037508.342789244;
    const tile = (half * 2) / Math.pow(2, this.zoom);
    const minX = -half + this.originTileX * tile;
    const maxY = half - this.originTileY * tile;
    const bbox = [minX, maxY - SPAN * tile, minX + SPAN * tile, maxY].map((n) => n.toFixed(1)).join(',');
    this.satImage.hidden = true;
    this.satImage.onload = () => { this.satImage.hidden = false; };
    this.satImage.src =
      'https://view.eumetsat.int/geoserver/wms?service=WMS&version=1.1.1&request=GetMap&layers=mtg_fd:ir105_hrfi' +
      `&srs=EPSG:3857&bbox=${bbox}&width=768&height=768&format=image/png&transparent=true`;
  }

  async loadForLocation(lat, lon, forecastData) {
    // Each Open-Meteo total covers the 15 minutes UP TO its time
    const q = forecastData?.minutely_15;
    this.forecastRain = (q?.time || []).map((iso, i) => ({
      end: parseOpenMeteoDate(iso, forecastData.utc_offset_seconds).getTime(),
      mm: q.precipitation?.[i] || 0,
    }));
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    if (key === this.activeLocationKey && this.loaded) {
      this.computeAndEmitETA();
      this.refresh();
      return;
    }

    this.activeLocationKey = key;
    this.cityLat = lat;
    this.cityLon = lon;
    this.pinLat = lat;
    this.pinLon = lon;
    this.isCustomPin = false;
    this.offsetMin = 0;
    this.loading = true;
    this.loaded = false;

    const tf = latLonToTileFloat(lat, lon, this.zoom);
    const centerTX = Math.floor(tf.x);
    const centerTY = Math.floor(tf.y);
    this.originTileX = centerTX - 1;
    this.originTileY = centerTY - 1;

    this.cityU = clamp((tf.x - this.originTileX) / this.gridSpan, 0.05, 0.95);
    this.cityV = clamp((tf.y - this.originTileY) / this.gridSpan, 0.05, 0.95);
    this.pinU = this.cityU;
    this.pinV = this.cityV;

    this.updateView();
    this.loadSatellite();

    // Seed fallback velocity from Open-Meteo live wind (converted roughly to UV / 10 min)
    const windKmh = forecastData?.current?.wind_speed_10m ?? 18;
    const windDir = forecastData?.current?.wind_direction_10m ?? 240;
    // Meteorological wind direction is "coming FROM", so storm moves toward dir + 180
    const moveRad = ((windDir + 180) * Math.PI) / 180;
    const tileKm = (40075 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, this.zoom);
    const gridKm = tileKm * this.gridSpan;
    const kmPer10Min = (windKmh / 6) * 1.45; // upper-level steering wind is ~1.45x surface wind
    const fallbackVel = {
      vx: clamp((Math.sin(moveRad) * kmPer10Min) / Math.max(100, gridKm), -0.05, 0.05),
      vy: clamp((-Math.cos(moveRad) * kmPer10Min) / Math.max(100, gridKm), -0.05, 0.05),
    };
    this.windVel = fallbackVel;
    this.setFrames([], 10, '');

    await Promise.all([this.loadBasemap(), this.loadRadar()]);
    if (key !== this.activeLocationKey) return; // another city was chosen meanwhile

    this.loading = false;
    this.loaded = true;
    this.setOffsetMin(0, false);
    this.computeAndEmitETA();
  }

  /** Met Office for the UK; RainViewer everywhere else, and whenever the Met Office archive is unavailable. */
  async loadRadar() {
    const key = this.activeLocationKey;
    const nearUK = this.cityLat > 48 && this.cityLat < 62 && this.cityLon > -13 && this.cityLon < 4;
    if (nearUK && (await this.loadMetOfficeFrames())) return;
    if (key === this.activeLocationKey) await this.loadRainViewerFrames();
  }

  /** Fetch newer frames, if there are any. The current ones stay on screen meanwhile. */
  async refresh() {
    if (!this.loaded || this.loading || Date.now() - this.checkedAt < 4 * 60000) return;
    this.loading = true;
    const key = this.activeLocationKey;
    const before = this.frames.at(-1)?.time;
    try {
      await this.loadRadar();
    } finally {
      if (key === this.activeLocationKey) this.loading = false;
    }
    if (key !== this.activeLocationKey || this.frames.at(-1)?.time === before) return;
    this.loadSatellite();
    this.setOffsetMin(this.offsetMin, false);
    this.computeAndEmitETA();
  }

  /** Swap in a set of frames: [{ time (Unix seconds), key, grid }], oldest first. */
  setFrames(frames, stepMin, source) {
    const keep = new Set(frames.map((f) => f.tex).filter(Boolean));
    for (const f of this.frames) if (f.tex && !keep.has(f.tex)) this.gl?.deleteTexture(f.tex);
    for (const f of frames) f.tex ??= this.createRadarTexture(f.grid);
    this.frames = frames;
    this.stepMin = stepMin;
    this.source = source;
    this.checkedAt = Date.now();

    const wind = this.windVel || { vx: 0, vy: 0 };
    const scale = stepMin / 10; // wind estimate is per 10 minutes
    this.velocity = { vx: wind.vx * scale, vy: wind.vy * scale };
    if (frames.length < 2) return;
    // Real storm motion from the last two frames, blended with the wind estimate
    const est = estimateStormVelocity(frames.at(-2).grid, frames.at(-1).grid);
    if (est && est.confidence > 0.35) {
      const w = clamp(est.confidence, 0.35, 0.85);
      this.velocity = {
        vx: est.vx * w + this.velocity.vx * (1 - w),
        vy: est.vy * w + this.velocity.vy * (1 - w),
      };
    }
  }

  get minPast() {
    return this.frames.length ? -(this.frames.length - 1) * this.stepMin : -40;
  }

  /** Minutes since the newest frame was observed. */
  get frameAge() {
    return this.frames.length ? clamp((Date.now() / 1000 - this.frames.at(-1).time) / 60, 0, 45) : 0;
  }

  /** The last hour from the Met Office. Returns false if it cannot be used here. */
  async loadMetOfficeFrames() {
    const key = this.activeLocationKey;
    try {
      const all = await listFrames();
      const newest = all[0];
      if (!newest || Date.now() - newest.time > 60 * 60000) throw new Error('no recent Met Office radar');
      const want = all.slice(0, 5).filter((f) => newest.time - f.time <= 60 * 60000).reverse();
      const have = new Map(this.source === 'metoffice' ? this.frames.map((f) => [f.key, f]) : []);
      const grids = await this.convertInWorker(want.filter((f) => !have.has(f.key)).map((f) => f.key));
      if (key !== this.activeLocationKey) return true; // superseded by another city

      const frames = want.flatMap((f) => {
        const grid = grids.get(f.key);
        return have.get(f.key) || (grid ? [{ key: f.key, time: f.time / 1000, grid }] : []);
      });
      // A gap would break the even spacing, so keep only the unbroken run up to the newest frame
      let start = frames.length - 1;
      while (start > 0 && frames[start].time - frames[start - 1].time === 900) start--;
      const run = frames.slice(Math.max(0, start));
      if (!run.length) throw new Error('no readable Met Office radar files');

      const x = clamp(Math.floor(this.cityU * GRID), 0, GRID - 1);
      const y = clamp(Math.floor(this.cityV * GRID), 0, GRID - 1);
      if (run.at(-1).grid[y * GRID + x] === 1) return false; // outside coverage
      this.setFrames(run, 15, 'metoffice');
      return true;
    } catch (err) {
      console.warn('Met Office radar unavailable:', err);
      return false;
    }
  }

  convertInWorker(keys) {
    const grids = new Map();
    if (!keys.length) return Promise.resolve(grids);
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./metoffice-worker.mjs', import.meta.url), { type: 'module' });
      let left = keys.length;
      const done = () => { clearTimeout(timer); worker.terminate(); resolve(grids); };
      const timer = setTimeout(done, 45000); // slow connection: use whatever has arrived
      worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(new Error(e.message || 'radar worker failed')); };
      worker.onmessage = ({ data }) => {
        if (data.grid) grids.set(data.key, data.grid);
        else console.warn('Met Office radar file skipped:', data.key, data.error);
        if (--left === 0) done();
      };
      worker.postMessage({
        keys, zoom: this.zoom, originX: this.originTileX, originY: this.originTileY, span: this.gridSpan, size: GRID,
      });
    });
  }

  async loadBasemap() {
    const key = this.activeLocationKey;
    const off = document.createElement('canvas');
    off.width = 768;
    off.height = 768;
    const ctx = off.getContext('2d');
    ctx.fillStyle = '#f2efe9';
    ctx.fillRect(0, 0, 768, 768);

    const n = Math.pow(2, this.zoom);
    const jobs = [];
    for (let dy = 0; dy < this.gridSpan; dy++) {
      for (let dx = 0; dx < this.gridSpan; dx++) {
        const tx = ((this.originTileX + dx) % n + n) % n;
        const ty = clamp(this.originTileY + dy, 0, n - 1);
        const url = `https://tile.openstreetmap.org/${this.zoom}/${tx}/${ty}.png`;
        jobs.push(
          this.loadImage(url)
            .then((img) => {
              ctx.drawImage(img, dx * 256, dy * 256, 256, 256);
            })
            .catch(() => {})
        );
      }
    }
    await Promise.all(jobs);
    if (key !== this.activeLocationKey) return;
    this.basemapCache = off;
    this.drawBasemap();
  }

  async loadRainViewerFrames() {
    const key = this.activeLocationKey;
    const loaded = [];
    try {
      const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
      if (!res.ok) throw new Error(`RainViewer ${res.status}`);
      const meta = await res.json();
      const host = meta.host || 'https://tilecache.rainviewer.com';
      // Take latest 5 past frames (40 mins of 10-min intervals = 45 tiles, safely under rate limit)
      const past = (meta.radar?.past || []).slice(-5);
      if (!past.length) return;
      if (this.source === 'rainviewer' && this.frames.at(-1)?.time === past.at(-1).time) {
        this.checkedAt = Date.now();
        return;
      }

      const n = Math.pow(2, this.zoom);
      const scratch = document.createElement('canvas');
      scratch.width = GRID;
      scratch.height = GRID;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });
      sctx.imageSmoothingEnabled = false;

      for (const frameMeta of past) {
        if (key !== this.activeLocationKey) return;
        sctx.clearRect(0, 0, GRID, GRID);
        const tileJobs = [];
        for (let dy = 0; dy < this.gridSpan; dy++) {
          for (let dx = 0; dx < this.gridSpan; dx++) {
            const tx = ((this.originTileX + dx) % n + n) % n;
            const ty = clamp(this.originTileY + dy, 0, n - 1);
            const url = `${host}${frameMeta.path}/${TILE}/${this.zoom}/${tx}/${ty}/2/0_1.png`;
            tileJobs.push(
              this.loadImage(url)
                .then((img) => sctx.drawImage(img, dx * TILE, dy * TILE, TILE, TILE))
                .catch(() => {})
            );
          }
        }
        await Promise.all(tileJobs);
        if (key !== this.activeLocationKey) return;

        const rgba = sctx.getImageData(0, 0, GRID, GRID).data;
        const grid = new Uint8Array(GRID * GRID);
        for (let i = 0; i < GRID * GRID; i++) {
          const o = i * 4;
          if (rgba[o + 3] < 14) continue;
          grid[i] = universalBlueToGrid(rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]);
        }

        loaded.push({
          time: frameMeta.time,
          grid,
        });
      }

      this.setFrames(loaded, 10, 'rainviewer');
    } catch (err) {
      console.warn('Radar load warning:', err);
    }
  }

  loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  /**
   * Sample the advected radar intensity (0..1) at any normalized (u, v) and timeline offsetMin.
   */
  sampleIntensityAt(u, v, offsetMin = this.offsetMin) {
    if (!this.frames.length) return 0;
    const count = this.frames.length;
    const { minPast, stepMin } = this;
    const clampedMin = clamp(offsetMin, minPast, 135); // +90 min beyond now, for a frame up to 45 min old

    const readGrid = (grid, su, sv) => {
      if (su < 0 || su > 1 || sv < 0 || sv > 1) return 0;
      const x = clamp(Math.round(su * (GRID - 1)), 0, GRID - 1);
      const y = clamp(Math.round(sv * (GRID - 1)), 0, GRID - 1);
      return grid[y * GRID + x] / 255;
    };

    if (clampedMin <= 0) {
      const fPos = (clampedMin - minPast) / stepMin;
      const idxA = clamp(Math.floor(fPos), 0, count - 1);
      const idxB = clamp(idxA + 1, 0, count - 1);
      const frac = fPos - idxA;
      const vA = readGrid(this.frames[idxA].grid, u - this.velocity.vx * frac, v - this.velocity.vy * frac);
      const vB = readGrid(this.frames[idxB].grid, u + this.velocity.vx * (1 - frac), v + this.velocity.vy * (1 - frac));
      return vA * (1 - frac) + vB * frac;
    } else {
      const steps = clampedMin / stepMin;
      const latest = this.frames[count - 1].grid;
      const vF = readGrid(latest, u - this.velocity.vx * steps, v - this.velocity.vy * steps);
      return vF * Math.exp(-clampedMin * 0.0045);
    }
  }

  computeAndEmitETA() {
    // 18 bars covering now to +90 min (every 5 minutes), allowing for the age of the newest frame
    const bars = [];
    const age = this.frameAge;
    for (let m = 0; m < 90; m += 5) {
      let val = this.sampleIntensityAt(this.pinU, this.pinV, m + age);
      // Blend with Open-Meteo minutely_15 when inspecting the main city pin
      if (!this.isCustomPin) {
        const at = Date.now() + m * 60000;
        const mm = this.forecastRain.find((slot) => slot.end > at)?.mm || 0;
        val = Math.max(val, rainRateToIntensity(mm * 4)); // mm in 15 min to mm/h
      }
      bars.push(Number(val.toFixed(3)));
    }

    const thresh = 0.14;
    const nowWet = bars[0] >= thresh;
    let summary = 'Dry for the next 90 min';
    if (nowWet) {
      const clearIdx = bars.findIndex((v) => v < thresh);
      if (clearIdx === -1) {
        const peak = Math.max(...bars);
        summary = peak > 0.55 ? 'Steady to heavy rain through next 90 min' : 'Light to moderate rain through next 90 min';
      } else {
        const mins = clearIdx * 5;
        summary = `Rain falling now · eases in ~${mins} min`;
      }
    } else {
      const startIdx = bars.findIndex((v) => v >= thresh);
      if (startIdx !== -1) {
        const mins = startIdx * 5;
        const peak = Math.max(...bars.slice(startIdx));
        const desc = peak > 0.55 ? 'Heavy rain' : peak > 0.3 ? 'Moderate rain' : 'Light rain';
        summary = `Dry for ~${mins} min · ${desc} approaching`;
      }
    }

    this.lastETA = { summary, bars };
    if (this.onMetaUpdate) {
      this.onMetaUpdate({
        summary,
        bars,
        offsetMin: this.offsetMin,
        isCustomPin: this.isCustomPin,
        pinLat: this.pinLat,
        pinLon: this.pinLon,
        hasFrames: this.frames.length > 0,
        source: this.source,
        minPast: this.minPast,
        frameTime: this.frames.at(-1)?.time,
      });
    }
  }

  setOffsetMin(min, syncSky = true) {
    this.offsetMin = clamp(min, this.minPast, 90);
    if (syncSky && this.onSkySync) {
      const intensity = this.sampleIntensityAt(this.pinU, this.pinV, this.offsetMin);
      this.onSkySync({
        intensity,
        offsetMin: this.offsetMin,
        isCustomPin: this.isCustomPin,
        lat: this.pinLat,
        lon: this.pinLon,
        frameTime: this.frames.at(-1)?.time,
      });
    }
    this.drawOverlay();
  }

  setPinFromClient(clientX, clientY) {
    const rect = this.overlayCanvas.getBoundingClientRect();
    const { u0, v0, us, vs } = this.view;
    const u = u0 + us * clamp((clientX - rect.left) / Math.max(1, rect.width), 0.02, 0.98);
    const v = v0 + vs * clamp((clientY - rect.top) / Math.max(1, rect.height), 0.02, 0.98);
    this.pinU = u;
    this.pinV = v;
    const ll = tileFloatToLatLon(this.originTileX + u * this.gridSpan, this.originTileY + v * this.gridSpan, this.zoom);
    this.pinLat = ll.lat;
    this.pinLon = ll.lon;
    this.isCustomPin = Math.abs(ll.lat - this.cityLat) > 0.04 || Math.abs(ll.lon - this.cityLon) > 0.04;
    this.computeAndEmitETA();
    this.setOffsetMin(this.offsetMin, true);
  }

  resetPin() {
    this.pinU = this.cityU;
    this.pinV = this.cityV;
    this.pinLat = this.cityLat;
    this.pinLon = this.cityLon;
    this.isCustomPin = false;
    this.computeAndEmitETA();
    this.setOffsetMin(0, true);
  }

  drawOverlay() {
    const ctx = this.overlayCtx;
    const w = this.cssW || 320;
    const h = this.cssH || 320;
    ctx.clearRect(0, 0, w, h);

    const { u0, v0, us, vs } = this.view;
    const px = ((this.pinU - u0) / us) * w;
    const py = ((this.pinV - v0) / vs) * h;

    // The app's pin: red for the city, blue once moved, with a white halo
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(px, py, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = this.isCustomPin ? '#007aff' : '#e63836';
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  render(dt) {
    if (this.playing && this.frames.length) {
      let next = this.offsetMin + dt * 16; // smooth ~9s loop
      if (next > 90) next = this.minPast;
      this.setOffsetMin(next, true);
    }

    const gl = this.gl;
    if (!gl || !this.prog || !this.frames.length) {
      if (this.loaded) this.drawOverlay();
      return;
    }

    const count = this.frames.length;
    const { minPast, stepMin } = this;
    const clampedMin = clamp(this.offsetMin, minPast, 90);

    let texA = this.frames[count - 1].tex;
    let texB = texA;
    let frac = 0;
    let futureSteps = 0;

    if (clampedMin <= 0) {
      const fPos = (clampedMin - minPast) / stepMin;
      const idxA = clamp(Math.floor(fPos), 0, count - 1);
      const idxB = clamp(idxA + 1, 0, count - 1);
      texA = this.frames[idxA].tex;
      texB = this.frames[idxB].tex;
      frac = fPos - idxA;
    } else {
      texA = this.frames[count - 1].tex;
      texB = texA;
      futureSteps = clampedMin / stepMin;
    }

    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texA);
    gl.uniform1i(this.uLoc.texA, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texB);
    gl.uniform1i(this.uLoc.texB, 1);

    gl.uniform2f(this.uLoc.resolution, this.glCanvas.width, this.glCanvas.height);
    gl.uniform2f(this.uLoc.velocity, this.velocity.vx, this.velocity.vy);
    gl.uniform1f(this.uLoc.frac, frac);
    gl.uniform1f(this.uLoc.futureSteps, futureSteps);
    gl.uniform1f(this.uLoc.decay, stepMin * 0.0045);
    gl.uniform4f(this.uLoc.uvRect, this.view.u0, this.view.v0, this.view.us, this.view.vs);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.drawOverlay();
  }
}
