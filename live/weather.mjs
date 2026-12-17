import { lighting } from './engine/index.mjs';

export const WMO_CODES = {
  0: { label: 'Clear Sky', icon: '☀️', group: 'clear' },
  1: { label: 'Mainly Clear', icon: '🌤️', group: 'clear' },
  2: { label: 'Partly Cloudy', icon: '⛅', group: 'partly' },
  3: { label: 'Overcast', icon: '☁️', group: 'overcast' },
  45: { label: 'Fog', icon: '🌫️', group: 'fog' },
  48: { label: 'Depositing Rime Fog', icon: '🌫️', group: 'fog' },
  51: { label: 'Light Drizzle', icon: '🌦️', group: 'drizzle' },
  53: { label: 'Moderate Drizzle', icon: '🌦️', group: 'drizzle' },
  55: { label: 'Dense Drizzle', icon: '🌧️', group: 'drizzle' },
  56: { label: 'Light Freezing Drizzle', icon: '🌧️', group: 'drizzle' },
  57: { label: 'Dense Freezing Drizzle', icon: '🌧️', group: 'drizzle' },
  61: { label: 'Slight Rain', icon: '🌦️', group: 'rain' },
  63: { label: 'Moderate Rain', icon: '🌧️', group: 'rain' },
  65: { label: 'Heavy Rain', icon: '🌧️', group: 'heavy_rain' },
  66: { label: 'Light Freezing Rain', icon: '🌨️', group: 'rain' },
  67: { label: 'Heavy Freezing Rain', icon: '🌨️', group: 'heavy_rain' },
  71: { label: 'Slight Snowfall', icon: '🌨️', group: 'snow' },
  73: { label: 'Moderate Snowfall', icon: '❄️', group: 'snow' },
  75: { label: 'Heavy Snowfall', icon: '❄️', group: 'snow' },
  77: { label: 'Snow Grains', icon: '🌨️', group: 'snow' },
  80: { label: 'Slight Rain Showers', icon: '🌦️', group: 'showers' },
  81: { label: 'Moderate Rain Showers', icon: '🌧️', group: 'heavy_rain' },
  82: { label: 'Violent Rain Showers', icon: '⛈️', group: 'storm' },
  85: { label: 'Slight Snow Showers', icon: '🌨️', group: 'snow' },
  86: { label: 'Heavy Snow Showers', icon: '❄️', group: 'snow' },
  95: { label: 'Thunderstorm', icon: '⛈️', group: 'storm' },
  96: { label: 'Thunderstorm & Hail', icon: '⛈️', group: 'severe_storm' },
  99: { label: 'Severe Thunderstorm & Hail', icon: '🌩️', group: 'severe_storm' },
};

export const PRESET_CITIES = [
  { name: 'London', admin1: 'England', country: 'United Kingdom', latitude: 51.5074, longitude: -0.1278 },
  { name: 'Tokyo', admin1: 'Tokyo', country: 'Japan', latitude: 35.6762, longitude: 139.6503 },
  { name: 'Reykjavik', admin1: 'Capital Region', country: 'Iceland', latitude: 64.1466, longitude: -21.9426 },
  { name: 'San Francisco', admin1: 'California', country: 'United States', latitude: 37.7749, longitude: -122.4194 },
  { name: 'Zurich', admin1: 'Zurich', country: 'Switzerland', latitude: 47.3769, longitude: 8.5417 },
  { name: 'Sydney', admin1: 'New South Wales', country: 'Australia', latitude: -33.8688, longitude: 151.2093 },
];

export function describeWmo(code, isDay = 1) {
  const entry = WMO_CODES[code] || { label: 'Variable Sky', icon: '☁️', group: 'partly' };
  let icon = entry.icon;
  if (!isDay) {
    if (code === 0) icon = '🌙';
    else if (code === 1 || code === 2) icon = '☁️';
  }
  return { ...entry, icon };
}

export function windCompass(deg = 0) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

export async function searchLocations(query) {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=6&language=en&format=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Geocoding failed (${res.status})`);
  const data = await res.json();
  return (data.results || []).map((r) => ({
    name: r.name,
    admin1: r.admin1 || '',
    country: r.country || '',
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

export async function fetchForecast(latitude, longitude) {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current: [
      'temperature_2m',
      'relative_humidity_2m',
      'apparent_temperature',
      'is_day',
      'precipitation',
      'rain',
      'showers',
      'snowfall',
      'weather_code',
      'cloud_cover',
      'pressure_msl',
      'wind_speed_10m',
      'wind_direction_10m',
      'wind_gusts_10m',
    ].join(','),
    hourly: [
      'temperature_2m',
      'relative_humidity_2m',
      'weather_code',
      'cloud_cover',
      'cloud_cover_low',
      'cloud_cover_mid',
      'cloud_cover_high',
      'precipitation_probability',
      'precipitation',
      'wind_speed_10m',
      'wind_direction_10m',
      'wind_gusts_10m',
      'is_day',
      'visibility',
    ].join(','),
    daily: [
      'weather_code',
      'temperature_2m_max',
      'temperature_2m_min',
      'sunrise',
      'sunset',
      'precipitation_sum',
      'precipitation_probability_max',
      'wind_speed_10m_max',
      'uv_index_max',
    ].join(','),
    minutely_15: [
      'precipitation',
      'rain',
      'snowfall',
      'weather_code',
    ].join(','),
    forecast_minutely_15: '24',
    timezone: 'auto',
    forecast_days: '7',
  });

  const url = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo request failed (${res.status})`);
  return res.json();
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function parseLocalMinutes(isoString) {
  if (!isoString) return 12 * 60;
  const timePart = isoString.split('T')[1];
  if (!timePart) return 12 * 60;
  const [hh, mm] = timePart.split(':').map(Number);
  return (hh || 0) * 60 + (mm || 0);
}

/**
 * Maps an Open-Meteo weather snapshot into Cloud Lab volumetric parameters.
 * @param {object} snapshot
 * @returns {{ state: object, reason: string }}
 */
export function weatherToCloudScene(snapshot) {
  const {
    weatherCode = 0,
    cloudCover = 40,
    cloudLow = null,
    cloudMid = null,
    cloudHigh = null,
    windSpeed = 12,
    windGusts = 18,
    humidity = 60,
    precipitation = 0,
    visibility = 20000,
    isDay = 1,
    timeIso = '',
    sunriseIso = '',
    sunsetIso = '',
    seedKey = 'default',
  } = snapshot;

  const wmo = describeWmo(weatherCode, isDay);
  const group = wmo.group;
  const cc = clamp(cloudCover, 0, 100) / 100;
  const windKmh = Math.max(0, windSpeed || 0);
  const gustsKmh = Math.max(windKmh, windGusts || windKmh);

  // 1. Choose Cloud Lab cloud family
  let cloud = 'cumulus';
  let reason = '';

  if (group === 'severe_storm' || (group === 'storm' && windKmh >= 35)) {
    cloud = 'supercell';
    reason = 'Severe convective storm structure';
  } else if (group === 'storm') {
    cloud = 'cumulonimbus';
    reason = 'Deep thunderhead updraft & anvil';
  } else if (group === 'heavy_rain') {
    cloud = gustsKmh > 38 ? 'mammatus' : 'cumulonimbus';
    reason = cloud === 'mammatus' ? 'Heavy turbulent storm canopy' : 'Towering rain-bearing anvil';
  } else if (group === 'fog') {
    cloud = 'sea';
    reason = 'Low-lying atmospheric mist deck';
  } else if (group === 'snow') {
    cloud = cc > 0.75 ? 'sea' : 'stratocumulus';
    reason = 'Broad winter cloud blanket';
  } else if (group === 'rain' || group === 'drizzle' || group === 'showers') {
    cloud = group === 'showers' ? 'cumulus' : 'stratocumulus';
    reason = group === 'showers' ? 'Active convective shower cells' : 'Layered rain-bearing deck';
  } else if (group === 'overcast') {
    if (windKmh >= 32) {
      cloud = 'lenticular';
      reason = 'Wind-sculpted mountain wave bands';
    } else if (cloudLow !== null && cloudLow > 70) {
      cloud = 'sea';
      reason = 'Dense low stratus sea';
    } else {
      cloud = 'stratocumulus';
      reason = 'Broken rows of overcast cells';
    }
  } else if (group === 'partly') {
    if (cloudHigh !== null && cloudLow !== null && cloudHigh > cloudLow + 25 && cloudHigh > 45) {
      cloud = windKmh > 28 ? 'lenticular' : 'cirrus';
      reason = cloud === 'lenticular' ? 'High-altitude wave lenses' : 'High-altitude ice streamers';
    } else if (windKmh > 38) {
      cloud = 'lenticular';
      reason = 'Strong upper airflow wave clouds';
    } else {
      cloud = 'cumulus';
      reason = 'Fair-weather convective cumulus';
    }
  } else {
    // clear / mainly clear
    cloud = cc > 0.18 ? 'cumulus' : 'cirrus';
    reason = cc > 0.18 ? 'Sparse fair-weather wisps' : 'High thin cirrus filaments';
  }

  // 2. Choose Lighting Rig + Sun Angles from local time vs sunrise/sunset
  const nowMin = parseLocalMinutes(timeIso);
  const riseMin = sunriseIso ? parseLocalMinutes(sunriseIso) : 6 * 60 + 30;
  const setMin = sunsetIso ? parseLocalMinutes(sunsetIso) : 18 * 60 + 30;
  const dayLen = Math.max(60, setMin - riseMin);
  const solarProgress = clamp((nowMin - riseMin) / dayLen, 0, 1);

  let lightingKey = 'alpine';
  if (!isDay) {
    // Check twilight window within 30 mins of sunset/sunrise
    if (nowMin > setMin && nowMin - setMin <= 35) {
      lightingKey = 'ember';
    } else if (nowMin < riseMin && riseMin - nowMin <= 30) {
      lightingKey = 'dawn';
    } else {
      lightingKey = 'moon';
    }
  } else if (group === 'storm' || group === 'severe_storm' || group === 'heavy_rain') {
    lightingKey = 'storm';
  } else if (Math.abs(nowMin - riseMin) <= 55) {
    lightingKey = 'dawn';
  } else if (setMin - nowMin <= 65 && setMin - nowMin >= 0) {
    lightingKey = setMin - nowMin <= 20 ? 'ember' : 'gold';
  } else if (group === 'overcast' || group === 'rain' || group === 'drizzle' || group === 'fog' || group === 'snow') {
    lightingKey = 'silver';
  } else if (solarProgress < 0.22 || solarProgress > 0.78) {
    lightingKey = 'gold';
  } else {
    lightingKey = 'alpine';
  }

  const rig = lighting[lightingKey];

  // Subtle realistic solar elevation & bearing modulation around rig defaults
  let elevation = rig.elevation;
  let bearing = rig.bearing;
  if (isDay && lightingKey !== 'ember') {
    const sunArc = Math.sin(solarProgress * Math.PI); // 0 at horizon, 1 at solar noon
    elevation = clamp(4 + sunArc * 46, 3, 55);
    bearing = clamp(-75 + solarProgress * 150, -85, 85);
    if (lightingKey === 'storm') {
      elevation = clamp(elevation * 0.45, 7, 22);
    }
  }

  // 3. Map physical atmospheric parameters
  let density = clamp(0.32 + cc * 1.35 + Math.min(0.45, precipitation * 0.08), 0.25, 2.2);
  if (group === 'clear' && cc < 0.15) density = 0.28;
  if (group === 'storm' || group === 'severe_storm') density = Math.max(density, 1.55);

  let erosion = clamp(1.92 - cc * 0.92, 0.72, 2.05);
  if (group === 'fog' || group === 'overcast') erosion = Math.min(erosion, 1.12);
  if (group === 'clear') erosion = Math.max(erosion, 1.75);

  const wind = clamp(0.55 + (windKmh / 42) * 8.5, 0.5, 16);
  const shear = clamp(((gustsKmh - windKmh * 0.4) / 35) * 1.15, 0.15, 1.75);
  const lift = clamp(
    group === 'storm' || group === 'severe_storm'
      ? 1.55
      : group === 'showers' || group === 'heavy_rain'
      ? 1.05
      : 0.35 + cc * 0.45,
    0.25,
    1.85
  );
  const swirl = clamp(
    group === 'severe_storm'
      ? 1.65
      : group === 'storm'
      ? 1.15
      : 0.2 + (windKmh / 55) * 0.75,
    0.18,
    1.85
  );

  const visFactor = clamp(1 - (visibility || 20000) / 24000, 0, 1);
  const haze = clamp(
    group === 'fog'
      ? 2.15
      : 0.55 + (humidity / 100) * 0.65 + visFactor * 0.85 + Math.min(0.4, precipitation * 0.06),
    0.45,
    2.3
  );

  const rays = clamp(
    !isDay
      ? 0.55
      : group === 'partly' || lightingKey === 'gold' || lightingKey === 'silver' || lightingKey === 'dawn'
      ? 1.35 + (1 - Math.abs(cc - 0.55)) * 0.7
      : group === 'overcast' || group === 'fog'
      ? 0.45
      : 0.95,
    0.3,
    2.4
  );

  const scattering = clamp(
    group === 'storm' || group === 'severe_storm' ? 0.72 : group === 'snow' ? 1.38 : 1.0 + (1 - cc) * 0.2,
    0.55,
    1.6
  );

  const exposure =
    lightingKey === 'moon'
      ? 0.35
      : lightingKey === 'storm'
      ? 0.28
      : lightingKey === 'ember'
      ? 0.15
      : 0;

  // 4. Precipitation intensities passed directly into the Cloud Lab WebGL 2 engine
  let rain = 0;
  let snow = 0;
  let storm = 0;

  if (group === 'severe_storm' || group === 'storm') {
    rain = clamp(0.85 + precipitation * 0.05, 0.85, 1.0);
    storm = group === 'severe_storm' ? 1.0 : 0.78;
  } else if (group === 'heavy_rain') {
    rain = clamp(0.75 + precipitation * 0.05, 0.75, 1.0);
  } else if (group === 'rain' || group === 'showers') {
    rain = clamp(0.52 + precipitation * 0.1, 0.52, 0.85);
  } else if (group === 'drizzle' || (precipitation > 0.05 && group !== 'snow')) {
    rain = clamp(0.35 + precipitation * 0.16, 0.35, 0.65);
  } else if (group === 'snow') {
    snow = weatherCode === 75 || weatherCode === 86 ? 0.95 : weatherCode === 73 ? 0.68 : 0.45;
  }

  return {
    state: {
      cloud,
      lighting: lightingKey,
      seed: hashSeed(seedKey),
      density: Number(density.toFixed(2)),
      erosion: Number(erosion.toFixed(2)),
      wind: Number(wind.toFixed(2)),
      shear: Number(shear.toFixed(2)),
      lift: Number(lift.toFixed(2)),
      swirl: Number(swirl.toFixed(2)),
      haze: Number(haze.toFixed(2)),
      rays: Number(rays.toFixed(2)),
      scattering: Number(scattering.toFixed(2)),
      exposure: Number(exposure.toFixed(2)),
      bearing: Number(bearing.toFixed(1)),
      elevation: Number(elevation.toFixed(1)),
      rain: Number(rain.toFixed(2)),
      snow: Number(snow.toFixed(2)),
      storm: Number(storm.toFixed(2)),
    },
    reason,
  };
}
