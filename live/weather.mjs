export const WMO_CODES = {
  0: { label: 'Clear Sky', icon: '☀️', group: 'clear' },
  1: { label: 'Mainly Clear', icon: '🌤️', group: 'clear' },
  2: { label: 'Partly Cloudy', icon: '⛅', group: 'partly' },
  3: { label: 'Overcast', icon: '☁️', group: 'overcast' },
  45: { label: 'Fog', icon: '🌫️', group: 'fog' },
  48: { label: 'Fog', icon: '🌫️', group: 'fog' },
  51: { label: 'Light Drizzle', icon: '🌦️', group: 'drizzle' },
  53: { label: 'Light Drizzle', icon: '🌦️', group: 'drizzle' },
  55: { label: 'Dense Drizzle', icon: '🌧️', group: 'drizzle' },
  56: { label: 'Dense Drizzle', icon: '🌧️', group: 'drizzle' },
  57: { label: 'Dense Drizzle', icon: '🌧️', group: 'drizzle' },
  61: { label: 'Slight Rain', icon: '🌦️', group: 'rain' },
  63: { label: 'Moderate Rain', icon: '🌧️', group: 'rain' },
  65: { label: 'Heavy Rain', icon: '🌧️', group: 'heavy_rain' },
  66: { label: 'Moderate Rain', icon: '🌨️', group: 'rain' },
  67: { label: 'Heavy Rain', icon: '🌨️', group: 'heavy_rain' },
  71: { label: 'Snow', icon: '🌨️', group: 'snow' },
  73: { label: 'Snow', icon: '❄️', group: 'snow' },
  75: { label: 'Snow', icon: '❄️', group: 'snow' },
  77: { label: 'Snow', icon: '🌨️', group: 'snow' },
  80: { label: 'Rain Showers', icon: '🌦️', group: 'showers' },
  81: { label: 'Heavy Showers', icon: '🌧️', group: 'heavy_rain' },
  82: { label: 'Violent Showers', icon: '⛈️', group: 'storm' },
  85: { label: 'Snow', icon: '🌨️', group: 'snow' },
  86: { label: 'Snow', icon: '❄️', group: 'snow' },
  95: { label: 'Thunderstorm', icon: '⛈️', group: 'storm' },
  96: { label: 'Severe Storm', icon: '⛈️', group: 'severe_storm' },
  99: { label: 'Severe Storm', icon: '🌩️', group: 'severe_storm' },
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
    if (code === 0 || code === 1) icon = '🌙';
    else if (code === 2) icon = '☁️';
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

// Same request as the iOS app (WeatherViewModel.load): Met Office UKV 2 km, blended into UKMO Global.
export async function fetchForecast(latitude, longitude) {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current:
      'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    hourly:
      'temperature_2m,relative_humidity_2m,weather_code,cloud_cover,cloud_cover_low,cloud_cover_high,precipitation_probability,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day',
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_sum,precipitation_probability_max,wind_speed_10m_max',
    minutely_15: 'precipitation',
    forecast_minutely_15: '24',
    models: 'ukmo_seamless',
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

/**
 * Maps a weather snapshot to Cloud Lab volumetric parameters.
 * Direct port of WeatherMapper.mapToCloudScene in the iOS app: change both together.
 * @returns {{ state: object, reason: string }}
 */
export function weatherToCloudScene(s) {
  const { group } = describeWmo(s.weatherCode, s.isDay);
  const code = s.weatherCode ?? 0;
  const cover = clamp(s.cloudCover ?? 40, 0, 100);
  const cc = cover / 100;
  const windKmh = Math.max(0, s.windSpeed ?? 10);
  const gustsKmh = Math.max(windKmh, s.windGusts ?? 0);
  const precip = Math.max(0, s.precipitation ?? 0);
  const humidity = s.humidity ?? 70;
  const hi = s.cloudHigh ?? 0;
  const lo = s.cloudLow ?? 0;

  // 1. Cloud family
  let cloud;
  let reason;
  switch (group) {
    case 'severe_storm':
      cloud = 'supercell'; reason = 'Severe convective storm structure';
      break;
    case 'storm':
      cloud = windKmh >= 32 ? 'supercell' : 'cumulonimbus'; reason = 'Deep thunderhead & storm anvil';
      break;
    case 'heavy_rain':
      cloud = gustsKmh > 48 ? 'mammatus' : 'cumulonimbus'; reason = 'Towering rain-bearing canopy';
      break;
    case 'fog':
      cloud = 'sea'; reason = 'Low atmospheric mist deck';
      break;
    case 'snow':
      cloud = cc > 0.72 ? 'sea' : 'stratocumulus'; reason = 'Broad winter cloud blanket';
      break;
    case 'drizzle':
      cloud = 'sea'; reason = 'Low, soft stratus drizzle deck';
      break;
    case 'rain':
      cloud = cc > 0.78 ? 'sea' : 'stratocumulus';
      reason = cc > 0.78 ? 'Continuous nimbostratus rain deck' : 'Layered rain-bearing stratocumulus';
      break;
    case 'showers':
      cloud = 'cumulus'; reason = 'Active convective shower cells';
      break;
    case 'overcast':
      if (windKmh >= 38) { cloud = 'lenticular'; reason = 'Wind-sculpted wave deck'; }
      else if (gustsKmh >= 48 && humidity > 82) { cloud = 'mammatus'; reason = 'Turbulent overcast canopy'; }
      else if (lo > 55 || cc > 0.85) { cloud = 'sea'; reason = 'Low rolling stratus sea'; }
      else { cloud = 'stratocumulus'; reason = 'Sweeping overcast cloud banks'; }
      break;
    case 'partly':
      if (hi > 42 && hi > lo + 12) { cloud = 'cirrus'; reason = 'High-altitude ice streamers'; }
      else if (windKmh >= 24 || gustsKmh >= 38) { cloud = 'lenticular'; reason = 'Wind-sculpted wave lenses'; }
      else if (lo > 42 && cover > 55) { cloud = 'stratocumulus'; reason = 'Broken stratocumulus with sky breaks'; }
      else if (humidity > 72 && cover > 52) { cloud = 'cumulus'; reason = 'Towering moist cumulus'; }
      else { cloud = 'cumulus'; reason = 'Scattered fair-weather cumulus'; }
      break;
    default:
      cloud = 'cirrus';
      reason = cover < 12 ? 'Clear sky with faint high wisps' : 'Mainly clear with delicate high cirrus';
  }

  // 2. Lighting rig from true solar elevation
  const cel = s.celestial;
  const sunAlt = cel.sunAltitude;
  const isNight = s.isDay === 0 || sunAlt < -3;
  const morning = cel.sunAzimuth < 180;
  let lightingKey;
  if (isNight) {
    lightingKey = sunAlt >= -7.5 && sunAlt < -1 ? (morning ? 'dawn' : 'ember') : 'moon';
  } else if (group === 'storm' || group === 'severe_storm' || group === 'heavy_rain') {
    lightingKey = 'storm';
  } else if (sunAlt < 6.5) {
    lightingKey = morning ? 'dawn' : 'ember';
  } else if (sunAlt < 16) {
    lightingKey = 'gold';
  } else if (['overcast', 'rain', 'drizzle', 'fog', 'snow'].includes(group)) {
    lightingKey = 'silver';
  } else {
    lightingKey = 'alpine';
  }

  // Camera faces roughly south: azimuth 180 maps to bearing 0
  let bearing;
  let elevation;
  if (isNight) {
    bearing = clamp((cel.moonAzimuth - 180) * 0.65, -78, 78);
    elevation = cel.moonAltitude > 1 ? clamp(cel.moonAltitude, 8, 58) : 14;
  } else {
    bearing = clamp((cel.sunAzimuth - 180) * 0.72, -85, 85);
    elevation = clamp(sunAlt, 2.5, 68);
  }

  // 3. Physical atmosphere
  const stormy = group === 'storm' || group === 'severe_storm';
  let density = clamp(0.28 + cc * 1.38 + Math.min(0.45, precip * 0.08), 0.18, 2.2);
  if (group === 'clear') density = cover < 12 ? 0.1 : clamp(0.12 + cc * 0.52, 0.14, 0.32);
  if (stormy) density = Math.max(density, 1.55);

  let erosion = clamp(2.02 - cc * 0.98, 0.72, 2.12);
  if (group === 'clear') erosion = clamp(2.08 - cc * 0.45, 1.78, 2.12);
  else if (group === 'drizzle' || group === 'fog') erosion = clamp(erosion * 0.72, 0.58, 1.05);
  else if (group === 'rain' || group === 'overcast') erosion = clamp(erosion * 0.86, 0.68, 1.35);

  const haze =
    group === 'fog' ? 2.15
    : group === 'drizzle' ? 1.25 + (humidity / 100) * 0.45
    : 0.55 + (humidity / 100) * 0.65 + Math.min(0.4, precip * 0.06);

  // 4. Precipitation
  let rain = 0;
  let snow = 0;
  let storm = 0;
  if (stormy) {
    rain = Math.min(1, 0.86 + precip * 0.04);
    storm = group === 'severe_storm' ? 1 : 0.78;
  } else if (group === 'heavy_rain') {
    rain = Math.min(0.96, 0.76 + precip * 0.05);
  } else if (group === 'rain') {
    rain = Math.min(0.78, (code === 61 ? 0.34 : 0.54) + precip * 0.08);
  } else if (group === 'showers') {
    rain = Math.min(0.68, 0.38 + precip * 0.09);
  } else if (group === 'drizzle') {
    rain = Math.min(0.3, (code === 51 || code === 53 ? 0.11 : 0.2) + precip * 0.12);
  } else if (group === 'snow') {
    snow = code === 75 ? 0.95 : 0.55;
  } else if (precip > 0.05) {
    rain = Math.min(0.35, 0.12 + precip * 0.12);
  }

  return {
    state: {
      cloud,
      lighting: lightingKey,
      seed: hashSeed(s.seedKey),
      density,
      erosion,
      wind: clamp(0.75 + (windKmh / 38) * 8.5, 0.7, 16),
      shear: clamp(((gustsKmh - windKmh * 0.4) / 35) * 1.15, 0.15, 1.75),
      lift: stormy ? 1.55 : 0.35 + cc * 0.45,
      swirl: group === 'severe_storm' ? 1.65 : 0.2 + (windKmh / 55) * 0.75,
      haze: clamp(haze, 0.45, 2.3),
      rays: isNight ? 0.52 : group === 'partly' || lightingKey === 'gold' || lightingKey === 'silver' ? 1.45 : 0.85,
      scattering: group === 'snow' ? 1.35 : 1,
      exposure: lightingKey === 'moon' ? 0.35 : lightingKey === 'storm' ? 0.28 : 0,
      bearing,
      elevation,
      rain,
      snow,
      storm,
    },
    reason,
  };
}
