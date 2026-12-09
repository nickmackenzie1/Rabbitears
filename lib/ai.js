// Optional tidy-up by the local Ollama model: drops tapes that don't belong
// on a channel and rewrites messy Archive titles into guide-friendly ones.
// Everything fails soft: if Ollama is off or confused, the tapes pass through.

const URL_BASE = (process.env.OLLAMA_URL || 'http://host.containers.internal:11434').replace(/\/$/, '');
const MODEL = process.env.OLLAMA_MODEL || 'qwen3:8b';
const ENABLED = !/^(0|off|false|no)$/i.test(process.env.AI || 'on');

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

// Bump when the review prompt changes in a way worth re-reviewing every tape for.
export const AI_VERSION = 2;

const SYSTEM = `You curate a fake retro TV channel built from Internet Archive uploads.
Each entry is one programme. Some uploads hold several programmes (several movies, episodes or ads on one tape); those entries list the upload's title, then the PART: that one programme's file name and its position in the upload.
For each entry decide if it belongs on the channel, and give it a TV-guide title and a blurb.
KEEP: recordings taped off real TV broadcasts, ideally with original commercials, bumpers or station IDs, that fit the channel.
DROP: things that don't fit the channel, retail VHS or DVD rips with no broadcast content, reaction or review videos, video game footage, music-only uploads, trailers, home movies, anything that is mostly not TV.
When unsure, keep it.
TITLE: the name of THIS programme, short and human, then the network and/or date when known: "Daughter of the Mind · ABC Movie of the Week · Dec 1969", "WGN Saturday Cartoons · Oct '94". For a part, work out which programme it is from the part name and the description (descriptions often list every part); never just repeat the upload's title. No file names, no underscores, no "VHS rip", no "part 2 of 3", no quotes.
BLURB: one specific sentence, at most 22 words, about what is on THIS tape: the programme, who's in it or what happens if the description says, the network, station or date, and any ads, bumpers or news breaks mentioned. Never generic filler like "historical context", "classic programming" or "a look back". Use only what the text says; if it says little, keep the blurb short.
ALSO, when the text says so (never guess): kind = series | movie | special | cartoons | news | music | commercials | other; show = the series' name for an episode of a TV series; season and episode numbers; episodeTitle; airdate as YYYY-MM-DD when the full date is given.
Reply with JSON only: {"items":[{"i":0,"keep":true,"title":"...","blurb":"...","kind":"series","show":"...","season":2,"episode":14,"episodeTitle":"...","airdate":"1994-12-09"}]} with one entry per programme, same i values; leave out any of the last six you don't know.`;

const BATCH = 8;

// Shown to Ollama for one programme.
function describe(it, i) {
  const lines = [`${i}. upload: ${it.itemTitle}`];
  if (it.part) lines.push(`   part: ${it.part}${it.partCount ? ` (${it.partNo} of ${it.partCount} in this upload)` : ''}`);
  lines.push(`   year: ${it.year || 'unknown'}`);
  lines.push(`   description: ${(it.desc || '(none)').slice(0, it.part ? 1200 : 500)}`);
  return lines.join('\n');
}

// items: [{ key, itemTitle, part, partNo, partCount, desc, year }] (one per programme)
// Returns Map key -> { keep, title, blurb }
export async function reviewItems(channel, items, log = console.log, taste = null, onProgress = null) {
  const out = new Map();
  const hints = taste && (taste.liked.length || taste.disliked.length)
    ? `\nThe family's votes on this channel so far. Lean toward tapes like the liked ones and away from the disliked ones:\nLiked: ${taste.liked.slice(0, 12).join('; ') || 'none'}\nDisliked: ${taste.disliked.slice(0, 12).join('; ') || 'none'}\n`
    : '';
  for (let start = 0; start < items.length; start += BATCH) {
    const batch = items.slice(start, start + BATCH);
    onProgress?.(start, items.length);
    const user = `Channel: ${channel.name}. ${channel.blurb || ''}\n${hints}\nProgrammes:\n` + batch.map(describe).join('\n');
    try {
      const reply = await ask(SYSTEM, user);
      for (const r of reply.items || []) {
        const it = batch[Number(r.i)];
        if (!it) continue;
        const meta = {};
        if (typeof r.kind === 'string') meta.kind = r.kind.toLowerCase().slice(0, 20);
        if (typeof r.show === 'string' && r.show.trim()) meta.show = r.show.trim().slice(0, 80);
        if (Number.isInteger(r.season) && r.season > 0 && r.season < 100) meta.season = r.season;
        if (Number.isInteger(r.episode) && r.episode > 0 && r.episode < 1000) meta.episode = r.episode;
        if (typeof r.episodeTitle === 'string' && r.episodeTitle.trim()) meta.episodeTitle = r.episodeTitle.trim().slice(0, 100);
        if (typeof r.airdate === 'string' && /^(19|20)\d\d-\d\d-\d\d$/.test(r.airdate)) meta.airdate = r.airdate;
        out.set(it.key, {
          meta,
          keep: r.keep !== false,
          title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 90) : null,
          blurb: typeof r.blurb === 'string' ? r.blurb.trim().slice(0, 180) : '',
        });
      }
    } catch (err) {
      log(`[ai] ${channel.name}: batch at ${start} skipped (${err.message})`);
    }
  }
  return out;
}

// Without Ollama, a part's title is its own file name, tidied, rather than
// the upload's title glued to the raw file name.
export function plainTitle(t) {
  if (!t.part) return t.itemTitle || t.title;
  const name = String(t.part).replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return name.length > 3 ? name : `${t.itemTitle} (${t.part})`;
}

// Each programme's key: its file. Previous verdicts are reused so a weekly
// refresh only asks about new uploads.
const keyOf = (t) => t.url;

export async function curateTapes(channel, tapes, previous = {}, log = console.log, taste = null, onProgress = null) {
  const verdicts = new Map(Object.entries(previous));
  // Number the parts within each upload, so Ollama knows "3 of 5".
  const parts = new Map();
  for (const t of tapes) if (t.part) parts.set(t.id, (parts.get(t.id) || 0) + 1);
  const seenInItem = new Map();
  const items = [];
  for (const t of tapes) {
    const partNo = t.part ? (seenInItem.set(t.id, (seenInItem.get(t.id) || 0) + 1), seenInItem.get(t.id)) : null;
    if (verdicts.has(keyOf(t))) continue;
    items.push({ key: keyOf(t), itemTitle: t.itemTitle || t.title, part: t.part || null, partNo, partCount: t.part ? parts.get(t.id) : null, desc: t.desc, year: t.year });
  }
  if (items.length) {
    log(`[ai] ${channel.name}: reviewing ${items.length} new programmes with ${MODEL}…`);
    for (const [k, v] of await reviewItems(channel, items, log, taste, onProgress)) verdicts.set(k, v);
    onProgress?.(items.length, items.length);
  }

  const apply = (t) => {
    const v = verdicts.get(keyOf(t));
    return { ...t, title: v?.title || plainTitle(t), blurb: v?.blurb || '', ...(v?.meta && Object.keys(v.meta).length ? { meta: v.meta } : {}) };
  };
  const kept = tapes.filter((t) => verdicts.get(keyOf(t))?.keep !== false).map(apply);

  // Never let the filter empty a channel: if it dropped almost everything,
  // it probably misread the channel, so keep the lot (with clean titles).
  let result = kept;
  if (tapes.length >= 5 && kept.length < Math.max(2, tapes.length * 0.1)) {
    log(`[ai] ${channel.name}: filter kept only ${kept.length}/${tapes.length}; ignoring drops`);
    result = tapes.map(apply);
  } else {
    log(`[ai] ${channel.name}: kept ${kept.length} of ${tapes.length} programmes`);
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

// ---------- weather forecaster ----------
const FORECAST_SYSTEM = `You are the forecaster for a small Canadian TV station's local weather channel.
Write today's, tonight's and tomorrow's forecast in the classic Environment Canada style: short sentences, conditions first, then amounts, wind, temperatures. Example: "Periods of snow. Amount 5 to 10 cm. Wind west 30 km/h gusting to 50. High minus 4. Wind chill minus 15 this morning."
Use ONLY the numbers given. Say temperatures as words with "minus"/"plus" (High minus 4, Low plus 2). At most 30 words each.
You may mention Lake Ontario or lake-effect snow only when snow is expected AND the wind is from the west, northwest or southwest.
Reply with JSON only: {"today":"...","tonight":"...","tomorrow":"..."}`;

export async function writeForecastScript(w) {
  const facts = {
    place: w.place,
    now: w.current,
    next12h: w.hourly.slice(0, 12).map((h) => ({ hour: h.hour, temp: h.temp, pop: h.pop, snow_cm: h.snow, precip_mm: h.precip, sky: h.icon })),
    today: w.days[0],
    tomorrow: w.days[1],
  };
  const r = await ask(FORECAST_SYSTEM, JSON.stringify(facts), 90000);
  const ok = (x) => typeof x === 'string' && x.trim().length > 5;
  if (!ok(r.today) || !ok(r.tonight) || !ok(r.tomorrow)) throw new Error('incomplete forecast');
  return { today: r.today.trim().slice(0, 240), tonight: r.tonight.trim().slice(0, 240), tomorrow: r.tomorrow.trim().slice(0, 240) };
}
