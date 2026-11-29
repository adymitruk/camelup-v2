#!/usr/bin/env python3
"""Build public/index.html from the template + controller + the 3D scene that
lives in the solo single-file app. Run from the repo root:

    python3 scripts/build-client.py
"""
import re
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOLO = ROOT / "index.html"
TEMPLATE = ROOT / "public" / "client-template.html"
CONTROLLER = ROOT / "public" / "client-controller.js"
OUT = ROOT / "public" / "index.html"

solo = SOLO.read_text(encoding="utf-8").splitlines()


def find(marker, start=0):
    for i in range(start, len(solo)):
        if marker in solo[i]:
            return i
    raise SystemExit(f"marker not found: {marker}")


def block(start_marker, end_marker):
    """Slice from the comment opener above start_marker up to end_marker."""
    i = find(start_marker)
    # walk back to the '/* ===' opener (max 3 lines)
    start = i
    for j in range(i, max(-1, i - 4), -1):
        if solo[j].strip().startswith("/* ==="):
            start = j
            break
    end = find(end_marker, i)
    # walk back to that block's opener
    for j in range(end, max(-1, end - 4), -1):
        if solo[j].strip().startswith("/* ==="):
            end = j
            break
    return "\n".join(solo[start:end])


soundfx = block("SECTION 3: PROCEDURAL SOUND EFFECTS", "SECTION 4: TOKEN GATE")
scene3d = block("SECTION 5: 3D THREE.JS", "SECTION 6: EVENT SOURCING")

# HUD + action modal + summary + rules (sections 3-6 of the markup)
html = TEMPLATE.read_text(encoding="utf-8")
solo_text = "\n".join(solo)
hud_start = solo_text.index("<!-- ===================================================================== -->\n  <!-- 3. IN-GAME HUD")
hud_end = solo_text.index("<!-- ===================================================================== -->\n  <!-- 7. ADMIN 3D REPLAY")
hud = solo_text[hud_start:hud_end]
# the solo app's Exit button locks a client-side token; the live client has no equivalent
hud = re.sub(r'\s*<button id="btn-logout-token"[\s\S]*?</button>', "", hud)
# the live client verifies tokens on the server, not in a browser WASM module
hud = re.sub(r'(id="wasm-hud-badge"[^>]*>)WASM', r"\1LIVE", hud)
hud = hud.replace("computed in WASM", "settled by the server")

controller = CONTROLLER.read_text(encoding="utf-8")
controller = controller.replace("/*__SOUNDFX__*/", soundfx)
controller = controller.replace("/*__SCENE3D__*/", scene3d)

html = html.replace("<!--__HUD_AND_MODALS__-->", hud)
html = html.replace("/*__APP__*/", controller)
OUT.write_text(html, encoding="utf-8")

# sanity: no placeholders left, script parses
for marker in ("__SOUNDFX__", "__SCENE3D__", "__APP__", "__HUD_AND_MODALS__"):
    if marker in html:
        raise SystemExit(f"placeholder left in output: {marker}")

scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html)
pathlib.Path("/tmp/camelup-client-check.js").write_text(scripts[-1], encoding="utf-8")
print(f"wrote {OUT} ({len(html)} bytes, inline script {len(scripts[-1])} bytes)")
