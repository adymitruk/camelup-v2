# Camel Up v2 — live table

**Play / host:** https://apps.dymitruk.com/camelup-v2/ — one URL for everything.

Open the page. If no game exists, the host signs in with the admin password and creates one,
choosing the table size (2–5 players) and how many of those seats are robots. The host takes
the first character.

The lobby's share field holds the **invitation link** — the table token is in the URL
(`…/camelup-v2/?t=CML-XXXX-XXXX`). The bare URL only shows *Invitation required*; the token is
checked server-side on join, and rotating it in the lobby kills every link already shared.
The public table summary never exposes it.

Anyone who opens the invitation link gets a **character picker** listing the seats still free —
Explorer, Falcon, Cobra, Scribe or Pharaoh — plus the name field. They pick one and join. Seats
can still be added or removed in the lobby, and the host starts the race when everyone is in.

## Architecture

```
server/rules.js     pure rules engine: command → validate → event → apply → state
server/store.js     event store: one JSON file per event, snapshot + write-through cache
server/auth.js      admin password (scrypt + per-password salt)
server/server.js    Node stdlib HTTP API, signed cookies, long polling, lazy bots
public/index.html   the client (built from client-template.html + client-controller.js)
public/solo.html    the original single-file game (no server)
scripts/build-client.py   regenerates public/index.html
```

- **The log is the truth.** `data/tables/HOUSE/events/000001-TABLE_OPENED-<hash>.json` …
  one file per event, append-only, hash-chained (`sha256(prev_hash + canonical(event))`).
  The sequence number in the filename is the index; a read applies every file above the
  snapshot's seq. No offsets.
- **Projection + cache.** `state.json` holds `{seq, hash, lastTs, state}`. On a read the
  process lists the event directory, applies anything newer, and keeps the result in memory.
  The cache is **write-through**: it is only updated after the event file and the snapshot
  are on disk. A second process sharing the directory is detected by the same directory
  listing, so it picks up events it did not write.
- **Determinism.** Dice values, grey-die camel choice and every payout are carried inside the
  events, so replaying a log reproduces the state exactly.
- **Identity.** One browser = one seat. The player cookie is an HMAC-signed
  `{sid, tableId}`; `/api/join` claims an open seat for that `sid`. The admin cookie is
  separate. Revoking a seat adds the `sid` to `revokedSids`, frees the seat, and that browser
  is refused from then on (its cookie is deliberately kept so it cannot rotate to a new sid).
- **Realtime.** Long polling: `GET /api/poll?since=<seq>` is held until the table's seq moves
  (or 25 s). The client runs one poll at a time; no sockets, no subscription state.
- **Rules.** Five pyramid tickets per leg; a shake takes one and the leg ends when the last is
  taken. Tickets pay 1 each at leg scoring (not on the shake). A boo places the moving unit
  **under** the stack on the space it slips back to. The grey die's face picks black or white,
  with the rulebook exceptions (the one crazy camel carrying racing camels moves; if the two
  crazy camels are stacked, the top one moves). A crazy camel going below space 1 — or
  dragging racing camels off the start — ends the race, and the leading racing camel wins.
  Each player holds five finish cards and may put several on the same camel. Equal coin totals
  share the rank and the cup.
- **Presence.** Every browser posts `/api/heartbeat` every 5 s. A seat is connected if it was
  seen in the last 15 s; a disconnected player is played by the bot as soon as their turn
  comes up, and the host crown moves to the next connected human if the host goes missing.
  Late arrivals (or anyone who missed a seat) join as spectators and watch the same table.
- **History.** The admin can open a scrubber over the whole event log: every move is projected
  server-side (`/api/admin/replay?seq=`) and drawn on the board with its payload.
- **Bots and the turn timer.** After a robot's turn begins, the next request older than
  ~0.9 s performs one bot action. The same clock watches human seats: if a turn sits longer
  than the table's `turnTimeoutSec` (default 30, 0 = off, set in the lobby), the server logs
  `TURN_TIMED_OUT` and plays a **uniformly random legal action** for that player. The client
  shows a countdown in the turn banner from the server's `turnDeadline`.
- **Admin.** First visit sets the password once (8–200 chars, stored as
  `scrypt$N$r$p$salt$hash`). The admin cookie carries a fingerprint of that file, so changing
  or deleting the password signs out every admin session. Admin can create/delete a game,
  add/remove seats, start, open a new round, and revoke players.

## Run and test

```bash
node server/test.js                       # rules, full race, replay equality, store
python3 scripts/build-client.py           # after editing the client controller
```

## Deployment

This repo is **source only**. The app that runs is a plain copy of it under
`/var/www/apps.dymitruk.com/{prod,staging}/camelup-v2/`, and nginx proxies
`/camelup-v2/` → `127.0.0.1:8120` (prod) plus `/staging/camelup-v2/` → `127.0.0.1:8121`.

Everything operational lives outside the repo, in `~/deploy/camelup-v2/`:

```bash
camelup-v2-deploy staging|prod|both   # build + test, sync copy, restart, verify
camelup-v2-verify [prod|staging]      # read-only checks
camelup-v2 prod|staging start|stop|restart|status
```

Runbook, data layout and known limits: `~/.hermes/notes/camelup-v2.md`.
There is deliberately **no systemd unit** and no deploy script in this tree.
