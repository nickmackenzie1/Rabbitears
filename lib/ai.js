// Optional tidy-up by the local Ollama model: drops tapes that don't belong
// on a channel and rewrites messy Archive titles into guide-friendly ones.
// Everything fails soft: if Ollama is off or confused, the tapes pass through.

const URL_BASE = (process.env.OLLAMA_URL || 'http://host.containers.internal:11434').replace(/\/$/, '');
const MODEL = process.env.OLLAMA_MODEL || 'qwen3:8b';
const ENABLED = !/^(0|off|false|no)$/i.test(process.env.AI || 'on');
const BATCH = 12;

export const aiInfo = { enabled: ENABLED, url: URL_BASE, model: MODEL };

async function ask(system, user, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${URL_BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        model: MODEL,
        stream: false,
        think: false,
        format: 'json',
        options: { temperature: 0.2, num_ctx: 8192 },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}`);
    const body = await res.json();
    return JSON.parse(body.message?.content || '{}');
  } finally {
    clearTimeout(timer);
  }
}

export async function aiAvailable() {
  if (!ENABLED) return false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${URL_BASE}/api/tags`, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

const SYSTEM = `You curate a fake retro TV channel built from Internet Archive uploads.
For each item decide if it belongs on the channel and give it a clean TV-guide title.
KEEP: recordings taped off real TV broadcasts, ideally with original commercials, bumpers or station IDs, that fit the channel.
DROP: things that don't fit the channel, retail VHS or DVD rips with no broadcast content, reaction or review videos, video game footage, music-only uploads, trailers, home movies, anything that is mostly not TV.
When unsure, keep it.
Titles: short and human, like "WGN Saturday Cartoons · Oct '94" or "MuchMusic Countdown · 1996". Use the network and date when the text gives them. No file names, no "VHS rip", no "part 2 of 3", no quotes.
Blurb: one plain sentence (max 15 words) for the guide about what's on the tape. Don't invent details that aren't in the text.
Reply with JSON only: {"items":[{"i":0,"keep":true,"title":"...","blurb":"..."}]} with one entry per item, same i values.`;

// items: [{ id, itemTitle, desc, year }] (one per Archive item)
// Returns Map id -> { keep, title, blurb }
export async function reviewItems(channel, items, log = console.log) {
  const out = new Map();
  for (let start = 0; start < items.length; start += BATCH) {
    const batch = items.slice(start, start + BATCH);
    const user =
      `Channel: ${channel.name}. ${channel.blurb || ''}\n\nItems:\n` +
      batch
        .map((it, i) => `${i}. title: ${it.itemTitle}\n   year: ${it.year || 'unknown'}\n   description: ${it.desc || '(none)'}`)
        .join('\n');
    try {
      const reply = await ask(SYSTEM, user);
      for (const r of reply.items || []) {
        const it = batch[Number(r.i)];
        if (!it) continue;
        out.set(it.id, {
          keep: r.keep !== false,
          title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 80) : null,
          blurb: typeof r.blurb === 'string' ? r.blurb.trim().slice(0, 140) : '',
        });
      }
    } catch (err) {
      log(`[ai] ${channel.name}: batch at ${start} skipped (${err.message})`);
    }
  }
  return out;
}

// Applies verdicts to a channel's tapes. Previous verdicts (by item id) are
// reused so a weekly refresh only asks about new uploads.
export async function curateTapes(channel, tapes, previous = {}, log = console.log) {
  const verdicts = new Map(Object.entries(previous));
  const items = [];
  const seen = new Set();
  for (const t of tapes) {
    if (seen.has(t.id) || verdicts.has(t.id)) continue;
    seen.add(t.id);
    items.push({ id: t.id, itemTitle: t.itemTitle || t.title, desc: t.desc, year: t.year });
  }
  if (items.length) {
    log(`[ai] ${channel.name}: reviewing ${items.length} new items with ${MODEL}…`);
    for (const [id, v] of await reviewItems(channel, items, log)) verdicts.set(id, v);
  }

  const kept = [];
  for (const t of tapes) {
    const v = verdicts.get(t.id);
    if (v && !v.keep) continue;
    const clean = v?.title;
    kept.push({
      ...t,
      title: clean ? (t.part ? `${clean} — ${t.part}` : clean) : t.title,
      blurb: v?.blurb || '',
    });
  }

  // Never let the filter empty a channel: if it dropped almost everything,
  // it probably misread the channel, so keep the lot (with clean titles).
  const keptItems = new Set(kept.map((t) => t.id)).size;
  const allItems = new Set(tapes.map((t) => t.id)).size;
  let result = kept;
  if (allItems >= 5 && keptItems < Math.max(2, allItems * 0.1)) {
    log(`[ai] ${channel.name}: filter kept only ${keptItems}/${allItems}; ignoring drops`);
    result = tapes.map((t) => {
      const v = verdicts.get(t.id);
      return { ...t, title: v?.title ? (t.part ? `${v.title} — ${t.part}` : v.title) : t.title, blurb: v?.blurb || '' };
    });
  } else {
    log(`[ai] ${channel.name}: kept ${keptItems} of ${allItems} items`);
  }
  return { tapes: result, verdicts: Object.fromEntries(verdicts) };
}
