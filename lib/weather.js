// Local forecast for the weather channel, from Open-Meteo (free, no key).
const CODES = {
  0: 'Sunny', 1: 'Mostly Sunny', 2: 'Partly Cloudy', 3: 'Cloudy',
  45: 'Fog', 48: 'Freezing Fog',
  51: 'Light Drizzle', 53: 'Drizzle', 55: 'Heavy Drizzle', 56: 'Freezing Drizzle', 57: 'Freezing Drizzle',
  61: 'Light Rain', 63: 'Rain', 65: 'Heavy Rain', 66: 'Freezing Rain', 67: 'Freezing Rain',
  71: 'Light Snow', 73: 'Snow', 75: 'Heavy Snow', 77: 'Snow Grains',
  80: 'Showers', 81: 'Showers', 82: 'Heavy Showers', 85: 'Snow Showers', 86: 'Snow Showers',
  95: 'Thunderstorms', 96: 'T-Storms, Hail', 99: 'T-Storms, Hail',
};
// Icon family for the front end to draw.
export function iconFor(code) {
  if (code <= 1) return 'sun';
  if (code === 2) return 'partly';
  if (code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  return 'rain';
}
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const cache = new Map();

export function shapeForecast(raw, place) {
  const c = raw.current || {};
  const d = raw.daily || {};
  const days = (d.time || []).map((date, i) => ({
    date,
    code: d.weather_code[i],
    text: CODES[d.weather_code[i]] || '—',
    icon: iconFor(d.weather_code[i]),
    hi: Math.round(d.temperature_2m_max[i]),
    lo: Math.round(d.temperature_2m_min[i]),
    pop: d.precipitation_probability_max?.[i] ?? null,
  }));
  return {
    place,
    updated: Date.now(),
    current: {
      temp: Math.round(c.temperature_2m),
      feels: Math.round(c.apparent_temperature),
      humidity: Math.round(c.relative_humidity_2m),
      wind: Math.round(c.wind_speed_10m),
      windDir: COMPASS[Math.round((c.wind_direction_10m || 0) / 45) % 8],
      pressure: c.pressure_msl ? (c.pressure_msl / 10).toFixed(1) : null, // kPa
      code: c.weather_code,
      text: CODES[c.weather_code] || '—',
      icon: iconFor(c.weather_code),
    },
    days,
  };
}

export async function getForecast({ lat, lon, place }, zone) {
  const key = `${lat},${lon}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60e3) return hit.data;
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: zone,
    forecast_days: '7',
  });
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
    if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
    const data = shapeForecast(await res.json(), place);
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (err) {
    if (hit) return hit.data; // stale beats nothing
    throw err;
  }
}
