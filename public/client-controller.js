    (() => {
      'use strict';

      /* ===================================================================
         UI HELPERS & CONSTANTS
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
        el.className = `desert-panel rounded-2xl px-4 py-2 text-xs font-semibold flex items-center gap-2 animate-slide-up border ${colors[type] || colors.info}`;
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
          catch { showToast('Could not copy — select manually.', 'error'); }
          document.body.removeChild(ta);
        }
      }

      function formatExpiry(ts) {
        if (!ts) return 'never expires';
        const diff = ts - Date.now();
        if (diff <= 0) return 'expired';
        const hrs = Math.round(diff / 3600000);
        if (hrs < 1) return `${Math.max(1, Math.round(diff / 60000))}m left`;
        if (hrs < 48) return `${hrs}h left`;
        return `${Math.round(hrs / 24)}d left`;
      }

      const CAMELS = [
        { id: 'blue',   name: 'Blue',   css: '#3b82f6', hex: 0x2563eb, crazy: false },
        { id: 'green',  name: 'Green',  css: '#22c55e', hex: 0x16a34a, crazy: false },
        { id: 'yellow', name: 'Yellow', css: '#facc15', hex: 0xeab308, crazy: false },
        { id: 'purple', name: 'Purple', css: '#a855f7', hex: 0x9333ea, crazy: false },
        { id: 'red',    name: 'Red',    css: '#ef4444', hex: 0xdc2626, crazy: false },
        { id: 'black',  name: 'Black',  css: '#374151', hex: 0x1f2937, crazy: true },
        { id: 'white',  name: 'White',  css: '#e5e7eb', hex: 0xf3f4f6, crazy: true }
      ];
      const RACING_IDS = ['blue', 'green', 'yellow', 'purple', 'red'];
      const camelOf = (id) => CAMELS.find((c) => c.id === id) || CAMELS[0];

      const CHARACTERS = [
        { id: 'explorer', name: 'Explorer', icon: '🧭', color: '#f59e0b' },
        { id: 'falcon',   name: 'Falcon',   icon: '🦅', color: '#38bdf8' },
        { id: 'cobra',    name: 'Cobra',    icon: '🐍', color: '#a78bfa' },
        { id: 'scribe',   name: 'Scribe',   icon: '⚱️', color: '#34d399' },
        { id: 'pharaoh',  name: 'Pharaoh',  icon: '🔱', color: '#f472b6' }
      ];
      const characterOf = (seat) => CHARACTERS[((seat || 0) % CHARACTERS.length + CHARACTERS.length) % CHARACTERS.length];
      const playerColor = (seatOrIdx) => characterOf(seatOrIdx).color;

      function primaryHostSeat(list, hostSid) {
        if (!hostSid || !list) return null;
        const seats = list
          .filter((x) => !x.isAI && x.kind !== 'ai' && x.sid === hostSid)
          .map((x, i) => (x.seat != null ? x.seat : i));
        return seats.length ? Math.min(...seats) : null;
      }

      /* ===================================================================
         SUBTLE TABLETOP SOUND FX (Tone.js — unlocked cleanly on first tap)
         =================================================================== */
      const SoundFX = {
        enabled: true,
        synth: null,
        chime: null,
        wood: null,
        noise: null,
        unlocked: false,
        unlock() {
          if (this.unlocked || typeof Tone === 'undefined') return;
          try {
            if (Tone.context.state !== 'running') Tone.start();
            this.unlocked = true;
          } catch { /* ignore */ }
        },
        ensure() {
          if (!this.enabled || typeof Tone === 'undefined') return false;
          try {
            if (Tone.context.state !== 'running') Tone.start();
            if (!this.synth) {
              this.synth = new Tone.PolySynth(Tone.Synth, {
                oscillator: { type: 'sine' },
                envelope: { attack: 0.015, decay: 0.18, sustain: 0.05, release: 0.35 }
              }).toDestination();
              this.synth.volume.value = -16;
            }
            if (!this.chime) {
              this.chime = new Tone.PolySynth(Tone.Synth, {
                oscillator: { type: 'triangle' },
                envelope: { attack: 0.008, decay: 0.22, sustain: 0.02, release: 0.45 }
              }).toDestination();
              this.chime.volume.value = -18;
            }
            if (!this.wood) {
              this.wood = new Tone.MembraneSynth({
                pitchDecay: 0.025,
                octaves: 2.2,
                envelope: { attack: 0.004, decay: 0.07, sustain: 0, release: 0.05 }
              }).toDestination();
              this.wood.volume.value = -21;
            }
            if (!this.noise) {
              const filter = new Tone.Filter(1400, 'bandpass').toDestination();
              this.noise = new Tone.NoiseSynth({
                noise: { type: 'pink' },
                envelope: { attack: 0.005, decay: 0.065, sustain: 0, release: 0.03 }
              }).connect(filter);
              this.noise.volume.value = -22;
            }
            return true;
          } catch { return false; }
        },
        playDice() {
          if (!this.ensure()) return;
          const now = Tone.now();
          // Soft wooden pyramid rattle + gentle marimba pop
          this.noise.triggerAttackRelease('64n', now);
          this.noise.triggerAttackRelease('64n', now + 0.065);
          this.wood.triggerAttackRelease('G2', '32n', now + 0.13);
          this.chime.triggerAttackRelease('D5', '32n', now + 0.18);
        },
        playHop() {
          if (!this.ensure()) return;
          try {
            const notes = ['C3', 'D3', 'E3'];
            this.wood.triggerAttackRelease(notes[Math.floor(Math.random() * notes.length)], '64n', Tone.now());
          } catch { /* ignore */ }
        },
        playCard() {
          if (!this.ensure()) return;
          const now = Tone.now();
          this.noise.triggerAttackRelease('32n', now);
          this.synth.triggerAttackRelease('A4', '32n', now + 0.03);
        },
        playTile(isOasis, mode = 'hit') {
          if (!this.ensure()) return;
          const isHit = mode === 'hit';
          try {
            const rawCtx = Tone.context && (Tone.context.rawContext || Tone.context._context || Tone.context);
            if (rawCtx && typeof rawCtx.createOscillator === 'function' && typeof rawCtx.createBiquadFilter === 'function') {
              const t = rawCtx.currentTime;
              const master = rawCtx.createGain();
              master.gain.value = isHit ? 0.34 : 0.22;
              master.connect(rawCtx.destination);

              if (isOasis) {
                // Cheer! Bright rising 'woo-hoo!' crowd swell + joyful clap shimmer
                const dur = isHit ? 0.62 : 0.42;
                const len = Math.floor(rawCtx.sampleRate * dur);
                const buf = rawCtx.createBuffer(1, len, rawCtx.sampleRate);
                const data = buf.getChannelData(0);
                for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
                const src = rawCtx.createBufferSource();
                src.buffer = buf;
                const bp = rawCtx.createBiquadFilter();
                bp.type = 'bandpass';
                bp.frequency.setValueAtTime(950, t);
                bp.frequency.exponentialRampToValueAtTime(2200, t + dur * 0.55);
                bp.frequency.exponentialRampToValueAtTime(1400, t + dur);
                bp.Q.value = 1.6;
                const nGain = rawCtx.createGain();
                nGain.gain.setValueAtTime(0.001, t);
                nGain.gain.linearRampToValueAtTime(0.42, t + 0.08);
                nGain.gain.exponentialRampToValueAtTime(0.001, t + dur);
                src.connect(bp); bp.connect(nGain); nGain.connect(master);
                src.start(t); src.stop(t + dur);

                // Rising 'yay!' vocal whoop + happy major chord
                const whoop = rawCtx.createOscillator();
                whoop.type = 'triangle';
                whoop.frequency.setValueAtTime(420, t);
                whoop.frequency.exponentialRampToValueAtTime(780, t + (isHit ? 0.24 : 0.17));
                const wGain = rawCtx.createGain();
                wGain.gain.setValueAtTime(0.001, t);
                wGain.gain.linearRampToValueAtTime(0.32, t + 0.04);
                wGain.gain.exponentialRampToValueAtTime(0.001, t + (isHit ? 0.34 : 0.24));
                whoop.connect(wGain); wGain.connect(master);
                whoop.start(t); whoop.stop(t + (isHit ? 0.36 : 0.26));

                const now = Tone.now();
                this.chime.triggerAttackRelease('C5', '32n', now);
                this.chime.triggerAttackRelease('E5', '32n', now + 0.055);
                this.chime.triggerAttackRelease('G5', '32n', now + 0.11);
                if (isHit) this.chime.triggerAttackRelease('C6', '16n', now + 0.17);
                return;
              } else {
                // Boo! Low falling crowd groan ('booooo!') with formant filter + sad trombone drop
                const dur = isHit ? 0.72 : 0.48;
                const voices = [138, 152, 166];
                voices.forEach((f0, idx) => {
                  const osc = rawCtx.createOscillator();
                  osc.type = 'sawtooth';
                  osc.frequency.setValueAtTime(f0, t);
                  osc.frequency.exponentialRampToValueAtTime(f0 * 0.76, t + dur);
                  // 'oo' vowel formant bandpass around 360-520Hz
                  const f1 = rawCtx.createBiquadFilter();
                  f1.type = 'bandpass';
                  f1.frequency.setValueAtTime(480 + idx * 45, t);
                  f1.frequency.exponentialRampToValueAtTime(300 + idx * 30, t + dur);
                  f1.Q.value = 3.2;
                  const g = rawCtx.createGain();
                  g.gain.setValueAtTime(0.001, t);
                  g.gain.linearRampToValueAtTime(0.28, t + 0.07);
                  g.gain.setValueAtTime(0.24, t + dur * 0.65);
                  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
                  osc.connect(f1); f1.connect(g); g.connect(master);
                  osc.start(t); osc.stop(t + dur + 0.02);
                });
                const now = Tone.now();
                this.synth.triggerAttackRelease('Eb4', '16n', now);
                this.synth.triggerAttackRelease('D4', '16n', now + 0.12);
                if (isHit) this.synth.triggerAttackRelease('Db4', '8n', now + 0.24);
                return;
              }
            }
          } catch { /* fallback below */ }
          const now = Tone.now();
          if (isOasis) {
            this.chime.triggerAttackRelease('E5', '32n', now);
            this.chime.triggerAttackRelease('G#5', '32n', now + 0.07);
            this.chime.triggerAttackRelease('B5', '16n', now + 0.14);
          } else {
            this.synth.triggerAttackRelease('F4', '16n', now);
            this.synth.triggerAttackRelease('Db4', '8n', now + 0.10);
          }
        },
        playCoin() {
          if (!this.ensure()) return;
          const now = Tone.now();
          this.chime.triggerAttackRelease('B5', '32n', now);
          this.chime.triggerAttackRelease('E6', '16n', now + 0.075);
        },
        playConfetti() {
          if (!this.ensure()) return;
          const now = Tone.now();
          this.noise.triggerAttackRelease('32n', now);
          this.chime.triggerAttackRelease('C5', '32n', now + 0.03);
          this.chime.triggerAttackRelease('E5', '32n', now + 0.09);
          this.chime.triggerAttackRelease('G5', '32n', now + 0.15);
          this.chime.triggerAttackRelease('C6', '8n', now + 0.21);
        },
        playCrumble() {
          if (!this.ensure()) return;
          const now = Tone.now();
          // Subtle dry cookie crunch + soft descending minor sigh
          this.noise.triggerAttackRelease('64n', now);
          this.noise.triggerAttackRelease('64n', now + 0.07);
          this.noise.triggerAttackRelease('32n', now + 0.14);
          this.synth.triggerAttackRelease('Eb4', '16n', now + 0.06);
          this.synth.triggerAttackRelease('C4', '8n', now + 0.19);
        },
        playYourTurn() {
          if (!this.ensure()) return;
          const now = Tone.now();
          this.chime.triggerAttackRelease('G5', '32n', now);
          this.chime.triggerAttackRelease('C6', '16n', now + 0.09);
        },
        playFanfare() {
          if (!this.ensure()) return;
          const now = Tone.now();
          this.synth.triggerAttackRelease(['C4', 'E4', 'G4'], '8n', now);
          this.synth.triggerAttackRelease(['F4', 'A4', 'C5'], '8n', now + 0.18);
          this.chime.triggerAttackRelease(['G4', 'B4', 'D5'], '8n', now + 0.36);
          this.chime.triggerAttackRelease(['C5', 'E5', 'G5'], '4n', now + 0.54);
        }
      };
      window.addEventListener('pointerdown', () => SoundFX.unlock(), { passive: true });

/*__SCENE3D__*/

      /* ===================================================================
         CLIENT STATE & NETWORKING
         =================================================================== */
      const State = {
        view: null,
        tableId: null,
        inviteToken: new URLSearchParams(location.search).get('t') || '',
        busy: false,
        polling: false,
        heartbeat: null,
        admin: false,
        sceneReady: false,
        wasInLobby: false,
        addingLocal: false,
        renamingSeat: null,
        pendingRenameCommit: null,
        chosenSeat: undefined,
        createSeats: 4,
        createRobots: 1,

        // Inline non-obscuring action tray state
        inlineMode: null,        // null | 'legBet' | 'desert' | 'raceBet'
        desertType: 'oasis',
        raceBetType: 'winner',

        // Sequential 3D animation queue
        lastAnimatedSeq: 0,
        animQueue: [],
        animating: false,
        visualStacks: null,
        visualFinishRunoff: [[], [], []],
        visualCrazyRunoff: [[], [], []],
        visualPlayers: null,
        visualDesertTiles: {},
        visualLegTiles: null,
        visualTickets: 5,
        visualDice: [],
        visualWinnerBets: 0,
        visualLoserBets: 0,
        prevLeaderboardRanks: {},
        rankDeltas: {},

        // Outcome banner timer
        outcomeTimeout: null,
        finishedShown: false,

        // Admin 3D history scrubber state
        replay: null             // { active, tableId, label, seq, last, playing, timer }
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
        if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
        return data;
      }

      function setConn(text, ok = true) {
        const el = $('conn-status');
        if (el) el.textContent = text;
        const dot = $('conn-dot');
        if (dot) dot.className = `w-2 h-2 rounded-full ${ok ? 'bg-emerald-400' : 'bg-amber-400'} animate-pulse`;
      }

      function shareToken() {
        return State.inviteToken || (State.view && State.view.shareToken) || '';
      }

      function buildInviteUrl(token) {
        const base = `${location.origin}${location.pathname}`;
        return token ? `${base}?t=${encodeURIComponent(token)}` : base;
      }

      function setUrlToken(token) {
        State.inviteToken = token || '';
        const target = buildInviteUrl(token);
        if (location.href !== target) {
          try { history.replaceState(null, '', target); } catch { /* ignore */ }
        }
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

      /* ===================================================================
         BOOT, ENTRY, CHARACTER PICKER POP-UP, LOBBY
         =================================================================== */
      async function boot() {
        Scene3D.init();
        Scene3D.onBoardClick = handleBoardClick;
        Scene3D.onHop = () => SoundFX.playHop();
        Scene3D.onTileHit = (hit) => {
          SoundFX.playTile(hit && hit.type === 'oasis', 'hit');
          setTimeout(() => SoundFX.playCoin(), 220);
        };
        animate(0);
        bindUI();
        $('player-name-input').value = localStorage.getItem('camelup_v2_name') || 'Explorer';
        const adminHostInput = $('admin-host-name');
        if (adminHostInput) adminHostInput.value = localStorage.getItem('camelup_v2_name') || '';

        // If URL carries an invite token (?t=CML-...), probe that table first!
        if (State.inviteToken) {
          await openTokenEntry(State.inviteToken);
          return;
        }

        // Otherwise check if browser already holds an active game session cookie
        try {
          const view = await api('api/state');
          const seated = view.you && ((view.you.seats || []).length > 0 || view.you.isPlayer);
          if (seated && view.tokenActive) {
            if (view.shareToken) setUrlToken(view.shareToken);
            State.tableId = view.tableId;
            startHeartbeat();
            enterTable(view);
            return;
          }
        } catch { /* no active session */ }

        showBaseEntry();
      }

      function showBaseEntry() {
        stopPickerPoll();
        stopTablePoll();
        $('token-gate-overlay').classList.remove('hidden');
        $('token-gate-overlay').classList.add('flex');
        $('gate-card').classList.remove('hidden');
        $('unpeek-btn').classList.add('hidden');
        $('toggle-peek-btn').classList.add('hidden');
        $('gate-base-view').classList.remove('hidden');
        $('gate-join-view').classList.add('hidden');
        $('gate-lobby-view').classList.add('hidden');
        $('game-hud').classList.add('hidden');
        $('game-hud').classList.remove('flex');
        $('gate-subtitle').textContent = 'Host Admin Entry';
        setConn('Admin Ready', true);
        Scene3D.orbit.autoRotate = true;
      }

      let pickerPollGen = 0;

      function stopPickerPoll() {
        pickerPollGen += 1;
      }

      async function startPickerPoll(token, initialSeq, isAddingLocal = false) {
        const myGen = ++pickerPollGen;
        let since = Number(initialSeq) || 0;
        while (myGen === pickerPollGen) {
          try {
            const info = await api(`api/table/poll?t=${encodeURIComponent(token)}&since=${since}`);
            if (myGen !== pickerPollGen) return;
            if (info && info.valid && info.seq !== since) {
              since = info.seq;
              Scene3D.syncLobbySeats(info.seats || [], info.hostSid);
              renderCharacterPicker(info, isAddingLocal, true);
            }
          } catch (err) {
            if (myGen !== pickerPollGen) return;
            if (err.status === 403 || err.status === 404) {
              $('join-error').textContent = err.message || 'Invitation link is no longer valid.';
              $('join-error').classList.remove('hidden');
              $('join-btn').classList.add('hidden');
              return;
            }
            await sleep(1500);
          }
        }
      }

      async function openTokenEntry(token) {
        stopPickerPoll();
        stopTablePoll();
        // Always clear any previous table's cached view/polling state when opening a token link!
        State.view = null;
        State.tableId = null;
        State.sceneReady = false;
        State.animQueue = [];
        State.animating = false;
        State.renamingSeat = null;
        State.pendingRenameCommit = null;
        State.addingLocal = false;
        State.inviteToken = token || '';
        $('token-gate-overlay').classList.remove('hidden');
        $('token-gate-overlay').classList.add('flex');
        $('gate-card').classList.remove('hidden');
        $('unpeek-btn').classList.add('hidden');
        $('toggle-peek-btn').classList.add('hidden');
        $('gate-base-view').classList.add('hidden');
        $('gate-lobby-view').classList.add('hidden');
        $('gate-join-view').classList.remove('hidden');
        $('game-hud').classList.add('hidden');
        $('game-hud').classList.remove('flex');
        $('cancel-add-local-btn').classList.add('hidden');
        Scene3D.orbit.autoRotate = true;

        try {
          const info = await api(`api/table?t=${encodeURIComponent(token)}`);
          State.tableId = info.tableId;
          if (info.shareToken) State.inviteToken = info.shareToken;
          // Render the 3D characters around the board immediately so you see who's seated!
          Scene3D.syncLobbySeats(info.seats || [], info.hostSid);

          // If this browser already holds seat(s) at THIS table, resume directly!
          if (info.mySeats && info.mySeats.length > 0) {
            try {
              const view = await api(`api/state?table=${encodeURIComponent(info.tableId)}`);
              startHeartbeat();
              enterTable(view);
              return;
            } catch { /* fall through to picker */ }
          }

          renderCharacterPicker(info, false, false);
          startPickerPoll(token, info.seq, false);
        } catch (err) {
          $('gate-subtitle').textContent = 'Invitation Invalid';
          $('invite-title').textContent = 'Access Denied';
          $('invite-label').textContent = '';
          $('seat-grid').innerHTML = '';
          $('seat-availability').textContent = '';
          $('join-btn').classList.add('hidden');
          $('watch-btn').classList.add('hidden');
          $('join-error').textContent = err.message || 'Invalid or expired invitation link.';
          $('join-error').classList.remove('hidden');
          setConn('Link Invalid', false);
        }
      }

      function renderCharacterPicker(info, isAddingLocal = false, isLiveUpdate = false) {
        const rows = [...(info.seats || [])].sort((a, b) => a.seat - b.seat);
        const free = rows.filter((r) => r.kind === 'human' && !r.name);
        const prevChoice = State.chosenSeat;

        // If another player just claimed the character we had highlighted, notify clearly!
        if (isLiveUpdate && prevChoice !== undefined) {
          const prevRow = rows.find((r) => r.seat === prevChoice);
          if (prevRow && prevRow.kind === 'human' && prevRow.name && !prevRow.mine) {
            showToast(`${prevRow.name} just chose ${characterOf(prevChoice).name}!`, 'info');
          }
        }

        $('gate-subtitle').textContent = isAddingLocal
          ? 'Pick another character on this screen'
          : (info.phase === 'lobby' ? 'Choose your character (live synced)' : (info.phase === 'playing' ? 'Race in progress — watch live!' : 'Race finished'));
        $('invite-title').textContent = info.label || 'Camel Up Table';
        $('invite-label').textContent = `${rows.length} seats · ${info.aiCount} robot${info.aiCount === 1 ? '' : 's'} · ${formatExpiry(info.tokenExpiresAt)}`;

        const grid = $('seat-grid');
        grid.innerHTML = '';

        // Keep previously selected character if it is still open; otherwise auto-select the first open seat
        const prevStillOpen = prevChoice !== undefined && free.some((r) => r.seat === prevChoice);
        State.chosenSeat = prevStillOpen ? prevChoice : (free.length ? free[0].seat : undefined);

        rows.forEach((row) => {
          const ch = characterOf(row.seat);
          const btn = document.createElement('button');
          btn.type = 'button';
          const base = 'seat-btn w-full px-3 py-2.5 rounded-xl border transition';

          if (row.kind === 'ai') {
            btn.className = `${base} bg-black/25 border-white/5 opacity-60`;
            btn.disabled = true;
            btn.innerHTML = `<div class="flex items-center justify-between text-[10px] uppercase tracking-wider" style="color:${ch.color}">
                <span>${ch.icon} ${ch.name}</span><span>🤖</span></div>
              <div class="text-xs font-semibold text-amber-100/65 truncate">${esc(row.name || 'Robot')}</div>`;
          } else if (row.name) {
            btn.className = `${base} bg-black/30 border-amber-500/15 taken`;
            btn.disabled = true;
            btn.innerHTML = `<div class="flex items-center justify-between text-[10px] uppercase tracking-wider" style="color:${ch.color}">
                <span>${ch.icon} ${ch.name}</span><span>${row.mine ? 'yours' : (row.isHost ? '👑 host' : 'taken')}</span></div>
              <div class="text-xs font-semibold text-amber-100/75 truncate">${row.isHost ? '👑 ' : ''}${esc(row.name)}</div>`;
          } else {
            btn.className = `${base} bg-amber-500/10 hover:bg-amber-500/25 border-amber-400/35 cursor-pointer`;
            btn.innerHTML = `<div class="flex items-center justify-between text-[10px] uppercase tracking-wider font-bold" style="color:${ch.color}">
                <span>${ch.icon} ${ch.name}</span><span>OPEN</span></div>
              <div class="text-sm font-bold text-amber-100">Choose</div>`;
            btn.dataset.seat = String(row.seat);
            btn.addEventListener('click', () => {
              grid.querySelectorAll('.seat-btn').forEach((b) => b.classList.remove('mine'));
              btn.classList.add('mine');
              State.chosenSeat = row.seat;
            });
            if (State.chosenSeat === row.seat) {
              btn.classList.add('mine');
            }
          }
          grid.appendChild(btn);
        });

        $('seat-availability').textContent = free.length
          ? `${free.length} character${free.length === 1 ? '' : 's'} available`
          : 'All characters taken';

        const canJoin = info.phase === 'lobby' && free.length > 0;
        $('join-btn').classList.toggle('hidden', !canJoin);
        $('join-btn').disabled = !canJoin;
        $('join-btn').innerHTML = isAddingLocal
          ? '<span>➕</span> Add Local Character'
          : '<span>🐪</span> Join as Character';

        // Anyone with the link who missed a spot (or arrives mid-race) can watch!
        const canWatch = !isAddingLocal && (info.phase !== 'lobby' || free.length === 0);
        const watchBtn = $('watch-btn');
        watchBtn.classList.toggle('hidden', !canWatch);
        watchBtn.onclick = async () => {
          stopPickerPoll();
          try {
            const view = await api('api/join', {
              method: 'POST',
              body: { name: 'Spectator', spectate: true, token: shareToken(), tableId: State.tableId }
            });
            State.tableId = view.tableId;
            startHeartbeat();
            enterTable(view);
          } catch (err) {
            $('join-error').textContent = err.message;
            $('join-error').classList.remove('hidden');
          }
        };

        $('cancel-add-local-btn').classList.toggle('hidden', !isAddingLocal);
        if (!isLiveUpdate) $('join-error').classList.add('hidden');
        setConn('Live', true);
      }

      async function joinTable() {
        const chosen = State.chosenSeat;
        const name = $('player-name-input').value.trim() || characterOf(chosen || 0).name;
        if (!State.addingLocal) localStorage.setItem('camelup_v2_name', name);
        $('join-btn').disabled = true;
        try {
          const tok = State.inviteToken || shareToken();
          const view = await api('api/join', {
            method: 'POST',
            body: {
              name,
              seat: chosen,
              token: tok,
              tableId: State.tableId,
              addLocal: !!State.addingLocal
            }
          });
          stopPickerPoll();
          State.addingLocal = false;
          State.tableId = view.tableId;
          if (view.shareToken) setUrlToken(view.shareToken);
          startHeartbeat();
          enterTable(view);
          showToast(`${name} joined as ${characterOf(chosen || 0).name}!`, 'success');
        } catch (err) {
          $('join-error').textContent = err.message;
          $('join-error').classList.remove('hidden');
          $('join-btn').disabled = false;
          // Refresh picker immediately in case another player grabbed that character simultaneously
          try {
            const fresh = await api(`api/table?t=${encodeURIComponent(State.inviteToken || shareToken())}`);
            renderCharacterPicker(fresh, !!State.addingLocal, true);
          } catch { /* ignore */ }
        }
      }

      function startHeartbeat() {
        if (State.heartbeat) return;
        const beat = () => {
          if (!State.tableId) return;
          api('api/heartbeat', { method: 'POST', body: { tableId: State.tableId } }).catch(() => {});
        };
        beat();
        State.heartbeat = setInterval(beat, 5000);
      }

      function enterTable(view) {
        State.tableId = view.tableId;
        if (view.shareToken) setUrlToken(view.shareToken);
        render(view);
        connect();
      }

      /* ===================================================================
         LONG POLLING & ACTIONS
         =================================================================== */
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      let tablePollGen = 0;

      function stopTablePoll() {
        tablePollGen += 1;
        State.polling = false;
      }

      function connect() {
        const myGen = ++tablePollGen;
        State.polling = true;
        pollLoop(myGen);
      }

      async function pollLoop(myGen) {
        if (myGen !== tablePollGen || !State.polling || !State.tableId) {
          if (myGen === tablePollGen) State.polling = false;
          return;
        }
        const polledTableId = State.tableId;
        try {
          const since = State.view && State.view.tableId === polledTableId ? State.view.seq : 0;
          const view = await api(`api/poll?table=${encodeURIComponent(polledTableId)}&since=${since}`);
          if (myGen !== tablePollGen || State.tableId !== polledTableId) return;
          if (view && (view.seq > since || view.phase !== (State.view && State.view.phase))) {
            render(view);
          } else if (view && view.seq === since && view.phase !== 'lobby') {
            render(view);
          }
          setConn('Live', true);
        } catch (err) {
          if (myGen !== tablePollGen || State.tableId !== polledTableId) return;
          if (err.status === 401 || err.status === 403) {
            State.polling = false;
            setConn('Access ended', false);
            showToast(err.message, 'error');
            if (State.inviteToken) openTokenEntry(State.inviteToken);
            else showBaseEntry();
            return;
          }
          setConn('Reconnecting…', false);
          await sleep(1200);
        }
        if (myGen === tablePollGen) setTimeout(() => pollLoop(myGen), 50);
      }

      async function refresh() {
        if (!State.tableId) return;
        try { render(await api(`api/state?table=${encodeURIComponent(State.tableId)}`)); }
        catch { setConn('Disconnected', false); }
      }

      async function act(action) {
        if (State.busy || !State.view) return;
        closeInlineTray();
        State.busy = true;
        updateActionButtons();
        try {
          const view = await api('api/action', {
            method: 'POST',
            body: { tableId: State.tableId, action, expectedSeq: State.view.seq }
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

      /* Direct 3D Board Click Handler (zero dialog boxes!) */
      function handleBoardClick(hit) {
        if (!State.view || (State.replay && State.replay.active)) return;
        const st = State.view.state;
        if (!isMyTurn(st) || State.busy) return;

        if (hit.kind === 'space' && State.inlineMode === 'desert') {
          act({ type: 'DESERT_TILE', spaceIdx: hit.spaceIdx, tileType: State.desertType });
          return;
        }
        if (hit.kind === 'desertTile') {
          const me = myPlayer(st);
          if (me && hit.ownerId === me.id) {
            // Clicking your own placed Cheer/Boo tile opens the move/flip picker!
            State.desertType = hit.tileType === 'mirage' ? 'mirage' : 'oasis';
            if (State.inlineMode !== 'desert') openInlineDesert();
          } else {
            const owner = (st.players || []).find((pl) => pl.id === hit.ownerId);
            const kindLabel = hit.tileType === 'oasis' ? '📣 Cheer (+1)' : '👎 Boo (−1)';
            showToast(`${owner ? owner.name : 'Player'}'s ${kindLabel} on S${hit.spaceIdx + 1} (+1💰 when stepped on)`, 'info');
          }
          return;
        }
        if (hit.kind === 'pyramid') {
          act({ type: 'SHAKE' });
          return;
        }
        if (hit.kind === 'legBet' && hit.camelId) {
          const pile = st.legTiles[hit.camelId] || [];
          if (pile.length) act({ type: 'LEG_BET', camelId: hit.camelId });
          else showToast(`No ${camelOf(hit.camelId).name} leg bets left.`, 'error');
        }
      }

      /* ===================================================================
         MAIN RENDER + SEQUENTIAL 3D ANIMATION QUEUE
         =================================================================== */
      function render(view) {
        State.view = view;
        if (State.replay && State.replay.active) return;

        const st = view.state;
        if (st.phase === 'lobby') {
          if (!State.addingLocal && State.renamingSeat === null) showLobby(view);
          return;
        }

        State.addingLocal = false;
        State.renamingSeat = null;
        State.pendingRenameCommit = null;
        stopPickerPoll();
        $('token-gate-overlay').classList.add('hidden');
        $('token-gate-overlay').classList.remove('flex');
        const hud = $('game-hud');
        hud.classList.remove('hidden');
        hud.classList.add('flex');
        Scene3D.orbit.autoRotate = false;

        if (!State.sceneReady) {
          State.sceneReady = true;
          State.finishedShown = st.phase === 'finished';

          // Check if the race just started with a series of CAMEL_PLACED setup events — animate them!
          const recent = view.recentEvents || [];
          const startIdx = recent.map((e) => e.type).lastIndexOf('GAME_STARTED');
          const afterStart = startIdx !== -1 ? recent.slice(startIdx + 1) : [];
          const hasPlacementSeries = afterStart.some((e) => e.type === 'CAMEL_PLACED');
          const hasOnlySetupSinceStart = hasPlacementSeries && afterStart.every((e) => e.type === 'CAMEL_PLACED' || e.type === 'PLAYER_RENAMED');
          const shouldAnimateOpening = st.phase === 'playing' && hasPlacementSeries && (State.wasInLobby || hasOnlySetupSinceStart);
          State.wasInLobby = false;

          if (shouldAnimateOpening) {
            const startEv = recent[startIdx];
            // Snap scene to the clean post-GAME_STARTED empty track, then play each CAMEL_PLACED event in order!
            const emptyStacks = Array.from({ length: 16 }, () => []);
            const playersWithPresence = mergePresence(st.players, view ? view.players : []);
            State.visualStacks = emptyStacks.map((a) => [...a]);
            State.visualFinishRunoff = [[], [], []];
            State.visualCrazyRunoff = [[], [], []];
            State.prevLeaderboardRanks = {};
            State.rankDeltas = {};
            State.visualPlayers = JSON.parse(JSON.stringify(playersWithPresence));
            State.visualDesertTiles = {};
            State.visualLegTiles = { blue: [5,3,2,2], green: [5,3,2,2], yellow: [5,3,2,2], purple: [5,3,2,2], red: [5,3,2,2] };
            State.visualTickets = 5;
            State.visualDice = [];
            State.visualWinnerBets = 0;
            State.visualLoserBets = 0;
            State.setupDieSlot = 0;
            State.setupAnimating = true;

            Scene3D.clearFlights();
            Scene3D.syncCamels(State.visualStacks, true);
            Scene3D.syncTickets(5);
            Scene3D.syncRolledDice([]);
            Scene3D.syncDesertTiles({}, playersWithPresence);
            Scene3D.syncLegBetStacks(State.visualLegTiles);
            Scene3D.syncFinishPiles(0, 0);
            Scene3D.syncPlayers(playersWithPresence, st.currentPlayerIdx, 'playing', {}, st.hostSid);

            State.lastAnimatedSeq = startEv.seq;
            afterStart.forEach((ev) => {
              State.lastAnimatedSeq = Math.max(State.lastAnimatedSeq, ev.seq);
              State.animQueue.push({ ev, view });
            });
            drainAnimQueue();
            renderHud(st, view);
            updateActionButtons();
            return;
          }

          // Rejoining an ongoing or finished race: snap board cleanly without replaying old history
          State.lastAnimatedSeq = view.seq;
          snapSceneToState(st, view);
          renderHud(st, view);
          updateActionButtons();
          return;
        }

        // Enqueue every new event since lastAnimatedSeq so ZERO animations are ever skipped!
        const incoming = (view.recentEvents || []).filter((ev) => ev.seq > State.lastAnimatedSeq);
        if (incoming.length) {
          incoming.forEach((ev) => {
            State.lastAnimatedSeq = Math.max(State.lastAnimatedSeq, ev.seq);
            State.animQueue.push({ ev, view });
          });
          drainAnimQueue();
        } else {
          // No new gameplay events (e.g. presence heartbeat update): sync player orbs/HUD immediately
          if (!State.animating) snapSceneToState(st, view);
          renderHud(st, view);
        }
        updateActionButtons();
      }

      function syncVisualMirror(st, { view = null, instantCamels = true } = {}) {
        const finished = st.phase === 'finished';
        const playersWithPresence = mergePresence(st.players || [], view ? view.players : []).map((p) => (
          finished ? { ...p, raceCardsLeft: 5, legBets: [], pyramidTickets: 0 } : p
        ));
        State.visualStacks = (st.stacks || Array.from({ length: 16 }, () => [])).map((a) => [...a]);
        State.visualFinishRunoff = (st.finishRunoff || [[], [], []]).map((a) => [...a]);
        State.visualCrazyRunoff = (st.crazyRunoff || [[], [], []]).map((a) => [...a]);
        State.visualPlayers = JSON.parse(JSON.stringify(playersWithPresence));
        State.visualDesertTiles = finished ? {} : JSON.parse(JSON.stringify(st.desertTiles || {}));
        State.visualLegTiles = finished
          ? { blue: [5, 3, 2, 2], green: [5, 3, 2, 2], yellow: [5, 3, 2, 2], purple: [5, 3, 2, 2], red: [5, 3, 2, 2] }
          : JSON.parse(JSON.stringify(st.legTiles || {}));
        State.visualTickets = finished ? 5 : (st.pyramidTicketsLeft == null ? 5 : st.pyramidTicketsLeft);
        State.visualDice = JSON.parse(JSON.stringify(st.rolledDiceHistory || []));
        State.visualWinnerBets = finished ? 0 : (st.overallWinnerBets || []).length;
        State.visualLoserBets = finished ? 0 : (st.overallLoserBets || []).length;

        Scene3D.syncCamels(State.visualStacks, instantCamels, State.visualFinishRunoff, State.visualCrazyRunoff);
        Scene3D.syncTickets(State.visualTickets);
        Scene3D.syncRolledDice(State.visualDice);
        Scene3D.syncDesertTiles(State.visualDesertTiles, State.visualPlayers);
        Scene3D.syncLegBetStacks(State.visualLegTiles);
        Scene3D.syncFinishPiles(State.visualWinnerBets, State.visualLoserBets);
        if (State.visualPlayers.length) {
          Scene3D.syncPlayers(State.visualPlayers, st.currentPlayerIdx, st.phase, State.visualDesertTiles, st.hostSid);
        } else {
          Scene3D.syncLobbySeats(st.seats || [], st.hostSid);
        }
      }

      function snapSceneToState(st, view) {
        syncVisualMirror(st, { view, instantCamels: true });
      }

      function mergePresence(statePlayers, viewPlayers) {
        return (statePlayers || []).map((p) => {
          const live = (viewPlayers || []).find((x) => x.id === p.id);
          return { ...p, connected: p.isAI ? true : (live ? live.connected !== false : true) };
        });
      }

      function findCamelIn(stacks, camelId) {
        for (let s = 0; s < 16; s++) {
          const idx = (stacks[s] || []).indexOf(camelId);
          if (idx !== -1) return { space: s, height: idx };
        }
        return null;
      }

      const ANIMATED_EVENT_TYPES = new Set([
        'CAMEL_PLACED', 'PYRAMID_SHAKEN', 'LEG_BET_TAKEN', 'DESERT_TILE_PLACED',
        'RACE_BET_PLACED', 'LEG_SCORED', 'LEG_STARTED', 'PLAYER_RENAMED', 'RACE_SCORED'
      ]);

      /* Plays a single gameplay event in 3D — shared by BOTH live play and 3D Replay! */
      async function animateSingleEvent(ev, ctx = {}) {
        const p = ev.payload || {};
        const players = State.visualPlayers || [];
        const hostSid = ctx.hostSid != null ? ctx.hostSid : (State.view ? State.view.state.hostSid : null);
        const curIdx = ctx.currentPlayerIdx != null ? ctx.currentPlayerIdx : (State.view ? State.view.state.currentPlayerIdx : 0);
        const isReplay = ctx.mode === 'replay';
        const isCancelled = () => (ctx.isCancelled ? ctx.isCancelled() : !!(State.replay && State.replay.active));
        const findPl = (pid) => players.find((x) => x.id === pid);
        const setBanner = (text) => {
          if (isReplay) {
            const el = $('replay-bar-summary');
            if (el) el.textContent = text;
          } else {
            const banner = $('turn-banner-text');
            if (banner) banner.textContent = text;
          }
        };
        const syncBoardStats = (phase = 'playing') => {
          if (ctx.onPlayersUpdated) ctx.onPlayersUpdated(players, phase);
          if (!isReplay && State.view) {
            renderScoreboard(State.visualStacks, players, curIdx, phase, hostSid);
          }
        };

        // If opening setup dice were still sitting on the rug and a non-placement event starts, clear them cleanly
        if (ev.type !== 'CAMEL_PLACED' && State.setupAnimating) {
          State.setupDieSlot = 0;
          State.setupAnimating = false;
          Scene3D.syncRolledDice(State.visualDice || []);
        }

        if (ev.type === 'CAMEL_PLACED') {
          State.setupAnimating = true;
          const def = camelOf(p.camelId);
          setBanner(`${p.isCrazy ? '🤪' : '🎲'} Setup: ${def.name} rolled ${p.steps} → Space ${(p.spaceIdx || 0) + 1}`);
          SoundFX.playDice();
          for (let s = 0; s < 16; s++) {
            const idx = (State.visualStacks[s] || []).indexOf(p.camelId);
            if (idx !== -1) State.visualStacks[s].splice(idx, 1);
          }
          const spIdx = Math.max(0, Math.min(15, Number(p.spaceIdx) || 0));
          State.visualStacks[spIdx].push(p.camelId);
          const heightIdx = State.visualStacks[spIdx].length - 1;
          const slotIdx = State.setupDieSlot || 0;
          State.setupDieSlot = slotIdx + 1;

          await Scene3D.animateCamelPlacement({
            camelId: p.camelId,
            isCrazy: !!p.isCrazy,
            steps: p.steps || 1,
            spaceIdx: spIdx,
            heightIdx,
            dieColorHex: p.dieColorHex,
            slotIdx
          });
          if (isCancelled()) return;
          Scene3D.syncCamels(State.visualStacks, false);
          syncBoardStats('playing');

          // Once the last CAMEL_PLACED in the opening series finishes, clear the setup dice off the rug!
          if (!ctx.keepSetupDice && (!ctx.nextEv || ctx.nextEv.type !== 'CAMEL_PLACED')) {
            await Scene3D.cancellablePause(320);
            if (isCancelled()) return;
            State.setupDieSlot = 0;
            State.setupAnimating = false;
            Scene3D.syncRolledDice([]);
          }
        } else if (ev.type === 'PYRAMID_SHAKEN') {
          const actor = findPl(p.playerId);
          const seat = actor ? (actor.seat != null ? actor.seat : actor.index) : 0;
          const slotIdx = State.visualDice.length;

          State.visualTickets = Math.max(0, State.visualTickets - 1);
          Scene3D.syncTickets(State.visualTickets);
          SoundFX.playDice();
          await Scene3D.animatePyramidRoll({
            playerSeat: seat,
            dieColorHex: p.dieColorHex,
            steps: p.steps,
            slotIdx
          });
          if (isCancelled()) return;
          State.visualDice.push({ colorHex: p.dieColorHex, value: p.steps, camelId: p.camelId });
          if (actor) actor.pyramidTickets = (actor.pyramidTickets || 0) + 1;
          Scene3D.syncPlayers(players, curIdx, 'playing', State.visualDesertTiles, hostSid);

          // Compute exact space-by-space path on our visualStacks mirror
          const loc = findCamelIn(State.visualStacks, p.camelId);
          if (loc) {
            const startSpace = loc.space;
            const moving = State.visualStacks[startSpace].splice(loc.height);
            const dir = p.isCrazy ? -1 : 1;
            const waypoints = [startSpace];
            let dest = startSpace + dir * p.steps;
            let tileHit = null;
            let landUnder = false;

            const stepTo = (target) => {
              const cl = Math.max(-3, Math.min(18, target));
              let cur = waypoints[waypoints.length - 1];
              const sd = cl >= cur ? 1 : -1;
              while (cur !== cl) { cur += sd; waypoints.push(cur); }
            };

            const placeVisual = (space, onTop) => {
              if (!Array.isArray(State.visualFinishRunoff)) State.visualFinishRunoff = [[], [], []];
              if (!Array.isArray(State.visualCrazyRunoff)) State.visualCrazyRunoff = [[], [], []];
              if (space >= 16) {
                State.visualFinishRunoff[Math.min(2, space - 16)].push(...moving);
              } else if (space < 0) {
                State.visualCrazyRunoff[Math.min(2, -1 - space)].push(...moving);
              } else if (onTop) {
                State.visualStacks[space].push(...moving);
              } else {
                State.visualStacks[space].unshift(...moving);
              }
            };

            if (!p.isCrazy && dest >= 16) {
              const over = Math.min(18, dest);
              stepTo(over);
              placeVisual(over, true);
            } else if (p.isCrazy && dest < 0) {
              const under = Math.max(-3, dest);
              stepTo(under);
              placeVisual(under, true);
            } else {
              stepTo(dest);
              const tile = State.visualDesertTiles[dest];
              if (tile) {
                const owner = findPl(tile.playerId);
                if (owner) owner.coins = (owner.coins || 0) + 1;
                tileHit = { space: dest, type: tile.type, ownerId: tile.playerId };
                if (tile.type === 'oasis') {
                  const nxt = dest + dir;
                  if (!p.isCrazy && nxt >= 16) {
                    const over = Math.min(18, nxt);
                    stepTo(over);
                    placeVisual(over, true);
                  } else if (p.isCrazy && nxt < 0) {
                    const under = Math.max(-3, nxt);
                    stepTo(under);
                    placeVisual(under, true);
                  } else {
                    waypoints.push(nxt);
                    placeVisual(nxt, true);
                  }
                } else {
                  // Boo / Mirage: hop BACK 1 space and tuck UNDERNEATH!
                  landUnder = true;
                  const back = dest - dir;
                  if (back < 0) {
                    const under = Math.max(-3, back);
                    stepTo(under);
                    placeVisual(under, true);
                    landUnder = false;
                  } else if (back > 15) {
                    const over = Math.min(18, back);
                    stepTo(over);
                    placeVisual(over, true);
                    landUnder = false;
                  } else {
                    waypoints.push(back);
                    placeVisual(back, false);
                  }
                }
              } else {
                placeVisual(dest, true);
              }
            }

            Scene3D.syncCamels(State.visualStacks, false, State.visualFinishRunoff, State.visualCrazyRunoff);
            await Scene3D.animateCamelMove({
              movingGroup: moving,
              path: waypoints,
              landUnder,
              tileHit,
              players
            });
            if (isCancelled()) return;
            Scene3D.syncCamels(State.visualStacks, false, State.visualFinishRunoff, State.visualCrazyRunoff);
            if (tileHit) {
              if (document.hidden) SoundFX.playTile(tileHit.type === 'oasis', 'hit');
              Scene3D.syncPlayers(players, curIdx, 'playing', State.visualDesertTiles, hostSid);
            }
            syncBoardStats('playing');
          }
        } else if (ev.type === 'LEG_BET_TAKEN') {
          const actor = findPl(p.playerId);
          const seat = actor ? (actor.seat != null ? actor.seat : actor.index) : 0;
          SoundFX.playCard();
          if (State.visualLegTiles && State.visualLegTiles[p.camelId] && State.visualLegTiles[p.camelId].length) {
            State.visualLegTiles[p.camelId].shift();
          }
          Scene3D.syncLegBetStacks(State.visualLegTiles || {});
          await Scene3D.animateLegBet({ playerSeat: seat, camelId: p.camelId, value: p.value });
          if (isCancelled()) return;
          if (actor) {
            actor.legBets = actor.legBets || [];
            actor.legBets.push({ camelId: p.camelId, value: p.value });
          }
          Scene3D.syncPlayers(players, curIdx, 'playing', State.visualDesertTiles, hostSid);
          syncBoardStats('playing');
        } else if (ev.type === 'DESERT_TILE_PLACED') {
          const actor = findPl(p.playerId);
          const seat = actor ? (actor.seat != null ? actor.seat : actor.index) : 0;
          let fromSpaceIdx = null;
          Object.keys(State.visualDesertTiles).forEach((k) => {
            if (State.visualDesertTiles[k].playerId === p.playerId) {
              fromSpaceIdx = Number(k);
              delete State.visualDesertTiles[k];
            }
          });
          if (fromSpaceIdx !== null) {
            Scene3D.syncDesertTiles(State.visualDesertTiles, players);
          }
          SoundFX.playTile(p.tileType === 'oasis', 'place');
          await Scene3D.animateDesertTile({ playerSeat: seat, spaceIdx: p.spaceIdx, fromSpaceIdx, tileType: p.tileType });
          if (isCancelled()) return;
          State.visualDesertTiles[p.spaceIdx] = { playerId: p.playerId, type: p.tileType };
          Scene3D.syncDesertTiles(State.visualDesertTiles, players);
          Scene3D.syncPlayers(players, curIdx, 'playing', State.visualDesertTiles, hostSid);
        } else if (ev.type === 'RACE_BET_PLACED') {
          const actor = findPl(p.playerId);
          const seat = actor ? (actor.seat != null ? actor.seat : actor.index) : 0;
          SoundFX.playCard();
          if (actor) actor.raceCardsLeft = Math.max(0, (actor.raceCardsLeft == null ? 5 : actor.raceCardsLeft) - 1);
          Scene3D.syncPlayers(players, curIdx, 'playing', State.visualDesertTiles, hostSid);
          await Scene3D.animateRaceBet({ playerSeat: seat, betType: p.betType });
          if (isCancelled()) return;
          if (p.betType === 'loser') State.visualLoserBets += 1;
          else State.visualWinnerBets += 1;
          Scene3D.syncFinishPiles(State.visualWinnerBets, State.visualLoserBets);
          syncBoardStats('playing');
        } else if (ev.type === 'LEG_SCORED') {
          // Never show the leg summary card — the 3D spotlight ceremony above the pyramid shows every score!
          hideOutcomeBanner();
          let breakdown = p.breakdown;
          if (!Array.isArray(breakdown)) {
            breakdown = players.map((pl) => {
              const items = [];
              const tix = pl.pyramidTickets || 0;
              if (tix > 0) items.push({ kind: 'ticket', count: tix, delta: tix, label: `+${tix}💰` });
              const payRow = (p.payouts || []).find((r) => r.playerId === pl.id);
              (pl.legBets || []).forEach((b) => {
                items.push({ kind: 'legBet', camelId: b.camelId, value: b.value, delta: 0, label: `${camelOf(b.camelId).name} ${b.value}` });
              });
              let dt = null;
              Object.entries(State.visualDesertTiles || {}).forEach(([k, v]) => {
                if (v && v.playerId === pl.id) dt = { spaceIdx: Number(k), type: v.type };
              });
              return { playerId: pl.id, seat: pl.seat, name: pl.name, items, desertTile: dt, net: payRow ? payRow.amount : 0 };
            }).filter((b) => b.items.length || b.desertTile);
          }

          const appliedIds = new Set();
          const inFlightDesertOwners = new Set();
          const tilesForPlayerTrays = () => {
            const merged = { ...State.visualDesertTiles };
            inFlightDesertOwners.forEach((pid) => { merged[`__inflight_${pid}`] = { playerId: pid, type: 'oasis' }; });
            return merged;
          };

          await Scene3D.animateLegScoringBreakdown(breakdown, players, {
            onPlayerStart: (b) => {
              const pl = findPl(b.playerId);
              if (pl) { pl.legBets = []; pl.pyramidTickets = 0; }
              if (b.desertTile && b.desertTile.spaceIdx != null) {
                delete State.visualDesertTiles[b.desertTile.spaceIdx];
                inFlightDesertOwners.add(b.playerId);
                Scene3D.syncDesertTiles(State.visualDesertTiles, players);
              }
              Scene3D.syncPlayers(players, curIdx, 'playing', tilesForPlayerTrays(), hostSid);
              setBanner(`🏜️ Leg ${p.legNumber} Scoring — ${b.name} (${b.net >= 0 ? '+' : '−'}${Math.abs(b.net)}💰)`);
            },
            onPlayerLanded: (b) => {
              appliedIds.add(b.playerId);
              const row = (p.payouts || []).find((r) => r.playerId === b.playerId);
              const pl = findPl(b.playerId);
              if (pl && row) pl.coins = Math.max(0, (pl.coins || 0) + row.amount);
              Scene3D.syncPlayers(players, curIdx, 'playing', tilesForPlayerTrays(), hostSid);
              syncBoardStats('playing');
            },
            onPieceReturned: (piece) => {
              SoundFX.playCard();
              if (piece.kind === 'ticket') {
                State.visualTickets = Math.min(5, (State.visualTickets || 0) + (piece.count || 1));
                Scene3D.syncTickets(State.visualTickets);
              } else if (piece.kind === 'legBet' && piece.camelId) {
                if (!State.visualLegTiles) State.visualLegTiles = { blue: [], green: [], yellow: [], purple: [], red: [] };
                if (!Array.isArray(State.visualLegTiles[piece.camelId])) State.visualLegTiles[piece.camelId] = [];
                if (State.visualLegTiles[piece.camelId].length < 4) {
                  State.visualLegTiles[piece.camelId].push(piece.value);
                  State.visualLegTiles[piece.camelId].sort((a, b) => b - a);
                }
                Scene3D.syncLegBetStacks(State.visualLegTiles);
              } else if (piece.kind === 'desertTile' && piece.playerId) {
                inFlightDesertOwners.delete(piece.playerId);
                Scene3D.syncPlayers(players, curIdx, 'playing', tilesForPlayerTrays(), hostSid);
              }
            },
            playPositive: () => SoundFX.playConfetti(),
            playNegative: () => SoundFX.playCrumble()
          });
          if (isCancelled()) return;

          // Reconcile any remaining payouts/pieces just in case
          (p.payouts || []).forEach((row) => {
            if (appliedIds.has(row.playerId)) return;
            const pl = findPl(row.playerId);
            if (pl) pl.coins = Math.max(0, (pl.coins || 0) + row.amount);
          });
          players.forEach((pl) => { pl.legBets = []; pl.pyramidTickets = 0; });
          State.visualDesertTiles = {};
          Scene3D.syncDesertTiles({}, players);
          Scene3D.syncPlayers(players, curIdx, 'playing', {}, hostSid);
          syncBoardStats('playing');
          await Scene3D.cancellablePause(260);
        } else if (ev.type === 'LEG_STARTED') {
          State.visualTickets = 5;
          State.visualDice = [];
          State.visualDesertTiles = {};
          State.visualLegTiles = { blue: [5,3,2,2], green: [5,3,2,2], yellow: [5,3,2,2], purple: [5,3,2,2], red: [5,3,2,2] };
          players.forEach((pl) => { pl.legBets = []; pl.pyramidTickets = 0; });
          Scene3D.syncTickets(5);
          Scene3D.syncRolledDice([]);
          Scene3D.syncDesertTiles({}, players);
          Scene3D.syncLegBetStacks(State.visualLegTiles);
          Scene3D.syncPlayers(players, p.firstPlayerIdx || 0, 'playing', {}, hostSid);
        } else if (ev.type === 'PLAYER_RENAMED') {
          const target = players.find((x) => x.seat === p.seat);
          if (target && p.name) target.name = p.name;
          Scene3D.syncPlayers(players, curIdx, 'playing', State.visualDesertTiles, hostSid);
          syncBoardStats('playing');
        } else if (ev.type === 'RACE_SCORED') {
          // No score card popup for final winner/loser scoring — animate every bet card above the pyramid!
          hideOutcomeBanner();
          SoundFX.playFanfare();
          const breakdown = Array.isArray(p.breakdown) ? p.breakdown : [];
          const appliedTotals = {};

          if (breakdown.length) {
            await Scene3D.animateFinalScoringBreakdown(breakdown, players, {
              onCardStart: (b) => {
                if (b.betType === 'loser') State.visualLoserBets = Math.max(0, (State.visualLoserBets || 0) - 1);
                else State.visualWinnerBets = Math.max(0, (State.visualWinnerBets || 0) - 1);
                Scene3D.syncFinishPiles(State.visualWinnerBets, State.visualLoserBets);
                const role = b.betType === 'loser' ? '🐢 Loser Bet' : '🥇 Winner Bet';
                setBanner(`🏆 Final Scoring — ${b.name} (${role}: ${camelOf(b.camelId).name} ${b.delta >= 0 ? '+' : '−'}${Math.abs(b.delta)}💰)`);
              },
              onCardLanded: (b) => {
                appliedTotals[b.playerId] = (appliedTotals[b.playerId] || 0) + b.delta;
                const pl = findPl(b.playerId);
                if (pl) {
                  pl.coins = Math.max(0, (pl.coins || 0) + b.delta);
                }
                Scene3D.syncPlayers(players, curIdx, 'finished', {}, hostSid);
                syncBoardStats('finished');
              },
              onCardReturned: (b) => {
                SoundFX.playCard();
                const pl = findPl(b.playerId);
                if (pl) {
                  pl.raceCardsLeft = Math.min(5, (pl.raceCardsLeft || 0) + 1);
                }
                Scene3D.syncPlayers(players, curIdx, 'finished', {}, hostSid);
                syncBoardStats('finished');
              },
              playPositive: () => SoundFX.playConfetti(),
              playNegative: () => SoundFX.playCrumble()
            });
            if (isCancelled()) return;
          }

          // Reconcile any residual payout difference (e.g. legacy events without breakdown)
          (p.payouts || []).forEach((row) => {
            const rem = row.amount - (appliedTotals[row.playerId] || 0);
            if (!rem) return;
            const pl = findPl(row.playerId);
            if (pl) pl.coins = Math.max(0, (pl.coins || 0) + rem);
          });
          players.forEach((pl) => { pl.raceCardsLeft = 5; });
          State.visualWinnerBets = 0;
          State.visualLoserBets = 0;
          Scene3D.syncFinishPiles(0, 0);
          Scene3D.syncPlayers(players, curIdx, 'finished', {}, hostSid);
          syncBoardStats('finished');
        }
      }

      /* Plays every queued event sequentially in 3D — including 1-step mirage round trips,
       * stacked camel carrying, boo sliding underneath, flying tickets, flying bet cards,
       * flying desert tiles, and coin payouts! */
      async function drainAnimQueue() {
        if (State.animating) return;
        State.animating = true;
        try {
          while (State.animQueue.length) {
            if (State.replay && State.replay.active) { State.animQueue = []; break; }
            const { ev } = State.animQueue.shift();
            const nextEv = State.animQueue[0] && State.animQueue[0].ev;
            await animateSingleEvent(ev, {
              mode: 'live',
              currentPlayerIdx: State.view ? State.view.state.currentPlayerIdx : 0,
              hostSid: State.view ? State.view.state.hostSid : null,
              nextEv,
              isCancelled: () => !!(State.replay && State.replay.active)
            });
          }
        } finally {
          State.animating = false;
          // Reconcile exact authoritative server state once all queued animations finish!
          if (State.view && State.view.state.phase !== 'lobby' && !(State.replay && State.replay.active)) {
            snapSceneToState(State.view.state, State.view);
            renderHud(State.view.state, State.view);
            updateActionButtons();
          }
        }
      }

      /* ===================================================================
         LOBBY RENDERING
         =================================================================== */
      function showLobby(view) {
        const st = view.state;
        State.finishedShown = false;
        State.sceneReady = false;
        State.wasInLobby = true;
        State.animQueue = [];
        State.animating = false;
        closeInlineTray();
        hideOutcomeBanner();

        $('game-hud').classList.add('hidden');
        $('game-hud').classList.remove('flex');
        $('token-gate-overlay').classList.remove('hidden');
        $('token-gate-overlay').classList.add('flex');
        $('gate-base-view').classList.add('hidden');
        $('gate-join-view').classList.add('hidden');
        $('gate-lobby-view').classList.remove('hidden');
        $('toggle-peek-btn').classList.remove('hidden');

        Scene3D.orbit.autoRotate = true;
        const hasAnyCamel = (st.stacks || []).some((a) => a && a.length);
        const lobbyStacks = hasAnyCamel ? st.stacks : [
          ['blue', 'green'], ['yellow'], ['purple', 'red'], [], [], [], [], [],
          [], [], [], [], [], [], ['black'], ['white']
        ];
        Scene3D.syncCamels(lobbyStacks, true);
        Scene3D.syncDesertTiles({}, []);
        Scene3D.syncRolledDice([]);
        Scene3D.syncTickets(5);
        Scene3D.syncLobbySeats(st.seats, st.hostSid);

        $('gate-subtitle').textContent = `${st.label || 'Table'} — Lobby`;
        $('lobby-table-name').textContent = st.label || 'Table seats';
        setConn('Lobby', true);

        const isHost = view.you.isHost;
        const maxSeats = 5;
        const list = $('lobby-seats');
        list.innerHTML = '';
        const hostSid = st.hostSid;
        const hostSeatNum = primaryHostSeat(st.seats, hostSid);

        const sortedSeats = st.seats.slice().sort((a, b) => a.seat - b.seat);
        const hasActionCol = isHost || sortedSeats.some((r) => r.sid && r.sid === view.you.sid);
        const rowCols = hasActionCol ? 'minmax(0, 1fr) 7rem 3.75rem' : 'minmax(0, 1fr) 7rem';

        sortedSeats.forEach((row) => {
          const ch = characterOf(row.seat);
          const live = (view.seats || []).find((x) => x.seat === row.seat);
          const connected = row.kind === 'ai' ? true : (live ? live.connected : false);
          const mine = row.sid && row.sid === view.you.sid;
          const isHostRow = row.kind === 'human' && row.sid && row.seat === hostSeatNum;

          const el = document.createElement('div');
          el.className = 'items-center gap-2 px-3 py-2 rounded-xl border';
          el.style.display = 'grid';
          el.style.gridTemplateColumns = rowCols;
          el.style.borderLeftWidth = '3px';
          el.style.borderLeftColor = ch.color;

          // Column 1: Player / Robot identity (aligned dot + character icon + name)
          const colName = document.createElement('div');
          colName.className = 'flex items-center gap-1.5 min-w-0';

          // Column 2: Role / Status label (straight left-aligned column across every row)
          const colRole = document.createElement('div');
          colRole.className = 'text-[10px] uppercase tracking-wider whitespace-nowrap text-left';

          // Column 3: Row action button (✏️ / revoke / × / empty spacer)
          const colAction = document.createElement('div');
          colAction.className = 'flex items-center justify-end gap-1';

          if (row.kind === 'ai') {
            el.classList.add('bg-sky-500/10', 'border-sky-400/20');
            colName.innerHTML = `<span class="w-1.5 h-1.5 rounded-full shrink-0 bg-sky-400"></span>
              <span class="w-4 text-center shrink-0 text-xs sm:text-sm">${ch.icon}</span>
              <span class="text-xs sm:text-sm text-sky-200 font-medium truncate">${esc(row.name || 'Robot')}</span>
              <span class="text-[10px] opacity-65 shrink-0">(${ch.name})</span>`;
            colRole.classList.add('text-sky-300/75');
            colRole.textContent = '🤖 robot';
          } else if (row.sid) {
            el.classList.add('bg-amber-500/15', 'border-amber-400/25');
            colName.innerHTML = `<span class="w-1.5 h-1.5 rounded-full shrink-0 ${connected ? 'bg-emerald-400' : 'bg-rose-400'}"></span>
              <span class="w-4 text-center shrink-0 text-xs sm:text-sm">${ch.icon}</span>
              <span class="text-xs sm:text-sm font-semibold text-amber-100 truncate">${esc(row.name)}</span>
              <span class="text-[10px] font-normal opacity-65 shrink-0">(${ch.name})</span>`;
            colRole.classList.add(mine ? 'text-emerald-300' : 'text-amber-300/75');
            colRole.textContent = isHostRow ? (mine ? '👑 Host · You' : '👑 Host') : (mine ? 'This screen' : 'Remote');
            if (mine) {
              const editBtn = document.createElement('button');
              editBtn.type = 'button';
              editBtn.className = 'px-1.5 py-0.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 text-[10px]';
              editBtn.textContent = '✏️';
              editBtn.title = 'Rename your character';
              editBtn.onclick = () => openInlineRename(el, row.seat, row.name);
              colAction.appendChild(editBtn);
            }
          } else {
            el.classList.add('bg-black/25', 'border-dashed', 'border-amber-500/25');
            colName.innerHTML = `<span class="w-1.5 h-1.5 rounded-full shrink-0 bg-amber-500/35"></span>
              <span class="w-4 text-center shrink-0 text-xs sm:text-sm">${ch.icon}</span>
              <span class="text-xs sm:text-sm text-amber-200/70 truncate">${ch.name} — open seat</span>`;
            colRole.classList.add('text-amber-300/55');
            colRole.textContent = 'waiting';
          }

          if (isHost && row.sid && row.sid !== view.you.sid) {
            const rv = document.createElement('button');
            rv.type = 'button';
            rv.className = 'px-2 py-0.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 text-[10px]';
            rv.textContent = 'revoke';
            rv.onclick = () => lobbyRevoke(row.seat);
            colAction.appendChild(rv);
          }
          if (isHost && !row.sid) {
            const rm = document.createElement('button');
            rm.type = 'button';
            rm.className = 'px-2 py-0.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 text-xs';
            rm.textContent = '×';
            rm.onclick = () => lobbyRemove(row.seat);
            colAction.appendChild(rm);
          }

          el.appendChild(colName);
          el.appendChild(colRole);
          if (hasActionCol) el.appendChild(colAction);
          list.appendChild(el);
        });

        const humans = st.seats.filter((r) => r.kind === 'human').length;
        const openHumans = st.seats.filter((r) => r.kind === 'human' && !r.sid).length;
        $('lobby-status').textContent = `${st.seats.length}/${maxSeats} seats · ${humans} human · ${st.aiCount} robot${st.aiCount === 1 ? '' : 's'}`;

        // Mixed local + remote: let this screen claim additional open characters!
        const addLocalBtn = $('add-local-player-btn');
        if (addLocalBtn) {
          addLocalBtn.classList.toggle('hidden', openHumans === 0 || view.you.spectating);
        }

        $('lobby-invite-link').value = buildInviteUrl(view.shareToken);
        $('lobby-token-expiry').textContent = view.tokenRevoked ? 'REVOKED' : formatExpiry(view.tokenExpiresAt);
        $('rotate-invite-btn').classList.toggle('hidden', !isHost);
        $('revoke-invite-btn').classList.toggle('hidden', !isHost);

        $('host-controls').classList.toggle('hidden', !isHost);
        $('lobby-waiting').classList.toggle('hidden', isHost);
        if (isHost) {
          const full = st.seats.length >= maxSeats;
          $('add-human-seat').disabled = full;
          $('add-robot-seat').disabled = full;
          const timerSel = $('lobby-timer');
          const seconds = String(st.turnTimeoutSec == null ? 60 : st.turnTimeoutSec);
          if ([...timerSel.options].some((o) => o.value === seconds)) timerSel.value = seconds;
          $('start-game-btn').disabled = st.seats.length < 2;
          $('host-hint').textContent = st.seats.length < 2
            ? 'Add at least 2 seats to start.'
            : `${st.seats.length} seats ready. Share the link above or start now!`;
        }
      }

      async function lobbyAdd(kind) {
        try { render(await api('api/lobby/seat', { method: 'POST', body: { tableId: State.tableId, kind } })); }
        catch (err) { showToast(err.message, 'error'); }
      }

      async function lobbyRemove(seat) {
        try { render(await api('api/lobby/remove', { method: 'POST', body: { tableId: State.tableId, seat } })); }
        catch (err) { showToast(err.message, 'error'); }
      }

      function openInlineRename(rowEl, seat, currentName, onDone = null) {
        State.renamingSeat = seat;
        rowEl.innerHTML = '';
        rowEl.style.display = 'flex';
        rowEl.style.gridTemplateColumns = '';
        rowEl.classList.add('items-center', 'gap-1.5');
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.value = currentName || '';
        inp.maxLength = 16;
        inp.placeholder = 'Enter your name';
        inp.className = 'flex-1 min-w-0 px-2 py-1 rounded-lg bg-stone-950 border border-amber-400/60 text-xs text-amber-100 focus:outline-none';
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'px-2 py-1 rounded-lg bg-emerald-500/35 hover:bg-emerald-500/50 text-emerald-100 text-xs font-semibold shrink-0';
        save.textContent = 'Save';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'px-1.5 py-1 rounded-lg bg-stone-800 hover:bg-stone-700 text-amber-200 text-xs shrink-0';
        cancel.textContent = '✕';

        let submitted = false;
        const finish = (view) => {
          State.renamingSeat = null;
          State.pendingRenameCommit = null;
          if (onDone) onDone(view);
          else if (view) render(view);
          else if (State.view) render(State.view);
        };

        const submit = async () => {
          if (submitted) return;
          submitted = true;
          const next = inp.value.trim();
          if (!next || next === currentName) { finish(null); return; }
          localStorage.setItem('camelup_v2_name', next);
          try {
            const view = await api('api/lobby/rename', { method: 'POST', body: { tableId: State.tableId, seat, name: next } });
            showToast(`Renamed to ${next}`, 'success');
            finish(view);
          } catch (err) {
            showToast(err.message, 'error');
            finish(null);
          }
        };

        State.pendingRenameCommit = submit;
        save.onclick = submit;
        cancel.onclick = () => { submitted = true; finish(null); };
        inp.onkeydown = (e) => {
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') { submitted = true; finish(null); }
        };
        rowEl.append(inp, save, cancel);
        inp.focus();
        inp.select();
      }

      async function lobbyRevoke(seat) {
        try {
          render(await api('api/lobby/revoke', { method: 'POST', body: { tableId: State.tableId, seat } }));
          showToast('Seat access revoked.', 'info');
        } catch (err) { showToast(err.message, 'error'); }
      }

      /* ===================================================================
         IN-GAME HUD (SLIM & NON-OBSCURING)
         =================================================================== */
      function renderHud(st, view) {
        $('hud-leg-num').textContent = st.leg;
        $('hud-dice-left').textContent = st.pyramidTicketsLeft == null ? 5 : st.pyramidTicketsLeft;

        const pills = $('hud-dice-pills');
        pills.innerHTML = '';
        [...RACING_IDS, 'crazy'].forEach((id) => {
          const inPyr = (st.pyramidDice || []).includes(id);
          const dot = document.createElement('span');
          dot.className = `w-2.5 h-2.5 rounded-sm border border-white/40 transition-opacity ${inPyr ? 'opacity-100' : 'opacity-20'}`;
          dot.style.backgroundColor = id === 'crazy' ? '#9ca3af' : camelOf(id).css;
          dot.title = id === 'crazy' ? 'Grey Crazy Die' : `${camelOf(id).name} Die`;
          pills.appendChild(dot);
        });

        // Compact top strip (all full details live physically on the 3D character trays!)
        const strip = $('hud-players-strip');
        strip.innerHTML = '';
        const presence = view.players || [];
        const hostSeatNum = primaryHostSeat(st.players, st.hostSid);

        st.players.forEach((p, idx) => {
          const seat = p.seat != null ? p.seat : idx;
          const ch = characterOf(seat);
          const isCurr = idx === st.currentPlayerIdx && st.phase === 'playing';
          const isMe = p.sid === view.you.sid;
          const isHostPl = !p.isAI && seat === hostSeatNum;
          const live = presence.find((x) => x.id === p.id);
          const connected = p.isAI ? true : (live ? live.connected !== false : true);
          const card = document.createElement('div');
          card.className = `px-2 py-0.5 rounded-xl text-[11px] flex items-center gap-1.5 whitespace-nowrap border transition ${
            isCurr ? 'bg-amber-500/25 border-amber-400 text-amber-100 active-turn-glow' : 'bg-black/30 border-amber-500/15 text-amber-200/80'
          }`;
          card.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${p.isAI ? 'bg-sky-400' : (connected ? 'bg-emerald-400' : 'bg-rose-400')}"></span>
            <span style="color:${ch.color}" class="font-semibold">${isHostPl ? '<span title="Host">👑</span> ' : ''}${ch.icon} ${esc(p.name)}${p.isAI ? '🤖' : ''}${isMe ? '•' : ''}</span>
            <span class="font-mono text-amber-300">${p.coins}💰</span>
            <span class="text-[10px] text-amber-200/65">🎟${p.pyramidTickets || 0}</span>`;
          strip.appendChild(card);
        });

        // ALWAYS-VISIBLE LEFT SCOREBOARD: 1) Camel Race Positions + 2) Player Standings
        const displayStacks = (State.animating && State.visualStacks) ? State.visualStacks : st.stacks;
        const camelOrder = getStandings({ stacks: displayStacks });
        renderScoreboard(displayStacks, mergePresence(st.players, presence), st.currentPlayerIdx, st.phase, st.hostSid);

        // Collapsible right side drawer: Standings + Desert chronicle
        const stand = $('hud-standings');
        stand.innerHTML = '';
        camelOrder.forEach((s, i) => {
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
        log.innerHTML = (st.logs || []).slice(0, 35)
          .map((m) => `<div class="py-0.5 border-b border-amber-500/10 last:border-0">${esc(m)}</div>`)
          .join('');

        // Turn banner + server countdown
        tickCountdown();
        const cur = st.players[st.currentPlayerIdx];
        const banner = $('turn-banner-text');
        const dot = $('turn-indicator-dot');
        if (State.setupAnimating) {
          dot.style.backgroundColor = '#fbbf24';
        } else if (view.you && view.you.spectating) {
          banner.textContent = `👁️ Spectating — ${cur ? `${cur.name}'s turn` : 'race ended'}`;
          dot.style.backgroundColor = '#38bdf8';
        } else if (st.phase === 'finished') {
          const standings = st.finalStandings || [];
          const winners = standings.filter((p) => (p.rank || 1) === 1);
          if (winners.length > 1) {
            banner.textContent = `🏆 ${winners.map((w) => w.name).join(' & ')} Share the Cup (${winners[0].coins}💰)!`;
          } else if (winners.length === 1) {
            banner.textContent = `🏆 ${winners[0].name} Wins the Cup (${winners[0].coins}💰)!`;
          } else {
            banner.textContent = '🏁 Race Complete';
          }
          dot.style.backgroundColor = '#34d399';
          State.wasMyTurn = false;
        } else if (cur) {
          const ch = characterOf(cur.seat != null ? cur.seat : st.currentPlayerIdx);
          const mine = cur.sid === view.you.sid;
          const mySeats = (view.you.seats || []).length;
          if (mine && !State.wasMyTurn && !State.animating) SoundFX.playYourTurn();
          State.wasMyTurn = mine;
          banner.textContent = mine
            ? (mySeats > 1 ? `Your turn — ${ch.icon} ${cur.name} (${ch.name})` : `Your turn (${ch.icon} ${cur.name}) — click board or dock`)
            : `${ch.icon} ${cur.name}${cur.isAI ? ' 🤖' : ''} is choosing…`;
          dot.style.backgroundColor = ch.color;
        }
      }

      function renderScoreboard(stacks, players, currentPlayerIdx, phase, hostSid) {
        const sbPlayers = $('scoreboard-players');
        if (!sbPlayers || State.renamingSeat !== null) return;

        const now = Date.now();
        const hostSeatNum = primaryHostSeat(players, hostSid);
        const mySid = State.view && State.view.you ? State.view.you.sid : null;
        const ranked = (players || [])
          .map((p, idx) => ({ p, idx, seat: p.seat != null ? p.seat : idx }))
          .sort((a, b) => (b.p.coins - a.p.coins) || (a.idx - b.idx));

        // Compute new ranks & detect rank position changes for fly-out / fly-in + +/- change badge!
        let rank = 0;
        let prevCoins = null;
        const newRanks = {};
        const hadBaseline = Object.keys(State.prevLeaderboardRanks || {}).length > 0;
        const freshMoved = new Set();

        const rows = ranked.map((entry, pos) => {
          if (entry.p.coins !== prevCoins) { rank = pos + 1; prevCoins = entry.p.coins; }
          const pid = entry.p.id || String(entry.seat);
          newRanks[pid] = rank;
          if (hadBaseline && State.prevLeaderboardRanks[pid] != null) {
            const diff = State.prevLeaderboardRanks[pid] - rank; // positive = climbed up!
            if (diff !== 0) {
              State.rankDeltas[pid] = { delta: diff, expiresAt: now + 4500 };
              freshMoved.add(pid);
            }
          }
          return { ...entry, rank, pid };
        });

        if (rows.length) {
          State.prevLeaderboardRanks = newRanks;
        }

        // Prune expired delta badges
        Object.keys(State.rankDeltas).forEach((pid) => {
          if (State.rankDeltas[pid].expiresAt <= now) delete State.rankDeltas[pid];
        });

        sbPlayers.innerHTML = '';
        rows.forEach(({ p, idx, seat, rank: r, pid }) => {
          const ch = characterOf(seat);
          const isCurr = idx === currentPlayerIdx && phase === 'playing';
          const isHostPl = !p.isAI && seat === hostSeatNum;
          const isMine = !p.isAI && mySid && p.sid === mySid;
          const connected = p.isAI ? true : (p.connected !== false);
          const deltaInfo = State.rankDeltas[pid];
          const delta = deltaInfo ? deltaInfo.delta : 0;
          const animClass = freshMoved.has(pid) ? (delta > 0 ? 'lb-fly-up' : 'lb-fly-down') : '';

          const deltaBadge = delta > 0
            ? `<span class="px-1.5 py-0.5 rounded-full bg-emerald-500/30 text-emerald-200 border border-emerald-400/50 text-[9px] font-extrabold shrink-0">▲+${delta}</span>`
            : (delta < 0
              ? `<span class="px-1.5 py-0.5 rounded-full bg-rose-500/30 text-rose-200 border border-rose-400/50 text-[9px] font-extrabold shrink-0">▼${delta}</span>`
              : '');

          const row = document.createElement('div');
          row.className = `flex items-center justify-between gap-1 px-2 py-1 rounded-lg border-l-2 ${
            isCurr ? 'bg-amber-500/20' : 'bg-black/30'
          } ${animClass}`;
          row.style.borderLeftColor = ch.color;
          row.innerHTML = `<div class="flex items-center gap-1 min-w-0">
              <span class="text-[10px] font-mono text-amber-300/75 w-4">#${r}</span>
              <span class="w-1.5 h-1.5 rounded-full shrink-0 ${p.isAI ? 'bg-sky-400' : (connected ? 'bg-emerald-400' : 'bg-rose-400')}"></span>
              ${isHostPl ? '<span title="Host" class="text-[10px] shrink-0">👑</span>' : ''}
              <span class="truncate font-semibold" style="color:${ch.color}">${ch.icon} ${esc(p.name)}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              ${deltaBadge}
              ${isMine ? '<button type="button" data-rename="1" title="Rename yourself" class="text-[10px] opacity-75 hover:opacity-100">✏️</button>' : ''}
              <span class="font-mono text-[11px] text-amber-200">${p.coins}💰</span>
            </div>`;
          const rBtn = row.querySelector('[data-rename="1"]');
          if (rBtn) {
            rBtn.onclick = (e) => {
              e.stopPropagation();
              openInlineRename(row, seat, p.name, (view) => {
                if (view) {
                  State.view = view;
                  snapSceneToState(view.state, view);
                  renderHud(view.state, view);
                } else if (State.view) {
                  renderHud(State.view.state, State.view);
                }
              });
            };
          }
          sbPlayers.appendChild(row);
        });
      }

      function getStandings(st) {
        const order = [];
        if (st && Array.isArray(st.finishRunoff)) {
          for (let f = st.finishRunoff.length - 1; f >= 0; f--) {
            const stack = st.finishRunoff[f] || [];
            for (let h = stack.length - 1; h >= 0; h--) {
              if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: 17 + f });
            }
          }
        }
        for (let s = 15; s >= 0; s--) {
          const stack = (st && st.stacks && st.stacks[s]) || [];
          for (let h = stack.length - 1; h >= 0; h--) {
            if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: s + 1 });
          }
        }
        if (st && Array.isArray(st.crazyRunoff)) {
          for (let c = 0; c < st.crazyRunoff.length; c++) {
            const stack = st.crazyRunoff[c] || [];
            for (let h = stack.length - 1; h >= 0; h--) {
              if (RACING_IDS.includes(stack[h])) order.push({ id: stack[h], space: -c });
            }
          }
        }
        return order;
      }

      function updateActionButtons() {
        const view = State.view;
        const st = view && view.state;
        const finished = !!(st && st.phase === 'finished');
        const isHostOrAdmin = !!(view && view.you && (view.you.isHost || view.you.isAdmin));
        const canNewRound = !!(view && view.you && view.you.isHost && view.tokenActive);

        const gDock = $('gameplay-dock');
        const pDock = $('postgame-dock');
        if (gDock && pDock) {
          const showPost = finished && isHostOrAdmin;
          gDock.classList.toggle('hidden', showPost);
          pDock.classList.toggle('hidden', !showPost);
          const nrBtn = $('postgame-new-round-btn');
          if (nrBtn) nrBtn.classList.toggle('hidden', !canNewRound);
        }

        const can = !!(st && isMyTurn(st) && !State.busy && !State.animating);
        ['act-roll', 'act-leg-bet', 'act-desert-tile', 'act-race-bet'].forEach((id) => {
          const el = $(id);
          if (el) el.disabled = !can;
        });
        const tileBtn = $('act-desert-tile');
        if (tileBtn && st) {
          const me = myPlayer(st);
          let placedEntry = null;
          if (me && st.desertTiles) {
            Object.entries(st.desertTiles).forEach(([k, t]) => {
              if (t && t.playerId === me.id) placedEntry = { spaceIdx: Number(k), type: t.type };
            });
          }
          tileBtn.innerHTML = placedEntry
            ? `<span>${placedEntry.type === 'oasis' ? '📣' : '👎'}</span> Move Tile <span class="text-[10px] bg-black/25 px-1.5 py-0.5 rounded">S${placedEntry.spaceIdx + 1}</span>`
            : '<span>📣</span> Cheer / Boo';
        }
        if (!can) closeInlineTray();
      }

      /* ===================================================================
         INLINE NON-OBSCURING ACTION TRAY (NO DIALOG BOXES!)
         =================================================================== */
      function closeInlineTray() {
        State.inlineMode = null;
        const tray = $('inline-action-tray');
        if (tray) tray.classList.add('hidden');
        Scene3D.setPlacementMode(null, null);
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

      function openInlineLegBet() {
        if (State.inlineMode === 'legBet') { closeInlineTray(); return; }
        const st = State.view && State.view.state;
        if (!st) return;
        closeInlineTray();
        State.inlineMode = 'legBet';
        $('inline-tray-title').textContent = '🎟️ Leg Bet (or click any 3D card stack on the board)';
        const body = $('inline-tray-body');
        body.innerHTML = '';

        RACING_IDS.forEach((id) => {
          const def = camelOf(id);
          const pile = st.legTiles[id] || [];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.disabled = pile.length === 0;
          btn.className = 'game-btn flex-1 min-w-[92px] px-2.5 py-1.5 rounded-xl text-xs font-bold text-white flex items-center justify-between gap-1 border border-white/20';
          btn.style.background = `linear-gradient(135deg, ${def.css}, #1c1917)`;
          btn.innerHTML = `<span>${def.name}</span><span class="font-mono bg-black/40 px-1.5 py-0.5 rounded">${pile.length ? `${pile[0]}💰` : '—'}</span>`;
          btn.onclick = () => act({ type: 'LEG_BET', camelId: id });
          body.appendChild(btn);
        });
        $('inline-action-tray').classList.remove('hidden');
      }

      function openInlineDesert() {
        if (State.inlineMode === 'desert') { closeInlineTray(); return; }
        const st = State.view && State.view.state;
        if (!st) return;
        const me = myPlayer(st);
        const myId = me ? me.id : '';
        const valid = validDesertSpaces(st, myId);
        let myTileSpace = null;
        let myTileType = null;
        Object.entries(st.desertTiles || {}).forEach(([k, t]) => {
          if (t && t.playerId === myId) {
            myTileSpace = Number(k);
            myTileType = t.type;
          }
        });

        closeInlineTray();
        State.inlineMode = 'desert';
        $('inline-tray-title').textContent = myTileSpace !== null
          ? `📣 Move or flip your ${myTileType === 'oasis' ? 'Cheer (+1)' : 'Boo (−1)'} tile from S${myTileSpace + 1} — click a glowing space`
          : '📣 Place Cheer (+1) or Boo (−1) — click a glowing space on the 3D board';
        const body = $('inline-tray-body');
        body.innerHTML = '';

        if (!valid.length) {
          body.innerHTML = '<span class="text-xs text-rose-300">No valid empty non-adjacent space right now.</span>';
          $('inline-action-tray').classList.remove('hidden');
          return;
        }

        const spaceChips = [];
        const renderToggle = () => {
          const selectable = valid.filter((s) => !(myTileSpace === s && myTileType === State.desertType));
          Scene3D.setPlacementMode(selectable, State.desertType);
          bOasis.className = State.desertType === 'oasis'
            ? 'px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white border-2 border-emerald-300'
            : 'px-3 py-1.5 rounded-xl text-xs font-bold bg-stone-800 text-emerald-200 border border-emerald-500/30';
          bMirage.className = State.desertType === 'mirage'
            ? 'px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-600 text-white border-2 border-rose-300'
            : 'px-3 py-1.5 rounded-xl text-xs font-bold bg-stone-800 text-rose-200 border border-rose-500/30';
          spaceChips.forEach(({ s, btn }) => {
            const sameNoOp = myTileSpace === s && myTileType === State.desertType;
            btn.disabled = sameNoOp;
            btn.className = sameNoOp
              ? 'px-2 py-1 rounded-lg bg-stone-800/70 text-amber-200/40 font-mono text-[11px] font-bold border border-amber-500/15 cursor-not-allowed'
              : (myTileSpace === s
                ? 'px-2 py-1 rounded-lg bg-sky-500/30 hover:bg-sky-500/50 text-sky-100 font-mono text-[11px] font-bold border border-sky-300/60'
                : 'px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/40 text-amber-100 font-mono text-[11px] font-bold border border-amber-400/30');
            btn.title = sameNoOp ? 'Already placed here with this side' : (myTileSpace === s ? 'Flip side in place' : `Place on S${s + 1}`);
          });
        };

        const bOasis = document.createElement('button');
        bOasis.type = 'button';
        bOasis.textContent = '📣 Cheer (+1)';
        bOasis.onclick = () => { State.desertType = 'oasis'; renderToggle(); };

        const bMirage = document.createElement('button');
        bMirage.type = 'button';
        bMirage.textContent = '👎 Boo (−1)';
        bMirage.onclick = () => { State.desertType = 'mirage'; renderToggle(); };

        body.appendChild(bOasis);
        body.appendChild(bMirage);

        if (myTileSpace !== null && valid.includes(myTileSpace)) {
          const flipTo = myTileType === 'oasis' ? 'mirage' : 'oasis';
          const bFlip = document.createElement('button');
          bFlip.type = 'button';
          bFlip.className = 'px-2.5 py-1.5 rounded-xl text-xs font-bold bg-sky-600/85 hover:bg-sky-500 text-white border border-sky-300/60';
          bFlip.textContent = `🔄 Flip S${myTileSpace + 1} → ${flipTo === 'oasis' ? 'Cheer' : 'Boo'}`;
          bFlip.onclick = () => act({ type: 'DESERT_TILE', spaceIdx: myTileSpace, tileType: flipTo });
          body.appendChild(bFlip);
        }

        const sep = document.createElement('span');
        sep.className = 'w-px h-5 bg-amber-500/25 mx-0.5';
        body.appendChild(sep);

        valid.forEach((s) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = myTileSpace === s ? `S${s + 1}★` : `S${s + 1}`;
          b.onclick = () => act({ type: 'DESERT_TILE', spaceIdx: s, tileType: State.desertType });
          body.appendChild(b);
          spaceChips.push({ s, btn: b });
        });

        renderToggle();
        $('inline-action-tray').classList.remove('hidden');
      }

      function openInlineRaceBet() {
        if (State.inlineMode === 'raceBet') { closeInlineTray(); return; }
        const st = State.view && State.view.state;
        const me = st && myPlayer(st);
        if (!me) return;
        closeInlineTray();
        State.inlineMode = 'raceBet';
        const left = me.raceCardsLeft == null ? 5 : me.raceCardsLeft;
        $('inline-tray-title').textContent = `🏆 Finish Bet — ${left}/5 cards left (duplicates allowed)`;
        const body = $('inline-tray-body');
        body.innerHTML = '';

        if (left <= 0) {
          body.innerHTML = '<span class="text-xs text-rose-300">All 5 finish cards already played!</span>';
          $('inline-action-tray').classList.remove('hidden');
          return;
        }

        const renderToggle = () => {
          bWin.className = State.raceBetType === 'winner'
            ? 'px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 text-stone-950 border-2 border-amber-200'
            : 'px-3 py-1.5 rounded-xl text-xs font-bold bg-stone-800 text-amber-200 border border-amber-500/30';
          bLose.className = State.raceBetType === 'loser'
            ? 'px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-600 text-white border-2 border-purple-300'
            : 'px-3 py-1.5 rounded-xl text-xs font-bold bg-stone-800 text-purple-200 border border-purple-400/30';
        };

        const bWin = document.createElement('button');
        bWin.type = 'button';
        bWin.textContent = '🥇 Winner';
        bWin.onclick = () => { State.raceBetType = 'winner'; renderToggle(); };

        const bLose = document.createElement('button');
        bLose.type = 'button';
        bLose.textContent = '🐢 Loser';
        bLose.onclick = () => { State.raceBetType = 'loser'; renderToggle(); };

        body.appendChild(bWin);
        body.appendChild(bLose);

        const sep = document.createElement('span');
        sep.className = 'w-px h-5 bg-amber-500/25 mx-0.5';
        body.appendChild(sep);

        RACING_IDS.forEach((id) => {
          const def = camelOf(id);
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'game-btn px-2.5 py-1.5 rounded-xl text-xs font-bold text-white border border-white/20';
          b.style.background = `linear-gradient(135deg, ${def.css}, #1c1917)`;
          b.textContent = `🐪 ${def.name}`;
          b.onclick = () => act({ type: 'RACE_BET', camelId: id, betType: State.raceBetType });
          body.appendChild(b);
        });

        renderToggle();
        $('inline-action-tray').classList.remove('hidden');
      }

      /* ===================================================================
         NON-BLOCKING CORNER OUTCOME BANNER (NO CENTER DIALOGS!)
         =================================================================== */
      function hideOutcomeBanner() {
        if (State.outcomeTimeout) { clearTimeout(State.outcomeTimeout); State.outcomeTimeout = null; }
        $('outcome-banner').classList.add('hidden');
      }

      function showRaceOutcome(st, view) {
        if (State.outcomeTimeout) { clearTimeout(State.outcomeTimeout); State.outcomeTimeout = null; }
        const standings = st.finalStandings || [];
        const winners = standings.filter((p) => (p.rank || 1) === 1).map((p) => p.name);
        const title = winners.length > 1
          ? `${winners.join(' & ')} Share the Cup!`
          : `${winners[0] || 'Winner'} Wins the Cup!`;
        const rows = standings.map((p, i) => `#${p.rank || i + 1} ${characterOf(p.seat != null ? p.seat : i).icon} ${p.name}${p.isAI ? ' 🤖' : ''} — ${p.coins}💰`);
        const lines = [...(st.lastOutcomeLines || []), '—', ...rows];

        $('outcome-icon').textContent = '🏆';
        $('outcome-title').textContent = title;
        $('outcome-subtitle').textContent = 'Final Standings (board remains interactive)';
        $('outcome-lines').innerHTML = lines.map((l) => `<div>${esc(l)}</div>`).join('');

        const btn = $('outcome-action-btn');
        const admBtn = $('outcome-admin-btn');
        const isHostOrAdmin = !!(view.you && (view.you.isHost || view.you.isAdmin));
        if (view.you && view.you.isHost && view.tokenActive) {
          btn.classList.remove('hidden');
          btn.textContent = '🐪 Open Table for New Round';
          btn.onclick = async () => {
            try {
              hideOutcomeBanner();
              render(await api('api/reset', { method: 'POST', body: { tableId: State.tableId } }));
            } catch (err) { showToast(err.message, 'error'); }
          };
        } else {
          btn.classList.add('hidden');
        }
        if (isHostOrAdmin) {
          admBtn.classList.remove('hidden');
          admBtn.onclick = () => openAdmin();
        } else {
          admBtn.classList.add('hidden');
        }
        $('outcome-banner').classList.remove('hidden');
      }

      /* ===================================================================
         NON-OBSCURING 3D ADMIN HISTORY SCRUBBER
         =================================================================== */
      let replayReqId = 0;

      function renderReplayStandings(players, hostSid) {
        const rHostSeat = primaryHostSeat(players, hostSid);
        $('replay-standings').innerHTML = (players || []).map((p, i) => {
          const seat = p.seat != null ? p.seat : i;
          const ch = characterOf(seat);
          const h = !p.isAI && seat === rHostSeat ? '👑 ' : '';
          return `<div class="flex justify-between"><span style="color:${ch.color}">${h}${ch.icon} ${esc(p.name)}</span>
            <span class="font-mono">${p.coins}💰 · 🎟${p.pyramidTickets || 0} · 🃏${p.raceCardsLeft == null ? 5 : p.raceCardsLeft}</span></div>`;
        }).join('');
      }

      function updateReplayHudMeta(d) {
        State.replay.seq = d.seq;
        State.replay.last = d.lastSeq;
        State.replay.firstSeq = d.firstSeq || 0;
        State.replay.prunedBefore = d.prunedBefore || 0;
        $('replay-game-id').textContent = d.state.label || d.tableId;
        $('replay-counter').textContent = `${d.seq} / ${d.lastSeq}`;
        $('replay-slider').min = String(d.firstSeq > 1 && d.prunedBefore ? d.firstSeq : 0);
        $('replay-slider').max = String(d.lastSeq);
        $('replay-slider').value = String(d.seq);
        $('replay-meta').textContent = `Leg ${d.state.leg || 1} · Seq ${d.seq} / ${d.lastSeq}${d.prunedBefore ? ` (pruned < ${d.prunedBefore})` : ''}`;
        $('replay-event-type').textContent = d.event ? d.event.type : 'START';
        $('replay-checkpoints-badge').textContent = `${(d.checkpoints || []).length} ckpt`;
        $('replay-bar-summary').textContent = d.event
          ? `#${d.event.seq} ${d.event.type} — ${(d.state.logs && d.state.logs[0]) || ''}`
          : 'Start of log';
        $('replay-event-payload').textContent = d.event ? JSON.stringify(d.event.payload, null, 2) : '{}';
      }

      async function loadReplay(seq) {
        if (!State.replay) return;
        const myReq = ++replayReqId;
        try {
          const d = await api(`api/admin/replay?table=${encodeURIComponent(State.replay.tableId)}&seq=${encodeURIComponent(seq)}`);
          if (!State.replay || myReq !== replayReqId) return;
          if (!Scene3D.ready) Scene3D.init();
          updateReplayHudMeta(d);
          State.replay.lastState = d.state;
          State.setupDieSlot = 0;
          State.setupAnimating = false;
          // Render the FULL 3D board + 3D characters + trays at this exact historical event!
          Scene3D.clearFlights();
          Scene3D.orbit.autoRotate = false;
          renderReplayStandings(d.state.players, d.state.hostSid);
          syncVisualMirror(d.state, { instantCamels: true });
          Scene3D.onResize();
        } catch (err) {
          showToast(err.message, 'error');
          stopReplayPlay();
        }
      }

      function stopReplayPlay({ snap = false } = {}) {
        if (State.replay) {
          State.replay.playing = false;
          State.replay.playGen = (State.replay.playGen || 0) + 1;
        }
        Scene3D.clearFlights();
        State.setupDieSlot = 0;
        State.setupAnimating = false;
        if (snap && State.replay && State.replay.lastState) {
          renderReplayStandings(State.replay.lastState.players, State.replay.lastState.hostSid);
          syncVisualMirror(State.replay.lastState, { instantCamels: true });
        }
        const btn = $('replay-play-btn');
        if (btn) btn.textContent = '▶ Play';
      }

      async function stepReplayAnimated(nextSeq, playGen) {
        if (!State.replay || !State.replay.active || !State.replay.playing || State.replay.playGen !== playGen) return false;
        const myReq = ++replayReqId;
        let d;
        try {
          d = await api(`api/admin/replay?table=${encodeURIComponent(State.replay.tableId)}&seq=${encodeURIComponent(nextSeq)}`);
        } catch (err) {
          showToast(err.message, 'error');
          stopReplayPlay({ snap: true });
          return false;
        }
        if (!State.replay || !State.replay.active || !State.replay.playing || State.replay.playGen !== playGen || myReq !== replayReqId) {
          return false;
        }
        if (!Scene3D.ready) Scene3D.init();
        Scene3D.orbit.autoRotate = false;
        updateReplayHudMeta(d);

        const ev = d.event;
        const canAnimate = !!(ev && ANIMATED_EVENT_TYPES.has(ev.type) && State.replay.lastState);

        if (canAnimate) {
          // Ensure visual mirror matches the pre-event state before playing the event's 3D animation
          if (!State.visualStacks || !State.visualPlayers) {
            syncVisualMirror(State.replay.lastState, { instantCamels: true });
          }
          await animateSingleEvent(ev, {
            mode: 'replay',
            currentPlayerIdx: d.state.currentPlayerIdx,
            hostSid: d.state.hostSid,
            keepSetupDice: ev.type === 'CAMEL_PLACED',
            isCancelled: () => !State.replay || !State.replay.active || !State.replay.playing || State.replay.playGen !== playGen,
            onPlayersUpdated: (pls) => renderReplayStandings(pls, d.state.hostSid)
          });
          if (!State.replay || !State.replay.active || !State.replay.playing || State.replay.playGen !== playGen) {
            State.replay && (State.replay.lastState = d.state);
            return false;
          }
          State.replay.lastState = d.state;
          renderReplayStandings(d.state.players, d.state.hostSid);
          // Reconcile exact authoritative post-event state (keep setup dice on rug while CAMEL_PLACED runs,
          // and keep rebuilt ticket/leg-bet piles after LEG_SCORED until LEG_STARTED/RACE_SCORED!)
          if (ev.type === 'CAMEL_PLACED') {
            State.visualStacks = (d.state.stacks || Array.from({ length: 16 }, () => [])).map((a) => [...a]);
            Scene3D.syncCamels(State.visualStacks, false, d.state.finishRunoff, d.state.crazyRunoff);
          } else if (ev.type !== 'LEG_SCORED') {
            syncVisualMirror(d.state, { instantCamels: false });
          }
          const pauseMs = ev.type === 'CAMEL_PLACED' ? 110 : (ev.type === 'LEG_STARTED' ? 280 : 220);
          const kept = await Scene3D.cancellablePause(pauseMs);
          return !!kept;
        }

        // Structural / lobby / start / reset event: clear any setup dice, snap cleanly, brief beat
        State.setupDieSlot = 0;
        State.setupAnimating = false;
        State.replay.lastState = d.state;
        renderReplayStandings(d.state.players, d.state.hostSid);
        syncVisualMirror(d.state, { instantCamels: true });
        const pauseMs = ev && ev.type === 'GAME_STARTED' ? 350 : 220;
        const kept = await Scene3D.cancellablePause(pauseMs);
        return !!kept;
      }

      async function runReplayLoop(playGen) {
        while (State.replay && State.replay.active && State.replay.playing && State.replay.playGen === playGen) {
          if (State.replay.seq >= State.replay.last) {
            stopReplayPlay({ snap: true });
            break;
          }
          const ok = await stepReplayAnimated(State.replay.seq + 1, playGen);
          if (!ok) break;
        }
      }

      async function toggleReplayPlay() {
        if (!State.replay) return;
        if (State.replay.playing) {
          stopReplayPlay({ snap: true });
          return;
        }
        // If currently at the end of the log, rewind to the start before playing!
        if (State.replay.seq >= State.replay.last && State.replay.last > 0) {
          const startSeq = (State.replay.firstSeq > 1 && State.replay.prunedBefore) ? State.replay.firstSeq : 0;
          await loadReplay(startSeq);
          if (!State.replay || !State.replay.active) return;
        }
        const playGen = (State.replay.playGen || 0) + 1;
        State.replay.playGen = playGen;
        State.replay.playing = true;
        $('replay-play-btn').textContent = '⏸ Pause';
        runReplayLoop(playGen);
      }

      async function openReplayFor(tableId) {
        closeAdmin();
        closeQrModal();
        hideOutcomeBanner();
        stopPickerPoll();
        // Guarantee the 3D scene is initialized, sized, and unobstructed before loading replay!
        if (!Scene3D.ready) Scene3D.init();
        $('token-gate-overlay').classList.add('hidden');
        $('token-gate-overlay').classList.remove('flex');
        $('game-hud').classList.add('hidden');
        $('game-hud').classList.remove('flex');
        $('replay-info-card').classList.add('hidden');
        State.replay = { active: true, tableId, seq: 0, last: 0, firstSeq: 0, prunedBefore: 0, playing: false, playGen: 0, lastState: null };
        $('replay-hud').classList.remove('hidden');
        $('replay-hud').classList.add('flex');
        const rsBtn = $('replay-sound-toggle');
        if (rsBtn) rsBtn.textContent = SoundFX.enabled ? '🔊' : '🔇';
        Scene3D.onResize();
        Scene3D.resetCamera();
        await loadReplay('last');
      }

      function closeReplay() {
        stopReplayPlay();
        $('replay-hud').classList.add('hidden');
        $('replay-hud').classList.remove('flex');
        State.replay = null;
        if (State.view) {
          State.sceneReady = false;
          render(State.view);
        } else {
          showBaseEntry();
        }
      }

      /* ===================================================================
         LARGE QR CODE POP-UP (CLIENT-SIDE SVG — ZERO TOKEN LEAKAGE)
         =================================================================== */
      let activeQrUrl = '';

      function openQrModal(url, title = 'Scan to Join', token = '') {
        if (!url) { showToast('No invitation link available yet.', 'error'); return; }
        activeQrUrl = url;
        $('qr-title').textContent = title || 'Scan to Join';
        $('qr-token-label').textContent = token ? `Token: ${token}` : '';
        $('qr-url-text').textContent = url;

        const wrap = $('qr-svg-wrap');
        wrap.innerHTML = '';
        if (typeof window.qrcode === 'function') {
          const qr = window.qrcode(0, 'M');
          qr.addData(url);
          qr.make();
          const svg = qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
          wrap.innerHTML = svg;
          const svgEl = wrap.querySelector('svg');
          if (svgEl) {
            svgEl.style.width = '100%';
            svgEl.style.height = '100%';
            svgEl.style.display = 'block';
          }
        } else {
          wrap.innerHTML = '<div class="text-stone-800 text-xs p-4">QR generator loading — use Copy Link below.</div>';
        }

        const modal = $('qr-modal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
      }

      function closeQrModal() {
        const modal = $('qr-modal');
        modal.classList.add('hidden');
        modal.classList.remove('flex');
      }

      /* ===================================================================
         ADMIN CONSOLE (MULTI-GAME, TOKENS, TTL, REVOKE, IMPORTANT EVENTS)
         =================================================================== */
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
        $('admin-modal').classList.remove('hidden');
        $('admin-modal').classList.add('flex');
        $('admin-pin-error').classList.add('hidden');
        $('admin-setup-error').classList.add('hidden');
        await refreshAdmin();
      }

      function closeAdmin() {
        $('admin-modal').classList.add('hidden');
        $('admin-modal').classList.remove('flex');
      }

      async function refreshAdmin() {
        try {
          const status = await api('api/admin/status');
          State.admin = !!status.loggedIn;
          if (!status.configured) { showAdminView('admin-setup-view'); return; }
          if (!status.loggedIn) { showAdminView('admin-pin-view'); return; }
          showAdminView('admin-dashboard-view');
          await Promise.all([loadAdminGames(), loadImportantEvents()]);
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
        if (pw !== again) { errEl.textContent = 'Passwords do not match.'; errEl.classList.remove('hidden'); return; }
        try {
          await api('api/admin/setup', { method: 'POST', body: { password: pw } });
          $('admin-setup-password').value = '';
          $('admin-setup-confirm').value = '';
          showToast('Admin password saved (salted scrypt).', 'success');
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
          showToast('Admin password updated.', 'success');
          await loadImportantEvents();
        } catch (err) { showToast(err.message, 'error'); }
      }

      function renderCreateCounts() {
        State.createRobots = Math.min(State.createRobots, State.createSeats - 1);
        $('seats-value').textContent = String(State.createSeats);
        $('robots-value').textContent = String(State.createRobots);
      }

      async function createGame({ joinAsHost }) {
        try {
          const label = $('admin-game-label').value.trim() || `Table ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
          const typedName = $('admin-host-name').value.trim();
          const name = typedName || localStorage.getItem('camelup_v2_name') || 'Explorer';
          const ttlHours = Number($('admin-token-ttl').value);
          const turnTimeoutSec = Number($('admin-turn-timer').value);
          if (joinAsHost && typedName) localStorage.setItem('camelup_v2_name', typedName);

          const res = await api('api/admin/games', {
            method: 'POST',
            body: { label, name: joinAsHost ? name : '', seats: State.createSeats, robots: State.createRobots, ttlHours, turnTimeoutSec, joinAsHost }
          });

          const url = buildInviteUrl(res.shareToken);
          $('admin-game-label').value = '';

          if (joinAsHost && res.view) {
            closeAdmin();
            stopPickerPoll();
            stopTablePoll();
            State.sceneReady = false;
            State.animQueue = [];
            State.animating = false;
            State.tableId = res.tableId;
            setUrlToken(res.shareToken);
            startHeartbeat();
            enterTable(res.view);
            copyText(url, 'Game created! Invite link copied');
          } else {
            await loadAdminGames();
            await loadImportantEvents();
            copyText(url, `Friends link (${res.shareToken}) copied — tap 🐪 Open to join it or 📱 QR to share`);
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      }

      async function loadAdminGames() {
        const { games } = await api('api/admin/games');
        $('admin-games-count').textContent = String(games.length);
        const list = $('admin-games-list');
        list.innerHTML = '';
        $('admin-games-empty').classList.toggle('hidden', games.length > 0);

        games.forEach((g) => {
          const url = buildInviteUrl(g.shareToken);
          const statusBadge = g.tokenRevoked
            ? '<span class="px-1.5 py-0.5 rounded bg-rose-500/25 text-rose-200 text-[10px]">REVOKED</span>'
            : (!g.tokenActive
              ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/25 text-amber-200 text-[10px]">EXPIRED</span>'
              : `<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px]">${g.phase.toUpperCase()} · ${formatExpiry(g.tokenExpiresAt)}</span>`);

          const card = document.createElement('div');
          card.className = 'rounded-xl bg-black/40 border border-amber-500/20 p-3 flex flex-col gap-2';
          card.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="font-semibold text-sm text-amber-100">${esc(g.label)}</span>
                <span class="font-mono text-[11px] text-amber-300/90">${esc(g.shareToken || '—')}</span>
                ${statusBadge}
              </div>
              <span class="text-[10px] text-amber-200/60">${g.seatCount} seats · ${g.aiCount} AI · ${g.seq} ev · ${g.checkpoints} ckpt</span>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              <button data-act="copy" class="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 text-[11px] font-semibold">📋 Copy Link</button>
              <button data-act="qr" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 text-[11px] font-semibold">📱 QR</button>
              <button data-act="open" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 text-[11px] font-semibold">🐪 Open</button>
              <button data-act="history" class="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-200 text-[11px] font-semibold">🎞️ 3D History</button>
              <button data-act="rotate" class="px-2.5 py-1 rounded-lg bg-stone-800 hover:bg-stone-700 text-amber-200 text-[11px]">↻ New Token</button>
              <button data-act="revoke" class="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 text-[11px]">🚫 Revoke Token</button>
              <button data-act="delete" class="px-2.5 py-1 rounded-lg bg-stone-900 hover:bg-rose-900/60 text-rose-300 text-[11px] ml-auto">🗑 Delete</button>
            </div>`;

          card.querySelector('[data-act="copy"]').onclick = () => copyText(url, `${g.label} link`);
          card.querySelector('[data-act="qr"]').onclick = () => openQrModal(url, g.label, g.shareToken);
          card.querySelector('[data-act="open"]').onclick = () => {
            closeAdmin();
            setUrlToken(g.shareToken);
            openTokenEntry(g.shareToken);
          };
          card.querySelector('[data-act="history"]').onclick = () => openReplayFor(g.tableId);
          card.querySelector('[data-act="rotate"]').onclick = async () => {
            try {
              const v = await api('api/lobby/token/rotate', { method: 'POST', body: { tableId: g.tableId } });
              showToast(`New token: ${v.shareToken}`, 'success');
              await loadAdminGames();
            } catch (err) { showToast(err.message, 'error'); }
          };
          card.querySelector('[data-act="revoke"]').onclick = async () => {
            try {
              await api('api/lobby/token/revoke', { method: 'POST', body: { tableId: g.tableId } });
              showToast(`Token revoked for ${g.label}.`, 'info');
              await loadAdminGames();
            } catch (err) { showToast(err.message, 'error'); }
          };
          card.querySelector('[data-act="delete"]').onclick = async () => {
            try {
              await api(`api/admin/games?table=${encodeURIComponent(g.tableId)}`, { method: 'DELETE' });
              if (State.tableId === g.tableId) { State.tableId = null; State.view = null; State.polling = false; }
              showToast(`Deleted ${g.label}.`, 'info');
              await loadAdminGames();
              await loadImportantEvents();
            } catch (err) { showToast(err.message, 'error'); }
          };
          list.appendChild(card);
        });
      }

      async function loadImportantEvents() {
        try {
          const { events } = await api('api/admin/important-events');
          const el = $('admin-important-list');
          if (!events.length) { el.textContent = 'No important events recorded yet.'; return; }
          el.innerHTML = events.slice(-15).reverse().map((e) => {
            const t = new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            return `<div class="border-b border-amber-500/10 pb-0.5">#${e.seq} [${t}] <span class="text-emerald-300">${esc(e.type)}</span></div>`;
          }).join('');
        } catch { /* ignore */ }
      }

      /* ===================================================================
         EVENT BINDINGS & TICKERS
         =================================================================== */
      function bindUI() {
        $('base-open-admin-btn').addEventListener('click', openAdmin);
        $('open-admin-from-gate').addEventListener('click', openAdmin);
        $('btn-hud-admin').addEventListener('click', openAdmin);
        $('postgame-admin-btn').addEventListener('click', openAdmin);
        $('postgame-new-round-btn').addEventListener('click', async () => {
          try {
            hideOutcomeBanner();
            render(await api('api/reset', { method: 'POST', body: { tableId: State.tableId } }));
          } catch (err) { showToast(err.message, 'error'); }
        });
        $('close-admin-btn').addEventListener('click', closeAdmin);

        // Lobby peek toggle so you can inspect the 3D characters around the board!
        $('toggle-peek-btn').addEventListener('click', () => {
          $('gate-card').classList.add('hidden');
          $('unpeek-btn').classList.remove('hidden');
        });
        $('unpeek-btn').addEventListener('click', () => {
          $('unpeek-btn').classList.add('hidden');
          $('gate-card').classList.remove('hidden');
        });

        // Join / Character Picker
        $('join-btn').addEventListener('click', joinTable);
        $('player-name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTable(); });
        $('add-local-player-btn').addEventListener('click', async () => {
          if (!State.view) return;
          State.addingLocal = true;
          try {
            const tok = shareToken();
            const info = await api(`api/table?t=${encodeURIComponent(tok)}`);
            $('gate-lobby-view').classList.add('hidden');
            $('gate-join-view').classList.remove('hidden');
            $('player-name-input').value = '';
            renderCharacterPicker(info, true, false);
            startPickerPoll(tok, info.seq, true);
          } catch (err) {
            State.addingLocal = false;
            showToast(err.message, 'error');
          }
        });
        $('cancel-add-local-btn').addEventListener('click', () => {
          stopPickerPoll();
          State.addingLocal = false;
          if (State.view) showLobby(State.view);
        });

        // Lobby controls
        $('add-human-seat').addEventListener('click', () => lobbyAdd('human'));
        $('add-robot-seat').addEventListener('click', () => lobbyAdd('ai'));
        $('lobby-timer').addEventListener('change', async (e) => {
          try {
            render(await api('api/lobby/timer', { method: 'POST', body: { tableId: State.tableId, seconds: Number(e.target.value) } }));
          } catch (err) { showToast(err.message, 'error'); await refresh(); }
        });
        $('start-game-btn').addEventListener('click', async () => {
          try {
            // If a player left an inline rename box open, save it BEFORE starting the round!
            if (State.pendingRenameCommit) await State.pendingRenameCommit();
            render(await api('api/start', { method: 'POST', body: { tableId: State.tableId } }));
          } catch (err) { showToast(err.message, 'error'); }
        });
        $('copy-invite-btn').addEventListener('click', () => copyText($('lobby-invite-link').value, 'Invitation link'));
        $('qr-invite-btn').addEventListener('click', () => {
          const tok = shareToken();
          const title = (State.view && State.view.label) || 'Scan to Join';
          openQrModal(buildInviteUrl(tok), title, tok);
        });
        $('btn-hud-qr').addEventListener('click', () => {
          const tok = shareToken();
          const title = (State.view && State.view.label) || 'Scan to Join';
          openQrModal(buildInviteUrl(tok), title, tok);
        });
        $('close-qr-btn').addEventListener('click', closeQrModal);
        $('qr-done-btn').addEventListener('click', closeQrModal);
        $('qr-copy-btn').addEventListener('click', () => copyText(activeQrUrl, 'Invitation link'));
        $('qr-modal').addEventListener('click', (e) => { if (e.target === $('qr-modal')) closeQrModal(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeQrModal(); });
        $('rotate-invite-btn').addEventListener('click', async () => {
          try {
            const view = await api('api/lobby/token/rotate', { method: 'POST', body: { tableId: State.tableId } });
            setUrlToken(view.shareToken);
            render(view);
            showToast('New link issued — old link revoked.', 'success');
          } catch (err) { showToast(err.message, 'error'); }
        });
        $('revoke-invite-btn').addEventListener('click', async () => {
          try {
            const view = await api('api/lobby/token/revoke', { method: 'POST', body: { tableId: State.tableId } });
            render(view);
            showToast('Invitation token revoked.', 'info');
          } catch (err) { showToast(err.message, 'error'); }
        });

        // Bottom action dock (zero blocking modals!)
        $('act-roll').addEventListener('click', () => act({ type: 'SHAKE' }));
        $('act-leg-bet').addEventListener('click', openInlineLegBet);
        $('act-desert-tile').addEventListener('click', openInlineDesert);
        $('act-race-bet').addEventListener('click', openInlineRaceBet);
        $('inline-tray-close').addEventListener('click', closeInlineTray);

        // Non-blocking drawers & corner outcome card
        $('outcome-close').addEventListener('click', hideOutcomeBanner);
        $('btn-toggle-drawer').addEventListener('click', () => {
          $('rules-drawer').classList.add('hidden');
          const d = $('side-drawer');
          d.classList.toggle('hidden');
          d.classList.toggle('flex');
        });
        $('close-side-drawer').addEventListener('click', () => {
          $('side-drawer').classList.add('hidden');
          $('side-drawer').classList.remove('flex');
        });
        $('btn-rules').addEventListener('click', () => {
          $('side-drawer').classList.add('hidden');
          $('side-drawer').classList.remove('flex');
          const r = $('rules-drawer');
          r.classList.toggle('hidden');
          r.classList.toggle('flex');
        });
        $('close-rules-btn').addEventListener('click', () => {
          $('rules-drawer').classList.add('hidden');
          $('rules-drawer').classList.remove('flex');
        });

        $('btn-cam-reset').addEventListener('click', () => Scene3D.resetCamera());
        const sbToggle = $('toggle-scoreboard-compact');
        if (sbToggle) sbToggle.addEventListener('click', () => {
          const body = $('scoreboard-players-wrap');
          const cam = $('scoreboard-camels');
          if (!body || !cam) return;
          const hidden = body.classList.toggle('hidden');
          cam.classList.toggle('hidden', hidden);
          sbToggle.textContent = hidden ? '▸' : '▾';
        });
        const syncSoundButtons = () => {
          const icon = SoundFX.enabled ? '🔊' : '🔇';
          const b1 = $('btn-sound-toggle');
          const b2 = $('replay-sound-toggle');
          if (b1) b1.textContent = icon;
          if (b2) b2.textContent = icon;
        };
        $('btn-sound-toggle').addEventListener('click', () => {
          SoundFX.enabled = !SoundFX.enabled;
          syncSoundButtons();
        });

        // 3D History Scrubber
        $('close-replay-btn').addEventListener('click', closeReplay);
        $('replay-cam-reset').addEventListener('click', () => Scene3D.resetCamera());
        const replaySoundBtn = $('replay-sound-toggle');
        if (replaySoundBtn) {
          replaySoundBtn.addEventListener('click', () => {
            SoundFX.enabled = !SoundFX.enabled;
            syncSoundButtons();
          });
        }
        $('replay-toggle-info').addEventListener('click', () => $('replay-info-card').classList.toggle('hidden'));
        $('replay-first-btn').addEventListener('click', () => { stopReplayPlay(); loadReplay((State.replay && State.replay.firstSeq > 1 && State.replay.prunedBefore) ? State.replay.firstSeq : 0); });
        $('replay-prev-btn').addEventListener('click', () => { stopReplayPlay(); if (State.replay) loadReplay(Math.max(0, State.replay.seq - 1)); });
        $('replay-play-btn').addEventListener('click', toggleReplayPlay);
        $('replay-next-btn').addEventListener('click', () => { stopReplayPlay(); if (State.replay) loadReplay(Math.min(State.replay.last, State.replay.seq + 1)); });
        $('replay-last-btn').addEventListener('click', () => { stopReplayPlay(); if (State.replay) loadReplay(State.replay.last); });
        $('replay-slider').addEventListener('input', (e) => { stopReplayPlay(); loadReplay(Number(e.target.value)); });

        // Admin Console
        const step = (id, delta) => {
          $(id).addEventListener('click', () => {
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

        $('admin-setup-btn').addEventListener('click', submitSetup);
        $('admin-setup-confirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSetup(); });
        $('admin-pin-submit').addEventListener('click', submitAdminLogin);
        $('admin-password-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAdminLogin(); });
        $('admin-change-password-btn').addEventListener('click', changePassword);
        $('admin-create-game').addEventListener('click', () => createGame({ joinAsHost: true }));
        $('admin-create-link-only').addEventListener('click', () => createGame({ joinAsHost: false }));

        setInterval(tickCountdown, 500);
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
