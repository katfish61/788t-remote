#!/usr/bin/env python3
"""
788T offload helper (runs as root: it mounts drives)
====================================================
When the 788T is switched to Mass Storage (System > Connection Mode) with its USB
plugged into the Pi, it appears as a USB drive. This helper:

  - mounts the 788T's drive(s) READ-ONLY (nothing on the recorder can be changed);
  - mounts USB backup drives plugged into the Pi (read-write);
  - lists the day folders and takes (length from each WAV's header);
  - serves single takes for download over Wi-Fi;
  - copies chosen folders to a backup drive, reading every copy back to check it
    against the original's MD5, and writes an MD5 list there (md5sum -c works on it);
  - ejects the backup drive and releases the 788T.

It listens on 127.0.0.1 only; the bridge passes the app's /offload/... requests here.

  GET  /state                       drives, mounts and the copy job
  GET  /list?src=ID&path=REL        folders (top level) or takes (inside a folder)
  GET  /file?src=ID&path=REL        one take (download, Range supported)
  POST /copy   {src, paths, dest}   start copying (folders or files, relative paths)
  POST /cancel                      stop the copy after the current file
  POST /eject  {dest}               flush and unmount a backup drive
  POST /release                     unmount the 788T (then switch it back to Wave Agent)
"""
import argparse
import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import struct
import subprocess
import threading
import time
from pathlib import Path

from aiohttp import web

log = logging.getLogger("788t-offload")
BASE = Path("/run/788t-offload")
FS_OK = {"vfat", "exfat", "ext4", "ext3", "ext2", "ntfs", "ntfs3", "hfsplus", "btrfs", "xfs", "f2fs"}
CHUNK = 8 * 1024 * 1024
HIDDEN = {"SOUNDDEV", ".fseventsd", ".Spotlight-V100", ".Trashes", "System Volume Information"}
DAY_RE = re.compile(r"^(\d\d)Y(\d\d)M(\d\d)$")
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def run(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=60)


def safe_name(s):
    return re.sub(r"[^A-Za-z0-9 ._-]", "_", s).strip() or "drive"


# ---------------- drives ----------------

SOUNDDEV_VID = "0926"  # Sound Devices' USB vendor ID: every drive it presents (internal drive and CF card)


def usb_vendor(disk_name):
    """USB vendor ID of the device a block device belongs to (walks up sysfs)."""
    p = Path(os.path.realpath(f"/sys/block/{disk_name}"))
    for parent in [p, *p.parents]:
        f = parent / "idVendor"
        if f.exists():
            return f.read_text().strip().lower()
    return ""


def scan():
    """USB partitions with a filesystem: (sources from the 788T, backup destinations).
    Sources: drives on the 788T itself, recognised by Sound Devices' USB vendor ID (mounted read-only).
    Everything else (USB sticks, SSDs, a CF card in a card reader) is a backup destination."""
    out = run("lsblk", "-J", "-b", "-o", "NAME,PATH,FSTYPE,LABEL,SIZE,TYPE,TRAN,VENDOR,MODEL,MOUNTPOINT,UUID")
    if out.returncode:
        return [], []
    sources, dests = [], []
    for disk in json.loads(out.stdout).get("blockdevices", []):
        if disk.get("type") != "disk" or disk.get("tran") != "usb":
            continue
        on_788t = (usb_vendor(disk["name"]) == SOUNDDEV_VID or "788T" in (disk.get("model") or "")
                   or "SOUNDDEV" in (disk.get("vendor") or "").upper())
        is_788t = on_788t
        parts = disk.get("children") or ([disk] if disk.get("fstype") else [])
        for p in parts:
            if (p.get("fstype") or "") not in FS_OK:
                continue
            d = {
                "id": p["name"], "dev": p["path"], "disk": disk["path"], "fstype": p["fstype"],
                "label": p.get("label") or ("788T" if is_788t else (disk.get("model") or p["name"]).strip()),
                "size": int(p.get("size") or 0), "mountpoint": p.get("mountpoint"),
                "via": "788T" if on_788t else ((disk.get("vendor") or "").strip() + " " + (disk.get("model") or "").strip()).strip() or "USB",
            }
            (sources if is_788t else dests).append(d)
    return sources, dests


def mount(d, ro):
    """Mount a drive under /run/788t-offload (src/ or dst/), once."""
    where = BASE / ("src" if ro else "dst") / d["id"]
    if d.get("mountpoint"):
        if Path(d["mountpoint"]) == where:
            return where
        # mounted elsewhere or the other way (its role changed): only take over our own mounts
        if not d["mountpoint"].startswith(str(BASE)):
            raise RuntimeError(f"{d['label']} is already mounted at {d['mountpoint']}")
        unmount(d["mountpoint"])
    where.mkdir(parents=True, exist_ok=True)
    opts = "ro,noatime" if ro else "rw,noatime"
    r = run("mount", "-o", opts, d["dev"], str(where))
    if r.returncode and d["fstype"] == "ntfs":
        r = run("mount", "-t", "ntfs3", "-o", opts, d["dev"], str(where))
    if r.returncode:
        raise RuntimeError(f"couldn't mount {d['label']}: {r.stderr.strip()}")
    log.info("mounted %s (%s) at %s %s", d["dev"], d["label"], where, "read-only" if ro else "read-write")
    return where


def eject_disk(disk):
    """Tell the device it has been ejected (as a Mac does), then forget it. The 788T only leaves its
    'connected to a computer' state after this."""
    os.sync()
    run("eject", disk)  # SCSI START STOP UNIT; harmless if the device doesn't support it
    name = os.path.basename(disk)
    try:
        Path(f"/sys/block/{name}/device/delete").write_text("1")
    except OSError:
        pass
    log.info("ejected %s", disk)


def usb_device_dir(disk):
    """sysfs folder of the USB device a disk belongs to (e.g. .../1-1.3/1-1.3.4)."""
    p = Path(os.path.realpath(f"/sys/block/{os.path.basename(disk)}"))
    for parent in [p, *p.parents]:
        if (parent / "idVendor").exists():
            return parent
    return None


def port_disable_file(dev_dir):
    """The hub port's 'disable' file for a USB device (1-1.3.4 -> hub 1-1.3, port 4)."""
    m = re.search(r"[.-](\d+)$", dev_dir.name)
    if not m:
        return None
    hits = list(dev_dir.parent.glob(f"*:1.0/*-port{m.group(1)}/disable"))
    return hits[0] if hits else None


def clean_stale():
    """Lazily unmount our mounts whose device has gone (a drive unplugged or re-connected under a new name)."""
    out = run("findmnt", "-rn", "-o", "TARGET,SOURCE")
    for line in out.stdout.splitlines():
        target, _, source = line.partition(" ")
        if target.startswith(str(BASE)) and not os.path.exists(source):
            run("umount", "-l", target)
            try:
                Path(target).rmdir()
            except OSError:
                pass
            log.info("cleared stale mount %s (%s gone)", target, source)


def unmount(path):
    os.sync()
    r = run("umount", str(path))
    if r.returncode:
        raise RuntimeError(r.stderr.strip() or "unmount failed (is a copy running?)")
    try:
        Path(path).rmdir()
    except OSError:
        pass
    log.info("unmounted %s", path)


class Drives:
    """Current drives, mounting new ones as they appear. Released sources stay unmounted
    until the 788T goes away (so 'Release' sticks while it's still plugged in)."""

    def __init__(self):
        self.lock = threading.Lock()
        self.released = set()
        self.ejected = set()

    def refresh(self):
        with self.lock:
            clean_stale()
            sources, dests = scan()
            present = {d["id"] for d in sources + dests}
            self.released &= present
            self.ejected &= present
            for d in sources:
                if d["id"] in self.released:
                    d["mounted"] = None
                    continue
                try:
                    d["mounted"] = str(mount(d, ro=True))
                except RuntimeError as e:
                    d["mounted"], d["error"] = None, str(e)
            for d in dests:
                if d["id"] in self.ejected:
                    d["mounted"] = None
                    continue
                try:
                    d["mounted"] = str(mount(d, ro=False))
                except RuntimeError as e:
                    d["mounted"], d["error"] = None, str(e)
                if d["mounted"]:
                    u = shutil.disk_usage(d["mounted"])
                    d["free"], d["size"] = u.free, u.total
            for d in sources:
                if d["mounted"]:
                    u = shutil.disk_usage(d["mounted"])
                    d["used"], d["size"] = u.used, u.total
            return sources, dests

    def find(self, kind, ident):
        """kind: 'src' = a 788T drive, 'dst' = a backup drive, 'any' = either."""
        sources, dests = self.refresh()
        pool = sources if kind == "src" else dests if kind == "dst" else sources + dests
        for d in pool:
            if d["id"] == ident and d.get("mounted"):
                return d
        raise web.HTTPNotFound(text=f"drive {ident} isn't mounted")


DRIVES = Drives()


def inside(root, rel):
    """rel resolved under root, refusing anything that escapes it."""
    root = Path(root).resolve()
    p = (root / (rel or "").lstrip("/")).resolve()
    if p != root and root not in p.parents:
        raise web.HTTPForbidden(text="path outside the drive")
    return p


# ---------------- listing ----------------

def wav_info(path):
    """Length in seconds and channel count from a WAV/BWF header (None if unreadable)."""
    try:
        with open(path, "rb") as f:
            head = f.read(12)
            if len(head) < 12 or head[:4] not in (b"RIFF", b"RF64") or head[8:12] != b"WAVE":
                return None
            byte_rate = channels = None
            data = None
            ds64 = None
            while True:
                h = f.read(8)
                if len(h) < 8:
                    break
                cid, size = h[:4], struct.unpack("<I", h[4:])[0]
                if cid == b"ds64":
                    b = f.read(size)
                    ds64 = struct.unpack("<Q", b[8:16])[0]
                    continue
                if cid == b"fmt ":
                    b = f.read(size)
                    channels = struct.unpack("<H", b[2:4])[0]
                    byte_rate = struct.unpack("<I", b[8:12])[0]
                    f.seek(size & 1, 1)
                    continue
                if cid == b"data":
                    data = ds64 if size == 0xFFFFFFFF and ds64 else size
                    break
                f.seek(size + (size & 1), 1)
            if byte_rate and data is not None:
                return {"seconds": round(data / byte_rate, 1), "channels": channels}
    except OSError:
        pass
    return None


def day_label(name):
    m = DAY_RE.match(name)
    if not m:
        return None
    y, mo, d = (int(x) for x in m.groups())
    if not 1 <= mo <= 12:
        return None
    return f"{d} {MONTHS[mo - 1]} 20{y:02d}"


def list_dir(root, rel):
    p = inside(root, rel)
    if not p.is_dir():
        raise web.HTTPNotFound(text="no such folder")
    folders, files = [], []
    for e in sorted(p.iterdir(), key=lambda e: e.name):
        if e.name.startswith(".") or e.name in HIDDEN:
            continue
        st = e.stat()
        if e.is_dir():
            n = size = 0
            for f in e.iterdir():
                if f.is_file() and not f.name.startswith("."):
                    n += 1
                    size += f.stat().st_size
            folders.append({"name": e.name, "date": day_label(e.name), "takes": n, "size": size,
                            "mtime": int(st.st_mtime), "special": e.name in ("FALSETAKES", "TRASH")})
        elif e.is_file():
            item = {"name": e.name, "size": st.st_size, "mtime": int(st.st_mtime)}
            if e.suffix.upper() == ".WAV":
                info = wav_info(e)
                if info:
                    item.update(info)
            files.append(item)
    # newest day first, then other folders (FALSETAKES and TRASH last)
    days = [f for f in folders if f["date"] and not f["special"]]
    days.sort(key=lambda f: f["name"], reverse=True)
    other = sorted((f for f in folders if not (f["date"] and not f["special"])), key=lambda f: (f["special"], f["name"]))
    return {"path": rel or "", "folders": days + other, "files": files}


# ---------------- copying ----------------

class Job:
    def __init__(self):
        self.lock = threading.Lock()
        self.state = {"running": False}
        self.cancel = False

    def snapshot(self):
        with self.lock:
            s = dict(self.state)
            if "log" in s:
                s["log"] = [dict(e) for e in s["log"]]
        if s.get("running") and s.get("started"):
            el = time.time() - s["started"]
            s["elapsed"] = round(el, 1)
            if el > 0 and s.get("done_bytes"):
                s["speed"] = s["done_bytes"] / el
                left = s["total_bytes"] - s["done_bytes"]
                s["eta"] = round(left / s["speed"]) if s["speed"] else None
        return s

    def update(self, **kw):
        with self.lock:
            self.state.update(kw)


JOB = Job()


def plan(src_root, paths):
    """Files to copy: [(source path, relative path)]."""
    items = []
    for rel in paths:
        p = inside(src_root, rel)
        if p.is_dir():
            for f in sorted(p.rglob("*")):
                if f.is_file() and not any(part.startswith(".") for part in f.relative_to(src_root).parts):
                    items.append((f, str(f.relative_to(src_root))))
        elif p.is_file():
            items.append((p, str(p.relative_to(src_root))))
    return items


def md5_of(path, progress=None):
    h = hashlib.md5()
    with open(path, "rb") as f:
        try:
            os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)  # read from the drive, not the cache
        except (AttributeError, OSError):
            pass
        while True:
            b = f.read(CHUNK)
            if not b:
                break
            h.update(b)
            if progress:
                progress(len(b))
    return h.hexdigest()


def is_788t_drive(d):
    """On the 788T itself, or a 788T-formatted card (label 788T...) in a reader: keep the 788T's layout."""
    return d.get("via") == "788T" or (d.get("label") or "").upper().startswith("788T")


def default_into(src, dest):
    """Where copies go when the user doesn't choose: between 788T drives the day folders stay at the top
    (the 788T's own layout); on any other drive under a folder named after the source."""
    return "" if is_788t_drive(dest) else safe_name(src["label"])


def clean_into(into):
    """A folder path on the destination, each part made safe ('' = the top of the drive)."""
    parts = [safe_name(p) for p in str(into or "").replace("\\", "/").split("/") if p.strip() not in ("", ".", "..")]
    return "/".join(parts)


def log_event(name, size, status):
    with JOB.lock:
        log = JOB.state.setdefault("log", [])
        for e in log:
            if e["name"] == name:
                e["status"] = status
                return
        log.append({"name": name, "size": size, "status": status})
        if len(log) > 400:
            del log[: len(log) - 400]


def copy_job(src, dest, paths, into):
    """Copy, check, never overwrite, into <dest>/<into>/<day folder>/<take>. A 788T drive written to is
    made writable only for this job."""
    native = into == ""
    src_root = Path(src["mounted"])
    dest_root = Path(dest["mounted"]) / into if into else Path(dest["mounted"])
    remounted = False
    try:
        if dest.get("via") == "788T":
            r = run("mount", "-o", "remount,rw", dest["mounted"])
            if r.returncode:
                raise RuntimeError(f"couldn't make {dest['label']} writable: {r.stderr.strip()}")
            remounted = True
            log.info("%s writable for this copy", dest["label"])
        items = plan(src_root, paths)
        todo, skipped, conflicts = [], 0, []
        for s, rel in items:
            d = dest_root / rel
            st = s.stat()
            if d.exists():
                if d.stat().st_size == st.st_size and int(d.stat().st_mtime) == int(st.st_mtime):
                    skipped += 1
                    log_event(rel, st.st_size, "skipped")
                else:
                    conflicts.append(rel)  # same name, different file: never overwritten
                    log_event(rel, st.st_size, "conflict")
            else:
                todo.append((s, rel, st.st_size))
                log_event(rel, st.st_size, "waiting")
        JOB.update(conflicts=conflicts[:50], conflict_count=len(conflicts))
        total = sum(t[2] for t in todo)
        free = shutil.disk_usage(dest["mounted"]).free
        if total > free:
            raise RuntimeError(f"not enough space on {dest['label']}: needs {total / 1e9:.1f} GB, "
                               f"{free / 1e9:.1f} GB free")
        JOB.update(total_files=len(todo), total_bytes=total, skipped=skipped, done_files=0, done_bytes=0,
                   phase="copying", dest_folder=into)
        manifest = []
        done = 0
        for i, (s, rel, size) in enumerate(todo):
            if JOB.cancel:
                JOB.update(cancelled=True)
                break
            JOB.update(current=rel, phase="copying")
            log_event(rel, size, "copying")
            d = dest_root / rel
            d.parent.mkdir(parents=True, exist_ok=True)
            part = d.with_name(d.name + ".part")
            h = hashlib.md5()
            with open(s, "rb") as fi, open(part, "wb") as fo:
                while True:
                    b = fi.read(CHUNK)
                    if not b:
                        break
                    h.update(b)
                    fo.write(b)
                    done += len(b) // 2  # copying counts as half the work, checking the other half
                    JOB.update(done_bytes=done)
                fo.flush()
                os.fsync(fo.fileno())
            want = h.hexdigest()
            JOB.update(phase="checking")
            log_event(rel, size, "checking")
            got_parts = []

            def prog(n):
                got_parts.append(n)
                JOB.update(done_bytes=done + sum(got_parts) // 2)
            got = md5_of(part, prog)
            done += size - size // 2
            if got != want:
                part.unlink(missing_ok=True)
                log_event(rel, size, "failed")
                raise RuntimeError(f"check failed for {rel}: the copy doesn't match the original")
            os.replace(part, d)
            st = s.stat()
            os.utime(d, (st.st_atime, st.st_mtime))
            manifest.append(f"{want}  {rel}")
            log_event(rel, size, "done")
            JOB.update(done_files=i + 1, done_bytes=done)
        if manifest and not is_788t_drive(dest):  # no checksum lists on 788T drives
            stamp = time.strftime("%Y-%m-%d %H%M%S")
            mf = dest_root / f"offload {stamp}.md5"
            mf.write_text("\n".join(manifest) + "\n")
            os.sync()
            JOB.update(manifest=str(mf.relative_to(dest["mounted"])))
        JOB.update(running=False, finished=time.time(), phase="done", current=None)
        log.info("copy finished: %d files, %d skipped", len(manifest), skipped)
    except Exception as e:  # report every failure to the app
        log.warning("copy failed: %s", e)
        JOB.update(running=False, finished=time.time(), phase="failed", error=str(e), current=None)
    finally:
        if remounted:
            os.sync()
            r = run("mount", "-o", "remount,ro", dest["mounted"])
            log.info("%s read-only again%s", dest["label"], "" if not r.returncode else ": " + r.stderr.strip())


# ---------------- web ----------------

async def h_state(request):
    sources, dests = DRIVES.refresh()
    return web.json_response({"sources": sources, "dests": dests, "job": JOB.snapshot()})


async def h_list(request):
    src = DRIVES.find("any", request.query.get("src", ""))
    return web.json_response(list_dir(src["mounted"], request.query.get("path", "")))


async def h_file(request):
    src = DRIVES.find("any", request.query.get("src", ""))
    p = inside(src["mounted"], request.query.get("path", ""))
    if not p.is_file():
        raise web.HTTPNotFound(text="no such take")
    return web.FileResponse(p, headers={"Content-Disposition": f'attachment; filename="{p.name}"',
                                        "Content-Type": "audio/wav" if p.suffix.upper() == ".WAV" else "application/octet-stream"})


async def h_copy(request):
    body = await request.json()
    if JOB.snapshot().get("running"):
        raise web.HTTPConflict(text="a copy is already running")
    src = DRIVES.find("any", body.get("src", ""))
    dest = DRIVES.find("any", body.get("dest", ""))
    if src["id"] == dest["id"]:
        raise web.HTTPBadRequest(text="choose a different drive to copy to")
    if dest.get("via") == "788T" and not body.get("allow_788t"):
        raise web.HTTPForbidden(text="writing to the 788T's drive needs confirming")
    paths = [p for p in body.get("paths", []) if isinstance(p, str)]
    if not paths:
        raise web.HTTPBadRequest(text="nothing chosen")
    into = clean_into(body["into"]) if body.get("into") is not None else default_into(src, dest)
    JOB.cancel = False
    with JOB.lock:
        JOB.state = {"running": True, "started": time.time(), "phase": "planning", "paths": paths,
                     "src": src["label"], "dest": dest["label"], "done_bytes": 0, "total_bytes": 0, "log": []}
    threading.Thread(target=copy_job, args=(src, dest, paths, into), daemon=True).start()
    return web.json_response({"ok": True})


async def h_put(request):
    """Save a small file the app made (the sound report: PDF or CSV) next to takes:
    <dest>/<into>/<folder>/<name>. Onto a 788T drive only when confirmed (allow_788t=1): it's made writable just
    for this, as for a copy. Never over another file."""
    qy = request.query
    src = DRIVES.find("any", qy.get("src", ""))
    dest = DRIVES.find("any", qy.get("dest", ""))
    on788t = dest.get("via") == "788T"
    if on788t and qy.get("allow_788t") != "1":
        raise web.HTTPForbidden(text="writing to the 788T's drive needs confirming")
    if on788t and JOB.snapshot().get("running"):
        raise web.HTTPConflict(text="wait for the copy to finish")
    name = safe_name(qy.get("name", ""))
    if not re.search(r"\.(pdf|csv)$", name, re.I):
        raise web.HTTPBadRequest(text="only a report (.pdf or .csv) can be saved this way")
    into = clean_into(qy["into"]) if "into" in qy else default_into(src, dest)
    folder = clean_into(qy.get("folder", ""))
    data = await request.read()
    if not data:
        raise web.HTTPBadRequest(text="empty file")
    if on788t:
        r = run("mount", "-o", "remount,rw", dest["mounted"])
        if r.returncode:
            raise web.HTTPInternalServerError(text=f"couldn't make {dest['label']} writable: {r.stderr.strip()}")
    try:
        return web.json_response({"ok": True, "path": put_file(dest, into, folder, name, data)})
    finally:
        if on788t:
            os.sync()
            run("mount", "-o", "remount,ro", dest["mounted"])


def put_file(dest, into, folder, name, data):
    d = Path(dest["mounted"]).joinpath(*[x for x in (into, folder) if x])
    d.mkdir(parents=True, exist_ok=True)
    target, n = d / name, 2
    while target.exists():
        if target.read_bytes() == data:
            break  # the same report is already there
        target = d / f"{Path(name).stem} ({n}){Path(name).suffix}"
        n += 1
    else:
        part = target.with_name(target.name + ".part")
        with open(part, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(part, target)
    log.info("saved %s on %s", target.relative_to(dest["mounted"]), dest["label"])
    return str(target.relative_to(dest["mounted"]))


async def h_cancel(request):
    JOB.cancel = True
    return web.json_response({"ok": True})


async def h_eject(request):
    body = await request.json()
    if JOB.snapshot().get("running"):
        raise web.HTTPConflict(text="wait for the copy to finish")
    d = DRIVES.find("dst", body.get("dest", ""))
    try:
        unmount(d["mounted"])
    except RuntimeError as e:
        raise web.HTTPConflict(text=str(e))
    DRIVES.ejected.add(d["id"])
    eject_disk(d["disk"])
    return web.json_response({"ok": True, "message": f"{d['label']} can be unplugged"})


async def h_release(request):
    """Unmount and eject the 788T's drives, then switch its USB port off for a moment: the 788T only
    leaves Mass Storage when the link goes dead. Switching the port back on doesn't reconnect it (it
    waits for a real replug), so the user switches it to Wave Agent and replugs the cable."""
    if JOB.snapshot().get("running"):
        raise web.HTTPConflict(text="wait for the copy to finish")
    sources, _ = DRIVES.refresh()
    ports = {f for f in (port_disable_file(d) for d in {usb_device_dir(s["disk"]) for s in sources} if d) if f}
    for d in sources:
        if d.get("mounted"):
            try:
                unmount(d["mounted"])
            except RuntimeError as e:
                raise web.HTTPConflict(text=str(e))
        DRIVES.released.add(d["id"])
    for disk in sorted({d["disk"] for d in sources}):
        eject_disk(disk)
    for f in ports:
        try:
            f.write_text("1")
            log.info("switched off USB port %s", f.parent.name)
        except OSError as e:
            log.warning("couldn't switch off %s: %s", f, e)
    await asyncio.sleep(3)
    for f in ports:
        try:
            f.write_text("0")  # power back on, ready for the replug
        except OSError:
            pass
    return web.json_response({"ok": True, "message": "788T released. On the 788T set Connection Mode to Connect to Wave Agent, "
                                                     "then unplug and replug its USB cable and reconnect the app."})


@web.middleware
async def errors(request, handler):
    try:
        return await handler(request)
    except web.HTTPException as e:
        if e.status >= 400:
            return web.json_response({"ok": False, "error": e.text}, status=e.status)
        raise
    except Exception as e:
        log.exception("request failed")
        return web.json_response({"ok": False, "error": str(e)}, status=500)


def main():
    p = argparse.ArgumentParser(description="788T offload helper")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8791)
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    BASE.mkdir(parents=True, exist_ok=True)
    app = web.Application(middlewares=[errors], client_max_size=20 * 1024 * 1024)
    app.router.add_get("/state", h_state)
    app.router.add_get("/list", h_list)
    app.router.add_get("/file", h_file)
    app.router.add_post("/copy", h_copy)
    app.router.add_post("/cancel", h_cancel)
    app.router.add_post("/put", h_put)
    app.router.add_post("/eject", h_eject)
    app.router.add_post("/release", h_release)
    web.run_app(app, host=args.host, port=args.port, print=lambda *_: log.info("listening on %s:%d", args.host, args.port),
                access_log=None)


if __name__ == "__main__":
    main()
