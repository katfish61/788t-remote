#!/usr/bin/env python3
"""Copy the built 788T Remote app from ../pi/app into main/www/ for embedding in the ESP32 firmware.

Does at build time what pi/bridge.py does per request:
- index.html gets window.CL788_BRIDGE=true (so the page uses the WebSocket) and the iPhone/iPad
  home-screen tags, then is gzipped;
- the manifest is named "788T Remote".
"""
import gzip, json, shutil, sys
from pathlib import Path

ESP = Path(__file__).resolve().parent.parent
APP = ESP.parent / "pi" / "app"
OUT = ESP / "main" / "www"


def main():
    page = APP / "index.html"
    if not page.exists():
        sys.exit(f"{page} not found: run build.py first")
    OUT.mkdir(parents=True, exist_ok=True)
    html = page.read_text(encoding="utf-8")
    if "<head>" not in html:
        sys.exit("index.html has no <head> tag")
    html = html.replace("<head>", "<head><script>window.CL788_BRIDGE=true;</script>"
                        '<link rel="apple-touch-icon" href="icon-192.png">'
                        '<meta name="apple-mobile-web-app-title" content="788T Remote">'
                        '<meta name="apple-mobile-web-app-status-bar-style" content="black">', 1)
    gz = gzip.compress(html.encode("utf-8"), compresslevel=9, mtime=0)
    target = OUT / "index.html.gz"
    if not target.exists() or target.read_bytes() != gz:
        target.write_bytes(gz)
    m = json.loads((APP / "manifest.webmanifest").read_text(encoding="utf-8"))
    m["name"], m["short_name"] = "788T Remote", "788T Remote"
    (OUT / "manifest.webmanifest").write_text(json.dumps(m, indent=1), encoding="utf-8")
    for name in ("sw.js", "icon-192.png", "icon-512.png"):
        src, dst = APP / name, OUT / name
        if not dst.exists() or dst.read_bytes() != src.read_bytes():
            shutil.copyfile(src, dst)
    print(f"prepare_app: index.html {len(html)} bytes -> {len(gz)} gzipped")


if __name__ == "__main__":
    main()
