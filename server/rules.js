'use strict';
/* Camel Up v2 — pure rules engine.
 * Deterministic: every random result is carried inside the event payload,
 * so replaying the event log always yields the same state.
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
const SEAT_COUNT_MIN = 2;
const SEAT_COUNT_MAX = 5;   // the real game seats up to five

const camel = (id) => CAMELS.find((c) => c.id === id) || CAMELS[0];
const clone = (v) => JSON.parse(JSON.stringify(v));

function createState() {
  return {
    phase: 'lobby',            // lobby | playing | finished
    tableId: null,
    inviteCode: null,
    round: 0,
    hostPid: null,
    hostSid: null,
    seatCount: 4,
    aiCount: 0,
    seats: [],                 // seats: {seat, sid, pid, name} — sid = the browser session that controls it
    players: [],
    leg: 1,
    currentPlayerIdx: 0,
    stacks: Array.from({ length: 16 }, () => []),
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
    turnTimeoutSec: 30,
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

function getStandings(stacks) {
  const order = [];
  for (let s = 15; s >= 0; s--) {
    const stack = stacks[s] || [];
    for (let h = stack.length - 1; h >= 0; h--) {
      if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: s + 1 });
    }
  }
  return order;
}

function leadingRacingCamel(stacks) {
  for (let space = 15; space >= 0; space--) {
    const stack = stacks[space] || [];
    for (let h = stack.length - 1; h >= 0; h--) {
      if (RACING_IDS.includes(stack[h])) return stack[h];
    }
  }
  return null;
}

/* The race ends the moment any camel unit crosses the line in either direction.
 * A crazy camel going below space 1 (or dragging racing camels with it) ends it
 * with the leading racing camel as the winner. */
function finishRace(state, winnerId) {
  state.raceFinished = true;
  state.winnerCamelId = winnerId || leadingRacingCamel(state.stacks);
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
  // Snapshots written by older builds may predate these fields.
  if (!Array.isArray(state.revokedSids)) state.revokedSids = [];
  (state.seats || []).forEach((row) => { if (!row.kind) row.kind = 'human'; });

  switch (event.type) {
    case 'TABLE_OPENED': {
      state.tableId = p.tableId;
      state.inviteCode = p.inviteCode;
      state.phase = 'lobby';
      state.seatCount = p.seatCount || 4;
      state.aiCount = 0;
      state.seats = [];
      state.hostPid = null;
      log(state, `Table ${p.tableId} opened.`);
      break;
    }

    case 'PLAYER_JOINED': {
      const sid = p.sid || p.pid;
      const pid = p.pid || `p-${p.seat}-${String(sid).slice(0, 6)}`;
      const row = state.seats.find((s) => s.seat === p.seat);
      if (row) {
        // Claim a seat the host opened; never overwrite a robot or another player.
        if (row.kind === 'ai' || row.sid) break;
        row.sid = sid;
        row.pid = pid;
        row.name = p.name;
      } else {
        state.seats.push({ seat: p.seat, kind: 'human', sid, pid, name: p.name });
      }
      state.seats.sort((a, b) => a.seat - b.seat);
      recomputeSeats(state);
      if (!state.hostSid && !state.hostPid) {
        state.hostSid = sid;
        state.hostPid = sid;
      }
      log(state, `${p.name} took seat ${p.seat + 1}.`);
      break;
    }

    case 'TOKEN_ROTATED': {
      state.shareToken = p.shareToken || null;
      log(state, '🔗 A new invitation link was generated.');
      break;
    }

    case 'HOST_TRANSFERRED': {
      state.hostSid = p.toSid || null;
      const next = state.players.find((pl) => pl.sid === p.toSid)
        || state.seats.find((seat) => seat.sid === p.toSid);
      log(state, `👑 ${next ? next.name : 'The next player'} is the host now.`);
      break;
    }

    case 'AUTO_MOVED': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      log(state, `🤖 ${player ? player.name : 'A player'} is disconnected — a bot took their turn.`);
      break;
    }

    case 'TURN_TIMER_SET': {
      state.turnTimeoutSec = Math.max(0, Math.min(600, Number(p.seconds) || 0));
      log(state, state.turnTimeoutSec
        ? `Turn timer set to ${state.turnTimeoutSec}s.`
        : 'Turn timer turned off.');
      break;
    }

    case 'TURN_TIMED_OUT': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      log(state, `⏱ ${player ? player.name : 'Player'} ran out of time — a random move was played.`);
      break;
    }

    case 'SEAT_ADDED': {
      if (state.seats.some((s) => s.seat === p.seat)) break;
      state.seats.push({
        seat: p.seat,
        kind: p.kind === 'ai' ? 'ai' : 'human',
        name: p.name || (p.kind === 'ai' ? 'Computer' : ''),
        sid: p.sid || null,
        pid: p.pid || null
      });
      state.seats.sort((a, b) => a.seat - b.seat);
      recomputeSeats(state);
      log(state, p.kind === 'ai'
        ? `Computer player added to seat ${p.seat + 1}.`
        : `${p.name ? `${p.name} added to` : 'Open seat added at'} seat ${p.seat + 1}.`);
      break;
    }

    case 'PLAYER_REVOKED': {
      const row = state.seats.find((s) => s.sid === p.sid);
      if (row) {
        row.sid = null;
        row.pid = null;
        row.name = '';
      }
      if (!state.revokedSids.includes(p.sid)) state.revokedSids.push(p.sid);
      recomputeSeats(state);
      log(state, `Seat ${row ? row.seat + 1 : ''} access revoked by the host.`);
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
      const first = state.seats[0];
      if ((state.hostSid === p.sid || state.hostPid === p.pid) && first) {
        state.hostSid = first.sid;
        state.hostPid = first.sid;
      }
      break;
    }

    case 'SEAT_CONFIGURED': {
      // Legacy rounds in old logs: translate the two counts into a roster.
      const total = Math.max(SEAT_COUNT_MIN, Math.min(SEAT_COUNT_MAX, p.seatCount));
      const bots = Math.max(0, Math.min(total - 1, p.aiCount));
      const humans = total - bots;
      state.seats = Array.from({ length: total }, (_, i) => ({
        seat: i,
        kind: i < humans ? 'human' : 'ai',
        name: i < humans ? '' : 'Computer',
        sid: null,
        pid: null
      }));
      recomputeSeats(state);
      break;
    }

    case 'TABLE_OPENED': {
      state.shareToken = p.shareToken || state.shareToken || null;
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
        seat: pl.seat,
        index: idx,
        coins: 3,
        legBets: [],
        pyramidTickets: 0,
        raceCardsLeft: 5,
        availableRaceCards: [...RACING_IDS]
      }));
      state.stacks = p.initialStacks.map((arr) => [...arr]);
      state.overallWinnerBets = [];
      state.overallLoserBets = [];
      state.raceFinished = false;
      state.winnerCamelId = null;
      state.gameOver = false;
      state.finalStandings = null;
      state.legResults = [];
      state.lastOutcomeLines = [];
      state.leg = 1;
      state.currentPlayerIdx = p.firstPlayerIdx || 0;
      resetLegFields(state);
      state.logs = [];
      log(state, `Round ${state.round} started — ${state.players.length} players.`);
      break;
    }

    case 'PYRAMID_SHAKEN': {
      const player = state.players.find((pl) => pl.id === p.playerId);

      if (state.pyramidTicketsLeft > 0) {
        state.pyramidTicketsLeft -= 1;
        if (player) player.pyramidTickets = (player.pyramidTickets || 0) + 1;
      }

      const dIdx = state.pyramidDice.indexOf(p.dieType);
      if (dIdx !== -1) state.pyramidDice.splice(dIdx, 1);
      state.rolledCount += 1;
      state.rolledDiceHistory.push({ colorHex: p.dieColorHex, value: p.steps, camelId: p.camelId, crazy: !!p.isCrazy });
      log(state, `🎲 ${player ? player.name : 'Player'} shook the pyramid (ticket ${5 - state.pyramidTicketsLeft}/5): ${camel(p.camelId).name} rolled ${p.steps}!`);

      const loc = findCamel(state.stacks, p.camelId);
      if (loc) {
        const moving = state.stacks[loc.space].splice(loc.height);
        const dir = p.isCrazy ? -1 : 1;
        const path = [loc.space];
        let dest = loc.space + dir * p.steps;
        let ended = false;

        const place = (space, onTop) => {
          if (onTop) state.stacks[space].push(...moving);
          else state.stacks[space].unshift(...moving);
          path.push(space);
        };

        if (!p.isCrazy && dest >= 16) {
          place(15, true);
          finishRace(state, moving[moving.length - 1]);
          log(state, `🏁 ${camel(state.winnerCamelId).name} crosses the finish line!`);
          ended = true;
        } else if (p.isCrazy && dest < 0) {
          // A crazy camel off the start ends the race; the dragged camels are last.
          place(0, false);
          finishRace(state);
          log(state, `🏁 A crazy camel ran off the start — ${camel(state.winnerCamelId).name} leads. Race over!`);
          ended = true;
        } else {
          const tile = state.desertTiles[dest];
          if (tile) {
            path.push(dest);
            const owner = state.players.find((pl) => pl.id === tile.playerId);
            if (owner) owner.coins += 1;
            if (tile.type === 'oasis') {
              log(state, `🌴 Oasis: ${owner ? owner.name : 'owner'} +1💰, stack pushes forward.`);
              dest += dir;
              if (!p.isCrazy && dest >= 16) {
                place(15, true);
                finishRace(state, moving[moving.length - 1]);
                log(state, `🏁 ${camel(state.winnerCamelId).name} crosses the finish line!`);
                ended = true;
              } else if (p.isCrazy && dest < 0) {
                place(0, false);
                finishRace(state);
                log(state, `🏁 A crazy camel ran off the start — ${camel(state.winnerCamelId).name} leads. Race over!`);
                ended = true;
              } else {
                place(dest, true);
              }
            } else {
              // Boo: one space back, and the unit goes UNDER the stack already there.
              log(state, `🔥 Mirage: ${owner ? owner.name : 'owner'} +1💰, stack slips back one.`);
              const back = dest - dir;
              if (back < 0) {
                place(0, false);
                finishRace(state);
                log(state, `🏁 A camel was dragged off the start — ${camel(state.winnerCamelId).name} leads. Race over!`);
                ended = true;
              } else if (back > 15) {
                place(15, true);
                finishRace(state, moving[moving.length - 1]);
                log(state, `🏁 ${camel(state.winnerCamelId).name} crosses the finish line!`);
                ended = true;
              } else {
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
          camelId: p.camelId,
          crazy: !!p.isCrazy,
          steps: p.steps,
          path,
          tile: null,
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
        player.legBets.push({ camelId: p.camelId, value: pile.shift() });
        log(state, `🎟️ ${player.name} took the ${camel(p.camelId).name} leg ticket (${player.legBets[player.legBets.length - 1].value}💰).`);
      }
      state.currentPlayerIdx = (state.currentPlayerIdx + 1) % state.players.length;
      break;
    }

    case 'DESERT_TILE_PLACED': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      Object.keys(state.desertTiles).forEach((k) => {
        if (state.desertTiles[k].playerId === p.playerId) delete state.desertTiles[k];
      });
      state.desertTiles[p.spaceIdx] = { playerId: p.playerId, type: p.tileType };
      log(state, `${p.tileType === 'oasis' ? '🌴' : '🔥'} ${player ? player.name : 'Player'} placed ${p.tileType.toUpperCase()} on space ${p.spaceIdx + 1}.`);
      state.currentPlayerIdx = (state.currentPlayerIdx + 1) % state.players.length;
      break;
    }

    case 'RACE_BET_PLACED': {
      const player = state.players.find((pl) => pl.id === p.playerId);
      if (player && (player.raceCardsLeft || 0) > 0) {
        const list = p.betType === 'loser' ? state.overallLoserBets : state.overallWinnerBets;
        list.push({ playerId: p.playerId, camelId: p.camelId });
        player.raceCardsLeft -= 1;
        log(state, `🏆 ${player.name} placed a ${p.betType === 'loser' ? 'LOSER' : 'WINNER'} card on ${camel(p.camelId).name}.`);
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
      log(state, `🏜️ Leg ${p.legNumber} scored (${p.endedBy === 'finish' ? 'race finished' : '5 dice rolled'}).`);
      break;
    }

    case 'LEG_STARTED': {
      state.leg = p.legNumber;
      resetLegFields(state);
      state.currentPlayerIdx = p.firstPlayerIdx;
      log(state, `🐪 Leg ${p.legNumber} begins — ${state.players[p.firstPlayerIdx].name} starts.`);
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
      log(state, `🏆 ${p.finalStandings[0].name} wins with ${p.finalStandings[0].coins}💰.`);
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
      state.leg = 1;
      state.currentPlayerIdx = 0;
      state.stacks = Array.from({ length: 16 }, () => []);
      state.rolledDiceHistory = [];
      resetLegFields(state);
      log(state, 'Table reopened — seats are open for the next round.');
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
  const standings = getStandings(state.stacks);
  const rankOf = {};
  standings.forEach((s, i) => { rankOf[s.id] = i + 1; });

  const payouts = [];
  const lines = [];
  lines.push(`🏁 Leg ${legNumber}: 1st ${camel(standings[0] ? standings[0].id : 'blue').name} · 2nd ${camel(standings[1] ? standings[1].id : 'green').name}`);

  state.players.forEach((pl) => {
    const tickets = pl.pyramidTickets || 0;
    let delta = tickets;
    const detail = tickets ? [`${tickets} pyramid ticket${tickets === 1 ? '' : 's'} +${tickets}`] : [];
    pl.legBets.forEach((bet) => {
      const rank = rankOf[bet.camelId] || 5;
      const pay = legPayout(rank, bet.value);
      delta += pay;
      detail.push(`${camel(bet.camelId).name} ${pay >= 0 ? '+' : ''}${pay}`);
    });
    if (pl.legBets.length || tickets) {
      payouts.push({ playerId: pl.id, amount: delta });
      lines.push(`${pl.name}: ${delta >= 0 ? '+' : ''}${delta}💰${detail.length ? ` (${detail.join(', ')})` : ''}`);
    }
  });

  return {
    order: standings.map((s) => s.id),
    payouts,
    lines,
    endedBy
  };
}

function overallScoring(state, winner, loser) {
  const reward = [8, 5, 3, 2, 1];
  const payouts = [];
  const lines = [`🏆 Race winner: ${camel(winner).name} · Loser: ${camel(loser).name}`];

  const settle = (bets, target, label) => {
    let correct = 0;
    bets.forEach((b) => {
      const pl = state.players.find((x) => x.id === b.playerId);
      if (!pl) return;
      if (b.camelId === target) {
        const pay = reward[Math.min(correct, reward.length - 1)];
        correct += 1;
        payouts.push({ playerId: pl.id, amount: pay });
        lines.push(`${pl.name} nailed ${label} (${camel(target).name}) +${pay}💰`);
      } else {
        payouts.push({ playerId: pl.id, amount: -1 });
        lines.push(`${pl.name} missed ${label} (${camel(b.camelId).name}) −1💰`);
      }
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
      isAI: pl.isAI,
      coins: Math.max(0, pl.coins + (merged[pl.id] || 0))
    }))
    .sort((a, b) => b.coins - a.coins);
  // Equal coins share the same rank (and the victory).
  let rank = 0;
  let previous = null;
  finalStandings.forEach((row, i) => {
    if (row.coins !== previous) { rank = i + 1; previous = row.coins; }
    row.rank = rank;
  });

  return { payouts: rows, lines, finalStandings };
}

function raceScoring(state) {
  const standings = getStandings(state.stacks);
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
/* Validation                                                          */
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
      if (!['oasis', 'mirage'].includes(action.tileType)) return { ok: false, error: 'Choose oasis or mirage.' };
      const space = Number(action.spaceIdx);
      if (!Number.isInteger(space) || space < 1 || space > 15) return { ok: false, error: 'Invalid space.' };
      const valid = validDesertSpaces(state, pid);
      if (!valid.includes(space)) return { ok: false, error: 'That space is occupied or adjacent to another tile.' };
      return { ok: true };
    }
    case 'RACE_BET': {
      if (!['winner', 'loser'].includes(action.betType)) return { ok: false, error: 'Choose winner or loser.' };
      if (!RACING_IDS.includes(action.camelId)) return { ok: false, error: 'Unknown camel.' };
      if (!RACING_IDS.includes(action.camelId)) return { ok: false, error: 'Unknown camel.' };
      if (!(player.raceCardsLeft > 0)) return { ok: false, error: 'You have used all five finish cards.' };
      return { ok: true };
    }
    default:
      return { ok: false, error: 'Unknown action.' };
  }
}

/* Builds the event payload for a validated action. rng() -> [0,1). */
function actionToEvent(state, action, pid, rng) {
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

/* Grey die: the face decides the colour, with the two rulebook exceptions. */
function greyDieTarget(state, rolledColour) {
  const carrying = CRAZY_IDS.filter((id) => carriesRacing(state.stacks, id));
  if (carrying.length === 1) return carrying[0];       // only one carries racing camels
  const black = findCamel(state.stacks, 'black');
  const white = findCamel(state.stacks, 'white');
  if (black && white && black.space === white.space && Math.abs(black.height - white.height) === 1) {
    return black.height > white.height ? 'black' : 'white';   // stacked: move the top one
  }
  return rolledColour;
}

/* Uniformly random legal action — used when a human's turn times out. */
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

/* Simple heuristic bot. */
function aiAction(state, rng) {
  const pick = (n) => Math.floor(rng() * n);
  const standings = getStandings(state.stacks);
  const leader = standings[0] ? standings[0].id : null;
  const trailer = standings[standings.length - 1] ? standings[standings.length - 1].id : null;
  const player = currentPlayer(state);
  const r = rng();

  if (r < 0.55) return { type: 'SHAKE' };
  if (r < 0.72 && leader && state.legTiles[leader] && state.legTiles[leader].length) {
    return { type: 'LEG_BET', camelId: leader };
  }
  if (r < 0.84 && player && player.availableRaceCards.length) {
    const target = pick(2) === 0 ? leader : trailer;
    if (target && player.availableRaceCards.includes(target)) {
      return { type: 'RACE_BET', camelId: target, betType: target === leader ? 'winner' : 'loser' };
    }
  }
  const spaces = validDesertSpaces(state, player.id);
  if (r < 0.94 && spaces.length) {
    const ahead = spaces.filter((s) => leader && s >= (standings[0] ? standings[0].space : 1));
    const space = (ahead.length ? ahead : spaces)[pick((ahead.length ? ahead : spaces).length)];
    return { type: 'DESERT_TILE', spaceIdx: space, tileType: pick(2) === 0 ? 'oasis' : 'mirage' };
  }
  return { type: 'SHAKE' };
}

module.exports = {
  RACING_IDS, CRAZY_IDS, CAMELS, DIE_COLOR_HEX, AI_NAMES, SEAT_COUNT_MIN, SEAT_COUNT_MAX,
  camel, clone, createState, apply, project, getStandings, findCamel,
  legScoring, overallScoring, raceScoring, validateAction, actionToEvent, aiAction, randomAction, validDesertSpaces,
  greyDieTarget, carriesRacing
};
