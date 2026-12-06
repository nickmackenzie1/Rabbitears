// Background jobs: what the box is doing, how far along it is, and what it did.
// Running and queued jobs live in memory; finished ones go to the database.
import crypto from 'node:crypto';

export function createJobs(db) {
  const live = new Map(); // id -> job (queued or running)
  const handles = new Map(); // id -> handle, for live jobs
  const listeners = new Set();
  const stats = { archiveRequests: 0, ollamaCalls: 0, ollamaMs: 0, voiceLines: 0 };
  let timer = null;

  db.jobs.markInterrupted(); // anything still "running" from before a restart

  function emit() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      for (const fn of listeners) fn();
    }, 250);
  }

  function persist(j) {
    try {
      db.jobs.save(j);
    } catch (err) {
      console.warn(`[jobs] save failed: ${err.message}`);
    }
  }

  function make(kind, label, { channelId = null, queued = false } = {}) {
    const j = {
      id: crypto.randomBytes(5).toString('hex'),
      kind,
      label,
      channelId,
      state: queued ? 'queued' : 'running',
      step: queued ? 'Waiting its turn' : 'Starting',
      done: null,
      total: null,
      startedAt: queued ? null : Date.now(),
      finishedAt: null,
      error: null,
      summary: null,
      log: [],
    };
    live.set(j.id, j);
    emit();

    const handle = {
      id: j.id,
      get job() {
        return j;
      },
      start() {
        if (j.state === 'queued') {
          j.state = 'running';
          j.startedAt = Date.now();
          j.step = 'Starting';
          emit();
        }
        return handle;
      },
      // A new phase of work: "Searching the Archive", "Ollama reviewing"…
      step(text, done = null, total = null) {
        if (j.state === 'queued') handle.start();
        if (text !== j.step) j.log.push({ at: Date.now(), text });
        if (j.log.length > 60) j.log.shift();
        j.step = text;
        j.done = done;
        j.total = total;
        emit();
      },
      progress(done, total) {
        j.done = done;
        j.total = total;
        emit();
      },
      finish(summary = null) {
        j.state = 'done';
        j.summary = summary;
        j.finishedAt = Date.now();
        if (summary) j.log.push({ at: j.finishedAt, text: summary });
        live.delete(j.id);
        handles.delete(j.id);
        persist(j);
        emit();
      },
      // Nothing worth recording happened (e.g. it was all in the cache).
      discard() {
        live.delete(j.id);
        handles.delete(j.id);
        emit();
      },
      fail(err) {
        j.state = 'failed';
        j.error = String(err?.message || err).slice(0, 300);
        j.finishedAt = Date.now();
        j.log.push({ at: j.finishedAt, text: `Failed: ${j.error}` });
        live.delete(j.id);
        handles.delete(j.id);
        persist(j);
        emit();
      },
    };
    handles.set(j.id, handle);
    return handle;
  }

  // Run fn(job) as a job; marks it done or failed for you.
  async function run(kind, label, opts, fn) {
    const h = make(kind, label, opts);
    try {
      const out = await fn(h);
      if (h.job.state === 'running' || h.job.state === 'queued') h.finish(typeof out === 'string' ? out : null);
      return out;
    } catch (err) {
      h.fail(err);
      throw err;
    }
  }

  return {
    stats,
    make,
    run,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    live: () => [...live.values()].sort((a, b) => (a.state === b.state ? (a.startedAt || 0) - (b.startedAt || 0) : a.state === 'running' ? -1 : 1)),
    get: (id) => handles.get(id) || null,
    forChannel: (channelId) => [...live.values()].find((j) => j.channelId === channelId && j.kind === 'gather') || null,
    recent: (n) => db.jobs.recent(n),
    trim: () => db.jobs.trim(),
  };
}
