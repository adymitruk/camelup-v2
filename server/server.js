'use strict';
/* Camel Up v2 — multi-table event-sourced multiplayer server.
 * Node stdlib only: no framework, no database, no build step.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Store } = require('./store');
const rules = require('./rules');
const auth = require('./auth');

const ENV = process.env;
const PORT = Number(ENV.CAMELUP_V2_PORT || 8120);
const BASE_PATH = (ENV.CAMELUP_V2_BASE || '/camelup-v2').replace(/\/$/, '');
const DATA_DIR = ENV.CAMELUP_V2_DATA || path.join(os.homedir(), 'services', 'camelup-v2', 'data');
const PUBLIC_DIR = ENV.CAMELUP_V2_PUBLIC || path.join(__dirname, '..', 'public');
const PASSWORD_FILE = ENV.CAMELUP_V2_PASSWORD_FILE || path.join(os.homedir(), '.hermes', 'credentials', 'camelup-v2-admin-password');
const SECRET_FILE = ENV.CAMELUP_V2_SECRET_FILE || path.join(os.homedir(), 'services', 'camelup-v2', 'secret.key');

function readOrCreateSecret() {
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch { /* fall through */ }
  fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, `${s}\n`, { mode: 0o600 });
  return s;
}

const SECRET = readOrCreateSecret();
const store = new Store(DATA_DIR);
store.init();

const loginAttempts = new Map();

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function nowIso() { return new Date().toISOString(); }

function log(method, pathname, status, extra = '') {
  const clean = String(pathname).replace(/([?&]t=)[^&]+/g, '$1***');
  console.log(`${nowIso()} ${method} ${clean} ${status}${extra ? ` ${extra}` : ''}`);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sign(obj) {
  const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify(raw, maxAgeMs) {
  if (!raw || typeof raw !== 'string' || !raw.includes('.')) return null;
  const idx = raw.lastIndexOf('.');
  const body = raw.slice(0, idx);
  const mac = raw.slice(idx + 1);
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (!safeEqual(mac, expected)) return null;
  try {
    const obj = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (maxAgeMs && obj.iat && Date.now() - obj.iat > maxAgeMs) return null;
    return obj;
  } catch { return null; }
}

function cookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!(k in out)) out[k] = [];
    out[k].push(decodeURIComponent(v));
  }
  return out;
}

function cookieValue(req, name) {
  const all = cookies(req)[name] || [];
  return all.length ? all[all.length - 1] : null;
}

function setCookie(res, name, value, { maxAge = 30 * 24 * 3600, httpOnly = true, secure = false } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', `Max-Age=${maxAge}`, 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  const list = prev ? (Array.isArray(prev) ? prev : [prev]) : [];
  list.push(parts.join('; '));
  res.setHeader('Set-Cookie', list);
}

function isSecure(req) {
  return (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newShareToken() {
  const part = (n) => Array.from({ length: n },
    () => TOKEN_ALPHABET[crypto.randomInt(TOKEN_ALPHABET.length)]).join('');
  return `CML-${part(4)}-${part(4)}`;
}

function sanitizeToken(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
}

function sanitizeName(name) {
  return String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
}

function sanitizeLabel(label) {
  return String(label || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);
}

function playerSession(req) {
  return verify(cookieValue(req, 'camelup_v2_player'), 60 * 24 * 3600 * 1000);
}

function passwordFingerprint() {
  try {
    const raw = fs.readFileSync(PASSWORD_FILE, 'utf8').trim();
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  } catch {
    return 'none';
  }
}

function adminSession(req) {
  const sess = verify(cookieValue(req, 'camelup_v2_admin'), 12 * 3600 * 1000);
  if (!sess || !sess.admin) return null;
  if (sess.pwf !== passwordFingerprint()) return null;
  return sess;
}

function isTokenActive(st) {
  if (!st) return { ok: false, reason: 'Table not found.' };
  if (st.tokenRevoked) return { ok: false, reason: 'This invitation link has been revoked by the admin.' };
  if (st.tokenExpiresAt && Date.now() > st.tokenExpiresAt) {
    return { ok: false, reason: 'This invitation link has expired.' };
  }
  return { ok: true };
}

function revokedSession(sess, tableId = null) {
  if (!sess) return false;
  const tid = tableId || sess.tableId;
  const st = tid ? store.state(tid) : null;
  if (!st) return false;
  if (st.tokenRevoked) return true;
  return Array.isArray(st.revokedSids) && st.revokedSids.includes(sess.sid);
}

function isHost(state, sid) {
  return !!sid && (state.hostSid === sid || state.hostPid === sid);
}

function currentPlayer(state) {
  return state.players[state.currentPlayerIdx] || null;
}

/* Resolve which table a request targets: explicit ?table= / ?t= or session's tableId. */
function resolveTargetTable(req, query, body = null) {
  const rawTok = sanitizeToken((body && body.token) || query.get('t') || '');
  if (rawTok) {
    const rec = store.resolveToken(rawTok);
    if (rec && rec.tableId) return { tableId: rec.tableId, token: rawTok, tokenRec: rec };
    return { tableId: null, token: rawTok, tokenRec: null };
  }
  const explicitId = (body && body.tableId) || query.get('table') || '';
  if (explicitId) return { tableId: explicitId, token: '', tokenRec: null };
  const sess = playerSession(req);
  if (sess && sess.tableId) return { tableId: sess.tableId, token: '', tokenRec: null };
  return { tableId: null, token: '', tokenRec: null };
}

/* ------------------------------------------------------------------ */
/* Transient presence (rebuilt by 5s heartbeats)                       */
/* ------------------------------------------------------------------ */

const POLL_HOLD_MS = 25000;
const POLL_TICK_MS = 350;
const BOT_DELAY_MS = 1150;
const AWAY_BOT_DELAY_MS = 1400;
const PRESENCE_STALE_MS = 15000;   // 3 missed 5s heartbeats
const HOST_GRACE_MS = 25000;

const presence = new Map();        // tableId -> Map(sid -> lastSeenMs)
const startedAt = Date.now();

function touch(tableId, sid) {
  if (!tableId || !sid) return;
  let table = presence.get(tableId);
  if (!table) { table = new Map(); presence.set(tableId, table); }
  table.set(sid, Date.now());
}

function lastSeen(tableId, sid) {
  const table = presence.get(tableId);
  return (table && table.get(sid)) || 0;
}

function isConnected(tableId, sid) {
  return !!sid && Date.now() - lastSeen(tableId, sid) < PRESENCE_STALE_MS;
}

function hostMissing(tableId, hostSid) {
  if (!hostSid) return false;
  const table = presence.get(tableId);
  if (table && table.has(hostSid)) return Date.now() - table.get(hostSid) > PRESENCE_STALE_MS;
  return Date.now() - startedAt > HOST_GRACE_MS;
}

function viewFor(tableId, sid, isAdmin = false) {
  const d = store.load(tableId);
  if (!d) return null;
  const state = d.state;
  const mySeats = state.seats.filter((s) => s.sid === sid);
  const myPlayers = state.players.filter((p) => p.sid === sid);
  const cur = currentPlayer(state);
  const tokenCheck = isTokenActive(state);
  return {
    tableId,
    label: state.label || tableId,
    seq: d.seq,
    phase: state.phase,
    shareToken: state.shareToken || null,
    tokenExpiresAt: state.tokenExpiresAt || 0,
    tokenRevoked: !!state.tokenRevoked,
    tokenActive: tokenCheck.ok,
    turnDeadline: (state.phase === 'playing' && state.turnTimeoutSec)
      ? (d.lastTs || Date.now()) + state.turnTimeoutSec * 1000
      : null,
    state,
    recentEvents: (d.recentEvents || []).map((rec) => ({
      seq: rec.seq,
      ts: rec.ts,
      type: rec.event.type,
      payload: rec.event.payload
    })),
    seats: state.seats.map((row) => ({ ...row, connected: row.sid ? isConnected(tableId, row.sid) : false })),
    players: state.players.map((pl) => ({ ...pl, connected: pl.isAI ? true : isConnected(tableId, pl.sid) })),
    you: {
      sid: sid || null,
      isAdmin: !!isAdmin,
      spectating: mySeats.length === 0 && myPlayers.length === 0,
      seats: mySeats.map((s) => ({ seat: s.seat, name: s.name, pid: s.pid })),
      seat: mySeats.length ? mySeats[0].seat : (myPlayers[0] ? myPlayers[0].seat : null),
      name: mySeats.length ? mySeats[0].name : (myPlayers[0] ? myPlayers[0].name : null),
      isHost: isHost(state, sid) || !!isAdmin,
      isPlayer: myPlayers.length > 0,
      isCurrent: !!(cur && sid && cur.sid === sid)
    }
  };
}

/* ------------------------------------------------------------------ */
/* Game flow & clocks                                                  */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// In-memory pub/sub wakeup per table so every appended event pushes to long-poll clients in <5ms
const tableWaiters = new Map(); // tableId -> Set<() => void>

function notifyTable(tableId) {
  const set = tableWaiters.get(tableId);
  if (!set || !set.size) return;
  const list = [...set];
  set.clear();
  list.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
}

function waitForTableEvent(tableId, ms, req = null) {
  return new Promise((resolve) => {
    let done = false;
    let set = tableWaiters.get(tableId);
    if (!set) { set = new Set(); tableWaiters.set(tableId, set); }
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const cur = tableWaiters.get(tableId);
      if (cur) cur.delete(finish);
      if (req) req.removeListener('close', finish);
      resolve();
    };
    set.add(finish);
    const timer = setTimeout(finish, ms);
    if (req) req.once('close', finish);
  });
}

function append(tableId, event, actor) {
  const rec = store.append(tableId, { type: event.type, payload: event.payload, actor: actor || 'system' });
  notifyTable(tableId);
  return rec;
}

function shuffleIds(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function rollInitialPlacements() {
  const placements = [];
  shuffleIds(rules.RACING_IDS).forEach((camelId) => {
    const steps = 1 + crypto.randomInt(3);
    const def = rules.CAMELS.find((c) => c.id === camelId);
    placements.push({
      camelId,
      isCrazy: false,
      steps,
      spaceIdx: steps - 1,
      dieColorHex: def ? def.hex : 0xf59e0b
    });
  });
  shuffleIds(['black', 'white']).forEach((camelId) => {
    const steps = 1 + crypto.randomInt(3);
    const def = rules.CAMELS.find((c) => c.id === camelId);
    placements.push({
      camelId,
      isCrazy: true,
      steps,
      spaceIdx: 16 - steps,
      dieColorHex: def ? def.hex : 0x64748b
    });
  });
  return placements;
}

function startRound(tableId) {
  const d = store.load(tableId);
  const st = d.state;
  const roster = [...st.seats].sort((a, b) => a.seat - b.seat);
  if (roster.length < rules.SEAT_COUNT_MIN) {
    return { ok: false, error: `Add at least ${rules.SEAT_COUNT_MIN} seats (players and robots).` };
  }
  const usedNames = new Set(roster.filter((r) => r.kind === 'ai' && r.name).map((r) => r.name));
  const pickAiName = (seat) => {
    const fresh = rules.AI_NAMES.find((n) => !usedNames.has(n));
    const chosen = fresh || `Bot ${seat + 1}`;
    usedNames.add(chosen);
    return chosen;
  };
  const players = roster.map((row) => {
    if (row.kind === 'human' && row.sid) {
      return { pid: row.pid, sid: row.sid, name: row.name, seat: row.seat, isAI: false };
    }
    const name = row.name && row.kind === 'ai'
      ? row.name
      : pickAiName(row.seat);
    return {
      pid: `ai-${tableId}-${row.seat}`,
      sid: `bot-${tableId}-${row.seat}`,
      name,
      seat: row.seat,
      isAI: true
    };
  });
  const emptyStacks = Array.from({ length: 16 }, () => []);
  append(tableId, {
    type: 'GAME_STARTED',
    payload: { players, initialStacks: emptyStacks, firstPlayerIdx: 0 }
  }, 'system');
  // Initial camel placement is a series of individual CAMEL_PLACED events on disk
  for (const placement of rollInitialPlacements()) {
    append(tableId, {
      type: 'CAMEL_PLACED',
      payload: placement
    }, 'system');
  }
  return { ok: true };
}

function postProcess(tableId) {
  let st = store.state(tableId);
  if (!st || st.phase !== 'playing') return;

  if (st.raceFinished) {
    const legPart = rules.legScoring(st, st.leg, 'finish');
    append(tableId, {
      type: 'LEG_SCORED',
      payload: {
        legNumber: st.leg, endedBy: 'finish', order: legPart.order,
        payouts: legPart.payouts, breakdown: legPart.breakdown, lines: legPart.lines
      }
    }, 'system');

    st = store.state(tableId);
    const standings = rules.getStandings(st.stacks, st.finishRunoff, st.crazyRunoff);
    const winner = st.winnerCamelId || (standings[0] && standings[0].id);
    const loser = standings.length ? standings[standings.length - 1].id : null;
    const overall = rules.overallScoring(st, winner, loser);
    append(tableId, {
      type: 'RACE_SCORED',
      payload: {
        winner, loser, order: standings.map((s) => s.id),
        payouts: overall.payouts,
        breakdown: overall.breakdown,
        lines: [...legPart.lines, ...overall.lines],
        finalStandings: overall.finalStandings
      }
    }, 'system');
    return;
  }

  if (st.pyramidTicketsLeft <= 0 && !st.raceFinished) {
    const legPart = rules.legScoring(st, st.leg, 'tickets');
    append(tableId, {
      type: 'LEG_SCORED',
      payload: {
        legNumber: st.leg, endedBy: 'tickets', order: legPart.order,
        payouts: legPart.payouts, breakdown: legPart.breakdown, lines: legPart.lines
      }
    }, 'system');
    const nextLeg = st.leg + 1;
    append(tableId, {
      type: 'LEG_STARTED',
      payload: { legNumber: nextLeg, firstPlayerIdx: st.leg % st.players.length }
    }, 'system');
  }
}

function advancePresence(tableId) {
  const d = store.load(tableId);
  if (!d) return false;
  const st = d.state;
  if (!st.hostSid || !hostMissing(tableId, st.hostSid)) return false;
  const next = st.seats.find((row) => row.kind === 'human' && row.sid && row.sid !== st.hostSid && isConnected(tableId, row.sid));
  if (!next) return false;
  append(tableId, { type: 'HOST_TRANSFERRED', payload: { fromSid: st.hostSid, toSid: next.sid, seat: next.seat } }, 'system');
  return true;
}

function advanceClock(tableId) {
  const d = store.load(tableId);
  if (!d) return false;
  const st = d.state;
  if (st.phase !== 'playing' || st.gameOver) return false;
  const timeout = Number(st.turnTimeoutSec || 0);
  const cur = currentPlayer(st);
  if (!cur || cur.isAI) return false;

  // Disconnected human -> bot takes their turn promptly so nobody waits!
  const away = !!cur.sid && !isConnected(tableId, cur.sid);
  if (away) {
    if (Date.now() - (d.lastTs || 0) < AWAY_BOT_DELAY_MS) return false;
    append(tableId, { type: 'AUTO_MOVED', payload: { playerId: cur.id } }, 'clock');
    const fresh = store.load(tableId);
    let action = rules.aiAction(fresh.state, Math.random);
    if (!rules.validateAction(fresh.state, action, cur.id).ok) {
      action = rules.randomAction(fresh.state, Math.random) || { type: 'SHAKE' };
    }
    const ev = rules.actionToEvent(fresh.state, action, cur.id, Math.random);
    if (!ev) return false;
    append(tableId, ev, 'clock');
    postProcess(tableId);
    return true;
  }

  // Connected human who stalls past turnTimeoutSec -> random legal move!
  if (!timeout || Date.now() - (d.lastTs || 0) < timeout * 1000) return false;
  append(tableId, { type: 'TURN_TIMED_OUT', payload: { playerId: cur.id } }, 'clock');
  const fresh = store.load(tableId);
  const action = rules.randomAction(fresh.state, Math.random) || { type: 'SHAKE' };
  const ev = rules.actionToEvent(fresh.state, action, cur.id, Math.random);
  if (!ev) return false;
  append(tableId, ev, 'clock');
  postProcess(tableId);
  return true;
}

function advanceBots(tableId) {
  const d = store.load(tableId);
  if (!d) return false;
  const st = d.state;
  if (st.phase !== 'playing' || st.gameOver) return false;
  const cur = currentPlayer(st);
  if (!cur || !cur.isAI) return false;
  const lastEv = d.recentEvents && d.recentEvents[d.recentEvents.length - 1];
  const lastType = lastEv && lastEv.event && lastEv.event.type;
  const minDelay = (lastType === 'CAMEL_PLACED' || lastType === 'LEG_STARTED') ? 4500 : BOT_DELAY_MS;
  if (Date.now() - (d.lastTs || 0) < minDelay) return false;

  let action = rules.aiAction(st, Math.random);
  if (!rules.validateAction(st, action, cur.id).ok) action = { type: 'SHAKE' };
  const ev = rules.actionToEvent(st, action, cur.id, Math.random);
  if (!ev) return false;
  append(tableId, ev, cur.id);
  postProcess(tableId);
  return true;
}

function doAction(tableId, pid, action) {
  const d = store.load(tableId);
  if (!d) return { status: 404, error: 'Unknown table.' };
  const check = rules.validateAction(d.state, action, pid);
  if (!check.ok) return { status: 409, error: check.error };
  const ev = rules.actionToEvent(d.state, action, pid, Math.random);
  if (!ev) return { status: 400, error: 'Unsupported action.' };
  append(tableId, ev, pid);
  postProcess(tableId);
  return { status: 200, seq: store.load(tableId).seq };
}

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel);
  if (rel.includes('..')) { res.writeHead(400); res.end('bad path'); return; }
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(400); res.end('bad path'); return; }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN'
    });
    fs.createReadStream(file).pipe(res);
  });
}

function openSeats(state) {
  return state.seats
    .filter((row) => row.kind === 'human' && !row.sid)
    .sort((a, b) => a.seat - b.seat);
}

function nextFreeSeat(state) {
  const taken = new Set(state.seats.map((row) => row.seat));
  for (let i = 0; ; i++) if (!taken.has(i)) return i;
}

function seatPlan(state, wanted) {
  const open = openSeats(state);
  if (!open.length) return { error: 'No open character seats left.' };
  if (wanted !== null && wanted !== undefined && wanted !== '') {
    const seat = Number(wanted);
    const row = open.find((s) => s.seat === seat);
    if (!row) return { error: 'That character is already taken — pick another.' };
    return { seat };
  }
  return { seat: open[0].seat };
}

/* ------------------------------------------------------------------ */
/* HTTP Router                                                         */
/* ------------------------------------------------------------------ */

async function route(req, res, pathname, query) {
  const method = req.method;

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, tables: Object.keys(store.tables()).length, seq: null });
  }

  /* ---------------- public token lookup + live long-poll (for character picker) ---------------- */

  function publicTableInfo(tableId, d, sess) {
    const st = d.state;
    const mySeats = sess ? st.seats.filter((r) => r.sid === sess.sid).map((r) => r.seat) : [];
    return {
      exists: true,
      valid: true,
      tableId,
      seq: d.seq,
      label: st.label || tableId,
      shareToken: st.shareToken || null,
      phase: st.phase,
      round: st.round,
      seatCount: st.seatCount,
      aiCount: st.aiCount,
      turnTimeoutSec: st.turnTimeoutSec,
      tokenExpiresAt: st.tokenExpiresAt || 0,
      hostSid: st.hostSid || null,
      mySeats,
      seats: st.seats.map((row) => ({
        seat: row.seat,
        kind: row.kind,
        name: row.kind === 'human' && !row.sid ? '' : row.name,
        mine: !!(sess && row.sid && row.sid === sess.sid),
        isHost: !!(row.kind === 'human' && row.sid && st.hostSid && row.sid === st.hostSid),
        connected: row.sid ? isConnected(tableId, row.sid) : false
      }))
    };
  }

  if ((pathname === '/api/table' || pathname === '/api/house' || pathname === '/api/table/poll') && method === 'GET') {
    const rawTok = sanitizeToken(query.get('t') || '');
    const sess = playerSession(req);
    const admin = adminSession(req);
    let tableId = null;

    if (rawTok) {
      const rec = store.resolveToken(rawTok);
      if (!rec) return sendJson(res, 404, { exists: false, valid: false, error: 'Invalid invitation link.' });
      tableId = rec.tableId;
    } else if (query.get('table') && admin) {
      tableId = query.get('table');
    } else if (sess && sess.tableId) {
      tableId = sess.tableId;
    } else {
      const ids = Object.keys(store.tables());
      if (!ids.length) return sendJson(res, 200, { exists: false, valid: false });
      return sendJson(res, 200, { exists: true, requiresToken: true, gameCount: ids.length });
    }

    const loadAndValidate = () => {
      const d = store.load(tableId);
      if (!d) return { status: 404, body: { exists: false, valid: false, error: 'Table no longer exists.' } };
      const st = d.state;
      const check = isTokenActive(st);
      if (!check.ok) {
        return { status: 403, body: { exists: true, valid: false, error: check.reason, revoked: !!st.tokenRevoked, expired: !st.tokenRevoked } };
      }
      if (rawTok && st.shareToken && rawTok !== st.shareToken) {
        return { status: 403, body: { exists: true, valid: false, error: 'This invitation link has been rotated. Ask the host for the new link.' } };
      }
      return { status: 200, d };
    };

    if (pathname === '/api/table/poll') {
      const since = Number(query.get('since') || 0);
      const deadline = Date.now() + POLL_HOLD_MS;
      for (;;) {
        const resCheck = loadAndValidate();
        if (resCheck.status !== 200) return sendJson(res, resCheck.status, resCheck.body);
        if (resCheck.d.seq !== since || Date.now() >= deadline || req.destroyed) {
          return sendJson(res, 200, { ...publicTableInfo(tableId, resCheck.d, sess), polled: true });
        }
        const rem = Math.max(50, deadline - Date.now());
        await waitForTableEvent(tableId, rem, req);
      }
    }

    const resCheck = loadAndValidate();
    if (resCheck.status !== 200) return sendJson(res, resCheck.status, resCheck.body);
    return sendJson(res, 200, publicTableInfo(tableId, resCheck.d, sess));
  }

  /* ---------------- join / pick character / spectate / add local player ---------------- */

  if (pathname === '/api/join' && method === 'POST') {
    const body = await readBody(req);
    const name = sanitizeName(body.name) || 'Explorer';
    const existing = playerSession(req);
    const sid = existing && existing.sid ? existing.sid : crypto.randomBytes(9).toString('hex');
    const admin = adminSession(req);

    const target = resolveTargetTable(req, query, body);
    if (!target.tableId) {
      return sendJson(res, 403, { error: 'Valid invitation link required (?t=CML-XXXX-XXXX).' });
    }
    const d = store.load(target.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    const st = d.state;

    const check = isTokenActive(st);
    if (!check.ok && !admin) {
      return sendJson(res, 403, { error: check.reason });
    }
    if (Array.isArray(st.revokedSids) && st.revokedSids.includes(sid)) {
      return sendJson(res, 403, { error: 'Your access to this table was revoked.' });
    }

    const mine = st.seats.filter((row) => row.sid === sid);
    const provided = sanitizeToken(body.token || query.get('t') || '');
    const invited = !st.shareToken || provided === st.shareToken || !!admin;
    if (!mine.length && !invited) {
      return sendJson(res, 403, { error: 'This invitation link is not valid or has been rotated.' });
    }

    // If race is already running or finished: resume if seated, otherwise spectate!
    if (st.phase !== 'lobby') {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId: target.tableId, iat: Date.now() }), { secure: isSecure(req) });
      touch(target.tableId, sid);
      if (mine.length) {
        return sendJson(res, 200, { ...viewFor(target.tableId, sid, !!admin), resumed: true });
      }
      return sendJson(res, 200, { ...viewFor(target.tableId, sid, !!admin), spectating: true });
    }

    // Explicit spectator request in lobby
    if (body.spectate) {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId: target.tableId, iat: Date.now() }), { secure: isSecure(req) });
      touch(target.tableId, sid);
      return sendJson(res, 200, { ...viewFor(target.tableId, sid, !!admin), spectating: true });
    }

    const wanted = body.seat === undefined || body.seat === null || body.seat === '' ? null : body.seat;
    // Resume existing seat(s) if no new local character requested
    if (wanted === null && mine.length && !body.addLocal) {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId: target.tableId, iat: Date.now() }), { secure: isSecure(req) });
      touch(target.tableId, sid);
      return sendJson(res, 200, { ...viewFor(target.tableId, sid, !!admin), resumed: true });
    }

    // If all human seats are full and they have a valid invite, let them watch smoothly!
    const open = openSeats(st);
    if (!open.length) {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId: target.tableId, iat: Date.now() }), { secure: isSecure(req) });
      touch(target.tableId, sid);
      return sendJson(res, 200, { ...viewFor(target.tableId, sid, !!admin), spectating: true });
    }

    const plan = seatPlan(st, wanted);
    if (plan.error) return sendJson(res, 409, { error: plan.error });
    const pid = `p-${plan.seat}-${crypto.randomBytes(3).toString('hex')}`;
    append(target.tableId, { type: 'PLAYER_JOINED', payload: { seat: plan.seat, sid, pid, name } }, sid);
    setCookie(res, 'camelup_v2_player', sign({ sid, tableId: target.tableId, iat: Date.now() }), { secure: isSecure(req) });
    touch(target.tableId, sid);
    return sendJson(res, 200, { ...viewFor(target.tableId, sid, !!admin), joined: true });
  }

  /* ---------------- lobby management ---------------- */

  if (pathname === '/api/lobby/seat' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) return sendJson(res, 403, { error: 'Only the host can change the table.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    const kind = body.kind === 'ai' ? 'ai' : 'human';
    if (d.state.seats.length >= rules.SEAT_COUNT_MAX) {
      return sendJson(res, 409, { error: `Maximum ${rules.SEAT_COUNT_MAX} seats.` });
    }
    const seat = nextFreeSeat(d.state);
    const used = d.state.seats.filter((row) => row.kind === 'ai').map((row) => row.name);
    const name = kind === 'ai'
      ? rules.AI_NAMES.find((n) => !used.includes(n)) || `Computer ${seat + 1}`
      : '';
    append(tableId, { type: 'SEAT_ADDED', payload: { seat, kind, name } }, sess ? sess.sid : 'admin');
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/lobby/remove' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) return sendJson(res, 403, { error: 'Only the host can change the table.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    const seat = Number(body.seat);
    const row = d.state.seats.find((s) => s.seat === seat);
    if (!row) return sendJson(res, 404, { error: 'No such seat.' });
    if (row.sid) return sendJson(res, 409, { error: 'That seat has a player in it — revoke instead.' });
    append(tableId, { type: 'SEAT_REMOVED', payload: { seat } }, sess ? sess.sid : 'admin');
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/lobby/token/rotate' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) {
      return sendJson(res, 403, { error: 'Only the host can issue a new link.' });
    }
    const shareToken = newShareToken();
    const ttlHours = body.ttlHours != null ? Number(body.ttlHours) : null;
    const tokenExpiresAt = ttlHours === null
      ? d.state.tokenExpiresAt
      : (ttlHours > 0 ? Date.now() + ttlHours * 3600 * 1000 : 0);
    store.markTableTokensRevoked(tableId, shareToken);
    append(tableId, { type: 'TOKEN_ROTATED', payload: { shareToken, tokenExpiresAt } }, sess ? sess.sid : 'admin');
    store.audit('TOKEN_ROTATED', { tableId, label: d.state.label, expiresAt: tokenExpiresAt });
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/lobby/token/revoke' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) {
      return sendJson(res, 403, { error: 'Only the host or admin can revoke the link.' });
    }
    store.markTableTokensRevoked(tableId, null);
    append(tableId, { type: 'TOKEN_REVOKED', payload: {} }, sess ? sess.sid : 'admin');
    store.audit('TOKEN_REVOKED', { tableId, label: d.state.label });
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/lobby/timer' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) {
      return sendJson(res, 403, { error: 'Only the host can change the timer.' });
    }
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'Set the timer before the race starts.' });
    append(tableId, { type: 'TURN_TIMER_SET', payload: { seconds: Number(body.seconds) } }, sess ? sess.sid : 'admin');
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/lobby/rename' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId || (!sess && !admin)) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    const seat = Number(body.seat);
    const name = sanitizeName(body.name);
    if (!name) return sendJson(res, 400, { error: 'Enter a name.' });
    const row = d.state.seats.find((s) => s.seat === seat);
    if (!row || row.kind !== 'human') return sendJson(res, 404, { error: 'Human seat not found.' });
    const owns = sess && row.sid === sess.sid;
    if (!owns && !admin && !(sess && isHost(d.state, sess.sid))) {
      return sendJson(res, 403, { error: 'You can only rename your own character.' });
    }
    append(tableId, { type: 'PLAYER_RENAMED', payload: { seat, name } }, sess ? sess.sid : 'admin');
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/lobby/revoke' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) {
      return sendJson(res, 403, { error: 'Only the host can revoke access.' });
    }
    const seat = Number(body.seat);
    const row = d.state.seats.find((s) => s.seat === seat);
    if (!row || !row.sid) return sendJson(res, 404, { error: 'No player in that seat.' });
    if (sess && row.sid === sess.sid && !admin) return sendJson(res, 409, { error: 'You cannot revoke your own seat.' });
    append(tableId, { type: 'PLAYER_REVOKED', payload: { sid: row.sid, seat } }, sess ? sess.sid : 'admin');
    store.audit('PLAYER_REVOKED', { tableId, seat, name: row.name || null });
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  /* ---------------- presence, state, long polling, actions ---------------- */

  if (pathname === '/api/heartbeat' && method === 'POST') {
    const sess = playerSession(req);
    const body = await readBody(req).catch(() => ({}));
    const tableId = (body && body.tableId) || (sess && sess.tableId);
    if (sess && tableId) touch(tableId, sess.sid);
    return sendJson(res, 200, { ok: true, now: Date.now() });
  }

  if (pathname === '/api/state' && method === 'GET') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const target = resolveTargetTable(req, query);
    const tableId = target.tableId;
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (sess && !admin && revokedSession(sess, tableId)) {
      return sendJson(res, 401, { error: 'Your access to this table was revoked.' });
    }
    const sid = sess ? sess.sid : null;
    if (sid) touch(tableId, sid);
    advancePresence(tableId);
    advanceClock(tableId);
    advanceBots(tableId);
    const view = viewFor(tableId, sid, !!admin);
    if (!view) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && !sid) return sendJson(res, 401, { error: 'Not seated at this table.' });
    return sendJson(res, 200, view);
  }

  if (pathname === '/api/poll' && method === 'GET') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const target = resolveTargetTable(req, query);
    const tableId = target.tableId;
    if (!tableId || (!sess && !admin)) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (sess && !admin && revokedSession(sess, tableId)) {
      return sendJson(res, 401, { error: 'Your access to this table was revoked.' });
    }
    const sid = sess ? sess.sid : null;
    const since = Number(query.get('since') || 0);
    const deadline = Date.now() + POLL_HOLD_MS;
    let view = null;
    for (;;) {
      if (sid) touch(tableId, sid);
      advancePresence(tableId);
      advanceClock(tableId);
      advanceBots(tableId);
      const d = store.load(tableId);
      if (!d) return sendJson(res, 404, { error: 'Table not found.' });
      if (d.seq !== since || Date.now() >= deadline || req.destroyed) {
        view = viewFor(tableId, sid, !!admin);
        break;
      }
      await waitForTableEvent(tableId, POLL_TICK_MS, req);
    }
    return sendJson(res, 200, view ? { ...view, polled: true } : { error: 'Table not found.' });
  }

  if (pathname === '/api/start' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (sess && !admin && revokedSession(sess, tableId)) {
      return sendJson(res, 401, { error: 'Your access to this table was revoked.' });
    }
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) return sendJson(res, 403, { error: 'Only the host can start the race.' });
    const check = isTokenActive(d.state);
    if (!check.ok && !admin) return sendJson(res, 403, { error: check.reason });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    const started = startRound(tableId);
    if (!started.ok) return sendJson(res, 409, { error: started.error });
    postProcess(tableId);
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  if (pathname === '/api/action' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!sess || !tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    touch(tableId, sess.sid);
    if (!admin && revokedSession(sess, tableId)) {
      return sendJson(res, 401, { error: 'Your access to this table was revoked.' });
    }
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (body.expectedSeq !== undefined && Number(body.expectedSeq) !== d.seq) {
      return sendJson(res, 409, { error: 'The table moved on — refreshing.', seq: d.seq });
    }
    const cur = currentPlayer(d.state);
    if (!cur) return sendJson(res, 409, { error: 'There is no turn to take.' });
    if (cur.isAI) return sendJson(res, 409, { error: 'The computer is playing. Wait for your seat.' });
    if (cur.sid !== sess.sid) return sendJson(res, 409, { error: 'It is not your turn.' });
    const result = doAction(tableId, cur.id, body.action || body);
    if (result.status !== 200) return sendJson(res, result.status, { error: result.error, seq: d.seq });
    return sendJson(res, 200, viewFor(tableId, sess.sid, !!admin));
  }

  if (pathname === '/api/reset' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    const body = await readBody(req);
    const tableId = body.tableId || (sess && sess.tableId);
    if (!tableId) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (sess && !admin && revokedSession(sess, tableId)) {
      return sendJson(res, 401, { error: 'Your access to this table was revoked.' });
    }
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && (!sess || !isHost(d.state, sess.sid))) return sendJson(res, 403, { error: 'Only the host can reopen the table.' });
    const check = isTokenActive(d.state);
    if (!check.ok && !admin) return sendJson(res, 403, { error: check.reason });
    if (d.state.phase !== 'finished') return sendJson(res, 409, { error: 'The race is still running.' });
    append(tableId, { type: 'ROUND_RESET', payload: {} }, sess ? sess.sid : 'admin');
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null, !!admin));
  }

  /* ---------------- admin ---------------- */

  if (pathname === '/api/admin/status' && method === 'GET') {
    return sendJson(res, 200, {
      configured: auth.isConfigured(PASSWORD_FILE),
      loggedIn: !!adminSession(req),
      minLength: auth.MIN_LENGTH
    });
  }

  if (pathname === '/api/admin/setup' && method === 'POST') {
    if (auth.isConfigured(PASSWORD_FILE)) {
      return sendJson(res, 409, { error: 'An admin password is already set.' });
    }
    const body = await readBody(req);
    const password = String(body.password || '');
    try {
      auth.setPassword(PASSWORD_FILE, password);
      store.audit('ADMIN_PASSWORD_SET', { fingerprint: passwordFingerprint() });
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    setCookie(res, 'camelup_v2_admin', sign({ admin: true, pwf: passwordFingerprint(), iat: Date.now() }), { maxAge: 12 * 3600, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true, created: true });
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const ip = clientIp(req);
    const now = Date.now();
    const rec = loginAttempts.get(ip);
    if (rec && rec.resetAt > now && rec.count >= 8) {
      return sendJson(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    }
    if (!auth.isConfigured(PASSWORD_FILE)) {
      return sendJson(res, 409, { error: 'Set the admin password first.' });
    }
    const body = await readBody(req);
    const password = String(body.password || '');
    if (!auth.checkPassword(PASSWORD_FILE, password)) {
      loginAttempts.set(ip, { count: (rec && rec.resetAt > now ? rec.count : 0) + 1, resetAt: now + 10 * 60 * 1000 });
      return sendJson(res, 403, { error: 'Wrong password.' });
    }
    loginAttempts.delete(ip);
    setCookie(res, 'camelup_v2_admin', sign({ admin: true, pwf: passwordFingerprint(), iat: Date.now() }), { maxAge: 12 * 3600, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/change-password' && method === 'POST') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const body = await readBody(req);
    if (!auth.checkPassword(PASSWORD_FILE, String(body.current || ''))) {
      return sendJson(res, 403, { error: 'Current password is wrong.' });
    }
    try {
      auth.setPassword(PASSWORD_FILE, String(body.password || ''));
      store.audit('ADMIN_PASSWORD_CHANGED', { fingerprint: passwordFingerprint() });
      // Safe to retire superseded older password events now that a new one is recorded
      store.pruneRedundantImportant();
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    setCookie(res, 'camelup_v2_admin', sign({ admin: true, pwf: passwordFingerprint(), iat: Date.now() }), { maxAge: 12 * 3600, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    setCookie(res, 'camelup_v2_admin', '', { maxAge: 0, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/games' && method === 'GET') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const all = Object.values(store.tables())
      .map((row) => {
        const d = store.load(row.tableId);
        const st = d ? d.state : null;
        const idx = store.readIndex(row.tableId);
        return {
          tableId: row.tableId,
          label: (st && st.label) || row.label || row.tableId,
          shareToken: (st && st.shareToken) || row.shareToken || null,
          tokenExpiresAt: (st && st.tokenExpiresAt) || 0,
          tokenRevoked: !!(st && st.tokenRevoked),
          tokenActive: st ? isTokenActive(st).ok : false,
          phase: st ? st.phase : row.phase,
          round: st ? st.round : row.round,
          seq: d ? d.seq : row.seq,
          seatCount: st ? st.seatCount : row.seatCount,
          aiCount: st ? st.aiCount : row.aiCount,
          turnTimeoutSec: st ? st.turnTimeoutSec : 60,
          checkpoints: idx && idx.checkpoints ? idx.checkpoints.length : 0,
          seats: st ? st.seats.map((s) => ({ seat: s.seat, kind: s.kind, name: s.name || '' })) : [],
          updatedAt: row.updatedAt || 0
        };
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return sendJson(res, 200, { games: all });
  }

  if ((pathname === '/api/admin/games' || pathname === '/api/admin/game') && method === 'POST') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const body = await readBody(req);
    const label = sanitizeLabel(body.label) || `Table ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
    const hostName = sanitizeName(body.name) || '';
    const seatCount = Math.max(rules.SEAT_COUNT_MIN, Math.min(rules.SEAT_COUNT_MAX, Number(body.seats) || 4));
    const robotCount = Math.max(0, Math.min(seatCount - 1, Number(body.robots) || 0));
    const turnTimeoutSec = body.turnTimeoutSec != null ? Math.max(0, Math.min(600, Number(body.turnTimeoutSec))) : 60;
    const ttlHours = body.ttlHours != null ? Number(body.ttlHours) : 24;
    const tokenExpiresAt = ttlHours > 0 ? Date.now() + ttlHours * 3600 * 1000 : 0;

    const shareToken = newShareToken();
    const tableId = store.createTable({ label, shareToken, tokenExpiresAt, turnTimeoutSec });
    store.audit('GAME_CREATED', { tableId, label, seats: seatCount, robots: robotCount, expiresAt: tokenExpiresAt });

    const existing = playerSession(req);
    const sid = existing && existing.sid ? existing.sid : crypto.randomBytes(9).toString('hex');
    const joinAsHost = body.joinAsHost !== false && !!hostName;

    let seatStart = 0;
    if (joinAsHost) {
      append(tableId, {
        type: 'PLAYER_JOINED',
        payload: { seat: 0, sid, pid: `p-0-${crypto.randomBytes(3).toString('hex')}`, name: hostName }
      }, sid);
      seatStart = 1;
    }

    // Add remaining human seats first, then robot seats (or robots after human slots)
    const humanTarget = seatCount - robotCount;
    for (let seat = seatStart; seat < seatCount; seat++) {
      const isBot = seat >= humanTarget;
      const aiName = isBot ? rules.AI_NAMES[(seat - humanTarget) % rules.AI_NAMES.length] : '';
      append(tableId, {
        type: 'SEAT_ADDED',
        payload: { seat, kind: isBot ? 'ai' : 'human', name: aiName }
      }, 'admin');
    }

    if (joinAsHost) {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId, iat: Date.now() }), { secure: isSecure(req) });
      touch(tableId, sid);
    }

    return sendJson(res, 200, {
      created: true,
      tableId,
      shareToken,
      tokenExpiresAt,
      view: viewFor(tableId, joinAsHost ? sid : null, true)
    });
  }

  if ((pathname === '/api/admin/games' || pathname === '/api/admin/game') && method === 'DELETE') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const tableId = query.get('table') || (await readBody(req).catch(() => ({}))).tableId || Object.keys(store.tables())[0];
    if (!tableId) return sendJson(res, 404, { error: 'No game found.' });
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Game not found.' });
    store.removeTable(tableId);
    store.audit('GAME_DELETED', { tableId, label: d.state.label });
    return sendJson(res, 200, { ok: true, tableId });
  }

  if (pathname === '/api/admin/replay' && method === 'GET') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin only.' });
    const tableId = query.get('table') || (playerSession(req) && playerSession(req).tableId) || Object.keys(store.tables())[0];
    if (!tableId) return sendJson(res, 404, { error: 'No game to replay.' });
    const raw = query.get('seq');
    const result = store.replayTo(tableId, raw);
    if (!result) return sendJson(res, 404, { error: 'Table not found.' });
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/admin/important-events' && method === 'GET') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin only.' });
    return sendJson(res, 200, { events: store.readImportantEvents() });
  }

  if (pathname === '/api/admin/events' && method === 'GET') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const tableId = String(query.get('table') || '');
    if (!tableId) return sendJson(res, 400, { error: 'table required' });
    const events = store.readEvents(tableId, Number(query.get('since') || 0));
    return sendJson(res, 200, { tableId, events });
  }

  if (pathname === '/api/game/events' && method === 'GET') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const events = store.readEvents(sess.tableId, Number(query.get('since') || 0));
    return sendJson(res, 200, { tableId: sess.tableId, events });
  }

  /* ---------------- static ---------------- */

  if (method === 'GET' || method === 'HEAD') {
    return serveStatic(req, res, pathname);
  }

  return sendJson(res, 404, { error: 'Not found.' });
}

const server = http.createServer((req, res) => {
  let parsed;
  try {
    parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    return sendJson(res, 400, { error: 'Bad URL.' });
  }
  const pathname = parsed.pathname;
  const started = Date.now();
  res.on('finish', () => log(req.method, req.url, res.statusCode, `${Date.now() - started}ms`));

  route(req, res, pathname, parsed.searchParams).catch((err) => {
    console.error(`${nowIso()} ERROR ${err && err.stack ? err.stack : err}`);
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || 'Server error.' });
    else try { res.end(); } catch { /* ignore */ }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`${nowIso()} camelup-v2 listening on 127.0.0.1:${PORT} data=${DATA_DIR} base=${BASE_PATH}`);
});

function shutdown(sig) {
  console.log(`${nowIso()} ${sig} — shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
