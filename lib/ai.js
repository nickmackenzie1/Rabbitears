// Optional tidy-up by the local Ollama model: drops tapes that don't belong
// on a channel and rewrites messy Archive titles into guide-friendly ones.
// Everything fails soft: if Ollama is off or confused, the tapes pass through.

const URL_BASE = (process.env.OLLAMA_URL || 'http://host.containers.internal:11434').replace(/\/$/, '');
const MODEL = process.env.OLLAMA_MODEL || 'qwen3:8b';
const ENABLED = !/^(0|off|false|no)$/i.test(process.env.AI || 'on');
const BATCH = 12;

export const aiInfo = { enabled: ENABLED, url: URL_BASE, model: MODEL };
export const aiStats = { calls: 0, ms: 0, errors: 0, reachable: null, lastError: null };

export async function ask(system, user, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  aiStats.calls++;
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
  } catch (err) {
    aiStats.errors++;
    aiStats.lastError = String(err.message || err).slice(0, 200);
    throw err;
  } finally {
    aiStats.ms += Date.now() - t0;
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
    aiStats.reachable = res.ok;
    return res.ok;
  } catch {
    aiStats.reachable = false;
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
export async function reviewItems(channel, items, log = console.log, taste = null, onProgress = null) {
  const out = new Map();
  const hints = taste && (taste.liked.length || taste.disliked.length)
    ? `\nThe family's votes on this channel so far. Lean toward tapes like the liked ones and away from the disliked ones:\nLiked: ${taste.liked.slice(0, 12).join('; ') || 'none'}\nDisliked: ${taste.disliked.slice(0, 12).join('; ') || 'none'}\n`
    : '';
  for (let start = 0; start < items.length; start += BATCH) {
    const batch = items.slice(start, start + BATCH);
    onProgress?.(start, items.length);
    const user =
      `Channel: ${channel.name}. ${channel.blurb || ''}\n${hints}\nItems:\n` +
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
export async function curateTapes(channel, tapes, previous = {}, log = console.log, taste = null, onProgress = null) {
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
    for (const [id, v] of await reviewItems(channel, items, log, taste, onProgress)) verdicts.set(id, v);
    onProgress?.(items.length, items.length);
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


// ---------- pop-up facts ----------
const FACTS_SYSTEM = `You write pop-up trivia bubbles for an old TV recording, like the show Pop-Up Video.
Use ONLY facts stated in the text you are given. Never add outside knowledge, guesses or jokes about things not in the text.
Write up to 4 bubbles, each at most 14 words, plain and friendly. If the text has fewer real facts, write fewer bubbles, or none.
Reply with JSON only: {"facts":["...","..."]}`;

export async function writeFacts(tape) {
  const text = [tape.title, tape.year ? `Year: ${tape.year}` : '', tape.desc || ''].filter(Boolean).join('\n');
  if (!tape.desc || tape.desc.length < 40) return [];
  const reply = await ask(FACTS_SYSTEM, text, 60000);
  return (reply.facts || [])
    .filter((f) => typeof f === 'string' && f.trim())
    .map((f) => f.trim().slice(0, 120))
    .slice(0, 4);
}

// ---------- announcer ----------
const ANNOUNCER_SYSTEM = `You are the booth announcer for a small 1990s TV station. Write ONE line to be read aloud.
Warm, upbeat, classic network voice. At most 25 words. Use only the details given; don't invent plot, actors or facts.
Say times the way an announcer would ("at nine", "next"). No hashtags, no emoji, no stage directions.
Reply with JSON only: {"line":"..."}`;

export async function writeAnnouncerLine(prompt) {
  const reply = await ask(ANNOUNCER_SYSTEM, prompt, 45000);
  const line = typeof reply.line === 'string' ? reply.line.trim() : '';
  return line.slice(0, 220);
}

// ---------- channels from words ----------
const QUERY_GUIDE = `Channels are built from Internet Archive advanced-search queries over uploaded off-air TV recordings.
Query syntax: words and "quoted phrases" with AND / OR / parentheses; year:[1990 TO 1995] for a year range; subject:(commercials) for ads.
Good queries name shows, networks or kinds of broadcast, and add (commercials OR broadcast OR "off air" OR vhs) so they find recordings taped off TV.
Examples:
- "saturday morning" AND (commercials OR "with commercials") AND year:[1992 TO 2000]
- (MuchMusic OR "Much Music") AND (vhs OR commercials OR recording OR broadcast)
- (christmas OR holiday) AND (commercials OR broadcast OR "off air" OR vhs OR special) AND year:[1980 TO 2002]
Keep queries simple; very narrow queries find nothing.`;

const SENTENCE_SYSTEM = `You set up channels for a retro cable TV box.
${QUERY_GUIDE}
Turn the request into one channel. call is 2-5 capital letters. blurb is one short sentence. minMinutes is 5 for short clips, 20 for shows, 60 for movies.
adsQuery finds commercials from the same years (use subject:(commercials) and a year range), or "" if years don't matter.
Reply with JSON only: {"name":"...","call":"...","blurb":"...","query":"...","minMinutes":20,"adsQuery":"..."}`;

export async function channelFromSentence(sentence) {
  const reply = await ask(SENTENCE_SYSTEM, sentence, 90000);
  if (!reply.query || !reply.name) throw new Error('the model did not return a channel');
  return {
    name: String(reply.name).slice(0, 40),
    call: String(reply.call || reply.name).replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 5) || 'NEW',
    blurb: String(reply.blurb || '').slice(0, 140),
    query: String(reply.query).slice(0, 500),
    minMinutes: Math.min(90, Math.max(1, Number(reply.minMinutes) || 15)),
    adsQuery: reply.adsQuery ? String(reply.adsQuery).slice(0, 300) : '',
  };
}

const IDEAS_SYSTEM = `You programme a retro cable TV box. You'll get the channels it has and a sample of tape titles found on the Internet Archive.
${QUERY_GUIDE}
Suggest up to 5 NEW channels the family would enjoy that the current lineup doesn't already cover, based on patterns you see in the titles (a show, network, era, holiday or kind of programme that comes up a lot).
For each: name, call (2-5 capital letters), blurb (one short sentence), query, minMinutes, and why (one sentence naming what you noticed).
Reply with JSON only: {"ideas":[{"name":"...","call":"...","blurb":"...","query":"...","minMinutes":20,"why":"..."}]}`;

export async function suggestChannels(existing, titles) {
  const user = `Current channels:\n${existing.map((c) => `- ${c.name}: ${c.blurb || ''}`).join('\n')}\n\nSample titles:\n${titles.map((t) => `- ${t}`).join('\n')}`;
  const reply = await ask(IDEAS_SYSTEM, user, 180000);
  return (reply.ideas || [])
    .filter((i) => i && i.name && i.query)
    .slice(0, 5)
    .map((i) => ({
      name: String(i.name).slice(0, 40),
      call: String(i.call || i.name).replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 5) || 'NEW',
      blurb: String(i.blurb || '').slice(0, 140),
      query: String(i.query).slice(0, 500),
      minMinutes: Math.min(90, Math.max(1, Number(i.minMinutes) || 15)),
      why: String(i.why || '').slice(0, 200),
    }));
}
