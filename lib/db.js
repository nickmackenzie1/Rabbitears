// Everything the box remembers, in one SQLite file (data/rabbitears.db).
// channels.json stays a plain file: it's your settings, meant for editing.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS channel_cache (
  channel_id TEXT PRIMARY KEY, built_at INTEGER, sig TEXT, data TEXT
);
-- Every programme any channel has found: what On Demand browses and searches.
CREATE TABLE IF NOT EXISTS library (
  url TEXT PRIMARY KEY, item_id TEXT, channel_id TEXT, title TEXT, blurb TEXT,
  description TEXT, year TEXT, duration REAL, added_at INTEGER, seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS library_channel ON library(channel_id, title);
CREATE TABLE IF NOT EXISTS my_tapes (
  url TEXT PRIMARY KEY, item_id TEXT, title TEXT, blurb TEXT, duration REAL, from_channel TEXT, taped_at INTEGER
);
CREATE TABLE IF NOT EXISTS ratings (
  url TEXT PRIMARY KEY, title TEXT, channel_id TEXT, up INTEGER DEFAULT 0, down INTEGER DEFAULT 0, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS facts (url TEXT PRIMARY KEY, facts TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS ideas (id TEXT PRIMARY KEY, data TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS enrich (url TEXT PRIMARY KEY, data TEXT, at INTEGER);
-- TVmaze episode matches per programme ({} = looked, nothing found).
CREATE TABLE IF NOT EXISTS episodes (url TEXT PRIMARY KEY, data TEXT, at INTEGER);
-- Cached answers from outside services (TVmaze shows, Wikipedia pages…).
CREATE TABLE IF NOT EXISTS lookups (key TEXT PRIMARY KEY, data TEXT, at INTEGER);
-- On Demand: where you stopped in each programme.
CREATE TABLE IF NOT EXISTS watch_history (
  url TEXT PRIMARY KEY, position REAL, duration REAL, watched_at INTEGER
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, kind TEXT, label TEXT, channel_id TEXT, state TEXT, step TEXT,
  done INTEGER, total INTEGER, started_at INTEGER, finished_at INTEGER, error TEXT, summary TEXT, log TEXT
);
CREATE INDEX IF NOT EXISTS jobs_finished ON jobs(finished_at);
`;

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'rabbitears.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  // Added later: what Ollama worked out about each programme (show, season, episode, air date…).
  try {
    db.exec('ALTER TABLE library ADD COLUMN meta TEXT');
  } catch {}

  const q = (sql) => db.prepare(sql);
  const json = (s, d = null) => {
    try {
      return s == null ? d : JSON.parse(s);
    } catch {
      return d;
    }
  };
  const tx = (fn) => {
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  const st = {
    cacheGet: q('SELECT built_at, sig, data FROM channel_cache WHERE channel_id = ?'),
    cacheMeta: q('SELECT channel_id, built_at FROM channel_cache'),
    cacheSet: q('INSERT OR REPLACE INTO channel_cache (channel_id, built_at, sig, data) VALUES (?, ?, ?, ?)'),
    libUpsert: q(`INSERT INTO library (url, item_id, channel_id, title, blurb, description, year, duration, added_at, seen_at, meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET channel_id = excluded.channel_id, title = excluded.title, blurb = excluded.blurb,
        description = excluded.description, year = excluded.year, duration = excluded.duration, seen_at = excluded.seen_at, meta = excluded.meta`),
    libGet: q('SELECT * FROM library WHERE url = ?'),
    tapesAll: q('SELECT * FROM my_tapes ORDER BY taped_at DESC'),
    tapesAdd: q('INSERT OR IGNORE INTO my_tapes (url, item_id, title, blurb, duration, from_channel, taped_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    tapesDel: q('DELETE FROM my_tapes WHERE item_id = ? OR url = ?'),
    ratingsAll: q('SELECT * FROM ratings'),
    ratingVote: q(`INSERT INTO ratings (url, title, channel_id, up, down, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET up = up + excluded.up, down = down + excluded.down, updated_at = excluded.updated_at`),
    ratingGet: q('SELECT * FROM ratings WHERE url = ?'),
    factsGet: q('SELECT facts FROM facts WHERE url = ?'),
    factsSet: q('INSERT OR REPLACE INTO facts (url, facts, created_at) VALUES (?, ?, ?)'),
    ideasAll: q('SELECT data FROM ideas ORDER BY created_at'),
    ideasDel: q('DELETE FROM ideas WHERE id = ?'),
    ideasClear: q('DELETE FROM ideas'),
    ideasAdd: q('INSERT OR REPLACE INTO ideas (id, data, created_at) VALUES (?, ?, ?)'),
    kvGet: q('SELECT value FROM kv WHERE key = ?'),
    kvSet: q('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)'),
    histSet: q('INSERT OR REPLACE INTO watch_history (url, position, duration, watched_at) VALUES (?, ?, ?, ?)'),
    histGet: q('SELECT * FROM watch_history WHERE url = ?'),
    histDel: q('DELETE FROM watch_history WHERE url = ?'),
    jobSave: q(`INSERT OR REPLACE INTO jobs (id, kind, label, channel_id, state, step, done, total, started_at, finished_at, error, summary, log)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    jobsRecent: q('SELECT * FROM jobs WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT ?'),
    jobsTrim: q('DELETE FROM jobs WHERE finished_at IS NOT NULL AND id NOT IN (SELECT id FROM jobs WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 500)'),
    jobsInterrupted: q("UPDATE jobs SET state = 'failed', error = 'interrupted by a restart', finished_at = ? WHERE finished_at IS NULL"),
  };

  const libRow = (r) => r && {
    url: r.url, itemId: r.item_id, channelId: r.channel_id, title: r.title, blurb: r.blurb || '',
    year: r.year || null, duration: r.duration, meta: json(r.meta, null), description: r.description || '',
  };

  const api = {
    raw: db,

    cache: {
      get(id) {
        const r = st.cacheGet.get(id);
        return r ? { builtAt: r.built_at, sig: r.sig, ...json(r.data, {}) } : null;
      },
      // Mark every channel's Ollama review as out of date (they re-review from the cache).
      forgetReviews() {
        for (const { channel_id } of db.prepare('SELECT channel_id FROM channel_cache').all()) {
          const c = api.cache.get(channel_id);
          if (c && c.aiVersion) api.cache.set(channel_id, { ...c, aiVersion: null });
        }
      },
      // When each channel was last gathered, without loading the tape lists.
      builtTimes: () => Object.fromEntries(st.cacheMeta.all().map((r) => [r.channel_id, r.built_at])),
      set(id, { builtAt = Date.now(), sig = '', ...data }) {
        st.cacheSet.run(id, builtAt, sig, JSON.stringify(data));
      },
    },

    library: {
      // Record a channel's programmes (not ads) so On Demand can find them.
      addTapes(channelId, tapes) {
        const now = Date.now();
        tx(() => {
          for (const t of tapes) {
            if (!t.url) continue;
            st.libUpsert.run(t.url, t.id || null, channelId, t.title || '', t.blurb || '', t.desc || '', t.year ? String(t.year) : null, t.duration || 0, now, now, t.meta ? JSON.stringify(t.meta) : null);
          }
        });
      },
      // Make a channel's library match its current tapes (drops ones it no longer has).
      syncChannel(channelId, tapes) {
        api.library.addTapes(channelId, tapes);
        const keep = new Set(tapes.map((t) => t.url));
        const del = db.prepare('DELETE FROM library WHERE url = ? AND channel_id = ?');
        tx(() => {
          for (const { url } of db.prepare('SELECT url FROM library WHERE channel_id = ?').all(channelId)) if (!keep.has(url)) del.run(url, channelId);
        });
      },
      get: (url) => libRow(st.libGet.get(url)),
      // Programmes per channel, newest-seen first, skipping thumbs-down ones.
      byChannel(channelId, { limit = 200, offset = 0 } = {}) {
        return q(`SELECT l.* FROM library l LEFT JOIN ratings r ON r.url = l.url
          WHERE l.channel_id = ? AND (r.url IS NULL OR r.down <= r.up) ORDER BY l.title COLLATE NOCASE LIMIT ? OFFSET ?`)
          .all(channelId, limit, offset).map(libRow);
      },
      counts() {
        return Object.fromEntries(q(`SELECT l.channel_id id, COUNT(*) n FROM library l LEFT JOIN ratings r ON r.url = l.url
          WHERE r.url IS NULL OR r.down <= r.up GROUP BY l.channel_id`).all().map((r) => [r.id, r.n]));
      },
      search(text, { limit = 60 } = {}) {
        const words = String(text).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
        if (!words.length) return [];
        const where = words.map(() => "(lower(l.title) LIKE ? OR lower(l.blurb) LIKE ? OR lower(l.description) LIKE ? OR l.year = ?)").join(' AND ');
        const args = words.flatMap((w) => [`%${w}%`, `%${w}%`, `%${w}%`, w]);
        return q(`SELECT l.* FROM library l LEFT JOIN ratings r ON r.url = l.url WHERE ${where}
          AND (r.url IS NULL OR r.down <= r.up) ORDER BY (lower(l.title) LIKE ?) DESC, l.title COLLATE NOCASE LIMIT ?`)
          .all(...args, `%${words[0]}%`, limit).map(libRow);
      },
      liked({ limit = 100 } = {}) {
        return q(`SELECT l.* FROM ratings r JOIN library l ON l.url = r.url WHERE r.up > r.down ORDER BY r.updated_at DESC LIMIT ?`)
          .all(limit).map(libRow);
      },
      // Newest arrivals first, skipping thumbs-down ones.
      newReleases({ limit = 60 } = {}) {
        return q(`SELECT l.* FROM library l LEFT JOIN ratings r ON r.url = l.url
          WHERE r.url IS NULL OR r.down <= r.up ORDER BY l.added_at DESC, l.title COLLATE NOCASE LIMIT ?`).all(limit).map(libRow);
      },
      allUrls: () => q('SELECT url FROM library ORDER BY url').all().map((r) => r.url),
      continueWatching({ limit = 30 } = {}) {
        return q(`SELECT l.*, h.position, h.duration AS hd FROM watch_history h JOIN library l ON l.url = h.url
          WHERE h.position > 60 AND h.position < h.duration - 120 ORDER BY h.watched_at DESC LIMIT ?`)
          .all(limit).map((r) => ({ ...libRow(r), position: r.position }));
      },
      total: () => q('SELECT COUNT(*) n FROM library').get().n,
    },

    myTapes: {
      all: () => st.tapesAll.all().map((r) => ({ id: r.item_id, title: r.title, blurb: r.blurb || '', url: r.url, duration: r.duration, from: r.from_channel, tapedAt: r.taped_at })),
      add: (t) => st.tapesAdd.run(t.url, t.id || null, t.title, t.blurb || '', t.duration || 0, t.from || '', Date.now()),
      remove: (id) => st.tapesDel.run(id, id),
    },

    ratings: {
      all() {
        return Object.fromEntries(st.ratingsAll.all().map((r) => [r.url, { title: r.title, channelId: r.channel_id, up: r.up, down: r.down, at: r.updated_at }]));
      },
      vote(url, { title, channelId }, vote) {
        st.ratingVote.run(url, title, channelId, vote === 'up' ? 1 : 0, vote === 'down' ? 1 : 0, Date.now());
        const r = st.ratingGet.get(url);
        return { title: r.title, channelId: r.channel_id, up: r.up, down: r.down, at: r.updated_at };
      },
    },

    facts: {
      get: (url) => json(st.factsGet.get(url)?.facts),
      set: (url, list) => st.factsSet.run(url, JSON.stringify(list), Date.now()),
    },

    kv: {
      get: (key) => json(st.kvGet.get(key)?.value),
      set: (key, value) => st.kvSet.run(key, JSON.stringify(value)),
    },

    ideas: {
      get() {
        return { generatedAt: Number(st.kvGet.get('ideas.generatedAt')?.value || 0), list: st.ideasAll.all().map((r) => json(r.data)) };
      },
      replace(list) {
        tx(() => {
          st.ideasClear.run();
          for (const i of list) st.ideasAdd.run(i.id, JSON.stringify(i), Date.now());
          st.kvSet.run('ideas.generatedAt', String(Date.now()));
        });
      },
      remove: (id) => st.ideasDel.run(id),
    },

    // TMDB matches per programme ({} = looked, nothing found).
    enrich: {
      get: (url) => json(db.prepare('SELECT data FROM enrich WHERE url = ?').get(url)?.data),
      set: (url, data) => db.prepare('INSERT OR REPLACE INTO enrich (url, data, at) VALUES (?, ?, ?)').run(url, JSON.stringify(data || {}), Date.now()),
      clear: () => db.exec('DELETE FROM enrich'),
      missing: (limit = 200) => db.prepare('SELECT l.url, l.title, l.year FROM library l LEFT JOIN enrich e ON e.url = l.url WHERE e.url IS NULL LIMIT ?').all(limit),
    },

    episodes: {
      get: (url) => json(db.prepare('SELECT data FROM episodes WHERE url = ?').get(url)?.data),
      set: (url, data) => db.prepare('INSERT OR REPLACE INTO episodes (url, data, at) VALUES (?, ?, ?)').run(url, JSON.stringify(data || {}), Date.now()),
      clear: () => db.exec('DELETE FROM episodes'),
      missing: (limit = 200) => db.prepare(`SELECT l.url, l.title, l.year, l.description, l.meta, l.channel_id FROM library l
        LEFT JOIN episodes e ON e.url = l.url WHERE e.url IS NULL LIMIT ?`).all(limit).map((r) => ({ ...r, meta: json(r.meta, null) })),
    },

    lookups: {
      get(key, maxAgeMs) {
        const r = db.prepare('SELECT data, at FROM lookups WHERE key = ?').get(key);
        return r && Date.now() - r.at < maxAgeMs ? json(r.data) : undefined;
      },
      set: (key, data) => db.prepare('INSERT OR REPLACE INTO lookups (key, data, at) VALUES (?, ?, ?)').run(key, JSON.stringify(data ?? null), Date.now()),
    },

    history: {
      set: (url, position, duration) => st.histSet.run(url, position, duration, Date.now()),
      get: (url) => st.histGet.get(url) || null,
      clear: (url) => st.histDel.run(url),
    },

    jobs: {
      save(j) {
        st.jobSave.run(j.id, j.kind, j.label, j.channelId || null, j.state, j.step || '', j.done ?? null, j.total ?? null,
          j.startedAt || null, j.finishedAt || null, j.error || null, j.summary || null, JSON.stringify(j.log || []));
      },
      recent(n = 40) {
        return st.jobsRecent.all(n).map((r) => ({
          id: r.id, kind: r.kind, label: r.label, channelId: r.channel_id, state: r.state, step: r.step, done: r.done, total: r.total,
          startedAt: r.started_at, finishedAt: r.finished_at, error: r.error, summary: r.summary, log: json(r.log, []),
        }));
      },
      trim: () => st.jobsTrim.run(),
      markInterrupted: () => st.jobsInterrupted.run(Date.now()),
    },
  };

  return api;
}

// One-time move of the old JSON files into the database. Each file is renamed
// to *.imported afterwards, so nothing is lost and nothing is read twice.
export function importJson(db, dataDir, log = console.log) {
  const cacheDir = path.join(dataDir, 'cache');
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  };
  const done = (f) => fs.renameSync(f, `${f}.imported`);
  let moved = 0;

  const tapesFile = path.join(dataDir, 'tapes.json');
  if (fs.existsSync(tapesFile)) {
    for (const t of read(tapesFile) || []) db.myTapes.add(t);
    done(tapesFile);
    moved++;
  }
  const ratingsFile = path.join(dataDir, 'ratings.json');
  if (fs.existsSync(ratingsFile)) {
    for (const [url, r] of Object.entries(read(ratingsFile) || {})) {
      for (let i = 0; i < (r.up || 0); i++) db.ratings.vote(url, r, 'up');
      for (let i = 0; i < (r.down || 0); i++) db.ratings.vote(url, r, 'down');
    }
    done(ratingsFile);
    moved++;
  }
  const ideasFile = path.join(dataDir, 'ideas.json');
  if (fs.existsSync(ideasFile)) {
    db.ideas.replace(read(ideasFile)?.list || []);
    done(ideasFile);
    moved++;
  }
  const factsFile = path.join(cacheDir, 'facts.json');
  if (fs.existsSync(factsFile)) {
    for (const [url, list] of Object.entries(read(factsFile) || {})) db.facts.set(url, list);
    done(factsFile);
    moved++;
  }
  if (fs.existsSync(cacheDir)) {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith('.json')) continue;
      const f = path.join(cacheDir, name);
      const c = read(f);
      if (!c) continue;
      const id = name === '_signoff.json' ? '_signoff' : name.replace(/\.json$/, '');
      const { builtAt, sig, ...data } = c;
      db.cache.set(id, { builtAt, sig, ...data });
      done(f);
      moved++;
    }
  }
  if (moved) log(`[db] moved ${moved} old data files into rabbitears.db`);
  return moved;
}
