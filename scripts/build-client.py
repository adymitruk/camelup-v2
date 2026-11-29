#!/usr/bin/env python3
"""Build public/index.html from client-template.html + scene3d.js + client-controller.js.
Run from repo root:

    python3 scripts/build-client.py
"""
import re
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "public" / "client-template.html"
SCENE3D = ROOT / "public" / "scene3d.js"
CONTROLLER = ROOT / "public" / "client-controller.js"
OUT = ROOT / "public" / "index.html"

html = TEMPLATE.read_text(encoding="utf-8")
scene3d = SCENE3D.read_text(encoding="utf-8")
controller = CONTROLLER.read_text(encoding="utf-8")

if "/*__SCENE3D__*/" not in controller:
    raise SystemExit("placeholder /*__SCENE3D__*/ not found in client-controller.js")
if "/*__APP__*/" not in html:
    raise SystemExit("placeholder /*__APP__*/ not found in client-template.html")

app = controller.replace("/*__SCENE3D__*/", scene3d)
html = html.replace("/*__APP__*/", app)
OUT.write_text(html, encoding="utf-8")

for marker in ("__SCENE3D__", "__APP__"):
    if marker in html:
        raise SystemExit(f"placeholder left in output: {marker}")

scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html)
check_file = pathlib.Path("/tmp/camelup-client-check.js")
check_file.write_text(scripts[-1], encoding="utf-8")
subprocess.run(["node", "--check", str(check_file)], check=True)
print(f"wrote {OUT} ({len(html)} bytes, inline script {len(scripts[-1])} bytes) — JS syntax OK")
