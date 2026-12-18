import {
  createCloudRenderer,
  scene,
  orbit,
  clouds,
} from './engine/index.mjs';
import {
  PRESET_CITIES,
  describeWmo,
  windCompass,
  searchLocations,
  fetchForecast,
  weatherToCloudScene,
} from './weather.mjs';
import { WeatherFX } from './weather-fx.mjs';
import { RainfallRadar, radarColorCss } from './radar.mjs';
import { celestialState, parseOpenMeteoDate } from './astronomy.mjs';

const $ = (id) => document.getElementById(id);

const els = {
  canvas: $('sky-canvas'),
  fxCanvas: $('fx-canvas'),
  statusBanner: $('status-banner'),
  statusText: $('status-text'),
  hud: $('hud'),
  citySearch: $('city-search'),
  locateBtn: $('locate-btn'),
  searchResults: $('search-results'),
  unitBtn: $('unit-btn'),
  radarBtn: $('radar-btn'),
  playBtn: $('play-btn'),
  zenBtn: $('zen-btn'),
  zenRestoreBtn: $('zen-restore-btn'),
  radarPanel: $('radar-panel'),
  radarTitle: $('radar-title'),
  radarTimePill: $('radar-time-pill'),
  radarTickStart: $('radar-tick-start'),
  radarTiltBtn: $('radar-tilt-btn'),
  radarResetPinBtn: $('radar-reset-pin-btn'),
  radarCloseBtn: $('radar-close-btn'),
  radarEtaText: $('radar-eta-text'),
  radarStage: $('radar-stage'),
  radarMap: $('radar-map'),
  radarGl: $('radar-gl'),
  radarOverlay: $('radar-overlay'),
  radarSat: $('radar-sat'),
  radarThemeBtn: $('radar-theme-btn'),
  radarSatBtn: $('radar-sat-btn'),
  radarSparkbar: $('radar-sparkbar'),
  radarPlayBtn: $('radar-play-btn'),
  radarSlider: $('radar-slider'),
  locationName: $('location-name'),
  locationMeta: $('location-meta'),
  modeBadge: $('mode-badge'),
  tempMain: $('temp-main'),
  conditionMain: $('condition-main'),
  conditionSub: $('condition-sub'),
  skyReasonText: $('sky-reason-text'),
  skyCloudPct: $('sky-cloud-pct'),
  metricWind: $('metric-wind'),
  metricWindSub: $('metric-wind-sub'),
  metricHumidity: $('metric-humidity'),
  metricPressure: $('metric-pressure'),
  metricPrecip: $('metric-precip'),
  metricSun: $('metric-sun'),
  tabHourly: $('tab-hourly'),
  tabDaily: $('tab-daily'),
  hourlyStrip: $('hourly-strip'),
  dailyStrip: $('daily-strip'),
};

const appState = {
  unit: 'uk', // same default and choices as the app: uk (°C, mph), metric (°C, km/h), imperial (°F, mph)
  location: PRESET_CITIES[0],
  forecast: null,
  selection: { mode: 'live', index: -1 }, // Always starts on live current conditions
  cloudState: scene({ cloud: 'cumulus', lighting: 'gold', seed: 18 }),
  playing: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  time: 0,
  camOffset: { yaw: 0, pitch: 0, zoom: 1 },
  dragging: false,
  needsStaticRender: true,
};

let renderer = null;
let weatherFx = null;
let radar = null;
let searchDebounce = null;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function formatTemp(c) {
  if (c === null || c === undefined || Number.isNaN(c)) return '--°';
  const val = appState.unit === 'imperial' ? (c * 9) / 5 + 32 : c;
  return `${Math.round(val)}°`;
}

function formatSpeed(kmh) {
  if (kmh === null || kmh === undefined || Number.isNaN(kmh)) return '--';
  if (appState.unit !== 'metric') {
    return `${Math.round(kmh * 0.621371)} mph`;
  }
  return `${Math.round(kmh)} km/h`;
}

function formatHourLabel(iso) {
  if (!iso) return '--:--';
  const timePart = iso.split('T')[1] || '00:00';
  return timePart.slice(0, 5);
}

function formatDayLabel(dateIso, idx) {
  if (idx === 0) return 'Today';
  if (idx === 1) return 'Tomorrow';
  const d = new Date(`${dateIso}T12:00:00`);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatFullLocalTime(iso, tzAbbrev) {
  if (!iso) return '';
  const [datePart, timePart] = iso.split('T');
  const d = new Date(`${datePart}T12:00:00`);
  const dayStr = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return `${dayStr} · ${(timePart || '').slice(0, 5)} ${tzAbbrev || ''}`.trim();
}

function setStatus(message, visible = true) {
  els.statusText.textContent = message;
  els.statusBanner.classList.toggle('hidden', !visible);
}

function getVisibleHudColliders() {
  if (els.hud.classList.contains('zen-hidden')) return [];
  const rects = [];
  document.querySelectorAll('.hud-panel').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width > 40 && r.height > 20) {
      rects.push(r);
    }
  });
  return rects;
}

// Ground-observer framing for every cloud family (lower vantage looking up, with smooth climb into the cloud base)
const GROUND_VIEWS = {
  cumulus:       { focus: [0.1, 1.35, 0],  distance: 9.8,  pitch: 0.20, fov: 49, climb: 1.55 },
  cumulonimbus:  { focus: [-0.3, 3.6, 0],  distance: 20.0, pitch: 0.19, fov: 47, climb: 2.4 },
  cirrus:        { focus: [0, 2.4, 0],     distance: 12.8, pitch: 0.27, fov: 50, climb: 1.4 },
  lenticular:    { focus: [0, 1.65, 0],    distance: 11.6, pitch: 0.20, fov: 45, climb: 1.35 },
  mammatus:      { focus: [0, 1.9, -1.5],  distance: 7.4,  pitch: 0.40, fov: 60, climb: 1.4 },
  stratocumulus: { focus: [0, 0.35, 0],    distance: 9.2,  pitch: 0.22, fov: 56, climb: 1.15 },
  supercell:     { focus: [0, 2.7, 0],     distance: 17.2, pitch: 0.18, fov: 48, climb: 2.0 },
  sea:           { focus: [0, 0.45, 0],    distance: 9.6,  pitch: 0.20, fov: 56, climb: 1.15 },
};

function buildCamera(aspect) {
  const key = appState.cloudState.cloud;
  const view = GROUND_VIEWS[key] || GROUND_VIEWS.cumulus;
  const baseDist = view.distance * Math.pow(Math.max(1, 1.53 / aspect), 0.55);

  // Smooth meditative vertical glide: rises up into the misty cloud base, then descends back down
  const cycle = appState.playing && !appState.dragging
    ? Math.pow(0.5 - 0.5 * Math.cos(appState.time * 0.24), 1.35)
    : 0;
  const driftYaw = appState.playing && !appState.dragging ? Math.sin(appState.time * 0.085) * 0.14 : 0;

  const yaw = appState.camOffset.yaw + driftYaw;
  const pitch = clamp(view.pitch + appState.camOffset.pitch + cycle * 0.09, -0.35, 0.88);
  const distance = clamp(baseDist * appState.camOffset.zoom * (1 - cycle * 0.18), baseDist * 0.48, baseDist * 1.75);
  const target = [view.focus[0], view.focus[1] + cycle * view.climb, view.focus[2]];
  return orbit(target, distance, yaw, pitch, view.fov);
}

function resizeCanvases() {
  const w = Math.max(1, innerWidth);
  const h = Math.max(1, innerHeight);
  const scale = Math.min(devicePixelRatio || 1, Math.sqrt(1.05e6 / (w * h)));
  els.canvas.width = Math.max(1, Math.round(w * scale));
  els.canvas.height = Math.max(1, Math.round(h * scale));
  if (weatherFx) weatherFx.resize();
  if (radar && !els.radarPanel.hidden) radar.resize();
  appState.needsStaticRender = true;
}

function renderCloudFrame(forceStill = false) {
  if (!renderer) return;
  const aspect = els.canvas.width / Math.max(1, els.canvas.height);
  const cam = buildCamera(aspect);
  const quality = forceStill || !appState.playing ? 2 : appState.dragging ? 0 : 1;
  const accumulate = !appState.dragging && !forceStill;
  renderer.draw(appState.cloudState, cam, appState.time, {
    quality,
    accumulate,
    history: 0.84,
  });
  if (weatherFx) {
    weatherFx.setCloudContext(clouds[appState.cloudState.cloud] || clouds.cumulus, cam);
  }
}

function findCurrentHourIndex(data) {
  const currentIso = data.current?.time;
  const times = data.hourly?.time || [];
  if (!currentIso || !times.length) return 0;
  const targetPrefix = currentIso.slice(0, 13);
  const idx = times.findIndex((t) => t.startsWith(targetPrefix));
  return idx >= 0 ? idx : 0;
}

function getSelectedSnapshot() {
  const snap = buildSnapshot();
  if (!snap) return null;
  const { latitude, longitude } = appState.location;
  const when = parseOpenMeteoDate(snap.timeIso, appState.forecast.utc_offset_seconds);
  snap.celestial = celestialState(when, latitude, longitude);
  return snap;
}

function buildSnapshot() {
  const data = appState.forecast;
  if (!data) return null;

  const currentIdx = findCurrentHourIndex(data);
  const daily = data.daily;
  const hourly = data.hourly;
  const cur = data.current;

  if (appState.selection.mode === 'hourly') {
    const i = appState.selection.index;
    const timeIso = hourly.time[i];
    const dateStr = timeIso.split('T')[0];
    const dayIdx = Math.max(0, daily.time.indexOf(dateStr));
    return {
      mode: 'hourly',
      badge: `Preview · ${formatHourLabel(timeIso)}`,
      timeIso,
      temp: hourly.temperature_2m[i],
      feelsLike: null,
      weatherCode: hourly.weather_code[i],
      cloudCover: hourly.cloud_cover[i],
      cloudLow: hourly.cloud_cover_low?.[i] ?? null,
      cloudHigh: hourly.cloud_cover_high?.[i] ?? null,
      windSpeed: hourly.wind_speed_10m[i],
      windDir: hourly.wind_direction_10m[i],
      windGusts: hourly.wind_gusts_10m?.[i] ?? hourly.wind_speed_10m[i],
      humidity: hourly.relative_humidity_2m?.[i] ?? cur.relative_humidity_2m,
      pressure: cur.pressure_msl,
      precipitation: hourly.precipitation[i],
      precipProb: hourly.precipitation_probability?.[i] ?? null,
      isDay: hourly.is_day[i],
      sunriseIso: daily.sunrise[dayIdx],
      sunsetIso: daily.sunset[dayIdx],
      high: daily.temperature_2m_max[dayIdx],
      low: daily.temperature_2m_min[dayIdx],
      seedKey: `${appState.location.name}-${dateStr}`,
    };
  }

  if (appState.selection.mode === 'daily') {
    const dIdx = appState.selection.index;
    const dateStr = daily.time[dIdx];
    const middayIso = `${dateStr}T13:00`;
    const hIdx = hourly.time.indexOf(middayIso);
    const hasH = hIdx >= 0;
    return {
      mode: 'daily',
      badge: `Preview · ${formatDayLabel(dateStr, dIdx)}`,
      timeIso: middayIso,
      temp: daily.temperature_2m_max[dIdx],
      feelsLike: null,
      weatherCode: daily.weather_code[dIdx],
      cloudCover: hasH ? hourly.cloud_cover[hIdx] : 55,
      cloudLow: hasH ? hourly.cloud_cover_low?.[hIdx] ?? null : null,
      cloudHigh: hasH ? hourly.cloud_cover_high?.[hIdx] ?? null : null,
      windSpeed: daily.wind_speed_10m_max[dIdx],
      windDir: hasH ? hourly.wind_direction_10m[hIdx] : cur.wind_direction_10m,
      windGusts: daily.wind_speed_10m_max[dIdx] * 1.25,
      humidity: hasH ? hourly.relative_humidity_2m[hIdx] : cur.relative_humidity_2m,
      pressure: cur.pressure_msl,
      precipitation: daily.precipitation_sum[dIdx],
      precipProb: daily.precipitation_probability_max[dIdx],
      isDay: 1,
      sunriseIso: daily.sunrise[dIdx],
      sunsetIso: daily.sunset[dIdx],
      high: daily.temperature_2m_max[dIdx],
      low: daily.temperature_2m_min[dIdx],
      seedKey: `${appState.location.name}-${dateStr}-${dIdx}`,
    };
  }

  return {
    mode: 'live',
    badge: 'Live Now',
    timeIso: cur.time,
    temp: cur.temperature_2m,
    feelsLike: cur.apparent_temperature,
    weatherCode: cur.weather_code,
    cloudCover: cur.cloud_cover,
    cloudLow: hourly.cloud_cover_low?.[currentIdx] ?? null,
    cloudHigh: hourly.cloud_cover_high?.[currentIdx] ?? null,
    windSpeed: cur.wind_speed_10m,
    windDir: cur.wind_direction_10m,
    windGusts: cur.wind_gusts_10m,
    humidity: cur.relative_humidity_2m,
    pressure: cur.pressure_msl,
    precipitation: cur.precipitation,
    precipProb: hourly.precipitation_probability?.[currentIdx] ?? null,
    isDay: cur.is_day,
    sunriseIso: daily.sunrise[0],
    sunsetIso: daily.sunset[0],
    high: daily.temperature_2m_max[0],
    low: daily.temperature_2m_min[0],
    seedKey: `${appState.location.name}-${cur.time.slice(0, 10)}`,
  };
}

function applySnapshotToUIAndSky() {
  const snap = getSelectedSnapshot();
  if (!snap) return;

  const wmo = describeWmo(snap.weatherCode, snap.isDay);
  const loc = appState.location;
  const subParts = [loc.admin1, loc.country].filter(Boolean);
  const tz = appState.forecast?.timezone_abbreviation || '';

  els.locationName.textContent = loc.name;
  els.locationMeta.textContent = `${subParts.join(', ')}${subParts.length ? ' · ' : ''}${formatFullLocalTime(snap.timeIso, tz)}`;

  els.modeBadge.textContent = snap.mode === 'live' ? 'Live Now' : `${snap.badge} ↺`;
  els.modeBadge.classList.toggle('preview', snap.mode !== 'live');

  els.tempMain.textContent = formatTemp(snap.temp);
  els.conditionMain.textContent = `${wmo.icon} ${wmo.label}`;
  els.conditionSub.textContent =
    snap.feelsLike !== null
      ? `Feels ${formatTemp(snap.feelsLike)} · H ${formatTemp(snap.high)}  L ${formatTemp(snap.low)}`
      : `High ${formatTemp(snap.high)} · Low ${formatTemp(snap.low)}`;

  els.metricWind.textContent = formatSpeed(snap.windSpeed);
  els.metricWindSub.textContent = `${windCompass(snap.windDir)} · Gusts ${formatSpeed(snap.windGusts)}`;
  els.metricHumidity.textContent = `${Math.round(snap.humidity ?? 0)}%`;
  els.metricPressure.textContent = `${Math.round(snap.pressure ?? 1013)} hPa`;
  els.metricPrecip.textContent = `${Number(snap.precipitation ?? 0).toFixed(1)} mm`;
  els.metricSun.textContent =
    snap.precipProb !== null
      ? `${snap.precipProb}% chance`
      : `☀ ${formatHourLabel(snap.sunriseIso)}–${formatHourLabel(snap.sunsetIso)}`;

  const mapped = weatherToCloudScene(snap);
  els.skyReasonText.textContent = mapped.reason;
  els.skyCloudPct.textContent = `${Math.round(snap.cloudCover)}% cover`;

  appState.cloudState = scene(mapped.state);
  appState.needsStaticRender = true;

  // Update live precipitation & HUD splash FX
  if (weatherFx) {
    weatherFx.refreshColliders();
    weatherFx.setConditions(snap);
    const isRain = ['drizzle', 'rain', 'heavy_rain', 'storm', 'hail'].includes(weatherFx.mode);
    const isHeavy = ['heavy_rain', 'storm', 'hail'].includes(weatherFx.mode);
    document.body.classList.toggle('is-raining', isRain);
    document.body.classList.toggle('is-heavy-rain', isHeavy);
  }

  highlightActiveForecastCard();
}

function renderForecastStrips() {
  const data = appState.forecast;
  if (!data) return;

  const startIdx = findCurrentHourIndex(data);
  const hourly = data.hourly;
  const hourlyCards = [];

  for (let offset = 0; offset < 24; offset++) {
    const i = startIdx + offset;
    if (i >= hourly.time.length) break;
    const isNow = offset === 0;
    const wmo = describeWmo(hourly.weather_code[i], hourly.is_day[i]);
    const prob = hourly.precipitation_probability?.[i] ?? 0;
    const cc = Math.round(hourly.cloud_cover[i] ?? 0);
    hourlyCards.push(`
      <button class="forecast-card" type="button" data-mode="${isNow ? 'live' : 'hourly'}" data-index="${i}">
        <span class="fc-time">${isNow ? 'Now' : formatHourLabel(hourly.time[i])}</span>
        <span class="fc-icon" aria-hidden="true">${wmo.icon}</span>
        <span class="fc-temp">${formatTemp(hourly.temperature_2m[i])}</span>
        <span class="fc-meta">${prob > 15 ? `💧 ${prob}%` : `☁ ${cc}%`}</span>
      </button>
    `);
  }
  els.hourlyStrip.innerHTML = hourlyCards.join('');

  const daily = data.daily;
  const dailyCards = daily.time.map((dateStr, idx) => {
    const wmo = describeWmo(daily.weather_code[idx], 1);
    const prob = daily.precipitation_probability_max[idx] ?? 0;
    return `
      <button class="forecast-card daily-card" type="button" data-mode="daily" data-index="${idx}">
        <div class="daily-card-top">
          <span class="fc-time">${formatDayLabel(dateStr, idx)}</span>
          <span class="fc-icon" aria-hidden="true">${wmo.icon}</span>
        </div>
        <div class="daily-temps">${formatTemp(daily.temperature_2m_max[idx])}<span>${formatTemp(daily.temperature_2m_min[idx])}</span></div>
        <div class="daily-label">${wmo.label}</div>
        <span class="fc-meta">💧 ${prob}% · 💨 ${formatSpeed(daily.wind_speed_10m_max[idx])}</span>
      </button>
    `;
  });
  els.dailyStrip.innerHTML = dailyCards.join('');

  highlightActiveForecastCard();
}

function highlightActiveForecastCard() {
  const { mode, index } = appState.selection;
  document.querySelectorAll('.forecast-card').forEach((card) => {
    const cMode = card.dataset.mode;
    const cIdx = Number(card.dataset.index);
    const active =
      (mode === 'live' && cMode === 'live') ||
      (mode === 'hourly' && cMode === 'hourly' && cIdx === index) ||
      (mode === 'daily' && cMode === 'daily' && cIdx === index);
    card.classList.toggle('active', active);
  });
}

async function loadLocation(loc) {
  appState.location = loc;
  appState.selection = { mode: 'live', index: -1 };
  els.locationMeta.textContent = 'Fetching Met Office UKV conditions…';

  try {
    const data = await fetchForecast(loc.latitude, loc.longitude);
    appState.forecast = data;
    renderForecastStrips();
    applySnapshotToUIAndSky();
    if (radar && !els.radarPanel.hidden) {
      radar.loadForLocation(loc.latitude, loc.longitude, data);
    }
  } catch (err) {
    els.locationMeta.textContent = `Weather error: ${err.message}`;
  }
}

function renderSearchDropdown(items, sectionLabel) {
  if (!items.length) {
    els.searchResults.innerHTML = `<div class="search-section-label">No matching locations found</div>`;
    els.searchResults.hidden = false;
    return;
  }
  els.searchResults.innerHTML =
    `<div class="search-section-label">${sectionLabel}</div>` +
    items
      .map(
        (loc, i) => `
        <button class="search-item" type="button" data-result-idx="${i}">
          <span>${loc.name}</span>
          <span class="search-item-sub">${[loc.admin1, loc.country].filter(Boolean).join(', ')}</span>
        </button>`
      )
      .join('');
  els.searchResults._items = items;
  els.searchResults.hidden = false;
}

function setupEvents() {
  const onStripClick = (e) => {
    const btn = e.target.closest('.forecast-card');
    if (!btn) return;
    const mode = btn.dataset.mode;
    const index = Number(btn.dataset.index);
    appState.selection = mode === 'live' ? { mode: 'live', index: -1 } : { mode, index };
    applySnapshotToUIAndSky();
  };
  els.hourlyStrip.addEventListener('click', onStripClick);
  els.dailyStrip.addEventListener('click', onStripClick);

  els.modeBadge.addEventListener('click', () => {
    if (appState.selection.mode !== 'live') {
      appState.selection = { mode: 'live', index: -1 };
      applySnapshotToUIAndSky();
    }
  });

  els.tabHourly.addEventListener('click', () => {
    els.tabHourly.classList.add('active');
    els.tabDaily.classList.remove('active');
    els.tabHourly.setAttribute('aria-selected', 'true');
    els.tabDaily.setAttribute('aria-selected', 'false');
    els.hourlyStrip.hidden = false;
    els.dailyStrip.hidden = true;
    if (weatherFx) weatherFx.refreshColliders();
  });

  els.tabDaily.addEventListener('click', () => {
    els.tabDaily.classList.add('active');
    els.tabHourly.classList.remove('active');
    els.tabDaily.setAttribute('aria-selected', 'true');
    els.tabHourly.setAttribute('aria-selected', 'false');
    els.dailyStrip.hidden = false;
    els.hourlyStrip.hidden = true;
    if (weatherFx) weatherFx.refreshColliders();
  });

  els.unitBtn.addEventListener('click', () => {
    const order = ['uk', 'metric', 'imperial'];
    appState.unit = order[(order.indexOf(appState.unit) + 1) % order.length];
    els.unitBtn.textContent = { uk: '°C · mph', metric: '°C · km/h', imperial: '°F · mph' }[appState.unit];
    renderForecastStrips();
    applySnapshotToUIAndSky();
  });

  const updatePlayBtn = () => {
    els.playBtn.textContent = appState.playing ? 'Pause' : 'Play';
    els.playBtn.classList.toggle('active', !appState.playing);
  };
  updatePlayBtn();
  els.playBtn.addEventListener('click', () => {
    appState.playing = !appState.playing;
    updatePlayBtn();
    appState.needsStaticRender = true;
  });

  els.zenBtn.addEventListener('click', () => {
    els.hud.classList.add('zen-hidden');
    if (weatherFx) weatherFx.refreshColliders();
  });
  els.zenRestoreBtn.addEventListener('click', () => {
    els.hud.classList.remove('zen-hidden');
    if (weatherFx) weatherFx.refreshColliders();
  });

  // Rainfall Radar controls & live 3D sky sync
  const toggleRadar = (open) => {
    const willOpen = open ?? els.radarPanel.hidden;
    els.radarPanel.hidden = !willOpen;
    els.radarBtn.classList.toggle('active', willOpen);
    if (willOpen && radar) {
      requestAnimationFrame(() => {
        radar.resize();
        radar.loadForLocation(appState.location.latitude, appState.location.longitude, appState.forecast);
      });
    } else if (radar) {
      radar.playing = false;
      els.radarPlayBtn.textContent = '▶';
      applySnapshotToUIAndSky();
    }
    if (weatherFx) weatherFx.refreshColliders();
  };

  els.radarBtn.addEventListener('click', () => toggleRadar());
  els.radarCloseBtn.addEventListener('click', () => toggleRadar(false));

  els.radarTiltBtn.addEventListener('click', () => {
    const tilted = els.radarStage.classList.toggle('tilted');
    els.radarTiltBtn.classList.toggle('active', tilted);
  });

  // Light / dark map and EUMETSAT overlay behave as in the app: satellite always switches to the dark map
  const setRadarLook = (dark, sat) => {
    els.radarStage.classList.toggle('dark', dark);
    els.radarStage.classList.toggle('satellite', sat);
    els.radarThemeBtn.setAttribute('aria-pressed', String(dark));
    els.radarSatBtn.setAttribute('aria-pressed', String(sat));
  };
  els.radarThemeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const c = els.radarStage.classList;
    setRadarLook(!c.contains('dark'), c.contains('satellite'));
  });
  els.radarSatBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const c = els.radarStage.classList;
    const sat = !c.contains('satellite');
    setRadarLook(sat || c.contains('dark'), sat);
  });

  els.radarPlayBtn.addEventListener('click', () => {
    if (!radar) return;
    radar.playing = !radar.playing;
    els.radarPlayBtn.textContent = radar.playing ? '❚❚' : '▶';
  });

  els.radarSlider.addEventListener('input', () => {
    if (!radar) return;
    radar.playing = false;
    els.radarPlayBtn.textContent = '▶';
    radar.setOffsetMin(Number(els.radarSlider.value), true);
  });

  els.radarStage.addEventListener('click', (e) => {
    if (!radar) return;
    radar.setPinFromClient(e.clientX, e.clientY);
  });

  els.radarResetPinBtn.addEventListener('click', () => {
    if (!radar) return;
    radar.playing = false;
    els.radarPlayBtn.textContent = '▶';
    radar.resetPin();
    applySnapshotToUIAndSky();
  });

  els.citySearch.addEventListener('focus', () => {
    if (!els.citySearch.value.trim()) {
      renderSearchDropdown(PRESET_CITIES, 'Featured Skies');
    }
  });

  els.citySearch.addEventListener('input', () => {
    const q = els.citySearch.value.trim();
    clearTimeout(searchDebounce);
    if (q.length < 2) {
      renderSearchDropdown(PRESET_CITIES, 'Featured Skies');
      return;
    }
    searchDebounce = setTimeout(async () => {
      try {
        const results = await searchLocations(q);
        renderSearchDropdown(results, 'Open-Meteo Locations');
      } catch {
        els.searchResults.hidden = true;
      }
    }, 240);
  });

  els.searchResults.addEventListener('click', (e) => {
    const item = e.target.closest('.search-item');
    if (!item) return;
    const idx = Number(item.dataset.resultIdx);
    const chosen = els.searchResults._items?.[idx];
    if (chosen) {
      els.citySearch.value = '';
      els.searchResults.hidden = true;
      loadLocation(chosen);
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) {
      els.searchResults.hidden = true;
    }
  });

  els.locateBtn.addEventListener('click', () => {
    if (!navigator.geolocation) {
      els.locationMeta.textContent = 'Geolocation is not supported in this browser.';
      return;
    }
    els.locationMeta.textContent = 'Requesting your location…';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(4));
        const lon = Number(pos.coords.longitude.toFixed(4));
        loadLocation({
          name: 'Current Location',
          admin1: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
          country: '',
          latitude: lat,
          longitude: lon,
        });
      },
      () => {
        els.locationMeta.textContent = 'Location permission denied — search any city above.';
      },
      { timeout: 8000 }
    );
  });

  // Canvas pointer orbit & wheel zoom
  let lastX = 0;
  let lastY = 0;

  els.canvas.addEventListener('pointerdown', (e) => {
    appState.dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    els.canvas.setPointerCapture(e.pointerId);
  });

  els.canvas.addEventListener('pointermove', (e) => {
    if (!appState.dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    appState.camOffset.yaw -= dx * 0.0045;
    appState.camOffset.pitch = clamp(appState.camOffset.pitch + dy * 0.0035, -0.65, 0.72);
    appState.needsStaticRender = true;
  });

  const endDrag = () => {
    if (appState.dragging) {
      appState.dragging = false;
      appState.needsStaticRender = true;
    }
  };
  els.canvas.addEventListener('pointerup', endDrag);
  els.canvas.addEventListener('pointercancel', endDrag);

  els.canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      appState.camOffset.zoom = clamp(appState.camOffset.zoom * (1 + e.deltaY * 0.0008), 0.55, 1.75);
      appState.needsStaticRender = true;
    },
    { passive: false }
  );

  els.canvas.addEventListener('dblclick', () => {
    appState.camOffset = { yaw: 0, pitch: 0, zoom: 1 };
    appState.needsStaticRender = true;
  });

  window.addEventListener('resize', resizeCanvases);
}

/** Slider position, and the clock time of the radar picture on show. */
function updateRadarTime(offsetMin, frameTime) {
  const m = Math.round(offsetMin);
  els.radarSlider.value = String(m);
  const clock = frameTime
    ? new Date((frameTime + m * 60) * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : '';
  els.radarTimePill.textContent = `${m === 0 ? 'LATEST' : m < 0 ? 'PAST' : 'NOWCAST'} ${clock}`.trim();
  els.radarTimePill.classList.toggle('nowcast', m > 0);
}

async function boot() {
  weatherFx = new WeatherFX(els.fxCanvas, els.canvas, getVisibleHudColliders);

  radar = new RainfallRadar({
    mapCanvas: els.radarMap,
    glCanvas: els.radarGl,
    overlayCanvas: els.radarOverlay,
    satImage: els.radarSat,
    onMetaUpdate: ({ summary, bars, isCustomPin, offsetMin, source, minPast, frameTime }) => {
      els.radarTitle.textContent = { metoffice: 'Met Office Radar', rainviewer: 'RainViewer Radar' }[source] || 'Rainfall Radar';
      els.radarSlider.min = String(minPast);
      els.radarTickStart.textContent = `${minPast}m`;
      els.radarSlider.parentElement.style.setProperty('--span', String(90 - minPast));
      updateRadarTime(offsetMin, frameTime);
      els.radarEtaText.textContent = summary;
      els.radarResetPinBtn.hidden = !isCustomPin;
      els.radarSparkbar.innerHTML = bars
        .map((v) => {
          const pct = Math.max(8, Math.round(v * 100));
          const col = radarColorCss(v) || 'rgba(255,255,255,0.14)';
          return `<div class="spark-col" style="height:${pct}%;background:${col}"></div>`;
        })
        .join('');
    },
    onSkySync: ({ intensity, offsetMin, frameTime }) => {
      updateRadarTime(offsetMin, frameTime);

      // Live-sync the 3D Cloud Lab sky & HUD glass splashes to the radar cell under the pin
      const snap = getSelectedSnapshot();
      if (!snap) return;
      const base = weatherToCloudScene(snap).state;
      const radarRain = clamp(intensity * 1.15, 0, 1);
      const synced = {
        ...base,
        rain: Number(radarRain.toFixed(2)),
        storm: intensity > 0.72 ? Number(((intensity - 0.65) * 2.5).toFixed(2)) : base.storm,
        density: Number(clamp(base.density * 0.5 + 0.45 + intensity * 1.35, 0.35, 2.25).toFixed(2)),
        haze: Number(clamp(base.haze * 0.65 + 0.35 + intensity * 1.1, 0.5, 2.3).toFixed(2)),
        cloud: intensity > 0.72 ? 'cumulonimbus' : intensity > 0.2 ? 'stratocumulus' : base.cloud,
      };
      appState.cloudState = scene(synced);
      appState.needsStaticRender = true;

      if (weatherFx) {
        weatherFx.setConditions({
          ...snap,
          weatherCode: intensity > 0.72 ? 95 : intensity > 0.45 ? 65 : intensity > 0.14 ? 61 : 2,
          precipitation: intensity * 6.5,
        });
        document.body.classList.toggle('is-raining', intensity > 0.14);
        document.body.classList.toggle('is-heavy-rain', intensity > 0.45);
      }
    },
  });

  setupEvents();
  resizeCanvases();

  const weatherPromise = loadLocation(appState.location);

  try {
    renderer = await createCloudRenderer(els.canvas);
    setStatus('Sky ready', false);
  } catch (err) {
    setStatus(`WebGL 2 sky unavailable: ${err.message}`, true);
    return;
  }

  await weatherPromise;

  // Keep the radar current while it is open
  const refreshRadar = () => {
    if (!document.hidden && !els.radarPanel.hidden) radar.refresh();
  };
  setInterval(refreshRadar, 60000);
  document.addEventListener('visibilitychange', refreshRadar);

  let lastTs = null;
  function tick(ts) {
    const dt = lastTs !== null ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    if (appState.playing) {
      appState.time += dt;
      renderCloudFrame(false);
      weatherFx.updateAndDraw(dt);
    } else if (appState.needsStaticRender) {
      renderCloudFrame(true);
      weatherFx.updateAndDraw(0);
      appState.needsStaticRender = false;
    }
    if (radar && !els.radarPanel.hidden) {
      radar.render(dt);
    }
    lastTs = ts;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

boot();
