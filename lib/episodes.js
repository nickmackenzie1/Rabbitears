// Working out which show and episode a tape is, from what Ollama noted and
// from the title and description themselves.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const pad = (n) => String(n).padStart(2, '0');
const yr = (y) => (y < 100 ? (y < 30 ? 2000 + y : 1900 + y) : y);
const okDate = (y, m, d) => y >= 1940 && y <= 2030 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

// "S02E14", "2x14", "Season 2 Episode 14", "1994-12-09", "December 9, 1994", "12/9/94"
export function parseEpisode(text) {
  const t = String(text || '');
  const out = {};
  let m = /\bS(\d{1,2})\s*E(\d{1,3})\b/i.exec(t) || /\b(\d{1,2})x(\d{2,3})\b/.exec(t) || /season\s*(\d{1,2})\D{1,12}episode\s*(\d{1,3})/i.exec(t);
  if (m) {
    out.season = Number(m[1]);
    out.episode = Number(m[2]);
  }
  if ((m = /\b(19[4-9]\d|20[0-2]\d)-(\d{2})-(\d{2})\b/.exec(t)) && okDate(+m[1], +m[2], +m[3])) out.airdate = `${m[1]}-${m[2]}-${m[3]}`;
  else if ((m = new RegExp(`\\b(${MONTHS.join('|')})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(19[4-9]\\d|20[0-2]\\d)\\b`, 'i').exec(t))) {
    const mo = MONTHS.indexOf(m[1].toLowerCase()) + 1;
    if (okDate(+m[3], mo, +m[2])) out.airdate = `${m[3]}-${pad(mo)}-${pad(m[2])}`;
  } else if ((m = /\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(t))) {
    const y = yr(+m[3]);
    if (okDate(y, +m[1], +m[2])) out.airdate = `${y}-${pad(m[1])}-${pad(m[2])}`;
  }
  return out;
}

// The show's name: what Ollama said, else the start of the title with the
// episode markers, dates and network clutter taken off.
export function showName(title, meta) {
  if (meta?.show) return meta.show;
  return String(title || '')
    .split(' · ')[0]
    .replace(/\bS\d{1,2}\s*E\d{1,3}\b.*$/i, '')
    .replace(/\b\d{1,2}x\d{2,3}\b.*$/, '')
    .replace(/\bseason\s*\d+.*$/i, '')
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .replace(/\b(19|20)\d\d\b.*$/, '')
    .replace(/\s+[-–—:]\s*$/, '')
    .trim();
}

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|a|an)\b/g, ' ').trim();

// How well two names match, 0 to 1 (word overlap, both ways).
export function nameScore(a, b) {
  const A = new Set(norm(a).split(' ').filter(Boolean));
  const B = new Set(norm(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return Math.min(both / A.size, both / B.size);
}

// TV history from Wikipedia's "on this day": keep the television ones.
const TV_WORDS = /\b(television|televised|tv|broadcast|broadcasts|aired|airs|premiere[sd]?|debut(s|ed)?|sitcom|cartoon|animated series|episode|series|show|network|channel|mtv|nbc|cbs|abc|cbc|ctv|pbs|fox|hbo|nickelodeon|ytv|teletoon|muchmusic|saturday night live)\b/i;
export function tvEvents(events, { from = 1940, to = 2010 } = {}) {
  return (events || [])
    .filter((e) => e.year >= from && e.year <= to && TV_WORDS.test(e.text || ''))
    .map((e) => ({ year: e.year, text: String(e.text).replace(/\s+/g, ' ').trim().slice(0, 260), page: e.pages?.[0]?.content_urls?.desktop?.page || null }))
    .sort((a, b) => a.year - b.year);
}
