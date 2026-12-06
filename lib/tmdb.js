// TMDB (themoviedb.org): posters, plot summaries and network logos, with your own API key.
const IMG = 'https://image.tmdb.org/t/p/';
export const tmdbStats = { calls: 0, errors: 0 };

async function get(path, key, params = {}) {
  const long = key.length > 40; // a v4 "read access token" vs a v3 API key
  const qs = new URLSearchParams(long ? params : { ...params, api_key: key });
  tmdbStats.calls++;
  const res = await fetch(`https://api.themoviedb.org/3${path}?${qs}`, { headers: long ? { Authorization: `Bearer ${key}` } : {} });
  if (!res.ok) {
    tmdbStats.errors++;
    throw new Error(`TMDB ${res.status}`);
  }
  return res.json();
}

// "Kolchak · ABC Movie of the Week · Jan 1972" -> { query: "Kolchak", year: 1972 }
export function searchTerms(title, year) {
  const first = String(title).split(' · ')[0].replace(/^(movie|tv|show):\s*/i, '').replace(/\(\d{4}\)/, '').trim();
  const y = Number(String(year || '').match(/(19|20)\d\d/)?.[0] || String(title).match(/\b(19[3-9]\d|20[0-2]\d)\b/)?.[0]) || null;
  return { query: first, year: y };
}

export async function lookup(title, year, key) {
  const { query, year: y } = searchTerms(title, year);
  if (query.length < 2) return null;
  const data = await get('/search/multi', key, { query, include_adult: 'false', ...(y ? { year: String(y) } : {}) });
  const hit = (data.results || []).find((r) => (r.media_type === 'movie' || r.media_type === 'tv') && (r.poster_path || r.overview));
  if (!hit) return null;
  return {
    tmdbId: hit.id,
    media: hit.media_type,
    name: hit.title || hit.name,
    year: (hit.release_date || hit.first_air_date || '').slice(0, 4) || null,
    overview: (hit.overview || '').slice(0, 600),
    poster: hit.poster_path ? `${IMG}w342${hit.poster_path}` : null,
  };
}

export async function networkLogoUrl(networkId, key) {
  const data = await get(`/network/${Number(networkId)}/images`, key);
  const logo = (data.logos || []).sort((a, b) => (b.file_type === '.svg') - (a.file_type === '.svg') || b.vote_average - a.vote_average)[0];
  return logo ? `${IMG}original${logo.file_path}` : null;
}
