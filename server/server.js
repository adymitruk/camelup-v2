'use strict';
/* Camel Up v2 — multiplayer server.
 * Node stdlib only: no framework, no database, no build step.
 *
 *   GET  /                       the client (public/index.html)
 *   POST /api/join               {token|none, name, seat}  -> player session
 *   GET  /api/state              projection + your seat
 *   GET  /api/stream             SSE, pushes a snapshot after every event
 *   POST /api/config             host: {seatCount, aiCount}
 *   POST /api/start              host: deal a round
 *   POST /api/action             {type:'SHAKE'|'LEG_BET'|'DESERT_TILE'|'RACE_BET', ...}
 *   POST /api/reset              host: reopen the table after a finished race
 *   POST /api/admin/login        {pin}
 *   GET  /api/admin/invites      list + share URLs
 *   POST /api/admin/invite       {label, seats, ttlHours}
 *   POST /api/admin/revoke       {code}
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

const sseClients = new Map();     // tableId -> Set<{res, pid}>
const aiTimers = new Map();       // tableId -> timeout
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
  const inv = store.invite(state.inviteCode);
  const cur = currentPlayer(state);
  return {
    tableId,
    seq: d.seq,
    phase: state.phase,
    invite: inv ? { code: inv.code, label: inv.label, maxSeats: inv.maxSeats, expiresAt: inv.expiresAt } : null,
    state,
    you: {
      sid: sid || null,
      seats: mySeats.map((s) => ({ seat: s.seat, name: s.name, pid: s.pid })),
      seat: mySeats.length ? mySeats[0].seat : (myPlayers[0] ? myPlayers[0].seat : null),
      name: mySeats.length ? mySeats[0].name : (myPlayers[0] ? myPlayers[0].name : null),
      isHost: isHost(state, sid),
      isPlayer: myPlayers.length > 0,
      isCurrent: !!(cur && sid && cur.sid === sid)
    }
  };
}

function inviteUrl(req, code) {
  const base = PUBLIC_BASE
    ? PUBLIC_BASE.replace(/\/$/, '')
    : `${isSecure(req) ? 'https' : 'http'}://${req.headers.host || `127.0.0.1:${PORT}`}${BASE_PATH}`;
  return `${base}/?t=${encodeURIComponent(code)}`;
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */

function subscribe(tableId, req, res, sid) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 3000\n\n');
  res.write(`event: hello\ndata: ${JSON.stringify({ tableId, seq: (store.load(tableId) || {}).seq || 0 })}\n\n`);
  if (!sseClients.has(tableId)) sseClients.set(tableId, new Set());
  const client = { res, sid };
  sseClients.get(tableId).add(client);
  req.on('close', () => {
    const set = sseClients.get(tableId);
    if (set) { set.delete(client); if (!set.size) sseClients.delete(tableId); }
  });
}

function broadcast(tableId) {
  const set = sseClients.get(tableId);
  if (!set || !set.size) return;
  const d = store.load(tableId);
  if (!d) return;
  for (const client of [...set]) {
    try {
      const view = viewFor(tableId, client.sid);
      client.res.write(`event: state\ndata: ${JSON.stringify(view)}\n\n`);
    } catch {
      try { client.res.end(); } catch { /* ignore */ }
      set.delete(client);
    }
  }
}

setInterval(() => {
  for (const set of sseClients.values()) {
    for (const client of [...set]) {
      try { client.res.write(': ping\n\n'); } catch { set.delete(client); }
    }
  }
}, 25000).unref();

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
  const seatCount = st.seatCount;
  const humans = [...st.seats].sort((a, b) => a.seat - b.seat);
  const bySeat = new Map(humans.map((h) => [h.seat, h]));
  const players = [];
  let aiIdx = 0;
  for (let seat = 0; seat < seatCount; seat++) {
    const human = bySeat.get(seat);
    if (human) {
      players.push({ pid: human.pid, sid: human.sid, name: human.name, seat, isAI: false });
    } else {
      players.push({
        pid: `ai-${tableId}-${seat}`,
        sid: `bot-${tableId}-${seat}`,
        name: rules.AI_NAMES[aiIdx % rules.AI_NAMES.length],
        seat,
        isAI: true
      });
      aiIdx += 1;
    }
  }
  append(tableId, {
    type: 'GAME_STARTED',
    payload: { players, initialStacks: dealStacks(), firstPlayerIdx: 0 }
  }, 'system');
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
    broadcast(tableId);
    return;
  }

  if (st.rolledCount >= 5) {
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
    broadcast(tableId);
  }

  scheduleAI(tableId);
}

function clearAI(tableId) {
  const t = aiTimers.get(tableId);
  if (t) { clearTimeout(t); aiTimers.delete(tableId); }
}

function scheduleAI(tableId) {
  clearAI(tableId);
  const d = store.load(tableId);
  if (!d) return;
  const st = d.state;
  if (st.phase !== 'playing' || st.gameOver) return;
  const player = st.players[st.currentPlayerIdx];
  if (!player || !player.isAI) return;
  const turnSeq = d.seq;

  const timer = setTimeout(() => {
    aiTimers.delete(tableId);
    const cur = store.load(tableId);
    if (!cur || cur.seq !== turnSeq) return;
    const s = cur.state;
    if (s.phase !== 'playing' || s.gameOver) return;
    const ai = s.players[s.currentPlayerIdx];
    if (!ai || !ai.isAI) return;

    let action = rules.aiAction(s, Math.random);
    if (!rules.validateAction(s, action, ai.id).ok) action = { type: 'SHAKE' };
    const ev = rules.actionToEvent(s, action, ai.id, Math.random);
    if (!ev) return;
    append(tableId, ev, ai.id);
    broadcast(tableId);
    postProcess(tableId);
  }, 1200);
  timer.unref();
  aiTimers.set(tableId, timer);
}

function doAction(tableId, pid, action) {
  const d = store.load(tableId);
  if (!d) return { status: 404, error: 'Unknown table.' };
  const check = rules.validateAction(d.state, action, pid);
  if (!check.ok) return { status: 409, error: check.error };
  const ev = rules.actionToEvent(d.state, action, pid, Math.random);
  if (!ev) return { status: 400, error: 'Unsupported action.' };
  append(tableId, ev, pid);
  broadcast(tableId);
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

function seatPlan(state, sid, wanted) {
  const humanSeats = Math.max(1, state.seatCount - state.aiCount);
  const taken = new Map(state.seats.map((s) => [s.seat, s]));
  if (wanted !== null && wanted !== undefined && wanted !== '') {
    const seat = Number(wanted);
    if (!Number.isInteger(seat) || seat < 0 || seat >= humanSeats) return { error: 'That seat is not available.' };
    const row = taken.get(seat);
    if (row) {
      if (row.sid === sid) return { seat, already: true };
      return { error: 'That seat is taken — pick another one.' };
    }
    return { seat };
  }
  for (let i = 0; i < humanSeats; i++) {
    if (!taken.has(i)) return { seat: i };
  }
  return { error: 'No free seats on this table.' };
}

async function route(req, res, pathname, query) {
  const method = req.method;

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, tables: Object.keys(store.tables()).length, seq: null });
  }

  /* ---------------- player session ---------------- */

  if (pathname === '/api/table' && method === 'GET') {
    const code = String(query.get('t') || '').trim().toUpperCase();
    const usable = store.inviteUsable(code);
    if (!usable.ok) return sendJson(res, 403, { error: usable.error });
    const inv = usable.invite;
    const tableId = inv.tableId;
    if (!tableId) {
      return sendJson(res, 200, {
        invite: { code: inv.code, label: inv.label, maxSeats: inv.maxSeats, expiresAt: inv.expiresAt },
        table: null
      });
    }
    const st = store.state(tableId);
    if (!st) return sendJson(res, 404, { error: 'Table not found.' });
    return sendJson(res, 200, {
      invite: { code: inv.code, label: inv.label, maxSeats: inv.maxSeats, expiresAt: inv.expiresAt },
      table: {
        tableId, phase: st.phase, seatCount: st.seatCount, aiCount: st.aiCount,
        seats: st.seats, hostPid: st.hostPid, players: st.players.map((p) => ({ name: p.name, isAI: p.isAI }))
      }
    });
  }

  if (pathname === '/api/join' && method === 'POST') {
    const body = await readBody(req);
    const token = String(body.token || query.get('t') || '').trim().toUpperCase();
    const name = sanitizeName(body.name) || 'Explorer';
    const existing = playerSession(req);
    const sid = existing && existing.sid ? existing.sid : crypto.randomBytes(9).toString('hex');

    // Reconnect with no new invite: the cookie names the table.
    if (!token) {
      if (!existing || !store.load(existing.tableId)) {
        return sendJson(res, 400, { error: 'An invite link is required.' });
      }
      const view = viewFor(existing.tableId, sid);
      if (!view) return sendJson(res, 404, { error: 'Table not found.' });
      return sendJson(res, 200, { ...view, resumed: true });
    }

    const usable = store.inviteUsable(token);
    if (!usable.ok) return sendJson(res, 403, { error: usable.error });

    let invite = usable.invite;
    let tableId = invite.tableId;
    if (!tableId) {
      tableId = store.createTable(invite);
      invite = store.invite(token);
      tableId = invite.tableId;
    }

    const d = store.load(tableId);
    if (!d) return sendJson(res, 500, { error: 'Could not open the table.' });
    const st = d.state;
    const mine = st.seats.filter((s) => s.sid === sid);

    // Mid-game: only browsers that already own a seat may come back.
    if (st.phase !== 'lobby') {
      if (!mine.length) {
        return sendJson(res, 409, {
          error: st.phase === 'finished'
            ? 'This race has finished. Ask the host to open a new round.'
            : 'The race is already running. Ask the host for a seat next round.'
        });
      }
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId, iat: Date.now() }), { secure: isSecure(req) });
      return sendJson(res, 200, { ...viewFor(tableId, sid), resumed: true });
    }

    // Lobby: with a seat request we add a player on this screen; without one we resume.
    const wanted = body.seat === undefined || body.seat === null || body.seat === '' ? null : body.seat;
    if (wanted === null && mine.length) {
      setCookie(res, 'camelup_v2_player', sign({ sid, tableId, iat: Date.now() }), { secure: isSecure(req) });
      return sendJson(res, 200, { ...viewFor(tableId, sid), resumed: true });
    }

    const plan = seatPlan(st, sid, wanted);
    if (plan.error) return sendJson(res, 409, { error: plan.error });
    if (!plan.already) {
      const pid = `p-${plan.seat}-${crypto.randomBytes(3).toString('hex')}`;
      append(tableId, { type: 'PLAYER_JOINED', payload: { seat: plan.seat, sid, pid, name } }, sid);
      broadcast(tableId);
    }
    setCookie(res, 'camelup_v2_player', sign({ sid, tableId, iat: Date.now() }), { secure: isSecure(req) });
    return sendJson(res, 200, { ...viewFor(tableId, sid), joined: true });
  }

  if (pathname === '/api/seat/add' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race already started.' });
    const body = await readBody(req);
    const name = sanitizeName(body.name);
    if (!name) return sendJson(res, 400, { error: 'Give the player a name.' });
    const plan = seatPlan(d.state, sess.sid, body.seat);
    if (plan.error) return sendJson(res, 409, { error: plan.error });
    if (!plan.already) {
      const pid = `p-${plan.seat}-${crypto.randomBytes(3).toString('hex')}`;
      append(sess.tableId, { type: 'PLAYER_JOINED', payload: { seat: plan.seat, sid: sess.sid, pid, name } }, sess.sid);
      broadcast(sess.tableId);
    }
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/state' && method === 'GET') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const view = viewFor(sess.tableId, sess.sid);
    if (!view) return sendJson(res, 404, { error: 'Table not found.' });
    return sendJson(res, 200, view);
  }

  if (pathname === '/api/stream' && method === 'GET') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    if (!store.load(sess.tableId)) return sendJson(res, 404, { error: 'Table not found.' });
    return subscribe(sess.tableId, req, res, sess.sid);
  }

  if (pathname === '/api/config' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    const st = d.state;
    if (!isHost(st, sess.sid)) return sendJson(res, 403, { error: 'Only the host can change the table.' });
    if (st.phase !== 'lobby') return sendJson(res, 409, { error: 'The table is already playing.' });

    const body = await readBody(req);
    const invite = store.invite(st.inviteCode);
    const maxSeats = invite ? invite.maxSeats : rules.SEAT_COUNT_MAX;
    const seatCount = Math.max(rules.SEAT_COUNT_MIN, Math.min(maxSeats, Number(body.seatCount) || st.seatCount));
    const aiCount = Math.max(0, Math.min(seatCount - 1, Number(body.aiCount) || 0));
    const humanSeats = seatCount - aiCount;
    const highestSeat = st.seats.reduce((m, s) => Math.max(m, s.seat), -1);
    if (highestSeat >= humanSeats) {
      return sendJson(res, 409, { error: 'Those settings would remove a seated player.' });
    }
    append(sess.tableId, { type: 'SEAT_CONFIGURED', payload: { seatCount, aiCount } }, sess.sid);
    broadcast(sess.tableId);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/start' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid)) return sendJson(res, 403, { error: 'Only the host can start the race.' });
    if (d.state.phase !== 'lobby') return sendJson(res, 409, { error: 'The race is already running.' });
    if (!d.state.seats.length) return sendJson(res, 409, { error: 'Nobody is seated yet.' });
    startRound(sess.tableId);
    broadcast(sess.tableId);
    postProcess(sess.tableId);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
  }

  if (pathname === '/api/action' && method === 'POST') {
    const sess = playerSession(req);
    if (!sess) return sendJson(res, 401, { error: 'Not seated at a table.' });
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
    const d = store.load(sess.tableId);
    if (!d) return sendJson(res, 404, { error: 'Table not found.' });
    if (!isHost(d.state, sess.sid)) return sendJson(res, 403, { error: 'Only the host can reopen the table.' });
    if (d.state.phase !== 'finished') return sendJson(res, 409, { error: 'The race is still running.' });
    append(sess.tableId, { type: 'ROUND_RESET', payload: {} }, sess.sid);
    broadcast(sess.tableId);
    return sendJson(res, 200, viewFor(sess.tableId, sess.sid));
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
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    setCookie(res, 'camelup_v2_admin', '', { maxAge: 0, secure: isSecure(req) });
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/admin/invites' && method === 'GET') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const tables = store.tables();
    const invites = store.invitesList().map((inv) => {
      const t = inv.tableId ? tables[inv.tableId] : null;
      return {
        ...inv,
        url: inviteUrl(req, inv.code),
        table: t ? { phase: t.phase, round: t.round, players: t.players, seats: t.seats, updatedAt: t.updatedAt } : null
      };
    });
    return sendJson(res, 200, { invites });
  }

  if (pathname === '/api/admin/invite' && method === 'POST') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const body = await readBody(req);
    const inv = store.issueInvite({
      label: sanitizeName(body.label) || 'Table',
      maxSeats: Number(body.seats) || 6,
      ttlHours: Number(body.ttlHours) || 0
    });
    return sendJson(res, 200, { invite: { ...inv, url: inviteUrl(req, inv.code) } });
  }

  if (pathname === '/api/admin/revoke' && method === 'POST') {
    if (!adminSession(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    const body = await readBody(req);
    const inv = store.revokeInvite(body.code);
    if (!inv) return sendJson(res, 404, { error: 'Unknown invite.' });
    return sendJson(res, 200, { ok: true, invite: { ...inv, url: inviteUrl(req, inv.code) } });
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
  // Resume bots for tables that were mid-game when the process restarted.
  for (const tableId of Object.keys(store.tables())) {
    try {
      const st = store.state(tableId);
      if (st && st.phase === 'playing' && !st.gameOver) scheduleAI(tableId);
    } catch (err) {
      console.error(`${nowIso()} resume failed for ${tableId}: ${err.message}`);
    }
  }
});

function shutdown(sig) {
  console.log(`${nowIso()} ${sig} — shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
