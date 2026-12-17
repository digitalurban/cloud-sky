/**
 * High-craft GPU Rainfall Radar Engine:
 * - Live RainViewer past 2h mosaic (2026 hash-path API, zoom 6, 3x3 grid)
 * - Dark matte Carto basemap
 * - Phase-correlation optical-flow storm velocity estimation (blended with Open-Meteo wind)
 * - 60fps fluid optical-flow advection between 10-min frames + on-device +90 min nowcast
 * - Custom WebGL 2 radar shader (bicubic smoothing, atmospheric color ramp, iso-contours, wind flow shimmer)
 * - 90-minute minute-by-minute ETA / dry-window intelligence + clickable Virtual Observer Pin
 */

const RADAR_VERT = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}`;

const RADAR_FRAG = `#version 300 es
precision highp float;
uniform sampler2D texA;
uniform sampler2D texB;
uniform vec2 resolution;
uniform vec2 velocity;     // UV shift per 10 minutes
uniform float frac;        // 0..1 blend between A and B (past)
uniform float futureSteps; // > 0 when nowcasting forward from B (in 10-min units)
uniform float time;
uniform float dispersion;  // gentle spread during nowcast
out vec4 frag;

// Smooth 5-tap soft-bicubic sample to eliminate blocky zoom-6 radar pixels
float sampleSmooth(sampler2D tex, vec2 uv, float spread) {
  if (uv.x < 0.01 || uv.x > 0.99 || uv.y < 0.01 || uv.y > 0.99) return 0.0;
  vec2 px = vec2(1.0 / 256.0) * (1.25 + spread * 2.2);
  float c = texture(tex, uv).r;
  float n = texture(tex, uv + vec2(0.0, -px.y)).r;
  float s = texture(tex, uv + vec2(0.0,  px.y)).r;
  float e = texture(tex, uv + vec2( px.x, 0.0)).r;
  float w = texture(tex, uv + vec2(-px.x, 0.0)).r;
  return c * 0.44 + (n + s + e + w) * 0.14;
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Perceptually uniform atmospheric rainfall color ramp
vec3 radarPalette(float v) {
  vec3 c0 = vec3(0.24, 0.78, 0.98); // Light drizzle: ice cyan
  vec3 c1 = vec3(0.23, 0.51, 0.96); // Light-mod rain: sapphire
  vec3 c2 = vec3(0.45, 0.36, 0.96); // Moderate rain: indigo
  vec3 c3 = vec3(0.76, 0.32, 0.94); // Heavy rain: electric violet
  vec3 c4 = vec3(0.97, 0.45, 0.32); // Intense core: warm coral-amber
  vec3 c5 = vec3(1.00, 0.86, 0.42); // Extreme convective core: bright gold

  if (v < 0.25) return mix(c0, c1, v / 0.25);
  if (v < 0.50) return mix(c1, c2, (v - 0.25) / 0.25);
  if (v < 0.72) return mix(c2, c3, (v - 0.50) / 0.22);
  if (v < 0.88) return mix(c3, c4, (v - 0.72) / 0.16);
  return mix(c4, c5, clamp((v - 0.88) / 0.12, 0.0, 1.0));
}

void main() {
  // Flip Y so uv=(0,0) is top-left (matching map tiles)
  vec2 uv = vec2(gl_FragCoord.x / resolution.x, 1.0 - gl_FragCoord.y / resolution.y);

  float val = 0.0;
  if (futureSteps <= 0.001) {
    // Fluid optical-flow interpolation between past frame A and B
    vec2 uvA = uv - velocity * frac;
    vec2 uvB = uv + velocity * (1.0 - frac);
    float vA = sampleSmooth(texA, uvA, 0.0);
    float vB = sampleSmooth(texB, uvB, 0.0);
    val = mix(vA, vB, frac);
  } else {
    // On-device forward advection nowcast from latest live frame B
    vec2 uvF = uv - velocity * futureSteps;
    val = sampleSmooth(texB, uvF, dispersion);
    // Gentle convective attenuation at far nowcast horizons (+60..+90m)
    val *= exp(-futureSteps * 0.045);
  }

  // Soft threshold & edge feather
  float mask = smoothstep(0.055, 0.14, val);
  if (mask <= 0.002) {
    frag = vec4(0.0);
    return;
  }

  vec3 col = radarPalette(clamp(val, 0.0, 1.0));

  // Subtle animated wind-aligned micro-flow shimmer inside active rain cells
  vec2 dir = length(velocity) > 0.0005 ? normalize(velocity) : vec2(0.7, 0.3);
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 flowUV = vec2(dot(uv, dir) * 28.0 - time * 1.45, dot(uv, perp) * 44.0);
  float shimmer = valueNoise(flowUV) * 0.14 + valueNoise(flowUV * 2.1 + 3.7) * 0.08;
  col += col * shimmer * smoothstep(0.15, 0.7, val);

  // Crisp iso-intensity contour lines at moderate (0.35), heavy (0.60), extreme (0.82)
  float c1 = 1.0 - smoothstep(0.006, 0.022, abs(val - 0.35));
  float c2 = 1.0 - smoothstep(0.006, 0.022, abs(val - 0.60));
  float c3 = 1.0 - smoothstep(0.006, 0.022, abs(val - 0.82));
  float contour = max(c1 * 0.28, max(c2 * 0.42, c3 * 0.55));
  col = mix(col, vec3(0.95, 0.98, 1.0), contour);

  // Soft luminous boost on heavy cores
  float coreGlow = smoothstep(0.62, 0.95, val) * 0.25;
  col += vec3(0.28, 0.14, 0.36) * coreGlow;

  // Translucent glass-like alpha so dark basemap roads & labels stay crisp
  float alpha = mask * (0.42 + clamp(val, 0.0, 1.0) * 0.44);
  frag = vec4(col * alpha, alpha);
}
`;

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

/**
 * Convert a RainViewer Universal Blue RGBA pixel to a normalized rainfall reflectivity 0..1.
 */
function universalBlueToIntensity(r, g, b, a) {
  if (a < 14) return 0;
  const af = a / 255;
  // Warm colors (yellow/orange/red/pink) indicate heavy/intense precipitation
  if (r > 165 && b < 135) {
    return clamp(0.72 + ((r - 165) / 90) * 0.22 + (g < 140 ? 0.06 : 0), 0.72, 1.0);
  }
  // Violet / magenta heavy bands
  if (r > 110 && b > 140) {
    return clamp(0.56 + ((r - 110) / 145) * 0.18, 0.56, 0.74);
  }
  // Blues / cyans (drizzle -> moderate rain): deeper saturation & darker luminance = heavier
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const intensity = clamp((1.0 - lum * 0.78) * 0.62 * af + 0.12 * af, 0.08, 0.56);
  return intensity;
}

/**
 * Lightweight phase-correlation / block-matching storm velocity estimator between two 256x256 grids.
 */
function estimateStormVelocity(gridPrev, gridCurr) {
  const S = 64; // downsample 256 -> 64 (4x4 stride)
  const a = new Float32Array(S * S);
  const b = new Float32Array(S * S);
  let energyA = 0;
  let energyB = 0;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const vA = gridPrev[(y * 4) * 256 + (x * 4)] / 255;
      const vB = gridCurr[(y * 4) * 256 + (x * 4)] / 255;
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

  // Convert 64-grid shift to normalized UV velocity per 10-minute step
  return { vx: bestDx / S, vy: bestDy / S, confidence: clamp(bestScore / Math.sqrt(energyA * energyB), 0, 1) };
}

export class RainfallRadar {
  constructor({ mapCanvas, glCanvas, overlayCanvas, onSkySync, onMetaUpdate }) {
    this.mapCanvas = mapCanvas;
    this.mapCtx = mapCanvas.getContext('2d');
    this.glCanvas = glCanvas;
    this.overlayCanvas = overlayCanvas;
    this.overlayCtx = overlayCanvas.getContext('2d');
    this.onSkySync = onSkySync;
    this.onMetaUpdate = onMetaUpdate;

    this.zoom = 6;
    this.gridSpan = 3; // 3x3 tiles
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

    this.frames = []; // [{ time, grid: Uint8Array(256*256), tex: WebGLTexture }]
    this.velocity = { vx: 0.012, vy: 0.004 }; // UV per 10-min
    this.minutely15 = null;

    // Timeline offset in minutes relative to NOW: [-50 .. +90]
    this.offsetMin = 0;
    this.playing = false;
    this.animTime = 0;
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
      time: gl.getUniformLocation(prog, 'time'),
      dispersion: gl.getUniformLocation(prog, 'dispersion'),
    };
  }

  createRadarTexture(grid) {
    const gl = this.gl;
    if (!gl) return null;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, grid);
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

    if (this.basemapCache) {
      this.mapCtx.drawImage(this.basemapCache, 0, 0, this.mapCanvas.width, this.mapCanvas.height);
    }
    this.drawOverlay();
  }

  async loadForLocation(lat, lon, forecastData) {
    this.minutely15 = forecastData?.minutely_15 || null;
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    if (key === this.activeLocationKey && this.loaded) {
      this.computeAndEmitETA();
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
    this.velocity = fallbackVel;

    // Load dark matte basemap & RainViewer frames in parallel
    await Promise.all([
      this.loadBasemap(),
      this.loadRainViewerFrames(fallbackVel),
    ]);

    this.loading = false;
    this.loaded = true;
    this.computeAndEmitETA();
    this.drawOverlay();
  }

  async loadBasemap() {
    const off = document.createElement('canvas');
    off.width = 768;
    off.height = 768;
    const ctx = off.getContext('2d');
    ctx.fillStyle = '#0c121e';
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
              ctx.save();
              ctx.filter = 'invert(100%) hue-rotate(192deg) brightness(0.68) contrast(1.14) saturate(0.55)';
              ctx.drawImage(img, dx * 256, dy * 256, 256, 256);
              ctx.restore();
            })
            .catch(() => {})
        );
      }
    }
    await Promise.all(jobs);
    this.basemapCache = off;
    if (this.mapCanvas.width > 0) {
      this.mapCtx.drawImage(off, 0, 0, this.mapCanvas.width, this.mapCanvas.height);
    }
  }

  async loadRainViewerFrames(fallbackVel) {
    // Release old GL textures
    if (this.gl) {
      this.frames.forEach((f) => f.tex && this.gl.deleteTexture(f.tex));
    }
    this.frames = [];

    try {
      const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
      if (!res.ok) throw new Error(`RainViewer ${res.status}`);
      const meta = await res.json();
      const host = meta.host || 'https://tilecache.rainviewer.com';
      // Take latest 5 past frames (40 mins of 10-min intervals = 45 tiles, safely under rate limit)
      const past = (meta.radar?.past || []).slice(-5);
      if (!past.length) return;

      const n = Math.pow(2, this.zoom);
      const scratch = document.createElement('canvas');
      scratch.width = 256;
      scratch.height = 256;
      const sctx = scratch.getContext('2d', { willReadFrequently: true });

      for (const frameMeta of past) {
        sctx.clearRect(0, 0, 256, 256);
        const cellW = 256 / this.gridSpan;
        const tileJobs = [];
        for (let dy = 0; dy < this.gridSpan; dy++) {
          for (let dx = 0; dx < this.gridSpan; dx++) {
            const tx = ((this.originTileX + dx) % n + n) % n;
            const ty = clamp(this.originTileY + dy, 0, n - 1);
            const url = `${host}${frameMeta.path}/256/${this.zoom}/${tx}/${ty}/2/1_1.png`;
            tileJobs.push(
              this.loadImage(url)
                .then((img) => sctx.drawImage(img, dx * cellW, dy * cellW, cellW, cellW))
                .catch(() => {})
            );
          }
        }
        await Promise.all(tileJobs);

        const rgba = sctx.getImageData(0, 0, 256, 256).data;
        const grid = new Uint8Array(256 * 256);
        for (let i = 0; i < 256 * 256; i++) {
          const o = i * 4;
          const v = universalBlueToIntensity(rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]);
          grid[i] = Math.round(v * 255);
        }

        this.frames.push({
          time: frameMeta.time,
          grid,
          tex: this.createRadarTexture(grid),
        });
      }

      // Estimate real storm motion vector from the last 2-3 radar frames
      if (this.frames.length >= 2) {
        const last = this.frames[this.frames.length - 1].grid;
        const prev = this.frames[this.frames.length - 2].grid;
        const est = estimateStormVelocity(prev, last);
        if (est && est.confidence > 0.35) {
          const w = clamp(est.confidence, 0.35, 0.85);
          this.velocity = {
            vx: est.vx * w + fallbackVel.vx * (1 - w),
            vy: est.vy * w + fallbackVel.vy * (1 - w),
          };
        }
      }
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
    const minPast = -(count - 1) * 10;
    const clampedMin = clamp(offsetMin, minPast, 90);

    const readGrid = (grid, su, sv) => {
      if (su < 0 || su > 1 || sv < 0 || sv > 1) return 0;
      const x = clamp(Math.round(su * 255), 0, 255);
      const y = clamp(Math.round(sv * 255), 0, 255);
      return grid[y * 256 + x] / 255;
    };

    if (clampedMin <= 0) {
      const fPos = (clampedMin - minPast) / 10;
      const idxA = clamp(Math.floor(fPos), 0, count - 1);
      const idxB = clamp(idxA + 1, 0, count - 1);
      const frac = fPos - idxA;
      const vA = readGrid(this.frames[idxA].grid, u - this.velocity.vx * frac, v - this.velocity.vy * frac);
      const vB = readGrid(this.frames[idxB].grid, u + this.velocity.vx * (1 - frac), v + this.velocity.vy * (1 - frac));
      return vA * (1 - frac) + vB * frac;
    } else {
      const steps = clampedMin / 10;
      const latest = this.frames[count - 1].grid;
      const vF = readGrid(latest, u - this.velocity.vx * steps, v - this.velocity.vy * steps);
      return vF * Math.exp(-steps * 0.045);
    }
  }

  computeAndEmitETA() {
    // 18 bars covering 0..+90 min (every 5 minutes)
    const bars = [];
    for (let m = 0; m < 90; m += 5) {
      let val = this.sampleIntensityAt(this.pinU, this.pinV, m);
      // Blend with Open-Meteo minutely_15 when inspecting the main city pin
      if (!this.isCustomPin && this.minutely15?.precipitation?.length) {
        const idx15 = Math.min(this.minutely15.precipitation.length - 1, Math.floor(m / 15));
        const mm = this.minutely15.precipitation[idx15] || 0;
        const omVal = clamp(mm / 2.2, 0, 1);
        val = Math.max(val, omVal * 0.85);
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
      });
    }
  }

  setOffsetMin(min, syncSky = true) {
    const minPast = this.frames.length ? -(this.frames.length - 1) * 10 : -40;
    this.offsetMin = clamp(min, minPast, 90);
    if (syncSky && this.onSkySync) {
      const intensity = this.sampleIntensityAt(this.pinU, this.pinV, this.offsetMin);
      this.onSkySync({
        intensity,
        offsetMin: this.offsetMin,
        isCustomPin: this.isCustomPin,
        lat: this.pinLat,
        lon: this.pinLon,
      });
    }
    this.drawOverlay();
  }

  setPinFromClient(clientX, clientY) {
    const rect = this.overlayCanvas.getBoundingClientRect();
    const u = clamp((clientX - rect.left) / Math.max(1, rect.width), 0.04, 0.96);
    const v = clamp((clientY - rect.top) / Math.max(1, rect.height), 0.04, 0.96);
    this.pinU = u;
    this.pinV = v;
    const ll = tileFloatToLatLon(this.originTileX + u * this.gridSpan, this.originTileY + v * this.gridSpan, this.zoom);
    this.pinLat = ll.lat;
    this.pinLon = ll.lon;
    this.isCustomPin = Math.hypot(u - this.cityU, v - this.cityV) > 0.03;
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

    const cx = this.cityU * w;
    const cy = this.cityV * h;
    const px = this.pinU * w;
    const py = this.pinV * h;

    // 1. 15 / 30 / 45-min arrival distance rings around active observer pin
    const speedPx = Math.hypot(this.velocity.vx * w, this.velocity.vy * h);
    const ringBase = clamp(speedPx * 1.5, 22, 54);
    ctx.save();
    ctx.strokeStyle = 'rgba(180, 220, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    [1, 2, 3].forEach((mult) => {
      const r = ringBase * mult;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.setLineDash([]);

    // 2. Subtle storm-track vector arrow showing storm movement direction
    const vxPx = this.velocity.vx * w * 2.4;
    const vyPx = this.velocity.vy * h * 2.4;
    const vLen = Math.hypot(vxPx, vyPx);
    if (vLen > 8) {
      const scale = Math.min(44, vLen) / vLen;
      const ex = px + vxPx * scale;
      const ey = py + vyPx * scale;
      ctx.strokeStyle = 'rgba(124, 196, 255, 0.65)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      const ang = Math.atan2(ey - py, ex - px);
      ctx.fillStyle = 'rgba(124, 196, 255, 0.85)';
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - 7 * Math.cos(ang - 0.45), ey - 7 * Math.sin(ang - 0.45));
      ctx.lineTo(ex - 7 * Math.cos(ang + 0.45), ey - 7 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
    }

    // 3. City anchor dot (if user dropped a custom pin elsewhere)
    if (this.isCustomPin) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Pulsing active observer pin
    const pulse = 0.5 + 0.5 * Math.sin(this.animTime * 3.2);
    ctx.strokeStyle = this.isCustomPin
      ? `rgba(255, 190, 115, ${0.35 + pulse * 0.45})`
      : `rgba(124, 196, 255, ${0.35 + pulse * 0.45})`;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(px, py, 7 + pulse * 5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = this.isCustomPin ? '#ffbe73' : '#7cc4ff';
    ctx.beginPath();
    ctx.arc(px, py, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  render(dt) {
    this.animTime += dt;
    if (this.playing && this.frames.length) {
      const minPast = -(this.frames.length - 1) * 10;
      let next = this.offsetMin + dt * 16; // smooth ~8s loop from -40m to +90m
      if (next > 90) next = minPast;
      this.setOffsetMin(next, true);
    }

    const gl = this.gl;
    if (!gl || !this.prog || !this.frames.length) {
      if (this.loaded) this.drawOverlay();
      return;
    }

    const count = this.frames.length;
    const minPast = -(count - 1) * 10;
    const clampedMin = clamp(this.offsetMin, minPast, 90);

    let texA = this.frames[count - 1].tex;
    let texB = texA;
    let frac = 0;
    let futureSteps = 0;
    let dispersion = 0;

    if (clampedMin <= 0) {
      const fPos = (clampedMin - minPast) / 10;
      const idxA = clamp(Math.floor(fPos), 0, count - 1);
      const idxB = clamp(idxA + 1, 0, count - 1);
      texA = this.frames[idxA].tex;
      texB = this.frames[idxB].tex;
      frac = fPos - idxA;
    } else {
      texA = this.frames[count - 1].tex;
      texB = texA;
      futureSteps = clampedMin / 10;
      dispersion = clamp(futureSteps / 9.0, 0, 1);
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
    gl.uniform1f(this.uLoc.time, this.animTime);
    gl.uniform1f(this.uLoc.dispersion, dispersion);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.drawOverlay();
  }
}
