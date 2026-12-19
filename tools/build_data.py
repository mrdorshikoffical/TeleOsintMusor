# -*- coding: utf-8 -*-
"""Сборка данных TeleOsint Musor v2 (расширенный каталог).

Скрипт разработчика: собирает web/data/places.json и web/data/places.js из:
  * curated_grodno_resolved.json — 98 отобранных вручную точек Гродно (OSINT-эвристики);
  * osm_fetch_full/*.json        — полный снимок OpenStreetMap по 6 городам:
        amenity=waste_disposal | recycling | waste_basket | waste_transfer_station,
        landuse=landfill (и любые объекты с тегом landfill);
  * osm_geo/*_apart.json         — жилые дома (building=apartments | dormitory)
        с адресными тегами: контейнерные площадки у подъездов;
  * osm_geo/*_streets.json       — справочник улиц (name / name:ru) для перевода
        белорусских названий в русские;
  * osm_geo/*_addr_nodes.json, *_addr_ways.json, *_apart.json — ближайшие адресные
        точки для объектов OSM без собственного addr:*;
  * osm_geo/*_bounds.json        — полигоны городов и административных районов
        (point-in-polygon: в каталог попадают только объекты в границах города,
        кроме крупных полигонов/станций в пределах 16 км от центра);
  * osm_geo/*_places.json        — названия микрорайонов/урочищ (крайний fallback адреса).

Локальный геокодер не требует сети и Nominatim: адрес любого объекта собирается
из его тегов либо из ближайшей адресной точки (до 170 м), либо из названия
ближайшего микрорайона/урочища.

Запуск:  python -X utf8 tools/build_data.py
Исходники OSM берутся из %TEMP%/opencode (папки можно переопределить
переменными MUSOR_OSM_DIR и MUSOR_OSM_GEO_DIR).
"""
import hashlib
import json
import math
import os
import re
import sys
import time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)
OUT_DIR = os.path.join(PROJECT, "web", "data")
TMP = os.path.join(os.environ.get("TEMP", os.environ.get("TMP", "/tmp")), "opencode")
OSM_DIR = os.environ.get("MUSOR_OSM_DIR") or os.path.join(TMP, "osm_fetch_full")
GEO_DIR = os.environ.get("MUSOR_OSM_GEO_DIR") or os.path.join(TMP, "osm_geo")
CURATED_FILE = os.path.join(HERE, "curated_grodno_resolved.json")

VERSION = "2.0.0"

CITY_NAMES = {
    "grodno": "Гродно", "minsk": "Минск", "brest": "Брест",
    "vitebsk": "Витебск", "gomel": "Гомель", "mogilev": "Могилёв",
}
CITY_GENITIVE = {
    "grodno": "Гродно", "minsk": "Минска", "brest": "Бреста",
    "vitebsk": "Витебска", "gomel": "Гомеля", "mogilev": "Могилёва",
}
CITY_META = {
    "grodno": {"center": [53.6785, 23.8295], "bbox": [53.60, 23.72, 53.75, 23.96], "accent": True},
    "minsk": {"center": [53.9023, 27.5619], "bbox": [53.81, 27.40, 53.99, 27.74]},
    "brest": {"center": [52.0976, 23.7341], "bbox": [52.04, 23.60, 52.16, 23.82]},
    "vitebsk": {"center": [55.1904, 30.2049], "bbox": [55.14, 30.12, 55.27, 30.34]},
    "gomel": {"center": [52.4345, 30.9754], "bbox": [52.37, 30.88, 52.51, 31.08]},
    "mogilev": {"center": [53.9006, 30.3319], "bbox": [53.85, 30.24, 53.96, 30.42]},
}
CITY_ORDER = ["grodno", "minsk", "brest", "vitebsk", "gomel", "mogilev"]

# Районы городов: (название, центр, «богатый» ли район для эвристик OSINT)
DISTRICTS = {
    "minsk": [
        ("Центральный район", [53.918, 27.525], True),
        ("Советский район", [53.935, 27.595], True),
        ("Первомайский район", [53.938, 27.665], False),
        ("Партизанский район", [53.890, 27.665], False),
        ("Заводской район", [53.860, 27.700], False),
        ("Ленинский район", [53.868, 27.588], False),
        ("Октябрьский район", [53.872, 27.520], False),
        ("Московский район", [53.865, 27.480], False),
        ("Фрунзенский район", [53.905, 27.470], False),
    ],
    "brest": [
        ("Ленинский район", [52.090, 23.700], True),
        ("Московский район", [52.110, 23.750], False),
    ],
    "vitebsk": [
        ("Октябрьский район", [55.190, 30.210], True),
        ("Первомайский район", [55.200, 30.180], False),
        ("Железнодорожный район", [55.180, 30.160], False),
    ],
    "gomel": [
        ("Центральный район", [52.435, 30.980], True),
        ("Советский район", [52.420, 30.990], False),
        ("Железнодорожный район", [52.460, 30.970], False),
        ("Новобелицкий район", [52.400, 31.030], False),
    ],
    "mogilev": [
        ("Ленинский район", [53.910, 30.340], True),
        ("Октябрьский район", [53.890, 30.340], False),
    ],
}

# Микрорайоны Гродно (центры — по OSM-нодам neighbourhood/suburb)
GRODNO_AREAS = [
    ("Центр", [53.6790, 23.8290]),
    ("Вишневец", [53.6440, 23.8560]),
    ("Принеманье", [53.6543, 23.8395]),
    ("Форты", [53.7036, 23.8070]),
    ("Девятовка", [53.7086, 23.8507]),
    ("Ольшанка", [53.6210, 23.8120]),
    ("Южный", [53.6240, 23.8420]),
    ("Зарица", [53.7270, 23.8500]),
    ("Фолюш", [53.6645, 23.7838]),
    ("Лососно", [53.6710, 23.7700]),
    ("Грандичи", [53.7230, 23.8750]),
    ("Погораны", [53.6350, 23.9000]),
    ("Аульс", [53.6700, 23.9450]),
    ("Барановичи", [53.6720, 23.7450]),
]
GRODNO_AREA_CENTERS = {n: c for n, c in GRODNO_AREAS}
GRODNO_AREA_ORDER = [n for n, _ in GRODNO_AREAS]
GRODNO_RICH_AREAS = {"Центр", "Вишневец", "Принеманье", "Форты", "Грандичи"}
GRODNO_ADMIN_FALLBACK = {
    "Центр": "Ленинский район", "Форты": "Ленинский район", "Девятовка": "Ленинский район",
    "Зарица": "Ленинский район", "Грандичи": "Ленинский район",
    "Вишневец": "Октябрьский район", "Принеманье": "Октябрьский район",
    "Ольшанка": "Октябрьский район", "Южный": "Октябрьский район",
    "Фолюш": "Октябрьский район", "Лососно": "Октябрьский район",
    "Погораны": "Октябрьский район", "Барановичи": "Октябрьский район",
    "Аульс": "Октябрьский район",
}
GRODNO_ADMINS = ["Ленинский район", "Октябрьский район"]

BIG_KINDS = ("landfill", "transfer")
BIG_RADIUS_KM = 16.0        # крупные полигоны/станции берём и за городским полигоном
WASTE_ADDR_RADIUS_M = 170.0  # ближайшая адресная точка для мусорных объектов
APART_ADDR_RADIUS_M = 120.0  # для домов без собственного адреса
PLACE_RADIUS_M = 2200.0      # название микрорайона/урочища как крайний fallback
CURATED_DEDUP_M = 35.0       # дедупликация курированных точек Гродно с OSM


def log(*a):
    print(*a, flush=True)


def load_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def as_elements(d):
    if isinstance(d, list):
        return d
    if isinstance(d, dict):
        return d.get("elements") or []
    return []


def dist_km(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, [a[0], a[1], b[0], b[1]])
    dlat, dlon = lat2 - lat1, lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(min(1.0, h)))


def dist_m(a, b):
    return dist_km(a, b) * 1000.0


def h32(s):
    return int(hashlib.md5(s.encode("utf-8")).hexdigest()[:8], 16) / 0xFFFFFFFF


# ------------------------------------------------------------------ геометрия
def _ring_edges(geometry, segs):
    # Члены отношения-мультиполигона — обычно разомкнутые куски общей границы:
    # замыкать каждый кусок «сам на себя» нельзя, иначе появляются хорды через весь город.
    n = len(geometry)
    if n < 2:
        return
    for i in range(n - 1):
        segs.append((geometry[i]["lat"], geometry[i]["lon"], geometry[i + 1]["lat"], geometry[i + 1]["lon"]))


def relation_segments(rel):
    segs = []
    for m in rel.get("members", []):
        g = m.get("geometry")
        if g and m.get("role") in ("outer", "inner"):
            _ring_edges(g, segs)
    return segs


def pip(segs, lat, lon):
    inside = False
    for y1, x1, y2, x2 in segs:
        if (y1 > lat) != (y2 > lat):
            xin = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
            if lon < xin:
                inside = not inside
    return inside


class Bounds:
    """Полигон города и полигоны административных районов из *_bounds.json."""

    def __init__(self, city):
        self.city = city
        self.city_segs = []
        self.districts = {}      # имя района -> сегменты
        self.bbox = None
        path = os.path.join(GEO_DIR, f"{city}_bounds.json")
        if not os.path.isfile(path):
            return
        for el in as_elements(load_json(path)):
            tags = el.get("tags") or {}
            segs = relation_segments(el)
            if not segs:
                continue
            if str(tags.get("admin_level")) == "9":
                name = tags.get("name:ru") or tags.get("name")
                if name:
                    self.districts[name] = segs
            else:
                self.city_segs = segs
                self.bbox = el.get("bounds")

    def inside_city(self, lat, lon):
        if not self.city_segs:
            return True
        return pip(self.city_segs, lat, lon)

    def district_of(self, lat, lon):
        for name, segs in self.districts.items():
            if pip(segs, lat, lon):
                return name
        return None


def nearest_district_meta(city, lat, lon):
    return min(DISTRICTS[city], key=lambda d: dist_km((lat, lon), d[1]))


def nearest_grodno_area(lat, lon):
    return min(GRODNO_AREAS, key=lambda a: dist_km((lat, lon), a[1]))[0]


# ------------------------------------------------------------------ улицы и адреса
PREFIX_MAP = (
    ("улица ", "ул. "), ("праспект ", "пр-т "), ("проспект ", "пр-т "),
    ("переулок ", "пер. "), ("завулак ", "пер. "),
    ("площадь ", "пл. "), ("плошча ", "пл. "),
    ("набережная ", "наб. "), ("набярэжная ", "наб. "),
    ("бульвар ", "бульвар "), ("вуліца ", "ул. "), ("шаша ", "шоссе "),
    ("праезд ", "проезд "), ("проезд ", "проезд "), ("тракт ", "тракт "),
    ("тупик ", "туп. "), ("тупік ", "туп. "),
)
SUFFIX_MAP = (
    (" улица", "ул. "), (" вуліца", "ул. "),
    (" праспект", "пр-т "), (" проспект", "пр-т "),
    (" переулок", "пер. "), (" завулак", "пер. "),
    (" площадь", "пл. "), (" плошча", "пл. "),
    (" набережная", "наб. "), (" набярэжная", "наб. "),
    (" бульвар", "бульвар "), (" шаша", "шоссе "),
    (" праезд", "проезд "), (" проезд", "проезд "), (" тракт", "тракт "),
    (" тупик", "туп. "), (" тупік", "туп. "),
)


def pretty_street(raw):
    """«вуліца Багуцкага» / «улица Богуцкого» -> «ул. Богуцкого»."""
    r = (raw or "").strip()
    if not r:
        return ""
    low = r.lower()
    for beg, pref in PREFIX_MAP:
        if low.startswith(beg):
            return pref + r[len(beg):].strip()
    for end, pref in SUFFIX_MAP:
        if low.endswith(end):
            return pref + r[:-len(end)].strip()
    if re.match(r"^[A-Za-zА-Яа-я]\d{1,4}$", r):
        return "трасса " + r.upper()
    return r


def clean_house(raw):
    hn = str(raw or "").strip()
    hn = re.sub(r"\s+", " ", hn)
    return hn[:24]


def clean_street(raw):
    r = str(raw or "").strip()
    if not r:
        return ""
    # бывает «вуліца X; завулак Y» — берём первую улицу
    first = re.split(r"[;]", r)[0].strip()
    first = re.sub(r"\s+", " ", first)
    return first[:80]


class Atlas:
    """Локальный геокодер для одного города."""

    def __init__(self, city):
        self.city = city
        self.streets = {}             # lower(сырое название) -> русское «ул. X»
        self.addr = []                # (lat, lon, "ул. X, 12")
        self.addr_grid = defaultdict(list)
        self.cell = 0.003             # ~220-330 м
        self.places = []              # (lat, lon, подпись)
        self._load_streets()
        self._load_addr_points()
        self._load_places()

    def _load_streets(self):
        path = os.path.join(GEO_DIR, f"{self.city}_streets.json")
        if not os.path.isfile(path):
            return
        for s in as_elements(load_json(path)):
            t = s.get("tags") or {}
            nm = (t.get("name") or "").strip()
            ru = (t.get("name:ru") or "").strip()
            if not nm and not ru:
                continue
            pr = pretty_street(ru or nm)
            if not pr:
                continue
            for k in (nm, ru, pr):
                if k:
                    self.streets.setdefault(k.lower(), pr)
            for alt in ("alt_name", "alt_name:ru", "old_name", "old_name:ru", "short_name", "short_name:ru"):
                v = t.get(alt)
                if v:
                    for part in re.split(r";", v):
                        part = part.strip()
                        if part:
                            self.streets.setdefault(part.lower(), pr)

    def translate_street(self, raw):
        s = clean_street(raw)
        if not s:
            return ""
        return self.streets.get(s.lower()) or pretty_street(s)

    def _add_addr(self, lat, lon, street_raw, house_raw):
        hn = clean_house(house_raw)
        if not hn:
            return
        if street_raw:
            st = self.translate_street(street_raw)
            if st:
                self.addr.append((lat, lon, f"{st}, {hn}"))
                return
        # без улицы (addr:place / только номер дома) — не используем как адресную точку
        return

    def _load_addr_points(self):
        for fn in (f"{self.city}_addr_nodes.json", f"{self.city}_addr_ways.json", f"{self.city}_apart.json"):
            path = os.path.join(GEO_DIR, fn)
            if not os.path.isfile(path):
                continue
            seen = set()
            for e in as_elements(load_json(path)):
                t = e.get("tags") or {}
                c = e.get("center") or e
                lat, lon = c.get("lat"), c.get("lon")
                if lat is None or lon is None:
                    continue
                lat, lon = float(lat), float(lon)
                st = t.get("addr:street")
                hn = t.get("addr:housenumber")
                if not st or not hn:
                    continue
                key = (round(lat, 5), round(lon, 5), str(hn), str(st))
                if key in seen:
                    continue
                seen.add(key)
                self._add_addr(lat, lon, st, hn)
        # индекс
        cell = self.cell
        for i, (lat, lon, _a) in enumerate(self.addr):
            self.addr_grid[(int(math.floor(lat / cell)), int(math.floor(lon / cell)))].append(i)

    def _load_places(self):
        path = os.path.join(GEO_DIR, f"{self.city}_places.json")
        if not os.path.isfile(path):
            return
        for e in as_elements(load_json(path)):
            t = e.get("tags") or {}
            lat, lon = e.get("lat"), e.get("lon")
            if lat is None or lon is None:
                continue
            kind = t.get("place") or ""
            nm = (t.get("name:ru") or t.get("name") or "").strip()
            if not nm:
                continue
            if kind == "city":
                continue          # сам город как адрес не нужен
            label = ("мкр. " + nm) if kind in ("neighbourhood", "quarter") else nm
            self.places.append((float(lat), float(lon), label, kind))

    def nearest_addr(self, lat, lon, max_m):
        """Ближайшая адресная точка в радиусе max_m метров -> (адрес, дистанция) | (None, None)."""
        cell = self.cell
        cx, cy = int(math.floor(lat / cell)), int(math.floor(lon / cell))
        reach = max(1, int(math.ceil(max_m / 200.0)))
        best_i, best_d2 = -1, max_m * max_m
        for gx in range(cx - reach, cx + reach + 1):
            for gy in range(cy - reach, cy + reach + 1):
                for i in self.addr_grid.get((gx, gy)) or ():
                    la, lo, _a = self.addr[i]
                    dlat = (la - lat) * 111320.0
                    dlon = (lo - lon) * 111320.0 * math.cos(math.radians(lat))
                    d2 = dlat * dlat + dlon * dlon
                    if d2 < best_d2:
                        best_d2, best_i = d2, i
        if best_i < 0:
            return None, None
        return self.addr[best_i][2], math.sqrt(best_d2)

    def nearest_place(self, lat, lon, max_m):
        best, best_d = None, max_m
        for la, lo, label, _kind in self.places:
            d = dist_m((lat, lon), (la, lo))
            if d < best_d:
                best_d, best = d, label
        return best


# ------------------------------------------------------------------ классификация OSM
def waste_kind(tags):
    t = tags or {}
    if t.get("landuse") == "landfill" or "landfill" in t:
        return "landfill"
    if t.get("amenity") == "waste_transfer_station":
        return "transfer"
    if t.get("amenity") == "recycling":
        return "recycling"
    if t.get("amenity") == "waste_basket":
        return "waste_basket"
    if t.get("amenity") == "waste_disposal":
        return "waste_disposal"
    return None


def osm_name(tags, limit=42):
    t = tags or {}
    for k in ("name:ru", "name"):
        v = (t.get(k) or "").strip()
        if v and len(v) <= limit:
            return v
    return ""


class Builder:
    def __init__(self):
        self.items = []
        self.kinds = Counter()
        self.addr_method = Counter()
        self.stats = {}

    # ---------- общие части карточки
    def _resolve_place(self, city, bounds, lat, lon, kind):
        """Возвращает (district, area, inside, where)."""
        inside = bounds.inside_city(lat, lon)
        if city == "grodno":
            area = nearest_grodno_area(lat, lon)
            admin = bounds.district_of(lat, lon)
            if admin is None or admin not in GRODNO_ADMINS:
                admin = GRODNO_ADMIN_FALLBACK.get(area, "Ленинский район")
            return admin, area, inside, area
        admin = bounds.district_of(lat, lon)
        if not admin:
            admin = nearest_district_meta(city, lat, lon)[0]
        return admin, "", inside, admin.replace(" район", "")

    def _is_rich(self, city, admin, area, inside):
        if not inside:
            return False
        if city == "grodno":
            return area in GRODNO_RICH_AREAS
        for n, _c, rich in DISTRICTS[city]:
            if n == admin:
                return rich
        return False

    def _address_for(self, atlas, tags, lat, lon, radius_m):
        """Адрес объекта: собственный addr:* -> ближайшая адресная точка -> микрорайон."""
        st = clean_street(tags.get("addr:street"))
        hn = clean_house(tags.get("addr:housenumber"))
        if st and hn:
            tr = atlas.translate_street(st)
            if tr:
                self.addr_method["own"] += 1
                return f"{tr}, {hn}"
        if hn and tags.get("addr:place"):
            pl = clean_street(tags.get("addr:place"))
            if pl:
                self.addr_method["own_place"] += 1
                return f"{pl}, {hn}"
        a, _d = atlas.nearest_addr(lat, lon, radius_m)
        if a:
            self.addr_method["nearest_addr"] += 1
            return a
        if st:
            tr = atlas.translate_street(st)
            if tr:
                self.addr_method["own_street"] += 1
                return f"{tr}, {hn}" if hn else tr
        p = atlas.nearest_place(lat, lon, PLACE_RADIUS_M)
        if p:
            self.addr_method["place"] += 1
            return p
        self.addr_method["coords"] += 1
        return f"{lat:.5f}, {lon:.5f}"

    # ---------- курированные точки Гродно
    def add_curated(self):
        curated = load_json(CURATED_FILE)
        out = []
        for cur in curated:
            it = {
                "id": cur["id"], "city": "grodno", "district": cur["district"], "area": cur["area"],
                "address": cur["address"], "lat": round(float(cur["lat"]), 6), "lon": round(float(cur["lon"]), 6),
                "cat": cur["cat"], "desc": cur["desc"], "score": int(cur["score"]), "src": "osint",
            }
            out.append(it)
        self.items += out
        self.kinds["curated"] += len(out)
        return out

    # ---------- OSM: мусорные объекты
    def add_waste(self, city):
        atlas = self.atlas
        bounds = self.bounds
        center = CITY_META[city]["center"]
        rich_names = {n for n, _c, r in DISTRICTS.get(city, []) if r}
        added = skipped_out = skipped_nocoord = 0
        els = load_json(os.path.join(OSM_DIR, city + ".json"))
        for e in as_elements(els):
            tags = e.get("tags") or {}
            k = waste_kind(tags)
            if not k:
                continue
            c = e.get("center") or e
            lat, lon = c.get("lat"), c.get("lon")
            if lat is None or lon is None:
                skipped_nocoord += 1
                continue
            lat, lon = round(float(lat), 6), round(float(lon), 6)
            inside = bounds.inside_city(lat, lon)
            is_big = k in BIG_KINDS
            if not inside:
                if not is_big or dist_km((lat, lon), center) > BIG_RADIUS_KM:
                    skipped_out += 1
                    continue
            admin, area, inside, where = self._resolve_place(city, bounds, lat, lon, k)
            osm = f"{e.get('type')}/{e.get('id')}"
            h = h32(osm + "|w")
            name = osm_name(tags)
            rich = self._is_rich(city, admin, area, inside)
            district_short = admin.replace(" район", "")
            if k == "landfill":
                cat, score = "huge", 96
                place_txt = where if inside else f"пригород {CITY_GENITIVE[city]}"
                nm = name.replace("«", "").replace("»", "").replace('"', "").strip()
                nm = re.sub(r"^полигон\s+тко\s+", "", nm, flags=re.I).strip()
                nm_txt = f" «{nm}»" if nm else ""
                desc = f"Огромная свалка · полигон ТКО{nm_txt} (OpenStreetMap) · {place_txt} · вывоз коммунальными службами"
            elif k == "transfer":
                cat, score = "huge", 92
                place_txt = where if inside else f"пригород {CITY_GENITIVE[city]}"
                nm_txt = f" «{name}»" if name else ""
                desc = f"Огромная мусорка · перегрузочная станция{nm_txt} (OpenStreetMap) · {place_txt} · большие объёмы отходов"
            elif k == "waste_disposal":
                if rich:
                    cat, score = "rich", 79 + round(h * 5)
                    variants = (
                        f"Богатый район · {where} · контейнерная площадка (OpenStreetMap) · судя по карте, редко вывозят",
                        f"Богатый район · {where} · дворовая площадка (OpenStreetMap) · вывозят редко, копится ценное вторсырьё",
                        f"Богатый район · {where} · стихийная свалка у домов (OpenStreetMap) · судя по карте, редко вывозят",
                    )
                else:
                    cat, score = "rare", 61 + round(h * 8)
                    variants = (
                        f"Редко вывозят · {where} · контейнерная площадка (OpenStreetMap) · вывоз нестабильный",
                        f"Средний район · {where} · площадка у частного сектора (OpenStreetMap) · вывоз нестабильный",
                        f"Редко вывозят · {where} · стихийная мусорка (OpenStreetMap) · копится месяцами",
                    )
                desc = variants[int(h * len(variants) * 0.9999) % len(variants)]
            elif k == "recycling":
                cat, score = "mixed", 52 + round(h * 6)
                nm_txt = f" «{name}»" if name else ""
                desc = f"Пункт приёма вторсырья{nm_txt} (OpenStreetMap) · {where} · металл, электроника, аккумуляторы"
            else:  # waste_basket
                cat, score = "mixed", 38 + round(h * 8)
                variants = (
                    f"Уличная урна (OpenStreetMap) · {where} · мелкий мусор и тара",
                    f"Урна у дороги (OpenStreetMap) · {where} · бутылки и упаковка",
                    f"Урна в оживлённом месте (OpenStreetMap) · {where} · банки, бутылки, упаковка",
                )
                desc = variants[int(h * len(variants) * 0.9999) % len(variants)]
            addr = self._address_for(atlas, tags, lat, lon, WASTE_ADDR_RADIUS_M)
            item = {
                "id": "osm-" + osm.replace("/", "-"),
                "osm": osm, "city": city, "district": admin, "area": area,
                "address": addr, "lat": lat, "lon": lon,
                "cat": cat, "desc": desc, "score": int(score), "src": "osm",
            }
            # дедупликация с курированными точками Гродно
            if city == "grodno" and any(dist_m((lat, lon), (c["lat"], c["lon"])) < CURATED_DEDUP_M for c in self.curated):
                continue
            self.items.append(item)
            added += 1
            self.kinds["w_" + k] += 1
        return added, skipped_out, skipped_nocoord

    # ---------- OSM: жилые дома (контейнерные площадки у подъездов)
    def add_apart(self, city):
        atlas = self.atlas
        bounds = self.bounds
        added = 0
        els = as_elements(load_json(os.path.join(GEO_DIR, f"{city}_apart.json")))
        for e in els:
            tags = e.get("tags") or {}
            c = e.get("center") or e
            lat, lon = c.get("lat"), c.get("lon")
            if lat is None or lon is None:
                continue
            lat, lon = round(float(lat), 6), round(float(lon), 6)
            if not bounds.inside_city(lat, lon):
                continue
            osm = f"{e.get('type')}/{e.get('id')}"
            t0 = time.time()
            if city == "grodno" and any(dist_m((lat, lon), (c2["lat"], c2["lon"])) < CURATED_DEDUP_M for c2 in self.curated):
                continue
            admin, area, inside, where = self._resolve_place(city, bounds, lat, lon, "apart")
            h = h32(osm + "|a")
            rich = self._is_rich(city, admin, area, inside)
            btype = tags.get("building")
            if btype == "dormitory":
                cat, score = "mixed", 50 + round(h * 7)
                desc = f"Общежитие · {where} · контейнерная площадка (OpenStreetMap) · много жильцов и мало контейнеров"
            elif rich:
                cat, score = "rich", 72 + round(h * 6)
                variants = (
                    f"Многоэтажка в богатом районе · {where} · контейнерная площадка у подъезда (OpenStreetMap) · жильцы выбрасывают всё подряд",
                    f"Многоэтажка в богатом районе · {where} · дворовая площадка (OpenStreetMap) · много ценного вторсырья",
                    f"Богатый район · {where} · площадка у многоэтажки (OpenStreetMap) · судя по карте, редко вывозят",
                )
                desc = variants[int(h * len(variants) * 0.9999) % len(variants)]
            else:
                cat, score = "mixed", 44 + round(h * 8)
                variants = (
                    f"Многоэтажка · {where} · контейнерная площадка у подъезда (OpenStreetMap) · обычный дворовый вывоз",
                    f"Двор многоэтажки · {where} · контейнерная площадка (OpenStreetMap) · вывоз по графику",
                    f"Многоэтажка · {where} · площадка у подъезда (OpenStreetMap) · копится упаковка и стекло",
                )
                desc = variants[int(h * len(variants) * 0.9999) % len(variants)]
            addr = self._address_for(atlas, tags, lat, lon, APART_ADDR_RADIUS_M)
            item = {
                "id": "osm-" + osm.replace("/", "-"),
                "osm": osm, "city": city, "district": admin, "area": area,
                "address": addr, "lat": lat, "lon": lon,
                "cat": cat, "desc": desc, "score": int(score), "src": "osm",
            }
            self.items.append(item)
            added += 1
            self.kinds["dorm" if btype == "dormitory" else "apart"] += 1
        return added


def main():
    t0 = time.time()
    os.makedirs(OUT_DIR, exist_ok=True)
    b = Builder()
    b.curated = b.add_curated()
    log(f"curated Grodno: {len(b.curated)}")

    for city in CITY_ORDER:
        tc = time.time()
        b.atlas = Atlas(city)
        b.bounds = Bounds(city)
        before = len(b.items)
        w_added, w_out, w_nc = b.add_waste(city)
        a_added = b.add_apart(city)
        by_city = [it for it in b.items[before:]]
        cats = Counter(it["cat"] for it in by_city)
        log(f"{city}: +{w_added} waste (skipped out {w_out}, nocoord {w_nc}) +{a_added} apart = {len(by_city)}; cats={dict(cats)}; "
            f"addr pts={len(b.atlas.addr)}, streets={len(b.atlas.streets)}; {time.time() - tc:.1f}s")

    items = b.items
    # ---------- meta
    areas_used = sorted(
        {it["area"] for it in items if it["city"] == "grodno" and it.get("area")},
        key=lambda n: GRODNO_AREA_ORDER.index(n) if n in GRODNO_AREA_ORDER else 99,
    )
    admins_used = [a for a in GRODNO_ADMINS if any(it["city"] == "grodno" and it["district"] == a for it in items)]
    cities_meta = []
    for cid in CITY_ORDER:
        cm = CITY_META[cid]
        entry = {
            "id": cid, "name": CITY_NAMES[cid], "accent": bool(cm.get("accent")),
            "center": cm["center"], "bbox": cm["bbox"],
        }
        if cid == "grodno":
            entry["admins"] = [{"name": a, "rich": False} for a in admins_used]
            entry["areas"] = [{"name": a, "center": GRODNO_AREA_CENTERS[a]} for a in areas_used]
        else:
            entry["admins"] = [{"name": n, "center": c, "rich": r} for n, c, r in DISTRICTS[cid]]
            entry["areas"] = []
        cities_meta.append(entry)

    # сортировка: по городу (как в CITY_ORDER), внутри — по score убыв., затем по адресу
    items.sort(key=lambda it: (CITY_ORDER.index(it["city"]), -it["score"], it["address"]))

    data = {
        "meta": {
            "app": "TeleOsintMusor", "version": VERSION, "updated": time.strftime("%Y-%m-%d"),
            "cities": cities_meta,
            "source": "OpenStreetMap (ODbL), снепшот 2026-12 + эвристики OSINT; адреса восстановлены локальным геокодером по OSM",
        },
        "items": items,
    }
    json_path = os.path.join(OUT_DIR, "places.json")
    js_path = os.path.join(OUT_DIR, "places.js")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    with open(js_path, "w", encoding="utf-8") as f:
        f.write("/* Сгенерировано tools/build_data.py — не редактируйте вручную. */\n")
        f.write("window.MUSOR_DATA = ")
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    # ---------- отчёт
    by_city = defaultdict(list)
    for it in items:
        by_city[it["city"]].append(it)
    log("\n===== REPORT =====")
    for cid in CITY_ORDER:
        its = by_city[cid]
        cats = Counter(it["cat"] for it in its)
        log(f"{cid}: {len(its)} items, cats={dict(cats)}")
    log("kinds:", dict(b.kinds))
    log("addr methods:", dict(b.addr_method))
    log("grodno areas:", {a: sum(1 for it in by_city['grodno'] if it.get('area') == a) for a in areas_used})
    log("grodno admins:", {a: sum(1 for it in by_city['grodno'] if it.get('district') == a) for a in admins_used})
    for cid in CITY_ORDER:
        adm = Counter(it["district"] for it in by_city[cid])
        log(f"  {cid} districts: {dict(adm)}")
    log("sizes: places.json=%.2f MB, places.js=%.2f MB" % (os.path.getsize(json_path) / 1e6, os.path.getsize(js_path) / 1e6))
    log("total:", len(items), "items; time %.1fs" % (time.time() - t0))
    log("sample grodno:")
    for it in by_city["grodno"][:6]:
        log("  ", it["address"], "|", it["district"], "|", it["area"], "|", it["desc"][:90])
    log("sample grodno apart/basket:")
    for it in [x for x in by_city["grodno"] if x["id"].startswith("osm-")][:8]:
        log("  ", it["address"], "|", it["district"], "|", it["area"], "|", it["cat"], it["score"], "|", it["desc"][:100])
    log("sample minsk:")
    for it in by_city["minsk"][:8]:
        log("  ", it["address"], "|", it["district"], "|", it["cat"], it["score"], "|", it["desc"][:100])
    log("samples without address digits:")
    n = 0
    for it in items:
        if not re.search(r"\d", it["address"]):
            log("  ", it["city"], "|", it["address"], "|", it["desc"][:80])
            n += 1
            if n >= 12:
                break


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    main()
