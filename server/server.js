'use strict';
/* Camel Up v2 — multiplayer server.
 * Node stdlib only: no framework, no database, no build step.
 *
 *   GET  /                       the client (public/index.html)
 *   POST /api/join               {token|none, name, seat}  -> player session
 *   GET  /api/state              projection + your seat
 *   GET  /api/house              is a game set up? public seat list
 *   GET  /api/poll?since=N       long poll: returns when the log moves (or after 25 s)
 *   POST /api/lobby/seat         host: {kind:'human'|'ai'} (add a seat)
 *   POST /api/lobby/remove       host: {seat} (empty seats and robots)
 *   POST /api/lobby/timer        host: {seconds} (0 = off, default 30)
 *   POST /api/start              host: deal a round
 *   POST /api/action             {type:'SHAKE'|'LEG_BET'|'DESERT_TILE'|'RACE_BET', ...}
 *   POST /api/reset              host: reopen the table after a finished race
 *   POST /api/admin/login        {pin}
 *   GET  /api/health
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
const HOUSE_ID = 'HOUSE';   // one table, served at the base URL
const PASSWORD_FILE = ENV.CAMELUP_V2_PASSWORD_FILE || path.join(os.homedir(), '.hermes', 'credentials', 'camelup-v2-admin-password');
const SECRET_FILE = ENV.CAMELUP_V2_SECRET_FILE || path.join(os.homedir(), 'services', 'camelup-v2', 'secret.key');
const PUBLIC_BASE = ENV.CAMELUP_V2_PUBLIC_BASE || '';   // e.g. https://apps.dymitruk.com/camelup-v2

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

const loginAttempts = new Map();  // ip -> {count, resetAt}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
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

/* Tables created before share tokens existed get one on first use. */
function ensureShareToken(tableId) {
  const d = store.load(tableId);
  if (!d || d.state.shareToken) return null;
  const token = newShareToken();
  append(tableId, { type: 'TOKEN_ROTATED', payload: { shareToken: token } }, 'system');
  store.audit('share_token_issued', { tableId });
  return token;
}

function sanitizeName(name) {
  return String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
}

function playerSession(req) {
  return verify(cookieValue(req, 'camelup_v2_player'), 60 * 24 * 3600 * 1000);
}

function adminSession(req) {
  const sess = verify(cookieValue(req, 'camelup_v2_admin'), 12 * 3600 * 1000);
  if (!sess || !sess.admin) return null;
  // A changed (or removed) password invalidates every existing admin cookie.
  if (sess.pwf !== passwordFingerprint()) return null;
  return sess;
}

function passwordFingerprint() {
  try {
    const raw = fs.readFileSync(PASSWORD_FILE, 'utf8').trim();
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  } catch {
    return 'none';
  }
}

function revokedSession(sess) {
  if (!sess) return false;
  const st = store.state(sess.tableId);
  return !!(st && Array.isArray(st.revokedSids) && st.revokedSids.includes(sess.sid));
}

function isHost(state, sid) {
  return !!sid && (state.hostSid === sid || state.hostPid === sid);
}

function currentPlayer(state) {
  return state.players[state.currentPlayerIdx] || null;
}

function viewFor(tableId, sid) {
  const d = store.load(tableId);
  if (!d) return null;
  const state = d.state;
  const mySeats = state.seats.filter((s) => s.sid === sid);
  const myPlayers = state.players.filter((p) => p.sid === sid);
  const cur = currentPlayer(state);
  return {
    tableId,
    seq: d.seq,
    phase: state.phase,
    shareToken: state.shareToken || null,
    turnDeadline: (state.phase === 'playing' && state.turnTimeoutSec)
      ? (d.lastTs || Date.now()) + state.turnTimeoutSec * 1000
      : null,
    state,
    seats: state.seats.map((row) => ({ ...row, connected: row.sid ? isConnected(tableId, row.sid) : false })),
    players: state.players.map((pl) => ({ ...pl, connected: pl.isAI ? true : isConnected(tableId, pl.sid) })),
    you: {
      sid: sid || null,
      spectating: mySeats.length === 0 && myPlayers.length === 0,
      seats: mySeats.map((s) => ({ seat: s.seat, name: s.name, pid: s.pid })),
      seat: mySeats.length ? mySeats[0].seat : (myPlayers[0] ? myPlayers[0].seat : null),
      name: mySeats.length ? mySeats[0].name : (myPlayers[0] ? myPlayers[0].name : null),
      isHost: isHost(state, sid),
      isPlayer: myPlayers.length > 0,
      isCurrent: !!(cur && sid && cur.sid === sid)
    }
  };
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Long polling: hold the request until the projection's seq differs from the
 * caller's, ticking bots while we wait. Nothing about the game is kept in this
 * process beyond the in-flight requests themselves. */
const POLL_HOLD_MS = 25000;
const POLL_TICK_MS = 350;

/* ------------------------------------------------------------------ */
/* game flow                                                           */
/* ------------------------------------------------------------------ */

function append(tableId, event, actor) {
  const rec = store.append(tableId, { type: event.type, payload: event.payload, actor: actor || 'system' });
  return rec;
}

function dealStacks() {
  const stacks = Array.from({ length: 16 }, () => []);
  rules.RACING_IDS.forEach((id) => {
    stacks[crypto.randomInt(3)].push(id);
  });
  ['black', 'white'].forEach((id) => {
    stacks[15 - crypto.randomInt(3)].push(id);
  });
  return stacks;
}

function startRound(tableId) {
  const d = store.load(tableId);
  const st = d.state;
  const roster = [...st.seats].sort((a, b) => a.seat - b.seat);
  if (roster.length < rules.SEAT_COUNT_MIN) {
    return { ok: false, error: `Add at least ${rules.SEAT_COUNT_MIN} seats (players and robots).` };
  }
  let aiIdx = 0;
  const players = roster.map((row) => {
    if (row.kind === 'human' && row.sid) {
      return { pid: row.pid, sid: row.sid, name: row.name, seat: row.seat, isAI: false };
    }
    // Open human seats and robots are played by the computer.
    const name = row.name && row.kind === 'ai'
      ? row.name
      : rules.AI_NAMES[aiIdx++ % rules.AI_NAMES.length];
    return {
      pid: `ai-${tableId}-${row.seat}`,
      sid: `bot-${tableId}-${row.seat}`,
      name,
      seat: row.seat,
      isAI: true
    };
  });
  append(tableId, {
    type: 'GAME_STARTED',
    payload: { players, initialStacks: dealStacks(), firstPlayerIdx: 0 }
  }, 'system');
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
        payouts: legPart.payouts, lines: legPart.lines
      }
    }, 'system');

    st = store.state(tableId);
    const standings = rules.getStandings(st.stacks);
    const winner = st.winnerCamelId || (standings[0] && standings[0].id);
    const loser = standings.length ? standings[standings.length - 1].id : null;
    const overall = rules.overallScoring(st, winner, loser);
    append(tableId, {
      type: 'RACE_SCORED',
      payload: {
        winner, loser, order: standings.map((s) => s.id),
        payouts: overall.payouts,
        lines: [...legPart.lines, ...overall.lines],
        finalStandings: overall.finalStandings
      }
    }, 'system');
      return;
  }

  if (st.pyramidTicketsLeft <= 0 && !st.raceFinished) {
    const legPart = rules.legScoring(st, st.leg, 'dice');
    append(tableId, {
      type: 'LEG_SCORED',
      payload: {
        legNumber: st.leg, endedBy: 'dice', order: legPart.order,
        payouts: legPart.payouts, lines: legPart.lines
      }
    }, 'system');
    const nextLeg = st.leg + 1;
    append(tableId, {
      type: 'LEG_STARTED',
      payload: { legNumber: nextLeg, firstPlayerIdx: (st.leg) % st.players.length }
    }, 'system');
    }

  // Bots are advanced lazily by the next request (see advanceBots); no timers.
}

/* One bot action if it is a computer player's turn and the last event is old
 * enough. Called on state reads and on the SSE heartbeat, so any request can
 * move the game forward — nothing has to stay resident in this process. */
const BOT_DELAY_MS = 900;
const PRESENCE_STALE_MS = 15000;   // two missed 5s heartbeats
const HOST_GRACE_MS = 30000;

/* Transient presence: deliberately not event-sourced. It only answers "is this
 * browser here right now?" and is rebuilt by the 5s heartbeats. */
const presence = new Map();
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

/* Hand the crown to the next connected human when the host disappears. */
function advancePresence(tableId) {
  const d = store.load(tableId);
  if (!d) return false;
  const st = d.state;
  if (!st.hostSid || !hostMissing(tableId, st.hostSid)) return false;
  const next = st.seats.find((row) => row.kind === 'human' && row.sid && isConnected(tableId, row.sid));
  if (!next) return false;
  append(tableId, { type: 'HOST_TRANSFERRED', payload: { fromSid: st.hostSid, toSid: next.sid, seat: next.seat } }, 'system');
  return true;
}

/* Turn timer: if the current seat is human and the last event is older than the
 * table's timeout, log the timeout and play a random legal action for them. */
function advanceClock(tableId) {
  const d = store.load(tableId);
  if (!d) return false;
  const st = d.state;
  if (st.phase !== 'playing' || st.gameOver) return false;
  const timeout = Number(st.turnTimeoutSec || 0);
  const cur = currentPlayer(st);
  if (!cur || cur.isAI) return false;          // bots have their own faster clock

  // A disconnected player is played by the bot as soon as their turn comes up.
  const away = !!cur.sid && !isConnected(tableId, cur.sid);
  if (away) {
    if (Date.now() - (d.lastTs || 0) < BOT_DELAY_MS) return false;
    append(tableId, { type: 'AUTO_MOVED', payload: { playerId: cur.id } }, 'clock');
    const fresh = store.load(tableId);
    const action = rules.aiAction(fresh.state, cur.id) || rules.randomAction(fresh.state, Math.random) || { type: 'SHAKE' };
    const ev = rules.actionToEvent(fresh.state, action, cur.id, Math.random);
    if (!ev) return false;
    append(tableId, ev, 'clock');
    postProcess(tableId);
    return true;
  }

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
  if (Date.now() - (d.lastTs || 0) < BOT_DELAY_MS) return false;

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
/* HTTP                                                                */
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

function seatPlan(state, sid, wanted) {
  const open = openSeats(state);
  if (!open.length) return { error: 'The host has not opened a seat for you yet.' };
  if (wanted !== null && wanted !== undefined && wanted !== '') {
    const seat = Number(wanted);
    const row = open.find((s) => s.seat === seat);
    if (!row) return { error: 'That seat is not open — pick another one.' };
    return { seat };
  }
  return { seat: open[0].seat };
}

function seatCap() {
  return rules.SEAT_COUNT_MAX;
}

async function route(req, res, pathname, query) {
  const method = req.method;

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, tables: Object.keys(store.tables()).length, seq: null });
  }

  /* ---------------- player session ---------------- */

  if (pathname === '/api/house' && method === 'GET') {
    const d = store.load(HOUSE_ID);
    if (!d) return sendJson(res, 200, { exists: false });
    const st = d.state;
    return sendJson(res, 200, {
      exists: true,
      tableId: HOUSE_ID,
      phase: st.phase,
      seatCount: st.seatCount,
      aiCount: st.aiCount,
      seats: st.seats.map((row) => ({
        seat: row.seat,
        kind: row.kind,
        name: row.kind === 'human' && !row.sid ? '' : row.name
      }))
    });
  }

  if (pathname === '/api/join' && method === 'POST') {
    const body = await readBody(req);
    const name = sanitizeName(body.name) || 'Explorer';
    const existing = playerSession(req);
    const sid = existing && existing.sid ? existing.sid : crypto.randomBytes(9).toString('hex');

    const d = store.load(HOUSE_ID);
    if (!d) return sendJson(res, 409, { error: 'The host has not set up a game yet.' });
    ensureShareToken(HOUSE_ID);
    const d2 = store.load(HOUSE_ID);
    const st = d2.state;
    if (Array.isArray(st.revokedSids) && st.revokedSids.includes(sid)) {
      return sendJson(res, 403, { error: 'Your access to this table was revoked.' });
    }
    const mine = st.seats.filter((row) => row.sid === sid);
    const provided = sanitizeToken(body.token || new URL(req.url, 'http://localhost').searchParams.get('t'));
    const invited = !st.shareToken || provided === st.shareToken;
    if (!mine.length && !invited) {
      return sendJson(res, 403, { error: 'This invitation link is not valid. Ask the host for a fresh one.' });
    }

    if (st.phase !== 'lobby') {
      if (!mine.length) {
        if (body.spectate) {
          setCookie(res, 'camelup_v2_player', sign({ sid, tableId: HOUSE_ID, iat: Date.now() }), { secure: isSecure(req) });
          touch(HOUSE_ID, sid);
          return sendJson(res, 200, { ...viewFor(HOUSE_ID, sid), spectating: true });
        }
        return sendJson(res, 409, {
          canSpectate: true,
          error: st.phase === 'finished'
            ? 'This race has finished. The host can open a new round.'
            : 'Every seat is taken. You can watch this race.'
        });
      }
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId: HOUSE_ID, iat: Date.now() }), { secure: isSecure(req) });
      return sendJson(res, 200, { ...viewFor(HOUSE_ID, sid), resumed: true });
    }

    const wanted = body.seat === undefined || body.seat === null || body.seat === '' ? null : body.seat;
    if (wanted === null && mine.length) {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId: HOUSE_ID, iat: Date.now() }), { secure: isSecure(req) });
      return sendJson(res, 200, { ...viewFor(HOUSE_ID, sid), resumed: true });
    }

    const plan = seatPlan(st, sid, wanted);
    if (plan.error) return sendJson(res, 409, { error: plan.error });
    const pid = `p-${plan.seat}-${crypto.randomBytes(3).toString('hex')}`;
    append(HOUSE_ID, { type: 'PLAYER_JOINED', payload: { seat: plan.seat, sid, pid, name } }, sid);
    setCookie(res, 'camelup_v2_player', sign({ sid, tableId: HOUSE_ID, iat: Date.now() }), { secure: isSecure(req) });
    touch(HOUSE_ID, sid);
    return sendJson(res, 200, { ...viewFor(HOUSE_ID, sid), joined: true });
  }

  if (pathname === '/api/lobby/seat' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid) && !adminSession(req)) return sendJson(res, 403, { error: 'Only the host can change the table.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    const body = await readBody(req);
    const kind = body.kind === 'ai' ? 'ai' : 'human';
    if (d.state.seats.length >= seatCap()) {
      return sendJson(res, 409, { error: `This table is full (${seatCap()} seats).` });
    }
    const seat = nextFreeSeat(d.state);
    const used = d.state.seats.filter((row) => row.kind === 'ai').map((row) => row.name);
    const name = kind === 'ai'
      ? rules.AI_NAMES.find((n) => !used.includes(n)) || `Computer ${seat + 1}`
      : '';
    append(sess.tableId, { type: 'SEAT_ADDED', payload: { seat, kind, name } }, sess.sid);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/lobby/remove' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid) && !adminSession(req)) return sendJson(res, 403, { error: 'Only the host can change the table.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    const body = await readBody(req);
    const seat = Number(body.seat);
    const row = d.state.seats.find((s) => s.seat === seat);
    if (!row) return sendJson(res, 404, { error: 'No such seat.' });
    if (row.sid) return sendJson(res, 409, { error: 'That seat has a player in it.' });
    append(sess.tableId, { type: 'SEAT_REMOVED', payload: { seat } }, sess.sid);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/lobby/token/rotate' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid) && !adminSession(req)) {
      return sendJson(res, 403, { error: 'Only the host can issue a new link.' });
    }
    const shareToken = newShareToken();
    append(sess.tableId, { type: 'TOKEN_ROTATED', payload: { shareToken } }, sess.sid);
    store.audit('share_token_rotated', { tableId: sess.tableId });
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/lobby/timer' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid) && !adminSession(req)) {
      return sendJson(res, 403, { error: 'Only the host can change the timer.' });
    }
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'Set the timer before the race starts.' });
    const body = await readBody(req);
    append(sess.tableId, { type: 'TURN_TIMER_SET', payload: { seconds: Number(body.seconds) } }, sess.sid);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/lobby/revoke' && method === 'POST') {
    const sess = playerSession(req);
    const admin = adminSession(req);
    if (!sess && !admin) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const tableId = sess ? sess.tableId : HOUSE_ID;
    const d = store.load(tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!admin && !isHost(d.state, sess.sid)) {
      return sendJson(res, 403, { error: 'Only the host can revoke access.' });
    }
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'Revoke seats before the race starts.' });
    const body = await readBody(req);
    const seat = Number(body.seat);
    const row = d.state.seats.find((s) => s.seat === seat);
    if (!row || !row.sid) return sendJson(res, 404, { error: 'No player in that seat.' });
    if (sess && row.sid === sess.sid) return sendJson(res, 409, { error: 'You cannot revoke your own seat.' });
    append(tableId, { type: 'PLAYER_REVOKED', payload: { sid: row.sid, seat } }, sess ? sess.sid : 'admin');
    store.audit('player_revoked', { tableId, seat, name: row.name || null });
    return sendJson(res, 200, viewFor(tableId, sess ? sess.sid : null));
  }

  if (pathname === '/api/heartbeat' && method === 'POST') {
    const sess = playerSession(req);
    if (sess) touch(sess.tableId, sess.sid);
    return sendJson(res, 200, { ok: true, now: Date.now() });
  }

  if (pathname === '/api/state' && method === 'GET') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (revokedSession(sess)) {
      // Keep the cookie: the revoked sid must stay locked out, not rotate to a new one.
      return sendJson(res, 401, { error: 'Your seat was revoked by the host.' });
    }
    touch(sess.tableId, sess.sid);
    advancePresence(sess.tableId);
    advanceClock(sess.tableId);
    advanceBots(sess.tableId);
    const view = viewFor(sess.tableId, sess.sid);
    if (!view) return sendJson(res, 404, { error: 'Table not found.' });
    return sendJson(res, 200, view);
  }

  if (pathname === '/api/poll' && method === 'GET') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (revokedSession(sess)) {
      // Keep the cookie: the revoked sid must stay locked out, not rotate to a new one.
      return sendJson(res, 401, { error: 'Your seat was revoked by the host.' });
    }
    const since = Number(query.get('since') || 0);
    const deadline = Date.now() + POLL_HOLD_MS;
    let view = null;
    for (;;) {
      touch(sess.tableId, sess.sid);
      advancePresence(sess.tableId);
      advanceClock(sess.tableId);
      advanceBots(sess.tableId);
      const d = store.load(sess.tableId);
      if (!d) return sendJson(res, 404, { error: 'Table not found.' });
      if (d.seq !== since || Date.now() >= deadline) {
        view = viewFor(sess.tableId, sess.sid);
        break;
      }
      await sleep(POLL_TICK_MS);
    }
    return sendJson(res, 200, view ? { ...view, polled: true } : { error: 'Table not found.' });
  }

  if (pathname === '/api/start' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (revokedSession(sess)) {
      // Keep the cookie: the revoked sid must stay locked out, not rotate to a new one.
      return sendJson(res, 401, { error: 'Your seat was revoked by the host.' });
    }
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid) && !adminSession(req)) return sendJson(res, 403, { error: 'Only the host can start the race.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    const started = startRound(sess.tableId);
    if (!started.ok) return sendJson(res, 409, { error: started.error });
    postProcess(sess.tableId);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/action' && method === 'POST') {
    const sess = playerSession(req);
    if (sess) touch(sess.tableId, sess.sid);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (revokedSession(sess)) {
      // Keep the cookie: the revoked sid must stay locked out, not rotate to a new one.
      return sendJson(res, 401, { error: 'Your seat was revoked by the host.' });
    }
    const body = await readBody(req);
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (body.expectedSeq !== undefined && Number(body.expectedSeq) !== d.seq) {
      return sendJson(res, 409, { error: 'The table moved on — refreshing.', seq: d.seq });
    }
    const cur = currentPlayer(d.state);
    if (!cur) return sendJson(res, 409, { error: 'There is no turn to take.' });
    if (cur.isAI) return sendJson(res, 409, { error: 'The computer is playing. Wait for your seat.' });
    if (cur.sid !== sess.sid) return sendJson(res, 409, { error: 'It is not your turn.' });
    const result = doAction(sess.tableId, cur.id, body.action || body);
    if (result.status !== 200) return sendJson(res, result.status, { error: result.error, seq: d.seq });
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/reset' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (revokedSession(sess)) {
      // Keep the cookie: the revoked sid must stay locked out, not rotate to a new one.
      return sendJson(res, 401, { error: 'Your seat was revoked by the host.' });
    }
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid) && !adminSession(req)) return sendJson(res, 403, { error: 'Only the host can reopen the table.' });
    if (d.state.phase !== 'finished') return sendJson(res, 409, { error: 'The race is still running.' });
    append(sess.tableId, { type: 'ROUND_RESET', payload: {} }, sess.sid);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  /* ---------------- admin ---------------- */

  if (pathname === '/api/admin/replay' && method === 'GET') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin only.' });
    const url = new URL(req.url, 'http://localhost');
    const raw = url.searchParams.get('seq');
    const events = store.readEvents(HOUSE_ID, 0);
    const lastSeq = events.length ? events[events.length - 1].seq : 0;
    const upto = raw === null || raw === 'last' || raw === ''
      ? lastSeq
      : Math.max(0, Math.min(lastSeq, Number(raw) || 0));
    let state = rules.createState();
    let shown = null;
    for (const rec of events) {
      if (rec.seq > upto) break;
      state = rules.apply(state, rec.event);
      shown = rec;
    }
    return sendJson(res, 200, {
      seq: upto,
      lastSeq,
      state,
      event: shown ? { seq: shown.seq, type: shown.event.type, payload: shown.event.payload, ts: shown.ts } : null
    });
  }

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
      store.audit('admin_password_set', { fingerprint: passwordFingerprint() });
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
      store.audit('admin_password_changed', { fingerprint: passwordFingerprint() });
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    setCookie(res, 'camelup_v2_admin', '', { maxAge: 0, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/game' && method === 'POST') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const body = await readBody(req);
    const name = sanitizeName(body.name) || 'Host';
    const seatCount = Math.max(rules.SEAT_COUNT_MIN, Math.min(rules.SEAT_COUNT_MAX, Number(body.seats) || 4));
    const robotCount = Math.max(0, Math.min(seatCount - 1, Number(body.robots) || 0));

    if (store.load(HOUSE_ID)) {
      return sendJson(res, 409, { error: 'A game already exists — delete it or open a new round.' });
    }
    const existing = playerSession(req);
    const sid = existing && existing.sid ? existing.sid : crypto.randomBytes(9).toString('hex');

    const shareToken = newShareToken();
    store.createHouse(HOUSE_ID, shareToken);
    store.audit('game_created', { tableId: HOUSE_ID, seats: seatCount, robots: robotCount });
    append(HOUSE_ID, {
      type: 'PLAYER_JOINED',
      payload: { seat: 0, sid, pid: `p-0-${crypto.randomBytes(3).toString('hex')}`, name }
    }, sid);
    // Seat 1..n: the chosen number of robots first, then open human seats.
    for (let seat = 1; seat < seatCount; seat++) {
      append(HOUSE_ID, {
        type: 'SEAT_ADDED',
        payload: { seat, kind: seat <= robotCount ? 'ai' : 'human', name: '' }
      }, 'admin');
    }
    setCookie(res, 'camelup_v2_player', sign({ sid, tableId: HOUSE_ID, iat: Date.now() }), { secure: isSecure(req) });
    return sendJson(res, 200, { ...viewFor(HOUSE_ID, sid), created: true });
  }

  if (pathname === '/api/admin/game' && method === 'DELETE') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const d = store.load(HOUSE_ID);
    if (!d) return sendJson(res, 404, { error: 'No game set up.' });
    if (d.state.phase === 'playing') return sendJson(res, 409, { error: 'Finish or abandon the race first.' });
    store.removeTable(HOUSE_ID);
    store.audit('game_deleted', { tableId: HOUSE_ID });
    setCookie(res, 'camelup_v2_player', '', { maxAge: 0, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true });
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

if (store.load(HOUSE_ID)) ensureShareToken(HOUSE_ID);

server.listen(PORT, '127.0.0.1', () => {
  console.log(`${nowIso()} camelup-v2 listening on 127.0.0.1:${PORT} data=${DATA_DIR} base=${BASE_PATH}`);
  // Nothing to resume: state lives in the log, bots advance on the next request.
});

function shutdown(sig) {
  console.log(`${nowIso()} ${sig} — shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
