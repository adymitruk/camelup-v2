'use strict';
/* File-based event store — the log is the only truth.
 *
 *   data/tables/<tableId>/events/000001-TABLE_OPENED-<hash>.json   one file per event (no offsets)
 *   data/tables/<tableId>/snapshots/000050.json                    periodic & round checkpoints
 *   data/tables/<tableId>/index.json                               {firstSeq, lastSeq, checkpoints, rounds}
 *   data/tables/<tableId>/state.json                               latest projection {seq, hash, lastTs, state}
 *   data/index/tables.json                                         tableId -> summary
 *   data/index/tokens.json                                         shareToken -> {tableId, expiresAt, revoked, label}
 *   data/important-events/000001-ADMIN_PASSWORD_SET-<hash>.json    protected security/admin log (never pruned unless redundant)
 *
 * Write-through cache: in-memory state/events are updated ONLY AFTER the event
 * file and snapshot are durably written on disk inside the per-table mkdir lock.
 * Resilient to missing/pruned old events via checkpoints + index.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const rules = require('./rules');

const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 5000;
const SEQ_WIDTH = 6;
const CHECKPOINT_EVERY = 50;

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
          try { fs.rmdirSync(lockPath); } catch { /* cleaned by another worker */ }
          continue;
        }
      } catch { /* vanished */ }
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
    this.importantDir = path.join(root, 'important-events');
    this.importantLock = path.join(root, '.important.lock');
    this.tablesFile = path.join(this.indexDir, 'tables.json');
    this.tablesLock = path.join(this.indexDir, '.tables.lock');
    this.tokensFile = path.join(this.indexDir, 'tokens.json');
    this.tokensLock = path.join(this.indexDir, '.tokens.lock');
    // Write-through cache: updated ONLY after durable disk write inside lock.
    this.cache = new Map();
  }

  init() {
    fs.mkdirSync(this.tablesDir, { recursive: true });
    fs.mkdirSync(this.indexDir, { recursive: true });
    fs.mkdirSync(this.importantDir, { recursive: true });
    withLock(this.tablesLock, () => {
      if (!fs.existsSync(this.tablesFile)) atomicJson(this.tablesFile, {});
    });
    withLock(this.tokensLock, () => {
      if (!fs.existsSync(this.tokensFile)) atomicJson(this.tokensFile, {});
    });
  }

  /* ---------------- indexes ---------------- */

  tables() {
    try { return JSON.parse(fs.readFileSync(this.tablesFile, 'utf8')); } catch { return {}; }
  }

  tokens() {
    try { return JSON.parse(fs.readFileSync(this.tokensFile, 'utf8')); } catch { return {}; }
  }

  resolveToken(token) {
    if (!token) return null;
    const norm = String(token).trim().toUpperCase();
    const map = this.tokens();
    if (map[norm]) return { token: norm, ...map[norm] };
    // Fallback scan of live tables if token index was recreated
    for (const tableId of Object.keys(this.tables())) {
      const st = this.state(tableId);
      if (st && st.shareToken === norm) {
        const entry = {
          tableId,
          label: st.label || tableId,
          expiresAt: st.tokenExpiresAt || 0,
          revoked: !!st.tokenRevoked,
          updatedAt: Date.now()
        };
        this.indexToken(norm, entry);
        return { token: norm, ...entry };
      }
    }
    return null;
  }

  indexToken(token, entry) {
    if (!token) return;
    const norm = String(token).trim().toUpperCase();
    withLock(this.tokensLock, () => {
      const map = this.tokens();
      map[norm] = { ...entry, updatedAt: Date.now() };
      atomicJson(this.tokensFile, map);
    });
  }

  markTableTokensRevoked(tableId, keepToken = null) {
    withLock(this.tokensLock, () => {
      const map = this.tokens();
      let changed = false;
      for (const [tok, rec] of Object.entries(map)) {
        if (rec.tableId === tableId && tok !== keepToken && !rec.revoked) {
          rec.revoked = true;
          rec.revokedAt = Date.now();
          changed = true;
        }
      }
      if (changed) atomicJson(this.tokensFile, map);
    });
  }

  saveTableSummary(tableId, state, seq) {
    withLock(this.tablesLock, () => {
      const tables = this.tables();
      tables[tableId] = {
        tableId,
        label: state.label || tableId,
        shareToken: state.shareToken || null,
        tokenExpiresAt: state.tokenExpiresAt || 0,
        tokenRevoked: !!state.tokenRevoked,
        phase: state.phase,
        round: state.round,
        seq: seq || 0,
        seatCount: state.seatCount,
        aiCount: state.aiCount,
        turnTimeoutSec: state.turnTimeoutSec == null ? 60 : state.turnTimeoutSec,
        players: (state.players || []).map((p) => p.name),
        seats: (state.seats || []).map((s) => ({ seat: s.seat, kind: s.kind, name: s.name || '' })),
        updatedAt: Date.now()
      };
      atomicJson(this.tablesFile, tables);
    });
    if (state.shareToken) {
      this.indexToken(state.shareToken, {
        tableId,
        label: state.label || tableId,
        expiresAt: state.tokenExpiresAt || 0,
        revoked: !!state.tokenRevoked
      });
    }
  }

  /* ---------------- paths ---------------- */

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

  eventsDir(tableId) {
    return path.join(this.tableDir(tableId), 'events');
  }

  newTableId() {
    return `G-${Date.now().toString(36).toUpperCase().slice(-4)}${crypto.randomInt(100, 999)}`;
  }

  /* ---------------- table lifecycle ---------------- */

  createTable({ tableId, label, shareToken, tokenExpiresAt = 0, turnTimeoutSec = 60 } = {}) {
    const id = tableId || this.newTableId();
    fs.mkdirSync(this.eventsDir(id), { recursive: true });
    this.append(id, {
      type: 'TABLE_OPENED',
      payload: {
        tableId: id,
        label: label || 'Camel Up Table',
        shareToken: shareToken || null,
        tokenExpiresAt: Number(tokenExpiresAt) || 0,
        turnTimeoutSec: turnTimeoutSec != null ? Number(turnTimeoutSec) : 60
      },
      actor: 'system'
    });
    return id;
  }

  // Backward-compatible alias used by tests
  createHouse(tableId, shareToken = null) {
    return this.createTable({ tableId, shareToken, label: 'House Table' });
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
    this.markTableTokensRevoked(tableId, null);
  }

  /* ---------------- checkpoints & index ---------------- */

  listCheckpoints(tableId) {
    try {
      return fs.readdirSync(this.snapshotsDir(tableId))
        .map((name) => ({ name, seq: parseInt(name, 10) }))
        .filter((x) => Number.isFinite(x.seq))
        .sort((a, b) => a.seq - b.seq);
    } catch {
      return [];
    }
  }

  latestCheckpoint(tableId, uptoSeq = Number.MAX_SAFE_INTEGER) {
    let best = null;
    for (const ck of this.listCheckpoints(tableId)) {
      if (ck.seq <= uptoSeq && (!best || ck.seq > best.seq)) best = ck;
    }
    return best;
  }

  readCheckpoint(tableId, ck) {
    if (!ck) return null;
    const file = path.join(this.snapshotsDir(tableId), ck.name);
    try {
      const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
      return snap && snap.state ? snap : null;
    } catch {
      return null;
    }
  }

  writeIndex(tableId, patch = {}) {
    const file = this.indexFile(tableId);
    let index = {};
    try { index = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first write */ }
    const merged = { ...index, ...patch, updatedAt: Date.now() };
    try { atomicJson(file, merged); } catch { /* index is an accelerator */ }
    return merged;
  }

  readIndex(tableId) {
    try { return JSON.parse(fs.readFileSync(this.indexFile(tableId), 'utf8')); } catch { return null; }
  }

  /* ---------------- important events (never pruned unless redundant) ---------------- */

  audit(type, data = {}) {
    fs.mkdirSync(this.importantDir, { recursive: true });
    return withLock(this.importantLock, () => {
      const files = fs.readdirSync(this.importantDir)
        .map((name) => ({ name, seq: seqOfFile(name) }))
        .filter((f) => f.seq !== null)
        .sort((a, b) => a.seq - b.seq);
      let prevHash = '0'.repeat(64);
      let seq = 1;
      if (files.length) {
        const last = files[files.length - 1];
        seq = last.seq + 1;
        try {
          const prevRec = JSON.parse(fs.readFileSync(path.join(this.importantDir, last.name), 'utf8'));
          if (prevRec && prevRec.hash) prevHash = prevRec.hash;
        } catch { /* keep zero hash */ }
      }
      const ts = Date.now();
      const body = { seq, ts, protected: true, type: String(type).toUpperCase(), data };
      const hash = sha256(prevHash + canonical(body));
      const record = { ...body, prev_hash: prevHash, hash };
      const name = `${String(seq).padStart(SEQ_WIDTH, '0')}-${safeType(body.type)}-${hash.slice(0, 12)}.json`;
      const file = path.join(this.importantDir, name);
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, file);
      // Also append human-readable mirror for quick tailing
      try {
        fs.appendFileSync(path.join(this.dataDir, 'audit.log'),
          JSON.stringify({ seq, ts: new Date(ts).toISOString(), type: body.type, ...data }) + '\n');
      } catch { /* best effort */ }
      return record;
    });
  }

  readImportantEvents() {
    if (!fs.existsSync(this.importantDir)) return [];
    const files = fs.readdirSync(this.importantDir)
      .map((name) => ({ name, seq: seqOfFile(name) }))
      .filter((f) => f.seq !== null)
      .sort((a, b) => a.seq - b.seq);
    const out = [];
    for (const f of files) {
      try { out.push(JSON.parse(fs.readFileSync(path.join(this.importantDir, f.name), 'utf8'))); }
      catch { /* skip corrupt */ }
    }
    return out;
  }

  /* Only retire older superseded password events when a newer password event
   * makes them redundant; never remove the active password event or other security records. */
  pruneRedundantImportant() {
    return withLock(this.importantLock, () => {
      const files = fs.readdirSync(this.importantDir)
        .map((name) => ({ name, seq: seqOfFile(name) }))
        .filter((f) => f.seq !== null)
        .sort((a, b) => a.seq - b.seq);
      const pwEvents = files.filter((f) => /-(ADMIN_PASSWORD_SET|ADMIN_PASSWORD_CHANGED)-/.test(f.name));
      if (pwEvents.length <= 1) return 0;
      const redundant = pwEvents.slice(0, -1); // always keep the latest active password event
      let removed = 0;
      for (const f of redundant) {
        try { fs.unlinkSync(path.join(this.importantDir, f.name)); removed += 1; } catch { /* ignore */ }
      }
      return removed;
    });
  }

  /* ---------------- projection & replay ---------------- */

  eventFiles(tableId, since = 0) {
    const dir = this.eventsDir(tableId);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .map((name) => ({ name, seq: seqOfFile(name) }))
      .filter((f) => f.seq !== null && f.seq > since)
      .sort((a, b) => a.seq - b.seq);
  }

  readEvents(tableId, since = 0, limit = null) {
    const dir = this.eventsDir(tableId);
    const files = this.eventFiles(tableId, since);
    const slice = limit ? files.slice(-limit) : files;
    const out = [];
    for (const file of slice) {
      try { out.push(JSON.parse(fs.readFileSync(path.join(dir, file.name), 'utf8'))); }
      catch { /* skip half-written */ }
    }
    return out;
  }

  load(tableId) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) return null;

    let entry = this.cache.get(tableId);
    if (!entry) {
      entry = { state: rules.createState(), seq: 0, hash: '0'.repeat(64), lastTs: 0, events: [], gapped: false };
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
        } catch { /* fall through to checkpoint */ }
      }
      if (!restored) {
        const ck = this.latestCheckpoint(tableId);
        const snap = this.readCheckpoint(tableId, ck);
        if (snap) {
          entry.state = snap.state;
          entry.seq = snap.seq || ck.seq;
          entry.hash = snap.hash || entry.hash;
          entry.lastTs = snap.lastTs || 0;
        }
      }
      // Seed recent event ring from disk
      entry.events = this.readEvents(tableId, Math.max(0, entry.seq - 25));
      this.cache.set(tableId, entry);
    }

    // Apply any tail events newer than our cached/snapshotted seq.
    let expected = entry.seq + 1;
    for (const file of this.eventFiles(tableId, entry.seq)) {
      let rec;
      try { rec = JSON.parse(fs.readFileSync(path.join(this.eventsDir(tableId), file.name), 'utf8')); }
      catch { continue; }
      if (!rec || !rec.event || rec.seq <= entry.seq) continue;
      if (rec.seq !== expected) {
        entry.gapped = true;
        // Try to jump forward to a newer checkpoint if one bridges the gap
        const bridge = this.latestCheckpoint(tableId);
        if (bridge && bridge.seq > entry.seq) {
          const snap = this.readCheckpoint(tableId, bridge);
          if (snap) {
            entry.state = snap.state;
            entry.seq = snap.seq || bridge.seq;
            entry.hash = snap.hash || entry.hash;
            entry.lastTs = snap.lastTs || 0;
            expected = entry.seq + 1;
            continue;
          }
        }
        console.warn(`[store] ${tableId}: missing events ${expected}..${rec.seq - 1}; continuing from snapshot @${entry.seq}.`);
        break;
      }
      entry.state = rules.apply(entry.state, { type: rec.event.type, payload: rec.event.payload });
      entry.seq = rec.seq;
      entry.hash = rec.hash;
      entry.lastTs = rec.ts;
      entry.events.push(rec);
      if (entry.events.length > 40) entry.events.shift();
      expected = rec.seq + 1;
    }

    return {
      state: entry.state,
      seq: entry.seq,
      hash: entry.hash,
      lastTs: entry.lastTs,
      recentEvents: entry.events.slice(-20),
      gapped: !!entry.gapped
    };
  }

  /* Fast indexed replay to any seq using the nearest checkpoint <= uptoSeq.
   * Resilient if early events were archived/deleted. */
  replayTo(tableId, uptoSeq) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) return null;
    const allFiles = this.eventFiles(tableId, 0);
    const checkpoints = this.listCheckpoints(tableId);
    const loaded = this.load(tableId);
    const lastSeq = Math.max(
      loaded ? loaded.seq : 0,
      allFiles.length ? allFiles[allFiles.length - 1].seq : 0
    );
    const firstFileSeq = allFiles.length ? allFiles[0].seq : (checkpoints.length ? checkpoints[0].seq : 0);
    const target = uptoSeq === null || uptoSeq === undefined || uptoSeq === 'last' || uptoSeq === ''
      ? lastSeq
      : Math.max(0, Math.min(lastSeq, Number(uptoSeq) || 0));

    // Pick newest checkpoint <= target
    let state = rules.createState();
    let curSeq = 0;
    let shown = null;
    const ck = this.latestCheckpoint(tableId, target);
    if (ck) {
      const snap = this.readCheckpoint(tableId, ck);
      if (snap) {
        state = rules.clone(snap.state);
        curSeq = snap.seq || ck.seq;
      }
    }

    // If target is before any available data (old log pruned without earlier checkpoint)
    const prunedBefore = (firstFileSeq > 1 && (!ck || ck.seq > target)) ? firstFileSeq : 0;

    // Replay only the delta events from curSeq+1..target
    const evDir = this.eventsDir(tableId);
    for (const f of allFiles) {
      if (f.seq <= curSeq) {
        if (f.seq === target) {
          try { shown = JSON.parse(fs.readFileSync(path.join(evDir, f.name), 'utf8')); } catch { /* ignore */ }
        }
        continue;
      }
      if (f.seq > target) break;
      let rec;
      try { rec = JSON.parse(fs.readFileSync(path.join(evDir, f.name), 'utf8')); } catch { continue; }
      if (!rec || !rec.event) continue;
      state = rules.apply(state, rec.event);
      curSeq = rec.seq;
      shown = rec;
    }

    return {
      tableId,
      seq: curSeq,
      requestedSeq: target,
      firstSeq: firstFileSeq,
      lastSeq,
      prunedBefore,
      checkpoints: checkpoints.map((c) => c.seq),
      state,
      event: shown ? { seq: shown.seq, type: shown.event.type, payload: shown.event.payload, ts: shown.ts, actor: shown.actor } : null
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

  /* ---------------- append ---------------- */

  append(tableId, { type, payload, actor }) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) throw new Error(`unknown table ${tableId}`);
    const events = this.eventsDir(tableId);
    fs.mkdirSync(events, { recursive: true });
    const lockPath = path.join(dir, '.append.lock');

    return withLock(lockPath, () => {
      const d = this.load(tableId);
      const seq = d.seq + 1;
      const ts = Date.now();
      const prevHash = d.hash;
      const body = { seq, ts, actor: actor || 'system', event: { type, payload } };
      const hash = sha256(prevHash + canonical(body));
      const record = { ...body, prev_hash: prevHash, hash };

      // 1. Write separate event file atomically + fsync directory
      const name = `${String(seq).padStart(SEQ_WIDTH, '0')}-${safeType(type)}-${hash.slice(0, 12)}.json`;
      const file = path.join(events, name);
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(record));
      fs.renameSync(tmp, file);
      const dfd = fs.openSync(events, 'r');
      try { fs.fsyncSync(dfd); } catch { /* best effort */ }
      fs.closeSync(dfd);

      // 2. Project next state
      const nextState = rules.apply(d.state, { type, payload });

      // 3. Periodic or boundary checkpoint
      const isCheckpoint = seq % CHECKPOINT_EVERY === 0 || type === 'GAME_STARTED' || type === 'RACE_SCORED';
      if (isCheckpoint) {
        const snapshots = this.snapshotsDir(tableId);
        atomicJson(path.join(snapshots, `${String(seq).padStart(SEQ_WIDTH, '0')}.json`), {
          seq, hash, lastTs: ts, state: nextState
        });
      }

      // 4. Update table index + latest state snapshot + global tables/tokens indexes
      const prevIdx = this.readIndex(tableId) || {};
      const checkpoints = isCheckpoint
        ? [...new Set([...(prevIdx.checkpoints || []), seq])].sort((a, b) => a - b)
        : (prevIdx.checkpoints || []);
      const rounds = type === 'GAME_STARTED'
        ? [...(prevIdx.rounds || []), { round: nextState.round, seq }]
        : (prevIdx.rounds || []);
      this.writeIndex(tableId, {
        tableId,
        firstSeq: prevIdx.firstSeq || 1,
        lastSeq: seq,
        checkpoints,
        rounds
      });

      atomicJson(path.join(dir, 'state.json'), {
        tableId, seq, hash, lastTs: ts, updatedAt: ts, state: nextState
      });
      this.saveTableSummary(tableId, nextState, seq);

      // 5. ONLY AFTER disk writes succeed, update write-through memory cache
      const entry = this.cache.get(tableId) || { state: nextState, seq: 0, hash: prevHash, lastTs: 0, events: [], gapped: false };
      entry.state = nextState;
      entry.seq = seq;
      entry.hash = hash;
      entry.lastTs = ts;
      entry.events.push(record);
      if (entry.events.length > 40) entry.events.shift();
      this.cache.set(tableId, entry);

      return record;
    });
  }
}

module.exports = { Store, sha256, withLock };
