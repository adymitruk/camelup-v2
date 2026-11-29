      /* ===================================================================
         3D TABLETOP ENGINE (Three.js r128)
         - 3D desert arena, 16-space sandstone track, finish arch, swaying palms
         - 3D stepped pyramid (shakes on roll), 5-ticket board stack, dice rug
         - 5 coloured 3D leg-bet stacks + Winner/Loser finish piles on the board
         - 3D sculpted characters around the board with side trays:
           physical coin stacks, pyramid tickets, leg bet cards, finish cards,
           unplaced desert tile, presence orbs, active-turn halos, nameplates
         - Promise-based sequential animations for EVERY move (including
           1-step mirage round trips + stacked camels + boo sliding underneath)
         - Direct 3D raycasting for pyramid, leg-bet stacks, & glowing spaces
         =================================================================== */
      const CAMEL_DEFS = [
        { id: 'blue',   name: 'Blue',   hex: 0x2563eb, css: '#3b82f6', crazy: false },
        { id: 'green',  name: 'Green',  hex: 0x16a34a, css: '#22c55e', crazy: false },
        { id: 'yellow', name: 'Yellow', hex: 0xeab308, css: '#facc15', crazy: false },
        { id: 'purple', name: 'Purple', hex: 0x9333ea, css: '#a855f7', crazy: false },
        { id: 'red',    name: 'Red',    hex: 0xdc2626, css: '#ef4444', crazy: false },
        { id: 'black',  name: 'Black',  hex: 0x1f2937, css: '#374151', crazy: true  },
        { id: 'white',  name: 'White',  hex: 0xf3f4f6, css: '#e5e7eb', crazy: true  }
      ];

      const CHAR_STYLES = [
        { id: 'explorer', name: 'Explorer', icon: '🧭', color: '#f59e0b', hex: 0xf59e0b },
        { id: 'falcon',   name: 'Falcon',   icon: '🦅', color: '#38bdf8', hex: 0x38bdf8 },
        { id: 'cobra',    name: 'Cobra',    icon: '🐍', color: '#a78bfa', hex: 0xa78bfa },
        { id: 'scribe',   name: 'Scribe',   icon: '⚱️', color: '#34d399', hex: 0x34d399 },
        { id: 'pharaoh',  name: 'Pharaoh',  icon: '🔱', color: '#f472b6', hex: 0xf472b6 }
      ];

      function makeCardTexture(bgCss, label, sublabel = '') {
        const c = document.createElement('canvas');
        c.width = 128; c.height = 176;
        const ctx = c.getContext('2d');
        ctx.fillStyle = bgCss;
        ctx.fillRect(0, 0, 128, 176);
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 8;
        ctx.strokeRect(6, 6, 116, 164);
        ctx.fillStyle = (bgCss === '#facc15' || bgCss === '#fde68a' || bgCss === '#fbbf24') ? '#1c130a' : '#ffffff';
        ctx.font = 'bold 64px Cinzel, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(label), 64, sublabel ? 78 : 92);
        if (sublabel) {
          ctx.font = 'bold 24px Inter, sans-serif';
          ctx.fillText(String(sublabel), 64, 136);
        }
        const tex = new THREE.CanvasTexture(c);
        tex.needsUpdate = true;
        return tex;
      }

      function makeDieTexture(colorHex, value) {
        const c = document.createElement('canvas');
        c.width = 64; c.height = 64;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#' + (colorHex || 0x888888).toString(16).padStart(6, '0');
        ctx.fillRect(0, 0, 64, 64);
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, 60, 60);
        ctx.fillStyle = (colorHex === 0xf3f4f6 || colorHex === 0xeab308) ? '#111827' : '#ffffff';
        ctx.font = 'bold 38px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(value), 32, 34);
        return new THREE.CanvasTexture(c);
      }

      function makeNameplateTexture(text, subtext, colorCss, statusColor) {
        const c = document.createElement('canvas');
        c.width = 360; c.height = 96;
        const ctx = c.getContext('2d');
        // Rounded dark glass pill
        const r = 20;
        ctx.fillStyle = 'rgba(22, 14, 8, 0.88)';
        ctx.beginPath();
        ctx.moveTo(r, 4); ctx.lineTo(360 - r, 4); ctx.quadraticCurveTo(356, 4, 356, r);
        ctx.lineTo(356, 92 - r); ctx.quadraticCurveTo(356, 92, 360 - r, 92);
        ctx.lineTo(r, 92); ctx.quadraticCurveTo(4, 92, 4, 92 - r);
        ctx.lineTo(4, r); ctx.quadraticCurveTo(4, 4, r, 4);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = colorCss || '#f59e0b';
        ctx.lineWidth = 4;
        ctx.stroke();

        // Status dot
        ctx.fillStyle = statusColor || '#34d399';
        ctx.beginPath();
        ctx.arc(30, 36, 9, 0, Math.PI * 2);
        ctx.fill();

        // Name
        ctx.fillStyle = '#fef3c7';
        ctx.font = 'bold 28px Inter, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(text).slice(0, 18), 50, 36);

        // Subtext (coins / tickets / status)
        ctx.fillStyle = colorCss || '#fde68a';
        ctx.font = '600 22px Inter, sans-serif';
        ctx.fillText(String(subtext).slice(0, 26), 50, 70);

        const tex = new THREE.CanvasTexture(c);
        tex.needsUpdate = true;
        return tex;
      }

      function makeDesertTileSignSprite(ownerName, ownerIcon, ownerColorCss, isOasis) {
        const actionText = isOasis ? '📣 CHEER +1' : '👎 BOO −1';
        const whoText = `${ownerIcon || ''} ${String(ownerName || 'Player').slice(0, 14)}`.trim();
        const fontTop = 'bold 26px Inter, sans-serif';
        const fontBot = '800 28px Inter, sans-serif';
        const scratch = document.createElement('canvas').getContext('2d');
        scratch.font = fontTop;
        const w1 = Math.ceil(scratch.measureText(whoText).width);
        scratch.font = fontBot;
        const w2 = Math.ceil(scratch.measureText(actionText).width);
        const w = Math.max(230, Math.max(w1, w2) + 56);
        const h = 104;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        const pad = 6;
        const r = 20;
        ctx.fillStyle = isOasis ? 'rgba(6, 78, 59, 0.94)' : 'rgba(136, 19, 55, 0.94)';
        ctx.beginPath();
        ctx.moveTo(pad + r, pad);
        ctx.lineTo(w - pad - r, pad);
        ctx.quadraticCurveTo(w - pad, pad, w - pad, pad + r);
        ctx.lineTo(w - pad, h - pad - r);
        ctx.quadraticCurveTo(w - pad, h - pad, w - pad - r, h - pad);
        ctx.lineTo(pad + r, h - pad);
        ctx.quadraticCurveTo(pad, h - pad, pad, h - pad - r);
        ctx.lineTo(pad, pad + r);
        ctx.quadraticCurveTo(pad, pad, pad + r, pad);
        ctx.closePath();
        ctx.fill();
        // Crisp owner-colour outer border so ownership pops immediately
        ctx.strokeStyle = ownerColorCss || '#fbbf24';
        ctx.lineWidth = 7;
        ctx.stroke();
        // Top row: owner icon + name in owner colour
        ctx.fillStyle = ownerColorCss || '#fef3c7';
        ctx.font = fontTop;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(whoText, w / 2, 34);
        // Bottom row: CHEER +1 or BOO -1 in bright high-contrast text
        ctx.fillStyle = isOasis ? '#a7f3d0' : '#fecdd3';
        ctx.font = fontBot;
        ctx.fillText(actionText, w / 2, 72);
        const tex = new THREE.CanvasTexture(c);
        tex.needsUpdate = true;
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
        const sp = new THREE.Sprite(mat);
        const unit = 1 / 108;
        sp.scale.set(w * unit, h * unit, 1);
        sp.renderOrder = 18;
        return sp;
      }

      function makePointsBadgeSprite(text, bgCss = '#065f46', borderCss = '#34d399', textCss = '#ecfdf5', scaleMul = 1.0) {
        const font = 'bold 34px Inter, sans-serif';
        const scratch = document.createElement('canvas').getContext('2d');
        scratch.font = font;
        const measured = Math.ceil(scratch.measureText(String(text)).width);
        const w = Math.max(210, measured + 84);
        const h = 92;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        const pad = 8;
        const r = 24;
        ctx.fillStyle = bgCss;
        ctx.beginPath();
        ctx.moveTo(pad + r, pad);
        ctx.lineTo(w - pad - r, pad);
        ctx.quadraticCurveTo(w - pad, pad, w - pad, pad + r);
        ctx.lineTo(w - pad, h - pad - r);
        ctx.quadraticCurveTo(w - pad, h - pad, w - pad - r, h - pad);
        ctx.lineTo(pad + r, h - pad);
        ctx.quadraticCurveTo(pad, h - pad, pad, h - pad - r);
        ctx.lineTo(pad, pad + r);
        ctx.quadraticCurveTo(pad, pad, pad + r, pad);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = borderCss;
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.fillStyle = textCss;
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(text), w / 2, h / 2 + 1);
        const tex = new THREE.CanvasTexture(c);
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
        const sp = new THREE.Sprite(mat);
        const unit = (1 / 112) * scaleMul;
        sp.scale.set(w * unit, h * unit, 1);
        sp.renderOrder = 25;
        return sp;
      }

      const Scene3D = {
        ready: false,
        scene: null,
        camera: null,
        renderer: null,
        raycaster: null,
        pointer: null,

        spaceCoords: [],
        finishCoords: [],         // Post-finish spaces 16, 17, 18 past the finish arch
        crazyFinishCoords: [],    // Reverse runoff -1, -2, -3 past Space 1
        spaceMeshes: [],
        spaceHighlights: [],
        camelMeshes: {},
        camelTargets: {},
        tileMeshes: {},
        rolledDiceMeshes: [],
        scoringMeshes: [],
        legStackMeshes: {},       // camelId -> { group, topMesh, pos }
        finishPiles: { winner: null, loser: null },
        ticketStack: null,
        ticketOrigin: new THREE.Vector3(-2.3, 0.45, 2.35),
        pyramidGroup: null,
        palms: [],
        wind: {
          dirX: Math.cos(0.7),
          dirZ: Math.sin(0.7),
          targetDirX: Math.cos(0.7),
          targetDirZ: Math.sin(0.7),
          gustStart: -10,
          gustDur: 4.5,
          gustPeak: 0,
          nextGustAt: 0.8 + Math.random() * 1.4,
          strength: 0.10
        },

        // 3D characters & trays around the perimeter (keyed by seat index 0..4)
        playerStations: {},       // seat -> { group, figure, halo, orb, nameplate, trayGroup, trayPos, coinPos, cardPos, angle }
        activeTurnSeat: null,

        // Active animations
        animGen: 0,
        pauseTimers: [],
        pyramidShakeT: 0,
        flights: [],              // { mesh, from, to, arcH, t, dur, spin, resolve }
        pulseRings: [],           // { mesh, t, dur }
        particles: [],            // { mesh, vx, vy, vz, rx, ry, rz, gravity, drag, t, dur }
        floatingBadges: [],       // { sprite, baseY, riseH, t, dur }
        camelAnim: null,          // active multi-camel waypoint animation

        // Direct 3D placement mode
        placementMode: null,      // null or { validSpaces: Set, tileType: 'oasis'|'mirage' }
        hoveredSpace: null,
        onBoardClick: null,       // callback({ kind:'pyramid'|'legBet'|'space'|'desertTile', camelId?, spaceIdx? })
        onTileHit: null,          // callback(tileHit) fired right when a camel steps on a Cheer/Boo tile

        orbit: {
          theta: 0.42,
          phi: 0.84,
          radius: 31,
          autoRotate: true,
          dragging: false,
          moved: false,
          downX: 0,
          downY: 0,
          lastX: 0,
          lastY: 0,
          pinchDist: 0
        },

        init() {
          try {
            if (typeof THREE === 'undefined') return;
            const container = document.getElementById('canvas-container');
            this.scene = new THREE.Scene();
            this.scene.background = new THREE.Color(0x1f140b);
            this.scene.fog = new THREE.FogExp2(0x2a1b0e, 0.009);

            this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 180);
            if (window.innerWidth < 640) { this.orbit.radius = 37; this.orbit.phi = 0.80; }
            this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
            this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            this.renderer.setSize(window.innerWidth, window.innerHeight);
            this.renderer.shadowMap.enabled = true;
            this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
            container.appendChild(this.renderer.domElement);

            this.raycaster = new THREE.Raycaster();
            this.pointer = new THREE.Vector2();

            // Golden-hour desert lighting
            const hemi = new THREE.HemisphereLight(0xffe7b8, 0x5c3a1e, 0.92);
            this.scene.add(hemi);

            const sun = new THREE.DirectionalLight(0xffd28a, 1.35);
            sun.position.set(18, 28, 16);
            sun.castShadow = true;
            sun.shadow.mapSize.width = 2048;
            sun.shadow.mapSize.height = 2048;
            sun.shadow.camera.near = 5;
            sun.shadow.camera.far = 80;
            const d = 20;
            sun.shadow.camera.left = -d;
            sun.shadow.camera.right = d;
            sun.shadow.camera.top = d;
            sun.shadow.camera.bottom = -d;
            this.scene.add(sun);

            const rim = new THREE.DirectionalLight(0x60a5fa, 0.35);
            rim.position.set(-16, 12, -18);
            this.scene.add(rim);

            this.buildDesertGround();
            this.buildTrackSpaces();
            this.buildPyramidAndBoardStacks();
            this.buildPalms();
            this.buildCamels();
            this.bindControls();
            this.updateCameraPos();

            window.addEventListener('resize', () => this.onResize());
            this.ready = true;
          } catch (err) {
            console.warn('3D scene initialization failed:', err);
          }
        },

        buildDesertGround() {
          const groundGeo = new THREE.PlaneGeometry(130, 130, 32, 32);
          const pos = groundGeo.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const dist = Math.hypot(x, y);
            if (dist > 15.5) {
              const dune = Math.sin(x * 0.16) * Math.cos(y * 0.15) * 1.25 + Math.sin((x + y) * 0.08) * 0.6;
              pos.setZ(i, dune * Math.min(1, (dist - 15.5) / 8));
            }
          }
          groundGeo.computeVertexNormals();
          const ground = new THREE.Mesh(
            groundGeo,
            new THREE.MeshStandardMaterial({ color: 0xd29c59, roughness: 0.92, metalness: 0.02 })
          );
          ground.rotation.x = -Math.PI / 2;
          ground.position.y = -0.18;
          ground.receiveShadow = true;
          this.scene.add(ground);

          // Main circular sandstone game table
          const outerRing = new THREE.Mesh(
            new THREE.CylinderGeometry(14.5, 15.1, 0.24, 56),
            new THREE.MeshStandardMaterial({ color: 0x8f5d2c, roughness: 0.88 })
          );
          outerRing.position.y = -0.16;
          outerRing.receiveShadow = true;
          this.scene.add(outerRing);

          const board = new THREE.Mesh(
            new THREE.CylinderGeometry(9.7, 10.2, 0.28, 48),
            new THREE.MeshStandardMaterial({ color: 0xb97c3e, roughness: 0.85 })
          );
          board.position.y = -0.08;
          board.receiveShadow = true;
          this.scene.add(board);
        },

        buildTrackSpaces() {
          const radius = 7.4;
          for (let i = 0; i < 16; i++) {
            const angle = (i / 16) * Math.PI * 2 - Math.PI / 2;
            const x = Math.cos(angle) * radius;
            const z = Math.sin(angle) * radius;
            const heading = -angle;
            this.spaceCoords.push({ x, z, angle, heading });

            const c = document.createElement('canvas');
            c.width = 128; c.height = 128;
            const ctx = c.getContext('2d');
            ctx.fillStyle = i === 0 ? '#f59e0b' : (i === 15 ? '#b45309' : (i % 2 === 0 ? '#e7c188' : '#d8ae70'));
            ctx.fillRect(0, 0, 128, 128);
            ctx.strokeStyle = '#78350f';
            ctx.lineWidth = 6;
            ctx.strokeRect(4, 4, 120, 120);
            ctx.fillStyle = i === 0 || i === 15 ? '#ffffff' : '#451a03';
            ctx.font = 'bold 48px Cinzel, serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(i + 1), 64, 66);

            const tile = new THREE.Mesh(
              new THREE.BoxGeometry(2.15, 0.24, 2.15),
              new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(c), roughness: 0.8 })
            );
            tile.position.set(x, 0.08, z);
            tile.rotation.y = -angle;
            tile.receiveShadow = true;
            tile.castShadow = true;
            tile.userData = { clickKind: 'space', spaceIdx: i };
            this.scene.add(tile);
            this.spaceMeshes.push(tile);

            // Glowing highlight ring for Oasis/Mirage direct 3D placement
            const hl = new THREE.Mesh(
              new THREE.RingGeometry(0.75, 1.05, 24),
              new THREE.MeshBasicMaterial({ color: 0x10b981, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
            );
            hl.rotation.x = -Math.PI / 2;
            hl.position.set(x, 0.24, z);
            hl.visible = false;
            hl.userData = { clickKind: 'space', spaceIdx: i };
            this.scene.add(hl);
            this.spaceHighlights.push(hl);
          }

          // Finish line arch between space 16 and 1 + checkered finish strip
          const finishAngle = (-0.5 / 16) * Math.PI * 2 - Math.PI / 2;
          const archGroup = new THREE.Group();
          const pillarMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.7 });
          const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 3.2, 12), pillarMat);
          p1.position.set(0, 1.6, -1.25);
          const p2 = p1.clone();
          p2.position.z = 1.25;
          // Checkered banner across the arch top
          const bCanvas = document.createElement('canvas');
          bCanvas.width = 256; bCanvas.height = 48;
          const bCtx = bCanvas.getContext('2d');
          for (let x = 0; x < 16; x++) {
            for (let y = 0; y < 3; y++) {
              bCtx.fillStyle = (x + y) % 2 === 0 ? '#1c130a' : '#fef3c7';
              bCtx.fillRect(x * 16, y * 16, 16, 16);
            }
          }
          const banner = new THREE.Mesh(
            new THREE.BoxGeometry(0.20, 0.48, 2.8),
            new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(bCanvas), roughness: 0.45, metalness: 0.2 })
          );
          banner.position.set(0, 3.05, 0);
          // Checkered finish strip on the sand directly under the arch
          const strip = new THREE.Mesh(
            new THREE.BoxGeometry(0.42, 0.04, 2.4),
            new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(bCanvas), roughness: 0.8 })
          );
          strip.position.set(0, 0.21, 0);
          archGroup.add(p1, p2, banner, strip);
          archGroup.position.set(Math.cos(finishAngle) * radius, 0, Math.sin(finishAngle) * radius);
          archGroup.rotation.y = -finishAngle + Math.PI / 2;
          this.scene.add(archGroup);

          // Post-finish winner's runway (spaces 16, 17, 18) stays dead-center on the track
          // through the finish arch onto Spaces 1/2/3 (stacking ON TOP of any camels there, never to the side!)
          this.finishCoords = [0, 1, 2].map((s) => ({ ...this.spaceCoords[s] }));

          // Reverse runoff (-1, -2, -3) for crazy camels crossing past Space 1 stays on track centerline (Spaces 16/15/14)
          this.crazyFinishCoords = [15, 14, 13].map((s) => ({ ...this.spaceCoords[s] }));
        },

        coordForSpace(idx) {
          if (typeof idx === 'object' && idx !== null) return idx;
          if (idx >= 16) return this.finishCoords[Math.min(2, idx - 16)] || this.spaceCoords[15];
          if (idx < 0) return this.crazyFinishCoords[Math.min(2, -1 - idx)] || this.spaceCoords[0];
          return this.spaceCoords[idx] || this.spaceCoords[0];
        },

        buildPyramidAndBoardStacks() {
          // Stepped Pyramid (clickable to shake)
          this.pyramidGroup = new THREE.Group();
          const mat = new THREE.MeshStandardMaterial({ color: 0xd9a05b, roughness: 0.72, metalness: 0.05 });
          const tiers = [
            { size: 4.1, h: 0.62, y: 0.34 },
            { size: 3.1, h: 0.62, y: 0.96 },
            { size: 2.1, h: 0.62, y: 1.58 },
            { size: 1.2, h: 0.62, y: 2.20 }
          ];
          tiers.forEach(t => {
            const m = new THREE.Mesh(new THREE.BoxGeometry(t.size, t.h, t.size), mat);
            m.position.y = t.y;
            m.castShadow = true;
            m.receiveShadow = true;
            m.userData = { clickKind: 'pyramid' };
            this.pyramidGroup.add(m);
          });
          const cap = new THREE.Mesh(
            new THREE.ConeGeometry(0.78, 0.92, 4),
            new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.25, metalness: 0.7 })
          );
          cap.position.y = 2.95;
          cap.rotation.y = Math.PI / 4;
          cap.castShadow = true;
          cap.userData = { clickKind: 'pyramid' };
          this.pyramidGroup.add(cap);
          this.scene.add(this.pyramidGroup);

          // 5 Pyramid Tickets stacked visually on a small brass tray right beside the pyramid
          const ticketTray = new THREE.Mesh(
            new THREE.BoxGeometry(1.15, 0.08, 0.85),
            new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.7 })
          );
          ticketTray.position.set(-2.3, 0.09, 2.35);
          ticketTray.receiveShadow = true;
          this.scene.add(ticketTray);

          this.ticketStack = new THREE.Group();
          const ticketTex = makeCardTexture('#fbbf24', '🎟', '+1💰');
          for (let i = 0; i < 5; i++) {
            const ticket = new THREE.Mesh(
              new THREE.BoxGeometry(0.78, 0.07, 0.56),
              new THREE.MeshStandardMaterial({ map: ticketTex, roughness: 0.45, metalness: 0.15 })
            );
            ticket.position.set(-2.3 + (i - 2) * 0.015, 0.17 + i * 0.075, 2.35 + (i - 2) * 0.012);
            ticket.rotation.y = (i - 2) * 0.06;
            ticket.castShadow = true;
            ticket.userData = { clickKind: 'pyramid' };
            this.ticketStack.add(ticket);
          }
          this.scene.add(this.ticketStack);

          // Dice staging rug in front of the pyramid
          const rug = new THREE.Mesh(
            new THREE.BoxGeometry(4.3, 0.08, 1.05),
            new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.9 })
          );
          rug.position.set(1.3, 0.09, 3.15);
          rug.receiveShadow = true;
          this.scene.add(rug);

          // 5 Coloured 3D Leg Betting Card Stacks arranged along the back-inner arc of the board
          const racing = CAMEL_DEFS.filter(c => !c.crazy);
          racing.forEach((def, idx) => {
            const angle = -Math.PI * 0.82 + (idx / 4) * Math.PI * 0.64; // nice arc behind pyramid
            const r = 4.35;
            const x = Math.cos(angle) * r;
            const z = Math.sin(angle) * r;
            const group = new THREE.Group();
            group.position.set(x, 0.08, z);
            group.rotation.y = -angle + Math.PI / 2;

            const base = new THREE.Mesh(
              new THREE.BoxGeometry(0.95, 0.06, 1.25),
              new THREE.MeshStandardMaterial({ color: 0x451a03, roughness: 0.85 })
            );
            base.receiveShadow = true;
            group.add(base);

            const cardsGroup = new THREE.Group();
            group.add(cardsGroup);
            this.scene.add(group);
            this.legStackMeshes[def.id] = {
              group,
              cardsGroup,
              def,
              worldPos: new THREE.Vector3(x, 0.45, z)
            };
          });
          this.syncLegBetStacks({ blue: [5,3,2,2], green: [5,3,2,2], yellow: [5,3,2,2], purple: [5,3,2,2], red: [5,3,2,2] });

          // 2 Overall Finish Card Piles (Winner + Loser) on the left/right of the pyramid
          const makeFinishSpot = (x, z, title, colorHex, bgCss) => {
            const g = new THREE.Group();
            g.position.set(x, 0.08, z);
            const pad = new THREE.Mesh(
              new THREE.BoxGeometry(1.05, 0.08, 1.35),
              new THREE.MeshStandardMaterial({ map: makeCardTexture(bgCss, title, 'RACE'), roughness: 0.6 })
            );
            pad.receiveShadow = true;
            g.add(pad);
            const pile = new THREE.Group();
            g.add(pile);
            this.scene.add(g);
            return { group: g, pile, worldPos: new THREE.Vector3(x, 0.4, z), colorHex };
          };
          this.finishPiles.winner = makeFinishSpot(3.75, 1.3, '🥇', 0xf59e0b, '#b45309');
          this.finishPiles.loser  = makeFinishSpot(-3.75, 0.8, '🐢', 0x7c3aed, '#4c1d95');
        },

        syncLegBetStacks(legTiles) {
          if (!this.ready && !Object.keys(this.legStackMeshes).length) return;
          Object.entries(this.legStackMeshes).forEach(([camelId, slot]) => {
            while (slot.cardsGroup.children.length) slot.cardsGroup.remove(slot.cardsGroup.children[0]);
            const pile = (legTiles && legTiles[camelId]) || [];
            const count = pile.length;
            if (!count) return;
            // Render stacked cards with top card displaying actual value (5, 3, or 2)
            for (let i = 0; i < count; i++) {
              const isTop = i === count - 1;
              const val = pile[0];
              const mat = isTop
                ? new THREE.MeshStandardMaterial({ map: makeCardTexture(slot.def.css, val, slot.def.name.toUpperCase()), roughness: 0.45 })
                : new THREE.MeshStandardMaterial({ color: slot.def.hex, roughness: 0.6 });
              const card = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.06, 1.1), mat);
              card.position.set(0, 0.07 + i * 0.065, 0);
              card.castShadow = true;
              card.userData = { clickKind: 'legBet', camelId };
              slot.cardsGroup.add(card);
            }
          });
        },

        syncFinishPiles(winnerCount, loserCount) {
          const fill = (slot, count, bgCss) => {
            if (!slot) return;
            while (slot.pile.children.length) slot.pile.remove(slot.pile.children[0]);
            const cardMat = new THREE.MeshStandardMaterial({ color: slot.colorHex, roughness: 0.45, metalness: 0.15 });
            for (let i = 0; i < Math.min(count, 15); i++) {
              const card = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.05, 1.12), cardMat);
              card.position.set((i % 2 ? 0.02 : -0.02), 0.08 + i * 0.055, 0);
              card.rotation.y = (i - 2) * 0.05;
              card.castShadow = true;
              slot.pile.add(card);
            }
          };
          fill(this.finishPiles.winner, winnerCount || 0, '#b45309');
          fill(this.finishPiles.loser, loserCount || 0, '#4c1d95');
        },

        buildPalms() {
          const spots = [
            [-17, -11], [17, -10], [-18, 12], [17, 13], [0, -19], [19, 1], [-19, 0]
          ];
          const trunkMatA = new THREE.MeshStandardMaterial({ color: 0x6f4725, roughness: 0.92 });
          const trunkMatB = new THREE.MeshStandardMaterial({ color: 0x5c381b, roughness: 0.95 });
          const cocoMat = new THREE.MeshStandardMaterial({ color: 0x4a2c11, roughness: 0.75 });
          const leafMats = [
            new THREE.MeshStandardMaterial({ color: 0x2f8536, roughness: 0.68, side: THREE.DoubleSide }),
            new THREE.MeshStandardMaterial({ color: 0x3b9a40, roughness: 0.65, side: THREE.DoubleSide }),
            new THREE.MeshStandardMaterial({ color: 0x246b2c, roughness: 0.72, side: THREE.DoubleSide })
          ];

          // Build sculpted, arched, multi-segment palm frond rest data (per-frond bendable vertices!)
          const makeFrondTemplate = (length, maxWidth, droop, segs = 8) => {
            const positions = [];
            const indices = [];
            for (let i = 0; i <= segs; i++) {
              const t = i / segs;
              const z = t * length;
              // Parabolic graceful arch rising slightly then drooping
              const y = Math.sin(t * Math.PI * 0.72) * (0.45 * length * 0.28) - t * t * droop;
              // Tapered leaflet silhouette (narrow stem -> wide feathery middle -> pointed tip)
              const w = Math.sin(Math.pow(t, 0.72) * Math.PI) * maxWidth;
              // Slight serrated leaflet notch on alternate segments
              const serrate = (i > 1 && i < segs && i % 2 === 0) ? 0.86 : 1.0;
              const hw = w * serrate;
              const vDrop = hw * 0.28; // V-shaped crease along central rachis
              // 3 vertices per cross-section: left wing, center rib, right wing
              positions.push(-hw, y - vDrop, z);
              positions.push(0, y + 0.05, z);
              positions.push(hw, y - vDrop, z);
              if (i < segs) {
                const row = i * 3;
                const next = (i + 1) * 3;
                indices.push(row, next, row + 1, row + 1, next, next + 1);
                indices.push(row + 1, next + 1, row + 2, row + 2, next + 1, next + 2);
              }
            }
            return { restPos: new Float32Array(positions), indices, segs, length };
          };

          const lowerTpl = makeFrondTemplate(3.25, 0.62, 1.35, 8);
          const upperTpl = makeFrondTemplate(2.65, 0.52, 0.78, 8);
          const instantiateFrondGeo = (tpl) => {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tpl.restPos), 3));
            geo.setIndex(tpl.indices);
            geo.computeVertexNormals();
            return geo;
          };

          spots.forEach(([x, z], idx) => {
            const g = new THREE.Group();
            const leanDir = (idx * 1.9 + 0.4) % (Math.PI * 2);
            const naturalCurve = 0.012 + (idx % 3) * 0.004;
            const height = 4.9 + (idx % 3) * 0.55;

            // Articulated 10-joint flexible trunk so gusts curve/lean the whole palm smoothly to one side!
            const segCount = 10;
            const segH = height / segCount;
            const trunkJoints = [];
            let parent = g;

            for (let s = 0; s < segCount; s++) {
              const t0 = s / segCount;
              const t1 = (s + 1) / segCount;
              const rBot = 0.44 * (1 - t0 * 0.56);
              const rTop = 0.44 * (1 - t1 * 0.56);
              const weight = 0.28 + 0.72 * t1;

              const joint = new THREE.Group();
              if (s > 0) joint.position.set(0, segH, 0);
              const baseRotZ = -Math.cos(leanDir) * naturalCurve * weight;
              const baseRotX = Math.sin(leanDir) * naturalCurve * weight;
              joint.rotation.set(baseRotX, 0, baseRotZ);

              const segMesh = new THREE.Mesh(
                new THREE.CylinderGeometry(rTop, rBot * 1.06, segH * 1.10, 12),
                s % 2 === 0 ? trunkMatA : trunkMatB
              );
              segMesh.position.set(0, segH * 0.5, 0);
              segMesh.castShadow = true;
              joint.add(segMesh);

              if (s > 0) {
                const ring = new THREE.Mesh(
                  new THREE.TorusGeometry(rBot * 0.98, 0.035, 6, 12),
                  trunkMatB
                );
                ring.rotation.x = Math.PI / 2;
                joint.add(ring);
              }

              parent.add(joint);
              parent = joint;
              trunkJoints.push({ joint, baseRotX, baseRotZ, weight });
            }

            // Crown group attached directly to the top trunk joint so it rides & tilts seamlessly with trunk lean
            const crown = new THREE.Group();
            crown.position.set(0, segH, 0);

            // Cluster of 4 coconuts under the fronds
            for (let c = 0; c < 4; c++) {
              const ca = (c / 4) * Math.PI * 2 + idx * 0.7;
              const coco = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), cocoMat);
              coco.position.set(Math.cos(ca) * 0.22, -0.18, Math.sin(ca) * 0.22);
              coco.scale.set(1, 1.18, 1);
              coco.castShadow = true;
              crown.add(coco);
            }

            const frondEntries = [];
            // Lower tier: 7 large arching fronds with individually bendable geometry
            for (let f = 0; f < 7; f++) {
              const yaw = (f / 7) * Math.PI * 2 + idx * 0.45;
              const holder = new THREE.Group();
              holder.rotation.y = yaw;
              const basePitch = 0.12 + (f % 2) * 0.08;
              const geo = instantiateFrondGeo(lowerTpl);
              const frond = new THREE.Mesh(geo, leafMats[(f + idx) % leafMats.length]);
              frond.rotation.x = basePitch;
              frond.castShadow = true;
              holder.add(frond);
              crown.add(holder);
              frondEntries.push({
                holder, frond, geo,
                restPos: lowerTpl.restPos, segs: lowerTpl.segs, length: lowerTpl.length,
                yaw, basePitch, phase: idx * 1.3 + f * 0.9, flex: 1.0
              });
            }
            // Upper tier: 5 perkier crown fronds
            for (let f = 0; f < 5; f++) {
              const yaw = (f / 5) * Math.PI * 2 + idx * 0.8 + 0.32;
              const holder = new THREE.Group();
              holder.rotation.y = yaw;
              const basePitch = -0.34 - (f % 2) * 0.1;
              const geo = instantiateFrondGeo(upperTpl);
              const frond = new THREE.Mesh(geo, leafMats[(f + idx + 1) % leafMats.length]);
              frond.rotation.x = basePitch;
              frond.castShadow = true;
              holder.add(frond);
              crown.add(holder);
              frondEntries.push({
                holder, frond, geo,
                restPos: upperTpl.restPos, segs: upperTpl.segs, length: upperTpl.length,
                yaw, basePitch, phase: idx * 2.1 + f * 1.15, flex: 0.82
              });
            }

            parent.add(crown);
            g.position.set(x, -0.15, z);
            this.scene.add(g);
            this.palms.push({
              x, z,
              trunkJoints,
              crown,
              fronds: frondEntries,
              phase: idx * 1.17 + 0.3,
              swayAmp: 0.94 + (idx % 3) * 0.07
            });
          });
        },

        /* ===================================================================
           3D CHARACTERS & SIDE TRAYS AROUND THE BOARD
           =================================================================== */
        createCharacterFigurine(seatIdx, isAI) {
          const style = CHAR_STYLES[seatIdx % CHAR_STYLES.length];
          const group = new THREE.Group();
          const primaryMat = new THREE.MeshStandardMaterial({ color: style.hex, roughness: 0.42, metalness: 0.15 });
          const skinMat = new THREE.MeshStandardMaterial({ color: isAI ? 0x94a3b8 : 0xe8b88a, roughness: 0.55 });
          const goldMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.3, metalness: 0.65 });
          const darkMat = new THREE.MeshStandardMaterial({ color: 0x291d14, roughness: 0.7 });

          // Lower robe / base body
          const robe = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.58, 1.15, 12), primaryMat);
          robe.position.y = 0.62;
          robe.castShadow = true;
          group.add(robe);

          // Decorative sash / collar
          const collar = new THREE.Mesh(new THREE.TorusGeometry(0.41, 0.08, 8, 16), goldMat);
          collar.rotation.x = Math.PI / 2;
          collar.position.y = 1.16;
          group.add(collar);

          // Shoulders / arms
          [-0.46, 0.46].forEach((ax) => {
            const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.65, 8), primaryMat);
            arm.position.set(ax, 0.92, 0.08);
            arm.rotation.z = ax < 0 ? 0.25 : -0.25;
            arm.rotation.x = -0.25;
            arm.castShadow = true;
            group.add(arm);
          });

          // Head
          const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 12), skinMat);
          head.position.y = 1.48;
          head.castShadow = true;
          group.add(head);

          // Eyes (facing +Z local toward the board center)
          const eyeMat = new THREE.MeshBasicMaterial({ color: isAI ? 0x38bdf8 : 0x1c130a });
          [-0.11, 0.11].forEach((ex) => {
            const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 6, 6), eyeMat);
            eye.position.set(ex, 1.52, 0.28);
            group.add(eye);
          });

          // Unique headgear per character
          if (style.id === 'explorer') {
            // Pith helmet
            const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.52, 0.07, 16), new THREE.MeshStandardMaterial({ color: 0xebd2a0, roughness: 0.7 }));
            brim.position.y = 1.72;
            const dome = new THREE.Mesh(new THREE.SphereGeometry(0.33, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xd9b878, roughness: 0.7 }));
            dome.position.y = 1.74;
            group.add(brim, dome);
          } else if (style.id === 'falcon') {
            // Horus falcon beak & golden crest
            const beak = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.28, 6), goldMat);
            beak.rotation.x = Math.PI / 2 + 0.15;
            beak.position.set(0, 1.46, 0.36);
            const crest = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.55, 6), primaryMat);
            crest.position.set(0, 1.92, -0.05);
            const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 10), goldMat);
            sunDisc.position.set(0, 2.02, 0.08);
            group.add(beak, crest, sunDisc);
          } else if (style.id === 'cobra') {
            // Royal hooded cobra crown
            const hood = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.28, 0.55, 10), primaryMat);
            hood.scale.set(1.15, 1, 0.45);
            hood.position.set(0, 1.78, -0.08);
            const serpent = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.32, 6), goldMat);
            serpent.position.set(0, 1.92, 0.24);
            serpent.rotation.x = 0.3;
            group.add(hood, serpent);
          } else if (style.id === 'scribe') {
            // Tall wrapped desert turban + scroll
            const turban = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.14, 10, 16), new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.75 }));
            turban.rotation.x = Math.PI / 2;
            turban.position.y = 1.78;
            const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.09), goldMat);
            gem.position.set(0, 1.80, 0.34);
            const scroll = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.55, 8), new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.7 }));
            scroll.rotation.z = Math.PI / 2;
            scroll.position.set(0, 0.85, 0.44);
            group.add(turban, gem, scroll);
          } else {
            // Pharaoh striped nemes + golden crown
            const nemes = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.54, 0.78, 8), primaryMat);
            nemes.position.set(0, 1.54, -0.06);
            const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.30, 0.42, 10), goldMat);
            crown.position.y = 1.98;
            group.add(nemes, crown);
          }

          if (isAI) {
            // Small glowing antenna on robot characters
            const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.36, 6), darkMat);
            ant.position.set(0, 2.24, 0);
            const tip = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
            tip.position.set(0, 2.44, 0);
            group.add(ant, tip);
          }

          return group;
        },

        /* Rebuild/update all 3D character stations around the perimeter of the board. */
        syncPlayers(players, currentPlayerIdx, phase, desertTiles, hostSid = null) {
          if (!this.ready) return;
          // Remove stations for seats no longer present
          const activeSeats = new Set((players || []).map((p, idx) => (p.seat != null ? p.seat : idx)));
          Object.keys(this.playerStations).forEach((k) => {
            const seat = Number(k);
            if (!activeSeats.has(seat)) {
              this.scene.remove(this.playerStations[seat].group);
              delete this.playerStations[seat];
            }
          });

          const list = players || [];
          const count = Math.max(list.length, 1);
          const curPlayer = (phase === 'playing' && list[currentPlayerIdx]) ? list[currentPlayerIdx] : null;
          this.activeTurnSeat = curPlayer ? (curPlayer.seat != null ? curPlayer.seat : currentPlayerIdx) : null;
          const hostSeatCandidates = list.filter((x) => !x.isAI && hostSid && x.sid === hostSid).map((x, i) => (x.seat != null ? x.seat : i));
          const hostPrimarySeat = hostSeatCandidates.length ? Math.min(...hostSeatCandidates) : null;

          list.forEach((p, idx) => {
            const seat = p.seat != null ? p.seat : idx;
            const style = CHAR_STYLES[seat % CHAR_STYLES.length];
            const isHostSeat = !p.isAI && ((hostPrimarySeat !== null && seat === hostPrimarySeat) || !!p.isHost);
            // Spread players evenly around the outer board perimeter
            const angle = (idx / count) * Math.PI * 2 + Math.PI * 0.25;
            const charRadius = 12.6;
            const x = Math.cos(angle) * charRadius;
            const z = Math.sin(angle) * charRadius;
            // Facing inward toward (0,0,0)
            const faceAngle = Math.atan2(-x, -z);

            let st = this.playerStations[seat];
            if (!st || st.isAI !== !!p.isAI) {
              if (st) this.scene.remove(st.group);
              const group = new THREE.Group();

              // Coloured octagonal pedestal
              const ped = new THREE.Mesh(
                new THREE.CylinderGeometry(1.15, 1.30, 0.22, 8),
                new THREE.MeshStandardMaterial({ color: 0x3b2412, roughness: 0.75 })
              );
              ped.position.y = 0.04;
              ped.receiveShadow = true;
              group.add(ped);

              const trim = new THREE.Mesh(
                new THREE.TorusGeometry(1.18, 0.06, 8, 24),
                new THREE.MeshStandardMaterial({ color: style.hex, emissive: style.hex, emissiveIntensity: 0.25, roughness: 0.4 })
              );
              trim.rotation.x = Math.PI / 2;
              trim.position.y = 0.16;
              group.add(trim);

              // Active-turn glowing halo
              const halo = new THREE.Mesh(
                new THREE.RingGeometry(1.25, 1.62, 32),
                new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
              );
              halo.rotation.x = -Math.PI / 2;
              halo.position.y = 0.14;
              halo.visible = false;
              group.add(halo);

              // Sculpted 3D figurine
              const figure = this.createCharacterFigurine(seat, !!p.isAI);
              figure.position.y = 0.15;
              group.add(figure);

              // Golden 3D Host Crown marker floating just above the host's head
              const hostCrown = new THREE.Group();
              const crownBand = new THREE.Mesh(
                new THREE.TorusGeometry(0.28, 0.05, 8, 18),
                new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xb45309, emissiveIntensity: 0.45, roughness: 0.2, metalness: 0.85 })
              );
              crownBand.rotation.x = Math.PI / 2;
              hostCrown.add(crownBand);
              for (let pt = 0; pt < 5; pt++) {
                const pa = (pt / 5) * Math.PI * 2;
                const spike = new THREE.Mesh(
                  new THREE.ConeGeometry(0.06, 0.18, 5),
                  new THREE.MeshStandardMaterial({ color: 0xfde68a, emissive: 0xd97706, emissiveIntensity: 0.35, metalness: 0.8, roughness: 0.2 })
                );
                spike.position.set(Math.cos(pa) * 0.26, 0.11, Math.sin(pa) * 0.26);
                hostCrown.add(spike);
              }
              hostCrown.position.y = 2.48;
              hostCrown.visible = false;
              group.add(hostCrown);

              // Presence orb beside shoulder
              const orb = new THREE.Mesh(
                new THREE.SphereGeometry(0.16, 10, 10),
                new THREE.MeshBasicMaterial({ color: 0x34d399 })
              );
              orb.position.set(0.85, 1.65, 0.2);
              group.add(orb);

              // Floating nameplate sprite
              const spriteMat = new THREE.SpriteMaterial({ transparent: true, depthTest: false });
              const nameplate = new THREE.Sprite(spriteMat);
              nameplate.position.set(0, 3.18, 0);
              nameplate.scale.set(3.6, 0.96, 1);
              group.add(nameplate);

              // Player side mat / tray directly in front of character (+Z local toward track)
              const trayBase = new THREE.Mesh(
                new THREE.BoxGeometry(3.2, 0.10, 1.55),
                new THREE.MeshStandardMaterial({ color: 0x452812, roughness: 0.85 })
              );
              trayBase.position.set(0, 0.06, 2.05);
              trayBase.receiveShadow = true;
              group.add(trayBase);

              const trayBorder = new THREE.Mesh(
                new THREE.BoxGeometry(3.28, 0.04, 1.62),
                new THREE.MeshStandardMaterial({ color: style.hex, roughness: 0.5 })
              );
              trayBorder.position.set(0, 0.02, 2.05);
              group.add(trayBorder);

              const trayContents = new THREE.Group();
              trayContents.position.set(0, 0.12, 2.05);
              group.add(trayContents);

              this.scene.add(group);
              st = { group, figure, halo, hostCrown, orb, nameplate, trayContents, isAI: !!p.isAI, seat };
              this.playerStations[seat] = st;
            }

            st.group.position.set(x, 0, z);
            st.group.rotation.y = faceAngle;
            st.group.updateMatrixWorld(true);

            // Compute world coordinates for flying coins/cards/tickets to this player's tray
            st.coinWorld = new THREE.Vector3(-1.05, 0.45, 2.05).applyMatrix4(st.group.matrixWorld);
            st.cardWorld = new THREE.Vector3(0.35, 0.45, 2.05).applyMatrix4(st.group.matrixWorld);
            st.ticketWorld = new THREE.Vector3(-0.35, 0.45, 2.05).applyMatrix4(st.group.matrixWorld);
            st.tileWorld = new THREE.Vector3(1.15, 0.45, 2.05).applyMatrix4(st.group.matrixWorld);

            const isTurn = phase === 'playing' && idx === currentPlayerIdx;
            st.halo.visible = isTurn;
            if (st.hostCrown) st.hostCrown.visible = isHostSeat;

            // Presence status color
            const connected = p.isAI ? true : (p.connected !== false);
            const statusColor = p.isAI ? '#38bdf8' : (connected ? '#34d399' : '#f43f5e');
            st.orb.material.color.set(statusColor);

            // Update nameplate texture when changed
            const labelTop = `${isHostSeat ? '👑 ' : ''}${style.icon} ${p.name}${p.isAI ? ' 🤖' : ''}`;
            const statusTag = p.isAI ? 'BOT' : (connected ? '' : 'OFFLINE');
            const labelSub = `${p.coins != null ? p.coins : 3}💰 · 🎟${p.pyramidTickets || 0} · 🃏${p.raceCardsLeft != null ? p.raceCardsLeft : 5}${statusTag ? ' · ' + statusTag : ''}`;
            const sig = `${labelTop}|${labelSub}|${statusColor}|${isHostSeat}`;
            if (st.lastNameSig !== sig) {
              if (st.nameplate.material.map) st.nameplate.material.map.dispose();
              st.nameplate.material.map = makeNameplateTexture(labelTop, labelSub, style.color, statusColor);
              st.nameplate.material.needsUpdate = true;
              st.lastNameSig = sig;
            }

            // Rebuild physical 3D tokens on player's side tray: coins, pyramid tickets, leg bet cards, finish cards, unplaced tile
            const hasTileOnBoard = Object.values(desertTiles || {}).some((t) => t.playerId === p.id);
            const traySig = JSON.stringify({
              c: p.coins, t: p.pyramidTickets || 0, b: p.legBets || [], f: p.raceCardsLeft, tile: !hasTileOnBoard
            });
            if (st.lastTraySig !== traySig) {
              st.lastTraySig = traySig;
              while (st.trayContents.children.length) st.trayContents.remove(st.trayContents.children[0]);

              // 1) Physical 3D Gold Coin stacks (left side of tray, x = -1.15..-0.75)
              const coinMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.25, metalness: 0.75 });
              const coinGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.055, 14);
              const totalCoins = Math.min(35, Math.max(0, p.coins || 0));
              for (let c = 0; c < totalCoins; c++) {
                const col = Math.floor(c / 6);
                const row = c % 6;
                const coin = new THREE.Mesh(coinGeo, coinMat);
                coin.position.set(-1.25 + (col % 3) * 0.34, 0.03 + row * 0.06, (col >= 3 ? -0.35 : 0.25));
                coin.castShadow = true;
                st.trayContents.add(coin);
              }

              // 2) Physical 3D Pyramid Tickets held this leg (center-left, x = -0.32)
              const tickets = p.pyramidTickets || 0;
              if (tickets > 0) {
                const tMat = new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.45, metalness: 0.2 });
                for (let k = 0; k < tickets; k++) {
                  const tm = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.045, 0.30), tMat);
                  tm.position.set(-0.32 + k * 0.03, 0.03 + k * 0.055, 0.28);
                  tm.rotation.y = k * 0.09;
                  tm.castShadow = true;
                  st.trayContents.add(tm);
                }
              }

              // 3) Physical 3D Leg Betting Cards taken this leg (center-right, fanned cleanly!)
              const bets = p.legBets || [];
              bets.forEach((bet, bi) => {
                const def = CAMEL_DEFS.find((d) => d.id === bet.camelId) || CAMEL_DEFS[0];
                const cardMat = new THREE.MeshStandardMaterial({
                  map: makeCardTexture(def.css, bet.value, def.name.slice(0, 3).toUpperCase()),
                  roughness: 0.4
                });
                const card = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.04, 0.64), cardMat);
                const bx = 0.08 + (bi % 4) * 0.28;
                const bz = bi < 4 ? 0.22 : -0.32;
                card.position.set(bx, 0.03 + bi * 0.025, bz);
                card.rotation.y = (bi - 1.5) * 0.08;
                card.castShadow = true;
                st.trayContents.add(card);
              });

              // 4) Remaining Finish Cards stack (back-left/center of tray)
              const fLeft = p.raceCardsLeft != null ? p.raceCardsLeft : 5;
              if (fLeft > 0) {
                const fMat = new THREE.MeshStandardMaterial({ color: style.hex, roughness: 0.5 });
                for (let fi = 0; fi < fLeft; fi++) {
                  const fc = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.035, 0.52), fMat);
                  fc.position.set(-0.32, 0.02 + fi * 0.04, -0.36);
                  fc.rotation.y = fi * 0.04;
                  fc.castShadow = true;
                  st.trayContents.add(fc);
                }
              }

              // 5) Unplaced Oasis/Mirage disc resting on right side of tray
              if (!hasTileOnBoard && phase === 'playing') {
                const tileDisc = new THREE.Mesh(
                  new THREE.CylinderGeometry(0.28, 0.30, 0.07, 16),
                  new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x064e3b, roughness: 0.4 })
                );
                tileDisc.position.set(1.25, 0.04, -0.32);
                tileDisc.castShadow = true;
                st.trayContents.add(tileDisc);
              }
            }
          });
        },

        /* Show lobby seats as 3D characters around the board before the race starts! */
        syncLobbySeats(seats, hostSid = null) {
          if (!this.ready) return;
          const pseudo = (seats || []).map((row) => ({
            id: row.pid || `seat-${row.seat}`,
            sid: row.sid || null,
            seat: row.seat,
            name: row.kind === 'ai' ? (row.name || 'Robot') : (row.name || 'Open Seat'),
            isAI: row.kind === 'ai',
            connected: row.kind === 'ai' ? true : !!row.name,
            coins: 3,
            pyramidTickets: 0,
            legBets: [],
            raceCardsLeft: 5
          }));
          this.syncPlayers(pseudo, -1, 'lobby', {}, hostSid);
        },

        createCamelMesh(def) {
          const group = new THREE.Group();
          const bodyMat = new THREE.MeshStandardMaterial({ color: def.hex, roughness: 0.45, metalness: 0.1 });
          const saddleMat = new THREE.MeshStandardMaterial({
            color: def.crazy ? 0xf59e0b : 0xfef3c7,
            roughness: 0.6
          });

          const torso = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.44, 1.12), bodyMat);
          torso.position.y = 0.56;
          torso.castShadow = true;
          group.add(torso);

          const hump = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.52), bodyMat);
          hump.position.set(0, 0.86, -0.05);
          hump.castShadow = true;
          group.add(hump);

          const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.14, 0.56), saddleMat);
          saddle.position.set(0, 0.72, -0.05);
          group.add(saddle);

          const neck = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.52, 0.24), bodyMat);
          neck.position.set(0, 0.88, 0.55);
          neck.rotation.x = 0.25;
          neck.castShadow = true;
          group.add(neck);

          const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.42), bodyMat);
          head.position.set(0, 1.14, 0.74);
          head.castShadow = true;
          group.add(head);

          const legGeo = new THREE.BoxGeometry(0.14, 0.44, 0.14);
          [[-0.22, 0.36], [0.22, 0.36], [-0.22, -0.36], [0.22, -0.36]].forEach(([lx, lz]) => {
            const leg = new THREE.Mesh(legGeo, bodyMat);
            leg.position.set(lx, 0.22, lz);
            leg.castShadow = true;
            group.add(leg);
          });

          return group;
        },

        buildCamels() {
          CAMEL_DEFS.forEach((def, idx) => {
            const mesh = this.createCamelMesh(def);
            const sp = this.spaceCoords[idx % 16];
            mesh.position.set(sp.x, 0.22, sp.z);
            this.scene.add(mesh);
            this.camelMeshes[def.id] = mesh;
            this.camelTargets[def.id] = {
              x: sp.x, y: 0.22, z: sp.z, rotY: sp.heading + (def.crazy ? Math.PI : 0)
            };
          });
        },

        syncTickets(left) {
          if (!this.ticketStack) return;
          this.ticketStack.children.forEach((ticket, i) => { ticket.visible = i < left; });
        },

        syncCamels(stacks, instant = false, finishRunoff = null, crazyRunoff = null) {
          if (!this.ready) return;
          const placed = new Set();
          const placeStackAt = (stack, coord, baseHeight = 0) => {
            if (!coord || !Array.isArray(stack)) return;
            stack.forEach((camelId, idx) => {
              const heightIdx = baseHeight + idx;
              placed.add(camelId);
              const def = CAMEL_DEFS.find(c => c.id === camelId);
              const target = {
                x: coord.x,
                y: 0.22 + heightIdx * 0.96,
                z: coord.z,
                rotY: coord.heading + (def && def.crazy ? Math.PI : 0)
              };
              this.camelTargets[camelId] = target;
              const mesh = this.camelMeshes[camelId];
              if (mesh) {
                mesh.visible = true;
                if (instant) {
                  mesh.position.set(target.x, target.y, target.z);
                  mesh.rotation.y = target.rotY;
                }
              }
            });
          };

          for (let s = 0; s < 16; s++) {
            placeStackAt((stacks && stacks[s]) || [], this.spaceCoords[s], 0);
          }
          if (Array.isArray(finishRunoff)) {
            finishRunoff.forEach((stack, fIdx) => {
              const underCount = (stacks && stacks[fIdx]) ? stacks[fIdx].length : 0;
              placeStackAt(stack, this.finishCoords[fIdx], underCount);
            });
          }
          if (Array.isArray(crazyRunoff)) {
            crazyRunoff.forEach((stack, cIdx) => {
              const spIdx = 15 - cIdx;
              const underCount = (stacks && stacks[spIdx]) ? stacks[spIdx].length : 0;
              placeStackAt(stack, this.crazyFinishCoords[cIdx], underCount);
            });
          }
          // Hide any camel not yet placed on the track (e.g. during opening setup or history scrub)
          Object.keys(this.camelMeshes).forEach((id) => {
            if (!placed.has(id)) {
              const mesh = this.camelMeshes[id];
              if (mesh) mesh.visible = false;
            }
          });
        },

        syncDesertTiles(desertTiles, players) {
          if (!this.ready) return;
          Object.values(this.tileMeshes).forEach(m => this.scene.remove(m));
          this.tileMeshes = {};

          Object.entries(desertTiles || {}).forEach(([spaceKey, tile]) => {
            const s = parseInt(spaceKey, 10);
            const sp = this.spaceCoords[s];
            if (!sp) return;
            const isOasis = tile.type === 'oasis';
            const owner = (players || []).find((pl) => pl.id === tile.playerId);
            const ownerStyle = owner ? CHAR_STYLES[((owner.seat != null ? owner.seat : owner.index) || 0) % CHAR_STYLES.length] : CHAR_STYLES[0];
            const ownerColor = ownerStyle.hex;
            const ownerName = owner ? owner.name : 'Player';
            const clickData = { clickKind: 'desertTile', spaceIdx: s, ownerId: tile.playerId, tileType: tile.type };

            const group = new THREE.Group();
            group.userData = clickData;
            const plate = new THREE.Mesh(
              new THREE.CylinderGeometry(0.86, 0.92, 0.16, 20),
              new THREE.MeshStandardMaterial({
                color: isOasis ? 0x10b981 : 0xe11d48,
                emissive: isOasis ? 0x065f46 : 0x881337,
                emissiveIntensity: 0.45,
                roughness: 0.32
              })
            );
            plate.position.y = 0.25;
            plate.userData = clickData;
            group.add(plate);

            // Bold owner-colour rim around the tile so ownership is unmistakable
            const ring = new THREE.Mesh(
              new THREE.TorusGeometry(0.89, 0.085, 10, 28),
              new THREE.MeshStandardMaterial({ color: ownerColor, emissive: ownerColor, emissiveIntensity: 0.28, roughness: 0.35 })
            );
            ring.rotation.x = Math.PI / 2;
            ring.position.y = 0.31;
            ring.userData = clickData;
            group.add(ring);

            // Crisp Cheer (+1) or Boo (-1) face on top of the disc
            const c = document.createElement('canvas');
            c.width = 160; c.height = 160;
            const ctx = c.getContext('2d');
            ctx.fillStyle = isOasis ? '#059669' : '#e11d48';
            ctx.beginPath(); ctx.arc(80, 80, 76, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = ownerStyle.color;
            ctx.lineWidth = 8;
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 46px Inter, sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(isOasis ? '+1' : '−1', 80, 62);
            ctx.font = '800 26px Inter, sans-serif';
            ctx.fillStyle = isOasis ? '#d1fae5' : '#ffe4e6';
            ctx.fillText(isOasis ? 'CHEER' : 'BOO', 80, 114);
            const top = new THREE.Mesh(
              new THREE.CircleGeometry(0.75, 24),
              new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c) })
            );
            top.rotation.x = -Math.PI / 2;
            top.position.y = 0.34;
            top.userData = clickData;
            group.add(top);

            // Raised spectator signpost + clear billboard badge showing Owner + CHEER/BOO
            const outX = Math.cos(sp.angle) * 0.72;
            const outZ = Math.sin(sp.angle) * 0.72;
            const post = new THREE.Mesh(
              new THREE.CylinderGeometry(0.055, 0.065, 1.15, 8),
              new THREE.MeshStandardMaterial({ color: ownerColor, roughness: 0.45 })
            );
            post.position.set(outX, 0.85, outZ);
            post.userData = clickData;
            group.add(post);

            const sign = makeDesertTileSignSprite(ownerName, ownerStyle.icon, ownerStyle.color, isOasis);
            sign.position.set(outX, 1.72, outZ);
            sign.userData = clickData;
            group.add(sign);

            group.position.set(sp.x, 0, sp.z);
            this.scene.add(group);
            this.tileMeshes[s] = group;
          });
        },

        spawnFloatingBadge(posVec, text, bgCss, borderCss, textCss = '#ffffff', { scaleMul = 1.0, riseH = 1.85, dur = 1.55 } = {}) {
          if (!this.ready || document.hidden) return;
          const sprite = makePointsBadgeSprite(text, bgCss, borderCss, textCss, scaleMul);
          sprite.position.copy(posVec);
          this.scene.add(sprite);
          this.floatingBadges.push({ sprite, baseY: posVec.y, riseH, t: 0, dur });
        },

        cancellablePause(ms, gen = this.animGen) {
          if (gen !== this.animGen) return Promise.resolve(false);
          return new Promise((resolve) => {
            const entry = {
              id: null,
              resolve: (ok) => {
                const idx = this.pauseTimers.indexOf(entry);
                if (idx !== -1) this.pauseTimers.splice(idx, 1);
                resolve(ok);
              }
            };
            entry.id = setTimeout(() => entry.resolve(gen === this.animGen), ms);
            this.pauseTimers.push(entry);
          });
        },

        clearFlights() {
          if (!this.ready) return;
          this.animGen = (this.animGen || 0) + 1;
          this.pyramidShakeT = 0;
          while (this.pauseTimers && this.pauseTimers.length) {
            const pt = this.pauseTimers.pop();
            clearTimeout(pt.id);
            pt.resolve(false);
          }
          while (this.flights.length) {
            const f = this.flights.pop();
            this.scene.remove(f.mesh);
            if (f.resolve) f.resolve();
          }
          while (this.pulseRings.length) {
            this.scene.remove(this.pulseRings.pop().mesh);
          }
          while (this.scoringMeshes.length) {
            this.scene.remove(this.scoringMeshes.pop());
          }
          while (this.particles.length) {
            this.scene.remove(this.particles.pop().mesh);
          }
          while (this.floatingBadges && this.floatingBadges.length) {
            this.scene.remove(this.floatingBadges.pop().sprite);
          }
          // Ensure no player figurine was left hidden if a scoring spotlight was interrupted
          Object.values(this.playerStations).forEach((st) => {
            if (st.figure) st.figure.visible = true;
          });
          if (this.camelAnim) {
            const done = this.camelAnim.resolve;
            this.camelAnim = null;
            if (done) done();
          }
        },

        clearRolledDice() {
          if (!this.ready) return;
          this.rolledDiceMeshes.forEach(m => this.scene.remove(m));
          this.rolledDiceMeshes = [];
        },

        syncRolledDice(rolledDiceHistory) {
          if (!this.ready) return;
          this.clearRolledDice();
          (rolledDiceHistory || []).forEach((d, idx) => {
            const die = new THREE.Mesh(
              new THREE.BoxGeometry(0.60, 0.60, 0.60),
              new THREE.MeshStandardMaterial({ map: makeDieTexture(d.colorHex, d.value), roughness: 0.35 })
            );
            die.castShadow = true;
            die.position.set(-0.3 + idx * 0.78, 0.46, 3.15);
            this.scene.add(die);
            this.rolledDiceMeshes.push(die);
          });
        },

        /* Direct 3D board space highlighting for Oasis/Mirage placement (zero dialogs!) */
        setPlacementMode(validSpaces, tileType) {
          if (!this.ready) return;
          if (!validSpaces || !validSpaces.length) {
            this.placementMode = null;
            this.spaceHighlights.forEach((h) => { h.visible = false; });
            return;
          }
          const validSet = new Set(validSpaces);
          this.placementMode = { validSet, tileType };
          const col = tileType === 'oasis' ? 0x10b981 : 0xf43f5e;
          this.spaceHighlights.forEach((h, idx) => {
            h.visible = validSet.has(idx);
            h.material.color.setHex(col);
          });
        },

        /* ===================================================================
           PROMISE-BASED 3D ANIMATIONS FOR EVERY ACTION
           =================================================================== */
        spawnFlight(mesh, fromVec, toVec, { arcH = 2.6, dur = 0.48, spin = true, removeOnEnd = true } = {}) {
          if (!this.ready) return Promise.resolve();
          if (document.hidden) {
            if (!removeOnEnd) {
              mesh.position.copy(toVec);
              this.scene.add(mesh);
            }
            return Promise.resolve();
          }
          mesh.position.copy(fromVec);
          this.scene.add(mesh);
          return new Promise((resolve) => {
            this.flights.push({
              mesh,
              from: fromVec.clone(),
              to: toVec.clone(),
              arcH,
              t: 0,
              dur,
              spin,
              removeOnEnd,
              resolve
            });
          });
        },

        spawnPulseRing(spaceIdx, colorHex) {
          if (!this.ready) return;
          const sp = this.spaceCoords[spaceIdx];
          if (!sp) return;
          const mesh = new THREE.Mesh(
            new THREE.RingGeometry(0.6, 0.95, 28),
            new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
          );
          mesh.rotation.x = -Math.PI / 2;
          mesh.position.set(sp.x, 0.38, sp.z);
          this.scene.add(mesh);
          this.pulseRings.push({ mesh, t: 0, dur: 0.55 });
        },

        animatePyramidRoll({ playerSeat, dieColorHex, steps, slotIdx }) {
          if (!this.ready) return Promise.resolve();
          const gen = this.animGen;
          this.pyramidShakeT = 0.42;

          // 1) Pyramid ticket flies from board ticket stack to the acting player's 3D tray
          const st = this.playerStations[playerSeat];
          const pTicket = st
            ? this.spawnFlight(
                new THREE.Mesh(
                  new THREE.BoxGeometry(0.65, 0.06, 0.46),
                  new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.4, metalness: 0.2 })
                ),
                this.ticketOrigin,
                st.ticketWorld,
                { arcH: 3.0, dur: 0.46, spin: true }
              )
            : Promise.resolve();

          // 2) 3D die erupts from pyramid apex onto the dice rug
          const dieMesh = new THREE.Mesh(
            new THREE.BoxGeometry(0.60, 0.60, 0.60),
            new THREE.MeshStandardMaterial({ map: makeDieTexture(dieColorHex, steps), roughness: 0.35 })
          );
          dieMesh.castShadow = true;
          const targetSlot = new THREE.Vector3(-0.3 + Math.min(4, Math.max(0, slotIdx || 0)) * 0.78, 0.46, 3.15);
          const pDie = this.spawnFlight(
            dieMesh,
            new THREE.Vector3(0, 3.3, 0),
            targetSlot,
            { arcH: 2.0, dur: 0.48, spin: true, removeOnEnd: false }
          ).then(() => {
            if (gen !== this.animGen) return;
            dieMesh.rotation.set(0, 0, 0);
            this.rolledDiceMeshes.push(dieMesh);
          });

          return Promise.all([pTicket, pDie]);
        },

        /* Animate an opening CAMEL_PLACED event: rattle pyramid, toss setup die onto the rug,
         * and hop the camel onto the track from the start/finish gate to its rolled space! */
        animateCamelPlacement({ camelId, isCrazy, steps, spaceIdx, heightIdx, dieColorHex, slotIdx }) {
          if (!this.ready) return Promise.resolve();
          const gen = this.animGen;
          const mesh = this.camelMeshes[camelId];
          const def = CAMEL_DEFS.find((c) => c.id === camelId);
          if (!mesh) return Promise.resolve();

          this.pyramidShakeT = 0.28;

          // 1) Setup die pops out of pyramid onto a compact 7-slot row on the dice rug
          const dieMesh = new THREE.Mesh(
            new THREE.BoxGeometry(0.52, 0.52, 0.52),
            new THREE.MeshStandardMaterial({ map: makeDieTexture(dieColorHex, steps), roughness: 0.35 })
          );
          dieMesh.castShadow = true;
          const idx = Math.min(6, Math.max(0, slotIdx || 0));
          const targetSlot = new THREE.Vector3(-0.7 + idx * 0.62, 0.42, 3.15);
          const pDie = this.spawnFlight(
            dieMesh,
            new THREE.Vector3(0, 3.3, 0),
            targetSlot,
            { arcH: 1.7, dur: 0.32, spin: true, removeOnEnd: false }
          ).then(() => {
            if (gen !== this.animGen) return;
            dieMesh.rotation.set(0, 0, 0);
            this.rolledDiceMeshes.push(dieMesh);
          });

          // 2) Camel trots onto the track through the start gate (or finish gate if crazy)
          const radius = 7.4;
          const entryAngle = isCrazy
            ? (15.8 / 16) * Math.PI * 2 - Math.PI / 2
            : (-0.8 / 16) * Math.PI * 2 - Math.PI / 2;
          const entryPoint = {
            x: Math.cos(entryAngle) * radius,
            z: Math.sin(entryAngle) * radius,
            angle: entryAngle,
            heading: -entryAngle
          };

          const path = [entryPoint];
          if (isCrazy) {
            for (let s = 15; s >= spaceIdx; s--) path.push(s);
          } else {
            for (let s = 0; s <= spaceIdx; s++) path.push(s);
          }

          const spDest = this.spaceCoords[spaceIdx] || this.spaceCoords[0];
          const target = {
            x: spDest.x,
            y: 0.22 + (heightIdx || 0) * 0.96,
            z: spDest.z,
            rotY: spDest.heading + (isCrazy ? Math.PI : 0)
          };
          this.camelTargets[camelId] = target;
          mesh.visible = true;
          if (document.hidden) {
            mesh.position.set(target.x, target.y, target.z);
            mesh.rotation.y = target.rotY;
            return pDie;
          }
          mesh.position.set(entryPoint.x, 0.22, entryPoint.z);
          mesh.rotation.y = entryPoint.heading + (isCrazy ? Math.PI : 0);

          const waypointY = this.computeWaypointHeights([camelId], path, 0.22, target.y);
          const pCamel = new Promise((resolve) => {
            this.camelAnim = {
              movingGroup: [camelId],
              path,
              waypointY,
              landUnder: false,
              tileHit: null,
              tileTriggered: false,
              players: [],
              segIdx: 0,
              segT: 0,
              pauseT: 0,
              segDur: 0.22,
              resolve: () => {
                if (gen === this.animGen) this.spawnPulseRing(spaceIdx, def ? def.hex : 0xfbbf24);
                resolve();
              }
            };
          });

          return Promise.all([pDie, pCamel]);
        },

        /* Compute resting Y height at each waypoint so jumping camels hop cleanly ON TOP OF
         * any camels occupying intermediate or destination spaces (never clipping through or swerving aside). */
        computeWaypointHeights(movingGroup, path, startY, finalY) {
          const movingSet = new Set(movingGroup || []);
          return path.map((entry, idx) => {
            if (idx === 0) return startY;
            if (idx === path.length - 1) return finalY;
            const sp = this.coordForSpace(entry);
            if (!sp) return 0.22;
            let otherCount = 0;
            Object.keys(this.camelMeshes).forEach((cid) => {
              if (movingSet.has(cid)) return;
              const m = this.camelMeshes[cid];
              const t = this.camelTargets[cid];
              if (!m || !m.visible || !t) return;
              if (Math.hypot(t.x - sp.x, t.z - sp.z) < 0.35) otherCount += 1;
            });
            return 0.22 + otherCount * 0.96;
          });
        },

        /* Full space-by-space stacked camel animation — including 1-step mirage
         * going forward, triggering the mirage flash + coin to owner, and hopping
         * back underneath any existing stack! */
        animateCamelMove({ movingGroup, path, landUnder, tileHit, players }) {
          if (!this.ready || !movingGroup || !movingGroup.length || !path || path.length < 2 || document.hidden) {
            return Promise.resolve();
          }
          const bottomMesh = this.camelMeshes[movingGroup[0]];
          const startY = bottomMesh ? bottomMesh.position.y : 0.22;
          const baseTarget = this.camelTargets[movingGroup[0]];
          const finalY = baseTarget ? baseTarget.y : 0.22;
          const waypointY = this.computeWaypointHeights(movingGroup, path, startY, finalY);
          return new Promise((resolve) => {
            this.camelAnim = {
              movingGroup: [...movingGroup],
              path: [...path],
              waypointY,
              landUnder: !!landUnder,
              tileHit: tileHit || null,
              tileTriggered: false,
              players: players || [],
              segIdx: 0,
              segT: 0,
              pauseT: 0,
              segDur: 0.30,
              resolve
            };
          });
        },

        animateLegBet({ playerSeat, camelId, value }) {
          if (!this.ready) return Promise.resolve();
          const st = this.playerStations[playerSeat];
          const stack = this.legStackMeshes[camelId];
          if (!st || !stack) return Promise.resolve();
          const def = stack.def;
          const card = new THREE.Mesh(
            new THREE.BoxGeometry(0.65, 0.05, 0.90),
            new THREE.MeshStandardMaterial({ map: makeCardTexture(def.css, value, def.name.toUpperCase()), roughness: 0.4 })
          );
          card.castShadow = true;
          return this.spawnFlight(card, stack.worldPos, st.cardWorld, { arcH: 3.2, dur: 0.50, spin: true });
        },

        animateDesertTile({ playerSeat, spaceIdx, fromSpaceIdx = null, tileType }) {
          if (!this.ready) return Promise.resolve();
          const gen = this.animGen;
          const st = this.playerStations[playerSeat];
          const sp = this.spaceCoords[spaceIdx];
          if (!sp) return Promise.resolve();
          const prevSp = fromSpaceIdx != null ? this.spaceCoords[fromSpaceIdx] : null;
          const from = prevSp
            ? new THREE.Vector3(prevSp.x, 0.35, prevSp.z)
            : (st ? st.tileWorld : new THREE.Vector3(0, 3, 0));
          const to = new THREE.Vector3(sp.x, 0.28, sp.z);
          const isOasis = tileType === 'oasis';
          const style = CHAR_STYLES[((playerSeat || 0) % CHAR_STYLES.length + CHAR_STYLES.length) % CHAR_STYLES.length];
          const disc = new THREE.Group();
          const body = new THREE.Mesh(
            new THREE.CylinderGeometry(0.76, 0.82, 0.14, 18),
            new THREE.MeshStandardMaterial({ color: isOasis ? 0x10b981 : 0xe11d48, roughness: 0.35 })
          );
          const rim = new THREE.Mesh(
            new THREE.TorusGeometry(0.80, 0.075, 8, 24),
            new THREE.MeshStandardMaterial({ color: style.hex, roughness: 0.4 })
          );
          rim.rotation.x = Math.PI / 2;
          rim.position.y = 0.04;
          disc.add(body, rim);
          const isFlip = fromSpaceIdx != null && fromSpaceIdx === spaceIdx;
          return this.spawnFlight(disc, from, to, {
            arcH: isFlip ? 2.1 : 2.6,
            dur: isFlip ? 0.36 : 0.44,
            spin: isFlip || fromSpaceIdx != null
          }).then(() => {
            if (gen === this.animGen) this.spawnPulseRing(spaceIdx, isOasis ? 0x10b981 : 0xf43f5e);
          });
        },

        animateRaceBet({ playerSeat, betType }) {
          if (!this.ready) return Promise.resolve();
          const st = this.playerStations[playerSeat];
          const pile = betType === 'loser' ? this.finishPiles.loser : this.finishPiles.winner;
          if (!st || !pile) return Promise.resolve();
          const style = CHAR_STYLES[playerSeat % CHAR_STYLES.length];
          const card = new THREE.Mesh(
            new THREE.BoxGeometry(0.62, 0.05, 0.88),
            new THREE.MeshStandardMaterial({ color: style.hex, roughness: 0.45 })
          );
          return this.spawnFlight(card, st.cardWorld, pile.worldPos, { arcH: 3.2, dur: 0.48, spin: true });
        },

        animateCoinToPlayer(fromVec, playerSeat) {
          if (!this.ready) return Promise.resolve();
          const st = this.playerStations[playerSeat];
          if (!st) return Promise.resolve();
          const coin = new THREE.Mesh(
            new THREE.CylinderGeometry(0.22, 0.22, 0.08, 14),
            new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.2, metalness: 0.8 })
          );
          return this.spawnFlight(coin, fromVec, st.coinWorld, { arcH: 2.8, dur: 0.45, spin: true });
        },

        /* Vibrant 3D confetti fountain shooting UPWARD for positive scores! */
        spawnConfettiBurst(origin, count = 42) {
          if (!this.ready || document.hidden) return;
          const colors = [0xfbbf24, 0x34d399, 0x38bdf8, 0xf472b6, 0xa855f7, 0xf97316, 0xfef08a, 0x22c55e];
          const geo = new THREE.BoxGeometry(0.18, 0.03, 0.30);
          for (let i = 0; i < count; i++) {
            const mat = new THREE.MeshStandardMaterial({
              color: colors[i % colors.length],
              emissive: colors[i % colors.length],
              emissiveIntensity: 0.25,
              roughness: 0.35
            });
            const m = new THREE.Mesh(geo, mat);
            m.position.copy(origin).add(new THREE.Vector3(
              (Math.random() - 0.5) * 1.4,
              (Math.random() - 0.3) * 0.5,
              (Math.random() - 0.5) * 1.4
            ));
            const angle = Math.random() * Math.PI * 2;
            const speed = 1.4 + Math.random() * 3.4;
            this.scene.add(m);
            this.particles.push({
              mesh: m,
              vx: Math.cos(angle) * speed,
              vy: 4.8 + Math.random() * 4.4,   // flies UP joyfully!
              vz: Math.sin(angle) * speed,
              rx: (Math.random() - 0.5) * 14,
              ry: (Math.random() - 0.5) * 14,
              rz: (Math.random() - 0.5) * 14,
              gravity: 5.2,
              drag: 0.965,                     // airy flutter
              t: 0,
              dur: 1.7 + Math.random() * 0.65
            });
          }
        },

        /* 3D crumbling chocolate-chip cookie animation for negative scores! */
        async spawnCrumblingCookie(origin) {
          if (!this.ready || document.hidden) return;
          const gen = this.animGen;
          // Show whole chocolate-chip cookie briefly, wobble/crack, then shatter into tumbling crumbs!
          const cookieGroup = new THREE.Group();
          const doughMat = new THREE.MeshStandardMaterial({ color: 0xc68642, roughness: 0.85 });
          const chipMat = new THREE.MeshStandardMaterial({ color: 0x3b1f0e, roughness: 0.5 });
          const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.76, 0.22, 16), doughMat);
          disc.rotation.x = Math.PI / 2;
          cookieGroup.add(disc);
          // Chocolate chips embedded on both faces
          const chipOffsets = [[-0.28, 0.18], [0.22, 0.28], [0.02, -0.05], [-0.25, -0.26], [0.30, -0.18], [0.05, 0.38]];
          chipOffsets.forEach(([cx, cy]) => {
            const chip = new THREE.Mesh(new THREE.SphereGeometry(0.09, 6, 6), chipMat);
            chip.position.set(cx, cy, 0.10);
            cookieGroup.add(chip);
          });
          cookieGroup.position.copy(origin);
          this.scene.add(cookieGroup);
          this.scoringMeshes.push(cookieGroup);

          // Brief crack/shake wobble (220ms)
          const t0 = performance.now();
          await new Promise((resolve) => {
            const step = () => {
              const dt = (performance.now() - t0) / 220;
              if (dt >= 1 || !this.ready || gen !== this.animGen) { resolve(); return; }
              cookieGroup.position.x = origin.x + Math.sin(dt * 36) * 0.12;
              cookieGroup.rotation.z = Math.sin(dt * 28) * 0.22;
              requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          });

          // Remove intact cookie & burst into crumbling dough chunks + chocolate chips!
          this.scene.remove(cookieGroup);
          const sIdx = this.scoringMeshes.indexOf(cookieGroup);
          if (sIdx !== -1) this.scoringMeshes.splice(sIdx, 1);
          if (gen !== this.animGen || !this.ready) return;

          const crumbGeo = new THREE.DodecahedronGeometry(0.18, 0);
          const chipGeo = new THREE.DodecahedronGeometry(0.10, 0);
          for (let i = 0; i < 28; i++) {
            const isChip = i % 4 === 0;
            const m = new THREE.Mesh(isChip ? chipGeo : crumbGeo, isChip ? chipMat : doughMat);
            const sc = isChip ? (0.8 + Math.random() * 0.5) : (0.55 + Math.random() * 0.95);
            m.scale.set(sc, sc * 0.72, sc * 0.9);
            m.position.copy(origin).add(new THREE.Vector3(
              (Math.random() - 0.5) * 0.9,
              (Math.random() - 0.5) * 0.5,
              (Math.random() - 0.5) * 0.9
            ));
            const ang = Math.random() * Math.PI * 2;
            const spd = 0.8 + Math.random() * 2.4;
            this.scene.add(m);
            this.particles.push({
              mesh: m,
              vx: Math.cos(ang) * spd,
              vy: 0.6 + Math.random() * 1.8,   // slight crack pop then falls!
              vz: Math.sin(ang) * spd,
              rx: (Math.random() - 0.5) * 11,
              ry: (Math.random() - 0.5) * 11,
              rz: (Math.random() - 0.5) * 11,
              gravity: 11.5,                   // crumbly downward fall
              drag: 0.99,
              t: 0,
              dur: 1.4 + Math.random() * 0.5
            });
          }
        },

        /* Per-player end-of-leg 3D spotlight ceremony above the pyramid:
         * For EACH player who had used pieces (one at a time):
         * 1) Player figurine + their used pieces FLY UP above the pyramid
         * 2) PAUSE & show +/- score badges + CONFETTI (positive) / CRUMBLING COOKIE (negative)
         * 3) Player floats BACK to their seat FIRST (updating coins & leaderboard +/-!)
         * 4) Used pieces fly BACK to their homes (tickets -> board, leg bets -> piles, desert tile -> tray)
         * 5) Next player! */
        async animateLegScoringBreakdown(breakdown, players, { onPlayerStart, onPlayerLanded, onPieceReturned, playPositive, playNegative } = {}) {
          const gen = this.animGen;
          if (!this.ready || !breakdown || !breakdown.length || document.hidden) {
            for (const b of (breakdown || [])) {
              if (onPlayerStart) onPlayerStart(b);
              if (onPlayerLanded) onPlayerLanded(b);
              if (onPieceReturned) {
                const tItem = (b.items || []).find((it) => it.kind === 'ticket');
                if (tItem && tItem.count > 0) {
                  for (let k = 0; k < tItem.count; k++) onPieceReturned({ kind: 'ticket', count: 1, playerId: b.playerId });
                }
                (b.items || []).filter((it) => it.kind === 'legBet').forEach((bet) => {
                  onPieceReturned({ kind: 'legBet', camelId: bet.camelId, value: bet.value, playerId: b.playerId });
                });
                if (b.desertTile && b.desertTile.spaceIdx != null) {
                  onPieceReturned({ kind: 'desertTile', playerId: b.playerId, spaceIdx: b.desertTile.spaceIdx });
                }
              }
            }
            return;
          }

          const pause = (ms) => this.cancellablePause(ms, gen);
          const pyramidSpot = new THREE.Vector3(0, 4.15, 0);
          const bank = new THREE.Vector3(0, 2.4, 0);

          for (const b of breakdown) {
            if (gen !== this.animGen) return;
            const pl = (players || []).find((p) => p.id === b.playerId);
            const seat = b.seat != null ? b.seat : (pl ? (pl.seat != null ? pl.seat : pl.index) : 0);
            const st = this.playerStations[seat];
            if (!st) {
              if (onPlayerStart) onPlayerStart(b);
              if (onPlayerLanded) onPlayerLanded(b);
              continue;
            }

            // Compute camera-facing right/forward vectors so fanned pieces always face the viewer!
            const camDir = new THREE.Vector3();
            this.camera.getWorldDirection(camDir);
            camDir.y = 0;
            if (camDir.lengthSq() < 0.001) camDir.set(0, 0, -1);
            camDir.normalize();
            const camRight = new THREE.Vector3(-camDir.z, 0, camDir.x).normalize();
            const faceCamYaw = Math.atan2(-camDir.x, -camDir.z);

            // Build all used pieces for THIS player
            const entryPieces = [];

            const ticketItem = (b.items || []).find((it) => it.kind === 'ticket');
            if (ticketItem && ticketItem.count > 0) {
              const ticketGroup = new THREE.Group();
              const topTex = makeCardTexture('#f59e0b', ticketItem.count > 1 ? `🎟×${ticketItem.count}` : '🎟', 'TICKET');
              const subTex = makeCardTexture('#fbbf24', '🎟', '+1💰');
              for (let ti = 0; ti < ticketItem.count; ti++) {
                const isTop = ti === ticketItem.count - 1;
                const tm = new THREE.Mesh(
                  new THREE.BoxGeometry(1.02, 0.085, 0.72),
                  new THREE.MeshStandardMaterial({ map: isTop ? topTex : subTex, roughness: 0.35 })
                );
                tm.position.set((ti - (ticketItem.count - 1) / 2) * 0.025, ti * 0.095, (ti - (ticketItem.count - 1) / 2) * 0.02);
                tm.rotation.y = (ti - (ticketItem.count - 1) / 2) * 0.06;
                tm.castShadow = true;
                ticketGroup.add(tm);
              }
              entryPieces.push({
                kind: 'ticket',
                count: ticketItem.count,
                playerId: b.playerId,
                mesh: ticketGroup,
                delta: ticketItem.delta,
                startPos: st.ticketWorld.clone().add(new THREE.Vector3(0, 0.3, 0)),
                homePos: this.ticketOrigin.clone(),
                badgeText: `+${ticketItem.delta}💰`,
                badgeBg: '#92400e',
                badgeBorder: '#fbbf24',
                badgeColor: '#fef3c7'
              });
            }

            (b.items || [])
              .filter((it) => it.kind === 'legBet')
              .slice()
              .sort((a, c) => (a.value || 0) - (c.value || 0))
              .forEach((bet) => {
              const def = CAMEL_DEFS.find((c) => c.id === bet.camelId) || CAMEL_DEFS[0];
              const stackSlot = this.legStackMeshes[bet.camelId];
              const mesh = new THREE.Mesh(
                new THREE.BoxGeometry(0.95, 0.08, 1.28),
                new THREE.MeshStandardMaterial({ map: makeCardTexture(def.css, bet.value, def.name.toUpperCase()), roughness: 0.35 })
              );
              mesh.castShadow = true;
              const positive = bet.delta >= 0;
              entryPieces.push({
                kind: 'legBet',
                camelId: bet.camelId,
                value: bet.value,
                playerId: b.playerId,
                mesh,
                delta: bet.delta,
                startPos: st.cardWorld.clone().add(new THREE.Vector3(0, 0.3, 0)),
                homePos: stackSlot ? stackSlot.worldPos.clone() : bank.clone(),
                badgeText: bet.label || `${positive ? '+' : '−'}${Math.abs(bet.delta)}💰`,
                badgeBg: positive ? '#065f46' : '#881337',
                badgeBorder: positive ? '#34d399' : '#fb7185',
                badgeColor: positive ? '#ecfdf5' : '#ffe4e6'
              });
            });

            if (b.desertTile && b.desertTile.spaceIdx != null) {
              const sp = this.spaceCoords[b.desertTile.spaceIdx];
              if (sp) {
                const isOasis = b.desertTile.type === 'oasis';
                const mesh = new THREE.Mesh(
                  new THREE.CylinderGeometry(0.76, 0.80, 0.14, 18),
                  new THREE.MeshStandardMaterial({
                    color: isOasis ? 0x10b981 : 0xe11d48,
                    emissive: isOasis ? 0x064e3b : 0x4c0519,
                    roughness: 0.35
                  })
                );
                mesh.castShadow = true;
                entryPieces.push({
                  kind: 'desertTile',
                  spaceIdx: b.desertTile.spaceIdx,
                  playerId: b.playerId,
                  mesh,
                  delta: 0,
                  startPos: new THREE.Vector3(sp.x, 0.45, sp.z),
                  homePos: st.tileWorld.clone().add(new THREE.Vector3(0, 0.2, 0)),
                  badgeText: isOasis ? '↩ Cheer' : '↩ Boo',
                  badgeBg: '#1e3a8a',
                  badgeBorder: '#38bdf8',
                  badgeColor: '#e0f2fe'
                });
              }
            }

            if (!entryPieces.length) {
              if (onPlayerStart) onPlayerStart(b);
              if (onPlayerLanded) onPlayerLanded(b);
              continue;
            }

            // Clear ONLY this player's tray/desert tile right as their pieces lift up!
            if (onPlayerStart) onPlayerStart(b);

            // Lay out pieces in a clean horizontal arc in front of the hovering player above the pyramid
            const n = entryPieces.length;
            entryPieces.forEach((ep, i) => {
              const offset = (i - (n - 1) / 2) * 1.95;
              ep.hoverPos = pyramidSpot.clone()
                .addScaledVector(camRight, offset)
                .addScaledVector(camDir, -1.65)
                .add(new THREE.Vector3(0, 0.45, 0));
            });

            // Create spotlight figurine (copy of this player's character) & hide seated figurine during flight
            const seatOrigin = new THREE.Vector3(st.group.position.x, 0.15, st.group.position.z);
            const spotlightFig = this.createCharacterFigurine(seat, !!(pl && pl.isAI));
            spotlightFig.scale.set(1.18, 1.18, 1.18);
            const hadHostCrown = !!(st.hostCrown && st.hostCrown.visible);
            if (st.figure) st.figure.visible = false;
            if (hadHostCrown) st.hostCrown.visible = false;
            this.scoringMeshes.push(spotlightFig);

            // BEAT 1: Player figurine + their used pieces FLY UP together above the pyramid!
            const figUp = this.spawnFlight(spotlightFig, seatOrigin, pyramidSpot, {
              arcH: 2.2, dur: 0.48, spin: false, removeOnEnd: false
            }).then(() => {
              spotlightFig.rotation.set(0, faceCamYaw, 0);
            });
            const piecesUp = entryPieces.map((ep) => {
              this.scoringMeshes.push(ep.mesh);
              return this.spawnFlight(ep.mesh, ep.startPos, ep.hoverPos, {
                arcH: 2.1, dur: 0.48, spin: true, removeOnEnd: false
              }).then(() => {
                ep.mesh.rotation.set(0.42, faceCamYaw, 0);
              });
            });
            await Promise.all([figUp, ...piecesUp]);
            if (gen !== this.animGen) return;

            // BEAT 2: Show floating +/- score badges + CONFETTI (positive) / CRUMBLING COOKIE (negative)!
            const activeBadges = [];
            let hasPos = false;
            let hasNeg = false;
            const fxJobs = [];

            entryPieces.forEach((ep) => {
              const sp = makePointsBadgeSprite(ep.badgeText, ep.badgeBg, ep.badgeBorder, ep.badgeColor);
              sp.position.copy(ep.hoverPos).add(new THREE.Vector3(0, 1.05, 0));
              this.scene.add(sp);
              this.scoringMeshes.push(sp);
              activeBadges.push(sp);
              if (ep.delta > 0) hasPos = true;
              if (ep.delta < 0) {
                hasNeg = true;
                fxJobs.push(this.spawnCrumblingCookie(ep.hoverPos.clone().add(new THREE.Vector3(0, -0.45, 0))));
              }
            });

            if (b.items && b.items.length) {
              const netStr = `${b.name}: ${b.net >= 0 ? '+' : '−'}${Math.abs(b.net)}💰`;
              const netSprite = makePointsBadgeSprite(
                netStr,
                b.net > 0 ? '#065f46' : (b.net < 0 ? '#7f1d1d' : '#1e293b'),
                b.net > 0 ? '#fbbf24' : (b.net < 0 ? '#fb7185' : '#94a3b8'),
                '#fef9c3',
                1.18
              );
              netSprite.position.copy(pyramidSpot).add(new THREE.Vector3(0, 2.8, 0));
              this.scene.add(netSprite);
              this.scoringMeshes.push(netSprite);
              activeBadges.push(netSprite);
            }

            // Trigger positive confetti fountain and/or negative crumbling cookie + sound!
            if (b.net > 0 || (hasPos && b.net >= 0)) {
              if (playPositive) playPositive();
              this.spawnConfettiBurst(pyramidSpot.clone().add(new THREE.Vector3(0, 1.2, 0)), 44);
              fxJobs.push(this.animateCoinToPlayer(pyramidSpot.clone(), seat));
            } else if (b.net < 0 || hasNeg) {
              if (playNegative) playNegative();
              if (!hasNeg) {
                fxJobs.push(this.spawnCrumblingCookie(pyramidSpot.clone().add(new THREE.Vector3(0, 1.4, 0))));
              }
            }

            await Promise.all([...fxJobs, pause(1350)]);
            if (gen !== this.animGen) return;

            // Clear badges before player floats back
            activeBadges.forEach((sp) => {
              this.scene.remove(sp);
              const idx = this.scoringMeshes.indexOf(sp);
              if (idx !== -1) this.scoringMeshes.splice(idx, 1);
            });

            // BEAT 3: Player floats BACK to their seat FIRST!
            const figIdx = this.scoringMeshes.indexOf(spotlightFig);
            if (figIdx !== -1) this.scoringMeshes.splice(figIdx, 1);
            this.scene.remove(spotlightFig);
            await this.spawnFlight(spotlightFig, pyramidSpot, seatOrigin, {
              arcH: 1.8, dur: 0.40, spin: false, removeOnEnd: true
            });
            if (gen !== this.animGen) return;
            if (st.figure) st.figure.visible = true;
            if (hadHostCrown) st.hostCrown.visible = true;

            // Update this player's coins & animate leaderboard rank fly-out/fly-in RIGHT as they land!
            if (onPlayerLanded) onPlayerLanded(b);

            // BEAT 4: AFTER the player has returned, fly each piece BACK ONE BY ONE so each pile visibly builds up!
            for (const ep of entryPieces) {
              if (gen !== this.animGen) return;

              if (ep.kind === 'ticket') {
                const count = Math.max(1, ep.count || 1);
                const ticketTex = makeCardTexture('#fbbf24', '🎟', '+1💰');
                for (let k = 0; k < count; k++) {
                  if (gen !== this.animGen) return;
                  // Peel one ticket off the hovering stack at a time!
                  let launchPos = ep.hoverPos.clone();
                  if (ep.mesh && ep.mesh.children && ep.mesh.children.length) {
                    ep.mesh.updateMatrixWorld(true);
                    const topChild = ep.mesh.children[ep.mesh.children.length - 1];
                    topChild.getWorldPosition(launchPos);
                    ep.mesh.remove(topChild);
                  }
                  if (k === count - 1) {
                    const idx = this.scoringMeshes.indexOf(ep.mesh);
                    if (idx !== -1) this.scoringMeshes.splice(idx, 1);
                    this.scene.remove(ep.mesh);
                  }
                  const visCount = this.ticketStack ? this.ticketStack.children.filter((c) => c.visible).length : 0;
                  const landPos = new THREE.Vector3(
                    -2.3 + (visCount - 2) * 0.015,
                    0.17 + visCount * 0.075,
                    2.35 + (visCount - 2) * 0.012
                  );
                  const oneTicket = new THREE.Mesh(
                    new THREE.BoxGeometry(0.78, 0.07, 0.56),
                    new THREE.MeshStandardMaterial({ map: ticketTex, roughness: 0.45, metalness: 0.15 })
                  );
                  oneTicket.castShadow = true;
                  await this.spawnFlight(oneTicket, launchPos, landPos, {
                    arcH: 1.85, dur: 0.30, spin: true, removeOnEnd: true
                  });
                  if (gen !== this.animGen) return;
                  if (onPieceReturned) onPieceReturned({ kind: 'ticket', count: 1, playerId: ep.playerId });
                  if (k < count - 1) await pause(75);
                }
              } else if (ep.kind === 'legBet') {
                const idx = this.scoringMeshes.indexOf(ep.mesh);
                if (idx !== -1) this.scoringMeshes.splice(idx, 1);
                this.scene.remove(ep.mesh);
                const slot = this.legStackMeshes[ep.camelId];
                const curCount = slot ? slot.cardsGroup.children.length : 0;
                const landPos = slot
                  ? new THREE.Vector3(slot.worldPos.x, 0.15 + curCount * 0.065, slot.worldPos.z)
                  : ep.homePos;
                await this.spawnFlight(ep.mesh, ep.hoverPos, landPos, {
                  arcH: 1.95, dur: 0.34, spin: true, removeOnEnd: true
                });
                if (gen !== this.animGen) return;
                if (onPieceReturned) onPieceReturned(ep);
              } else {
                const idx = this.scoringMeshes.indexOf(ep.mesh);
                if (idx !== -1) this.scoringMeshes.splice(idx, 1);
                this.scene.remove(ep.mesh);
                await this.spawnFlight(ep.mesh, ep.hoverPos, ep.homePos, {
                  arcH: 1.9, dur: 0.34, spin: false, removeOnEnd: true
                });
                if (gen !== this.animGen) return;
                if (onPieceReturned) onPieceReturned(ep);
              }
              await pause(75);
            }

            await pause(160);
          }
        },

        /* Per-card end-of-race spotlight ceremony above the pyramid for Winner (🥇) & Loser (🐢) bets:
         * 1) Player figurine + their secret finish card (from Winner/Loser pile) FLY UP above the pyramid
         * 2) Card reveals its camel + +/- score badge + CONFETTI (correct) / CRUMBLING COOKIE (wrong)
         * 3) Player floats BACK to their seat FIRST (updating coins & leaderboard +/-!)
         * 4) Finish card flies BACK home to the player's side tray
         * 5) Next finish bet card! */
        async animateFinalScoringBreakdown(breakdown, players, { onCardStart, onCardLanded, onCardReturned, playPositive, playNegative } = {}) {
          const gen = this.animGen;
          if (!this.ready || !breakdown || !breakdown.length || document.hidden) {
            for (const b of (breakdown || [])) {
              if (onCardStart) onCardStart(b);
              if (onCardLanded) onCardLanded(b);
              if (onCardReturned) onCardReturned(b);
            }
            return;
          }

          const pause = (ms) => this.cancellablePause(ms, gen);
          const pyramidSpot = new THREE.Vector3(0, 4.15, 0);

          for (const b of breakdown) {
            if (gen !== this.animGen) return;
            const pl = (players || []).find((p) => p.id === b.playerId);
            const seat = b.seat != null ? b.seat : (pl ? (pl.seat != null ? pl.seat : pl.index) : 0);
            const st = this.playerStations[seat];
            if (!st) {
              if (onCardStart) onCardStart(b);
              if (onCardLanded) onCardLanded(b);
              if (onCardReturned) onCardReturned(b);
              continue;
            }

            if (onCardStart) onCardStart(b);

            const camDir = new THREE.Vector3();
            this.camera.getWorldDirection(camDir);
            camDir.y = 0;
            if (camDir.lengthSq() < 0.001) camDir.set(0, 0, -1);
            camDir.normalize();
            const faceCamYaw = Math.atan2(-camDir.x, -camDir.z);

            const isLoser = b.betType === 'loser';
            const pile = isLoser ? this.finishPiles.loser : this.finishPiles.winner;
            const startCardPos = pile ? pile.worldPos.clone().add(new THREE.Vector3(0, 0.35, 0)) : new THREE.Vector3(0, 1.5, 0);
            const hoverCardPos = pyramidSpot.clone().addScaledVector(camDir, -1.75).add(new THREE.Vector3(0, 0.55, 0));

            const def = CAMEL_DEFS.find((c) => c.id === b.camelId) || CAMEL_DEFS[0];
            const cardMesh = new THREE.Mesh(
              new THREE.BoxGeometry(1.12, 0.09, 1.50),
              new THREE.MeshStandardMaterial({
                map: makeCardTexture(def.css, isLoser ? '🐢' : '🥇', `${def.name.toUpperCase()} ${isLoser ? 'LOSER' : 'WINNER'}`),
                roughness: 0.35
              })
            );
            cardMesh.castShadow = true;
            this.scoringMeshes.push(cardMesh);

            const seatOrigin = new THREE.Vector3(st.group.position.x, 0.15, st.group.position.z);
            const spotlightFig = this.createCharacterFigurine(seat, !!(pl && pl.isAI));
            spotlightFig.scale.set(1.18, 1.18, 1.18);
            const hadHostCrown = !!(st.hostCrown && st.hostCrown.visible);
            if (st.figure) st.figure.visible = false;
            if (hadHostCrown) st.hostCrown.visible = false;
            this.scoringMeshes.push(spotlightFig);

            // BEAT 1: Player + finish bet card fly UP together above the pyramid!
            const figUp = this.spawnFlight(spotlightFig, seatOrigin, pyramidSpot, {
              arcH: 2.2, dur: 0.46, spin: false, removeOnEnd: false
            }).then(() => {
              spotlightFig.rotation.set(0, faceCamYaw, 0);
            });
            const cardUp = this.spawnFlight(cardMesh, startCardPos, hoverCardPos, {
              arcH: 2.2, dur: 0.46, spin: true, removeOnEnd: false
            }).then(() => {
              cardMesh.rotation.set(0.45, faceCamYaw, 0);
            });
            await Promise.all([figUp, cardUp]);
            if (gen !== this.animGen) return;

            // BEAT 2: Show badges + Confetti (hit) / Crumbling Cookie (miss) + pause!
            const positive = b.delta >= 0;
            const roleLabel = isLoser ? '🐢 Loser Bet' : '🥇 Winner Bet';
            const cardBadge = makePointsBadgeSprite(
              `${roleLabel}: ${positive ? '+' : '−'}${Math.abs(b.delta)}💰`,
              positive ? '#065f46' : '#881337',
              positive ? '#34d399' : '#fb7185',
              positive ? '#ecfdf5' : '#ffe4e6',
              1.02
            );
            cardBadge.position.copy(hoverCardPos).add(new THREE.Vector3(0, 1.15, 0));

            const nameBadge = makePointsBadgeSprite(
              `${b.name}: ${positive ? '+' : '−'}${Math.abs(b.delta)}💰`,
              positive ? '#065f46' : '#7f1d1d',
              positive ? '#fbbf24' : '#fb7185',
              '#fef9c3',
              1.18
            );
            nameBadge.position.copy(pyramidSpot).add(new THREE.Vector3(0, 2.85, 0));

            this.scene.add(cardBadge, nameBadge);
            this.scoringMeshes.push(cardBadge, nameBadge);

            const fxJobs = [];
            if (positive) {
              if (playPositive) playPositive();
              this.spawnConfettiBurst(pyramidSpot.clone().add(new THREE.Vector3(0, 1.25, 0)), 48);
              fxJobs.push(this.animateCoinToPlayer(pyramidSpot.clone(), seat));
            } else {
              if (playNegative) playNegative();
              fxJobs.push(this.spawnCrumblingCookie(hoverCardPos.clone().add(new THREE.Vector3(0, -0.45, 0))));
            }
            await Promise.all([...fxJobs, pause(1350)]);
            if (gen !== this.animGen) return;

            // Clear badges
            [cardBadge, nameBadge].forEach((sp) => {
              this.scene.remove(sp);
              const idx = this.scoringMeshes.indexOf(sp);
              if (idx !== -1) this.scoringMeshes.splice(idx, 1);
            });

            // BEAT 3: Player floats BACK to their seat FIRST!
            const figIdx = this.scoringMeshes.indexOf(spotlightFig);
            if (figIdx !== -1) this.scoringMeshes.splice(figIdx, 1);
            this.scene.remove(spotlightFig);
            await this.spawnFlight(spotlightFig, pyramidSpot, seatOrigin, {
              arcH: 1.8, dur: 0.40, spin: false, removeOnEnd: true
            });
            if (gen !== this.animGen) return;
            if (st.figure) st.figure.visible = true;
            if (hadHostCrown) st.hostCrown.visible = true;

            // Update this player's coins & trigger leaderboard +/- fly-out!
            if (onCardLanded) onCardLanded(b);

            // BEAT 4: Finish card flies BACK home onto the top of the player's finish-card pile!
            const cIdx = this.scoringMeshes.indexOf(cardMesh);
            if (cIdx !== -1) this.scoringMeshes.splice(cIdx, 1);
            this.scene.remove(cardMesh);
            const curCards = pl ? Math.max(0, pl.raceCardsLeft || 0) : 0;
            st.group.updateMatrixWorld(true);
            const finishPileTop = new THREE.Vector3(-0.32, 0.14 + curCards * 0.04, 2.05 - 0.36).applyMatrix4(st.group.matrixWorld);
            await this.spawnFlight(cardMesh, hoverCardPos, finishPileTop, {
              arcH: 2.0, dur: 0.42, spin: true, removeOnEnd: true
            });
            if (gen !== this.animGen) return;
            if (onCardReturned) onCardReturned(b);

            await pause(160);
          }
        },

        animatePayouts(payouts, players) {
          if (!this.ready || !payouts || !payouts.length) return Promise.resolve();
          const bank = new THREE.Vector3(0, 2.2, 0);
          const jobs = [];
          payouts.forEach((row) => {
            if (row.amount <= 0) return;
            const pl = (players || []).find((p) => p.id === row.playerId);
            if (!pl) return;
            const seat = pl.seat != null ? pl.seat : pl.index;
            jobs.push(this.animateCoinToPlayer(bank, seat));
          });
          return Promise.all(jobs);
        },

        /* ===================================================================
           CAMERA & POINTER / RAYCAST CONTROLS
           =================================================================== */
        updateCameraPos() {
          if (!this.camera) return;
          const { theta, phi, radius } = this.orbit;
          this.camera.position.set(
            radius * Math.sin(phi) * Math.sin(theta),
            radius * Math.cos(phi),
            radius * Math.sin(phi) * Math.cos(theta)
          );
          this.camera.lookAt(0, 0.6, 0);
        },

        resetCamera() {
          this.orbit.theta = 0.42;
          this.orbit.phi = 0.84;
          this.orbit.radius = window.innerWidth < 640 ? 37 : 31;
          this.updateCameraPos();
        },

        pickAt(clientX, clientY) {
          if (!this.ready || !this.raycaster) return null;
          const rect = this.renderer.domElement.getBoundingClientRect();
          this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
          this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
          this.raycaster.setFromCamera(this.pointer, this.camera);

          // In placement mode, prioritize glowing valid track spaces
          if (this.placementMode) {
            const hits = this.raycaster.intersectObjects(this.spaceMeshes, false);
            for (const h of hits) {
              const idx = h.object.userData.spaceIdx;
              if (this.placementMode.validSet.has(idx)) {
                return { kind: 'space', spaceIdx: idx };
              }
            }
            return null;
          }

          // Otherwise check pyramid + ticket stack + 5 leg betting stacks + placed Cheer/Boo tiles
          const targets = [
            ...this.pyramidGroup.children,
            ...this.ticketStack.children
          ];
          Object.values(this.legStackMeshes).forEach((slot) => {
            targets.push(...slot.cardsGroup.children);
          });
          Object.values(this.tileMeshes).forEach((grp) => {
            targets.push(...grp.children);
          });
          const hits = this.raycaster.intersectObjects(targets, false);
          if (hits.length) {
            const u = hits[0].object.userData;
            if (u && u.clickKind) return { kind: u.clickKind, camelId: u.camelId, spaceIdx: u.spaceIdx, ownerId: u.ownerId, tileType: u.tileType };
          }
          return null;
        },

        bindControls() {
          const dom = this.renderer.domElement;
          dom.addEventListener('mousedown', (e) => {
            this.orbit.dragging = true;
            this.orbit.moved = false;
            this.orbit.autoRotate = false;
            this.orbit.downX = e.clientX;
            this.orbit.downY = e.clientY;
            this.orbit.lastX = e.clientX;
            this.orbit.lastY = e.clientY;
          });
          window.addEventListener('mouseup', (e) => {
            const wasClick = this.orbit.dragging && !this.orbit.moved;
            this.orbit.dragging = false;
            if (wasClick && e.target === dom && this.onBoardClick) {
              const hit = this.pickAt(e.clientX, e.clientY);
              if (hit) this.onBoardClick(hit);
            }
          });
          window.addEventListener('mousemove', (e) => {
            if (this.orbit.dragging) {
              const dx = e.clientX - this.orbit.lastX;
              const dy = e.clientY - this.orbit.lastY;
              if (Math.hypot(e.clientX - this.orbit.downX, e.clientY - this.orbit.downY) > 6) {
                this.orbit.moved = true;
              }
              this.orbit.lastX = e.clientX;
              this.orbit.lastY = e.clientY;
              this.orbit.theta -= dx * 0.0065;
              this.orbit.phi = Math.max(0.28, Math.min(1.36, this.orbit.phi - dy * 0.0055));
              this.updateCameraPos();
            } else if (e.target === dom) {
              const hit = this.pickAt(e.clientX, e.clientY);
              dom.style.cursor = hit ? 'pointer' : 'grab';
              this.hoveredSpace = (hit && hit.kind === 'space') ? hit.spaceIdx : null;
            }
          });
          dom.addEventListener('wheel', (e) => {
            e.preventDefault();
            this.orbit.radius = Math.max(13, Math.min(44, this.orbit.radius + e.deltaY * 0.018));
            this.updateCameraPos();
          }, { passive: false });

          // Touch orbit, tap, & pinch zoom
          dom.addEventListener('touchstart', (e) => {
            this.orbit.autoRotate = false;
            if (e.touches.length === 1) {
              this.orbit.dragging = true;
              this.orbit.moved = false;
              this.orbit.downX = e.touches[0].clientX;
              this.orbit.downY = e.touches[0].clientY;
              this.orbit.lastX = e.touches[0].clientX;
              this.orbit.lastY = e.touches[0].clientY;
            } else if (e.touches.length === 2) {
              this.orbit.dragging = false;
              this.orbit.moved = true;
              this.orbit.pinchDist = Math.hypot(
                e.touches[0].clientX - e.touches[1].clientX,
                e.touches[0].clientY - e.touches[1].clientY
              );
            }
          }, { passive: true });
          dom.addEventListener('touchmove', (e) => {
            if (e.touches.length === 1 && this.orbit.dragging) {
              const dx = e.touches[0].clientX - this.orbit.lastX;
              const dy = e.touches[0].clientY - this.orbit.lastY;
              if (Math.hypot(e.touches[0].clientX - this.orbit.downX, e.touches[0].clientY - this.orbit.downY) > 10) {
                this.orbit.moved = true;
              }
              this.orbit.lastX = e.touches[0].clientX;
              this.orbit.lastY = e.touches[0].clientY;
              this.orbit.theta -= dx * 0.007;
              this.orbit.phi = Math.max(0.28, Math.min(1.36, this.orbit.phi - dy * 0.006));
              this.updateCameraPos();
            } else if (e.touches.length === 2) {
              const dist = Math.hypot(
                e.touches[0].clientX - e.touches[1].clientX,
                e.touches[0].clientY - e.touches[1].clientY
              );
              this.orbit.radius = Math.max(13, Math.min(44, this.orbit.radius - (dist - this.orbit.pinchDist) * 0.045));
              this.orbit.pinchDist = dist;
              this.updateCameraPos();
            }
          }, { passive: true });
          dom.addEventListener('touchend', (e) => {
            if (this.orbit.dragging && !this.orbit.moved && e.changedTouches.length && this.onBoardClick) {
              const t = e.changedTouches[0];
              const hit = this.pickAt(t.clientX, t.clientY);
              if (hit) this.onBoardClick(hit);
            }
            this.orbit.dragging = false;
          });
        },

        onResize() {
          if (!this.camera || !this.renderer) return;
          this.camera.aspect = window.innerWidth / window.innerHeight;
          this.camera.updateProjectionMatrix();
          this.renderer.setSize(window.innerWidth, window.innerHeight);
        },

        tick(timeSec) {
          if (!this.ready) return;
          const prevSec = this._lastTimeSec != null ? this._lastTimeSec : timeSec;
          this._lastTimeSec = timeSec;
          const dt = Math.min(0.1, Math.max(0.004, timeSec - prevSec));

          if (this.orbit.autoRotate) {
            this.orbit.theta += 0.0018;
            this.updateCameraPos();
          }

          // Random-timing, random-direction desert wind gusts: all palms bend together in the gust direction
          if (timeSec >= this.wind.nextGustAt) {
            const gustAngle = Math.random() * Math.PI * 2;
            this.wind.targetDirX = Math.cos(gustAngle);
            this.wind.targetDirZ = Math.sin(gustAngle);
            this.wind.gustStart = timeSec;
            this.wind.gustDur = 3.4 + Math.random() * 4.0;
            this.wind.gustPeak = 0.80 + Math.random() * 0.70;
            // Random calm pause before the next gust arrives from a fresh random direction
            this.wind.nextGustAt = timeSec + this.wind.gustDur + 1.2 + Math.random() * 4.5;
          }

          // Smoothly rotate wind vector toward this gust's direction quickly so all palms align cleanly
          const dirLerp = Math.min(1, dt * 3.4);
          this.wind.dirX += (this.wind.targetDirX - this.wind.dirX) * dirLerp;
          this.wind.dirZ += (this.wind.targetDirZ - this.wind.dirZ) * dirLerp;
          const dirLen = Math.hypot(this.wind.dirX, this.wind.dirZ) || 1;
          this.wind.dirX /= dirLen;
          this.wind.dirZ /= dirLen;
          const wx = this.wind.dirX;
          const wz = this.wind.dirZ;

          const gustEnvelopeAt = (tEval) => {
            const u = (tEval - this.wind.gustStart) / this.wind.gustDur;
            if (u <= 0 || u >= 1) return 0.09;
            // Smooth asymmetric swell: leans into the gust then relaxes gently back upright
            const shaped = Math.pow(Math.sin(Math.pow(u, 0.72) * Math.PI), 1.25);
            return 0.09 + this.wind.gustPeak * shaped;
          };
          this.wind.strength = gustEnvelopeAt(timeSec);

          this.palms.forEach((p) => {
            // Subtle spatial propagation delay so gusts sweep cohesively across the oasis in the same direction
            const travelDelay = ((p.x || 0) * wx + (p.z || 0) * wz) * 0.014;
            const localGust = gustEnvelopeAt(timeSec - travelDelay);
            // Very slow gentle ambient breath (fixed low frequency — never speeds up with wind!)
            const breath = Math.sin(timeSec * 0.75 + p.phase) * 0.03;
            const bend = Math.max(0, localGust * (p.swayAmp || 1) + breath);

            if (p.trunkJoints && p.trunkJoints.length) {
              const perJoint = bend * 0.082;
              for (let s = 0; s < p.trunkJoints.length; s++) {
                const tj = p.trunkJoints[s];
                tj.joint.rotation.z = tj.baseRotZ - wx * perJoint * tj.weight;
                tj.joint.rotation.x = tj.baseRotX + wz * perJoint * tj.weight;
              }
            }

            if (p.fronds && p.fronds.length) {
              p.fronds.forEach((fe) => {
                const g = bend * fe.flex;
                // Decompose world wind (wx, wz) into frond's resting local axes (+Z outward, +X right)
                const sin0 = Math.sin(fe.yaw);
                const cos0 = Math.cos(fe.yaw);
                const windAlong0 = wx * sin0 + wz * cos0;
                const windSide0 = wx * cos0 - wz * sin0;

                // Weathervane frond smoothly toward the downwind side + base pitch
                const yawShift = Math.max(-1.05, Math.min(1.05, windSide0 * g * 0.48));
                const curYaw = fe.yaw + yawShift;
                fe.holder.rotation.y = curYaw;
                fe.frond.rotation.x = fe.basePitch + windAlong0 * g * 0.25 + Math.sin(timeSec * 0.9 + fe.phase) * 0.02;

                // Bend leaf vertices along the frond's length (stiff at stem, curving smoothly toward the tip)
                const sC = Math.sin(curYaw);
                const cC = Math.cos(curYaw);
                const wAlong = wx * sC + wz * cC;
                const wSide = wx * cC - wz * sC;

                const posAttr = fe.geo.attributes.position;
                const arr = posAttr.array;
                const rest = fe.restPos;
                const segs = fe.segs;
                const len = fe.length;
                for (let i = 0; i <= segs; i++) {
                  const t = i / segs;
                  const t2 = t * t;
                  const dx = wSide * g * len * 0.42 * t2;
                  const dyWind = wAlong >= 0
                    ? -wAlong * g * len * 0.28 * t2
                    : (-wAlong) * g * len * 0.30 * t2;
                  const dzWind = wAlong >= 0
                    ? wAlong * g * len * 0.08 * t2
                    : wAlong * g * len * 0.44 * t2;
                  // Subtle constant-speed slow tip breath (no fast shake)
                  const slowRipple = Math.sin(timeSec * 1.05 + fe.phase - t * 1.1) * 0.04 * t2;
                  const edgeRoll = wSide * g * 0.14 * t;

                  const baseIdx = i * 9;
                  for (let v = 0; v < 3; v++) {
                    const idx3 = baseIdx + v * 3;
                    const rollY = v === 0 ? edgeRoll : (v === 2 ? -edgeRoll : 0);
                    arr[idx3]     = rest[idx3]     + dx;
                    arr[idx3 + 1] = rest[idx3 + 1] + dyWind + slowRipple + rollY;
                    arr[idx3 + 2] = rest[idx3 + 2] + dzWind;
                  }
                }
                posAttr.needsUpdate = true;
                fe.geo.computeVertexNormals();
              });
            }
          });

          // Pyramid rattle animation
          if (this.pyramidShakeT > 0) {
            this.pyramidShakeT = Math.max(0, this.pyramidShakeT - dt);
            const amp = (this.pyramidShakeT / 0.42) * 0.16;
            this.pyramidGroup.position.x = Math.sin(timeSec * 55) * amp;
            this.pyramidGroup.position.z = Math.cos(timeSec * 48) * amp;
            this.pyramidGroup.rotation.y = Math.sin(timeSec * 42) * amp * 0.8;
          } else {
            this.pyramidGroup.position.set(0, 0, 0);
            this.pyramidGroup.rotation.y = 0;
          }

          // Active character idle bounce + glowing halo pulse + gentle host crown spin
          Object.values(this.playerStations).forEach((st) => {
            if (st.hostCrown && st.hostCrown.visible) {
              st.hostCrown.rotation.y = timeSec * 1.1;
              st.hostCrown.position.y = 2.48 + Math.sin(timeSec * 2.5) * 0.05;
            }
            const isTurn = this.activeTurnSeat !== null && st.seat === this.activeTurnSeat;
            if (isTurn) {
              st.figure.position.y = 0.15 + Math.abs(Math.sin(timeSec * 4.2)) * 0.24;
              const s = 1 + Math.sin(timeSec * 5) * 0.09;
              st.halo.scale.set(s, s, 1);
            } else {
              st.figure.position.y += (0.15 - st.figure.position.y) * 0.15;
            }
          });

          // Placement space highlight pulse
          if (this.placementMode) {
            const pulse = 0.92 + Math.sin(timeSec * 6) * 0.12;
            this.spaceHighlights.forEach((h, idx) => {
              if (!h.visible) return;
              const boost = this.hoveredSpace === idx ? 1.24 : pulse;
              h.scale.set(boost, boost, 1);
            });
          }

          // Expanding tile pulse rings
          for (let i = this.pulseRings.length - 1; i >= 0; i--) {
            const pr = this.pulseRings[i];
            pr.t += dt;
            const u = Math.min(1, pr.t / pr.dur);
            const sc = 1 + u * 1.4;
            pr.mesh.scale.set(sc, sc, 1);
            pr.mesh.material.opacity = 1 - u;
            if (u >= 1) {
              this.scene.remove(pr.mesh);
              this.pulseRings.splice(i, 1);
            }
          }

          // Confetti & crumbling cookie 3D particles
          for (let i = this.particles.length - 1; i >= 0; i--) {
            const pt = this.particles[i];
            pt.t += dt;
            pt.vy -= pt.gravity * dt;
            pt.vx *= pt.drag;
            pt.vz *= pt.drag;
            pt.mesh.position.x += pt.vx * dt;
            pt.mesh.position.y += pt.vy * dt;
            pt.mesh.position.z += pt.vz * dt;
            pt.mesh.rotation.x += pt.rx * dt;
            pt.mesh.rotation.y += pt.ry * dt;
            pt.mesh.rotation.z += pt.rz * dt;
            const fade = Math.max(0, 1 - pt.t / pt.dur);
            if (fade < 0.25) pt.mesh.scale.multiplyScalar(0.92);
            if (pt.t >= pt.dur || pt.mesh.position.y < -0.5) {
              this.scene.remove(pt.mesh);
              this.particles.splice(i, 1);
            }
          }

          // Rising transient floating callout badges (e.g. Cheer/Boo +1💰 on tile hit)
          for (let i = this.floatingBadges.length - 1; i >= 0; i--) {
            const fb = this.floatingBadges[i];
            fb.t += dt;
            const u = Math.min(1, fb.t / fb.dur);
            const easeOut = 1 - Math.pow(1 - u, 2);
            fb.sprite.position.y = fb.baseY + easeOut * fb.riseH;
            fb.sprite.material.opacity = u < 0.68 ? 1 : Math.max(0, 1 - (u - 0.68) / 0.32);
            if (u >= 1) {
              this.scene.remove(fb.sprite);
              this.floatingBadges.splice(i, 1);
            }
          }

          // 3D arc flights (tickets, dice, leg bet cards, finish cards, desert tiles, coins)
          for (let i = this.flights.length - 1; i >= 0; i--) {
            const f = this.flights[i];
            f.t += dt;
            const u = Math.min(1, f.t / f.dur);
            const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
            f.mesh.position.lerpVectors(f.from, f.to, ease);
            f.mesh.position.y += Math.sin(ease * Math.PI) * f.arcH;
            if (f.spin) {
              f.mesh.rotation.x = (1 - ease) * Math.PI * 2.5;
              f.mesh.rotation.y = (1 - ease) * Math.PI * 2;
            }
            if (u >= 1) {
              if (f.removeOnEnd) this.scene.remove(f.mesh);
              this.flights.splice(i, 1);
              f.resolve();
            }
          }

          // Space-by-space stacked camel movement animation
          const animatedSet = new Set();
          if (this.camelAnim) {
            const a = this.camelAnim;
            a.movingGroup.forEach((id) => animatedSet.add(id));

            if (a.pauseT > 0) {
              a.pauseT -= dt;
            } else {
              a.segT += dt;
              const u = Math.min(1, a.segT / a.segDur);
              const fromEntry = a.path[a.segIdx];
              const toEntry = a.path[a.segIdx + 1];
              const fromSp = this.coordForSpace(fromEntry);
              const toSp = this.coordForSpace(toEntry);
              const isLastSeg = a.segIdx === a.path.length - 2;

              // Follow the circular track centerline smoothly (never cutting diagonally to the side!)
              let x, z, curHeading;
              if (fromSp.angle != null && toSp.angle != null) {
                let dAngle = toSp.angle - fromSp.angle;
                while (dAngle > Math.PI) dAngle -= Math.PI * 2;
                while (dAngle < -Math.PI) dAngle += Math.PI * 2;
                const curAngle = fromSp.angle + dAngle * u;
                const rFrom = Math.hypot(fromSp.x, fromSp.z);
                const rTo = Math.hypot(toSp.x, toSp.z);
                const curR = THREE.MathUtils.lerp(rFrom, rTo, u);
                x = Math.cos(curAngle) * curR;
                z = Math.sin(curAngle) * curR;
                curHeading = -curAngle;
              } else {
                x = THREE.MathUtils.lerp(fromSp.x, toSp.x, u);
                z = THREE.MathUtils.lerp(fromSp.z, toSp.z, u);
                curHeading = toSp.heading;
              }

              // Smoothly jump from this space's stack height ON TOP OF any camels on the next space!
              const baseTarget = this.camelTargets[a.movingGroup[0]];
              const finalBaseY = baseTarget ? baseTarget.y : 0.22;
              const yFrom = (a.waypointY && a.waypointY[a.segIdx] != null) ? a.waypointY[a.segIdx] : 0.22;
              const yTo = (a.waypointY && a.waypointY[a.segIdx + 1] != null)
                ? a.waypointY[a.segIdx + 1]
                : (isLastSeg ? finalBaseY : 0.22);
              const baseY = THREE.MathUtils.lerp(yFrom, yTo, u);
              // If sliding under on a mirage pullback, keep low while arriving; otherwise vault cleanly over the camels in front!
              const hopPeak = (isLastSeg && a.landUnder)
                ? 0.22
                : (0.95 + Math.abs(yTo - yFrom) * 0.22);
              const hopH = Math.sin(u * Math.PI) * hopPeak;

              a.movingGroup.forEach((cid, hIdx) => {
                const m = this.camelMeshes[cid];
                if (!m) return;
                const def = CAMEL_DEFS.find((d) => d.id === cid);
                m.position.set(x, baseY + hIdx * 0.96 + hopH, z);
                const targetRot = curHeading + (def && def.crazy ? Math.PI : 0);
                let diff = targetRot - m.rotation.y;
                while (diff > Math.PI) diff -= Math.PI * 2;
                while (diff < -Math.PI) diff += Math.PI * 2;
                m.rotation.y += diff * 0.32;
              });

              if (u >= 1) {
                a.segIdx += 1;
                a.segT = 0;
                if (this.onHop) this.onHop();

                // Did we just step onto a Cheer / Boo tile? Pause, play Cheer/Boo noise, flash, show +1💰 badge, fly coin to owner!
                if (a.tileHit && !a.tileTriggered && a.path[a.segIdx] === a.tileHit.space) {
                  a.tileTriggered = true;
                  a.pauseT = 0.34;
                  const isOasis = a.tileHit.type === 'oasis';
                  this.spawnPulseRing(a.tileHit.space, isOasis ? 0x10b981 : 0xf43f5e);
                  const owner = a.players.find((pl) => pl.id === a.tileHit.ownerId);
                  const tsp = this.spaceCoords[a.tileHit.space];
                  if (owner && tsp) {
                    const seat = owner.seat != null ? owner.seat : owner.index;
                    const style = CHAR_STYLES[((seat || 0) % CHAR_STYLES.length + CHAR_STYLES.length) % CHAR_STYLES.length];
                    this.animateCoinToPlayer(new THREE.Vector3(tsp.x, 0.5, tsp.z), seat);
                    this.spawnFloatingBadge(
                      new THREE.Vector3(tsp.x, 2.35, tsp.z),
                      `${isOasis ? '📣 CHEER!' : '👎 BOO!'} ${style.icon} ${owner.name} +1💰`,
                      isOasis ? '#065f46' : '#881337',
                      style.color,
                      isOasis ? '#ecfdf5' : '#ffe4e6',
                      { scaleMul: 1.05, riseH: 1.9, dur: 1.75 }
                    );
                  }
                  if (this.onTileHit) this.onTileHit(a.tileHit);
                }

                if (a.segIdx >= a.path.length - 1) {
                  const done = a.resolve;
                  this.camelAnim = null;
                  done();
                }
              }
            }
          }

          // Smooth interpolation for all camels not currently in waypoint animation
          Object.keys(this.camelMeshes).forEach((id) => {
            if (animatedSet.has(id)) return;
            const m = this.camelMeshes[id];
            const t = this.camelTargets[id];
            if (!t) return;
            m.position.x += (t.x - m.position.x) * 0.16;
            m.position.y += (t.y - m.position.y) * 0.18;
            m.position.z += (t.z - m.position.z) * 0.16;
            let diff = t.rotY - m.rotation.y;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            m.rotation.y += diff * 0.16;
          });

          this.renderer.render(this.scene, this.camera);
        }
      };
