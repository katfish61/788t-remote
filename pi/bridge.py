#!/usr/bin/env python3
"""
788T Wi-Fi bridge for Raspberry Pi
==================================
The Pi sits on the 788T, plugged into its USB port (Connection Mode:
USB/WaveAgent). It serves the controller page over Wi-Fi and passes bytes
both ways between the browser (WebSocket) and the 788T (USB serial).

  http://<pi>:8788/      -> the controller page (any browser: Android, iPad, laptop)
  ws://<pi>:8788/ws      -> serial bridge

WebSocket protocol (used by web/transport-shim.js):
  binary frames          raw serial bytes, both directions
  text JSON from client  {"id":n,"op":"open","baudRate":112500}
                         {"id":n,"op":"close"}
                         {"id":n,"op":"break","on":true|false}
  text JSON to client    {"id":n,"ok":true} / {"id":n,"ok":false,"error":"..."}
                         {"event":"serial_lost","error":"..."}
                         {"event":"kicked"}

Only one browser controls the recorder at a time, because C.Link is
request/response and two controllers would mix up each other's replies. A newly
connected device takes over, and the previous one is told it was "kicked".
"""
import argparse
import asyncio
import ctypes
import fcntl
import glob
import json
import logging
import os
import struct
import threading
import time
from pathlib import Path

import serial  # pyserial
from aiohttp import WSMsgType, web

log = logging.getLogger("788t-bridge")
HERE = Path(__file__).resolve().parent


def find_device(explicit=None):
    if explicit:
        return explicit
    candidates = sorted(glob.glob("/dev/serial/by-id/*CP210*")) or \
                 sorted(glob.glob("/dev/serial/by-id/*")) or \
                 sorted(glob.glob("/dev/ttyUSB*"))
    return candidates[0] if candidates else None


# The 788T talks at 112,500 baud, but Linux's cp210x driver rounds the CP2102's rate to its standard
# table and actually sets 115,200 (2.4% fast). That mostly works, but now and then the 788T misreads a
# byte and stops answering until the port is reopened (seen as arm/disarm failures). So after opening,
# set the exact rate on the chip with the CP210x SET_BAUDRATE request through usbfs, as the ESP32 and the
# Android (WebUSB) links do. Needs write access to the USB device node (udev rule from install.sh).
class _UsbCtrl(ctypes.Structure):
    _fields_ = [("bRequestType", ctypes.c_uint8), ("bRequest", ctypes.c_uint8), ("wValue", ctypes.c_uint16),
                ("wIndex", ctypes.c_uint16), ("wLength", ctypes.c_uint16), ("timeout", ctypes.c_uint32),
                ("data", ctypes.c_void_p)]


_USBDEVFS_CONTROL = (3 << 30) | (ctypes.sizeof(_UsbCtrl) << 16) | (ord("U") << 8) | 0  # _IOWR('U', 0, ...)


def _usb_node_for_tty(dev):
    """/dev/ttyUSB0 (or a by-id link) -> /dev/bus/usb/BBB/DDD of the USB device it belongs to."""
    d = os.path.realpath("/sys/class/tty/%s/device" % os.path.basename(os.path.realpath(dev)))
    while d != "/" and not os.path.exists(os.path.join(d, "busnum")):
        d = os.path.dirname(d)
    if d == "/":
        return None
    read = lambda name: int(open(os.path.join(d, name)).read())
    return "/dev/bus/usb/%03d/%03d" % (read("busnum"), read("devnum"))


def set_exact_baud(dev, baud):
    node = _usb_node_for_tty(dev)
    if not node:
        raise RuntimeError("USB device for %s not found" % dev)
    fd = os.open(node, os.O_RDWR)
    try:
        def ctrl(rtype, req, data=b"", length=0):
            buf = ctypes.create_string_buffer(data or b"\0" * length, max(len(data), length, 1))
            c = _UsbCtrl(rtype, req, 0, 0, len(data) or length, 1000, ctypes.cast(buf, ctypes.c_void_p))
            n = fcntl.ioctl(fd, _USBDEVFS_CONTROL, c)
            return buf.raw[:n]
        ctrl(0x41, 0x1E, struct.pack("<I", baud))                       # SET_BAUDRATE
        actual = struct.unpack("<I", ctrl(0xC1, 0x1D, length=4))[0]    # GET_BAUDRATE
    finally:
        os.close(fd)
    if actual != baud:
        raise RuntimeError("chip reports %d" % actual)


class SerialLink:
    """Owns the serial port and a reader thread that forwards bytes to the active socket."""

    def __init__(self, device_arg, loop):
        self.device_arg = device_arg
        self.loop = loop
        self.ser = None
        self.reader = None
        self.on_bytes = None  # async callable(bytes)
        self.on_lost = None   # async callable(str)
        self.lock = threading.Lock()

    def open(self, baud):
        self.close()
        dev = find_device(self.device_arg)
        if not dev:
            raise RuntimeError("No 788T found on USB. Check the cable, and set Connection Mode to USB/WaveAgent.")
        ser = serial.Serial(dev, baudrate=baud, bytesize=8, parity="N", stopbits=1,
                            timeout=0.05, write_timeout=1, rtscts=False, dsrdtr=False, xonxoff=False)
        exact = ""
        try:
            set_exact_baud(dev, baud)
            exact = " (exact on the chip)"
        except Exception as e:  # keep going at the driver's rate
            log.warning("could not set exact baud %d on the chip: %s", baud, e)
        with self.lock:
            self.ser = ser
        self.reader = threading.Thread(target=self._read_loop, args=(ser,), daemon=True)
        self.reader.start()
        log.info("opened %s @ %d%s", dev, baud, exact)

    def _read_loop(self, ser):
        try:
            while True:
                with self.lock:
                    if self.ser is not ser:
                        return
                data = ser.read(ser.in_waiting or 1)
                if data and self.on_bytes:
                    asyncio.run_coroutine_threadsafe(self.on_bytes(data), self.loop)
        except (serial.SerialException, OSError, TypeError) as e:
            with self.lock:
                still_current = self.ser is ser
                if still_current:
                    self.ser = None
            if still_current:
                log.warning("serial lost: %s", e)
                if self.on_lost:
                    asyncio.run_coroutine_threadsafe(self.on_lost(str(e)), self.loop)

    def write(self, data):
        with self.lock:
            ser = self.ser
        if not ser:
            raise RuntimeError("Serial not open")
        ser.write(data)

    def set_break(self, on):
        with self.lock:
            ser = self.ser
        if not ser:
            raise RuntimeError("Serial not open")
        ser.break_condition = bool(on)

    def close(self):
        with self.lock:
            ser, self.ser = self.ser, None
        if ser:
            try:
                ser.close()
            except Exception:
                pass
            log.info("closed serial")


class Bridge:
    def __init__(self, args):
        self.args = args
        self.active_ws = None
        self.link = None

    async def on_startup(self, app):
        self.link = SerialLink(self.args.device, asyncio.get_running_loop())
        self.link.on_bytes = self._to_client
        self.link.on_lost = self._serial_lost

    async def _to_client(self, data):
        ws = self.active_ws
        if ws is not None and not ws.closed:
            await ws.send_bytes(data)

    async def _serial_lost(self, err):
        ws = self.active_ws
        if ws is not None and not ws.closed:
            await ws.send_str(json.dumps({"event": "serial_lost", "error": err}))

    async def index(self, request):
        page = Path(self.args.app) / "index.html"
        if not page.exists():
            return web.Response(status=500, text=f"Controller page not found at {page}. Run build.py and copy the pi/ folder to the Pi.")
        html = page.read_text(encoding="utf-8")
        # Tell the shim it's being served by the bridge.
        html = html.replace("<head>", "<head><script>window.CL788_BRIDGE=true;</script>"
                            # iPhone/iPad home screen: icon, name and a black status bar.
                            '<link rel="apple-touch-icon" href="icon-192.png">'
                            '<meta name="apple-mobile-web-app-title" content="788T Remote">'
                            '<meta name="apple-mobile-web-app-status-bar-style" content="black">', 1)
        return web.Response(text=html, content_type="text/html",
                            headers={"Cache-Control": "no-store"})

    async def status(self, request):
        return web.json_response({
            "device": find_device(self.args.device),
            "serial_open": bool(self.link and self.link.ser),
            "client_connected": self.active_ws is not None,
        })

    async def ws_handler(self, request):
        ws = web.WebSocketResponse(heartbeat=5)
        await ws.prepare(request)
        peer = request.remote
        old = self.active_ws
        if old is not None and not old.closed:
            log.info("%s taking over from previous client", peer)
            try:
                await old.send_str(json.dumps({"event": "kicked"}))
                await old.close()
            except Exception:
                pass
            self.link.close()
        self.active_ws = ws
        log.info("client connected: %s", peer)
        loop = asyncio.get_running_loop()
        try:
            async for msg in ws:
                if msg.type == WSMsgType.BINARY:
                    try:
                        await loop.run_in_executor(None, self.link.write, msg.data)
                    except Exception as e:
                        await ws.send_str(json.dumps({"event": "serial_lost", "error": str(e)}))
                elif msg.type == WSMsgType.TEXT:
                    await self._handle_control(ws, msg.data, loop)
        finally:
            if self.active_ws is ws:
                self.active_ws = None
                self.link.close()
            log.info("client gone: %s", peer)
        return ws

    async def _handle_control(self, ws, text, loop):
        try:
            req = json.loads(text)
        except ValueError:
            return
        rid, op = req.get("id"), req.get("op")
        try:
            if op == "open":
                baud = self.args.baud or int(req.get("baudRate", 112500))
                await loop.run_in_executor(None, self.link.open, baud)
            elif op == "close":
                await loop.run_in_executor(None, self.link.close)
            elif op == "break":
                await loop.run_in_executor(None, self.link.set_break, req.get("on"))
            else:
                raise RuntimeError(f"unknown op {op}")
            await ws.send_str(json.dumps({"id": rid, "ok": True}))
        except Exception as e:
            log.warning("%s failed: %s", op, e)
            await ws.send_str(json.dumps({"id": rid, "ok": False, "error": str(e)}))


# ---- noise reduction (optional: 788t-nr.service with a Zoom F3 on the Pi) ----
NR_DEFAULTS = {"nr": 1, "atten": 12.0, "mix": 1.0, "gain": 0.0, "tone": 0.0}


def nr_paths(args):
    state = args.nr_ctl or os.path.join(os.environ.get("STATE_DIRECTORY", "/var/lib/788t-bridge"), "nr.ctl")
    return state, args.nr_status


def nr_read_settings(ctl):
    out = dict(NR_DEFAULTS)
    try:
        for line in Path(ctl).read_text().splitlines():
            k, _, v = line.partition("=")
            if k in out:
                out[k] = float(v)
    except (OSError, ValueError):
        pass
    out["nr"] = int(out["nr"] >= 0.5)
    return out


async def nr_get(request):
    """Settings plus live levels. available: the loop is running (F3 plugged in, service on)."""
    args = request.app["args"]
    ctl, status = nr_paths(args)
    res = {"available": False, **nr_read_settings(ctl)}
    try:
        st = os.stat(status)
        live = json.loads(Path(status).read_text())
        res["available"] = bool(live.get("running")) and time.time() - st.st_mtime < 2
        if res["available"]:
            res.update({k: live[k] for k in ("in", "out", "dropouts", "device", "tone") if k in live})
    except (OSError, ValueError):
        pass
    return web.json_response(res, headers={"Cache-Control": "no-store"})


async def nr_post(request):
    """Change settings: any of {"nr": 0|1, "atten": 0..100 dB (100 = no cap), "mix": 0..1, "gain": -40..30}.
    Setting atten without mix sets mix to 1: the cap replaces blending as the amount control."""
    args = request.app["args"]
    ctl, _ = nr_paths(args)
    try:
        body = await request.json()
        cur = nr_read_settings(ctl)
        if "nr" in body:
            cur["nr"] = 1 if body["nr"] else 0
        if "atten" in body:
            cur["atten"] = min(100.0, max(0.0, float(body["atten"])))
            if "mix" not in body:
                cur["mix"] = 1.0
        if "mix" in body:
            cur["mix"] = min(1.0, max(0.0, float(body["mix"])))
        if "gain" in body:
            cur["gain"] = min(30.0, max(-40.0, float(body["gain"])))
        if "tone" in body:  # test tone level in dBFS (-60..-1), 0 = off; the loop stops it after 2 minutes
            t = float(body["tone"])
            cur["tone"] = t if -60.0 <= t < 0 else 0.0
        tmp = ctl + ".tmp"
        Path(tmp).write_text("nr=%d\natten=%.1f\nmix=%.3f\ngain=%.1f\ntone=%.1f\n" % (cur["nr"], cur["atten"], cur["mix"], cur["gain"], cur["tone"]))
        os.replace(tmp, ctl)  # the loop never sees a half-written file
    except (OSError, ValueError, TypeError) as e:
        return web.json_response({"ok": False, "error": str(e)}, status=400)
    return web.json_response({"ok": True, **cur})


# ---- offload (788T in Mass Storage mode): passed through to offload.py on 127.0.0.1:8791 ----
OFFLOAD_URL = "http://127.0.0.1:8791"


async def offload_proxy(request):
    import aiohttp
    tail = request.match_info["tail"]
    headers = {k: v for k, v in request.headers.items() if k.lower() in ("range", "content-type")}
    body = await request.read() if request.method == "POST" else None
    timeout = aiohttp.ClientTimeout(total=None, sock_connect=3)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.request(request.method, f"{OFFLOAD_URL}/{tail}", params=request.query,
                                 data=body, headers=headers) as r:
                out = web.StreamResponse(status=r.status)
                for k in ("Content-Type", "Content-Length", "Content-Disposition", "Content-Range",
                          "Accept-Ranges", "Last-Modified", "ETag"):
                    if k in r.headers:
                        out.headers[k] = r.headers[k]
                out.headers["Cache-Control"] = "no-store"
                await out.prepare(request)
                async for chunk in r.content.iter_chunked(256 * 1024):
                    await out.write(chunk)
                await out.write_eof()
                return out
    except aiohttp.ClientConnectorError:
        return web.json_response({"ok": False, "error": "offload helper not running"}, status=503)


def main():
    p = argparse.ArgumentParser(description="788T USB-serial to Wi-Fi bridge")
    p.add_argument("--host", default="0.0.0.0")
    p.add_argument("--port", type=int, default=8788)
    p.add_argument("--device", help="serial device (default: auto-detect CP210x)")
    p.add_argument("--baud", type=int, help="force a baud rate instead of what the page asks for (testing only)")
    p.add_argument("--nr-ctl", help="noise-reduction settings file (default: the service's state folder)")
    p.add_argument("--nr-status", default="/run/788t-nr/status.json", help="noise-reduction loop's status file")
    p.add_argument("--app", default=str(HERE / "app"),
                   help="folder with the built tablet app (index.html, manifest, icons)")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    bridge = Bridge(args)
    app = web.Application()
    app["args"] = args
    app.on_startup.append(bridge.on_startup)
    app.router.add_get("/", bridge.index)
    app.router.add_get("/index.html", bridge.index)
    # Manifest and icons, so the page can be installed as an app from the Pi.
    for name in ("icon-192.png", "icon-512.png"):
        app.router.add_get("/" + name, lambda r, n=name: web.FileResponse(Path(args.app) / n))

    async def service_worker(request):
        # Offline cache, so the installed app also opens (and works over USB)
        # away from the Pi. Never cached itself, so updates are picked up.
        sw = Path(args.app) / "sw.js"
        if not sw.exists():
            return web.Response(status=404)
        return web.Response(text=sw.read_text(encoding="utf-8"), content_type="application/javascript",
                            headers={"Cache-Control": "no-cache"})
    app.router.add_get("/sw.js", service_worker)

    async def manifest(request):
        # One app for USB and Wi-Fi (switch next to Connect), installed from the Pi.
        m = json.loads((Path(args.app) / "manifest.webmanifest").read_text(encoding="utf-8"))
        m["name"], m["short_name"] = "788T Remote", "788T Remote"
        return web.json_response(m, content_type="application/manifest+json")
    app.router.add_get("/manifest.webmanifest", manifest)
    app.router.add_get("/status", bridge.status)

    async def clientlog(request):
        # The page's console messages (sent by tablet.js in bridge mode), so
        # problems on a tablet or iPad show up in the Pi's journal.
        text = (await request.text())[:20000]
        for line in text.splitlines()[:100]:
            log.info("page %s: %s", request.remote, line[:400])
        return web.Response(text="ok")
    app.router.add_post("/clientlog", clientlog)
    app.router.add_get("/ws", bridge.ws_handler)
    app.router.add_get("/nr", nr_get)
    app.router.add_post("/nr", nr_post)
    app.router.add_route("*", "/offload/{tail:.*}", offload_proxy)
    web.run_app(app, host=args.host, port=args.port, print=lambda *_: log.info("listening on :%d", args.port))


if __name__ == "__main__":
    main()
