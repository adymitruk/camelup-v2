'use strict';
/* Camel Up v2 — pure deterministic rules engine.
 * Every random outcome (die drawn, pips, grey-die face, payouts) is carried
 * inside the event payload so replaying any event slice reproduces state identically.
 */

const RACING_IDS = ['blue', 'green', 'yellow', 'purple', 'red'];
const CRAZY_IDS = ['black', 'white'];
const CAMELS = [
  { id: 'blue',   name: 'Blue',   hex: 0x2563eb, css: '#3b82f6', crazy: false },
  { id: 'green',  name: 'Green',  hex: 0x16a34a, css: '#22c55e', crazy: false },
  { id: 'yellow', name: 'Yellow', hex: 0xeab308, css: '#facc15', crazy: false },
  { id: 'purple', name: 'Purple', hex: 0x9333ea, css: '#a855f7', crazy: false },
  { id: 'red',    name: 'Red',    hex: 0xdc2626, css: '#ef4444', crazy: false },
  { id: 'black',  name: 'Black',  hex: 0x1f2937, css: '#374151', crazy: true },
  { id: 'white',  name: 'White',  hex: 0xf3f4f6, css: '#e5e7eb', crazy: true }
];
const DIE_COLOR_HEX = {
  blue: 0x2563eb, green: 0x16a34a, yellow: 0xeab308, purple: 0x9333ea,
  red: 0xdc2626, black: 0x1f2937, white: 0xf3f4f6
};
const AI_NAMES = ['Cleopatra AI', 'Ramses AI', 'Anubis AI', 'Nefertiti AI', 'Tut AI'];
const CHARACTERS = [
  { id: 'explorer', name: 'Explorer', icon: '🧭', color: '#f59e0b', hex: 0xf59e0b },
  { id: 'falcon',   name: 'Falcon',   icon: '🦅', color: '#38bdf8', hex: 0x38bdf8 },
  { id: 'cobra',    name: 'Cobra',    icon: '🐍', color: '#a78bfa', hex: 0xa78bfa },
  { id: 'scribe',   name: 'Scribe',   icon: '⚱️', color: '#34d399', hex: 0x34d399 },
  { id: 'pharaoh',  name: 'Pharaoh',  icon: '🔱', color: '#f472b6', hex: 0xf472b6 }
];
const SEAT_COUNT_MIN = 2;
const SEAT_COUNT_MAX = 5;

const camel = (id) => CAMELS.find((c) => c.id === id) || CAMELS[0];
const characterOf = (seat) => CHARACTERS[((seat || 0) % CHARACTERS.length + CHARACTERS.length) % CHARACTERS.length];
const clone = (v) => JSON.parse(JSON.stringify(v));

function createState() {
  return {
    phase: 'lobby',            // lobby | playing | finished
    tableId: null,
    label: 'Camel Up Table',
    round: 0,
    hostSid: null,
    seatCount: 0,
    aiCount: 0,
    seats: [],                 // {seat, kind:'human'|'ai', sid, pid, name}
    players: [],
    leg: 1,
    currentPlayerIdx: 0,
    stacks: Array.from({ length: 16 }, () => []),
    finishRunoff: [[], [], []], // Spaces 17, 18, 19 past the finish line
    crazyRunoff: [[], [], []],  // Reverse runoff past Space 1 for crazy camels
    pyramidDice: [...RACING_IDS, 'crazy'],
    pyramidTicketsLeft: 5,
    rolledCount: 0,
    rolledDiceHistory: [],
    legTiles: {},
    desertTiles: {},
    overallWinnerBets: [],
    overallLoserBets: [],
    raceFinished: false,
    winnerCamelId: null,
    gameOver: false,
    finalStandings: null,
    legResults: [],
    lastOutcomeLines: [],
    lastMove: null,
    moveCounter: 0,
    revokedSids: [],
    shareToken: null,
    tokenExpiresAt: 0,         // 0 = never expires
    tokenRevoked: false,
    turnTimeoutSec: 60,
    logs: []
  };
}

function initialLegTiles() {
  const t = {};
  RACING_IDS.forEach((id) => { t[id] = [5, 3, 2, 2]; });
  return t;
}

function recomputeSeats(state) {
  state.seatCount = state.seats.length;
  state.aiCount = state.seats.filter((s) => s.kind === 'ai').length;
}

function resetLegFields(state) {
  state.pyramidDice = [...RACING_IDS, 'crazy'];
  state.pyramidTicketsLeft = 5;
  state.rolledCount = 0;
  state.rolledDiceHistory = [];
  state.legTiles = initialLegTiles();
  state.desertTiles = {};
  state.players.forEach((p) => { p.legBets = []; p.pyramidTickets = 0; });
}

function getStandings(stacks, finishRunoff = null, crazyRunoff = null) {
  const order = [];
  if (Array.isArray(finishRunoff)) {
    for (let f = finishRunoff.length - 1; f >= 0; f--) {
      const stack = finishRunoff[f] || [];
      for (let h = stack.length - 1; h >= 0; h--) {
        if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: 17 + f });
      }
    }
  }
  for (let s = 15; s >= 0; s--) {
    const stack = (stacks && stacks[s]) || [];
    for (let h = stack.length - 1; h >= 0; h--) {
      if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: s + 1 });
    }
  }
  if (Array.isArray(crazyRunoff)) {
    for (let c = 0; c < crazyRunoff.length; c++) {
      const stack = crazyRunoff[c] || [];
      for (let h = stack.length - 1; h >= 0; h--) {
        if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: -c });
      }
    }
  }
  return order;
}

function leadingRacingCamel(stacks, finishRunoff = null, crazyRunoff = null) {
  const list = getStandings(stacks, finishRunoff, crazyRunoff);
  return list.length ? list[0].id : null;
}

function topRacingInGroup(group) {
  for (let i = group.length - 1; i >= 0; i--) {
    if (RACING_IDS.includes(group[i])) return group[i];
  }
  return null;
}

/* The race ends the moment any camel unit crosses the finish line in either direction.
 * A crazy camel crossing below space 1 (or dragging racing camels with it) ends the race;
 * the leading racing camel wins. */
function finishRace(state, winnerId) {
  state.raceFinished = true;
  const candidate = winnerId && RACING_IDS.includes(winnerId) ? winnerId : null;
  state.winnerCamelId = candidate || leadingRacingCamel(state.stacks, state.finishRunoff, state.crazyRunoff);
}

function findCamel(stacks, camelId) {
  for (let s = 0; s < 16; s++) {
    const idx = (stacks[s] || []).indexOf(camelId);
    if (idx !== -1) return { space: s, height: idx };
  }
  return null;
}

function legPayout(rank, tileValue) {
  if (rank === 1) return tileValue;
  if (rank === 2) return 1;
  return -1;
}

function log(state, text) {
  state.logs.unshift(text);
  if (state.logs.length > 120) state.logs.length = 120;
}

/* ------------------------------------------------------------------ */
/* Projection                                                          */
/* ------------------------------------------------------------------ */

function apply(prevState, event) {
  const state = prevState ? clone(prevState) : createState();
  const p = event.payload || {};
  if (!Array.isArray(state.revokedSids)) state.revokedSids = [];
  (state.seats || []).forEach((row) => { if (!row.kind) row.kind = 'human'; });

  switch (event.type) {
    case 'TABLE_OPENED': {
      state.tableId = p.tableId;
      state.label = p.label || state.label || 'Camel Up Table';
      state.shareToken = p.shareToken || state.shareToken || null;
      state.tokenExpiresAt = p.tokenExpiresAt ? Number(p.tokenExpiresAt) : 0;
      state.tokenRevoked = false;
      state.turnTimeoutSec = p.turnTimeoutSec != null ? Math.max(0, Math.min(600, Number(p.turnTimeoutSec))) : 60;
      state.phase = 'lobby';
      state.seats = [];
      state.seatCount = 0;
      state.aiCount = 0;
      state.hostSid = null;
      log(state, `Table ${p.label || p.tableId} opened.`);
      break;
    }

    case 'PLAYER_JOINED': {
      const sid = p.sid || p.pid;
      const pid = p.pid || `p-${p.seat}-${String(sid).slice(0, 6)}`;
      const row = state.seats.find((s) => s.seat === p.seat);
      if (row) {
        if (row.kind === 'ai' || row.sid) break;
        row.sid = sid;
        row.pid = pid;
        row.name = p.name;
      } else {
        state.seats.push({ seat: p.seat, kind: 'human', sid, pid, name: p.name });
      }
      state.seats.sort((a, b) => a.seat - b.seat);
      recomputeSeats(state);
      if (!state.hostSid) state.hostSid = sid;
      log(state, `${characterOf(p.seat).icon} ${p.name} joined as ${characterOf(p.seat).name}.`);
      break;
    }

    case 'PLAYER_RENAMED': {
      const row = state.seats.find((s) => s.seat === p.seat);
      if (row && row.kind === 'human' && p.name) {
        row.name = p.name;
      }
      const pl = state.players.find((x) => x.seat === p.seat);
      if (pl && p.name) pl.name = p.name;
      log(state, `${characterOf(p.seat).icon} Seat ${p.seat + 1} is now named ${p.name}.`);
      break;
    }

    case 'TOKEN_ROTATED': {
      state.shareToken = p.shareToken || null;
      if (p.tokenExpiresAt !== undefined) state.tokenExpiresAt = Number(p.tokenExpiresAt) || 0;
      state.tokenRevoked = false;
      log(state, '🔗 A new invitation link was generated.');
      break;
    }

    case 'TOKEN_REVOKED': {
      state.tokenRevoked = true;
      log(state, '🚫 Invitation token revoked by admin.');
      break;
    }

    case 'HOST_TRANSFERRED': {
      state.hostSid = p.toSid || null;
      const next = state.players.find((pl) => pl.sid === p.toSid)
        || state.seats.find((seat) => seat.sid === p.toSid);
      log(state, `👑 ${next ? next.name : 'The next player'} is now the host.`);
      break;
    }

    case 'AUTO_MOVED': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      log(state, `🤖 ${player ? player.name : 'A player'} is disconnected — bot played their turn.`);
      break;
    }

    case 'TURN_TIMER_SET': {
      state.turnTimeoutSec = Math.max(0, Math.min(600, Number(p.seconds) || 0));
      log(state, state.turnTimeoutSec
        ? `⏱ Turn timer set to ${state.turnTimeoutSec}s.`
        : '⏱ Turn timer turned off.');
      break;
    }

    case 'TURN_TIMED_OUT': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      log(state, `⏱ ${player ? player.name : 'Player'} ran out of time — random action played.`);
      break;
    }

    case 'SEAT_ADDED': {
      if (state.seats.some((s) => s.seat === p.seat)) break;
      state.seats.push({
        seat: p.seat,
        kind: p.kind === 'ai' ? 'ai' : 'human',
        name: p.name || (p.kind === 'ai' ? AI_NAMES[p.seat % AI_NAMES.length] : ''),
        sid: p.sid || null,
        pid: p.pid || null
      });
      state.seats.sort((a, b) => a.seat - b.seat);
      recomputeSeats(state);
      log(state, p.kind === 'ai'
        ? `🤖 ${p.name || AI_NAMES[p.seat % AI_NAMES.length]} added (${characterOf(p.seat).name}).`
        : `${characterOf(p.seat).icon} Open human seat added (${characterOf(p.seat).name}).`);
      break;
    }

    case 'PLAYER_REVOKED': {
      const row = state.seats.find((s) => s.seat === p.seat) || state.seats.find((s) => s.sid === p.sid);
      if (row) {
        row.sid = null;
        row.pid = null;
        row.name = '';
      }
      if (p.sid && !state.revokedSids.includes(p.sid)) state.revokedSids.push(p.sid);
      // Mid-game revoke converts the active player seat to a bot so the race continues smoothly
      if (state.phase === 'playing' && p.sid) {
        state.players.forEach((pl) => {
          if (pl.sid === p.sid && (p.seat == null || pl.seat === p.seat)) {
            pl.isAI = true;
            pl.sid = `bot-${state.tableId}-${pl.seat}`;
          }
        });
      }
      recomputeSeats(state);
      log(state, `🚫 Seat ${row ? row.seat + 1 : ''} access revoked.`);
      break;
    }

    case 'SEAT_REMOVED': {
      const row = state.seats.find((s) => s.seat === p.seat);
      if (!row || row.sid) break;
      state.seats = state.seats.filter((s) => s.seat !== p.seat);
      recomputeSeats(state);
      log(state, `Seat ${p.seat + 1} removed.`);
      break;
    }

    case 'PLAYER_LEFT': {
      const before = state.seats.length;
      state.seats = state.seats.filter((s) => s.pid !== p.pid && s.sid !== p.sid);
      if (state.seats.length !== before) log(state, `${p.name} left the table.`);
      const first = state.seats.find((s) => s.kind === 'human' && s.sid);
      if (state.hostSid === p.sid && first) state.hostSid = first.sid;
      recomputeSeats(state);
      break;
    }

    case 'SEAT_CONFIGURED': {
      const total = Math.max(SEAT_COUNT_MIN, Math.min(SEAT_COUNT_MAX, p.seatCount));
      const bots = Math.max(0, Math.min(total - 1, p.aiCount));
      const humans = total - bots;
      state.seats = Array.from({ length: total }, (_, i) => ({
        seat: i,
        kind: i < humans ? 'human' : 'ai',
        name: i < humans ? '' : AI_NAMES[i % AI_NAMES.length],
        sid: null,
        pid: null
      }));
      recomputeSeats(state);
      break;
    }

    case 'GAME_STARTED': {
      state.phase = 'playing';
      state.round += 1;
      state.players = p.players.map((pl, idx) => ({
        id: pl.pid || pl.id,
        sid: pl.sid || pl.pid || pl.id,
        name: pl.name,
        isAI: !!pl.isAI,
        seat: pl.seat != null ? pl.seat : idx,
        index: idx,
        color: characterOf(pl.seat != null ? pl.seat : idx).color,
        coins: 3,
        legBets: [],
        pyramidTickets: 0,
        raceCardsLeft: 5,
        availableRaceCards: [...RACING_IDS]
      }));
      state.stacks = (p.initialStacks && p.initialStacks.length === 16)
        ? p.initialStacks.map((arr) => [...arr])
        : Array.from({ length: 16 }, () => []);
      state.finishRunoff = [[], [], []];
      state.crazyRunoff = [[], [], []];
      state.overallWinnerBets = [];
      state.overallLoserBets = [];
      state.raceFinished = false;
      state.winnerCamelId = null;
      state.gameOver = false;
      state.finalStandings = null;
      state.legResults = [];
      state.lastOutcomeLines = [];
      state.lastMove = null;
      state.leg = 1;
      state.currentPlayerIdx = p.firstPlayerIdx || 0;
      resetLegFields(state);
      state.logs = [];
      log(state, `🐪 Round ${state.round} started — ${state.players.length} players.`);
      break;
    }

    case 'CAMEL_PLACED': {
      const camelId = p.camelId;
      const spaceIdx = Math.max(0, Math.min(15, Number(p.spaceIdx) || 0));
      for (let s = 0; s < 16; s++) {
        const idx = state.stacks[s].indexOf(camelId);
        if (idx !== -1) state.stacks[s].splice(idx, 1);
      }
      state.stacks[spaceIdx].push(camelId);
      const def = CAMELS.find((c) => c.id === camelId) || { name: camelId };
      const label = p.isCrazy ? `🤪 Setup: ${def.name} rolled ${p.steps} → Space ${spaceIdx + 1}.`
        : `🎲 Setup: ${def.name} rolled ${p.steps} → Space ${spaceIdx + 1}.`;
      log(state, label);
      break;
    }

    case 'PYRAMID_SHAKEN': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      const ticketNum = 6 - Math.max(1, state.pyramidTicketsLeft);

      if (state.pyramidTicketsLeft > 0) {
        state.pyramidTicketsLeft -= 1;
        if (player) player.pyramidTickets = (player.pyramidTickets || 0) + 1;
      }

      const dIdx = state.pyramidDice.indexOf(p.dieType);
      if (dIdx !== -1) state.pyramidDice.splice(dIdx, 1);
      state.rolledCount += 1;
      state.rolledDiceHistory.push({
        colorHex: p.dieColorHex,
        value: p.steps,
        camelId: p.camelId,
        crazy: !!p.isCrazy,
        rolledCrazy: p.rolledCrazy || null
      });

      const greyNote = p.dieType === 'crazy' && p.rolledCrazy && p.rolledCrazy !== p.camelId
        ? ` (grey die rolled ${camel(p.rolledCrazy).name}, rule moved ${camel(p.camelId).name})`
        : '';
      log(state, `🎲 ${player ? player.name : 'Player'} took ticket ${ticketNum}/5: ${camel(p.camelId).name} rolled ${p.steps}${greyNote}!`);

      const loc = findCamel(state.stacks, p.camelId);
      if (loc) {
        const startSpace = loc.space;
        const moving = state.stacks[startSpace].splice(loc.height);
        const dir = p.isCrazy ? -1 : 1;

        // Build space-by-space waypoints so every single step animates cleanly around the track
        const waypoints = [startSpace];
        let dest = startSpace + dir * p.steps;
        let ended = false;
        let tileHit = null;
        let landUnder = false;
        let finalSpace = dest;

        const stepTo = (target) => {
          const clamped = Math.max(-3, Math.min(18, target));
          let cur = waypoints[waypoints.length - 1];
          const stepDir = clamped >= cur ? 1 : -1;
          while (cur !== clamped) {
            cur += stepDir;
            waypoints.push(cur);
          }
        };

        const place = (space, onTop) => {
          finalSpace = space;
          landUnder = !onTop;
          if (!Array.isArray(state.finishRunoff)) state.finishRunoff = [[], [], []];
          if (!Array.isArray(state.crazyRunoff)) state.crazyRunoff = [[], [], []];
          if (space >= 16) {
            const slot = Math.min(2, space - 16);
            state.finishRunoff[slot].push(...moving);
          } else if (space < 0) {
            const slot = Math.min(2, -1 - space);
            state.crazyRunoff[slot].push(...moving);
          } else if (onTop) {
            state.stacks[space].push(...moving);
          } else {
            state.stacks[space].unshift(...moving);
          }
        };

        if (!p.isCrazy && dest >= 16) {
          const over = Math.min(18, dest);
          stepTo(over);
          place(over, true);
          finishRace(state, topRacingInGroup(moving));
          log(state, `🏁 ${camel(state.winnerCamelId).name} bursts through the finish line!`);
          ended = true;
        } else if (p.isCrazy && dest < 0) {
          const under = Math.max(-3, dest);
          stepTo(under);
          place(under, true);
          finishRace(state);
          log(state, `🏁 ${camel(p.camelId).name} crossed past Space 1 — ${camel(state.winnerCamelId).name} wins the race!`);
          ended = true;
        } else {
          stepTo(dest);
          const tile = state.desertTiles[dest];
          if (tile) {
            const owner = state.players.find((pl) => pl.id === tile.playerId);
            if (owner) owner.coins += 1;
            tileHit = {
              space: dest,
              type: tile.type,
              ownerId: tile.playerId,
              ownerName: owner ? owner.name : 'owner'
            };
            if (tile.type === 'oasis') {
              log(state, `📣 Cheer (+1): ${owner ? owner.name : 'owner'} +1💰, stack surges forward!`);
              const next = dest + dir;
              if (!p.isCrazy && next >= 16) {
                const over = Math.min(18, next);
                stepTo(over);
                place(over, true);
                finishRace(state, topRacingInGroup(moving));
                log(state, `🏁 ${camel(state.winnerCamelId).name} bursts through the finish line!`);
                ended = true;
              } else if (p.isCrazy && next < 0) {
                const under = Math.max(-3, next);
                stepTo(under);
                place(under, true);
                finishRace(state);
                log(state, `🏁 Crazy camel surged past Space 1 — ${camel(state.winnerCamelId).name} wins!`);
                ended = true;
              } else {
                waypoints.push(next);
                place(next, true);
              }
            } else {
              // Boo / Mirage: pushes 1 space BACK and lands UNDERNEATH any stack there!
              log(state, `👎 Boo (−1): ${owner ? owner.name : 'owner'} +1💰, stack slips back underneath!`);
              const back = dest - dir;
              if (back < 0) {
                const under = Math.max(-3, back);
                stepTo(under);
                place(under, true);
                finishRace(state);
                log(state, `🏁 Camel pushed past Space 1 — ${camel(state.winnerCamelId).name} wins!`);
                ended = true;
              } else if (back > 15) {
                const over = Math.min(18, back);
                stepTo(over);
                place(over, true);
                finishRace(state, topRacingInGroup(moving));
                log(state, `🏁 ${camel(state.winnerCamelId).name} bursts through the finish line!`);
                ended = true;
              } else {
                waypoints.push(back);
                place(back, false);
              }
            }
          } else {
            place(dest, true);
          }
        }

        state.moveCounter += 1;
        state.lastMove = {
          id: state.moveCounter,
          playerId: p.playerId,
          camelId: p.camelId,
          movingGroup: [...moving],
          crazy: !!p.isCrazy,
          steps: p.steps,
          dieColorHex: p.dieColorHex,
          slotIdx: state.rolledDiceHistory.length - 1,
          path: waypoints,
          finalSpace,
          landUnder,
          tileHit,
          ended
        };
      }

      if (!state.raceFinished && state.pyramidTicketsLeft > 0) {
        state.currentPlayerIdx = (state.currentPlayerIdx + 1) % state.players.length;
      }
      break;
    }

    case 'LEG_BET_TAKEN': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      const pile = state.legTiles[p.camelId];
      if (player && pile && pile.length) {
        const val = pile.shift();
        player.legBets.push({ camelId: p.camelId, value: val });
        log(state, `🎟️ ${player.name} took ${camel(p.camelId).name} leg bet (${val}💰).`);
      }
      state.currentPlayerIdx = (state.currentPlayerIdx + 1) % state.players.length;
      break;
    }

    case 'DESERT_TILE_PLACED': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      let prevSpace = null;
      Object.keys(state.desertTiles).forEach((k) => {
        if (state.desertTiles[k].playerId === p.playerId) {
          prevSpace = Number(k);
          delete state.desertTiles[k];
        }
      });
      state.desertTiles[p.spaceIdx] = { playerId: p.playerId, type: p.tileType };
      const icon = p.tileType === 'oasis' ? '📣' : '👎';
      const label = p.tileType === 'oasis' ? 'Cheer (+1)' : 'Boo (−1)';
      const who = player ? player.name : 'Player';
      if (prevSpace !== null && prevSpace === p.spaceIdx) {
        log(state, `${icon} ${who} flipped S${p.spaceIdx + 1} to ${label}.`);
      } else if (prevSpace !== null) {
        log(state, `${icon} ${who} moved ${label} from S${prevSpace + 1} → S${p.spaceIdx + 1}.`);
      } else {
        log(state, `${icon} ${who} placed ${label} on S${p.spaceIdx + 1}.`);
      }
      state.currentPlayerIdx = (state.currentPlayerIdx + 1) % state.players.length;
      break;
    }

    case 'RACE_BET_PLACED': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      if (player && (player.raceCardsLeft || 0) > 0) {
        const list = p.betType === 'loser' ? state.overallLoserBets : state.overallWinnerBets;
        list.push({ playerId: p.playerId, camelId: p.camelId });
        player.raceCardsLeft -= 1;
        log(state, `🏆 ${player.name} placed a secret ${p.betType === 'loser' ? 'LOSER' : 'WINNER'} finish card.`);
      }
      state.currentPlayerIdx = (state.currentPlayerIdx + 1) % state.players.length;
      break;
    }

    case 'LEG_SCORED': {
      state.legResults.push({
        leg: p.legNumber,
        endedBy: p.endedBy,
        order: [...p.order],
        payouts: p.payouts.map((x) => ({ ...x })),
        lines: [...(p.lines || [])]
      });
      p.payouts.forEach((row) => {
        const player = state.players.find((pl) => pl.id === row.playerId);
        if (player) player.coins = Math.max(0, player.coins + row.amount);
      });
      state.lastOutcomeLines = [...(p.lines || [])];
      log(state, `🏜️ Leg ${p.legNumber} scored (${p.endedBy === 'finish' ? 'race finished' : '5 tickets taken'}).`);
      break;
    }

    case 'LEG_STARTED': {
      state.leg = p.legNumber;
      resetLegFields(state);
      state.currentPlayerIdx = p.firstPlayerIdx;
      log(state, `🐪 Leg ${p.legNumber} begins — ${state.players[p.firstPlayerIdx] ? state.players[p.firstPlayerIdx].name : 'Player 1'} starts.`);
      break;
    }

    case 'RACE_SCORED': {
      p.payouts.forEach((row) => {
        const player = state.players.find((pl) => pl.id === row.playerId);
        if (player) player.coins = Math.max(0, player.coins + row.amount);
      });
      state.gameOver = true;
      state.raceFinished = true;
      state.phase = 'finished';
      state.finalStandings = p.finalStandings.map((x) => ({ ...x }));
      state.lastOutcomeLines = [...(p.lines || [])];
      const topRank = state.finalStandings.filter((x) => (x.rank || 1) === 1);
      if (topRank.length > 1) {
        log(state, `🏆 ${topRank.map((w) => w.name).join(' & ')} tie for 1st with ${topRank[0].coins}💰!`);
      } else if (topRank.length === 1) {
        log(state, `🏆 ${topRank[0].name} wins with ${topRank[0].coins}💰!`);
      }
      break;
    }

    case 'ROUND_RESET': {
      state.phase = 'lobby';
      state.players = [];
      state.gameOver = false;
      state.raceFinished = false;
      state.finalStandings = null;
      state.legResults = [];
      state.lastOutcomeLines = [];
      state.lastMove = null;
      state.leg = 1;
      state.currentPlayerIdx = 0;
      state.stacks = Array.from({ length: 16 }, () => []);
      state.finishRunoff = [[], [], []];
      state.crazyRunoff = [[], [], []];
      state.rolledDiceHistory = [];
      resetLegFields(state);
      log(state, 'Table reopened for a new round.');
      break;
    }

    default:
      break;
  }

  return state;
}

function project(events) {
  return events.reduce((s, ev) => apply(s, ev), null) || createState();
}

/* ------------------------------------------------------------------ */
/* Scoring (computed at append time, carried inside the event)         */
/* ------------------------------------------------------------------ */

function legScoring(state, legNumber, endedBy) {
  const standings = getStandings(state.stacks, state.finishRunoff, state.crazyRunoff);
  const rankOf = {};
  standings.forEach((s, i) => { rankOf[s.id] = i + 1; });

  const payouts = [];
  const breakdown = [];
  const lines = [];
  lines.push(`🏁 Leg ${legNumber}: 1st ${camel(standings[0] ? standings[0].id : 'blue').name} · 2nd ${camel(standings[1] ? standings[1].id : 'green').name}`);

  state.players.forEach((pl) => {
    const tickets = pl.pyramidTickets || 0;
    let delta = tickets;
    const detail = tickets ? [`${tickets} ticket${tickets === 1 ? '' : 's'} +${tickets}`] : [];
    const items = [];
    if (tickets > 0) {
      items.push({ kind: 'ticket', count: tickets, delta: tickets, label: `+${tickets}💰` });
    }
    pl.legBets.forEach((bet) => {
      const rank = rankOf[bet.camelId] || 5;
      const pay = legPayout(rank, bet.value);
      delta += pay;
      detail.push(`${camel(bet.camelId).name} ${pay >= 0 ? '+' : ''}${pay}`);
      items.push({ kind: 'legBet', camelId: bet.camelId, value: bet.value, delta: pay, label: `${pay >= 0 ? '+' : '−'}${Math.abs(pay)}💰` });
    });

    // Check if this player has a placed Oasis/Mirage tile on the board to return home
    let desertTile = null;
    for (const [spKey, tile] of Object.entries(state.desertTiles || {})) {
      if (tile && tile.playerId === pl.id) {
        desertTile = { spaceIdx: Number(spKey), type: tile.type };
        break;
      }
    }

    if (pl.legBets.length || tickets) {
      payouts.push({ playerId: pl.id, amount: delta });
      lines.push(`${pl.name}: ${delta >= 0 ? '+' : ''}${delta}💰 (${detail.join(', ')})`);
    }
    if (items.length || desertTile) {
      breakdown.push({
        playerId: pl.id,
        seat: pl.seat != null ? pl.seat : pl.index,
        name: pl.name,
        items,
        desertTile,
        net: delta
      });
    }
  });

  return {
    order: standings.map((s) => s.id),
    payouts,
    breakdown,
    lines,
    endedBy
  };
}

function overallScoring(state, winner, loser) {
  const reward = [8, 5, 3, 2, 1];
  const payouts = [];
  const breakdown = [];
  const lines = [`🏆 Race winner: ${camel(winner).name} · Loser: ${camel(loser).name}`];

  const settle = (bets, target, betType) => {
    let correct = 0;
    (bets || []).forEach((b, idx) => {
      const pl = state.players.find((x) => x.id === b.playerId);
      if (!pl) return;
      const isHit = b.camelId === target;
      const pay = isHit ? reward[Math.min(correct, reward.length - 1)] : -1;
      if (isHit) {
        correct += 1;
        lines.push(`${pl.name} nailed ${betType} (${camel(target).name}) +${pay}💰`);
      } else {
        lines.push(`${pl.name} missed ${betType} (${camel(b.camelId).name}) −1💰`);
      }
      payouts.push({ playerId: pl.id, amount: pay });
      breakdown.push({
        betType,
        targetCamelId: target,
        playerId: pl.id,
        seat: pl.seat != null ? pl.seat : pl.index,
        name: pl.name,
        camelId: b.camelId,
        correct: isHit,
        delta: pay,
        orderIdx: idx
      });
    });
  };
  settle(state.overallWinnerBets, winner, 'winner');
  settle(state.overallLoserBets, loser, 'loser');

  const merged = {};
  payouts.forEach((row) => { merged[row.playerId] = (merged[row.playerId] || 0) + row.amount; });
  const rows = Object.entries(merged).map(([playerId, amount]) => ({ playerId, amount }));

  const finalStandings = state.players
    .map((pl) => ({
      playerId: pl.id,
      name: pl.name,
      seat: pl.seat,
      isAI: pl.isAI,
      coins: Math.max(0, pl.coins + (merged[pl.id] || 0))
    }))
    .sort((a, b) => b.coins - a.coins);

  // Equal coins share the exact same rank (and share victory on a tie).
  let rank = 0;
  let previous = null;
  finalStandings.forEach((row, i) => {
    if (row.coins !== previous) { rank = i + 1; previous = row.coins; }
    row.rank = rank;
  });

  // Share tie pool note when multiple players tie for 1st
  const tiedFirst = finalStandings.filter((r) => r.rank === 1);
  if (tiedFirst.length > 1) {
    lines.push(`🤝 Tie for 1st: ${tiedFirst.map((r) => r.name).join(' & ')} share the cup (${tiedFirst[0].coins}💰 each)!`);
  }

  return { payouts: rows, breakdown, lines, finalStandings };
}

function raceScoring(state) {
  const standings = getStandings(state.stacks, state.finishRunoff, state.crazyRunoff);
  const winner = state.winnerCamelId || (standings[0] && standings[0].id);
  const loser = standings[standings.length - 1] ? standings[standings.length - 1].id : null;
  const leg = legScoring(state, state.leg, 'finish');
  const overall = overallScoring(state, winner, loser);
  return {
    winner, loser, order: standings.map((s) => s.id),
    legPayouts: leg.payouts, legLines: leg.lines,
    payouts: overall.payouts, lines: overall.lines, finalStandings: overall.finalStandings
  };
}

/* ------------------------------------------------------------------ */
/* Validation & Action -> Event                                        */
/* ------------------------------------------------------------------ */

function currentPlayer(state) {
  return state.players[state.currentPlayerIdx] || null;
}

function validDesertSpaces(state, pid) {
  const out = [];
  for (let s = 1; s < 16; s++) {
    if ((state.stacks[s] || []).length) continue;
    const conflict = [s - 1, s, s + 1].some((idx) => {
      if (idx < 0 || idx > 15) return false;
      const t = state.desertTiles[idx];
      return t && t.playerId !== pid;
    });
    if (!conflict) out.push(s);
  }
  return out;
}

function validateAction(state, action, pid) {
  if (!state || state.phase !== 'playing') return { ok: false, error: 'No game in progress.' };
  if (state.gameOver || state.raceFinished) return { ok: false, error: 'The race is over.' };
  const player = currentPlayer(state);
  if (!player) return { ok: false, error: 'No current player.' };
  if (player.id !== pid) return { ok: false, error: 'It is not your turn.' };
  if (!action || typeof action.type !== 'string') return { ok: false, error: 'Malformed action.' };

  switch (action.type) {
    case 'SHAKE':
      if (!state.pyramidDice.length) return { ok: false, error: 'The pyramid is empty.' };
      if (state.pyramidTicketsLeft <= 0) return { ok: false, error: 'No pyramid tickets left this leg.' };
      return { ok: true };
    case 'LEG_BET': {
      const pile = state.legTiles[action.camelId];
      if (!pile || !pile.length) return { ok: false, error: 'No ticket left for that camel.' };
      if (!RACING_IDS.includes(action.camelId)) return { ok: false, error: 'Only racing camels take leg bets.' };
      return { ok: true };
    }
    case 'DESERT_TILE': {
      if (!['oasis', 'mirage'].includes(action.tileType)) return { ok: false, error: 'Choose cheer (oasis) or boo (mirage).' };
      const space = Number(action.spaceIdx);
      if (!Number.isInteger(space) || space < 1 || space > 15) return { ok: false, error: 'Invalid space.' };
      const existing = state.desertTiles && state.desertTiles[space];
      if (existing && existing.playerId === pid && existing.type === action.tileType) {
        return { ok: false, error: 'Your tile is already placed there with that side.' };
      }
      const valid = validDesertSpaces(state, pid);
      if (!valid.includes(space)) return { ok: false, error: 'That space is occupied or adjacent to another tile.' };
      return { ok: true };
    }
    case 'RACE_BET': {
      if (!['winner', 'loser'].includes(action.betType)) return { ok: false, error: 'Choose winner or loser.' };
      if (!RACING_IDS.includes(action.camelId)) return { ok: false, error: 'Unknown camel.' };
      if (!(player.raceCardsLeft > 0)) return { ok: false, error: 'You have used all five finish cards.' };
      return { ok: true };
    }
    default:
      return { ok: false, error: 'Unknown action.' };
  }
}

/* Does this crazy camel carry any racing camel on its back? */
function carriesRacing(stacks, crazyId) {
  const loc = findCamel(stacks, crazyId);
  if (!loc) return false;
  const stack = stacks[loc.space] || [];
  for (let h = loc.height + 1; h < stack.length; h++) {
    if (RACING_IDS.includes(stack[h])) return true;
  }
  return false;
}

/* Grey die (2nd Edition): face chooses Black/White + 1..3, overridden by:
 * 1) If exactly ONE crazy camel carries racing camel(s), move that one.
 * 2) If both crazy camels are stacked on the same space, move the top one. */
function greyDieTarget(state, rolledColour) {
  const carrying = CRAZY_IDS.filter((id) => carriesRacing(state.stacks, id));
  if (carrying.length === 1) return carrying[0];
  const black = findCamel(state.stacks, 'black');
  const white = findCamel(state.stacks, 'white');
  if (black && white && black.space === white.space) {
    return black.height > white.height ? 'black' : 'white';
  }
  return rolledColour;
}

function actionToEvent(state, action, pid, rng = Math.random) {
  const player = currentPlayer(state);
  const pick = (n) => Math.floor(rng() * n);

  if (action.type === 'SHAKE') {
    const dieType = state.pyramidDice[pick(state.pyramidDice.length)];
    const steps = pick(3) + 1;
    let camelId = dieType;
    let rolledCrazy = null;
    if (dieType === 'crazy') {
      rolledCrazy = pick(2) === 0 ? 'black' : 'white';
      camelId = greyDieTarget(state, rolledCrazy);
    }
    const def = camel(camelId);
    return {
      type: 'PYRAMID_SHAKEN',
      payload: {
        playerId: player.id,
        dieType,
        camelId,
        rolledCrazy,
        steps,
        isCrazy: def.crazy,
        dieColorHex: DIE_COLOR_HEX[camelId]
      }
    };
  }

  if (action.type === 'LEG_BET') {
    const value = state.legTiles[action.camelId][0];
    return { type: 'LEG_BET_TAKEN', payload: { playerId: player.id, camelId: action.camelId, value } };
  }

  if (action.type === 'DESERT_TILE') {
    return {
      type: 'DESERT_TILE_PLACED',
      payload: { playerId: player.id, spaceIdx: Number(action.spaceIdx), tileType: action.tileType }
    };
  }

  if (action.type === 'RACE_BET') {
    return {
      type: 'RACE_BET_PLACED',
      payload: { playerId: player.id, camelId: action.camelId, betType: action.betType }
    };
  }

  return null;
}

/* Uniformly random legal action — used when a connected human times out. */
function randomAction(state, rng = Math.random) {
  const me = currentPlayer(state);
  if (!me) return null;
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const options = [{ type: 'SHAKE' }];
  RACING_IDS.forEach((id) => {
    if (state.legTiles[id] && state.legTiles[id].length) options.push({ type: 'LEG_BET', camelId: id });
  });
  const spaces = validDesertSpaces(state, me.id);
  if (spaces.length) {
    options.push({ type: 'DESERT_TILE', spaceIdx: pick(spaces), tileType: rng() < 0.5 ? 'oasis' : 'mirage' });
  }
  if (me.raceCardsLeft > 0) {
    options.push({ type: 'RACE_BET', camelId: pick(RACING_IDS), betType: rng() < 0.5 ? 'winner' : 'loser' });
  }
  return pick(options);
}

/* Lightweight single-roll simulator for AI EV evaluation (no event/log overhead). */
function simApplyRoll(stacks, finishRunoff, crazyRunoff, desertTiles, camelId, isCrazy, steps) {
  const loc = findCamel(stacks, camelId);
  if (!loc) return { ended: false, hitSpace: null };
  const moving = stacks[loc.space].splice(loc.height);
  const dir = isCrazy ? -1 : 1;
  const dest = loc.space + dir * steps;
  let hitSpace = null;

  const place = (space, onTop) => {
    if (space >= 16) {
      finishRunoff[Math.min(2, space - 16)].push(...moving);
    } else if (space < 0) {
      crazyRunoff[Math.min(2, -1 - space)].push(...moving);
    } else if (onTop) {
      stacks[space].push(...moving);
    } else {
      stacks[space].unshift(...moving);
    }
  };

  if (!isCrazy && dest >= 16) {
    place(Math.min(18, dest), true);
    return { ended: true, hitSpace };
  }
  if (isCrazy && dest < 0) {
    place(Math.max(-3, dest), true);
    return { ended: true, hitSpace };
  }
  const tile = desertTiles[dest];
  if (tile) {
    hitSpace = dest;
    if (tile.type === 'oasis') {
      const next = dest + dir;
      if (!isCrazy && next >= 16) { place(Math.min(18, next), true); return { ended: true, hitSpace }; }
      if (isCrazy && next < 0) { place(Math.max(-3, next), true); return { ended: true, hitSpace }; }
      place(next, true);
    } else {
      const back = dest - dir;
      if (back < 0) { place(Math.max(-3, back), true); return { ended: true, hitSpace }; }
      if (back > 15) { place(Math.min(18, back), true); return { ended: true, hitSpace }; }
      place(back, false);
    }
  } else {
    place(dest, true);
  }
  return { ended: false, hitSpace };
}

function simGreyTarget(stacks, rolledColour) {
  const carrying = CRAZY_IDS.filter((id) => carriesRacing(stacks, id));
  if (carrying.length === 1) return carrying[0];
  const black = findCamel(stacks, 'black');
  const white = findCamel(stacks, 'white');
  if (black && white && black.space === white.space) {
    return black.height > white.height ? 'black' : 'white';
  }
  return rolledColour;
}

function cloneStacksArr(arr) {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[i].slice();
  return out;
}

/* Compute exact (1..3 rolls left) or Monte-Carlo (4..5 rolls left) leg finish probabilities
 * and expected tile landing traffic per space for strategic AI evaluation. */
function estimateLegDistribution(state, rng, rollouts = 200, tilesOverride = null, exactLimit = 3) {
  const p1 = {};
  const p2 = {};
  const expectedHits = new Float64Array(16);
  RACING_IDS.forEach((id) => { p1[id] = 0; p2[id] = 0; });

  const ticketsLeft = Math.max(0, state.pyramidTicketsLeft || 0);
  const dice = (state.pyramidDice || []).slice();
  const baseStacks = state.stacks || Array.from({ length: 16 }, () => []);
  const baseFin = state.finishRunoff || [[], [], []];
  const baseCrz = state.crazyRunoff || [[], [], []];
  const tiles = tilesOverride || state.desertTiles || {};

  const recordTerminal = (stacks, fin, crz, weight) => {
    const st = getStandings(stacks, fin, crz);
    if (st[0]) p1[st[0].id] += weight;
    if (st[1]) p2[st[1].id] += weight;
  };

  if (ticketsLeft === 0 || !dice.length) {
    recordTerminal(baseStacks, baseFin, baseCrz, 1);
    return { p1, p2, expectedHits, raceEndProb: 0 };
  }

  let raceEndProb = 0;

  // Exact enumeration when 1..3 rolls remain (<= 1134 terminal states, <1ms) — catches 100% of locked-in easy money!
  if (ticketsLeft <= exactLimit && dice.length <= exactLimit + 1) {
    const recurse = (stacks, fin, crz, remDice, remRolls, weight) => {
      if (remRolls <= 0 || !remDice.length) {
        recordTerminal(stacks, fin, crz, weight);
        return;
      }
      const dProb = weight / remDice.length;
      for (let di = 0; di < remDice.length; di++) {
        const die = remDice[di];
        const nextDice = remDice.slice();
        nextDice.splice(di, 1);
        const isCrazy = die === 'crazy';
        const colours = isCrazy ? CRAZY_IDS : [die];
        const cProb = dProb / (colours.length * 3);
        for (let ci = 0; ci < colours.length; ci++) {
          const camelId = isCrazy ? simGreyTarget(stacks, colours[ci]) : colours[ci];
          const loc = findCamel(stacks, camelId);
          const dir = isCrazy ? -1 : 1;
          for (let step = 1; step <= 3; step++) {
            if (loc) {
              const rawDest = loc.space + dir * step;
              if (rawDest >= 1 && rawDest <= 15) expectedHits[rawDest] += cProb;
            }
            const ns = cloneStacksArr(stacks);
            const nf = cloneStacksArr(fin);
            const nc = cloneStacksArr(crz);
            const res = simApplyRoll(ns, nf, nc, tiles, camelId, isCrazy, step);
            if (res.ended) {
              raceEndProb += cProb;
              recordTerminal(ns, nf, nc, cProb);
            } else {
              recurse(ns, nf, nc, nextDice, remRolls - 1, cProb);
            }
          }
        }
      }
    };
    recurse(baseStacks, baseFin, baseCrz, dice, ticketsLeft, 1);
    return { p1, p2, expectedHits, raceEndProb };
  }

  // Fast Monte-Carlo rollouts for 4..5 rolls left
  const w = 1 / rollouts;
  for (let r = 0; r < rollouts; r++) {
    const ns = cloneStacksArr(baseStacks);
    const nf = cloneStacksArr(baseFin);
    const nc = cloneStacksArr(baseCrz);
    const rem = dice.slice();
    let ended = false;
    for (let k = 0; k < ticketsLeft && rem.length && !ended; k++) {
      const di = Math.floor(rng() * rem.length);
      const die = rem.splice(di, 1)[0];
      const isCrazy = die === 'crazy';
      const step = Math.floor(rng() * 3) + 1;
      const camelId = isCrazy
        ? simGreyTarget(ns, rng() < 0.5 ? 'black' : 'white')
        : die;
      const loc = findCamel(ns, camelId);
      if (loc) {
        const rawDest = loc.space + (isCrazy ? -1 : 1) * step;
        if (rawDest >= 1 && rawDest <= 15) expectedHits[rawDest] += w;
      }
      const res = simApplyRoll(ns, nf, nc, tiles, camelId, isCrazy, step);
      if (res.ended) {
        ended = true;
        raceEndProb += w;
      }
    }
    recordTerminal(ns, nf, nc, w);
  }
  return { p1, p2, expectedHits, raceEndProb };
}

/* Full-race Monte-Carlo rollout estimator for overall Winner & Loser finish card EV.
 * Models stacking, crazy-camel carrybacks, and active desert tiles accurately. */
function estimateRaceDistribution(state, rng, rollouts = 150) {
  const pWin = {};
  const pLose = {};
  RACING_IDS.forEach((id) => { pWin[id] = 0; pLose[id] = 0; });

  const baseStacks = state.stacks || Array.from({ length: 16 }, () => []);
  const baseFin = state.finishRunoff || [[], [], []];
  const baseCrz = state.crazyRunoff || [[], [], []];
  const curTiles = state.desertTiles || {};
  const curDice = (state.pyramidDice || []).slice();
  const curTickets = Math.max(0, state.pyramidTicketsLeft || 0);
  const allDice = [...RACING_IDS, 'crazy'];
  let totalLegsLeft = 0;
  const w = 1 / rollouts;

  for (let r = 0; r < rollouts; r++) {
    const ns = cloneStacksArr(baseStacks);
    const nf = cloneStacksArr(baseFin);
    const nc = cloneStacksArr(baseCrz);
    let rem = curDice.slice();
    let tLeft = curTickets;
    let tiles = curTiles;
    let ended = false;
    let legs = 0;
    let safety = 0;
    while (!ended && safety++ < 60) {
      if (tLeft <= 0 || !rem.length) {
        rem = allDice.slice();
        tLeft = 5;
        tiles = {};
        legs++;
      }
      const di = Math.floor(rng() * rem.length);
      const die = rem.splice(di, 1)[0];
      tLeft--;
      const isCrazy = die === 'crazy';
      const step = Math.floor(rng() * 3) + 1;
      const camelId = isCrazy
        ? simGreyTarget(ns, rng() < 0.5 ? 'black' : 'white')
        : die;
      const res = simApplyRoll(ns, nf, nc, tiles, camelId, isCrazy, step);
      if (res.ended) ended = true;
    }
    totalLegsLeft += legs + (curTickets > 0 ? curTickets / 5 : 0);
    const st = getStandings(ns, nf, nc);
    if (st[0]) pWin[st[0].id] += w;
    if (st[st.length - 1]) pLose[st[st.length - 1].id] += w;
  }
  return { pWin, pLose, avgLegsLeft: totalLegsLeft / rollouts };
}

function interpPayoutTier(tiers, idx) {
  const cl = Math.max(0, Math.min(tiers.length - 1, idx));
  const lo = Math.floor(cl);
  const hi = Math.min(tiers.length - 1, lo + 1);
  const frac = cl - lo;
  return tiers[lo] * (1 - frac) + tiers[hi] * frac;
}

/* Strategic EV-driven bot — calibrated from real game histories & self-play:
 * - Exact probability enumeration (<=3 rolls left) to claim every easy-money leg bet
 * - Counterfactual Cheer/Boo tile placement, moving, and flipping to earn coins & protect bets
 * - Full-race Monte-Carlo finish-card sniping (strictly fair: public board + own cards only) */
function aiAction(state, rng = Math.random) {
  if (typeof rng !== 'function') rng = Math.random;
  const player = currentPlayer(state);
  if (!player) return { type: 'SHAKE' };

  const tLeft = state.pyramidTicketsLeft || 0;
  const dist = estimateLegDistribution(state, rng, 200, null, 3);
  const candidates = [];

  // 1) SHAKE PYRAMID: guaranteed +1💰 ticket, slight info-leak discount vs strong bets
  const shakeEV = tLeft === 1 ? 0.92 : 0.94;
  candidates.push({ action: { type: 'SHAKE' }, ev: shakeEV });

  // 2) LEG BETS: EV = P(1st)*val + P(2nd)*1 - P(3rd+)*1 — aggressively claims easy money!
  RACING_IDS.forEach((cid) => {
    const pile = state.legTiles && state.legTiles[cid];
    if (!pile || !pile.length) return;
    const topVal = pile[0];
    const p1 = dist.p1[cid] || 0;
    const p2 = dist.p2[cid] || 0;
    const pOther = Math.max(0, 1 - p1 - p2);
    let ev = p1 * topVal + p2 * 1 - pOther * 1;
    if (ev > 1.0) {
      // Protect high-value 5💰/3💰 tiles & last-roll easy money before opponents grab them
      if (topVal === 5) ev += 0.16;
      else if (topVal === 3) ev += 0.06;
      if (tLeft === 1) ev += 0.24;
      if (p1 >= 0.85) ev += (tLeft === 1 ? 0.48 : 0.20);
    }
    candidates.push({ action: { type: 'LEG_BET', camelId: cid }, ev });
  });

  // 3) CHEER / BOO TILE (PLACE, MOVE, OR FLIP!): net landing coins + counterfactual bet EV swing
  const spaces = validDesertSpaces(state, player.id);
  const myBets = player.legBets || [];
  const oppBets = [];
  (state.players || []).forEach((pl) => {
    if (pl.id !== player.id && pl.legBets && pl.legBets.length) oppBets.push(...pl.legBets);
  });
  const hasBets = myBets.length > 0 || oppBets.length > 0;

  if (spaces.length && (tLeft >= 2 || (tLeft === 1 && hasBets))) {
    let existingSpace = null;
    let existingType = null;
    Object.entries(state.desertTiles || {}).forEach(([k, t]) => {
      if (t && t.playerId === player.id) {
        existingSpace = Number(k);
        existingType = t.type;
      }
    });
    const existingTraffic = existingSpace !== null ? (dist.expectedHits[existingSpace] || 0) : 0;

    const legBetsEV = (d, bets) => {
      let sum = 0;
      for (const b of bets) {
        const p1 = d.p1[b.camelId] || 0;
        const p2 = d.p2[b.camelId] || 0;
        sum += p1 * b.value + p2 * 1 - Math.max(0, 1 - p1 - p2);
      }
      return sum;
    };
    const baseMyEV = myBets.length ? legBetsEV(dist, myBets) : 0;
    const baseOppEV = oppBets.length ? legBetsEV(dist, oppBets) : 0;

    const minHits = tLeft === 1 ? 0.22 : (hasBets ? 0.35 : 0.60);
    const ranked = spaces
      .map((s) => ({ s, hits: dist.expectedHits[s] || 0 }))
      .filter((x) => x.hits >= minHits)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 3);

    let bestTileCand = null;
    for (const { s, hits } of ranked) {
      for (const tileType of ['oasis', 'mirage']) {
        if (existingSpace === s && existingType === tileType) continue;
        let netCoins = hits - existingTraffic;
        let tactSwing = 0;
        if (hasBets) {
          const simTiles = { ...(state.desertTiles || {}) };
          if (existingSpace !== null) delete simTiles[existingSpace];
          simTiles[s] = { playerId: player.id, type: tileType };
          const d2 = estimateLegDistribution(state, rng, 64, simTiles, 2);
          netCoins = (d2.expectedHits[s] || 0) - existingTraffic;
          const myDelta = myBets.length ? (legBetsEV(d2, myBets) - baseMyEV) : 0;
          const oppDelta = oppBets.length ? (legBetsEV(d2, oppBets) - baseOppEV) : 0;
          tactSwing = myDelta * 0.80 - oppDelta * 0.18;
        } else {
          tactSwing = tileType === 'mirage' ? 0.03 : 0.0;
        }
        const moveCost = existingSpace !== null ? 0.14 : 0;
        const ev = netCoins + tactSwing - moveCost;
        if (ev > 0.85 && (!bestTileCand || ev > bestTileCand.ev)) {
          bestTileCand = { action: { type: 'DESERT_TILE', spaceIdx: s, tileType }, ev };
        }
      }
    }
    if (bestTileCand) candidates.push(bestTileCand);
  }

  // 4) OVERALL WINNER / LOSER FINISH BETS: driven by true full-race Monte-Carlo probabilities!
  // (Strictly fair: uses ONLY board positions, total pile count, and this bot's own previous bets!)
  if ((player.raceCardsLeft || 0) > 0) {
    const raceDist = estimateRaceDistribution(state, rng, 150);
    const tiers = [8, 5, 3, 2, 1];
    const winPile = state.overallWinnerBets || [];
    const losePile = state.overallLoserBets || [];
    const myWinTotal = winPile.filter((b) => b.playerId === player.id).length;
    const myLoseTotal = losePile.filter((b) => b.playerId === player.id).length;
    const otherWin = winPile.length - myWinTotal;
    const otherLose = losePile.length - myLoseTotal;

    const legsLeft = raceDist.avgLegsLeft;
    const endgame = dist.raceEndProb >= 0.25 || legsLeft <= 1.25;
    const cardOptionCost = endgame
      ? 0
      : (player.raceCardsLeft <= 1 ? 0.28 : 0.10) * Math.max(0, legsLeft - 1.0);

    for (const cid of RACING_IDS) {
      // Winner finish card
      const pw = raceDist.pWin[cid] || 0;
      const ownWinOn = winPile.filter((b) => b.playerId === player.id && b.camelId === cid).length;
      const minPw = endgame ? 0.40 : (winPile.length === 0 ? 0.36 : (winPile.length === 1 ? 0.45 : 0.56));
      if (pw >= minPw) {
        // Estimate how many prior opponent cards are actually correct (not every card in pile hits!)
        const estOppAhead = otherWin * Math.min(0.72, 0.28 + 0.45 * pw);
        const estPay = interpPayoutTier(tiers, ownWinOn + estOppAhead);
        const rawEV = pw * estPay - (1 - pw) * 1;
        const ev = rawEV - cardOptionCost - (ownWinOn > 0 && !endgame ? 0.18 * ownWinOn : 0) + (endgame ? 0.25 : 0);
        candidates.push({ action: { type: 'RACE_BET', camelId: cid, betType: 'winner' }, ev });
      }

      // Loser finish card
      const pl = raceDist.pLose[cid] || 0;
      const ownLoseOn = losePile.filter((b) => b.playerId === player.id && b.camelId === cid).length;
      const minPl = endgame ? 0.40 : (losePile.length === 0 ? 0.36 : (losePile.length === 1 ? 0.45 : 0.56));
      if (pl >= minPl) {
        const estOppAhead = otherLose * Math.min(0.72, 0.28 + 0.45 * pl);
        const estPay = interpPayoutTier(tiers, ownLoseOn + estOppAhead);
        const rawEV = pl * estPay - (1 - pl) * 1;
        const ev = rawEV - cardOptionCost - (ownLoseOn > 0 && !endgame ? 0.18 * ownLoseOn : 0) + (endgame ? 0.25 : 0);
        candidates.push({ action: { type: 'RACE_BET', camelId: cid, betType: 'loser' }, ev });
      }
    }
  }

  // Pick the highest EV legal action (tiny jitter breaks exact ties cleanly)
  let best = null;
  for (const c of candidates) {
    if (!validateAction(state, c.action, player.id).ok) continue;
    const score = c.ev + (rng() - 0.5) * 0.04;
    if (!best || score > best.score) best = { action: c.action, score };
  }
  return best ? best.action : { type: 'SHAKE' };
}

module.exports = {
  RACING_IDS, CRAZY_IDS, CAMELS, DIE_COLOR_HEX, AI_NAMES, CHARACTERS, SEAT_COUNT_MIN, SEAT_COUNT_MAX,
  camel, characterOf, clone, createState, apply, project, getStandings, findCamel,
  legScoring, overallScoring, raceScoring, validateAction, actionToEvent, aiAction, randomAction, validDesertSpaces,
  greyDieTarget, carriesRacing
};
