    (() => {
      'use strict';

      /* ===================================================================
         UI HELPERS
         =================================================================== */
      const $ = (id) => document.getElementById(id);

      function esc(str) {
        return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
          '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
      }

      function showToast(message, type = 'info') {
        const container = $('toast-container');
        if (!container) return;
        const colors = {
          info: 'border-amber-400/40 text-amber-100',
          success: 'border-emerald-400/50 text-emerald-200',
          error: 'border-rose-400/50 text-rose-200'
        };
        const icons = { info: '✨', success: '✅', error: '⚠️' };
        const el = document.createElement('div');
        el.className = `desert-panel rounded-2xl px-4 py-2.5 text-xs font-semibold flex items-center gap-2 animate-slide-up border ${colors[type] || colors.info}`;
        el.innerHTML = `<span>${icons[type] || '✨'}</span><span>${esc(message)}</span>`;
        container.appendChild(el);
        setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s ease'; setTimeout(() => el.remove(), 260); }, 3000);
      }

      async function copyText(text, label = 'Copied') {
        try {
          await navigator.clipboard.writeText(text);
          showToast(`${label} to clipboard!`, 'success');
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); showToast(`${label} to clipboard!`, 'success'); }
          catch { showToast('Could not copy — select the text manually.', 'error'); }
          document.body.removeChild(ta);
        }
      }

      const CAMELS = [
        { id: 'blue', name: 'Blue', css: '#3b82f6', crazy: false },
        { id: 'green', name: 'Green', css: '#22c55e', crazy: false },
        { id: 'yellow', name: 'Yellow', css: '#facc15', crazy: false },
        { id: 'purple', name: 'Purple', css: '#a855f7', crazy: false },
        { id: 'red', name: 'Red', css: '#ef4444', crazy: false },
        { id: 'black', name: 'Black', css: '#374151', crazy: true },
        { id: 'white', name: 'White', css: '#e5e7eb', crazy: true }
      ];
      const RACING_IDS = ['blue', 'green', 'yellow', 'purple', 'red'];
      const camelOf = (id) => CAMELS.find((c) => c.id === id) || CAMELS[0];
      const SEAT_ICONS = ['🧭', '🦅', '🐍', '⚱️', '👑', '🏺', '🔥', '🌙'];
      const PLAYER_COLORS = ['#f59e0b', '#38bdf8', '#a78bfa', '#34d399', '#f472b6', '#fbbf24'];
      const CHARACTERS = [
        { name: 'Explorer', icon: '🧭' },
        { name: 'Falcon', icon: '🦅' },
        { name: 'Cobra', icon: '🐍' },
        { name: 'Scribe', icon: '⚱️' },
        { name: 'Pharaoh', icon: '👑' }
      ];
      const characterOf = (seat) => CHARACTERS[seat % CHARACTERS.length];
      const playerColor = (idx) => PLAYER_COLORS[idx % PLAYER_COLORS.length];

/*__SOUNDFX__*/

/*__SCENE3D__*/

      /* ===================================================================
         NETWORK CLIENT
         =================================================================== */
      const State = {
        view: null,
        token: null,
        busy: false,
        polling: false,
        admin: false,
        lastLegCount: 0,
        lastLeg: null,
        lastHistory: 0,
        sceneReady: false,
        finishedShown: false,
        inviteToken: new URLSearchParams(location.search).get('t') || '',
        createSeats: 4,
        createRobots: 1,
        lastMoveId: 0,
        cardCounts: null,
        replay: null
      };

      async function api(path, { method = 'GET', body } = {}) {
        const res = await fetch(path, {
          method,
          credentials: 'same-origin',
          headers: body ? { 'Content-Type': 'application/json' } : {},
          body: body ? JSON.stringify(body) : undefined
        });
        let data = {};
        try { data = await res.json(); } catch { /* empty */ }
        if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
        return data;
      }

      function setConn(text, ok = true) {
        const el = $('conn-status');
        if (el) el.textContent = text;
        const dot = $('conn-dot');
        if (dot) dot.className = `w-2 h-2 rounded-full ${ok ? 'bg-emerald-400' : 'bg-amber-400'} animate-pulse`;
      }

      function shareToken() {
        return (State.view && State.view.shareToken) || State.inviteToken || '';
      }

      function inviteLink() {
        const token = shareToken();
        return `${location.origin}${location.pathname}${token ? `?t=${encodeURIComponent(token)}` : ''}`;
      }

      function myPlayer(st) {
        if (!State.view || !State.view.you) return null;
        const sid = State.view.you.sid;
        const cur = st.players[st.currentPlayerIdx];
        if (cur && cur.sid === sid) return cur;
        return st.players.find((p) => p.sid === sid) || null;
      }

      function isMyTurn(st) {
        if (!State.view || st.phase !== 'playing' || st.gameOver) return false;
        const cur = st.players[st.currentPlayerIdx];
        return !!(cur && State.view.you.sid && cur.sid === State.view.you.sid);
      }

      /* ---------------- boot / join ---------------- */

      async function boot() {
        Scene3D.init();
        animate(0);
        bindUI();
        $('player-name-input').value = localStorage.getItem('camelup_v2_name') || 'Explorer';
        try {
          const view = await api('api/state');
          const seated = view.you && (view.you.seats || []).length > 0;
          if (!seated) {
            // A stale cookie (or a table that was recreated) has no character:
            // ask for one instead of dropping into somebody else's lobby.
            if (view.you && view.you.spectating && view.phase !== 'lobby') { enterTable(view); return; }
            await showJoin();
            return;
          }
          enterTable(view);
          return;
        } catch (err) {
          if (err.status !== 401) console.warn('state probe failed', err.message);
        }
        showJoin();
      }

      async function showJoin() {
        $('token-gate-overlay').classList.remove('hidden');
        $('gate-lobby-view').classList.add('hidden');
        $('gate-join-view').classList.remove('hidden');
        $('game-hud').classList.add('hidden');
        $('game-hud').classList.remove('flex');
        Scene3D.orbit.autoRotate = true;
        State.polling = false;

        let house = { exists: false };
        try { house = await api('api/house'); } catch { /* server down */ }
        if (!house.exists) {
          $('gate-subtitle').textContent = 'Waiting for the host';
          $('no-game-box').classList.remove('hidden');
          $('invite-banner').classList.add('hidden');
          $('seat-grid').innerHTML = '';
          $('seat-availability').textContent = '';
          $('join-btn').disabled = true;
          $('join-error').classList.add('hidden');
          setConn('No game yet', false);
          return;
        }
        $('no-game-box').classList.add('hidden');
        if (!State.inviteToken) {
          $('gate-subtitle').textContent = 'Invitation required';
          $('invite-banner').classList.add('hidden');
          $('seat-grid').innerHTML = '';
          $('seat-availability').textContent = '';
          $('join-btn').disabled = true;
          $('join-btn').classList.add('hidden');
          const gridLabel = $('seat-grid-label');
          if (gridLabel) gridLabel.classList.add('hidden');
          const watchBtn = $('watch-btn');
          if (watchBtn) watchBtn.classList.add('hidden');
          $('join-error').textContent = 'This table is private. Open the invitation link the host shared (it contains ?t=CML-…).';
          $('join-error').classList.remove('hidden');
          setConn('Invitation required', false);
          return;
        }
        $('join-btn').classList.remove('hidden');
        const gridLabel = $('seat-grid-label');
        if (gridLabel) gridLabel.classList.remove('hidden');
        renderJoin(house);
      }

      function renderJoin(house) {
        const rows = [...house.seats].sort((a, b) => a.seat - b.seat);
        const free = rows.filter((row) => row.kind === 'human' && !row.name);

        $('gate-subtitle').textContent = house.phase === 'lobby'
          ? 'Choose your character'
          : (house.phase === 'playing' ? 'Race in progress' : 'Race finished');
        $('invite-banner').classList.remove('hidden');
        // seatCount counts every seat (humans + robots); aiCount is the robots.
        $('invite-label').textContent = `${rows.length} characters · ${house.aiCount} robot${house.aiCount === 1 ? '' : 's'}`;

        const grid = $('seat-grid');
        grid.innerHTML = '';
        rows.forEach((row) => {
          const character = characterOf(row.seat);
          const colour = playerColor(row.seat);
          const btn = document.createElement('button');
          btn.type = 'button';
          const base = 'seat-btn w-full px-3 py-2.5 rounded-xl text-left border transition';
          if (row.kind === 'ai') {
            btn.className = `${base} bg-black/25 border-white/5 opacity-60`;
            btn.disabled = true;
            btn.innerHTML = `<div class="flex items-center justify-between text-[10px] uppercase tracking-wider" style="color:${colour}">
                <span>${character.icon} ${character.name}</span><span>🤖</span></div>
              <div class="text-xs font-semibold text-amber-100/60">Robot</div>`;
          } else if (row.name) {
            btn.className = `${base} bg-black/30 border-amber-500/10`;
            btn.disabled = true;
            btn.innerHTML = `<div class="flex items-center justify-between text-[10px] uppercase tracking-wider" style="color:${colour}">
                <span>${character.icon} ${character.name}</span><span>taken</span></div>
              <div class="text-xs font-semibold text-amber-100/60 truncate">${esc(row.name)}</div>`;
          } else {
            btn.className = `${base} bg-amber-500/10 hover:bg-amber-500/25 border-amber-400/30`;
            btn.innerHTML = `<div class="text-[10px] uppercase tracking-wider" style="color:${colour}">${character.icon} ${character.name}</div>
              <div class="text-sm font-bold text-amber-100">Choose</div>`;
            btn.dataset.seat = String(row.seat);
            btn.addEventListener('click', () => {
              grid.querySelectorAll('.seat-btn').forEach((b) => b.classList.remove('mine'));
              btn.classList.add('mine');
              State.chosenSeat = row.seat;
            });
          }
          grid.appendChild(btn);
        });
        State.chosenSeat = undefined;
        $('seat-availability').textContent = free.length
          ? `${free.length} character${free.length === 1 ? '' : 's'} left`
          : 'No characters left';

        const joinable = house.phase === 'lobby';
        $('join-btn').disabled = !joinable || free.length === 0;
        const watch = $('watch-btn');
        if (watch) {
          const canWatch = house.phase !== 'lobby';
          watch.classList.toggle('hidden', !canWatch);
          watch.disabled = false;
          watch.onclick = async () => {
            try {
              const view = await api('api/join', { method: 'POST', body: { name: 'Spectator', spectate: true, token: shareToken() } });
              startHeartbeat();
              enterTable(view);
            } catch (err) {
              $('join-error').textContent = err.message;
              $('join-error').classList.remove('hidden');
            }
          };
        }
        if (house.phase === 'playing') {
          $('join-error').textContent = 'The race is running — you can watch, or take a character next round.';
          $('join-error').classList.remove('hidden');
        } else if (house.phase === 'finished') {
          $('join-error').textContent = 'This race finished — the host can open a new round.';
          $('join-error').classList.remove('hidden');
        } else if (free.length === 0) {
          $('join-error').textContent = 'Every character is taken — ask the host for a bigger table.';
          $('join-error').classList.remove('hidden');
        } else {
          $('join-error').classList.add('hidden');
        }
        setConn('Ready', true);
      }

      async function joinTable() {
        const name = $('player-name-input').value.trim() || 'Explorer';
        localStorage.setItem('camelup_v2_name', name);
        $('join-btn').disabled = true;
        try {
          const view = await api('api/join', { method: 'POST', body: { name, seat: State.chosenSeat, token: shareToken() } });
          startHeartbeat();
          enterTable(view);
        } catch (err) {
          $('join-error').textContent = err.message;
          $('join-error').classList.remove('hidden');
          $('join-btn').disabled = false;
        }
      }

      function startHeartbeat() {
        if (State.heartbeat) return;
        State.heartbeat = setInterval(() => {
          if (!State.view) return;
          api('api/heartbeat', { method: 'POST' }).catch(() => {});
        }, 5000);
      }

      function enterTable(view) {
        render(view);
        connect();
      }

      /* ---------------- live updates ---------------- */

      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      function connect() {
        if (State.polling) return;
        State.polling = true;
        pollLoop();
      }

      /* Long poll: the request is held open until the table's seq changes (the
       * server ticks the bots meanwhile) or 25 s pass. Nothing is pushed from a
       * socket, so a plain HTTP request per update is all the client needs. */
      async function pollLoop() {
        if (!State.polling) return;
        try {
          const since = State.view ? State.view.seq : 0;
          const view = await api(`api/poll?since=${since}`);
          if (view && view.seq >= since) render(view);
          setConn('Live', true);
        } catch (err) {
          if (err.status === 401) {
            State.polling = false;
            setConn('Session lost', false);
            showToast(err.message, 'error');
            showJoin();
            return;
          }
          setConn('Reconnecting…', false);
          await sleep(1200);
        }
        setTimeout(pollLoop, 40);
      }

      async function refresh() {
        try { render(await api('api/state')); } catch (err) { setConn('Disconnected', false); }
      }

      async function act(action) {
        if (State.busy) return;
        State.busy = true;
        updateActionButtons();
        try {
          const view = await api('api/action', {
            method: 'POST',
            body: { action, expectedSeq: State.view.seq }
          });
          render(view);
        } catch (err) {
          showToast(err.message, 'error');
          if (err.status === 409) await refresh();
        } finally {
          State.busy = false;
          updateActionButtons();
        }
      }

      /* ---------------- render ---------------- */

      function render(view) {
        State.view = view;
        if (State.replay && State.replay.active) return;
        const st = view.state;
        if (st.phase === 'lobby') {
          showLobby(view);
          return;
        }
        $('token-gate-overlay').classList.add('hidden');
        const hud = $('game-hud');
        hud.classList.remove('hidden');
        hud.classList.add('flex');
        Scene3D.orbit.autoRotate = false;

        if (!State.sceneReady) {
          // Entering a game mid-flight: do not replay old leg summaries.
          State.lastLegCount = st.legResults.length;
          State.lastHistory = (st.rolledDiceHistory || []).length;
          State.lastLeg = st.leg;
        }
        syncScene(st);
        renderHud(st, view);
        updateActionButtons();
        maybeSummary(st);
      }

      function showLobby(view) {
        const st = view.state;
        State.finishedShown = false;
        State.sceneReady = false;
        State.lastLegCount = 0;
        State.lastHistory = 0;
        State.lastLeg = null;
        hideSummary();
        $('game-hud').classList.add('hidden');
        $('game-hud').classList.remove('flex');
        $('token-gate-overlay').classList.remove('hidden');
        $('gate-join-view').classList.add('hidden');
        $('gate-lobby-view').classList.remove('hidden');
        Scene3D.orbit.autoRotate = true;
        Scene3D.syncCamels(st.stacks, true);
        Scene3D.syncDesertTiles({});
        Scene3D.syncRolledDice([]);
        $('gate-subtitle').textContent = st.phase === 'lobby' ? 'Table open — share this page' : 'Race in progress';
        setConn('Lobby', true);

        const isHost = view.you.isHost;
        const maxSeats = (view.invite && view.invite.maxSeats) || 5;
        const list = $('lobby-seats');
        list.innerHTML = '';
        const hostSession = st.hostSid || st.hostPid;
        const hostSeats = st.seats.filter((row) => row.sid === hostSession).map((row) => row.seat);

        st.seats.slice().sort((a, b) => a.seat - b.seat).forEach((row) => {
          const el = document.createElement('div');
          const mine = row.sid && row.sid === view.you.sid;
          if (row.kind === 'ai') {
            el.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-sky-500/10 border border-sky-400/20';
            el.innerHTML = `<span class="text-sm text-sky-200/85">🤖 ${esc(row.name || 'Robot')}</span>
              <span class="text-[10px] uppercase tracking-wider text-sky-300/60">robot</span>`;
          } else if (row.sid) {
            el.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/25';
            const isHostSeat = row.sid === hostSession && row.seat === Math.min(...hostSeats);
            el.innerHTML = `<span class="text-sm font-semibold text-amber-100">${SEAT_ICONS[row.seat % 8]} ${esc(row.name)}</span>
              <span class="text-[10px] uppercase tracking-wider ${mine ? 'text-emerald-300' : 'text-amber-300/70'}">${isHostSeat ? 'Host' : (mine ? 'You' : 'Remote')}</span>`;
          } else {
            el.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-black/25 border border-dashed border-amber-500/25';
            el.innerHTML = `<span class="text-sm text-amber-200/60">${SEAT_ICONS[row.seat % 8]} Open seat — share the link</span>
              <span class="text-[10px] text-amber-300/50">waiting</span>`;
          }
          if (isHost && row.sid && row.sid !== view.you.sid) {
            const rv = document.createElement('button');
            rv.type = 'button';
            rv.className = 'ml-2 px-2 py-0.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 text-[11px]';
            rv.textContent = 'revoke';
            rv.title = 'Revoke this player\'s access token';
            rv.addEventListener('click', () => lobbyRevoke(row.seat));
            el.appendChild(rv);
          }
          if (isHost && !row.sid) {
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'ml-2 px-2 py-0.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 text-[11px]';
            rm.textContent = '×';
            rm.title = 'Remove this seat';
            rm.addEventListener('click', () => lobbyRemove(row.seat));
            el.appendChild(rm);
          }
          list.appendChild(el);
        });

        const humans = st.seats.filter((row) => row.kind === 'human').length;
        $('lobby-status').textContent = `${st.seats.length}/${maxSeats} seats · ${humans} human · ${st.aiCount} robot${st.aiCount === 1 ? '' : 's'}`;
        $('lobby-invite-link').value = inviteLink();
        const rotate = $('rotate-invite-btn');
        if (rotate) rotate.classList.toggle('hidden', !view.you.isHost);

        const controls = $('host-controls');
        controls.classList.toggle('hidden', !isHost);
        $('lobby-waiting').classList.toggle('hidden', isHost);
        if (isHost) {
          const full = st.seats.length >= maxSeats;
          $('add-human-seat').disabled = full;
          $('add-robot-seat').disabled = full;
          const timerSel = $('lobby-timer');
          if (timerSel) {
            const seconds = String(st.turnTimeoutSec == null ? 30 : st.turnTimeoutSec);
            if ([...timerSel.options].some((o) => o.value === seconds)) timerSel.value = seconds;
          }
          $('start-game-btn').disabled = st.seats.length < 2;
          $('host-hint').textContent = st.seats.length < 2
            ? 'Add at least two seats (players or robots) to start.'
            : `${st.seats.length} seats ready. Send the link so your friends can pick the open ones.`;
        }
      }

      async function lobbyAdd(kind) {
        try { render(await api('api/lobby/seat', { method: 'POST', body: { kind } })); }
        catch (err) { showToast(err.message, 'error'); }
      }

      async function lobbyRevoke(seat) {
        try {
          render(await api('api/lobby/revoke', { method: 'POST', body: { seat } }));
          showToast('Access revoked — that browser cannot rejoin this table.', 'info');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      async function lobbyRemove(seat) {
        try { render(await api('api/lobby/remove', { method: 'POST', body: { seat } })); }
        catch (err) { showToast(err.message, 'error'); }
      }

      function syncScene(st) {
        if (State.replay && State.replay.active) return;
        const first = !State.sceneReady;
        Scene3D.syncCamels(st.stacks, first);
        Scene3D.syncTickets(st.pyramidTicketsLeft === undefined ? 5 : st.pyramidTicketsLeft);
        Scene3D.syncDesertTiles(st.desertTiles);
        if (!first && st.lastMove && st.lastMove.id > State.lastMoveId) {
          Scene3D.playPath(st.lastMove.camelId, st.lastMove.path || []);
        }
        if (st.lastMove) State.lastMoveId = st.lastMove.id;
        if (first) State.lastMoveId = st.lastMove ? st.lastMove.id : 0;
        const hist = st.rolledDiceHistory || [];
        Scene3D.syncRolledDice(hist);
        if (!first && hist.length > State.lastHistory && st.leg === State.lastLeg) {
          SoundFX.playDice();
        }
        State.lastHistory = hist.length;
        State.lastLeg = st.leg;
        State.sceneReady = true;
      }

      function renderHud(st, view) {
        $('hud-leg-num').textContent = st.leg;
        $('hud-dice-left').textContent = st.pyramidTicketsLeft === undefined ? 5 : st.pyramidTicketsLeft;

        const pills = $('hud-dice-pills');
        pills.innerHTML = '';
        [...RACING_IDS, 'crazy'].forEach((id) => {
          const inPyramid = st.pyramidDice.includes(id);
          const dot = document.createElement('span');
          dot.className = `w-3 h-3 rounded-sm border border-white/40 transition-opacity ${inPyramid ? 'opacity-100' : 'opacity-20'}`;
          dot.style.backgroundColor = id === 'crazy' ? '#9ca3af' : camelOf(id).css;
          dot.title = id === 'crazy' ? 'Crazy camel die' : `${camelOf(id).name} die`;
          pills.appendChild(dot);
        });

        const rail = $('hud-player-rail');
        if (rail) {
          rail.innerHTML = '';
          const presence = (view.players || []);
          st.players.forEach((p, idx) => {
            const colour = playerColor(idx);
            const live = presence.find((x) => x.id === p.id);
            const connected = p.isAI ? true : (live ? live.connected !== false : true);
            const bets = (p.legBets || []).map((b) => `<span class="px-1 rounded" style="background:${camelOf(b.camelId).css}33;color:${camelOf(b.camelId).css}">${camelOf(b.camelId).name[0]}${b.value}</span>`).join('');
            const row = document.createElement('div');
            row.id = `rail-${idx}`;
            row.className = `rounded-xl px-2 py-1.5 bg-black/30 border-l-2 ${idx === st.currentPlayerIdx && st.phase === 'playing' ? 'border-amber-300' : 'border-transparent'}`;
            row.style.borderLeftColor = colour;
            row.innerHTML = `<div class="flex items-center justify-between gap-1">
                <span class="flex items-center gap-1 min-w-0">
                  <span class="w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-rose-400'}"></span>
                  <span class="text-[11px] font-semibold truncate" style="color:${colour}">${characterOf(p.seat || idx).icon} ${esc(p.name)}${p.isAI ? ' 🤖' : ''}</span>
                </span>
                <span class="text-[11px] font-mono text-amber-200">${p.coins}💰</span>
              </div>
              <div class="flex items-center justify-between text-[10px] text-amber-200/70 mt-0.5">
                <span>🎟 ${p.pyramidTickets || 0}</span>
                <span>🃏 ${p.raceCardsLeft === undefined ? 5 : p.raceCardsLeft}</span>
              </div>
              <div class="flex flex-wrap gap-1 mt-1 text-[9px] font-mono">${bets}</div>`;
            rail.appendChild(row);
          });
        }

        const strip = $('hud-players-strip');
        strip.innerHTML = '';
        st.players.forEach((p, idx) => {
          const isCurr = idx === st.currentPlayerIdx && st.phase === 'playing';
          const isMe = p.sid === view.you.sid;
          const card = document.createElement('div');
          card.className = `px-2.5 py-1 rounded-xl text-xs flex items-center gap-2 whitespace-nowrap border transition ${
            isCurr ? 'bg-amber-500/25 border-amber-400 text-amber-100 active-turn-glow'
                   : 'bg-black/30 border-amber-500/15 text-amber-200/75'
          }`;
          const presence = (view.players || []).find((x) => x.id === p.id);
          const connected = p.isAI ? true : (presence ? presence.connected !== false : true);
          card.innerHTML = `<span class="w-2 h-2 rounded-full" style="background:${playerColor(idx)}"></span>
            <span class="font-semibold">${characterOf(p.seat || idx).icon} ${esc(p.name)}${p.isAI ? ' 🤖' : ''}${isMe ? ' •' : ''}</span>
            <span class="w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-rose-400'}"></span>
            <span class="px-1.5 py-0.5 rounded-md bg-black/40 font-mono text-amber-300">${p.coins}💰</span>
            <span class="text-[10px] text-amber-200/60">🎟${p.pyramidTickets || 0}</span>`;
          strip.appendChild(card);
        });

        const stand = $('hud-standings');
        stand.innerHTML = '';
        standings(st).forEach((s, i) => {
          const def = camelOf(s.id);
          const row = document.createElement('div');
          row.className = 'flex items-center justify-between bg-black/25 px-2 py-1 rounded-lg';
          row.innerHTML = `<div class="flex items-center gap-1.5">
              <span class="text-[10px] text-amber-300/70 font-mono">#${i + 1}</span>
              <span class="w-2.5 h-2.5 rounded-full" style="background:${def.css}"></span>
              <span class="font-medium">${def.name}</span>
            </div>
            <span class="font-mono text-[11px] text-amber-200/80">S${s.space}</span>`;
          stand.appendChild(row);
        });

        const log = $('hud-log');
        log.innerHTML = (st.logs || []).slice(0, 30)
          .map((m) => `<div class="py-1 border-b border-amber-500/10 last:border-0">${esc(m)}</div>`)
          .join('');

        const timerEl = $('turn-timer');
        if (timerEl) {
          if (st.phase === 'playing' && view.turnDeadline) {
            const left = Math.max(0, Math.ceil((view.turnDeadline - Date.now()) / 1000));
            timerEl.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
          } else {
            timerEl.textContent = '';
          }
        }

        const cur = st.players[st.currentPlayerIdx];
        const banner = $('turn-banner-text');
        const dot = $('turn-indicator-dot');
        if (view.you && view.you.spectating) {
          banner.textContent = `👁️ Spectating — ${cur ? `${cur.name} is choosing…` : 'waiting'}`;
          dot.className = 'w-2 h-2 rounded-full bg-sky-400';
        } else if (st.phase === 'finished') {
          banner.textContent = 'Race over — final standings';
          dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
        } else if (cur) {
          const mine = cur.sid === view.you.sid;
          const mySeats = (view.you.seats || []).length;
          banner.textContent = mine
            ? (mySeats > 1 ? `Your turn — ${cur.name} (this screen)` : 'Your turn — choose an action')
            : `${cur.name}${cur.isAI ? ' 🤖' : ''} is choosing…`;
          dot.className = `w-2 h-2 rounded-full ${mine ? 'bg-amber-400' : 'bg-amber-400/40'}`;
        }

        detectCards(st);
      }

      /* A betting card physically travels from the table to the player's area. */
      function flyCard(idx, label, colour) {
        const rail = document.getElementById(`rail-${idx}`);
        const target = rail ? rail.getBoundingClientRect()
          : { left: window.innerWidth / 2 - 60, top: 90, width: 120, height: 36 };
        const el = document.createElement('div');
        el.textContent = label;
        el.style.cssText = `position:fixed;z-index:90;left:50%;top:52%;transform:translate(-50%,-50%);` +
          `padding:6px 10px;border-radius:10px;font-size:11px;font-weight:800;color:#1c130a;background:${colour};` +
          `box-shadow:0 10px 26px rgba(0,0,0,.55);pointer-events:none;transition:all .55s cubic-bezier(.2,.7,.3,1)`;
        document.body.appendChild(el);
        requestAnimationFrame(() => {
          el.style.left = `${target.left + target.width / 2}px`;
          el.style.top = `${target.top + target.height / 2}px`;
          el.style.transform = 'translate(-50%,-50%) scale(.3)';
          el.style.opacity = '0.1';
        });
        setTimeout(() => el.remove(), 720);
      }

      function detectCards(st) {
        if (!State.cardCounts) {
          State.cardCounts = {};
          st.players.forEach((p) => { State.cardCounts[p.id] = { bets: (p.legBets || []).length, cards: p.raceCardsLeft }; });
          return;
        }
        st.players.forEach((p, idx) => {
          const prev = State.cardCounts[p.id] || { bets: 0, cards: 5 };
          if ((p.legBets || []).length > prev.bets) {
            const bet = p.legBets[p.legBets.length - 1];
            flyCard(idx, `${camelOf(bet.camelId).name} ${bet.value}💰`, camelOf(bet.camelId).css);
          }
          if ((p.raceCardsLeft === undefined ? 5 : p.raceCardsLeft) < (prev.cards === undefined ? 5 : prev.cards)) {
            flyCard(idx, '🏆 finish card', '#fbbf24');
          }
          State.cards = null;
          State.cardCounts[p.id] = { bets: (p.legBets || []).length, cards: p.raceCardsLeft };
        });
      }

      function standings(st) {
        const order = [];
        for (let s = 15; s >= 0; s--) {
          const stack = st.stacks[s] || [];
          for (let h = stack.length - 1; h >= 0; h--) {
            if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: s + 1 });
          }
        }
        return order;
      }

      function updateActionButtons() {
        const st = State.view && State.view.state;
        const can = !!(st && isMyTurn(st) && !State.busy);
        ['act-roll', 'act-leg-bet', 'act-desert-tile', 'act-race-bet'].forEach((id) => {
          const el = $(id);
          if (el) el.disabled = !can;
        });
      }

      /* ---------------- action modals ---------------- */

      function openActionModal(title, renderFn) {
        const modal = $('action-modal');
        $('action-modal-title').textContent = title;
        const body = $('action-modal-body');
        body.innerHTML = '';
        renderFn(body, closeActionModal);
        modal.classList.remove('hidden');
        modal.classList.add('flex');
      }

      function closeActionModal() {
        const modal = $('action-modal');
        modal.classList.add('hidden');
        modal.classList.remove('flex');
      }

      function validDesertSpaces(st, pid) {
        const out = [];
        for (let s = 1; s < 16; s++) {
          if ((st.stacks[s] || []).length) continue;
          const conflict = [s - 1, s, s + 1].some((idx) => {
            if (idx < 0 || idx > 15) return false;
            const t = st.desertTiles[idx];
            return t && t.playerId !== pid;
          });
          if (!conflict) out.push(s);
        }
        return out;
      }

      function openLegBetModal() {
        const st = State.view.state;
        openActionModal('🎟️ Take a leg ticket', (body, close) => {
          const grid = document.createElement('div');
          grid.className = 'grid grid-cols-1 gap-2';
          RACING_IDS.forEach((id) => {
            const def = camelOf(id);
            const pile = st.legTiles[id] || [];
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.disabled = pile.length === 0;
            btn.className = 'game-btn w-full px-4 py-3 rounded-xl flex items-center justify-between text-sm font-bold text-white border border-white/20';
            btn.style.background = `linear-gradient(135deg, ${def.css}, #1c1917)`;
            btn.innerHTML = `<span>🐪 ${def.name}</span>
              <span class="font-mono bg-black/35 px-2.5 py-1 rounded-lg">${pile.length ? `Top: ${pile[0]}💰 · ${pile.length} left` : 'Empty'}</span>`;
            btn.addEventListener('click', () => { close(); act({ type: 'LEG_BET', camelId: id }); });
            grid.appendChild(btn);
          });
          body.appendChild(grid);
        });
      }

      function openDesertModal() {
        const st = State.view.state;
        const me = myPlayer(st);
        const valid = validDesertSpaces(st, me ? me.id : '');
        openActionModal('🌴 Place your oasis / mirage', (body, close) => {
          if (!valid.length) {
            body.innerHTML = '<p class="text-xs text-rose-300">No valid space right now.</p>';
            return;
          }
          let tileType = 'oasis';
          const toggle = document.createElement('div');
          toggle.className = 'grid grid-cols-2 gap-2';
          toggle.innerHTML = `<button id="dt-oasis" type="button" class="py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white border-2 border-emerald-300">🌴 Oasis (+1)</button>
            <button id="dt-mirage" type="button" class="py-2 rounded-xl text-xs font-bold bg-stone-800 text-rose-200 border border-rose-400/30">🔥 Mirage (−1)</button>`;
          body.appendChild(toggle);
          const bOasis = toggle.querySelector('#dt-oasis');
          const bMirage = toggle.querySelector('#dt-mirage');
          bOasis.onclick = () => {
            tileType = 'oasis';
            bOasis.className = 'py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white border-2 border-emerald-300';
            bMirage.className = 'py-2 rounded-xl text-xs font-bold bg-stone-800 text-rose-200 border border-rose-400/30';
          };
          bMirage.onclick = () => {
            tileType = 'mirage';
            bMirage.className = 'py-2 rounded-xl text-xs font-bold bg-rose-600 text-white border-2 border-rose-300';
            bOasis.className = 'py-2 rounded-xl text-xs font-bold bg-stone-800 text-emerald-200 border border-emerald-400/30';
          };

          const lbl = document.createElement('div');
          lbl.className = 'text-[11px] text-amber-200/75 pt-1';
          lbl.textContent = 'Pick an empty space (not adjacent to another tile):';
          body.appendChild(lbl);

          const grid = document.createElement('div');
          grid.className = 'grid grid-cols-4 gap-2';
          valid.forEach((s) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/35 text-amber-100 font-mono text-xs font-bold border border-amber-400/30';
            b.textContent = `S${s + 1}`;
            b.onclick = () => { close(); act({ type: 'DESERT_TILE', spaceIdx: s, tileType }); };
            grid.appendChild(b);
          });
          body.appendChild(grid);
        });
      }

      function openRaceBetModal() {
        const st = State.view.state;
        const me = myPlayer(st);
        if (!me) return;
        openActionModal('🏆 Secret overall bet', (body, close) => {
          if (!(me.raceCardsLeft > 0)) {
            body.innerHTML = '<p class="text-xs text-rose-300">You have used all five of your cards.</p>';
            return;
          }
          let kind = 'winner';
          const toggle = document.createElement('div');
          toggle.className = 'grid grid-cols-2 gap-2';
          toggle.innerHTML = `<button id="rb-win" type="button" class="py-2 rounded-xl text-xs font-bold bg-amber-500 text-stone-950 border-2 border-amber-200">🥇 Race winner</button>
            <button id="rb-lose" type="button" class="py-2 rounded-xl text-xs font-bold bg-stone-800 text-purple-200 border border-purple-400/30">🐢 Race loser</button>`;
          body.appendChild(toggle);
          const bWin = toggle.querySelector('#rb-win');
          const bLose = toggle.querySelector('#rb-lose');
          bWin.onclick = () => {
            kind = 'winner';
            bWin.className = 'py-2 rounded-xl text-xs font-bold bg-amber-500 text-stone-950 border-2 border-amber-200';
            bLose.className = 'py-2 rounded-xl text-xs font-bold bg-stone-800 text-purple-200 border border-purple-400/30';
          };
          bLose.onclick = () => {
            kind = 'loser';
            bLose.className = 'py-2 rounded-xl text-xs font-bold bg-purple-600 text-white border-2 border-purple-300';
            bWin.className = 'py-2 rounded-xl text-xs font-bold bg-stone-800 text-amber-200 border border-amber-400/30';
          };

          const hint = document.createElement('p');
          hint.className = 'text-[11px] text-amber-200/60';
          hint.textContent = `${me.raceCardsLeft} of 5 finish cards left — you may put more than one on the same camel.`;
          body.appendChild(hint);

          const list = document.createElement('div');
          list.className = 'grid grid-cols-1 gap-2 pt-1';
          RACING_IDS.forEach((id) => {
            const def = camelOf(id);
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'game-btn w-full px-4 py-2.5 rounded-xl text-sm font-bold text-white flex items-center justify-between';
            b.style.background = `linear-gradient(135deg, ${def.css}, #1c1917)`;
            b.innerHTML = `<span>🐪 ${def.name}</span><span class="text-xs opacity-80">Place card</span>`;
            b.onclick = () => { close(); act({ type: 'RACE_BET', camelId: id, betType: kind }); };
            list.appendChild(b);
          });
          body.appendChild(list);
        });
      }

      /* ---------------- summaries ---------------- */

      function hideSummary() {
        const modal = $('summary-modal');
        modal.classList.add('hidden');
        modal.classList.remove('flex');
      }

      function showSummary(icon, title, subtitle, lines, buttonText, onContinue) {
        $('summary-icon').textContent = icon;
        $('summary-title').textContent = title;
        $('summary-subtitle').textContent = subtitle;
        $('summary-details').innerHTML = lines.map((l) => `<div>${esc(l)}</div>`).join('');
        const btn = $('summary-continue-btn');
        btn.textContent = buttonText;
        btn.disabled = false;
        btn.onclick = () => { hideSummary(); if (onContinue) onContinue(); };
        const modal = $('summary-modal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
      }

      function maybeSummary(st) {
        if (st.phase === 'finished') {
          if (State.finishedShown) return;
          State.finishedShown = true;
          const rows = (st.finalStandings || []).map((p, i) => `#${p.rank || i + 1} ${p.name}${p.isAI ? ' 🤖' : ''} — ${p.coins}💰`);
          const lines = [...(st.lastOutcomeLines || []), '—', ...rows];
          const isHost = State.view.you.isHost;
          const winners = (st.finalStandings || []).filter((p) => (p.rank || 1) === 1).map((p) => p.name);
          const title = winners.length > 1 ? `${winners.join(' & ')} share the cup!` : `${winners[0] || 'Winner'} wins the cup!`;
          showSummary('🏆', title,
            'Final standings', lines,
            isHost ? 'Open the table for a new round' : 'Waiting for the host…',
            isHost ? async () => {
              try { State.finishedShown = false; render(await api('api/reset', { method: 'POST', body: {} })); }
              catch (err) { showToast(err.message, 'error'); }
            } : null);
          return;
        }

        if (st.legResults.length > State.lastLegCount) {
          State.lastLegCount = st.legResults.length;
          const r = st.legResults[st.legResults.length - 1];
          showSummary('🏜️', `Leg ${r.leg} complete`, 'Settled by the server', r.lines, 'Continue', null);
          const title = `Leg ${r.leg} complete`;
          setTimeout(() => {
            const modal = $('summary-modal');
            if (modal && !modal.classList.contains('hidden') && $('summary-title').textContent === title) hideSummary();
          }, 8000);
        }
      }

      /* ---------------- history scrubber (admin) ---------------- */

      async function loadReplay(seq) {
        if (!State.view) return;
        try {
          const d = await api(`api/admin/replay?seq=${encodeURIComponent(seq)}`);
          State.replay.seq = d.seq;
          State.replay.last = d.lastSeq;
          $('replay-counter').textContent = `${d.seq} / ${d.lastSeq}`;
          $('replay-slider').max = String(d.lastSeq);
          $('replay-slider').value = String(d.seq);
          $('replay-meta').textContent = `leg ${d.state.leg} · move ${d.seq} / ${d.lastSeq}`;
          $('replay-event-type').textContent = d.event ? d.event.type : 'GAME_STARTED';
          $('replay-event-payload').textContent = d.event ? JSON.stringify(d.event.payload, null, 2) : '';
          $('replay-standings').innerHTML = (d.state.players || []).map((p, i) => {
            return `<div class="flex justify-between"><span style="color:${playerColor(i)}">${esc(p.name)}</span>` +
              `<span class="font-mono">${p.coins}💰 · 🎟${p.pyramidTickets || 0} · 🃏${p.raceCardsLeft === undefined ? 5 : p.raceCardsLeft}</span></div>`;
          }).join('');
          Scene3D.syncCamels(d.state.stacks, true);
          Scene3D.syncTickets(d.state.pyramidTicketsLeft === undefined ? 5 : d.state.pyramidTicketsLeft);
          Scene3D.syncDesertTiles(d.state.desertTiles || {});
          Scene3D.syncRolledDice(d.state.rolledDiceHistory || []);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      async function openReplay() {
        if (!State.view) return;
        State.replay = { active: true, seq: State.view.seq, last: State.view.seq };
        $('replay-modal').classList.remove('hidden');
        $('replay-modal').classList.add('flex');
        await loadReplay(State.view.seq);
      }

      function closeReplay() {
        $('replay-modal').classList.add('hidden');
        $('replay-modal').classList.remove('flex');
        State.replay = null;
        State.sceneReady = false;          // force a full resync of the live board
        if (State.view) { syncScene(State.view.state); renderHud(State.view.state, State.view); }
      }

      /* ---------------- admin ---------------- */

      const adminViews = ['admin-setup-view', 'admin-pin-view', 'admin-dashboard-view'];

      function showAdminView(id) {
        adminViews.forEach((v) => {
          const el = $(v);
          if (!el) return;
          const on = v === id;
          el.classList.toggle('hidden', !on);
          if (v !== 'admin-dashboard-view') el.classList.toggle('flex', on);
        });
      }

      async function openAdmin() {
        const modal = $('admin-modal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        $('admin-pin-error').classList.add('hidden');
        $('admin-setup-error').classList.add('hidden');
        await refreshAdmin();
      }

      function closeAdmin() {
        const modal = $('admin-modal');
        modal.classList.add('hidden');
        modal.classList.remove('flex');
      }

      async function refreshAdmin() {
        try {
          const status = await api('api/admin/status');
          State.admin = !!status.loggedIn;
          if (!status.configured) { showAdminView('admin-setup-view'); return; }
          if (!status.loggedIn) { showAdminView('admin-pin-view'); return; }
          showAdminView('admin-dashboard-view');
          await loadAdminGame();
        } catch (err) {
          showToast(err.message, 'error');
          showAdminView('admin-pin-view');
        }
      }

      async function submitSetup() {
        const pw = $('admin-setup-password').value;
        const again = $('admin-setup-confirm').value;
        const errEl = $('admin-setup-error');
        errEl.classList.add('hidden');
        if (pw.length < 8) { errEl.textContent = 'Use at least 8 characters.'; errEl.classList.remove('hidden'); return; }
        if (pw !== again) { errEl.textContent = 'The two entries do not match.'; errEl.classList.remove('hidden'); return; }
        try {
          await api('api/admin/setup', { method: 'POST', body: { password: pw } });
          $('admin-setup-password').value = '';
          $('admin-setup-confirm').value = '';
          showToast('Admin password saved.', 'success');
          await refreshAdmin();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.remove('hidden');
        }
      }

      async function submitAdminLogin() {
        const pw = $('admin-password-input').value;
        if (!pw) return;
        try {
          await api('api/admin/login', { method: 'POST', body: { password: pw } });
          $('admin-password-input').value = '';
          $('admin-pin-error').classList.add('hidden');
          await refreshAdmin();
        } catch (err) {
          $('admin-pin-error').textContent = err.message;
          $('admin-pin-error').classList.remove('hidden');
        }
      }

      async function changePassword() {
        const current = $('admin-current-password').value;
        const next = $('admin-new-password').value;
        if (next.length < 8) { showToast('New password needs 8+ characters.', 'error'); return; }
        try {
          await api('api/admin/change-password', { method: 'POST', body: { current, password: next } });
          $('admin-current-password').value = '';
          $('admin-new-password').value = '';
          showToast('Admin password changed.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      let deleteArmed = false;

      async function loadAdminGame() {
        const house = await api('api/house');
        $('admin-game-none').classList.toggle('hidden', house.exists);
        $('admin-game-exists').classList.toggle('hidden', !house.exists);
        deleteArmed = false;
        $('admin-delete-game').textContent = 'Delete game';
        if (!house.exists) return;

        const humans = house.seats.filter((row) => row.kind === 'human').length;
        $('admin-game-summary').textContent = `${house.phase} · ${house.seatCount}/5 seats · ${humans} human · ${house.aiCount} robot${house.aiCount === 1 ? '' : 's'}`;
        $('admin-open-lobby').disabled = house.phase !== 'lobby';
        $('admin-start-game').disabled = house.phase !== 'lobby' || house.seatCount < 2;
        $('admin-start-game').classList.toggle('hidden', house.phase !== 'lobby');
        $('admin-reset-game').classList.toggle('hidden', house.phase !== 'finished');
      }

      function renderCreateCounts() {
        State.createRobots = Math.min(State.createRobots, State.createSeats - 1);
        const seats = $('seats-value');
        const robots = $('robots-value');
        if (seats) seats.textContent = String(State.createSeats);
        if (robots) robots.textContent = String(State.createRobots);
      }

      async function adminCreateGame() {
        try {
          const name = $('admin-host-name').value.trim() || 'Host';
          localStorage.setItem('camelup_v2_name', name);
          const view = await api('api/admin/game', {
            method: 'POST',
            body: { name, seats: State.createSeats, robots: State.createRobots }
          });
          closeAdmin();
          enterTable(view);
          showToast(`${State.createSeats} seats — share the link so friends can pick a character.`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      async function adminStartGame() {
        try {
          closeAdmin();
          render(await api('api/start', { method: 'POST', body: {} }));
        } catch (err) {
          showToast(err.message, 'error');
          await refreshAdmin();
        }
      }

      async function adminResetGame() {
        try {
          closeAdmin();
          render(await api('api/reset', { method: 'POST', body: {} }));
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      async function adminDeleteGame() {
        if (!deleteArmed) {
          deleteArmed = true;
          $('admin-delete-game').textContent = 'Click again to delete';
          setTimeout(() => { deleteArmed = false; $('admin-delete-game').textContent = 'Delete game'; }, 4000);
          return;
        }
        try {
          await api('api/admin/game', { method: 'DELETE' });
          closeAdmin();
          State.polling = false;
          await showJoin();
          showToast('Game deleted.', 'info');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      /* ---------------- bindings ---------------- */

      function bindUI() {
        $('join-btn').addEventListener('click', joinTable);
        $('player-name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTable(); });
        $('start-game-btn').addEventListener('click', async () => {
          try { render(await api('api/start', { method: 'POST', body: {} })); }
          catch (err) { showToast(err.message, 'error'); }
        });
        $('lobby-timer').addEventListener('change', async (e) => {
          try {
            render(await api('api/lobby/timer', { method: 'POST', body: { seconds: Number(e.target.value) } }));
          } catch (err) { showToast(err.message, 'error'); await refresh(); }
        });
        setInterval(tickCountdown, 500);
        $('add-human-seat').addEventListener('click', () => lobbyAdd('human'));
        $('add-robot-seat').addEventListener('click', () => lobbyAdd('ai'));
        $('copy-invite-btn').addEventListener('click', () => copyText($('lobby-invite-link').value, 'Invite link copied'));

        $('act-roll').addEventListener('click', () => act({ type: 'SHAKE' }));
        $('act-leg-bet').addEventListener('click', openLegBetModal);
        $('act-desert-tile').addEventListener('click', openDesertModal);
        $('act-race-bet').addEventListener('click', openRaceBetModal);
        $('close-action-modal').addEventListener('click', closeActionModal);

        $('btn-cam-reset').addEventListener('click', () => Scene3D.resetCamera());
        $('btn-sound-toggle').addEventListener('click', (e) => {
          SoundFX.enabled = !SoundFX.enabled;
          e.currentTarget.textContent = SoundFX.enabled ? '🔊' : '🔇';
        });
        $('btn-rules').addEventListener('click', () => {
          $('rules-modal').classList.remove('hidden');
          $('rules-modal').classList.add('flex');
        });
        $('close-rules-btn').addEventListener('click', () => {
          $('rules-modal').classList.add('hidden');
          $('rules-modal').classList.remove('flex');
        });

        $('open-admin-from-gate').addEventListener('click', openAdmin);
        $('btn-hud-admin').addEventListener('click', openAdmin);
        $('close-admin-btn').addEventListener('click', closeAdmin);

        const step = (id, delta) => {
          const el = $(id);
          if (!el) return;
          el.addEventListener('click', () => {
            if (id === 'seats-plus' || id === 'seats-minus') {
              State.createSeats = Math.max(2, Math.min(5, State.createSeats + delta));
              State.createRobots = Math.min(State.createRobots, State.createSeats - 1);
            } else {
              State.createRobots = Math.max(0, Math.min(State.createSeats - 1, State.createRobots + delta));
            }
            renderCreateCounts();
          });
        };
        step('seats-plus', 1); step('seats-minus', -1);
        step('robots-plus', 1); step('robots-minus', -1);
        renderCreateCounts();

        const replayBind = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
        replayBind('open-replay-btn', openReplay);
        replayBind('close-replay-btn', closeReplay);
        replayBind('replay-first-btn', () => State.replay && loadReplay(0));
        replayBind('replay-prev-btn', () => State.replay && loadReplay(Math.max(0, State.replay.seq - 1)));
        replayBind('replay-next-btn', () => State.replay && loadReplay(Math.min(State.replay.last, State.replay.seq + 1)));
        replayBind('replay-last-btn', () => State.replay && loadReplay(State.replay.last));
        const slider = $('replay-slider');
        if (slider) slider.addEventListener('input', (e) => State.replay && loadReplay(Number(e.target.value)));
        $('admin-pin-submit').addEventListener('click', submitAdminLogin);
        $('admin-password-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAdminLogin(); });
        $('admin-setup-btn').addEventListener('click', submitSetup);
        $('admin-setup-confirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSetup(); });
        $('admin-change-password-btn').addEventListener('click', changePassword);
        $('admin-create-game').addEventListener('click', adminCreateGame);
        $('admin-start-game').addEventListener('click', adminStartGame);
        $('admin-reset-game').addEventListener('click', adminResetGame);
        $('admin-delete-game').addEventListener('click', adminDeleteGame);
        $('admin-open-lobby').addEventListener('click', () => { closeAdmin(); showJoin(); });

        document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
      }

      function tickCountdown() {
        const v = State.view;
        const el = $('turn-timer');
        if (!el) return;
        if (!v || v.phase !== 'playing' || !v.turnDeadline) { el.textContent = ''; return; }
        const left = Math.max(0, Math.ceil((v.turnDeadline - Date.now()) / 1000));
        el.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      }

      function animate(ts) {
        requestAnimationFrame(animate);
        Scene3D.tick((ts || 0) * 0.001);
      }

      window.addEventListener('load', boot);
    })();
