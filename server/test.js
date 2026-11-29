'use strict';
/* Rule + store tests.  Run:  node server/test.js  */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rules = require('./rules');
const { Store } = require('./store');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertStacks(state) {
  const seen = [];
  state.stacks.forEach((stack) => stack.forEach((c) => seen.push(c)));
  assert.strictEqual(seen.length, 7, `expected 7 camels on the track, found ${seen.length} (${seen.join(',')})`);
  assert.strictEqual(new Set(seen).size, 7, 'a camel was duplicated on the track');
}

function startState() {
  const players = [
    { pid: 'p1', name: 'Ada', seat: 0, isAI: false },
    { pid: 'p2', name: 'Bob', seat: 1, isAI: false },
    { pid: 'ai-2', name: 'Cleo', seat: 2, isAI: true },
    { pid: 'ai-3', name: 'Ramses', seat: 3, isAI: true }
  ];
  const stacks = Array.from({ length: 16 }, () => []);
  rules.RACING_IDS.forEach((id, i) => stacks[i % 3].push(id));
  stacks[15].push('black');
  stacks[14].push('white');
  const seed = [
    { type: 'TABLE_OPENED', payload: { tableId: 'T-TEST', inviteCode: 'CML-AAAA-BBBB', seatCount: 4 } },
    { type: 'GAME_STARTED', payload: { players, initialStacks: stacks, firstPlayerIdx: 0 } }
  ];
  let s = null;
  seed.forEach((ev) => { s = rules.apply(s, ev); });
  return { state: s, events: seed };
}

/* ---------------- 1. a full race, with leg scoring, stays consistent ------- */
{
  const rng = mulberry32(42);
  const started = startState();
  let state = started.state;
  const events = [...started.events];
  let guard = 0;
  let legs = 0;

  while (!state.gameOver && guard < 4000) {
    guard += 1;
    const player = state.players[state.currentPlayerIdx];
    let action = player.isAI ? rules.aiAction(state, rng) : { type: 'SHAKE' };
    if (!rules.validateAction(state, action, player.id).ok) action = { type: 'SHAKE' };
    const ev = rules.actionToEvent(state, action, player.id, rng);
    assert(ev, 'actionToEvent returned nothing');
    state = rules.apply(state, ev);
    events.push(ev);
    assert(Number.isInteger(state.players[0].coins), 'coins must stay an integer');
    state.players.forEach((p) => assert(p.coins >= 0, `${p.name} went below 0 coins`));
    assertStacks(state);

    if (state.raceFinished || state.rolledCount >= 5) {
      const leg = rules.legScoring(state, state.leg, state.raceFinished ? 'finish' : 'dice');
      const legEv = {
        type: 'LEG_SCORED',
        payload: { legNumber: state.leg, endedBy: state.raceFinished ? 'finish' : 'dice', order: leg.order, payouts: leg.payouts, lines: leg.lines }
      };
      state = rules.apply(state, legEv);
      events.push(legEv);
      legs += 1;

      if (state.raceFinished) {
        const standings = rules.getStandings(state.stacks);
        const overall = rules.overallScoring(state, state.winnerCamelId, standings[standings.length - 1].id);
        const raceEv = {
          type: 'RACE_SCORED',
          payload: {
            winner: state.winnerCamelId, loser: standings[standings.length - 1].id,
            order: standings.map((x) => x.id), payouts: overall.payouts,
            lines: [...leg.lines, ...overall.lines], finalStandings: overall.finalStandings
          }
        };
        state = rules.apply(state, raceEv);
        events.push(raceEv);
      } else {
        const nextEv = { type: 'LEG_STARTED', payload: { legNumber: state.leg + 1, firstPlayerIdx: state.leg % state.players.length } };
        state = rules.apply(state, nextEv);
        events.push(nextEv);
      }
    }
  }

  assert.strictEqual(state.gameOver, true, 'race never finished');
  assert(legs >= 2, 'race should take at least two legs');
  assert(state.finalStandings && state.finalStandings.length === 4, 'final standings missing');
  const sorted = [...state.finalStandings].every((p, i, a) => i === 0 || a[i - 1].coins >= p.coins);
  assert(sorted, 'final standings are not sorted by coins');
  assert(state.finalStandings.every((p) => p.coins >= 0), 'negative coins in final standings');

  // replay equality: same events -> same state
  const replay = rules.project(events);
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(replay)),
    JSON.parse(JSON.stringify(state)),
    'replaying the event log produced a different state'
  );

  console.log(`ok — full race: ${legs} legs, ${events.length} events, winner ${state.finalStandings[0].name} (${state.finalStandings[0].coins}💰)`);
}

/* ---------------- 2. validation guards ------------------------------------ */
{
  let s = startState().state;
  const notTurn = rules.validateAction(s, { type: 'SHAKE' }, 'p2');
  assert.strictEqual(notTurn.ok, false, 'a non-current player must be rejected');

  const badTile = rules.validateAction(s, { type: 'DESERT_TILE', spaceIdx: 0, tileType: 'oasis' }, 'p1');
  assert.strictEqual(badTile.ok, false, 'space 1 must reject a desert tile');

  const badCamel = rules.validateAction(s, { type: 'LEG_BET', camelId: 'black' }, 'p1');
  assert.strictEqual(badCamel.ok, false, 'crazy camels must not take leg bets');

  const okShake = rules.validateAction(s, { type: 'SHAKE' }, 'p1');
  assert.strictEqual(okShake.ok, true, 'the current player should be allowed to shake');

  const ev = rules.actionToEvent(s, { type: 'SHAKE' }, 'p1', mulberry32(7));
  s = rules.apply(s, ev);
  assert.strictEqual(s.players[0].coins, 4, 'shaking the pyramid pays 1 coin');
  assert.strictEqual(s.rolledCount, 1, 'shaking rolls one die');
  assert.strictEqual(s.pyramidDice.length, 5, 'one die leaves the pyramid');
  console.log('ok — validation guards and pyramid payout');
}

/* ---------------- 3. store: snapshot + tail, no full replay ---------------- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camelup-store-'));
  const store = new Store(dir);
  store.init();
  const invite = store.issueInvite({ label: 'test', maxSeats: 4, ttlHours: 1 });
  const tableId = store.createTable(invite);
  assert(store.invite(invite.code).tableId === tableId, 'invite must point at its table');

  store.append(tableId, { type: 'PLAYER_JOINED', payload: { pid: 'p1', sid: 's1', name: 'Ada', seat: 0 }, actor: 's1' });
  store.append(tableId, { type: 'PLAYER_JOINED', payload: { pid: 'p2', sid: 's2', name: 'Bob', seat: 1 }, actor: 's2' });
  store.append(tableId, { type: 'SEAT_ADDED', payload: { seat: 2, kind: 'human' }, actor: 's1' });
  store.append(tableId, { type: 'SEAT_ADDED', payload: { seat: 3, kind: 'ai', name: 'Robot' }, actor: 's1' });

  const live = store.state(tableId);
  assert.strictEqual(live.seats.length, 4, 'four seats expected');
  assert.strictEqual(live.seatCount, 4, 'seatCount is derived from the roster');
  assert.strictEqual(live.aiCount, 1, 'one robot expected');
  const seqBefore = store.load(tableId).seq;
  assert.strictEqual(seqBefore, 5, 'five events expected');

  // A fresh process: only the snapshot + the newer event files may be read.
  const store2 = new Store(dir);
  store2.init();
  const reloaded = store2.state(tableId);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(reloaded)), JSON.parse(JSON.stringify(live)), 'snapshot rehydration diverged');

  store2.append(tableId, { type: 'PLAYER_JOINED', payload: { pid: 'p3', sid: 's3', name: 'Cyd', seat: 2 }, actor: 's3' });
  const store3 = new Store(dir);
  store3.init();
  const after = store3.state(tableId);
  assert.strictEqual(after.seats.length, 4, 'seat count stays four');
  assert.strictEqual(after.seats.find((s) => s.seat === 2).name, 'Cyd', 'the open seat was claimed');
  assert.strictEqual(store3.load(tableId).seq, 6, 'seq must continue from the log');

  const events = store3.readEvents(tableId);
  assert.strictEqual(events.length, 6, 'all six events must be readable');
  const files = fs.readdirSync(path.join(store3.tableDir(tableId), 'events'))
    .filter((f) => f.endsWith('.json'));
  assert.strictEqual(files.length, 6, 'one file per event expected');
  const nums = files.map((f) => Number(f.slice(0, 6))).sort((a, b) => a - b);
  assert.deepStrictEqual(nums, [1, 2, 3, 4, 5, 6], 'sequence-prefixed filenames expected');
  let prev = '0'.repeat(64);
  for (const rec of events) {
    assert.strictEqual(rec.prev_hash, prev, 'hash chain broken');
    prev = rec.hash;
  }
  console.log('ok — store: snapshot rehydration, tail apply, hash chain');
}

console.log('ALL TESTS PASSED');
