'use strict';
/* File-based event store — the log is the only truth.
 *
 *   data/tables/<tableId>/events/000001-GAME_STARTED-<hash>.json   one file per event
 *   data/tables/<tableId>/state.json                               {seq, hash, lastTs, state}
 *   data/index/tables.json                                         tableId -> summary
 *
 * No offsets: the sequence number in the filename IS the index. A read takes
 * state.json (the projection at event X) and applies every event file whose
 * sequence is greater than X, in filename order. Nothing is cached in the
 * process, so any number of workers can share the directory; appends take a
 * per-table mkdir lock and allocate seq from the files present.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const rules = require('./rules');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 5000;
const SEQ_WIDTH = 6;

function atomicJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function canonical(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonical).join(',')}]`;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms | 0));
}

/* Atomic, cross-process mutual exclusion using a directory. */
function withLock(lockPath, fn) {
  const started = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(lockPath);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          try { fs.rmdirSync(lockPath); } catch { /* someone else cleaned it */ }
          continue;
        }
      } catch { /* lock vanished */ }
      if (Date.now() - started > LOCK_TIMEOUT_MS) throw new Error(`lock timeout: ${lockPath}`);
      sleepSync(5 + Math.random() * 15);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(lockPath); } catch { /* ignore */ }
  }
}

function seqOfFile(name) {
  const m = /^(\d+)-/.exec(name);
  return m ? Number(m[1]) : null;
}

function safeType(type) {
  return String(type || 'EVENT').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'EVENT';
}

class Store {
  constructor(root) {
    this.root = root;
    this.dataDir = root;
    this.tablesDir = path.join(root, 'tables');
    this.indexDir = path.join(root, 'index');
    this.tablesFile = path.join(this.indexDir, 'tables.json');
    this.tablesLock = path.join(this.indexDir, '.tables.lock');
    // Write-through cache: only updated after the event file + snapshot are on disk.
    this.cache = new Map();
  }

  init() {
    fs.mkdirSync(this.tablesDir, { recursive: true });
    fs.mkdirSync(this.indexDir, { recursive: true });
    withLock(this.tablesLock, () => {
      if (!fs.existsSync(this.tablesFile)) atomicJson(this.tablesFile, {});
    });
  }

  /* ---------------- table index ---------------- */

  tables() {
    try { return JSON.parse(fs.readFileSync(this.tablesFile, 'utf8')); } catch { return {}; }
  }

  saveTableSummary(tableId, state, seq) {
    withLock(this.tablesLock, () => {
      const tables = this.tables();
      tables[tableId] = {
        tableId,
        inviteCode: state.inviteCode,
        phase: state.phase,
        round: state.round,
        seq: seq || 0,
        seatCount: state.seatCount,
        aiCount: state.aiCount,
        players: state.players.map((p) => p.name),
        seats: state.seats.map((s) => s.name),
        updatedAt: Date.now()
      };
      atomicJson(this.tablesFile, tables);
    });
  }

  tableDir(tableId) {
    return path.join(this.tablesDir, tableId);
  }

  snapshotsDir(tableId) {
    const dir = path.join(this.tableDir(tableId), 'snapshots');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  indexFile(tableId) {
    return path.join(this.tableDir(tableId), 'index.json');
  }

  /* Latest checkpoint at or below `seq` (state.json is the newest one). */
  latestCheckpoint(tableId, seq) {
    let best = null;
    try {
      for (const name of fs.readdirSync(this.snapshotsDir(tableId))) {
        const n = parseInt(name, 10);
        if (!Number.isFinite(n) || n > seq) continue;
        if (!best || n > best) best = n;
      }
    } catch { /* no checkpoints yet */ }
    return best;
  }

  eventsDir(tableId) {
    return path.join(this.tableDir(tableId), 'events');
  }

  newTableId() {
    return `T-${Date.now().toString(36).toUpperCase().slice(-4)}${crypto.randomInt(100, 999)}`;
  }

  createHouse(tableId, shareToken = null) {
    fs.mkdirSync(this.eventsDir(tableId), { recursive: true });
    this.append(tableId, {
      type: 'TABLE_OPENED',
      payload: { tableId, shareToken, seatCount: 0 },
      actor: 'system'
    });
    return tableId;
  }

  removeTable(tableId) {
    this.cache.delete(tableId);
    const dir = this.tableDir(tableId);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    withLock(this.tablesLock, () => {
      const tables = this.tables();
      delete tables[tableId];
      atomicJson(this.tablesFile, tables);
    });
  }

  /* ---------------- projection ---------------- */

  eventFiles(tableId, since = 0) {
    const dir = this.eventsDir(tableId);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .map((name) => ({ name, seq: seqOfFile(name) }))
      .filter((f) => f.seq !== null && f.seq > since)
      .sort((a, b) => a.seq - b.seq);
  }

  lastSeq(tableId) {
    const files = this.eventFiles(tableId, 0);
    return files.length ? files[files.length - 1].seq : 0;
  }

  load(tableId) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) return null;

    let entry = this.cache.get(tableId);
    if (!entry) {
      entry = { state: rules.createState(), seq: 0, hash: '0'.repeat(64), lastTs: 0, events: [] };
      const stateFile = path.join(dir, 'state.json');
      let restored = false;
      if (fs.existsSync(stateFile)) {
        try {
          const snap = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
          if (snap && snap.state) {
            entry.state = snap.state;
            entry.seq = snap.seq || 0;
            entry.hash = snap.hash || entry.hash;
            entry.lastTs = snap.lastTs || 0;
            restored = true;
          }
        } catch { /* fall through to a checkpoint */ }
      }
      if (!restored) {
        // No usable state.json: rebuild from the newest checkpoint instead of
        // replaying a log that may be years long (or partly pruned).
        const checkpoint = this.latestCheckpoint(tableId, Number.MAX_SAFE_INTEGER);
        if (checkpoint) {
          try {
            const snap = JSON.parse(fs.readFileSync(path.join(this.snapshotsDir(tableId), String(checkpoint).padStart(SEQ_WIDTH, '0')), 'utf8'));
            entry.state = snap.state;
            entry.seq = snap.seq || checkpoint;
            entry.hash = snap.hash || entry.hash;
            entry.lastTs = snap.lastTs || 0;
          } catch { /* start empty */ }
        }
      }
      this.cache.set(tableId, entry);
    }

    // Apply the tail. Files are named by seq, so a gap means the log was pruned
    // or damaged: apply what is contiguous and mark the projection as partial.
    let expected = entry.seq + 1;
    for (const file of this.eventFiles(tableId, entry.seq)) {
      let rec;
      try { rec = JSON.parse(fs.readFileSync(path.join(this.eventsDir(tableId), file.name), 'utf8')); }
      catch { continue; }
      if (!rec || !rec.event || rec.seq <= entry.seq) continue;
      if (rec.seq !== expected) {
        entry.gapped = true;
        console.warn(`[store] ${tableId}: missing events ${expected}..${rec.seq - 1}; projection continues from the snapshot.`);
        break;
      }
      entry.state = rules.apply(entry.state, { type: rec.event.type, payload: rec.event.payload });
      entry.seq = rec.seq;
      entry.hash = rec.hash;
      entry.lastTs = rec.ts;
      entry.events.push(rec);
      expected = rec.seq + 1;
    }

    return {
      state: entry.state, seq: entry.seq, hash: entry.hash, lastTs: entry.lastTs,
      gapped: !!entry.gapped
    };
  }

  state(tableId) {
    const t = this.load(tableId);
    return t ? t.state : null;
  }

  summary(tableId) {
    const t = this.load(tableId);
    if (!t) return null;
    const row = this.tables()[tableId] || {};
    return { ...row, tableId, phase: t.state.phase, seq: t.seq, state: t.state };
  }

  writeIndex(tableId, patch = {}) {
    const file = this.indexFile(tableId);
    let index = {};
    try { index = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first write */ }
    const merged = { ...index, ...patch, updatedAt: Date.now() };
    try { atomicJson(file, merged); } catch { /* the index is a hint, never the truth */ }
    return merged;
  }

  readIndex(tableId) {
    try { return JSON.parse(fs.readFileSync(this.indexFile(tableId), 'utf8')); } catch { return null; }
  }

  /* One audit stream that table pruning must never touch. */
  audit(type, data = {}) {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.appendFileSync(path.join(this.dataDir, 'audit.log'),
        JSON.stringify({ ts: new Date().toISOString(), type, ...data }) + '\n');
    } catch (err) { console.warn('[audit]', err.message); }
  }

  readEvents(tableId, since = 0) {
    const dir = this.eventsDir(tableId);
    const out = [];
    for (const file of this.eventFiles(tableId, since)) {
      try { out.push(JSON.parse(fs.readFileSync(path.join(dir, file.name), 'utf8'))); }
      catch { /* skip a half-written file */ }
    }
    return out;
  }

  /* ---------------- append ---------------- */

  append(tableId, { type, payload, actor }) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) throw new Error(`unknown table ${tableId}`);
    const events = this.eventsDir(tableId);
    fs.mkdirSync(events, { recursive: true });
    const lockPath = path.join(dir, '.append.lock');

    return withLock(lockPath, () => {
      // Re-read inside the lock: another process may have appended since we looked.
      const d = this.load(tableId);
      const seq = d.seq + 1;
      const ts = Date.now();
      const prevHash = d.hash;
      const body = { seq, ts, actor: actor || 'system', event: { type, payload } };
      const hash = sha256(prevHash + canonical(body));
      const record = { ...body, prev_hash: prevHash, hash };

      const name = `${String(seq).padStart(SEQ_WIDTH, '0')}-${safeType(type)}-${hash.slice(0, 12)}.json`;
      const file = path.join(events, name);
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, file);
      // Make sure the event is really on disk before anything observes it.
      const dfd = fs.openSync(events, 'r');
      try { fs.fsyncSync(dfd); } catch { /* directory fsync is best effort */ }
      fs.closeSync(dfd);

      const nextState = rules.apply(d.state, { type, payload });
      if (seq % 100 === 0) {
        const snapshots = this.snapshotsDir(tableId);
        atomicJson(path.join(snapshots, String(seq).padStart(6, '0')), {
          seq, hash, lastTs: ts, state: nextState
        });
      }
      const previousIndex = this.readIndex(tableId) || {};
      this.writeIndex(tableId, {
        lastSeq: seq,
        firstSeq: previousIndex.firstSeq || (previousIndex.lastSeq ? previousIndex.lastSeq + 1 : 1),
        checkpoints: seq % 100 === 0
          ? [...(previousIndex.checkpoints || []), seq].slice(-50)
          : (previousIndex.checkpoints || [])
      });

      atomicJson(path.join(dir, 'state.json'), {
        tableId, seq, hash, lastTs: ts, updatedAt: ts, state: nextState
      });
      this.saveTableSummary(tableId, nextState, seq);

      // Written and snapshotted: now the cache may move forward.
      const entry = this.cache.get(tableId) || { state: nextState, seq: 0, hash: prevHash, lastTs: 0, events: [] };
      entry.state = nextState;
      entry.seq = seq;
      entry.hash = hash;
      entry.lastTs = ts;
      entry.events.push(record);
      this.cache.set(tableId, entry);

      return record;
    });
  }
}

module.exports = { Store, sha256, withLock };
