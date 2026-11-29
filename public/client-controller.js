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

      function inviteLink() {
        const base = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`;
        return `${base}?t=${encodeURIComponent(State.token || '')}`;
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

        const params = new URLSearchParams(location.search);
        const urlToken = params.get('t');
        if (urlToken) {
          State.token = urlToken.trim().toUpperCase();
          localStorage.setItem('camelup_v2_invite', State.token);
          try { history.replaceState({}, '', location.pathname); } catch { /* ignore */ }
        } else {
          State.token = localStorage.getItem('camelup_v2_invite') || null;
        }
        $('player-name-input').value = localStorage.getItem('camelup_v2_name') || 'Explorer';

        // Resume an existing seat from the session cookie.
        try {
          const view = await api('api/state');
          // A different invite in the URL means "join this table instead".
          if (urlToken && view.invite && view.invite.code !== State.token) {
            showJoin();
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
        setConn(State.token ? 'Invite loaded' : 'No invite', !!State.token);

        const wrap = $('paste-invite-wrap');
        if (!State.token) {
          wrap.classList.remove('hidden');
          $('invite-banner').classList.add('hidden');
          $('seat-grid').innerHTML = '';
          $('seat-availability').textContent = '';
          $('gate-subtitle').textContent = 'Open your invite link to join a table';
          $('join-btn').disabled = true;
          return;
        }

        wrap.classList.add('hidden');
        $('join-btn').disabled = true;
        $('gate-subtitle').textContent = 'Joining table…';

        try {
          const info = await api(`api/table?t=${encodeURIComponent(State.token)}`);
          renderJoin(info);
        } catch (err) {
          $('gate-subtitle').textContent = 'Invite problem';
          $('join-error').textContent = err.message;
          $('join-error').classList.remove('hidden');
          // Let them paste a different link.
          wrap.classList.remove('hidden');
          setConn('Invite rejected', false);
        }
      }

      function renderJoin(info) {
        const invite = info.invite;
        const table = info.table;
        $('invite-banner').classList.remove('hidden');
        $('invite-label').textContent = invite.label || 'Camel Up';
        $('invite-code').textContent = invite.code;
        $('gate-subtitle').textContent = table
          ? (table.phase === 'lobby' ? 'Lobby open — pick a seat' : `Race ${table.phase}`)
          : 'You are the first here — you will host';

        const seatCount = table ? table.seatCount : Math.min(invite.maxSeats, 4);
        const aiCount = table ? table.aiCount : 0;
        const humanSeats = Math.max(1, seatCount - aiCount);
        const taken = new Map();
        if (table) table.seats.forEach((s) => taken.set(s.seat, s.name));

        let free = 0;
        const grid = $('seat-grid');
        grid.innerHTML = '';
        for (let seat = 0; seat < humanSeats; seat++) {
          const btn = document.createElement('button');
          btn.type = 'button';
          const occupant = taken.get(seat);
          if (occupant) {
            btn.className = 'seat-btn taken w-full px-3 py-2.5 rounded-xl bg-black/30 border border-amber-500/15 text-left';
            btn.disabled = true;
            btn.innerHTML = `<div class="text-[10px] uppercase tracking-wider text-amber-300/60">Seat ${seat + 1}</div>
              <div class="text-xs font-semibold text-amber-100/70 truncate">${esc(occupant)}</div>`;
          } else {
            free += 1;
            btn.className = 'seat-btn w-full px-3 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/30 text-left';
            btn.innerHTML = `<div class="text-[10px] uppercase tracking-wider text-amber-300/70">Seat ${seat + 1}</div>
              <div class="text-sm font-bold text-amber-100">${SEAT_ICONS[seat % SEAT_ICONS.length]} Open</div>`;
            btn.dataset.seat = String(seat);
            btn.addEventListener('click', () => {
              grid.querySelectorAll('.seat-btn').forEach((b) => b.classList.remove('mine'));
              btn.classList.add('mine');
              State.chosenSeat = seat;
            });
          }
          grid.appendChild(btn);
        }
        State.chosenSeat = undefined;
        $('seat-availability').textContent = `${free} open seat${free === 1 ? '' : 's'}`;

        const joinable = !table || table.phase === 'lobby';
        $('join-btn').disabled = !joinable || free === 0;
        if (table && table.phase === 'playing') {
          $('join-error').textContent = 'The race is running — ask the host to open a new round.';
          $('join-error').classList.remove('hidden');
        } else if (table && table.phase === 'finished') {
          $('join-error').textContent = 'This race finished — ask the host to open a new round.';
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
          const view = await api('api/join', {
            method: 'POST',
            body: { token: State.token, name, seat: State.chosenSeat }
          });
          enterTable(view);
        } catch (err) {
          $('join-error').textContent = err.message;
          $('join-error').classList.remove('hidden');
          $('join-btn').disabled = false;
        }
      }

      function enterTable(view) {
        State.token = view.invite ? view.invite.code : State.token;
        if (State.token) localStorage.setItem('camelup_v2_invite', State.token);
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
        setConn('Lobby', true);

        const isHost = view.you.isHost;
        const list = $('lobby-seats');
        list.innerHTML = '';
        const humans = Math.max(1, st.seatCount - st.aiCount);
        for (let seat = 0; seat < st.seatCount; seat++) {
          const row = document.createElement('div');
          const human = st.seats.find((s) => s.seat === seat);
          const isHumanSeat = seat < humans;
          if (human) {
            row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/25';
            const mine = human.sid === view.you.sid;
            const hostSession = st.hostSid || st.hostPid;
            const hostSeats = st.seats.filter((s) => s.sid === hostSession).map((s) => s.seat);
            const isHostSeat = human.sid === hostSession && human.seat === Math.min(...hostSeats);
            row.innerHTML = `<span class="text-sm font-semibold text-amber-100">${SEAT_ICONS[seat % 8]} ${esc(human.name)}</span>
              <span class="text-[10px] uppercase tracking-wider ${mine ? 'text-emerald-300' : 'text-amber-300/70'}">${isHostSeat ? 'Host' : (mine ? 'This screen' : 'Remote')}</span>`;
          } else if (isHumanSeat) {
            row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-black/25 border border-dashed border-amber-500/25';
            row.innerHTML = `<span class="text-sm text-amber-200/60">${SEAT_ICONS[seat % 8]} Open seat</span><span class="text-[10px] text-amber-300/50">waiting</span>`;
          } else {
            row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-sky-500/10 border border-sky-400/20';
            row.innerHTML = `<span class="text-sm text-sky-200/80">🤖 Computer player</span><span class="text-[10px] uppercase tracking-wider text-sky-300/60">bot</span>`;
          }
          list.appendChild(row);
        }

        $('lobby-status').textContent = `${st.seats.length} human seat${st.seats.length === 1 ? '' : 's'} · ${st.aiCount} bot${st.aiCount === 1 ? '' : 's'} planned`;
        $('lobby-invite-link').value = inviteLink();
        renderAddPlayer(st, view);

        const controls = $('host-controls');
        controls.classList.toggle('hidden', !isHost);
        $('lobby-waiting').classList.toggle('hidden', isHost);

        if (isHost) {
          const maxSeats = (view.invite && view.invite.maxSeats) || 8;
          const seatSel = $('lobby-seat-count');
          seatSel.innerHTML = '';
          for (let n = 2; n <= maxSeats; n++) {
            const o = document.createElement('option');
            o.value = String(n); o.textContent = `${n} seats`;
            if (n === st.seatCount) o.selected = true;
            seatSel.appendChild(o);
          }
          const aiSel = $('lobby-ai-count');
          aiSel.innerHTML = '';
          for (let n = 0; n <= st.seatCount - 1; n++) {
            const o = document.createElement('option');
            o.value = String(n); o.textContent = n === 0 ? 'None' : `${n} bot${n === 1 ? '' : 's'}`;
            if (n === st.aiCount) o.selected = true;
            aiSel.appendChild(o);
          }
          $('start-game-btn').disabled = st.seats.length === 0;
          $('host-hint').textContent = `${st.seats.length} human seat${st.seats.length === 1 ? '' : 's'} filled — unfilled seats become computer players.`;
        }
      }

      function renderAddPlayer(st, view) {
        let host = $('lobby-add-player');
        if (!host) {
          host = document.createElement('div');
          host.id = 'lobby-add-player';
          host.className = 'mb-4';
          $('lobby-seats').after(host);
        }
        const humans = Math.max(1, st.seatCount - st.aiCount);
        const free = [];
        for (let s = 0; s < humans; s++) {
          if (!st.seats.some((row) => row.seat === s)) free.push(s);
        }
        if (!free.length) {
          host.innerHTML = '<p class="text-[11px] text-amber-200/45">Every seat is taken.</p>';
          return;
        }
        host.innerHTML = `<button id="show-add-player" type="button" class="w-full py-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-amber-200 text-xs font-semibold border border-amber-500/20">+ Add a player on this screen</button>
          <div id="add-player-form" class="hidden mt-2 flex gap-2">
            <input id="add-player-name" maxlength="16" placeholder="Name" class="flex-1 px-3 py-2 rounded-xl bg-stone-950 border border-amber-500/30 text-xs text-amber-100" />
            <select id="add-player-seat" class="px-2 py-2 rounded-xl bg-stone-950 border border-amber-500/30 text-xs text-amber-100">${free.map((s) => `<option value="${s}">Seat ${s + 1}</option>`).join('')}</select>
            <button id="add-player-btn" type="button" class="px-3 py-2 rounded-xl bg-emerald-500/25 hover:bg-emerald-500/40 text-emerald-100 text-xs font-bold">Add</button>
          </div>`;
        $('show-add-player').addEventListener('click', () => $('add-player-form').classList.toggle('hidden'));
        $('add-player-btn').addEventListener('click', async () => {
          const name = $('add-player-name').value.trim();
          if (!name) { showToast('Give the player a name.', 'error'); return; }
          try {
            const v = await api('api/seat/add', {
              method: 'POST',
              body: { name, seat: Number($('add-player-seat').value) }
            });
            render(v);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }

      function syncScene(st) {
        const first = !State.sceneReady;
        Scene3D.syncCamels(st.stacks, first);
        Scene3D.syncDesertTiles(st.desertTiles);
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
        $('hud-dice-left').textContent = Math.max(0, 5 - st.rolledCount);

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
          card.innerHTML = `<span class="font-semibold">${esc(p.name)}${p.isAI ? ' 🤖' : ''}${isMe ? ' •' : ''}</span>
            <span class="px-1.5 py-0.5 rounded-md bg-black/40 font-mono text-amber-300">${p.coins}💰</span>`;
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

        const cur = st.players[st.currentPlayerIdx];
        const banner = $('turn-banner-text');
        const dot = $('turn-indicator-dot');
        if (st.phase === 'finished') {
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
          if (!me.availableRaceCards.length) {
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

          const list = document.createElement('div');
          list.className = 'grid grid-cols-1 gap-2 pt-1';
          me.availableRaceCards.forEach((id) => {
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
          const rows = (st.finalStandings || []).map((p, i) => `#${i + 1} ${p.name}${p.isAI ? ' 🤖' : ''} — ${p.coins}💰`);
          const lines = [...(st.lastOutcomeLines || []), '—', ...rows];
          const isHost = State.view.you.isHost;
          showSummary('🏆', `${st.finalStandings && st.finalStandings[0] ? st.finalStandings[0].name : 'Winner'} wins the cup!`,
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

      /* ---------------- admin ---------------- */

      const adminViews = ['admin-setup-view', 'admin-pin-view', 'admin-dashboard-view'];

      function showAdminView(id) {
        adminViews.forEach((v) => {
          const el = $(v);
          if (!el) return;
          const on = v === id;
          el.classList.toggle('hidden', !on);
          // Only the centred setup/login cards are flex containers; the dashboard must stay block.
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
          await loadInvites();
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

      function expiresLabel(inv) {
        if (!inv.expiresAt) return 'never';
        const ms = inv.expiresAt - Date.now();
        if (ms <= 0) return 'expired';
        const h = Math.floor(ms / 3600000);
        if (h >= 48) return `in ${Math.floor(h / 24)}d`;
        if (h >= 1) return `in ${h}h`;
        return `in ${Math.max(1, Math.floor(ms / 60000))}m`;
      }

      async function loadInvites() {
        try {
          const data = await api('api/admin/invites');
          renderInvites(data.invites);
        } catch (err) {
          if (err.status === 401) { State.admin = false; showAdminView('admin-pin-view'); }
          else showToast(err.message, 'error');
        }
      }

      function renderInvites(invites) {
        $('invite-count-badge').textContent = invites.length;
        const tbody = $('admin-invites-tbody');
        tbody.innerHTML = '';
        $('admin-invites-empty').classList.toggle('hidden', invites.length > 0);
        invites.forEach((inv) => {
          const t = inv.table;
          const tableText = t
            ? `${t.phase}${t.players && t.players.length ? ` · ${t.players.length}p` : ''}`
            : 'not opened';
          const tr = document.createElement('tr');
          tr.innerHTML = `<td class="py-2 pr-3 text-amber-100/90 font-semibold">${esc(inv.label)}</td>
            <td class="py-2 pr-3 font-mono text-amber-200/80 text-[11px]">${esc(inv.code)}</td>
            <td class="py-2 pr-3 text-[11px] ${inv.revoked ? 'text-rose-300' : 'text-amber-200/70'}">${inv.revoked ? 'revoked' : expiresLabel(inv)}</td>
            <td class="py-2 pr-3 text-[11px] text-amber-200/70">${esc(tableText)}</td>
            <td class="py-2 text-right whitespace-nowrap space-x-1">
              <button data-act="link" class="px-2 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-200">Copy link</button>
              ${inv.revoked ? '' : '<button data-act="revoke" class="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200">Revoke</button>'}
            </td>`;
          tr.querySelector('[data-act="link"]').addEventListener('click', () => copyText(inv.url, 'Invite link copied'));
          const rev = tr.querySelector('[data-act="revoke"]');
          if (rev) rev.addEventListener('click', async () => {
            try { await api('api/admin/revoke', { method: 'POST', body: { code: inv.code } }); await loadInvites(); showToast('Link revoked.', 'info'); }
            catch (err) { showToast(err.message, 'error'); }
          });
          tbody.appendChild(tr);
        });
      }

      async function issueInvite() {
        const btn = $('issue-invite-btn');
        btn.disabled = true;
        try {
          const data = await api('api/admin/invite', {
            method: 'POST',
            body: {
              label: $('admin-invite-label').value.trim() || 'Table',
              seats: Number($('admin-invite-seats').value),
              ttlHours: Number($('admin-invite-ttl').value)
            }
          });
          $('new-invite-box').classList.remove('hidden');
          $('new-invite-url').value = data.invite.url;
          $('admin-invite-label').value = '';
          await loadInvites();
          showToast('Link created — copy it from the green box.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      }

      /* ---------------- bindings ---------------- */

      function bindUI() {
        $('join-btn').addEventListener('click', joinTable);
        $('player-name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTable(); });
        $('paste-invite-btn').addEventListener('click', () => {
          const raw = $('paste-invite').value.trim();
          const m = /[?&]t=([A-Za-z0-9-]+)/.exec(raw);
          const code = (m ? m[1] : raw).trim().toUpperCase();
          if (!/^CML-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) { showToast('That does not look like an invite link.', 'error'); return; }
          State.token = code;
          localStorage.setItem('camelup_v2_invite', code);
          $('join-error').classList.add('hidden');
          showJoin();
        });

        $('start-game-btn').addEventListener('click', async () => {
          try { render(await api('api/start', { method: 'POST', body: {} })); }
          catch (err) { showToast(err.message, 'error'); }
        });
        const applyConfig = async () => {
          try {
            render(await api('api/config', {
              method: 'POST',
              body: { seatCount: Number($('lobby-seat-count').value), aiCount: Number($('lobby-ai-count').value) }
            }));
          } catch (err) { showToast(err.message, 'error'); await refresh(); }
        };
        $('lobby-seat-count').addEventListener('change', applyConfig);
        $('lobby-ai-count').addEventListener('change', applyConfig);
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
        $('admin-pin-submit').addEventListener('click', submitAdminLogin);
        $('admin-password-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAdminLogin(); });
        $('admin-setup-btn').addEventListener('click', submitSetup);
        $('admin-setup-confirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSetup(); });
        $('admin-change-password-btn').addEventListener('click', changePassword);
        $('issue-invite-btn').addEventListener('click', issueInvite);
        $('copy-new-invite').addEventListener('click', () => copyText($('new-invite-url').value, 'Invite link copied'));

        document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
      }

      function animate(ts) {
        requestAnimationFrame(animate);
        Scene3D.tick((ts || 0) * 0.001);
      }

      window.addEventListener('load', boot);
    })();
