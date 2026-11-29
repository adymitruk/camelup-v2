# Camel Up v2 — live multiplayer table

**Play:** https://apps.dymitruk.com/camelup-v2/ (invite link required)
**Solo (single player, no server):** https://apps.dymitruk.com/camelup-v2/solo.html

A server-authoritative Camel Up for 2–8 players. The host signs in with the admin PIN,
mints an invite link and sends it to friends; the first person to open the link sets the
table size and how many seats are computers, everyone else opens the same link, picks a
free seat and a name, and the race runs in real time in a 3D desert arena.

## Architecture

```
public/index.html        the client (built from client-template.html + client-controller.js
                         + the Three.js scene lifted from the solo app)
public/solo.html         the original single-file browser game, kept for practice
server/server.js         Node stdlib HTTP server: session cookies, JSON API, SSE
server/rules.js          pure rules engine: Command -> validate -> Event -> apply -> State
server/store.js          file event store + snapshots + indexes
server/test.js           rules, replay and store tests (no dependencies)
scripts/build-client.py  regenerates public/index.html
deploy/                  systemd unit + nginx prefix + install script
```

- **Event sourcing, one file per event.** Every table owns `data/tables/<tableId>/events/`
  with `000001-GAME_STARTED-<hash>.json`, `000002-…`: append-only, hash-chained (sha256 over
  `prev_hash` + the event), and the sequence number in the filename *is* the index — there
  are no byte offsets anywhere. State is a fold of those files; the browser never decides an
  outcome.
- **Fast projections, no scans.** After every append the projection is written to
  `state.json` (seq X + state), so a read lists `events/`, skips every file `<= X` by its
  sequence prefix, and applies only the newer ones. `data/index/tables.json` and
  `data/index/invites.json` answer "which table does this link point at" and "what is live"
  without touching old games.
- **Stateless by construction.** The process holds nothing: every request reads
  `state.json` (the projection at event X) plus the bytes appended after its recorded
  offset, so any request on any worker can answer. Appends serialise on a `mkdir` lock and
  the sequence number is allocated from the freshly read log, which makes multiple
  processes on the same data directory safe (verified: two servers, 6 simultaneous
  actions → exactly one accepted, contiguous seq, intact hash chain). Bots move on the next
  request after their turn begins (≈0.9 s), not on a timer.
- **Determinism.** Dice results, camel choice for the grey die and every payout live inside
  the events, so replaying a log reproduces the state exactly (asserted by the tests).
- **Identity.** The player session is an HMAC-signed `HttpOnly` cookie
  (`pid`, `tableId`); the admin session is a separate signed cookie after a server-side PIN
  check. Actions are only accepted from the player whose turn it is.
- **Invites.** `CML-XXXX-XXXX` codes are server-side records with a seat cap, expiry and a
  revoke flag; the link is `…/camelup-v2/?t=CODE`. Tokens are never checked in the browser.
- **Live updates.** Long polling: `GET /api/poll?since=<seq>` is held until the table's seq
  moves (or 25 s) and returns the projection. The client runs one poll at a time, so no
  socket or server-side subscription state is needed.
- **Bots.** Server-side heuristics act for computer seats about 1.2 s after their turn starts,
  and are re-scheduled on boot if the process restarts mid-game.

## Running it locally

```bash
node server/server.js            # 127.0.0.1:8120, data under ~/services/camelup-v2/data
node server/test.js              # rules + store tests
python3 scripts/build-client.py  # rebuild public/index.html after editing the controller
```

Environment: `CAMELUP_V2_PORT`, `CAMELUP_V2_DATA`, `CAMELUP_V2_PUBLIC`,
`CAMELUP_V2_BASE` (URL prefix), `CAMELUP_V2_PUBLIC_BASE` (absolute URL used in invite links),
`CAMELUP_V2_PIN_FILE`, `CAMELUP_V2_SECRET_FILE`.

## Operations

There is deliberately **no systemd unit** — it is a plain web app backed by one Node process:

```bash
deploy/run.sh start|stop|restart|status
```

nginx proxies `/camelup-v2/` to `127.0.0.1:8120` (one sudo install, see `DEPLOY-LIVE.md`).
The very first visit to **Admin** asks you to set the admin password once; it is stored as a
salted scrypt hash at `~/.hermes/credentials/camelup-v2-admin-password` (mode 600) and every
admin session is tied to its fingerprint, so changing it signs out old sessions.
