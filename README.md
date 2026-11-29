# Camel Up v2 — 3D WASM Edition

A single-file, self-contained 3D board game: five racing camels, two crazy camels,
pyramid dice, leg betting, desert tiles and secret overall race bets — rendered with
Three.js in a golden-hour desert arena and gated behind a WASM-signed access token.

**Live:** https://apps.dymitruk.com/camelup-v2/
**Staging:** https://apps.dymitruk.com/staging/camelup-v2/

## What's inside

- `index.html` — the whole app: markup, theme, embedded WebAssembly core, 3D scene,
  event-sourced game engine, admin console and replay analyzer. No build step.
- CDN dependencies only: Tailwind (runtime), Three.js r128, Tone.js 14.8.49, Google Fonts.

## Playing

1. Open the app. The token gate blocks play until a valid token is entered.
2. Open **Admin Console** (default PIN `1234`), issue a token, then hit **Link** to copy a
   direct invite URL (`?token=CML-XXXX-XXXX`) or **Play Now**.
3. Pick your name and opponent mode (1 human + 1–3 AI bots, or 2/4 player pass-and-play).
4. On your turn choose one action: shake the pyramid (+1💰), take a leg bet, place an
   oasis/mirage tile, or place a secret overall winner/loser bet.

## Admin console

- PIN-protected (stored in `localStorage`, changeable in the console).
- Issue, copy, link, revoke and purge tokens; tune the WASM signing salt.
- Browse every recorded game and scrub it move-by-move in the 3D **Event Replay Analyzer**
  (slider, prev/next, auto-play), with the event payload and projected standings shown.

## Notes

- Tokens are signed in the browser with an embedded WASM FNV-1a hash + salt. This is an
  *access gate for a game*, not a security boundary: anyone who edits the JS in their own
  copy can bypass it. It stops casual link sharing, which is what it is for.
- State lives in the visitor's `localStorage` (tokens, PIN, salt, up to 30 event logs).
  There is no server and no account.
