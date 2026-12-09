// A logo pack: an Internet Archive item full of channel logos that you point the
// box at (Settings → Station logos). Files are matched to channels by name, like
// "CA - YTV.png" or "CA - MUCH MUSIC.png". Canadian and US files win ties.
const packs = new Map(); // id -> { at, files }

export const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const REGION = { ca: 4, can: 4, 'ca local': 3, us: 3, usa: 3, '': 1 };

export function parseName(file) {
  const stem = file.replace(/\.[a-z0-9]+$/i, '');
  const m = stem.match(/^([A-Za-z]{2,6}(?: [A-Za-z]{2,6})?)\s*-\s*(.+)$/);
  return m ? { region: m[1].trim().toLowerCase(), label: m[2].trim() } : { region: '', label: stem.trim() };
}

export async function packFiles(id, fetchImpl = fetch) {
  const hit = packs.get(id);
  if (hit && Date.now() - hit.at < 864e5) return hit.files;
  const res = await fetchImpl(`https://archive.org/metadata/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`Archive ${res.status}`);
  const data = await res.json();
  const files = (data.files || [])
    .map((f) => f.name)
    .filter((n) => /\.(png|svg|webp|jpe?g)$/i.test(n) && !/_thumb\.jpg$/i.test(n))
    .map((name) => ({ name, ...parseName(name.split('/').pop()) }));
  if (!files.length) throw new Error('no images in that item');
  packs.set(id, { at: Date.now(), files });
  return files;
}

// Best file for any of the names (network first, then the channel's own name).
export function matchFile(files, names) {
  let best = null;
  names.filter(Boolean).forEach((n, rank) => {
    const want = norm(n);
    if (want.length < 2) return;
    for (const f of files) {
      const have = norm(f.label);
      const exact = have === want ? 2 : have.replace(/s$/, '') === want.replace(/s$/, '') ? 1 : 0;
      if (!exact) continue;
      const score = exact * 100 + (REGION[f.region] ?? 0) * 10 - rank * 50 - (/\d$/.test(have) && !/\d$/.test(want) ? 5 : 0);
      if (!best || score > best.score) best = { ...f, score };
    }
  });
  return best;
}

export async function packLogoUrl(id, names, fetchImpl = fetch) {
  const f = matchFile(await packFiles(id, fetchImpl), names);
  return f ? { url: `https://archive.org/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`, file: f.name } : null;
}
