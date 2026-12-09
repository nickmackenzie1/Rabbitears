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

const pad2 = (n) => String(n).padStart(2, '0');

// Moon phase from the synodic month, counted from a known new moon (6 Jan 2000 18:14 UTC).
export function moonPhase(ms = Date.now()) {
  const synodic = 29.530588853;
  const days = (ms - Date.UTC(2000, 0, 6, 18, 14)) / 86400e3;
  const f = (((days / synodic) % 1) + 1) % 1;
  const names = ['New Moon', 'Waxing Crescent', 'First Quarter', 'Waxing Gibbous', 'Full Moon', 'Waning Gibbous', 'Last Quarter', 'Waning Crescent'];
  return { fraction: Math.round(f * 1000) / 1000, name: names[Math.round(f * 8) % 8], illumination: Math.round(((1 - Math.cos(2 * Math.PI * f)) / 2) * 100) };
}

const hhmm = (iso) => (iso ? iso.slice(11, 16) : null);

export function shapeForecast(raw, place, now = Date.now()) {
  const c = raw.current || {};
  const d = raw.daily || {};
  const h = raw.hourly || {};
  const nowHour = (c.time || '').slice(0, 13); // "2026-12-08T19"
  // Hourly: the next 12 hours from the current one; pressure 3 hours ago for the trend.
  const times = h.time || [];
  let i0 = times.findIndex((t) => t.slice(0, 13) === nowHour);
  if (i0 < 0) i0 = 0;
  const hourly = times.slice(i0, i0 + 13).map((t, k) => {
    const i = i0 + k;
    return {
      time: t,
      hour: Number(t.slice(11, 13)),
      temp: Math.round(h.temperature_2m?.[i]),
      pop: h.precipitation_probability?.[i] ?? null,
      precip: h.precipitation?.[i] ?? 0,
      snow: h.snowfall?.[i] ?? 0,
      code: h.weather_code?.[i],
      icon: iconFor(h.weather_code?.[i]),
      isDay: h.is_day?.[i] === 1,
    };
  });
  const pNow = h.pressure_msl?.[i0];
  const pThen = h.pressure_msl?.[i0 - 3];
  const trend = pNow != null && pThen != null ? (pNow - pThen > 0.8 ? 'rising' : pThen - pNow > 0.8 ? 'falling' : 'steady') : null;

  const days = (d.time || []).map((date, i) => ({
    date,
    code: d.weather_code[i],
    text: CODES[d.weather_code[i]] || '—',
    icon: iconFor(d.weather_code[i]),
    hi: Math.round(d.temperature_2m_max[i]),
    lo: Math.round(d.temperature_2m_min[i]),
    pop: d.precipitation_probability_max?.[i] ?? null,
    rain: d.precipitation_sum?.[i] ?? null,
    snow: d.snowfall_sum?.[i] ?? null,
    wind: d.wind_speed_10m_max?.[i] != null ? Math.round(d.wind_speed_10m_max[i]) : null,
    gust: d.wind_gusts_10m_max?.[i] != null ? Math.round(d.wind_gusts_10m_max[i]) : null,
    uv: d.uv_index_max?.[i] != null ? Math.round(d.uv_index_max[i]) : null,
    sunrise: hhmm(d.sunrise?.[i]),
    sunset: hhmm(d.sunset?.[i]),
    daylight: d.daylight_duration?.[i] != null ? Math.round(d.daylight_duration[i] / 60) : null, // minutes
  }));
  const today = days[0] || {};
  const tomorrow = days[1] || {};
  const dl = (m) => (m == null ? null : `${Math.floor(m / 60)} h ${pad2(m % 60)} min`);
  return {
    place,
    updated: now,
    current: {
      temp: Math.round(c.temperature_2m),
      feels: Math.round(c.apparent_temperature),
      humidity: Math.round(c.relative_humidity_2m),
      dew: c.dew_point_2m != null ? Math.round(c.dew_point_2m) : null,
      wind: Math.round(c.wind_speed_10m),
      gust: c.wind_gusts_10m != null ? Math.round(c.wind_gusts_10m) : null,
      windDir: COMPASS[Math.round((c.wind_direction_10m || 0) / 45) % 8],
      windDeg: Math.round(c.wind_direction_10m || 0),
      pressure: c.pressure_msl ? (c.pressure_msl / 10).toFixed(1) : null, // kPa
      trend,
      visibility: c.visibility != null ? Math.round(c.visibility / 100) / 10 : null, // km
      uv: c.uv_index != null ? Math.round(c.uv_index) : null,
      isDay: c.is_day === 1,
      code: c.weather_code,
      text: CODES[c.weather_code] || '—',
      icon: iconFor(c.weather_code),
    },
    hourly,
    days,
    almanac: {
      sunrise: today.sunrise,
      sunset: today.sunset,
      daylight: dl(today.daylight),
      // Positive: the days are getting longer.
      daylightChange: today.daylight != null && tomorrow.daylight != null ? tomorrow.daylight - today.daylight : null,
      moon: moonPhase(now),
    },
  };
}

// Environment Canada style, from the numbers alone (Ollama can polish it).
const DIR_WORDS = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' };
const temp = (n) => (n < 0 ? `minus ${Math.abs(n)}` : n === 0 ? 'zero' : `plus ${n}`);
const amount = (cm, mm) =>
  cm >= 1 ? ` Amount ${Math.max(1, Math.floor(cm))} to ${Math.ceil(cm) + 2} cm.` : mm >= 2 ? ` Amount ${Math.floor(mm)} to ${Math.ceil(mm) + 3} mm.` : '';
export function plainScript(w) {
  const t = w.days[0] || {};
  const n = w.days[1] || {};
  const night = w.hourly.filter((x) => x.hour >= 18 || x.hour < 6);
  const nightCode = night.length ? night.reduce((a, b) => ((b.code ?? 0) > (a.code ?? 0) ? b : a)).code : t.code;
  const nightSnow = night.reduce((s, x) => s + (x.snow || 0), 0);
  const dir = DIR_WORDS[w.current.windDir] || w.current.windDir.toLowerCase();
  const wind = w.current.gust && w.current.gust > w.current.wind + 15
    ? ` Wind ${dir} ${w.current.wind} km/h gusting to ${w.current.gust}.`
    : w.current.wind >= 20 ? ` Wind ${dir} ${w.current.wind} km/h.` : '';
  const chill = w.current.feels <= w.current.temp - 5 ? ` Wind chill ${temp(w.current.feels)}.` : '';
  return {
    today: `${t.text || 'Cloudy'}.${amount(t.snow, t.rain)}${wind} High ${temp(t.hi)}.${chill}${t.uv >= 3 ? ` UV index ${t.uv}.` : ''}`,
    tonight: `${CODES[nightCode] || 'Cloudy'}.${nightSnow >= 1 ? ` Amount ${Math.floor(nightSnow)} to ${Math.ceil(nightSnow) + 2} cm.` : ''} Low ${temp(t.lo)}.`,
    tomorrow: `${n.text || 'Cloudy'}.${amount(n.snow, n.rain)}${n.gust >= 50 ? ` Wind gusting to ${n.gust} km/h.` : ''} High ${temp(n.hi)}.`,
  };
}

export async function getForecast({ lat, lon, place }, zone) {
  const key = `${lat},${lon}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60e3) return hit.data;
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,visibility,uv_index,is_day',
    hourly: 'temperature_2m,precipitation_probability,precipitation,snowfall,weather_code,is_day,pressure_msl',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,snowfall_sum,wind_speed_10m_max,wind_gusts_10m_max,uv_index_max,sunrise,sunset,daylight_duration',
    timezone: zone,
    forecast_days: '7',
    past_hours: '3',
    forecast_hours: '14',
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

// ---------- radar (RainViewer) ----------
// Free for personal use; past two hours in 10-minute frames, zoom 7 at most,
// Universal Blue colours, 100 requests per minute per IP. Frames and tiles are
// cached here and shared by every TV, so the house stays well under the limit.
let radarIndex = null;
const tileCache = new Map(); // url -> { at, type, body }
export async function radarFrames() {
  if (radarIndex && Date.now() - radarIndex.at < 5 * 60e3) return radarIndex.data;
  const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
  if (!res.ok) throw new Error(`RainViewer ${res.status}`);
  const j = await res.json();
  const data = { host: j.host, frames: (j.radar?.past || []).map((f) => ({ time: f.time * 1000, path: f.path })) };
  radarIndex = { at: Date.now(), data };
  return data;
}
// One map or radar tile, fetched once and kept for a while.
export async function cachedTile(url, maxAgeMs) {
  const hit = tileCache.get(url);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit;
  const res = await fetch(url, { headers: { 'User-Agent': 'RabbitEars (self-hosted, personal use)' } });
  if (!res.ok) throw new Error(`tile ${res.status}`);
  const entry = { at: Date.now(), type: res.headers.get('content-type') || 'image/png', body: Buffer.from(await res.arrayBuffer()) };
  tileCache.set(url, entry);
  if (tileCache.size > 400) tileCache.delete(tileCache.keys().next().value);
  return entry;
}
