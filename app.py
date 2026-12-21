#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TeleOsint Musor — локальный веб-сервер (только стандартная библиотека Python).

Запуск:
    python app.py            — поднять сервер и открыть браузер (Edge);
    python app.py --no-browser --port 5088

Возможности:
  * раздача статики из папки web/;
  * /api/init             — метаданные городов, районов, микрорайонов и счётчики;
  * /api/state (GET/POST) — сохранение избранного, просмотренного, ужасных
                            и переключателей в data/state.json.

Поиск полностью выполняется в браузере по локальному каталогу
web/data/places.js — сервер в поиске не участвует и в интернет не ходит.
Для хостинга достаточно содержимого папки web/ (обычный статический сайт).
"""
from __future__ import annotations

import argparse
import datetime
import json
import math
import mimetypes
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP_ID = "TeleOsintMusor"
VERSION = "2.0.0"
HOST = "127.0.0.1"
PORT = 5088

HERE = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(HERE, "web")
DATA_DIR = os.path.join(HERE, "data")
STATE_FILE = os.path.join(DATA_DIR, "state.json")
PLACES_FILE = os.path.join(WEB_DIR, "data", "places.json")

# ------------------------------------------------------------------ данные

PLACES_LOCK = threading.Lock()
PLACES = {"meta": {}, "items": []}
PLACES_MTIME = [0.0]


def load_places(force: bool = False):
    """Читает web/data/places.json (и перечитывает, если файл обновили)."""
    try:
        mtime = os.path.getmtime(PLACES_FILE)
    except OSError:
        mtime = 0.0
    if not force and PLACES["items"] and mtime == PLACES_MTIME[0]:
        return PLACES
    with PLACES_LOCK:
        try:
            with open(PLACES_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError) as e:
            print("[musor] не удалось прочитать places.json:", e)
            return PLACES
        PLACES["meta"] = data.get("meta") or {}
        PLACES["items"] = data.get("items") or []
        PLACES_MTIME[0] = mtime
    return PLACES


# ------------------------------------------------------------------ состояние

STATE_LOCK = threading.Lock()
STATE_DISABLED = False
SORTS = (
    "near", "az", "za",
    "exp", "exp-near",
    "el", "el-near",
    "az-near", "za-near",
    "az-exp", "za-exp",
    "az-exp-near", "za-exp-near",
)
DEFAULT_PREFS = {
    "favFirst": True,
    "hideTerrible": False,
    "onlyCity": False,
    "lite": False,
    "medium": False,
    "city": "grodno",
    "admins": [],
    "areas": [],
    "periods": ["all"],
    "sort": "near",
}
MAP_COLORS = (
    "#ff453a", "#ff9f0a", "#ffd60a", "#a3e635", "#30d158", "#63e6e2",
    "#64d2ff", "#0a84ff", "#5e5ce6", "#bf5af2", "#ff375f", "#ffffff",
)
MAP_BASES = ("dark", "light", "satellite")
MAP_TRASH_VIEWS = ("small", "bins", "all", "none")
MAP_MARKER_SHAPES = ("plus", "heart", "circle", "star", "bang")
DEFAULT_MAP_PREFS = {
    "markerColor": "#ff453a",
    "edgeColor": "#ffffff",
    "labelColor": "#ffffff",
    "userColor": "#0a84ff",
    "elColor": "#64d2ff",
    "paperColor": "#a3e635",
    "base": "dark",
    "markerShape": "plus",
    "markerGlow": 50,
    "userGlow": 60,
    "edgeGlow": 40,
    "labelGlow": 40,
    "elOn": False,
    "elGlow": 60,
    "paperOn": False,
    "paperGlow": 60,
    "autoSave": True,
    "showTime": True,
    "showHeading": True,
    "trashView": "all",
}
MAX_TS = 4_102_444_800_000


def _num(value, default=0):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    try:
        f = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    if not math.isfinite(f):
        return default
    return int(max(0, min(f, MAX_TS)))


def _valid_date(value):
    if not isinstance(value, str) or len(value) != 10 or value[4] != "-" or value[7] != "-":
        return False
    try:
        y, m, d = int(value[:4]), int(value[5:7]), int(value[8:10])
    except ValueError:
        return False
    if y < 2000 or y > 2200:
        return False
    try:
        datetime.date(y, m, d)
    except ValueError:
        return False
    return True


def _glow(value, default):
    """Свечение в процентах: целое 0–100, иначе значение по умолчанию."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    try:
        f = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    if not math.isfinite(f):
        return default
    return int(max(0, min(100, round(f))))


def _clean_map_prefs(value):
    prefs = dict(DEFAULT_MAP_PREFS)
    if not isinstance(value, dict):
        return prefs
    for key in ("markerColor", "edgeColor", "labelColor", "userColor", "elColor", "paperColor"):
        color = value.get(key)
        if isinstance(color, str) and color.lower() in MAP_COLORS:
            prefs[key] = color.lower()
    base = value.get("base")
    if isinstance(base, str) and base in MAP_BASES:
        prefs["base"] = base
    shape = value.get("markerShape")
    if isinstance(shape, str) and shape in MAP_MARKER_SHAPES:
        prefs["markerShape"] = shape
    for key in ("markerGlow", "userGlow", "edgeGlow", "labelGlow", "elGlow", "paperGlow"):
        prefs[key] = _glow(value.get(key), DEFAULT_MAP_PREFS[key])
    for key in ("showTime", "showHeading", "elOn", "paperOn", "autoSave"):
        prefs[key] = bool(value.get(key, DEFAULT_MAP_PREFS[key]))
    trash_view = value.get("trashView")
    if isinstance(trash_view, str) and trash_view in MAP_TRASH_VIEWS:
        prefs["trashView"] = trash_view
    return prefs


def _clean_maps(value, limit=200):
    out = []
    if not isinstance(value, list):
        return out
    seen = set()
    for raw in value[:limit * 3]:
        if len(out) >= limit:
            break
        if not isinstance(raw, dict):
            continue
        mid = raw.get("id")
        if not isinstance(mid, str):
            continue
        mid = mid.strip()[:48]
        if not mid or mid in seen:
            continue
        markers, m_ids = [], set()
        rm = raw.get("markers")
        if isinstance(rm, list):
            for m in rm[:400]:
                if not isinstance(m, dict):
                    continue
                pid = m.get("id")
                lat, lng = m.get("lat"), m.get("lng")
                if not isinstance(pid, str):
                    continue
                pid = pid.strip()[:48]
                if not pid or pid in m_ids:
                    continue
                if isinstance(lat, bool) or isinstance(lng, bool):
                    continue
                if not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
                    continue
                lat, lng = float(lat), float(lng)
                if not (math.isfinite(lat) and math.isfinite(lng)):
                    continue
                if abs(lat) > 90 or abs(lng) > 180:
                    continue
                m_ids.add(pid)
                markers.append({"id": pid, "lat": round(lat, 7), "lng": round(lng, 7)})
        edges, e_ids, pairs = [], set(), set()
        re_ = raw.get("edges")
        if isinstance(re_, list):
            for e in re_[:800]:
                if not isinstance(e, dict):
                    continue
                eid, a, b = e.get("id"), e.get("a"), e.get("b")
                if not isinstance(eid, str) or not isinstance(a, str) or not isinstance(b, str):
                    continue
                eid = eid.strip()[:48]
                if not eid or eid in e_ids or a == b:
                    continue
                if a not in m_ids or b not in m_ids:
                    continue
                pair = (a, b) if a < b else (b, a)
                if pair in pairs:
                    continue
                e_ids.add(eid)
                pairs.add(pair)
                edges.append({"id": eid, "a": a, "b": b})
        labels = {}
        rl = raw.get("labels")
        if isinstance(rl, dict):
            for k, v in list(rl.items())[:1200]:
                if not isinstance(k, str) or not isinstance(v, str):
                    continue
                text = " ".join(v.split())[:80]
                if not text:
                    continue
                if k.startswith("m:") and k[2:] in m_ids:
                    labels[k] = text
                elif k.startswith("e:") and k[2:] in e_ids:
                    labels[k] = text
        name = raw.get("name")
        name = " ".join(name.split())[:60] if isinstance(name, str) else ""
        if not name:
            name = "карта"
        created = _num(raw.get("createdAt"), 0)
        updated = _num(raw.get("updatedAt"), created)
        seen.add(mid)
        out.append({
            "id": mid, "name": name, "createdAt": created, "updatedAt": updated,
            "markers": markers, "edges": edges, "labels": labels,
        })
    return out


def _valid_time(value):
    """Время напоминания «ЧЧ:ММ»; пустая строка, если время не задано/некорректно."""
    if not isinstance(value, str) or len(value) != 5 or value[2] != ":":
        return ""
    hh, mm = value[:2], value[3:]
    if not (hh.isdigit() and mm.isdigit()):
        return ""
    h, m = int(hh), int(mm)
    if h > 23 or m > 59:
        return ""
    return "%02d:%02d" % (h, m)


def _clean_plans(value, map_ids, limit=400):
    by_map, order = {}, []
    if not isinstance(value, list):
        return []
    used_ids = set()
    for raw in value[:limit * 3]:
        if len(by_map) >= limit:
            break
        if not isinstance(raw, dict):
            continue
        map_id, date = raw.get("mapId"), raw.get("date")
        if not isinstance(map_id, str) or map_id not in map_ids:
            continue
        if not _valid_date(date):
            continue
        created = _num(raw.get("createdAt"), 0)
        prev = by_map.get(map_id)
        if prev is not None and created < prev["createdAt"]:
            continue
        pid = raw.get("id")
        pid = pid.strip()[:48] if isinstance(pid, str) and pid.strip() else ("pl-" + map_id)
        if prev is None:
            order.append(map_id)
        else:
            used_ids.discard(prev["id"])
        if pid in used_ids:
            pid = ("pl-" + map_id)[:48]
            n = 2
            while pid in used_ids:
                pid = ("pl-%s-%d" % (map_id, n))[:48]
                n += 1
        used_ids.add(pid)
        by_map[map_id] = {
            "id": pid, "mapId": map_id, "date": date,
            "time": _valid_time(raw.get("time")), "createdAt": created,
        }
    return [by_map[m] for m in order if m in by_map]


def _str_list(value, limit=4000):
    out, seen = [], set()
    if isinstance(value, list):
        for v in value:
            if isinstance(v, (str, int)):
                s = str(v).strip()[:160]
                if s and s not in seen:
                    seen.add(s)
                    out.append(s)
                    if len(out) >= limit:
                        break
    return out


def _clean_prefs(value):
    prefs = dict(DEFAULT_PREFS)
    prefs["admins"] = []
    prefs["areas"] = []
    prefs["periods"] = ["all"]
    if not isinstance(value, dict):
        return prefs
    prefs["favFirst"] = bool(value.get("favFirst", True))
    prefs["hideTerrible"] = bool(value.get("hideTerrible", False))
    prefs["onlyCity"] = bool(value.get("onlyCity", False))
    prefs["lite"] = bool(value.get("lite", False))
    prefs["medium"] = bool(value.get("medium", False))
    if prefs["lite"]:
        prefs["medium"] = False
    city = value.get("city")
    if isinstance(city, str) and city:
        prefs["city"] = city[:40]
    prefs["admins"] = _str_list(value.get("admins"), 40)
    prefs["areas"] = _str_list(value.get("areas"), 60)
    periods = value.get("periods")
    allowed = ("today", "month", "year", "all")
    if isinstance(periods, list):
        prefs["periods"] = [p for p in allowed if p in periods]
    sort = value.get("sort")
    if isinstance(sort, str) and sort in SORTS:
        prefs["sort"] = sort
    return prefs


def clean_state(value, stamp=True):
    """Приводит состояние к каноническому виду.

    stamp=True  — выставить updatedAt = сейчас (сохранение через POST);
    stamp=False — сохранить исходную метку времени (чтение с диска).
    """
    if not isinstance(value, dict):
        return None
    ts = value.get("updatedAt")
    if not stamp and isinstance(ts, (int, float)) and not isinstance(ts, bool):
        updated_at = int(max(0, min(ts, 4_102_444_800_000)))
    elif stamp:
        updated_at = int(time.time() * 1000)
    else:
        updated_at = 0
    viewed = {}
    raw_viewed = value.get("viewed")
    if isinstance(raw_viewed, dict):
        for k, vts in list(raw_viewed.items())[:6000]:
            if isinstance(k, str) and isinstance(vts, (int, float)) and not isinstance(vts, bool):
                viewed[k[:160]] = int(max(0, min(vts, 4_102_444_800_000)))
    elif isinstance(raw_viewed, list):
        now = int(time.time() * 1000)
        for k in _str_list(raw_viewed, 6000):
            viewed[k] = now
    maps = _clean_maps(value.get("maps"))
    plans = _clean_plans(value.get("plans"), {m["id"] for m in maps})
    return {
        "favorites": _str_list(value.get("favorites")),
        "terrible": _str_list(value.get("terrible")),
        "interacted": _str_list(value.get("interacted")),
        "viewed": viewed,
        "prefs": _clean_prefs(value.get("prefs")),
        "maps": maps,
        "plans": plans,
        "mapPrefs": _clean_map_prefs(value.get("mapPrefs")),
        "updatedAt": updated_at,
    }


def default_state():
    prefs = dict(DEFAULT_PREFS)
    prefs["admins"] = []
    prefs["areas"] = []
    prefs["periods"] = ["all"]
    map_prefs = dict(DEFAULT_MAP_PREFS)
    return {
        "favorites": [], "terrible": [], "interacted": [], "viewed": {},
        "prefs": prefs, "maps": [], "plans": [], "mapPrefs": map_prefs, "updatedAt": 0,
    }


def load_state():
    with STATE_LOCK:
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            cleaned = clean_state(data, stamp=False)
            if cleaned is not None:
                return cleaned
        except (OSError, ValueError):
            pass
        return default_state()


def save_state(value):
    cleaned = clean_state(value)
    if cleaned is None:
        return None
    with STATE_LOCK:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cleaned, f, ensure_ascii=False, indent=1)
        os.replace(tmp, STATE_FILE)
    return cleaned


# ------------------------------------------------------------------ сервер

class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # на Windows иначе можно «сесть» на занятый порт
    daemon_threads = True

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, OSError)):
            return
        super().handle_error(request, client_address)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "TeleOsintMusor/" + VERSION

    def log_message(self, fmt, *args):
        pass

    # ---------- низкоуровневые ответы
    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None, cache="no-store"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            self.wfile.write(body)
        except (ConnectionError, OSError):
            pass

    def _file(self, rel):
        rel = urllib.parse.unquote(rel).replace("\\", "/")
        full = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not (full == WEB_DIR or full.startswith(WEB_DIR + os.sep)) or not os.path.isfile(full):
            return self._send(404, b"Not found", "text/plain; charset=utf-8")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        low = full.lower()
        if low.endswith(".js") or low.endswith(".mjs"):
            ctype = "application/javascript"
        elif low.endswith(".woff2"):
            ctype = "font/woff2"
        elif low.endswith(".json"):
            ctype = "application/json"
        elif low.endswith(".webmanifest"):
            ctype = "application/manifest+json"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "application/manifest+json"):
            ctype += "; charset=utf-8"
        try:
            with open(full, "rb") as f:
                body = f.read()
        except OSError:
            return self._send(404, b"Not found", "text/plain; charset=utf-8")
        cache = "no-cache"
        if low.endswith((".woff2", ".png", ".svg", ".ico")):
            cache = "public, max-age=86400"
        self._send(200, body, ctype, cache=cache)

    def _json_body(self, limit=3 * 1024 * 1024):
        try:
            n = int(self.headers.get("Content-Length", 0) or 0)
        except (TypeError, ValueError):
            n = 0
        if n < 0 or n > limit:
            return None
        try:
            raw = self.rfile.read(n) if n else b"{}"
            return json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError):
            return None

    # ---------- GET / HEAD
    def do_GET(self):
        parts = urllib.parse.urlsplit(self.path)
        path = parts.path
        if path in ("/", "/index.html"):
            return self._file("index.html")
        if path == "/favicon.ico":
            if os.path.isfile(os.path.join(WEB_DIR, "assets", "favicon.svg")):
                return self._file("assets/favicon.svg")
            return self._send(204, b"", "image/x-icon")
        if path == "/api/init":
            places = load_places()
            meta = places["meta"]
            counts = {}
            for it in places["items"]:
                counts[it["city"]] = counts.get(it["city"], 0) + 1
            return self._send(200, {
                "app": APP_ID, "version": VERSION,
                "meta": meta, "counts": counts,
            })
        if path == "/api/state":
            if STATE_DISABLED:
                return self._send(404, {"ok": False, "error": "state disabled"})
            return self._send(200, load_state())
        if path.startswith("/api/"):
            return self._send(404, {"ok": False, "error": "not found"})
        return self._file(path.lstrip("/"))

    def do_HEAD(self):
        return self.do_GET()

    # ---------- POST
    def do_POST(self):
        parts = urllib.parse.urlsplit(self.path)
        path = parts.path
        if path == "/api/state":
            if STATE_DISABLED:
                return self._send(404, {"ok": False, "error": "state disabled"})
            data = self._json_body()
            saved = save_state(data)
            if saved is None:
                return self._send(400, {"ok": False, "error": "bad state"})
            return self._send(200, {"ok": True, "updatedAt": saved["updatedAt"]})
        return self._send(404, {"ok": False, "error": "not found"})


# ------------------------------------------------------------------ запуск

EDGE_PATHS = (
    os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
                 r"Microsoft\Edge\Application\msedge.exe"),
    os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"),
                 r"Microsoft\Edge\Application\msedge.exe"),
    os.path.join(os.environ.get("LOCALAPPDATA", ""),
                 r"Microsoft\Edge\Application\msedge.exe"),
)
CHROME_PATHS = (
    os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"),
                 r"Google\Chrome\Application\chrome.exe"),
    os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
                 r"Google\Chrome\Application\chrome.exe"),
    os.path.join(os.environ.get("LOCALAPPDATA", ""),
                 r"Google\Chrome\Application\chrome.exe"),
)


def _first_existing(paths):
    for p in paths:
        if p and os.path.isfile(p):
            return p
    return ""


def open_page(url):
    want = (os.environ.get("MUSOR_BROWSER") or "edge").strip().lower()
    if want in ("none", "off", "no", "0"):
        return ""
    if want in ("default", "system", "any"):
        try:
            webbrowser.open(url)
            return "браузер по умолчанию"
        except Exception:
            return ""
    exe = _first_existing(CHROME_PATHS) if want == "chrome" else _first_existing(EDGE_PATHS)
    if not exe and want == "chrome":
        exe = _first_existing(EDGE_PATHS)
    if not exe:
        exe = _first_existing(EDGE_PATHS) or _first_existing(CHROME_PATHS)
    if exe:
        try:
            subprocess.Popen([exe, "--new-window", url], close_fds=True)
            return os.path.basename(exe)
        except OSError:
            pass
    try:
        webbrowser.open(url)
        return "браузер по умолчанию"
    except Exception:
        return ""


def _port_taken(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    excl = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
    if excl is not None:
        try:
            s.setsockopt(socket.SOL_SOCKET, excl, 1)
        except OSError:
            pass
    try:
        s.bind((HOST, port))
        return False
    except OSError:
        return True
    finally:
        s.close()


def _existing_instance(start_port, tries=4):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for port in range(start_port, start_port + tries):
        if not _port_taken(port):
            continue
        try:
            with opener.open(f"http://{HOST}:{port}/api/init", timeout=1.5) as r:
                data = json.loads(r.read().decode("utf-8"))
        except Exception:
            continue
        if isinstance(data, dict) and data.get("app") == APP_ID:
            return f"http://{HOST}:{port}"
    return ""


def _self_check(url):
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url + "/api/init", timeout=8) as r:
            data = json.loads(r.read().decode("utf-8"))
        if isinstance(data, dict) and data.get("app") == APP_ID:
            cnt = sum((data.get("counts") or {}).values())
            print(f"[musor] сервер отвечает: {url}  (точек в базе: {cnt})", flush=True)
    except Exception as e:
        print(f"[musor] самопроверка не прошла: {e}", flush=True)


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="TeleOsint Musor — локальный сервер")
    ap.add_argument("--port", type=int, default=PORT, help="начальный порт (по умолчанию 5088)")
    ap.add_argument("--no-browser", action="store_true", help="не открывать браузер")
    ap.add_argument("--allow-multiple", action="store_true", help="не искать уже запущенный экземпляр")
    ap.add_argument("--host", default="", help="адрес прослушивания (по умолчанию 127.0.0.1; для облака — 0.0.0.0)")
    ap.add_argument("--no-state", action="store_true", help="отключить серверное /api/state (состояние только в localStorage)")
    args = ap.parse_args(argv)

    global STATE_DISABLED
    host = args.host or os.environ.get("MUSOR_HOST") or HOST
    env_port = (os.environ.get("PORT") or "").strip()
    managed = env_port.isdigit()
    if managed:
        args.port = int(env_port)
        if not args.host and not os.environ.get("MUSOR_HOST"):
            host = "0.0.0.0"
    if args.no_state or (os.environ.get("MUSOR_NO_STATE") or "").strip().lower() in ("1", "true", "yes", "on"):
        STATE_DISABLED = True

    load_places(force=True)
    os.makedirs(DATA_DIR, exist_ok=True)

    if not managed and not args.allow_multiple:
        existing = _existing_instance(args.port)
        if existing:
            print(f"[musor] уже запущено: {existing}", flush=True)
            if not args.no_browser and os.environ.get("MUSOR_BROWSER", "").lower() not in ("none", "off", "no", "0"):
                open_page(existing)
            return 0

    if not os.path.isfile(PLACES_FILE):
        print("[musor] ВНИМАНИЕ: не найден web/data/places.json — запустите tools/build_data.py", flush=True)

    srv = None
    port = args.port
    if managed:
        try:
            srv = Server((host, port), Handler)
        except OSError as e:
            print(f"[musor] не удалось занять порт {host}:{port}: {e}", flush=True)
            return 1
    else:
        for candidate in range(args.port, args.port + 20):
            try:
                srv = Server((host, candidate), Handler)
                port = candidate
                break
            except OSError:
                continue
    if srv is None:
        print("[musor] не удалось занять свободный порт", flush=True)
        return 1

    local_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    url = f"http://{local_host}:{port}"
    print(f"[musor] TeleOsint Musor v{VERSION} → http://{host}:{port}", flush=True)
    threading.Thread(target=_self_check, args=(url,), daemon=True).start()
    if not args.no_browser:
        who = open_page(url)
        if who:
            print(f"[musor] открываю браузер: {who}", flush=True)
    try:
        srv.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        print("\n[musor] остановлено", flush=True)
    finally:
        srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
