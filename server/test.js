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
  (state.finishRunoff || []).forEach((stack) => stack.forEach((c) => seen.push(c)));
  (state.crazyRunoff || []).forEach((stack) => stack.forEach((c) => seen.push(c)));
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

    if (state.raceFinished || state.pyramidTicketsLeft <= 0) {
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
  assert.strictEqual(s.players[0].coins, 3, 'shaking takes a ticket, it does not pay yet');
  assert.strictEqual(s.players[0].pyramidTickets, 1, 'the ticket is held until the leg is scored');
  assert.strictEqual(s.rolledCount, 1, 'shaking rolls one die');
  assert.strictEqual(s.pyramidTicketsLeft, 4, 'a shake takes one of the five tickets');
  assert.strictEqual(s.players[0].pyramidTickets, 1, 'the ticket belongs to the shaker');
  assert.strictEqual(s.pyramidDice.length, 5, 'one die leaves the pyramid');
  console.log('ok — validation guards and pyramid tickets');

  /* boo puts the moving unit under the stack already on the space */
  const booState = JSON.parse(JSON.stringify(s));
  booState.currentPlayerIdx = 0;
  booState.desertTiles = { 4: { playerId: 'p1', type: 'mirage' } };
  booState.stacks = Array.from({ length: 16 }, () => []);
  booState.stacks[2] = ['blue'];
  booState.stacks[3] = ['green'];
  const booEv = {
    type: 'PYRAMID_SHAKEN',
    payload: { playerId: 'p1', dieType: 'blue', camelId: 'blue', steps: 2, isCrazy: false, dieColorHex: 0x2563eb }
  };
  const boo = rules.apply(booState, booEv);
  assert.deepStrictEqual(boo.stacks[3], ['blue', 'green'], 'boo lands the unit UNDER the camel already there');

  assert.deepStrictEqual(boo.lastMove.path, [2, 3, 4, 3], 'space-by-space path includes every hop + mirage pullback');
  assert.strictEqual(boo.lastMove.landUnder, true, 'boo sets landUnder=true');

  /* 1-step mirage returning to the exact same space must still record [2, 3, 2] */
  const m1 = JSON.parse(JSON.stringify(s));
  m1.currentPlayerIdx = 0;
  m1.desertTiles = { 3: { playerId: 'p2', type: 'mirage' } };
  m1.stacks = Array.from({ length: 16 }, () => []);
  m1.stacks[2] = ['green', 'blue'];
  const m1Res = rules.apply(m1, {
    type: 'PYRAMID_SHAKEN',
    payload: { playerId: 'p1', dieType: 'blue', camelId: 'blue', steps: 1, isCrazy: false, dieColorHex: 0x2563eb }
  });
  assert.deepStrictEqual(m1Res.lastMove.path, [2, 3, 2], '1-step mirage records back-and-forth path');
  assert.deepStrictEqual(m1Res.stacks[2], ['blue', 'green'], 'blue went forward to mirage and returned UNDER green');
  console.log('ok — boo places the unit underneath the stack, 1-step mirage path [2,3,2]');

  /* multiple finish cards on the same camel allowed */
  let fc = JSON.parse(JSON.stringify(s));
  fc.currentPlayerIdx = 0;
  assert.strictEqual(rules.validateAction(fc, { type: 'RACE_BET', camelId: 'blue', betType: 'winner' }, 'p1').ok, true);
  fc = rules.apply(fc, { type: 'RACE_BET_PLACED', payload: { playerId: 'p1', camelId: 'blue', betType: 'winner' } });
  fc.currentPlayerIdx = 0;
  assert.strictEqual(rules.validateAction(fc, { type: 'RACE_BET', camelId: 'blue', betType: 'winner' }, 'p1').ok, true, 'must allow betting same camel multiple times');
  assert.strictEqual(fc.players[0].raceCardsLeft, 4);
  console.log('ok — multiple finish cards on same camel allowed');

  /* a crazy camel off the start ends the race with the leading racer as winner */
  const crazyEnd = JSON.parse(JSON.stringify(s));
  crazyEnd.stacks = Array.from({ length: 16 }, () => []);
  crazyEnd.stacks[1] = ['black', 'blue'];
  crazyEnd.stacks[9] = ['green'];
  crazyEnd.raceFinished = false;
  const crazyEv = {
    type: 'PYRAMID_SHAKEN',
    payload: { playerId: 'p1', dieType: 'crazy', camelId: 'black', steps: 3, isCrazy: true, dieColorHex: 0x1f2937, rolledCrazy: 'black' }
  };
  const over = rules.apply(crazyEnd, crazyEv);
  assert.strictEqual(over.raceFinished, true, 'a crazy camel below space 1 ends the race');
  assert.strictEqual(over.winnerCamelId, 'green', 'the leading racing camel wins');
  assert.deepStrictEqual(over.crazyRunoff[1], ['black', 'blue'], 'the dragged camels cross past space 1 into reverse runoff');
  assert.strictEqual(rules.getStandings(over.stacks, over.finishRunoff, over.crazyRunoff).slice(-1)[0].id, 'blue', 'dragged blue ranks last');

  /* racing camel crosses THROUGH the finish line into finishRunoff + legScoring emits breakdown */
  const raceEnd = JSON.parse(JSON.stringify(s));
  raceEnd.stacks = Array.from({ length: 16 }, () => []);
  raceEnd.stacks[14] = ['green', 'red']; // Space 15
  raceEnd.stacks[10] = ['blue', 'yellow', 'purple'];
  raceEnd.stacks[12] = ['black', 'white'];
  raceEnd.players[0].pyramidTickets = 2;
  raceEnd.players[0].legBets = [{ camelId: 'red', value: 5 }];
  raceEnd.desertTiles = { 6: { playerId: 'p1', type: 'oasis' } };
  const finEv = {
    type: 'PYRAMID_SHAKEN',
    payload: { playerId: 'p1', dieType: 'green', camelId: 'green', steps: 3, isCrazy: false, dieColorHex: 0x16a34a }
  };
  const finished = rules.apply(raceEnd, finEv);
  assert.strictEqual(finished.raceFinished, true, 'crossing finish line ends race');
  assert.strictEqual(finished.winnerCamelId, 'red', 'top camel in crossing stack wins');
  assert.deepStrictEqual(finished.finishRunoff[1], ['green', 'red'], 'stack physically crosses through finish line into finishRunoff[1] (space 18)');
  assert.deepStrictEqual(finished.lastMove.path, [14, 15, 16, 17], 'waypoints carry stack past space 16 through finish arch');
  const legOut = rules.legScoring(finished, 1, 'finish');
  assert(Array.isArray(legOut.breakdown) && legOut.breakdown.length >= 1, 'legScoring includes per-player breakdown');
  const p1b = legOut.breakdown.find((b) => b.playerId === 'p1');
  assert(p1b && p1b.items.some((it) => it.kind === 'ticket' && it.delta === 3) && p1b.items.some((it) => it.kind === 'legBet' && it.camelId === 'red' && it.delta === 5), 'breakdown lists tickets and leg bets with points');
  assert(p1b && p1b.desertTile && p1b.desertTile.spaceIdx === 6, 'breakdown includes placed desert tile to return home');
  finished.overallWinnerBets = [{ playerId: 'p1', camelId: 'red' }, { playerId: 'p2', camelId: 'blue' }];
  finished.overallLoserBets = [{ playerId: 'p2', camelId: 'blue' }];
  const ov = rules.overallScoring(finished, 'red', 'blue');
  assert.strictEqual(ov.breakdown.length, 3, 'overallScoring emits per-card winner/loser breakdown');
  assert.strictEqual(ov.breakdown[0].betType, 'winner');
  assert.strictEqual(ov.breakdown[0].delta, 8);
  assert.strictEqual(ov.breakdown[1].delta, -1);
  assert.strictEqual(ov.breakdown[2].betType, 'loser');
  assert.strictEqual(ov.breakdown[2].delta, 8);
  console.log('ok — crazy camel & racing finish-line crossing + leg & final scoring breakdown');

  /* grey die: one crazy camel carrying racing camels must be the one that moves */
  const grey = JSON.parse(JSON.stringify(s));
  grey.stacks = Array.from({ length: 16 }, () => []);
  grey.stacks[5] = ['black', 'blue'];
  grey.stacks[9] = ['white'];
  assert.strictEqual(rules.greyDieTarget(grey, 'white'), 'black', 'the carrier is moved regardless of the face');

  const grey2 = JSON.parse(JSON.stringify(s));
  grey2.stacks = Array.from({ length: 16 }, () => []);
  grey2.stacks[5] = ['white', 'black'];
  assert.strictEqual(rules.greyDieTarget(grey2, 'white'), 'black', 'stacked crazy camels: the top one moves');
  console.log('ok — grey die exceptions');
}

/* ---------------- 3. store: snapshot + tail, no full replay ---------------- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camelup-store-'));
  const store = new Store(dir);
  store.init();
  const tableId = store.createHouse('T-TEST');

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

  /* ---------------- 4. checkpoints, pruning resilience, important events ---------------- */
  const t2 = store3.createTable({ label: 'Group B', shareToken: 'CML-TEST-9999', tokenExpiresAt: Date.now() + 3600000 });
  assert.strictEqual(store3.resolveToken('CML-TEST-9999').tableId, t2, 'token index resolves new table');
  for (let i = 0; i < 65; i++) {
    store3.append(t2, { type: 'TURN_TIMER_SET', payload: { seconds: 30 + (i % 5) }, actor: 'admin' });
  }
  const cks = store3.listCheckpoints(t2);
  assert(cks.some((c) => c.seq === 50), 'checkpoint at seq 50 must exist');

  // Prune old events 1..40, delete state.json -> must still load and replay cleanly from checkpoint 50!
  const evDir2 = store3.eventsDir(t2);
  for (const name of fs.readdirSync(evDir2).sort().slice(0, 40)) {
    fs.unlinkSync(path.join(evDir2, name));
  }
  fs.unlinkSync(path.join(store3.tableDir(t2), 'state.json'));
  const store4 = new Store(dir);
  store4.init();
  const loadedAfterPrune = store4.load(t2);
  assert.strictEqual(loadedAfterPrune.seq, 66, 'checkpoint + remaining tail recovers exact latest seq');
  const rep = store4.replayTo(t2, 60);
  assert.strictEqual(rep.seq, 60, 'fast checkpoint replay reaches seq 60 after pruning 1..40');

  // Important events are protected and only redundant password events can be retired
  store4.audit('ADMIN_PASSWORD_SET', { fingerprint: 'aaa' });
  store4.audit('GAME_CREATED', { tableId: t2 });
  store4.audit('ADMIN_PASSWORD_CHANGED', { fingerprint: 'bbb' });
  store4.removeTable(t2);
  const impBefore = store4.readImportantEvents();
  assert.strictEqual(impBefore.length, 3, 'removing a table never removes important events');
  const pruned = store4.pruneRedundantImportant();
  assert.strictEqual(pruned, 1, 'old superseded password event pruned');
  const impAfter = store4.readImportantEvents();
  assert.strictEqual(impAfter.length, 2, 'latest password event + game_created kept');
  assert(impAfter.some((e) => e.type === 'ADMIN_PASSWORD_CHANGED' && e.data.fingerprint === 'bbb'));
  console.log('ok — multi-table tokens, checkpoints, pruning resilience, protected important events');
}

/* ---------------- 9. initial camel positions as a series of CAMEL_PLACED events --- */
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camelup-init-'));
  const stStore = new Store(dir);
  stStore.init();
  const tid = stStore.createTable({ tableId: 'INIT', label: 'Setup Events', shareToken: 'CML-INIT-0001' });
  const players = [
    { pid: 'p1', sid: 's1', name: 'Adam', seat: 0, isAI: false },
    { pid: 'ai-1', sid: 'bot-1', name: 'Anubis AI', seat: 1, isAI: true }
  ];
  stStore.append(tid, { type: 'GAME_STARTED', payload: { players, initialStacks: Array.from({ length: 16 }, () => []), firstPlayerIdx: 0 } });
  assert.strictEqual(stStore.state(tid).stacks.flat().length, 0, 'GAME_STARTED starts with empty track before CAMEL_PLACED events');

  const placements = [
    { camelId: 'blue',   isCrazy: false, steps: 2, spaceIdx: 1, dieColorHex: 0x2563eb },
    { camelId: 'green',  isCrazy: false, steps: 2, spaceIdx: 1, dieColorHex: 0x16a34a },
    { camelId: 'yellow', isCrazy: false, steps: 1, spaceIdx: 0, dieColorHex: 0xeab308 },
    { camelId: 'purple', isCrazy: false, steps: 3, spaceIdx: 2, dieColorHex: 0x9333ea },
    { camelId: 'red',    isCrazy: false, steps: 1, spaceIdx: 0, dieColorHex: 0xdc2626 },
    { camelId: 'black',  isCrazy: true,  steps: 1, spaceIdx: 15, dieColorHex: 0x1f2937 },
    { camelId: 'white',  isCrazy: true,  steps: 3, spaceIdx: 13, dieColorHex: 0xf3f4f6 }
  ];
  placements.forEach((pl, idx) => {
    stStore.append(tid, { type: 'CAMEL_PLACED', payload: pl });
    assert.strictEqual(stStore.state(tid).stacks.flat().length, idx + 1, `after ${idx + 1} CAMEL_PLACED events, ${idx + 1} camels on track`);
  });

  // Verify step-by-step replay on disk shows each camel arriving one by one
  const midReplay = stStore.replayTo(tid, 5); // TABLE_OPENED(1), GAME_STARTED(2), 3 CAMEL_PLACED(3..5)
  assert.strictEqual(midReplay.state.stacks.flat().length, 3, 'replay to 3rd CAMEL_PLACED has exactly 3 camels');
  assert.deepStrictEqual(midReplay.state.stacks[1], ['blue', 'green'], 'green stacked on top of blue on Space 2');
  const fullState = stStore.state(tid);
  assertStacks(fullState);
  assert.deepStrictEqual(fullState.stacks[15], ['black']);
  assert.deepStrictEqual(fullState.stacks[13], ['white']);
  console.log('ok — initial camel positions emitted & replayed as individual CAMEL_PLACED events');
}

/* ---------------- 10. Cheer/Boo tile move, flip, coin payout & strategic AI --- */
{
  let s = startState().state;
  s.stacks = Array.from({ length: 16 }, () => []);
  s.stacks[1] = ['blue'];
  s.stacks[2] = ['green', 'yellow'];
  s.stacks[3] = ['purple', 'red'];
  s.stacks[14] = ['black'];
  s.stacks[15] = ['white'];
  s.currentPlayerIdx = 0;

  // Place Cheer on S6 (idx 5)
  assert.strictEqual(rules.validateAction(s, { type: 'DESERT_TILE', spaceIdx: 5, tileType: 'oasis' }, 'p1').ok, true);
  s = rules.apply(s, rules.actionToEvent(s, { type: 'DESERT_TILE', spaceIdx: 5, tileType: 'oasis' }, 'p1'));
  assert.deepStrictEqual(s.desertTiles[5], { playerId: 'p1', type: 'oasis' });

  // Same space + same side is a no-op and rejected
  s.currentPlayerIdx = 0;
  assert.strictEqual(rules.validateAction(s, { type: 'DESERT_TILE', spaceIdx: 5, tileType: 'oasis' }, 'p1').ok, false, 'no-op tile placement must be rejected');

  // Flipping in place (oasis -> mirage on S6) is allowed
  assert.strictEqual(rules.validateAction(s, { type: 'DESERT_TILE', spaceIdx: 5, tileType: 'mirage' }, 'p1').ok, true, 'flipping own tile in place must be allowed');
  s = rules.apply(s, rules.actionToEvent(s, { type: 'DESERT_TILE', spaceIdx: 5, tileType: 'mirage' }, 'p1'));
  assert.deepStrictEqual(s.desertTiles[5], { playerId: 'p1', type: 'mirage' });

  // Moving to another valid space (S6 -> S7, idx 6) clears old space and places on new space
  s.currentPlayerIdx = 0;
  assert.strictEqual(rules.validateAction(s, { type: 'DESERT_TILE', spaceIdx: 6, tileType: 'oasis' }, 'p1').ok, true, 'moving own tile to a new space must be allowed');
  s = rules.apply(s, rules.actionToEvent(s, { type: 'DESERT_TILE', spaceIdx: 6, tileType: 'oasis' }, 'p1'));
  assert.strictEqual(s.desertTiles[5], undefined, 'old tile space must be cleared after move');
  assert.deepStrictEqual(s.desertTiles[6], { playerId: 'p1', type: 'oasis' });

  // Camel landing on Cheer gives owner +1 coin
  const coinsBefore = s.players[0].coins;
  s = rules.apply(s, {
    type: 'PYRAMID_SHAKEN',
    payload: { playerId: 'p2', dieType: 'red', camelId: 'red', steps: 3, isCrazy: false, dieColorHex: 0xdc2626 }
  });
  assert.strictEqual(s.players[0].coins, coinsBefore + 1, 'landing on Cheer tile must award owner +1 coin');

  // Strategic AI: 1 roll left, blue is locked into 1st place mid-race (already rolled, unreachable) -> MUST claim 5-coin easy money leg bet!
  const easy = startState().state;
  easy.stacks = Array.from({ length: 16 }, () => []);
  easy.stacks[6] = ['blue'];
  easy.stacks[2] = ['green', 'yellow', 'purple', 'red'];
  easy.stacks[14] = ['black'];
  easy.stacks[15] = ['white'];
  easy.pyramidDice = ['green', 'crazy'];
  easy.pyramidTicketsLeft = 1;
  easy.currentPlayerIdx = 2; // ai-2
  const aiPick = rules.aiAction(easy, mulberry32(99));
  assert.deepStrictEqual(aiPick, { type: 'LEG_BET', camelId: 'blue' }, 'AI must claim locked-in 5-coin easy money leg bet');

  // Strategic AI: late race breakaway with leg bets gone -> snipes overall WINNER card!
  const fin = startState().state;
  fin.stacks = Array.from({ length: 16 }, () => []);
  fin.stacks[14] = ['blue'];
  fin.stacks[5] = ['green', 'yellow', 'purple', 'red'];
  fin.stacks[13] = ['black'];
  fin.stacks[12] = ['white'];
  fin.legTiles = { blue: [], green: [2], yellow: [2], purple: [2], red: [2] };
  fin.pyramidDice = ['blue', 'green'];
  fin.pyramidTicketsLeft = 2;
  fin.currentPlayerIdx = 2;
  const finPick = rules.aiAction(fin, mulberry32(101));
  assert.deepStrictEqual(finPick, { type: 'RACE_BET', camelId: 'blue', betType: 'winner' }, 'AI must snipe high-EV overall winner card on a runaway leader');

  console.log('ok — Cheer/Boo tile move/flip/payout & strategic EV-driven AI');
}

console.log('ALL TESTS PASSED');
