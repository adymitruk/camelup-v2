'use strict';
/* File-based event store — the log is the only truth.
 *
 *   data/tables/<tableId>/events.jsonl   append-only, hash-chained
 *   data/tables/<tableId>/state.json     {seq, hash, byteOffset, lastTs, state}
 *   data/index/tables.json               tableId -> summary
 *   data/index/invites.json              invite code -> record
 *
 * There is NO in-process cache: every read rehydrates from state.json (a
 * projection up to event X) and then applies only the bytes appended after the
 * recorded offset. Any number of processes can share the directory; appends and
 * index writes are serialised with mkdir-based file locks, and the seq is
 * allocated *inside* the lock from the freshly read log.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const rules = require('./rules');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 5000;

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

class Store {
  constructor(root) {
    this.root = root;
    this.tablesDir = path.join(root, 'tables');
    this.indexDir = path.join(root, 'index');
    this.invitesFile = path.join(this.indexDir, 'invites.json');
    this.tablesFile = path.join(this.indexDir, 'tables.json');
    this.invitesLock = path.join(this.indexDir, '.invites.lock');
    this.tablesLock = path.join(this.indexDir, '.tables.lock');
  }

  init() {
    fs.mkdirSync(this.tablesDir, { recursive: true });
    fs.mkdirSync(this.indexDir, { recursive: true });
    withLock(this.invitesLock, () => {
      if (!fs.existsSync(this.invitesFile)) atomicJson(this.invitesFile, {});
    });
    withLock(this.tablesLock, () => {
      if (!fs.existsSync(this.tablesFile)) atomicJson(this.tablesFile, {});
    });
  }

  /* ---------------- invites ---------------- */

  invites() {
    try { return JSON.parse(fs.readFileSync(this.invitesFile, 'utf8')); } catch { return {}; }
  }

  invite(code) {
    const c = String(code || '').toUpperCase();
    return this.invites()[c] || null;
  }

  issueInvite({ label, maxSeats = 6, ttlHours = 0 }) {
    return withLock(this.invitesLock, () => {
      const invites = this.invites();
      let code;
      do {
        const part = () => Array.from({ length: 4 },
          () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
        code = `CML-${part()}-${part()}`;
      } while (invites[code]);
      const now = Date.now();
      invites[code] = {
        code,
        label: String(label || 'Table').slice(0, 40),
        maxSeats: Math.max(rules.SEAT_COUNT_MIN, Math.min(rules.SEAT_COUNT_MAX, Number(maxSeats) || 6)),
        createdAt: now,
        expiresAt: ttlHours > 0 ? now + ttlHours * 3600 * 1000 : 0,
        revoked: false,
        tableId: null
      };
      atomicJson(this.invitesFile, invites);
      return invites[code];
    });
  }

  updateInvite(code, patch) {
    return withLock(this.invitesLock, () => {
      const invites = this.invites();
      const c = String(code).toUpperCase();
      if (!invites[c]) return null;
      Object.assign(invites[c], patch);
      atomicJson(this.invitesFile, invites);
      return invites[c];
    });
  }

  revokeInvite(code) {
    return this.updateInvite(code, { revoked: true });
  }

  inviteUsable(code) {
    const inv = this.invite(code);
    if (!inv) return { ok: false, error: 'Unknown invite link.' };
    if (inv.revoked) return { ok: false, error: 'This invite link has been revoked.' };
    if (inv.expiresAt && Date.now() > inv.expiresAt) return { ok: false, error: 'This invite link has expired.' };
    return { ok: true, invite: inv };
  }

  invitesList() {
    return Object.values(this.invites()).sort((a, b) => b.createdAt - a.createdAt);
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

  tableForInvite(code) {
    const inv = this.invite(code);
    return inv && inv.tableId ? inv.tableId : null;
  }

  tableDir(tableId) {
    return path.join(this.tablesDir, tableId);
  }

  newTableId() {
    return `T-${Date.now().toString(36).toUpperCase().slice(-4)}${crypto.randomInt(100, 999)}`;
  }

  createTable(invite) {
    const tableId = this.newTableId();
    fs.mkdirSync(this.tableDir(tableId), { recursive: true });
    this.append(tableId, {
      type: 'TABLE_OPENED',
      payload: { tableId, inviteCode: invite.code, seatCount: Math.min(invite.maxSeats, 4) },
      actor: 'system'
    });
    this.updateInvite(invite.code, { tableId });
    return tableId;
  }

  /* ---------------- projection ---------------- */

  load(tableId) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) return null;
    const eventsFile = path.join(dir, 'events.jsonl');
    const stateFile = path.join(dir, 'state.json');

    let state = rules.createState();
    let seq = 0;
    let hash = '0'.repeat(64);
    let byteOffset = 0;
    let lastTs = 0;

    if (fs.existsSync(stateFile)) {
      try {
        const snap = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (snap && snap.state) {
          state = snap.state;
          seq = snap.seq || 0;
          hash = snap.hash || hash;
          byteOffset = snap.byteOffset || 0;
          lastTs = snap.lastTs || 0;
        }
      } catch {
        // A torn snapshot is not fatal: replay from the start instead.
        state = rules.createState();
        seq = 0; hash = '0'.repeat(64); byteOffset = 0; lastTs = 0;
      }
    }

    if (fs.existsSync(eventsFile)) {
      const size = fs.statSync(eventsFile).size;
      if (byteOffset > size) {
        state = rules.createState();
        seq = 0; hash = '0'.repeat(64); byteOffset = 0; lastTs = 0;
      }
      if (size > byteOffset) {
        const fd = fs.openSync(eventsFile, 'r');
        const length = size - byteOffset;
        const buf = Buffer.alloc(length);
        fs.readSync(fd, buf, 0, length, byteOffset);
        fs.closeSync(fd);
        const text = buf.toString('utf8');
        let pos = 0;
        while (pos < text.length) {
          const nl = text.indexOf('\n', pos);
          if (nl === -1) break; // partially written line: ignore until it is complete
          const line = text.slice(pos, nl);
          pos = nl + 1;
          if (!line) continue;
          let rec;
          try { rec = JSON.parse(line); } catch { continue; }
          if (rec.seq > seq) {
            state = rules.apply(state, { type: rec.event.type, payload: rec.event.payload });
            seq = rec.seq;
            hash = rec.hash;
            lastTs = rec.ts;
          }
        }
        byteOffset += Buffer.byteLength(text.slice(0, pos), 'utf8');
      }
    }

    return { state, seq, hash, byteOffset, lastTs };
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

  readEvents(tableId, since = 0) {
    const file = path.join(this.tableDir(tableId), 'events.jsonl');
    if (!fs.existsSync(file)) return [];
    const out = [];
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec.seq > since) out.push(rec);
    }
    return out;
  }

  /* ---------------- append ---------------- */

  append(tableId, { type, payload, actor }) {
    const dir = this.tableDir(tableId);
    if (!fs.existsSync(dir)) throw new Error(`unknown table ${tableId}`);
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
      const line = JSON.stringify(record) + '\n';

      const file = path.join(dir, 'events.jsonl');
      const fd = fs.openSync(file, 'a');
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
      fs.closeSync(fd);

      const nextState = rules.apply(d.state, { type, payload });
      const byteOffset = fs.statSync(file).size;
      atomicJson(path.join(dir, 'state.json'), {
        tableId, seq, hash, byteOffset, lastTs: ts, updatedAt: ts, state: nextState
      });
      this.saveTableSummary(tableId, nextState, seq);
      return record;
    });
  }
}

module.exports = { Store, sha256, withLock };
