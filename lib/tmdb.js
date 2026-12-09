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

// ---------- channel logos ----------
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const pickLogo = (logos) =>
  (logos || [])
    .filter((l) => !l.iso_639_1 || l.iso_639_1 === 'en')
    .sort((a, b) => (b.file_path?.endsWith('.svg') ? 1 : 0) - (a.file_path?.endsWith('.svg') ? 1 : 0) || (b.vote_average || 0) - (a.vote_average || 0))[0];

// A show's own title logo ("Rugrats", "Bob's Burgers").
export async function showLogoUrl(show, key) {
  const d = await get('/search/tv', key, { query: show });
  const hit = (d.results || []).find((r) => norm(r.name) === norm(show)) || (d.results || [])[0];
  if (!hit) return null;
  const img = await get(`/tv/${hit.id}/images`, key, { include_image_language: 'en,null' });
  const logo = pickLogo(img.logos);
  return logo ? `${IMG}original${logo.file_path}` : null;
}

// TMDB can't search networks by name, so find one through a show that aired on it.
export async function networkIdFromShows(network, shows, key) {
  const want = norm(network);
  for (const show of shows || []) {
    const d = await get('/search/tv', key, { query: show });
    const hit = (d.results || []).find((r) => norm(r.name) === norm(show)) || (d.results || [])[0];
    if (!hit) continue;
    const tv = await get(`/tv/${hit.id}`, key);
    const n = (tv.networks || []).find((x) => norm(x.name) === want) || (tv.networks || []).find((x) => norm(x.name).startsWith(want) || want.startsWith(norm(x.name)));
    if (n) return n.id;
  }
  return null;
}

// Last try: a company of the same name (many channels are listed as companies too).
export async function companyLogoUrl(name, key) {
  const d = await get('/search/company', key, { query: name });
  const hit = (d.results || []).find((r) => norm(r.name) === norm(name) && r.logo_path);
  return hit ? `${IMG}original${hit.logo_path}` : null;
}
