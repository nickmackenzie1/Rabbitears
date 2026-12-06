// Environment Canada watches and warnings for one place, from its Atom feed.
const cache = new Map();

const decode = (s) =>
  String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const text = (s) => decode(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

export function parseAlerts(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const term = (e.match(/<category[^>]*term="([^"]*)"/) || [])[1] || '';
    if (!/warnings and watches/i.test(term)) continue;
    const title = text((e.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1]);
    if (!title || /^no watches or warnings/i.test(title) || /\bended\b/i.test(title)) continue;
    const summary = text((e.match(/<summary[^>]*>([\s\S]*?)<\/summary>/) || [])[1]).slice(0, 400);
    const updated = (e.match(/<updated>([^<]*)<\/updated>/) || [])[1] || null;
    out.push({ title, summary, updated });
  }
  return out;
}

export async function getAlerts(feed) {
  if (!feed) return [];
  const hit = cache.get(feed);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.data;
  try {
    const res = await fetch(feed, { headers: { 'User-Agent': 'RabbitEars/0.3 (self-hosted)' } });
    if (!res.ok) throw new Error(`alerts ${res.status}`);
    const data = parseAlerts(await res.text());
    cache.set(feed, { at: Date.now(), data });
    return data;
  } catch (err) {
    if (hit) return hit.data;
    throw err;
  }
}
