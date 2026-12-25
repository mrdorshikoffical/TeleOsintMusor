/* ==========================================================================
   TeleOsint Musor — логика приложения (v2.0)
   Чистый JS без сборщика. Поиск 100% локальный по window.MUSOR_DATA:
   запускается ТОЛЬКО по кнопке «Искать», результаты рендерятся батчами.
   ========================================================================== */
(function () {
  'use strict';

  // ======================= константы =======================
  const LS_STATE = 'musor.state.v1';
  const LS_GEO = 'musor.geo.v1';
  const PERIODS = ['today', 'month', 'year', 'all'];
  // Категории поиска: базовая сортировка + модификаторы в порядке панели.
  //   near — расстояние, az/za — адрес, exp — сначала дорогие (score).
  //   el / el-near — только пункты приёма вторсырья с электроникой (фильтр hasElectronics).
  // Ключи ниже задают порядок сравнения; последний рубеж — id (детерминированно).
  const SORT_KEYS = {
    near: ['near'],
    az: ['az'],
    za: ['za'],
    exp: ['exp'],
    'exp-near': ['exp', 'near'],
    el: ['exp', 'az'],
    'el-near': ['near'],
    'az-near': ['az', 'near'],
    'za-near': ['za', 'near'],
    'az-exp': ['az', 'exp'],
    'za-exp': ['za', 'exp'],
    'az-exp-near': ['az', 'exp', 'near'],
    'za-exp-near': ['za', 'exp', 'near']
  };
  const SORTS = Object.keys(SORT_KEYS);
  const SORT_LABELS = {
    near: 'Мусорки рядом',
    az: 'Мусорки от А до Я',
    za: 'Мусорки от Я до А',
    exp: 'Сначала дорогие',
    'exp-near': 'Сначала дорогие + рядом',
    el: 'Мусорки с электроникой',
    'el-near': 'Мусорки с электроникой + рядом',
    'az-near': 'От А до Я рядом',
    'za-near': 'От Я до А рядом',
    'az-exp': 'От А до Я дорогие',
    'za-exp': 'От Я до А дорогие',
    'az-exp-near': 'От А до Я дорогие + рядом',
    'za-exp-near': 'От Я до А дорогие + рядом'
  };
  const SORT_ELECTRONICS = { el: true, 'el-near': true };
  const needsNear = (sort) => (SORT_KEYS[sort] || SORT_KEYS.near).indexOf('near') !== -1;
  const VIEW_IDS = ['view-search', 'view-viewed', 'view-favorites', 'view-terrible'];
  const GRODNO_HIDDEN_ADMIN = 'Гродненский район';
  const DAY = 86400000;
  const BATCH = 48;                 // карточек за один батч рендера
  const GEO_TTL = 30 * 60 * 1000;   // кэш геолокации, мс
  const GEO_WAIT = 7000;            // максимум ждём геолокацию, мс
  const DEFAULT_CENTER = [53.6785, 23.8295]; // Гродно — на случай пустых метаданных
  const CITY_REGION = {
    grodno: 'Гродненская область',
    minsk: 'Столица Беларуси',
    brest: 'Брестская область',
    vitebsk: 'Витебская область',
    gomel: 'Гомельская область',
    mogilev: 'Могилёвская область'
  };

  // ---------- карта ----------
  const MAP_COLORS = ['#ff453a', '#ff9f0a', '#ffd60a', '#a3e635', '#30d158', '#63e6e2', '#64d2ff', '#0a84ff', '#5e5ce6', '#bf5af2', '#ff375f', '#ffffff'];
  const MAP_COLOR_NAMES = ['Красный', 'Оранжевый', 'Жёлтый', 'Лайм', 'Зелёный', 'Мята', 'Циан', 'Синий', 'Индиго', 'Фиолетовый', 'Розовый', 'Белый'];
  const MAP_LIGHT_COLORS = { '#ffd60a': 1, '#a3e635': 1, '#63e6e2': 1, '#64d2ff': 1, '#ffffff': 1 };
  const MAP_BASES = ['dark', 'light', 'satellite'];
  const MAP_MARKER_SHAPES = ['plus', 'heart', 'circle', 'star', 'bang'];
  // Что показывать на слое мусорок: только маленькие / урны и мусорные ящики / все / не отмечать.
  const MAP_TRASH_VIEWS = ['small', 'bins', 'all', 'none'];
  const MAP_TRASH_LABELS = {
    small: 'Показывать только маленькие мусорки',
    bins: 'Показывать урны и мусорные ящики',
    all: 'Показывать все мусорки',
    none: 'Не отмечать мусорки'
  };
  // Виды мусорок в каталоге (см. trashKindOf). Режим «только маленькие» — урны, ящики и стихийные кучки;
  // «урны и мусорные ящики» — без стихийных кучек; «все» — весь каталог; «не отмечать» — пусто.
  const MAP_TRASH_KINDS = {
    small: { bins: 1, boxes: 1, piles: 1 },
    bins: { bins: 1, boxes: 1 },
    all: null,
    none: {}
  };
  const MAP_MARKER_LIMIT = 300;
  const MAP_EDGE_LIMIT = 600;
  const MAP_NAME_MAX = 60;
  const MAP_LABEL_MAX = 80;
  const WALK_SPEED = 1.3056;        // м/с — примерно 4,7 км/ч
  const WALK_FACTOR = 1.25;         // кривизна пешеходного маршрута к прямой
  const NAV_NEAR_START = 30;        // м — считаем, что пользователь уже у стартовой метки
  const NAV_ARRIVE = 18;            // м — прибытие к точке маршрута
  const NAV_WAYPOINTS = 30;         // мусорок в «лучшем маршруте»
  const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/';
  // Бесплатные подложки без API-ключей: Esri (тёмная/светлая серая канва + подписи, спутник),
  // запасной вариант — OpenStreetMap (для тёмной темы перекрашивается CSS-фильтром), затем офлайн-сетка.
  const MAP_OSM_TILES = {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    opts: { maxZoom: 20, maxNativeZoom: 19 },
    attrib: '© OpenStreetMap'
  };
  const MAP_TILE_THEMES = {
    dark: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      opts: { maxZoom: 20, maxNativeZoom: 16 },
      ref: {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
        opts: { maxZoom: 20, maxNativeZoom: 16 }
      },
      attrib: '© Esri, HERE, Garmin, © OpenStreetMap',
      invertFallback: true
    },
    light: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      opts: { maxZoom: 20, maxNativeZoom: 16 },
      ref: {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
        opts: { maxZoom: 20, maxNativeZoom: 16 }
      },
      attrib: '© Esri, HERE, Garmin, © OpenStreetMap'
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      opts: { maxZoom: 20, maxNativeZoom: 18 },
      attrib: '© Esri, Maxar, Earthstar Geographics',
      fallback: {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        opts: { maxZoom: 20, maxNativeZoom: 19 },
        attrib: '© Esri, HERE, Garmin, © OpenStreetMap'
      }
    }
  };
  const MAP_LOCAL_FALLBACK = MAP_OSM_TILES;

  // ======================= иконки (inline SVG) =======================
  const HEART_PATH = 'M12 20.4c-.3 0-.6-.1-.9-.3C8.4 18.1 3 14 3 9.2 3 6.3 5.2 4.1 8 4.1c1.6 0 3.1.8 4 2.1.9-1.3 2.4-2.1 4-2.1 2.8 0 5 2.2 5 5.1 0 4.8-5.4 8.9-8.1 10.9-.3.2-.6.3-.9.3Z';
  const EYE_PATH = 'M2.3 12C4.6 8 8 5.4 12 5.4S19.4 8 21.7 12C19.4 16 16 18.6 12 18.6S4.6 16 2.3 12Z';
  const TRASH_LINE = '<path d="M4.2 7h15.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M9.4 7V5.1c0-.8.6-1.4 1.4-1.4h2.4c.8 0 1.4.6 1.4 1.4V7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.2 7l.7 11.3c.07 1.15.98 1.95 2.1 1.95h6c1.12 0 2.03-.8 2.1-1.95L17.8 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.1 10.9v5.3M13.9 10.9v5.3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  const TRASH_FILL = '<path fill-rule="evenodd" clip-rule="evenodd" d="M9.6 2.8h4.8c1.1 0 2 .9 2 2V6.6h3.1c.6 0 1 .4 1 1s-.4 1-1 1H20l-.7 10.3c-.1 1.5-1.3 2.6-2.8 2.6H7.5c-1.5 0-2.7-1.1-2.8-2.6L4 8.6h-.5c-.6 0-1-.4-1-1s.4-1 1-1h3.1V4.8c0-1.1.9-2 2-2Zm.3 3.8h4.2V4.9c0-.2-.1-.3-.3-.3H10.2c-.2 0-.3.1-.3.3v1.7ZM9.7 10.9c-.5 0-.9.4-.9.9v4.9c0 .5.4.9.9.9s.9-.4.9-.9v-4.9c0-.5-.4-.9-.9-.9Zm4.6 0c-.5 0-.9.4-.9.9v4.9c0 .5.4.9.9.9s.9-.4.9-.9v-4.9c0-.5-.4-.9-.9-.9Z" fill="currentColor"/>';
  const IC = {
    heartLine: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="' + HEART_PATH + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    heartFill: '<svg class="fill" viewBox="0 0 24 24" aria-hidden="true"><path d="' + HEART_PATH + '" fill="currentColor"/></svg>',
    eyeLine: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true"><path d="' + EYE_PATH + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    eyeFill: '<svg class="fill" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M2.3 12C4.6 8 8 5.4 12 5.4S19.4 8 21.7 12C19.4 16 16 18.6 12 18.6S4.6 16 2.3 12ZM12 8.7a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6Z" fill="currentColor"/></svg>',
    trashLine: '<svg class="line" viewBox="0 0 24 24" aria-hidden="true">' + TRASH_LINE + '</svg>',
    trashFill: '<svg class="fill" viewBox="0 0 24 24" aria-hidden="true">' + TRASH_FILL + '</svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.6l4.6 4.6L19 6.8" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    checks: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.8 12.8l4 4 7.4-9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.2 16.8l2.4 2.4 8.6-10.4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    emptySearch: '<svg viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15.8 15.8 20.6 20.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    emptyHeart: '<svg viewBox="0 0 24 24"><path d="' + HEART_PATH + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    emptyEye: '<svg viewBox="0 0 24 24"><path d="' + EYE_PATH + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
    emptyTrash: '<svg viewBox="0 0 24 24"><path d="M4.2 7h15.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M9.4 7V5.1c0-.8.6-1.4 1.4-1.4h2.4c.8 0 1.4.6 1.4 1.4V7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.2 7l.7 11.3c.07 1.15.98 1.95 2.1 1.95h6c1.12 0 2.03-.8 2.1-1.95L17.8 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.1 10.9v5.3M13.9 10.9v5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
  };

  // ======================= мелкие утилиты =======================
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

  function plural(n, one, few, many) {
    const m = Math.abs(n) % 100, m1 = m % 10;
    if (m > 10 && m < 20) return many;
    if (m1 > 1 && m1 < 5) return few;
    if (m1 === 1) return one;
    return many;
  }
  const placesWord = (n) => plural(n, 'место', 'места', 'мест');
  const pointsWord = (n) => plural(n, 'точка', 'точки', 'точек');
  const shortAdmin = (name) => String(name || '').replace(/\s+район$/i, '');

  function readLS(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) { return fallback; }
  }
  function writeLS(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* переполнение/приватный режим */ }
  }
  function cssEsc(s) {
    if (window.CSS && typeof CSS.escape === 'function') return CSS.escape(s);
    return String(s).replace(/["\\]/g, '\\$&');
  }
  function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  // Естественная сортировка адресов: «7» раньше «10», «А» раньше «Б».
  const addressCollator = (function () {
    try {
      return new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
    } catch (_) {
      return { compare: (a, b) => String(a).localeCompare(String(b), 'ru') };
    }
  })();
  function distKm(lat1, lon1, lat2, lon2) {
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const s1 = Math.sin(dLat / 2), s2 = Math.sin(dLon / 2);
    const a = s1 * s1 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * s2 * s2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  // ======================= состояние =======================
  function defaultPrefs() {
    return { favFirst: true, hideTerrible: false, onlyCity: false, lite: false, city: 'grodno', admins: [], areas: [], periods: ['all'], sort: 'near' };
  }
  function defaultMapPrefs() {
    return {
      markerColor: '#ff453a', edgeColor: '#ffffff', labelColor: '#ffffff', userColor: '#0a84ff',
      elColor: '#64d2ff', paperColor: '#a3e635', base: 'dark',
      markerShape: 'plus', markerGlow: 50, userGlow: 60, edgeGlow: 40, labelGlow: 40,
      elOn: false, elGlow: 60, paperOn: false, paperGlow: 60, autoSave: true,
      showTime: true, showHeading: true, trashView: 'all'
    };
  }
  function freshState() {
    return { favorites: [], terrible: [], interacted: [], viewed: {}, prefs: defaultPrefs(), maps: [], plans: [], mapPrefs: defaultMapPrefs(), updatedAt: 0 };
  }
  function cleanText(v, max) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function cleanTs(v, fallback) {
    const n = Number(v);
    return isFinite(n) && n > 0 ? Math.min(n, 4102444800000) : (fallback || 0);
  }
  function normalizeMapPrefs(raw) {
    const out = defaultMapPrefs();
    if (!raw || typeof raw !== 'object') return out;
    ['markerColor', 'edgeColor', 'labelColor', 'userColor', 'elColor', 'paperColor'].forEach((k) => {
      const v = typeof raw[k] === 'string' ? raw[k].toLowerCase() : '';
      if (MAP_COLORS.indexOf(v) !== -1) out[k] = v;
    });
    if (MAP_BASES.indexOf(raw.base) !== -1) out.base = raw.base;
    if (MAP_MARKER_SHAPES.indexOf(raw.markerShape) !== -1) out.markerShape = raw.markerShape;
    ['markerGlow', 'userGlow', 'edgeGlow', 'labelGlow', 'elGlow', 'paperGlow'].forEach((k) => {
      const v = raw[k];
      if (typeof v === 'number' && isFinite(v)) out[k] = Math.max(0, Math.min(100, Math.round(v)));
    });
    out.showTime = raw.showTime !== false;
    out.showHeading = raw.showHeading !== false;
    out.elOn = !!raw.elOn;
    out.paperOn = !!raw.paperOn;
    out.autoSave = raw.autoSave !== false;
    if (MAP_TRASH_VIEWS.indexOf(raw.trashView) !== -1) out.trashView = raw.trashView;
    return out;
  }
  function normalizeMaps(raw) {
    const out = [];
    if (!Array.isArray(raw)) return out;
    const seen = new Set();
    for (const r of raw.slice(0, 600)) {
      if (out.length >= 200) break;
      if (!r || typeof r !== 'object') continue;
      const id = cleanText(r.id, 48);
      if (!id || seen.has(id)) continue;
      const markerIds = new Set(), markers = [];
      if (Array.isArray(r.markers)) {
        for (const m of r.markers.slice(0, 400)) {
          if (!m || typeof m !== 'object') continue;
          const pid = cleanText(m.id, 48);
          if (!pid || markerIds.has(pid)) continue;
          if (typeof m.lat !== 'number' || typeof m.lng !== 'number') continue;
          const lat = m.lat, lng = m.lng;
          if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
          markerIds.add(pid);
          markers.push({ id: pid, lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7 });
        }
      }
      const edgeIds = new Set(), pairs = new Set(), edges = [];
      if (Array.isArray(r.edges)) {
        for (const e of r.edges.slice(0, 800)) {
          if (!e || typeof e !== 'object') continue;
          const eid = cleanText(e.id, 48), a = e.a, b = e.b;
          if (!eid || edgeIds.has(eid) || typeof a !== 'string' || typeof b !== 'string' || a === b) continue;
          if (!markerIds.has(a) || !markerIds.has(b)) continue;
          const pair = a < b ? a + '|' + b : b + '|' + a;
          if (pairs.has(pair)) continue;
          edgeIds.add(eid); pairs.add(pair);
          edges.push({ id: eid, a: a, b: b });
        }
      }
      const labels = {};
      if (r.labels && typeof r.labels === 'object' && !Array.isArray(r.labels)) {
        Object.keys(r.labels).slice(0, 1200).forEach((k) => {
          const v = r.labels[k];
          if (typeof v !== 'string') return;
          const text = cleanText(v, MAP_LABEL_MAX);
          if (!text) return;
          if (k.slice(0, 2) === 'm:' && markerIds.has(k.slice(2))) labels[k] = text;
          else if (k.slice(0, 2) === 'e:' && edgeIds.has(k.slice(2))) labels[k] = text;
        });
      }
      let name = typeof r.name === 'string' ? cleanText(r.name, MAP_NAME_MAX) : '';
      if (!name) name = 'карта';
      const created = cleanTs(r.createdAt, 0);
      const updated = cleanTs(r.updatedAt, created) || created;
      seen.add(id);
      out.push({ id: id, name: name, createdAt: created, updatedAt: updated, markers: markers, edges: edges, labels: labels });
    }
    return out;
  }
  function validPlanDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
    if (y < 2000 || y > 2200) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }
  function validPlanTime(s) {
    if (typeof s !== 'string' || !/^\d{2}:\d{2}$/.test(s)) return false;
    return +s.slice(0, 2) < 24 && +s.slice(3, 5) < 60;
  }
  function normalizePlans(raw, mapIds) {
    const byMap = new Map(), order = [], usedIds = new Set();
    if (!Array.isArray(raw)) return [];
    for (const r of raw.slice(0, 1200)) {
      if (byMap.size >= 400) break;
      if (!r || typeof r !== 'object') continue;
      const mapId = typeof r.mapId === 'string' ? r.mapId : '';
      if (!mapIds.has(mapId) || !validPlanDate(r.date)) continue;
      const created = cleanTs(r.createdAt, 0);
      const prev = byMap.get(mapId);
      if (prev && created < prev.createdAt) continue;
      let pid = typeof r.id === 'string' ? cleanText(r.id, 48) : '';
      if (!pid) pid = 'pl-' + mapId;
      if (prev) usedIds.delete(prev.id);
      if (usedIds.has(pid)) {
        pid = ('pl-' + mapId).slice(0, 48);
        let n = 2;
        while (usedIds.has(pid)) { pid = ('pl-' + mapId + '-' + n).slice(0, 48); n++; }
      }
      if (!prev) order.push(mapId);
      usedIds.add(pid);
      byMap.set(mapId, { id: pid, mapId: mapId, date: r.date, time: validPlanTime(r.time) ? r.time : '', createdAt: created });
    }
    return order.map((m) => byMap.get(m)).filter(Boolean);
  }
  function normalizeState(raw) {
    const out = freshState();
    if (!raw || typeof raw !== 'object') return out;
    const arr = (v) => {
      const seen = new Set(), a = [];
      if (Array.isArray(v)) for (const x of v) {
        if (typeof x === 'string' && x && !seen.has(x)) { seen.add(x); a.push(x); }
      }
      return a;
    };
    out.favorites = arr(raw.favorites);
    out.terrible = arr(raw.terrible);
    out.interacted = arr(raw.interacted);
    if (raw.viewed && typeof raw.viewed === 'object' && !Array.isArray(raw.viewed)) {
      for (const id of Object.keys(raw.viewed)) {
        const ts = raw.viewed[id];
        if (id && typeof ts === 'number' && isFinite(ts) && ts > 0) out.viewed[id] = ts;
      }
    }
    const p = raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {};
    const periods = Array.isArray(p.periods) ? p.periods : ['all'];
    out.prefs = {
      favFirst: p.favFirst !== false,
      hideTerrible: !!p.hideTerrible,
      onlyCity: !!p.onlyCity,
      lite: !!p.lite,
      city: typeof p.city === 'string' && p.city ? p.city : 'grodno',
      admins: arr(p.admins),
      areas: arr(p.areas),
      periods: PERIODS.filter((x) => periods.indexOf(x) !== -1),
      sort: SORTS.indexOf(p.sort) !== -1 ? p.sort : 'near'
    };
    out.maps = normalizeMaps(raw.maps);
    out.plans = normalizePlans(raw.plans, new Set(out.maps.map((m) => m.id)));
    out.mapPrefs = normalizeMapPrefs(raw.mapPrefs);
    out.updatedAt = typeof raw.updatedAt === 'number' && isFinite(raw.updatedAt) ? raw.updatedAt : 0;
    return out;
  }

  // ======================= среда выполнения =======================
  let meta = { cities: [] };
  let cityMap = new Map();
  let counts = {};
  let baseItems = [];
  let catalog = new Map();
  let state = freshState();
  let activeView = 0;
  let viewScroll = [0, 0, 0, 0];
  let wired = false;
  let els = {};
  let saveTimer = 0;
  let toastTimer = 0;
  let serverMode = false;           // true только если сервер ответил на GET api/state

  // Геолокация для категории «Мусорки рядом»
  const geo = { status: 'idle', lat: null, lon: null, ts: 0 };

  // Текущий поиск (результаты живут только в DOM + очередь)
  const search = {
    active: false, key: '', queue: [], cursor: 0, shown: new Set(), removed: new Set(),
    sort: 'near', favFirst: true, hideTerrible: false, dist: new Map(), favIndex: new Map(),
    fallback: false, observer: null
  };

  function getItem(id) { return catalog.get(id) || null; }
  function cityById(id) { return cityMap.get(id) || null; }
  function allowedAdmins(city) {
    if (!city || !Array.isArray(city.admins)) return [];
    return city.admins.filter((a) => !(city.id === 'grodno' && a.name === GRODNO_HIDDEN_ADMIN));
  }
  function allowedAreas(city) {
    return city && Array.isArray(city.areas) ? city.areas : [];
  }
  function sanitizePrefs() {
    if (!cityMap.size) return;
    const p = state.prefs;
    if (!cityMap.has(p.city)) {
      p.city = cityMap.has('grodno') ? 'grodno' : cityMap.keys().next().value;
      p.admins = []; p.areas = [];
    }
    const c = cityById(p.city);
    const okAdmins = new Set(allowedAdmins(c).map((a) => a.name));
    const okAreas = new Set(allowedAreas(c).map((a) => a.name));
    p.admins = (p.admins || []).filter((n) => okAdmins.has(n));
    p.areas = (p.areas || []).filter((n) => okAreas.has(n));
    p.periods = PERIODS.filter((x) => (p.periods || []).indexOf(x) !== -1);
    if (SORTS.indexOf(p.sort) === -1) p.sort = 'near';
    p.favFirst = p.favFirst !== false;
    p.hideTerrible = !!p.hideTerrible;
    p.onlyCity = !!p.onlyCity;
    p.lite = !!p.lite;
    state.mapPrefs = normalizeMapPrefs(state.mapPrefs);
    state.plans = normalizePlans(state.plans, new Set((state.maps || []).map((m) => m.id)));
  }

  // ======================= сохранение состояния =======================
  function postState() {
    saveTimer = 0;
    if (!serverMode) return;
    try {
      fetch('api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
        keepalive: true
      }).then((r) => { if (!r.ok) serverMode = false; }).catch(() => { serverMode = false; });
    } catch (_) { /* offline */ }
  }
  function saveState(immediate) {
    state.updatedAt = Date.now();
    writeLS(LS_STATE, state);
    if (!serverMode) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (immediate) postState();
    else saveTimer = setTimeout(postState, 220);
  }

  // ======================= DOM-ссылки =======================
  function cacheEls() {
    const ids = ['search-grid', 'search-empty', 'load-more', 'load-more-wrap', 'sr-live',
      'search-btn', 'search-btn-label', 'sort-btn', 'sort-value', 'sort-panel',
      'filters', 'city-btn', 'district-btn', 'city-value', 'district-value',
      'city-panel', 'district-panel', 'district-list', 'dist-reset', 'dist-done',
      'favorites-grid', 'favorites-empty', 'favorites-sub', 'viewed-grid', 'viewed-empty', 'viewed-sub', 'period-hint',
      'terrible-grid', 'terrible-empty', 'terrible-sub', 'sw-favfirst', 'sw-hideterrible', 'sw-onlycity', 'dock', 'toast',
      'map-open-btn', 'map-mode', 'map-stage', 'map-canvas', 'map-toolbar', 'map-time', 'map-time-text', 'map-attrib',
      'map-hint', 'map-hint-text', 'map-label-editor', 'map-label-input', 'map-page-saved', 'maps-sub', 'map-new-btn',
      'maps-list', 'maps-empty', 'map-generate-btn', 'map-page-plan', 'plan-upcoming', 'plan-maps', 'plan-empty',
      'map-page-settings', 'map-base-seg', 'map-trash-opts', 'sw-maptime', 'sw-mapheading', 'map-exit', 'map-bottom', 'map-row',
      'map-subbar', 'map-save', 'map-dock', 'map-shape-seg', 'sw-el', 'sw-paper', 'sw-mapautosave', 'plan-add-route'];
    ids.forEach((id) => { els[camel(id)] = document.getElementById(id); });
    els.views = VIEW_IDS.map((id) => document.getElementById(id));
    // только исходные кнопки панели: библиотека liquid-glass добавляет внутрь #dock свои клоны
    els.tabs = $$('#dock > .dock-item');
    els.periodInputs = $$('.period-panel input[data-period]');
    els.sortOptions = $$('.opt-sort', els.sortPanel);
    els.liteBtns = $$('.lite-btn');
    els.fullBtns = $$('.full-btn');
    els.modeSegs = $$('.mode-seg');
    // режим «Карта»
    els.mapTools = $$(':scope > .map-tool', els.mapToolbar);
    els.mapSubs = $$(':scope > .map-subitem', els.mapSubbar);
    els.mapDockItems = $$(':scope > .map-dock-item', els.mapDock);
    els.mapBaseBtns = $$(':scope > .seg-btn[data-base]', els.mapBaseSeg);
    els.mapShapeBtns = $$(':scope > .seg-btn[data-shape]', els.mapShapeSeg);
    els.mapTrashBtns = els.mapTrashOpts ? $$('.trash-opt[data-trash]', els.mapTrashOpts) : [];
    els.mapSwatchRows = $$('[data-color-pref]', els.mapPageSettings);
    els.glowInputs = $$('.glow-range', els.mapPageSettings);
    els.mapPages = [null, null, els.mapPageSaved, els.mapPagePlan, els.mapPageSettings];
  }

  // ======================= выбор города, района и категории =======================
  function countBase(cityId) {
    let n = 0;
    for (const it of baseItems) if (!cityId || it.city === cityId) n++;
    return n;
  }
  function countMap(cityId, field) {
    const m = new Map();
    for (const it of baseItems) {
      if (it.city !== cityId) continue;
      const v = it[field];
      if (!v) continue;
      m.set(v, (m.get(v) || 0) + 1);
    }
    return m;
  }

  function buildCityPanel() {
    const frag = document.createDocumentFragment();
    (meta.cities || []).forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt opt-city';
      btn.setAttribute('role', 'option');
      btn.dataset.city = c.id;
      btn.setAttribute('aria-selected', c.id === state.prefs.city ? 'true' : 'false');
      const main = document.createElement('span'); main.className = 'opt-main';
      const nm = document.createElement('span'); nm.className = 'opt-name'; nm.textContent = c.name;
      const sub = document.createElement('span'); sub.className = 'opt-sub';
      const n = typeof counts[c.id] === 'number' ? counts[c.id] : countBase(c.id);
      sub.textContent = (CITY_REGION[c.id] || 'Беларусь') + ' · ' + n + ' ' + pointsWord(n);
      main.append(nm, sub);
      const mark = document.createElement('span'); mark.className = 'opt-mark'; mark.setAttribute('aria-hidden', 'true'); mark.innerHTML = IC.check;
      btn.append(main, mark);
      frag.appendChild(btn);
    });
    els.cityPanel.replaceChildren(frag);
  }
  function syncCityPanelSelection() {
    $$('.opt-city', els.cityPanel).forEach((b) => {
      b.setAttribute('aria-selected', b.dataset.city === state.prefs.city ? 'true' : 'false');
    });
  }

  function buildDistrictPanel() {
    const city = cityById(state.prefs.city);
    const admins = allowedAdmins(city), areas = allowedAreas(city);
    const cntAdm = countMap(state.prefs.city, 'district'), cntArea = countMap(state.prefs.city, 'area');
    const frag = document.createDocumentFragment();
    const group = (label) => {
      const d = document.createElement('div'); d.className = 'opt-group-label'; d.textContent = label; frag.appendChild(d);
    };
    const option = (kind, name, count) => {
      const lab = document.createElement('label'); lab.className = 'opt opt-check';
      const inp = document.createElement('input');
      inp.type = 'checkbox'; inp.dataset.kind = kind; inp.value = name;
      inp.checked = (kind === 'admins' ? state.prefs.admins : state.prefs.areas).indexOf(name) !== -1;
      const box = document.createElement('span'); box.className = 'opt-box'; box.setAttribute('aria-hidden', 'true'); box.innerHTML = IC.check;
      const nm = document.createElement('span'); nm.className = 'opt-name'; nm.textContent = name;
      const cnt = document.createElement('span'); cnt.className = 'opt-count'; cnt.textContent = String(count);
      lab.append(inp, box, nm, cnt);
      frag.appendChild(lab);
    };
    group('Районы города');
    admins.forEach((a) => option('admins', a.name, cntAdm.get(a.name) || 0));
    if (areas.length) {
      group('Микрорайоны');
      areas.forEach((a) => option('areas', a.name, cntArea.get(a.name) || 0));
    }
    els.districtList.replaceChildren(frag);
  }

  function updateFilterLabels() {
    const city = cityById(state.prefs.city);
    els.cityValue.textContent = city ? city.name : 'Город';
    const names = state.prefs.admins.map(shortAdmin).concat(state.prefs.areas);
    let label = 'Все районы';
    if (names.length === 1) label = names[0];
    else if (names.length === 2) label = names[0] + ', ' + names[1];
    else if (names.length > 2) label = 'Выбрано: ' + names.length;
    els.districtValue.textContent = label;
    els.districtBtn.title = names.length ? names.join(', ') : '';
  }

  function updateSortLabel() {
    const label = SORT_LABELS[state.prefs.sort] || SORT_LABELS.near;
    els.sortValue.textContent = label;
    els.sortValue.classList.toggle('is-long', label.length > 13);
  }
  function syncSortPanelSelection() {
    els.sortOptions.forEach((b) => {
      b.setAttribute('aria-selected', b.dataset.sort === state.prefs.sort ? 'true' : 'false');
    });
  }
  function selectSort(sort) {
    if (SORTS.indexOf(sort) === -1) return;
    if (sort === state.prefs.sort) { closePanels(); return; }
    state.prefs.sort = sort;
    saveState();
    syncSortPanelSelection();
    updateSortLabel();
    closePanels();
    markSearchDirty();
  }

  // ---------- выпадающие панели ----------
  function panelOf(which) {
    return which === 'city' ? els.cityPanel : which === 'district' ? els.districtPanel : els.sortPanel;
  }
  function buttonOf(which) {
    return which === 'city' ? els.cityBtn : which === 'district' ? els.districtBtn : els.sortBtn;
  }
  function closePanels() {
    let changed = false;
    ['city', 'district', 'sort'].forEach((k) => {
      const p = panelOf(k), b = buttonOf(k);
      if (p && !p.hidden) { p.hidden = true; changed = true; }
      if (b) b.setAttribute('aria-expanded', 'false');
    });
    return changed;
  }
  function togglePanel(which) {
    const panel = panelOf(which);
    if (!panel) return;
    const willOpen = panel.hidden;
    ['city', 'district', 'sort'].forEach((k) => {
      const p = panelOf(k), b = buttonOf(k);
      if (p) p.hidden = !(willOpen && k === which);
      if (b) b.setAttribute('aria-expanded', willOpen && k === which ? 'true' : 'false');
    });
  }

  function selectCity(id) {
    if (!cityMap.has(id)) return;
    if (id === state.prefs.city) { closePanels(); return; }
    state.prefs.city = id;
    state.prefs.admins = [];
    state.prefs.areas = [];
    saveState();
    syncCityPanelSelection();
    updateFilterLabels();
    buildDistrictPanel();
    els.districtList.scrollTop = 0;
    closePanels();
    markSearchDirty();
  }
  function resetDistricts() {
    state.prefs.admins = [];
    state.prefs.areas = [];
    $$('input[data-kind]', els.districtList).forEach((i) => { i.checked = false; });
    saveState();
    updateFilterLabels();
    markSearchDirty();
  }
  function onDistrictChange(inp) {
    const kind = inp.dataset.kind === 'areas' ? 'areas' : 'admins';
    const val = inp.value;
    const city = cityById(state.prefs.city);
    const cur = state.prefs[kind].slice();
    const at = cur.indexOf(val);
    if (inp.checked && at < 0) cur.push(val);
    if (!inp.checked && at >= 0) cur.splice(at, 1);
    const order = (kind === 'admins' ? allowedAdmins(city) : allowedAreas(city)).map((x) => x.name);
    state.prefs[kind] = order.filter((n) => cur.indexOf(n) !== -1);
    saveState();
    updateFilterLabels();
    markSearchDirty();
  }

  // ======================= геолокация =======================
  function loadGeoCache() {
    const g = readLS(LS_GEO, null);
    if (!g || typeof g !== 'object') return;
    const lat = Number(g.lat), lon = Number(g.lon), ts = Number(g.ts) || 0;
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    if (Date.now() - ts > GEO_TTL) return; // устарело — спросим заново
    geo.status = 'ok'; geo.lat = lat; geo.lon = lon; geo.ts = ts;
  }
  function requestGeo() {
    if (geo.status === 'ok' || geo.status === 'pending') return;
    const nav = window.navigator;
    if (!nav || !nav.geolocation || typeof nav.geolocation.getCurrentPosition !== 'function') {
      geo.status = 'unavailable';
      return;
    }
    geo.status = 'pending';
    let settled = false;
    const finish = (ok, lat, lon) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) {
        geo.status = 'ok'; geo.lat = lat; geo.lon = lon; geo.ts = Date.now();
        writeLS(LS_GEO, { lat: lat, lon: lon, ts: geo.ts });
        onGeoReady();
      } else {
        geo.status = 'unavailable';
      }
    };
    const timer = setTimeout(() => finish(false), GEO_WAIT);
    try {
      nav.geolocation.getCurrentPosition(
        (pos) => {
          const c = pos && pos.coords;
          const lat = c ? Number(c.latitude) : NaN, lon = c ? Number(c.longitude) : NaN;
          if (isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) finish(true, lat, lon);
          else finish(false);
        },
        () => finish(false),
        { enableHighAccuracy: false, timeout: 6000, maximumAge: 600000 }
      );
    } catch (_) { finish(false); }
  }
  function searchOrigin() {
    if (geo.status === 'ok' && isFinite(geo.lat) && isFinite(geo.lon)) {
      return { lat: geo.lat, lon: geo.lon, fallback: false };
    }
    const c = cityById(state.prefs.city);
    const center = c && Array.isArray(c.center) && isFinite(c.center[0]) && isFinite(c.center[1]) ? c.center : DEFAULT_CENTER;
    return { lat: center[0], lon: center[1], fallback: true };
  }
  /** Геолокация пришла уже после поиска — тихо пересортировываем свежий список. */
  function onGeoReady() {
    if (!search.active || !needsNear(search.sort) || !search.fallback) return;
    if (search.shown.size > BATCH) return;              // пользователь уже листает — не дёргаем
    if ((window.scrollY || window.pageYOffset || 0) > 1200) return;
    rerankNear();
  }
  function rerankNear() {
    const o = searchOrigin();
    if (o.fallback) return;
    search.dist = new Map();
    const queue = search.queue.filter((it) => !search.removed.has(it.id));
    queue.forEach((it) => search.dist.set(it.id, distKm(o.lat, o.lon, it.lat, it.lon)));
    search.fallback = false;
    const favs = search.favFirst ? new Map(state.favorites.map((id, i) => [id, i])) : new Map();
    search.favIndex = favs;
    search.queue = queue.slice().sort(compareItems);
    search.cursor = 0; search.shown.clear(); search.removed.clear();
    if (els.searchGrid) {
      els.searchGrid.replaceChildren();
      renderBatch();
      els.srLive.textContent = 'Результатов: ' + search.queue.length;
    }
  }

  // ======================= мелкий UI =======================
  function hideToast() { els.toast.classList.remove('show'); }
  function toast(msg, opts) {
    opts = opts || {};
    clearTimeout(toastTimer);
    els.toast.replaceChildren();
    const span = document.createElement('span'); span.textContent = msg; els.toast.appendChild(span);
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'toast-act'; b.textContent = opts.actionLabel;
      b.addEventListener('click', () => { hideToast(); opts.onAction(); });
      els.toast.appendChild(b);
    }
    els.toast.classList.add('show');
    toastTimer = setTimeout(hideToast, opts.duration || (opts.actionLabel ? 4600 : 2100));
  }

  function fillEmpty(container, cfg) {
    container.replaceChildren();
    const icon = document.createElement('div'); icon.className = 'empty-icon'; icon.setAttribute('aria-hidden', 'true'); icon.innerHTML = cfg.icon;
    const h = document.createElement('h2'); h.className = 'empty-title'; h.textContent = cfg.title;
    const p = document.createElement('p'); p.className = 'empty-text'; p.textContent = cfg.text;
    container.append(icon, h, p);
    if (cfg.btn) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pill-btn'; b.dataset.emptyAct = cfg.act || ''; b.textContent = cfg.btn;
      container.appendChild(b);
    }
  }

  // ======================= карточки =======================
  function mapsHref(item) {
    const city = cityById(item.city);
    const addr = String(item.address || '').trim();
    const lat = Number(item.lat), lon = Number(item.lon);
    const hasCoords = isFinite(lat) && isFinite(lon) && lat !== 0 && lon !== 0;
    // Дом с номером ищем в Google Картах по адресу («Город, улица, дом»).
    // Для мест без номера дома (пустыри, трассы, полигон) точнее координаты точки.
    if (addr && (/\d/.test(addr) || !hasCoords)) {
      const q = (city ? city.name + ', ' : '') + addr;
      return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
    }
    if (hasCoords) {
      return 'https://www.google.com/maps/search/?api=1&query=' + lat + ',' + lon;
    }
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent((city ? city.name + ', ' : '') + addr);
  }

  function setPressed(btn, on) {
    if (!btn) return;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function applyCardState(card, id) {
    card.classList.toggle('checked', state.interacted.indexOf(id) !== -1);
    setPressed(card.querySelector('[data-act="fav"]'), state.favorites.indexOf(id) !== -1);
    setPressed(card.querySelector('[data-act="viewed"]'), Object.prototype.hasOwnProperty.call(state.viewed, id));
    setPressed(card.querySelector('[data-act="terrible"]'), state.terrible.indexOf(id) !== -1);
  }
  function syncCard(id) {
    $$('.card[data-id="' + cssEsc(id) + '"]').forEach((c) => applyCardState(c, id));
  }

  function makeCard(item) {
    const art = document.createElement('article');
    art.className = 'card';
    art.dataset.id = item.id;

    const chk = document.createElement('span');
    chk.className = 'card-checks'; chk.setAttribute('aria-hidden', 'true'); chk.innerHTML = IC.checks;

    const h = document.createElement('h3');
    h.className = 'card-title'; h.textContent = item.address || 'Без адреса'; h.title = item.address || '';

    const p = document.createElement('p');
    p.className = 'card-desc'; p.textContent = item.desc || ''; p.title = item.desc || '';

    const acts = document.createElement('div');
    acts.className = 'card-actions';

    const maps = document.createElement('a');
    maps.className = 'maps-btn';
    maps.href = mapsHref(item);
    maps.target = '_blank';
    maps.rel = 'noopener noreferrer';
    maps.textContent = 'Карты';
    maps.setAttribute('aria-label', 'Открыть в Google Картах: ' + (item.address || ''));

    const round = (act, cls, label, html) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'round-btn ' + cls;
      b.dataset.act = act;
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', label);
      b.title = label;
      b.innerHTML = html;
      return b;
    };
    acts.append(
      maps,
      round('fav', 'heart', 'В любимые', IC.heartLine + IC.heartFill),
      round('viewed', 'eye', 'Просмотрено', IC.eyeLine + IC.eyeFill),
      round('terrible', 'trash', 'В ужасные', IC.trashLine + IC.trashFill)
    );

    art.append(chk, h, p, acts);
    applyCardState(art, item.id);
    return art;
  }

  // ======================= поиск (локальный, по кнопке) =======================
  /** Точка вне городской черты: Гродненский район (область) или полигон «пригород ...» в описании. */
  function isOutsideCity(it) {
    if (!it) return false;
    if (it.city === 'grodno' && it.district === GRODNO_HIDDEN_ADMIN) return true;
    return it.cat === 'huge' && /пригород(?!н)/i.test(String(it.desc || ''));
  }
  /** Точка с электроникой: пункты приёма вторсырья, принимающие электронику и аккумуляторы. */
  function hasElectronics(it) {
    return !!it && /электроник/i.test(String(it.desc || ''));
  }
  function prefsKey() {
    const p = state.prefs;
    return [p.city, p.admins.join('|'), p.areas.join('|'), p.sort, p.favFirst ? '1' : '0', p.hideTerrible ? '1' : '0', p.onlyCity ? '1' : '0'].join('~');
  }
  function setSearchStale(on) {
    if (els.searchBtn) els.searchBtn.classList.toggle('is-stale', !!on);
  }
  /** Ненавязчивая пометка на кнопке «Искать»: настройки изменились, но поиск ещё не запущен. */
  function syncSearchStale() {
    setSearchStale(search.active && search.key !== prefsKey());
  }
  function markSearchDirty() {
    syncSearchStale();
  }

  function resultCount() {
    return Math.max(0, search.queue.length - search.removed.size);
  }
  function hasMore() {
    return search.active && search.cursor < search.queue.length;
  }
  function updateMore() {
    if (els.loadMoreWrap) els.loadMoreWrap.hidden = !hasMore();
  }

  /** Сравнение карточек текущего поиска: избранные (если favFirst) → ключи категории → id. */
  function compareItems(a, b) {
    const fi = search.favIndex;
    if (fi && fi.size) {
      const ai = fi.has(a.id) ? fi.get(a.id) : -1, bi = fi.has(b.id) ? fi.get(b.id) : -1;
      if (ai !== bi) {
        if (ai === -1) return 1;
        if (bi === -1) return -1;
        return ai - bi;
      }
    }
    const keys = SORT_KEYS[search.sort] || SORT_KEYS.near;
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      let c = 0;
      if (key === 'az') c = addressCollator.compare(String(a.address || ''), String(b.address || ''));
      else if (key === 'za') c = -addressCollator.compare(String(a.address || ''), String(b.address || ''));
      else if (key === 'exp') c = (b.score || 0) - (a.score || 0);
      else if (key === 'near') {
        const da = search.dist.get(a.id), db = search.dist.get(b.id);
        if (da !== undefined && db !== undefined) c = da - db;
      }
      if (c) return c;
    }
    const ai = String(a.id), bi = String(b.id);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  }

  function buildQueue() {
    const p = state.prefs;
    const admSet = new Set(p.admins), areaSet = new Set(p.areas);
    const match = (it) => {
      if (!it || it.city !== p.city) return false;
      if (p.city === 'grodno') {
        if (!admSet.size && !areaSet.size) return true;
        return admSet.has(it.district) || (!!it.area && areaSet.has(it.area));
      }
      return !admSet.size || admSet.has(it.district);
    };
    const hide = new Set(p.hideTerrible ? state.terrible : []);
    const favs = p.favFirst ? new Map(state.favorites.map((id, i) => [id, i])) : new Map();
    const favSet = favs;
    const onlyCity = !!p.onlyCity;
    const needEl = !!SORT_ELECTRONICS[p.sort];
    const matched = [];
    catalog.forEach((it) => {
      if (hide.has(it.id) || !match(it)) return;
      if (onlyCity && isOutsideCity(it)) return;
      if (needEl && !hasElectronics(it)) return;
      matched.push(it);
    });
    search.sort = p.sort;
    search.favFirst = p.favFirst;
    search.hideTerrible = p.hideTerrible;
    search.favIndex = favSet;
    search.dist = new Map();
    search.fallback = false;
    if (needsNear(p.sort)) {
      const o = searchOrigin();
      search.fallback = o.fallback;
      matched.forEach((it) => search.dist.set(it.id, distKm(o.lat, o.lon, it.lat, it.lon)));
    }
    const favItems = [], rest = [];
    matched.forEach((it) => {
      if (favSet.has(it.id)) favItems.push(it);
      else rest.push(it);
    });
    rest.sort(compareItems);
    favItems.sort((a, b) => favSet.get(a.id) - favSet.get(b.id));
    return favItems.concat(rest);
  }

  function showSearchEmpty() {
    const p = state.prefs;
    const hasFilters = p.admins.length > 0 || p.areas.length > 0;
    const cfg = hasFilters
      ? { icon: IC.emptySearch, title: 'В выбранных районах пусто',
          text: 'В базе нет подходящих точек. Сбросьте фильтр районов или выберите другой город и нажмите «Искать».',
          btn: 'Сбросить фильтры', act: 'reset-filters' }
      : { icon: IC.emptySearch, title: 'Здесь пока пусто',
          text: 'В базе нет точек для этого города. Выберите другой город и нажмите «Искать».',
          btn: 'Искать снова', act: 'search' };
    fillEmpty(els.searchEmpty, cfg);
    els.searchEmpty.hidden = false;
  }

  /** Добавляет в сетку следующий батч карточек из очереди (DocumentFragment, без setTimeout на элемент). */
  function renderBatch() {
    if (!search.active) return;
    const queue = search.queue, grid = els.searchGrid;
    const frag = document.createDocumentFragment();
    let added = 0;
    while (search.cursor < queue.length && added < BATCH) {
      const it = queue[search.cursor++];
      if (!it || search.shown.has(it.id) || search.removed.has(it.id)) continue;
      search.shown.add(it.id);
      frag.appendChild(makeCard(it));
      added++;
    }
    if (added) {
      grid.appendChild(frag);
      if (els.searchEmpty) els.searchEmpty.hidden = true;
    }
    updateMore();
  }

  function runSearch() {
    closePanels();
    // Геолокацию спрашиваем только когда она реально нужна — для категорий с «рядом».
    if (needsNear(state.prefs.sort) && geo.status !== 'ok' && geo.status !== 'pending') requestGeo();
    search.active = true;
    search.key = prefsKey();
    search.queue = catalog.size ? buildQueue() : [];
    search.cursor = 0;
    search.shown.clear();
    search.removed.clear();
    search.dist = search.dist || new Map();
    els.searchGrid.replaceChildren();
    els.searchEmpty.hidden = true;
    setSearchStale(false);
    if (!search.queue.length) {
      showSearchEmpty();
      els.srLive.textContent = 'Результатов: 0';
      updateMore();
      return;
    }
    renderBatch();
    els.srLive.textContent = 'Результатов: ' + search.queue.length;
  }

  /** Ставит карточку на её место в отсортированной сетке (избранные — в начало). */
  function placeSearchCard(item, node, noAnim) {
    const grid = els.searchGrid;
    let before = null;
    const cards = grid.children;
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      if (c === node) continue;
      const cid = c.dataset && c.dataset.id;
      if (!cid) continue;
      const other = getItem(cid);
      if (other && compareItems(item, other) < 0) { before = c; break; }
    }
    if (node) {
      if (noAnim) node.classList.add('no-anim');
      grid.insertBefore(node, before);
      if (noAnim) requestAnimationFrame(() => requestAnimationFrame(() => node.classList.remove('no-anim')));
    } else {
      grid.insertBefore(makeCard(item), before);
    }
  }

  function refreshFavIndex() {
    search.favIndex = search.favFirst ? new Map(state.favorites.map((id, i) => [id, i])) : new Map();
  }
  function removeCardFromSearch(id) {
    const node = els.searchGrid.querySelector('.card[data-id="' + cssEsc(id) + '"]');
    if (node) node.remove();
    search.shown.delete(id);
    search.removed.add(id);
    updateMore();
    els.srLive.textContent = 'Результатов: ' + resultCount();
  }
  /** Переключатель «Не показывать ужасные»: сразу прячет уже показанные ужасные карточки
      (и возвращает спрятанные при выключении), не запуская поиск заново. */
  function applyHideTerrible(on) {
    if (!search.active) return;
    search.hideTerrible = !!on;
    if (on) {
      const ter = new Set(state.terrible);
      search.queue.forEach((it) => {
        if (ter.has(it.id) && !search.removed.has(it.id)) removeCardFromSearch(it.id);
      });
    } else {
      const inQueue = new Set(search.queue.map((it) => it.id));
      state.terrible.forEach((id) => {
        if (search.removed.has(id) && inQueue.has(id)) {
          const it = getItem(id);
          if (it) addCardToSearch(it);
        }
      });
    }
  }
  function addCardToSearch(item) {
    if (!item || !search.active) return;
    search.removed.delete(item.id);
    if (!search.shown.has(item.id)) {
      placeSearchCard(item, null, false);
      search.shown.add(item.id);
    }
    updateMore();
  }

  // ======================= списки: любимые, просмотренные, ужасные =======================
  let syncingSwitches = false;

  function periodInput(period) {
    for (const inp of els.periodInputs) if (inp.dataset.period === period) return inp;
    return null;
  }
  function refreshGlassSwitch(inp) {
    if (!inp) return;
    const el = inp.closest('.switch');
    if (!el || !window.LiquidGlass || !LiquidGlass.glass || typeof LiquidGlass.glass.get !== 'function') return;
    try {
      const ctl = LiquidGlass.glass.get(el);
      if (ctl && typeof ctl.refresh === 'function') ctl.refresh();
    } catch (_) { /* библиотека ещё не готова */ }
  }
  function syncSwitchInputs() {
    syncingSwitches = true;
    try {
      els.swFavfirst.checked = !!state.prefs.favFirst;
      els.swHideterrible.checked = !!state.prefs.hideTerrible;
      els.swOnlycity.checked = !!state.prefs.onlyCity;
      const ps = state.prefs.periods;
      els.periodInputs.forEach((inp) => { inp.checked = ps.indexOf(inp.dataset.period) !== -1; });
    } finally { syncingSwitches = false; }
    refreshGlassSwitch(els.swFavfirst);
    refreshGlassSwitch(els.swHideterrible);
    refreshGlassSwitch(els.swOnlycity);
    els.periodInputs.forEach(refreshGlassSwitch);
  }

  function renderList(grid, emptyEl, subEl, ids, emptyCfg, subText) {
    grid.classList.add('is-still');
    grid.replaceChildren();
    subEl.textContent = subText;
    if (!ids.length) {
      fillEmpty(emptyEl, emptyCfg);
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;
    const frag = document.createDocumentFragment();
    ids.forEach((id) => {
      const it = getItem(id);
      if (it) frag.appendChild(makeCard(it));
    });
    grid.appendChild(frag);
  }

  function renderFavorites() {
    const ids = state.favorites.filter((id) => !!getItem(id));
    renderList(els.favoritesGrid, els.favoritesEmpty, els.favoritesSub, ids, {
      icon: IC.emptyHeart,
      title: 'Пока нет любимых мест',
      text: 'Нажимайте на сердечко в карточках — места, которые понравились, появятся здесь и будут показываться в начале поиска.',
      btn: 'Перейти к поиску', act: 'go-search'
    }, ids.length + ' ' + placesWord(ids.length));
  }

  function viewedEntries() {
    const list = [];
    Object.keys(state.viewed).forEach((id) => {
      const it = getItem(id);
      if (it) list.push({ id: id, ts: state.viewed[id] || 0 });
    });
    return list;
  }
  function viewedMatches(ts, now) {
    const ps = state.prefs.periods;
    if (!ps.length) return false;
    if (ps.indexOf('all') !== -1) return true;
    if (ps.indexOf('today') !== -1 && ts >= startOfToday()) return true;
    if (ps.indexOf('month') !== -1 && ts >= now - 30 * DAY) return true;
    if (ps.indexOf('year') !== -1 && ts >= now - 365 * DAY) return true;
    return false;
  }
  function renderViewed() {
    const now = Date.now();
    const total = viewedEntries();
    const ps = state.prefs.periods;
    const matched = total
      .filter((e) => viewedMatches(e.ts, now))
      .sort((a, b) => b.ts - a.ts)
      .map((e) => e.id);

    if (!ps.length) els.periodHint.textContent = 'Ни один период не выбран — включите переключатель, чтобы увидеть историю.';
    else if (total.length && matched.length < total.length) els.periodHint.textContent = 'Показано ' + matched.length + ' из ' + total.length + ' — выбранные периоды суммируются.';
    else els.periodHint.textContent = '';

    let cfg;
    if (!ps.length) {
      cfg = {
        icon: IC.emptyEye, title: 'Период не выбран',
        text: 'Включите хотя бы один период — например, «За всё время» — и здесь появится история просмотров.',
        btn: 'Включить «За всё время»', act: 'period-all'
      };
    } else if (!total.length) {
      cfg = {
        icon: IC.emptyEye, title: 'Пока ничего не просмотрено',
        text: 'Нажимайте на значок глаза в карточках — места, которые вы открыли, появятся здесь.',
        btn: 'Перейти к поиску', act: 'go-search'
      };
    } else {
      cfg = {
        icon: IC.emptyEye, title: 'За выбранный период пусто',
        text: 'Среди просмотренных нет мест за выбранные периоды. Включите «За всё время» или другие периоды.',
        btn: 'Включить «За всё время»', act: 'period-all'
      };
    }
    const sub = !ps.length ? 'Период не выбран' : (matched.length + ' ' + placesWord(matched.length));
    renderList(els.viewedGrid, els.viewedEmpty, els.viewedSub, matched, cfg, sub);
  }

  function renderTerrible() {
    const ids = state.terrible.filter((id) => !!getItem(id));
    renderList(els.terribleGrid, els.terribleEmpty, els.terribleSub, ids, {
      icon: IC.emptyTrash,
      title: 'Ужасных мест пока нет',
      text: 'Нажимайте на корзину в карточках — отмеченные места появятся здесь. Их можно скрыть из поиска переключателем выше.',
      btn: 'Перейти к поиску', act: 'go-search'
    }, ids.length + ' ' + placesWord(ids.length));
  }

  // ======================= переключение экранов =======================
  function syncDockAria(index) {
    els.tabs.forEach((t, i) => {
      const on = i === index;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    });
  }
  function showView(index) {
    index = Math.max(0, Math.min(3, index | 0));
    const prev = activeView;
    if (index === prev) { syncDockAria(index); return; }
    viewScroll[prev] = window.scrollY || window.pageYOffset || 0;
    activeView = index;
    els.views.forEach((v, i) => {
      if (i === index) v.removeAttribute('hidden'); else v.setAttribute('hidden', '');
    });
    syncDockAria(index);
    closePanels();
    hideToast();
    // Поиск сам не запускается: только по кнопке «Искать».
    if (index === 1) {
      syncSwitchInputs();
      renderViewed();
    } else if (index === 2) {
      syncSwitchInputs();
      renderFavorites();
    } else if (index === 3) {
      syncSwitchInputs();
      renderTerrible();
    }
    const y = viewScroll[index] || 0;
    requestAnimationFrame(() => { try { window.scrollTo(0, y); } catch (_) { /* ignore */ } });
  }
  function goToView(index) {
    const tab = els.tabs[index];
    if (tab) tab.click();
  }

  // ======================= действия с карточками =======================
  function removeFromList(arr, id) {
    const i = arr.indexOf(id);
    if (i === -1) return false;
    arr.splice(i, 1);
    return true;
  }
  function undoTerrible(id) {
    if (!removeFromList(state.terrible, id)) return;
    saveState();
    syncCard(id);
    if (activeView === 3) {
      renderTerrible();
      return;
    }
    if (search.active && search.removed.has(id)) {
      const item = getItem(id);
      if (item) addCardToSearch(item);
      toast('Возвращено в поиск');
    }
  }

  function handleAct(act, id) {
    const item = getItem(id);
    if (!item) return;
    if (state.interacted.indexOf(id) === -1) state.interacted.push(id);

    if (act === 'fav') {
      let on;
      if (removeFromList(state.favorites, id)) on = false;
      else { state.favorites.unshift(id); on = true; }
      saveState();
      syncCard(id);
      if (activeView === 2) renderFavorites();
      if (search.active) {
        refreshFavIndex();
        if (search.favFirst) {
          const node = els.searchGrid.querySelector('.card[data-id="' + cssEsc(id) + '"]');
          if (node) placeSearchCard(item, node, true);
        }
      }
      const msg = on ? 'Добавлено в любимые' : 'Убрано из любимых';
      toast(msg);
      els.srLive.textContent = msg;

    } else if (act === 'viewed') {
      const on = Object.prototype.hasOwnProperty.call(state.viewed, id);
      if (on) delete state.viewed[id]; else state.viewed[id] = Date.now();
      saveState();
      syncCard(id);
      if (activeView === 1) renderViewed();
      const msg = on ? 'Убрано из просмотренных' : 'Отмечено просмотренным';
      toast(msg);
      els.srLive.textContent = msg;

    } else if (act === 'terrible') {
      let on;
      if (removeFromList(state.terrible, id)) on = false;
      else { state.terrible.unshift(id); on = true; }
      saveState();
      syncCard(id);
      if (activeView === 3) {
        renderTerrible();
        toast(on ? 'Добавлено в ужасные' : 'Убрано из ужасных');
        return;
      }
      if (on && state.prefs.hideTerrible && search.active) {
        removeCardFromSearch(id);
        toast('Скрыто из поиска', { actionLabel: 'Вернуть', onAction: () => undoTerrible(id) });
      } else {
        toast(on ? 'Добавлено в ужасные' : 'Убрано из ужасных');
      }
    }
  }

  // ======================= РЕЖИМ «КАРТА» =======================
  // Всё состояние карты живёт в state.maps / state.plans / state.mapPrefs (localStorage + api/state).
  // Ниже — рантайм режима: Leaflet-карта, слои, инструменты, навигатор, страницы 2–4.
  const PLUS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.4v15.2M4.4 12h15.2" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="7" stroke-linecap="round"/><path class="pm-plus" d="M12 4.4v15.2M4.4 12h15.2" fill="none" stroke-width="3.8" stroke-linecap="round"/></svg>';
  // Символ метки: сердце, круг, звезда, восклицательный знак или классический плюс.
  const MARKER_SVGS = {
    plus: PLUS_SVG,
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="pm-fill" d="M12 20.2c-.3 0-.6-.1-.9-.3C8.4 18 3.3 14.1 3.3 9.4c0-2.7 2-4.9 4.6-4.9 1.6 0 3.1.8 4.1 2.1.9-1.3 2.4-2.1 4.1-2.1 2.6 0 4.6 2.2 4.6 4.9 0 4.7-5.1 8.6-7.8 10.5-.3.2-.6.3-.9.3Z"/></svg>',
    circle: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle class="pm-fill" cx="12" cy="12" r="7.6"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="pm-fill" d="M12 3.2l2.8 5.7 6.3.9-4.6 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.8l6.3-.9z"/></svg>',
    bang: '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="pm-stroke" d="M12 4.6v8.8" stroke-width="3.2" stroke-linecap="round"/><circle class="pm-fill" cx="12" cy="18.2" r="1.85"/></svg>'
  };
  function markerSvg() {
    const s = (state.mapPrefs && state.mapPrefs.markerShape) || 'plus';
    return MARKER_SVGS[s] || PLUS_SVG;
  }
  const MAP_IC = {
    pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4.3-1 10.9-10.9a2.15 2.15 0 0 0-3.05-3.05L5.3 15.95 4 20z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M14.4 6.8l3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.8" y="5.6" width="16.4" height="14.2" rx="3.4" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M4.4 10.2h15.2M8.4 3.6v3.8M15.6 3.6v3.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.4 7h15.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M9.4 7V5.2c0-.8.6-1.4 1.4-1.4h2.4c.8 0 1.4.6 1.4 1.4V7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6.4 7l.68 11.2c.07 1.15.98 1.95 2.1 1.95h5.64c1.12 0 2.03-.8 2.1-1.95L17.6 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.2 10.8v5.2M13.8 10.8v5.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    emptyMaps: '<svg viewBox="0 0 24 24"><path d="M3.6 6.4 9 4.4l6 2 5.4-2v13.2l-5.4 2-6-2-5.4 2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 4.4v13.2M15 6.4v13.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    emptyPlan: '<svg viewBox="0 0 24 24"><rect x="3.8" y="5.6" width="16.4" height="14.2" rx="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4.4 10.2h15.2M8.4 3.6v3.8M15.6 3.6v3.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
  };
  const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const MAP_TOOLS = ['marker', 'delete', 'connect', 'label', 'locate'];

  let mapOpen = false;
  let mapPage = 1;
  let mapTool = 'pan';
  let leafletMap = null;
  let mapEditor = { id: null, name: '', markers: [], edges: [], labels: {} };

  const mapRt = {
    tiles: null, refTiles: null, tileGen: 0, baseApplied: null, trashPts: null, trashViewKey: '', basePreviewKey: '', trashCanvas: null, trashCtx: null,
    layers: {}, markerObjs: new Map(), edgeObjs: new Map(), labelObjs: new Map(),
    userMarker: null, preview: null, connectFrom: null, drag: null, editor: null,
    ignoreView: false, ignoreTimer: 0, userMoved: false, fitted: false
  };
  const mapUser = { active: false, watchId: null, lat: null, lng: null, heading: 0, geoHeading: null, compass: null, real: false, fixThisOpen: false, errored: false, orientHandler: null, manual: false, lastLat: null, lastLng: null };
  const nav = { active: false, phase: 'idle', startId: null, walk: [], seg: 0, approach: null, token: 0, lastPan: 0 };

  function mapUid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function blankEditor() { return { id: null, name: '', markers: [], edges: [], labels: {} }; }
  function copyEditor(src) {
    return {
      id: src.id || null, name: src.name || '',
      markers: (src.markers || []).map((m) => ({ id: m.id, lat: m.lat, lng: m.lng })),
      edges: (src.edges || []).map((e) => ({ id: e.id, a: e.a, b: e.b })),
      labels: Object.assign({}, src.labels || {})
    };
  }
  function edMarker(id) { for (const m of mapEditor.markers) if (m.id === id) return m; return null; }
  function edEdge(id) { for (const e of mapEditor.edges) if (e.id === id) return e; return null; }
  function edHasEdge(a, b) { for (const e of mapEditor.edges) if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) return true; return false; }
  function distM(a, b) { return distKm(a.lat, a.lng, b.lat, b.lng) * 1000; }

  function mapTotalWalkSeconds() {
    let m = 0;
    for (const e of mapEditor.edges) {
      const a = edMarker(e.a), b = edMarker(e.b);
      if (a && b) m += distM(a, b) * WALK_FACTOR;
    }
    return m / WALK_SPEED;
  }
  function formatWalkTime(sec) {
    const total = Math.round(sec / 60);
    if (total < 1) return 'меньше минуты';
    if (total < 60) return total + ' ' + plural(total, 'минута', 'минуты', 'минут');
    const h = Math.floor(total / 60), m = total % 60;
    let s = h + ' ' + plural(h, 'час', 'часа', 'часов');
    if (m) s += ' ' + m + ' ' + plural(m, 'минута', 'минуты', 'минут');
    return s;
  }
  function formatDist(m) {
    if (!isFinite(m)) return '';
    if (m < 1000) return Math.max(0, Math.round(m)) + ' м';
    const km = m / 1000;
    return (km >= 100 ? Math.round(km) : km.toFixed(1).replace('.', ',')) + ' км';
  }
  function updateTimeChip() {
    if (!els.mapMode) return;
    const show = !!(state.mapPrefs && state.mapPrefs.showTime) && mapEditor.edges.length > 0 && mapPage === 1;
    els.mapMode.classList.toggle('has-time', show);
    if (!els.mapTime) return;
    if (!show) { els.mapTime.hidden = true; return; }
    const text = formatWalkTime(mapTotalWalkSeconds());
    els.mapTimeText.textContent = text;
    els.mapTime.title = 'Время полного маршрута пешком';
    els.mapTime.hidden = false;
  }
  function setHint(text) {
    if (!els.mapHint) return;
    if (!text) { els.mapHint.hidden = true; els.mapHintText.textContent = ''; return; }
    els.mapHintText.textContent = text;
    els.mapHint.hidden = false;
  }

  // ---------- стекло для элементов режима ----------
  function glassUsable() {
    const cl = document.documentElement.classList;
    return !!(window.LiquidGlass && LiquidGlass.glass && !cl.contains('lite') && !cl.contains('no-glass'));
  }
  function glassCtl(el) {
    if (!el || !window.LiquidGlass || !LiquidGlass.glass || typeof LiquidGlass.glass.get !== 'function') return null;
    try { return LiquidGlass.glass.get(el); } catch (_) { return null; }
  }
  function tabEl(kind) { return kind === 'top' ? els.mapToolbar : kind === 'sub' ? els.mapSubbar : kind === 'base' ? els.mapBaseSeg : els.mapDock; }
  function tabItems(kind) { return kind === 'top' ? els.mapTools : kind === 'sub' ? els.mapSubs : kind === 'base' ? els.mapBaseBtns : els.mapDockItems; }
  // Программно выбирает вкладку (idx = -1 — снять выбор) и синхронизирует каплю liquid-glass.
  function setTabSel(kind, idx) {
    const items = tabItems(kind);
    if (!items) return;
    items.forEach((b, i) => b.setAttribute('aria-selected', i === idx ? 'true' : 'false'));
    const ctl = glassCtl(tabEl(kind));
    if (!ctl || ctl.dead) return;
    try {
      if (idx < 0) {
        // go(-1) в библиотеке только прячет каплю, поэтому сбрасываем on вручную и зовём refresh()
        items.forEach((b) => b.removeAttribute('data-lg-on'));
        if (ctl.items) ctl.items.forEach((it) => { if (it.el && it.el.removeAttribute) it.el.removeAttribute('data-lg-on'); });
        ctl.on = -1;
        if (typeof ctl.refresh === 'function') ctl.refresh();
        else if (typeof ctl.go === 'function') ctl.go(-1);
        return;
      }
      if (!ctl.items || idx >= ctl.items.length) {
        if (typeof ctl.refresh === 'function') ctl.refresh();
      }
      if (ctl.items && idx < ctl.items.length && typeof ctl.go === 'function') ctl.go(idx);
    } catch (_) { /* не критично */ }
  }
  function refreshMapGlass() {
    if (!glassUsable() || !els.mapMode) return;
    $$('[data-glass]', els.mapMode).forEach((el) => {
      if (!el.getClientRects().length) return; // скрытые вкладки пересоберутся при показе
      try {
        let ctl = glassCtl(el);
        if (!ctl) ctl = LiquidGlass.glass(el);
        if (ctl && typeof ctl.refresh === 'function') ctl.refresh();
      } catch (_) { /* не критично */ }
    });
  }

  // ---------- настройки карты (цвета, подложка, тумблеры) ----------
  function applyMapPrefs(opts) {
    opts = opts || {};
    state.mapPrefs = normalizeMapPrefs(state.mapPrefs);
    const p = state.mapPrefs;
    if (!els.mapMode) return;
    const glowPx = (v) => (Math.max(0, Math.min(100, Number(v) || 0)) * 0.18).toFixed(1) + 'px';
    els.mapMode.style.setProperty('--pm-marker', p.markerColor);
    els.mapMode.style.setProperty('--pm-edge', p.edgeColor);
    els.mapMode.style.setProperty('--pm-label', p.labelColor);
    els.mapMode.style.setProperty('--pm-user', p.userColor);
    els.mapMode.style.setProperty('--pm-marker-glow', glowPx(p.markerGlow));
    els.mapMode.style.setProperty('--pm-user-glow', (10 + parseFloat(glowPx(p.userGlow))).toFixed(1) + 'px');
    els.mapMode.style.setProperty('--pm-edge-glow', glowPx(p.edgeGlow));
    els.mapMode.style.setProperty('--pm-label-glow', glowPx(p.labelGlow));
    els.mapMode.classList.toggle('hide-heading', !p.showHeading);
    els.mapMode.dataset.base = p.base;
    els.mapMode.dataset.shape = p.markerShape;
    const trashKey = trashLayerKey();
    if (mapRt.trashViewKey !== trashKey) { mapRt.trashViewKey = trashKey; mapRt.trashPts = null; }
    if (leafletMap) {
      setBaseLayer(p.base, !!opts.forceBase);
      if (mapRt.edgeColorApplied !== p.edgeColor) { mapRt.edgeColorApplied = p.edgeColor; renderMapEdges(); }
      if (mapRt.shapeApplied !== p.markerShape) { mapRt.shapeApplied = p.markerShape; renderMapMarkers(); }
      if (nav.active) renderNavLayer();
      if (mapRt.preview) mapRt.preview.setStyle({ color: p.edgeColor });
      if (mapOpen && mapPage === 1) drawTrashLayer();
    }
    updateTimeChip();
  }
  // ---------- превью-фрагменты подложек для сегмент-контрола «Тип карты» ----------
  function previewCenter() {
    if (leafletMap) { try { const c = leafletMap.getCenter(); return { lat: c.lat, lng: c.lng }; } catch (_) {} }
    return mapFallbackCenter();
  }
  function basePreviewUrl(base, lat, lng) {
    const z = 16, n = Math.pow(2, z);
    const x = Math.floor((lng + 180) / 360 * n);
    const r = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n);
    const t = MAP_TILE_THEMES[base] || MAP_TILE_THEMES.dark;
    return t.url.replace('{z}', z).replace('{y}', y).replace('{x}', x);
  }
  function updateBasePreviews() {
    if (!els.mapBaseBtns || !els.mapBaseBtns.length) return;
    const c = previewCenter();
    const key = c.lat.toFixed(3) + ',' + c.lng.toFixed(3);
    if (mapRt.basePreviewKey === key) return;
    mapRt.basePreviewKey = key;
    els.mapBaseBtns.forEach((b) => {
      const box = $('.seg-thumb', b);
      if (!box) return;
      let img = $('img', box);
      if (!img) {
        img = document.createElement('img');
        img.alt = ''; img.draggable = false; img.decoding = 'async';
        img.addEventListener('error', () => { img.style.display = 'none'; box.classList.add('is-fallback'); });
        img.addEventListener('load', () => { img.style.display = ''; box.classList.remove('is-fallback'); });
        box.appendChild(img);
      }
      box.classList.remove('is-fallback');
      img.style.display = '';
      img.src = basePreviewUrl(b.dataset.base, c.lat, c.lng);
    });
  }
  function buildSettingsUI() {
    if (!els.mapSwatchRows) return;
    els.mapSwatchRows.forEach((row) => {
      const pref = row.dataset.colorPref;
      const wrap = row.classList.contains('swatches') ? row : $('.swatches', row);
      if (!wrap) return;
      wrap.replaceChildren();
      MAP_COLORS.forEach((color, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch' + (MAP_LIGHT_COLORS[color] ? ' is-light' : '');
        b.style.setProperty('--c', color);
        b.dataset.pref = pref; b.dataset.color = color;
        b.setAttribute('aria-label', MAP_COLOR_NAMES[i]);
        b.setAttribute('aria-pressed', 'false');
        b.title = MAP_COLOR_NAMES[i];
        b.innerHTML = IC.check;
        b.addEventListener('click', () => setMapPref(pref, color));
        wrap.appendChild(b);
      });
    });
  }
  function glowKeyOf(inp) {
    if (!inp) return '';
    if (inp.dataset && inp.dataset.glow) return inp.dataset.glow;
    const card = inp.closest ? inp.closest('[data-glow-pref]') : null;
    return card ? card.dataset.glowPref : '';
  }
  function syncGlowInput(inp, p) {
    const key = glowKeyOf(inp);
    if (!key) return;
    const v = Math.max(0, Math.min(100, Math.round(Number(p[key]) || 0)));
    if (String(inp.value) !== String(v)) inp.value = String(v);
    inp.style.setProperty('--v', v + '%');
    const val = inp.parentNode ? $('.glow-val', inp.parentNode) : null;
    if (val) val.textContent = v + '%';
  }
  function syncSettingsUI() {
    if (!els.mapPageSettings) return;
    const p = state.mapPrefs || defaultMapPrefs();
    $$('.swatch', els.mapPageSettings).forEach((b) => {
      b.setAttribute('aria-pressed', p[b.dataset.pref] === b.dataset.color ? 'true' : 'false');
    });
    els.mapBaseBtns.forEach((b) => b.setAttribute('aria-selected', b.dataset.base === p.base ? 'true' : 'false'));
    setTabSel('base', MAP_BASES.indexOf(p.base));
    if (els.mapShapeBtns) els.mapShapeBtns.forEach((b) => {
      b.setAttribute('aria-selected', b.dataset.shape === p.markerShape ? 'true' : 'false');
    });
    if (els.glowInputs) els.glowInputs.forEach((inp) => syncGlowInput(inp, p));
    $$('.set-card-special', els.mapPageSettings).forEach((card) => {
      card.classList.toggle('is-on', card.dataset.special === 'el' ? !!p.elOn : !!p.paperOn);
    });
    if (els.mapTrashBtns) els.mapTrashBtns.forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.trash === p.trashView ? 'true' : 'false');
    });
    syncingSwitches = true;
    try {
      els.swMaptime.checked = !!p.showTime;
      els.swMapheading.checked = !!p.showHeading;
      if (els.swEl) els.swEl.checked = !!p.elOn;
      if (els.swPaper) els.swPaper.checked = !!p.paperOn;
      if (els.swMapautosave) els.swMapautosave.checked = p.autoSave !== false;
    } finally { syncingSwitches = false; }
    refreshGlassSwitch(els.swMaptime);
    refreshGlassSwitch(els.swMapheading);
    refreshGlassSwitch(els.swEl);
    refreshGlassSwitch(els.swPaper);
    refreshGlassSwitch(els.swMapautosave);
  }
  function setMapPref(key, value) {
    const p = state.mapPrefs = normalizeMapPrefs(state.mapPrefs);
    if (key === 'base') {
      if (MAP_BASES.indexOf(value) === -1 || p.base === value) { syncSettingsUI(); return; }
      p.base = value;
    } else if (key === 'showTime' || key === 'showHeading' || key === 'elOn' || key === 'paperOn' || key === 'autoSave') {
      p[key] = !!value;
    } else if (key === 'trashView') {
      if (MAP_TRASH_VIEWS.indexOf(value) === -1 || p.trashView === value) { syncSettingsUI(); return; }
      p.trashView = value;
    } else if (key === 'markerShape') {
      if (MAP_MARKER_SHAPES.indexOf(value) === -1 || p.markerShape === value) { syncSettingsUI(); return; }
      p.markerShape = value;
    } else if (key === 'markerColor' || key === 'edgeColor' || key === 'labelColor' || key === 'userColor' || key === 'elColor' || key === 'paperColor') {
      if (MAP_COLORS.indexOf(value) === -1 || p[key] === value) { syncSettingsUI(); return; }
      p[key] = value;
    } else if (/Glow$/.test(key)) {
      const n = Number(value);
      if (!isFinite(n)) { syncSettingsUI(); return; }
      const v = Math.max(0, Math.min(100, Math.round(n)));
      if (p[key] === v) { syncSettingsUI(); return; }
      p[key] = v;
    } else return;
    saveState();
    applyMapPrefs();
    syncSettingsUI();
  }

  // ---------- Leaflet: инициализация, подложка, слой мусорок ----------
  function mapFallbackCenter() {
    const c = cityById(state.prefs.city);
    if (c && Array.isArray(c.center) && isFinite(c.center[0]) && isFinite(c.center[1])) return { lat: +c.center[0], lng: +c.center[1] };
    return { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] };
  }
  function mapUserLat() { return mapUser.lat != null ? mapUser.lat : mapFallbackCenter().lat; }
  function mapUserLng() { return mapUser.lng != null ? mapUser.lng : mapFallbackCenter().lng; }
  function currentUser() { return { lat: mapUserLat(), lng: mapUserLng() }; }
  function mapProgrammatic(fn) {
    mapRt.ignoreView = true;
    try { fn(); } catch (_) {}
    clearTimeout(mapRt.ignoreTimer);
    mapRt.ignoreTimer = setTimeout(() => { mapRt.ignoreView = false; }, 80);
  }
  function mapSetView(center, zoom, animate) {
    if (!leafletMap) return;
    mapProgrammatic(() => {
      try { leafletMap.setView(center, zoom, { animate: !!animate, duration: animate ? 0.55 : 0 }); } catch (_) {}
    });
  }

  function ensureLeaflet() {
    if (leafletMap) return true;
    if (!window.L || typeof window.L.map !== 'function') return false;
    const c = els.mapCanvas;
    leafletMap = L.map(c, {
      zoomControl: false, attributionControl: false, minZoom: 3, maxZoom: 20,
      zoomSnap: 1, wheelPxPerZoomLevel: 90, bounceAtZoomLimits: false, fadeAnimation: true
    });
    leafletMap.setView([mapUserLat(), mapUserLng()], 15, { animate: false });
    // При повороте canvas координаты указателя/касаний пересчитываются из экранных
    // в координаты контейнера Leaflet — так клики, колесо и pinch-zoom попадают точно.
    const origMouseToContainer = leafletMap.mouseEventToContainerPoint.bind(leafletMap);
    leafletMap.mouseEventToContainerPoint = function (e) {
      if (mapRotActive() && e && typeof e.clientX === 'number') {
        try { return clientToContainerPoint(e.clientX, e.clientY); } catch (_) {}
      }
      return origMouseToContainer(e);
    };
    mapRt.layers.edges = L.layerGroup().addTo(leafletMap);
    mapRt.layers.labels = L.layerGroup().addTo(leafletMap);
    mapRt.layers.markers = L.layerGroup().addTo(leafletMap);
    mapRt.layers.nav = L.layerGroup().addTo(leafletMap);
    leafletMap.on('click', onMapCanvasClick);
    leafletMap.on('dragstart', () => { if (!mapRt.ignoreView) mapRt.userMoved = true; });
    leafletMap.on('zoomstart', () => { if (!mapRt.ignoreView) mapRt.userMoved = true; });
    leafletMap.on('move', () => { drawTrashLayer(); positionLabelEditor(); });
    leafletMap.on('viewreset zoom', () => { drawTrashLayer(); positionLabelEditor(); });
    leafletMap.on('zoomanim', () => { if (mapRt.trashCanvas) mapRt.trashCanvas.classList.add('is-zooming'); });
    leafletMap.on('zoomend', () => {
      drawTrashLayer();
      if (mapRt.trashCanvas) mapRt.trashCanvas.classList.remove('is-zooming');
      positionLabelEditor();
    });
    leafletMap.on('resize', () => { drawTrashLayer(); positionLabelEditor(); });
    createTrashCanvas();
    createUserLayer();
    syncMapZoomHandlers();
    setBaseLayer(state.mapPrefs.base, true);
    return true;
  }

  function createTrashCanvas() {
    if (mapRt.trashCanvas) return;
    let pane = null;
    try { pane = leafletMap.getPane('musorTrash'); } catch (_) {}
    if (!pane) {
      pane = leafletMap.createPane('musorTrash');
      pane.style.zIndex = '350';
      pane.style.pointerEvents = 'none';
    }
    const cv = document.createElement('canvas');
    cv.className = 'leaflet-trash-layer';
    cv.setAttribute('aria-hidden', 'true');
    pane.appendChild(cv);
    mapRt.trashCanvas = cv;
    mapRt.trashCtx = cv.getContext('2d');
  }

  // Вид мусорки по описанию из places.json (см. tools/build_data.py):
  //   bins    — уличные урны (waste_basket: «Урна…», «Уличная урна…»);
  //   boxes   — мусорные ящики: контейнерные/дворовые площадки, площадки у частного сектора (waste_disposal);
  //   piles   — стихийные мусорки и стихийные свалки у домов (waste_disposal);
  //   recycle — пункты приёма вторсырья;
  //   apart   — многоэтажки, общежития, дворы и площадки у многоэтажек;
  //   estate  — курированные районы OSINT;
  //   huge    — огромные свалки и перегрузочные станции.
  function trashKindOf(it) {
    const desc = String((it && it.desc) || '');
    const low = desc.toLowerCase();
    const first = (desc.split('·')[0] || '').trim().toLowerCase();
    if (it && it.cat === 'huge') return 'huge';
    if (first.indexOf('урн') !== -1) return 'bins';
    if (first.indexOf('пункт приёма') === 0) return 'recycle';
    if (first === 'многоэтажка' || first === 'двор многоэтажки' || first === 'многоэтажка в богатом районе' || first === 'общежитие') return 'apart';
    if (low.indexOf('площадка у многоэтажки') !== -1) return 'apart';
    if (it && it.src === 'osint') return 'estate';
    if (low.indexOf('стихийн') !== -1) return 'piles';
    if (low.indexOf('контейнерная площадка') !== -1 || low.indexOf('дворовая площадка') !== -1 || low.indexOf('площадка у частного сектора') !== -1) return 'boxes';
    return 'estate';
  }
  function trashVisibleOf(it, view) {
    if (view === 'all') return true;
    if (view === 'none') return false;
    const kinds = MAP_TRASH_KINDS[view];
    return !!(kinds && kinds[trashKindOf(it)]);
  }
  function trashVisible(it) {
    const view = (state.mapPrefs && state.mapPrefs.trashView) || 'all';
    return trashVisibleOf(it, view);
  }

  function trashLayerKey() {
    const p = state.mapPrefs || {};
    return [
      p.trashView || 'all',
      p.elOn ? 1 : 0, p.elColor || '', p.elGlow || 0,
      p.paperOn ? 1 : 0, p.paperColor || '', p.paperGlow || 0
    ].join('|');
  }
  // Спец-мусорки: только пункты приёма вторсырья с электроникой/макулатурой,
  // обычные урны сюда не попадают.
  function specialBinKind(it) {
    if (!it || trashKindOf(it) !== 'recycle') return '';
    const desc = String(it.desc || '').toLowerCase();
    if (desc.indexOf('макулатур') !== -1) return 'paper';
    if (desc.indexOf('электроник') !== -1) return 'el';
    return '';
  }
  function hexRgba(hex, a) {
    let h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(h, 16);
    if (!isFinite(n) || h.length !== 6) return 'rgba(255,255,255,' + a + ')';
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function drawTrashLayer() {
    if (!leafletMap || !mapRt.trashCanvas || !mapOpen || mapPage !== 1) return;
    if (leafletMap._animatingZoom) return;
    const cv = mapRt.trashCanvas, ctx = mapRt.trashCtx;
    const w = els.mapCanvas.clientWidth, h = els.mapCanvas.clientHeight;
    if (!w || !h || !ctx) return;
    // холст лежит в слое карты (в координатах слоя) и переезжает вместе с картой при пане
    let topLeft = null;
    try { topLeft = leafletMap.containerPointToLayerPoint([0, 0]); } catch (_) {}
    if (!topLeft) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; cv.style.width = w + 'px'; cv.style.height = h + 'px'; }
    L.DomUtil.setPosition(cv, topLeft);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const p = state.mapPrefs || {};
    const view = p.trashView || 'all';
    const key = trashLayerKey();
    if (!mapRt.trashPts || mapRt.trashKey !== key) {
      mapRt.trashKey = key;
      mapRt.trashViewKey = key;
      const arr = [], el = [], paper = [];
      for (const it of baseItems) {
        const la = it && it.lat, lo = it && it.lon;
        if (typeof la !== 'number' || typeof lo !== 'number' || !isFinite(la) || !isFinite(lo)) continue;
        if (view === 'none') continue;
        const visible = trashVisibleOf(it, view);
        if (visible) arr.push([la, lo]);
        // спец-отметки (электроника/макулатура) — только среди тех мусорок, что видны в выбранном режиме
        if (!visible) continue;
        const kind = specialBinKind(it);
        if (kind === 'el') { if (p.elOn) el.push([la, lo]); }
        else if (kind === 'paper') { if (p.paperOn) paper.push([la, lo]); }
      }
      mapRt.trashPts = arr; mapRt.elPts = el; mapRt.paperPts = paper;
    }
    const z = leafletMap.getZoom();
    const b = leafletMap.getBounds();
    const hgt = b.getNorth() - b.getSouth();
    const pad = Math.max(0.0015, hgt * 0.06);
    const slat = b.getSouth() - pad, nlat = b.getNorth() + pad;
    const wlng = b.getWest() - pad * 2, elng = b.getEast() + pad * 2;
    const r = Math.max(1.7, Math.min(6.2, 2 + (z - 13) * 0.62));
    const TAU = Math.PI * 2;
    const collect = (list) => {
      const out = [];
      if (!list) return out;
      for (const pt of list) {
        const la = pt[0], lo = pt[1];
        if (la < slat || la > nlat || lo < wlng || lo > elng) continue;
        const pp = leafletMap.latLngToContainerPoint(pt);
        if (pp.x < -14 || pp.y < -14 || pp.x > w + 14 || pp.y > h + 14) continue;
        out.push(pp.x, pp.y);
      }
      return out;
    };
    const pts = collect(mapRt.trashPts);
    const n = pts.length / 2;
    if (n) {
      const haloR = r * 2.5;
      ctx.beginPath();
      for (let i = 0; i < n; i++) { const x = pts[i * 2], y = pts[i * 2 + 1]; ctx.moveTo(x + haloR, y); ctx.arc(x, y, haloR, 0, TAU); }
      ctx.fillStyle = 'rgba(255, 214, 10, 0.13)';
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < n; i++) { const x = pts[i * 2], y = pts[i * 2 + 1]; ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU); }
      ctx.fillStyle = '#ffd60a';
      ctx.fill();
      ctx.lineWidth = Math.max(1, r * 0.42);
      ctx.strokeStyle = 'rgba(26, 20, 2, 0.86)';
      ctx.stroke();
    }
    const drawSpecial = (list, color, glow) => {
      const sp = collect(list);
      const sn = sp.length / 2;
      if (!sn) return;
      const g = Math.max(0, Math.min(100, Number(glow) || 0));
      const gr = r * (2 + g / 100 * 3.4);
      ctx.beginPath();
      for (let i = 0; i < sn; i++) { const x = sp[i * 2], y = sp[i * 2 + 1]; ctx.moveTo(x + gr, y); ctx.arc(x, y, gr, 0, TAU); }
      ctx.fillStyle = hexRgba(color, 0.1 + (g / 100) * 0.3);
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < sn; i++) { const x = sp[i * 2], y = sp[i * 2 + 1]; ctx.moveTo(x + r * 1.05, y); ctx.arc(x, y, r * 1.05, 0, TAU); }
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = Math.max(1, r * 0.4);
      ctx.strokeStyle = 'rgba(8, 10, 14, 0.9)';
      ctx.stroke();
    };
    drawSpecial(mapRt.elPts, p.elColor || '#64d2ff', p.elGlow);
    drawSpecial(mapRt.paperPts, p.paperColor || '#a3e635', p.paperGlow);
  }

  // ---------- подложка: CARTO / Esri / запасные варианты / офлайн-сетка ----------
  function setBaseLayer(base, force) {
    if (!leafletMap || !window.L) return;
    base = MAP_BASES.indexOf(base) !== -1 ? base : 'dark';
    if (!force && mapRt.baseApplied === base && mapRt.tiles) return;
    mapRt.tileGen++;
    if (mapRt.tiles) { try { leafletMap.removeLayer(mapRt.tiles); } catch (_) {} mapRt.tiles = null; }
    if (mapRt.refTiles) { try { leafletMap.removeLayer(mapRt.refTiles); } catch (_) {} mapRt.refTiles = null; }
    mapRt.baseApplied = base;
    els.mapCanvas.classList.remove('is-offline', 'is-invert-tiles');
    const theme = MAP_TILE_THEMES[base] || MAP_TILE_THEMES.dark;
    addTileStage(theme.url, theme.opts, theme.attrib, mapRt.tileGen, 0, theme.ref || null);
  }
  function addTileStage(url, opts, attrib, gen, stage, ref) {
    if (!leafletMap || !window.L) return;
    const layer = L.tileLayer(url, Object.assign({ attribution: '', updateWhenIdle: true, keepBuffer: 2 }, opts));
    mapRt.tiles = layer;
    let refLayer = null;
    if (ref && ref.url) {
      refLayer = L.tileLayer(ref.url, Object.assign({ attribution: '', updateWhenIdle: true, keepBuffer: 2 }, ref.opts || {}));
      mapRt.refTiles = refLayer;
    }
    let errors = 0, ok = 0, settled = false;
    const theme = MAP_TILE_THEMES[mapRt.baseApplied] || MAP_TILE_THEMES.dark;
    const timers = [];
    const clearTimers = () => { timers.forEach(clearTimeout); timers.length = 0; };
    const fail = () => {
      if (settled || gen !== mapRt.tileGen) return;
      settled = true;
      clearTimers();
      try { leafletMap.removeLayer(layer); } catch (_) {}
      if (refLayer) { try { leafletMap.removeLayer(refLayer); } catch (_) {} }
      if (mapRt.tiles === layer) mapRt.tiles = null;
      if (mapRt.refTiles === refLayer) mapRt.refTiles = null;
      const isOsmStage = url === MAP_LOCAL_FALLBACK.url;
      if (stage === 0 && theme.fallback) {
        addTileStage(theme.fallback.url, theme.fallback.opts, theme.fallback.attrib, gen, 1, null);
      } else if (!isOsmStage && stage < 2) {
        addTileStage(MAP_LOCAL_FALLBACK.url, MAP_LOCAL_FALLBACK.opts, MAP_LOCAL_FALLBACK.attrib, gen, stage + 1, null);
      } else {
        els.mapCanvas.classList.add('is-offline');
        els.mapCanvas.classList.remove('is-invert-tiles');
        els.mapAttrib.textContent = 'Нет сети · офлайн-сетка';
      }
    };
    layer.on('tileload', () => {
      if (gen !== mapRt.tileGen || settled) return;
      ok++;
      if (ok === 1) {
        els.mapCanvas.classList.remove('is-offline');
        // запасная OSM-подложка для тёмной темы перекрашивается CSS-фильтром в тёмную
        els.mapCanvas.classList.toggle('is-invert-tiles', stage > 0 && !!theme.invertFallback);
        els.mapAttrib.textContent = attrib;
      }
    });
    layer.on('tileerror', () => {
      if (gen !== mapRt.tileGen || settled) return;
      errors++;
      if (errors >= 3) fail();
    });
    els.mapAttrib.textContent = attrib;
    layer.addTo(leafletMap);
    if (refLayer) refLayer.addTo(leafletMap);
    // Страховка от «зависших» запросов: если за 8 секунд не пришло ни одного тайла — переключаемся.
    timers.push(setTimeout(() => { if (!settled && gen === mapRt.tileGen && ok === 0) fail(); }, 8000));
  }

  // ---------- пользователь на карте: реальная геолокация + направление взгляда ----------
  function applyHeading() {
    if (typeof mapUser.geoHeading === 'number' && isFinite(mapUser.geoHeading)) mapUser.heading = mapUser.geoHeading;
    else if (typeof mapUser.compass === 'number' && isFinite(mapUser.compass)) mapUser.heading = mapUser.compass;
    else mapUser.heading = 0;
  }
  function createUserLayer() {
    const icon = L.divIcon({
      className: 'pm-user-wrap',
      html: '<div class="pm-user"><div class="pm-user-cone"></div><div class="pm-user-dot"></div></div>',
      iconSize: [0, 0], iconAnchor: [0, 0]
    });
    mapRt.userMarker = L.marker([mapUserLat(), mapUserLng()], { icon: icon, interactive: false, keyboard: false, zIndexOffset: 1200 }).addTo(leafletMap);
    updateUserLayer();
  }
  function updateUserLayer() {
    if (!leafletMap || !mapRt.userMarker) return;
    mapRt.userMarker.setLatLng([mapUserLat(), mapUserLng()]);
    const root = mapRt.userMarker.getElement();
    const el = root ? root.querySelector('.pm-user') : null;
    const deg = isFinite(mapUser.heading) ? mapUser.heading : 0;
    if (el) el.style.setProperty('--hd', deg.toFixed(1) + 'deg');
  }
  function onDeviceOrientation(ev) {
    if (!ev) return;
    let h = null;
    if (typeof ev.webkitCompassHeading === 'number' && isFinite(ev.webkitCompassHeading)) h = ev.webkitCompassHeading;
    else if (typeof ev.alpha === 'number' && isFinite(ev.alpha) && (ev.absolute === true || ev.type === 'deviceorientationabsolute')) h = 360 - ev.alpha;
    if (h == null) return;
    mapUser.compass = ((h % 360) + 360) % 360;
    applyHeading();
    updateUserLayer();
  }
  function startMapGeo() {
    if (mapUser.active) return;
    mapUser.active = true;
    mapUser.fixThisOpen = false;
    mapUser.errored = false;
    if (mapUser.lat == null || mapUser.lng == null) {
      const c = mapFallbackCenter();
      mapUser.lat = c.lat; mapUser.lng = c.lng;
    }
    const g = window.navigator && window.navigator.geolocation;
    if (g && typeof g.watchPosition === 'function') {
      try {
        mapUser.watchId = g.watchPosition(onMapPos, onMapGeoErr, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
      } catch (_) { mapUser.watchId = null; }
    }
    if (typeof window.addEventListener === 'function' && !mapUser.orientHandler) {
      mapUser.orientHandler = onDeviceOrientation;
      window.addEventListener('deviceorientationabsolute', mapUser.orientHandler, true);
      window.addEventListener('deviceorientation', mapUser.orientHandler, true);
    }
    updateUserLayer();
  }
  function stopMapGeo() {
    if (!mapUser.active) return;
    mapUser.active = false;
    const g = window.navigator && window.navigator.geolocation;
    if (mapUser.watchId != null && g && typeof g.clearWatch === 'function') {
      try { g.clearWatch(mapUser.watchId); } catch (_) {}
    }
    mapUser.watchId = null;
    if (mapUser.orientHandler) {
      window.removeEventListener('deviceorientationabsolute', mapUser.orientHandler, true);
      window.removeEventListener('deviceorientation', mapUser.orientHandler, true);
      mapUser.orientHandler = null;
    }
  }
  function onMapGeoErr(err) {
    if (!mapUser.active) return;
    if (!mapUser.real && !mapUser.errored) {
      mapUser.errored = true;
      const c = mapFallbackCenter();
      mapUser.lat = c.lat; mapUser.lng = c.lng;
      updateUserLayer();
      if (leafletMap && !mapRt.userMoved && !mapRt.fitted && !nav.active) mapSetView([c.lat, c.lng], 14, false);
    }
    if (err && err.code === 1) stopMapGeo(); // доступ запрещён — не ждём дальше
  }
  function onMapPos(pos) {
    if (!mapUser.active) return;
    if (mapUser.manual) return; // ручная точка важнее автоматической геолокации
    const c = pos && pos.coords;
    if (!c) return;
    const lat = Number(c.latitude), lng = Number(c.longitude);
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
    const firstThisOpen = !mapUser.fixThisOpen;
    mapUser.real = true;
    mapUser.fixThisOpen = true;
    mapUser.lat = lat; mapUser.lng = lng;
    mapUser.lastLat = lat; mapUser.lastLng = lng;
    if (typeof c.heading === 'number' && isFinite(c.heading)) mapUser.geoHeading = c.heading;
    applyHeading();
    updateUserLayer();
    if (leafletMap && firstThisOpen && !mapRt.userMoved && !mapRt.fitted && mapPage === 1 && !nav.active) {
      mapSetView([lat, lng], 16, true);
    }
    if (nav.active) onNavUserUpdate(lat, lng);
  }

  // ---------- метки, пунктиры, подписи: отрисовка ----------
  function renderMapMarkers() {
    if (!leafletMap) return;
    const layer = mapRt.layers.markers;
    layer.clearLayers();
    mapRt.markerObjs.clear();
    mapEditor.markers.forEach((m) => {
      const icon = L.divIcon({
        className: 'pm-icon',
        html: '<div class="pm-marker">' + markerSvg() + '</div>',
        iconSize: [34, 34], iconAnchor: [17, 17]
      });
      const mk = L.marker([m.lat, m.lng], { icon: icon, keyboard: false, bubblingMouseEvents: false, riseOnHover: true, zIndexOffset: 600 });
      mk.on('click', (ev) => {
        if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
        onMarkerClick(m.id);
      });
      mk.addTo(layer);
      const el = mk.getElement();
      if (el) {
        el.dataset.markerId = m.id;
        el.addEventListener('pointerdown', (ev) => onMarkerPointerDown(ev, m.id));
      }
      mapRt.markerObjs.set(m.id, mk);
    });
    syncMarkerClasses();
  }
  function setMarkerTargetClass(id, on) {
    const mk = mapRt.markerObjs.get(id);
    const el = mk && mk.getElement();
    if (el) el.classList.toggle('is-target', !!on);
  }
  function syncMarkerClasses() {
    if (mapRt.connectFrom && !edMarker(mapRt.connectFrom)) mapRt.connectFrom = null;
    if (!leafletMap) return;
    mapRt.markerObjs.forEach((mk, id) => {
      const el = mk.getElement();
      if (!el) return;
      el.classList.toggle('is-connect-from', mapTool === 'connect' && mapRt.connectFrom === id);
      el.classList.toggle('is-nav-target', nav.active && nav.phase === 'route' && nav.walk.length > nav.seg && nav.walk[nav.seg] === id);
    });
  }
  function onMarkerClick(id) {
    if (!mapOpen || mapPage !== 1) return;
    if (mapTool === 'delete') { deleteMarker(id); return; }
    if (mapTool === 'label') { openLabelEditor('m:' + id); return; }
    if (mapTool === 'nav' && nav.active && nav.phase === 'pick') { beginNav(id); return; }
  }
  function edgeLatLngs(e) {
    const a = edMarker(e.a), b = edMarker(e.b);
    return a && b ? [[a.lat, a.lng], [b.lat, b.lng]] : null;
  }
  function renderMapEdges() {
    if (!leafletMap) return;
    const layer = mapRt.layers.edges;
    layer.clearLayers();
    mapRt.edgeObjs.clear();
    const col = state.mapPrefs.edgeColor;
    mapEditor.edges.forEach((e) => {
      const pts = edgeLatLngs(e); if (!pts) return;
      const hit = L.polyline(pts, { color: '#000000', weight: 26, opacity: 0.001, interactive: true, bubblingMouseEvents: false, className: 'pm-edge-hit' });
      hit.on('click', (ev) => {
        if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent);
        onEdgeClick(e.id);
      });
      hit.addTo(layer);
      const vis = L.polyline(pts, { color: col, weight: 4, opacity: 0.96, dashArray: '10 10', lineCap: 'round', interactive: false, className: 'pm-edge' });
      vis.addTo(layer);
      mapRt.edgeObjs.set(e.id, { vis: vis, hit: hit, edge: e });
    });
    syncMarkerClasses();
  }
  function onEdgeClick(id) {
    if (!mapOpen || mapPage !== 1) return;
    if (mapTool === 'delete') { deleteEdge(id); return; }
    if (mapTool === 'label') { openLabelEditor('e:' + id); return; }
  }
  function labelAnchor(key) {
    if (key.slice(0, 2) === 'm:') {
      const m = edMarker(key.slice(2));
      return m ? { lat: m.lat, lng: m.lng, kind: 'm' } : null;
    }
    if (key.slice(0, 2) === 'e:') {
      const e = edEdge(key.slice(2));
      if (!e) return null;
      const a = edMarker(e.a), b = edMarker(e.b);
      return a && b ? { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2, kind: 'e' } : null;
    }
    return null;
  }
  function renderMapLabels() {
    if (!leafletMap) return;
    const layer = mapRt.layers.labels;
    layer.clearLayers();
    mapRt.labelObjs.clear();
    Object.keys(mapEditor.labels).forEach((key) => {
      const text = mapEditor.labels[key];
      const anc = labelAnchor(key);
      if (!text || !anc) return;
      const isEdge = anc.kind === 'e';
      const icon = L.divIcon({ className: 'pm-label-wrap', html: '', iconSize: [0, 0], iconAnchor: [0, 0] });
      const mk = L.marker([anc.lat, anc.lng], { icon: icon, interactive: false, keyboard: false, zIndexOffset: isEdge ? 300 : 500 });
      mk.addTo(layer);
      const root = mk.getElement();
      if (root) {
        const div = document.createElement('div');
        div.className = 'pm-label' + (isEdge ? ' pm-label--edge' : '') + (text.length > 15 || isEdge ? ' is-wrap' : '');
        div.textContent = text;
        div.dataset.labelKey = key;
        div.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (!mapOpen || mapTool === 'pan' || mapTool === 'marker' || mapTool === 'nav') return;
          if (mapTool === 'delete') { deleteLabel(key); return; }
          if (mapTool === 'label') openLabelEditor(key);
        });
        div.addEventListener('pointerdown', (ev) => {
          if (mapTool === 'delete' || mapTool === 'label') ev.stopPropagation();
        });
        root.appendChild(div);
      }
      mapRt.labelObjs.set(key, mk);
    });
  }
  function onLabelClickFallback(key) {
    if (!mapOpen) return;
    if (mapTool === 'delete') deleteLabel(key);
    else if (mapTool === 'label') openLabelEditor(key);
  }
  function deleteLabel(key) {
    if (mapEditor.labels[key] == null) return;
    delete mapEditor.labels[key];
    if (mapRt.editor && mapRt.editor.key === key) cancelLabelEditor();
    renderMapLabels();
  }
  function renderMapAll() {
    if (!leafletMap) return;
    renderMapEdges();
    renderMapLabels();
    renderMapMarkers();
    updateTimeChip();
    positionLabelEditor();
  }

  // ---------- поворот карты двумя пальцами ----------
  // Leaflet 1.9 не умеет вращать карту, поэтому поворачиваем сам canvas.
  // Чтобы при любом угле не было чёрных углов, canvas при повороте разворачивается
  // в квадрат со стороной, равной диагонали сцены (его вписанная окружность проходит
  // через углы экрана), и не масштабируется — метки и тайлы остаются обычного размера.
  // Координаты касаний пересчитываются из экранных в координаты canvas, а панорамирование
  // одним пальцем/мышью компенсирует поворот, чтобы карта двигалась за пальцем.
  const mapRot = { deg: 0, side: 0, enlarged: false };
  function mapRotActive() { return Math.abs(mapRot.deg) > 0.35; }
  function mapRotRad() { return mapRot.deg * Math.PI / 180; }
  function syncMapDragging() {
    if (!leafletMap) return;
    const off = mapRotActive() || !!mapRt.drag;
    try {
      if (off) leafletMap.dragging.disable();
      else leafletMap.dragging.enable();
    } catch (_) {}
  }
  function applyMapRotation() {
    if (!els.mapCanvas) return;
    const on = mapRotActive();
    const st = els.mapCanvas.style;
    let sizeChanged = false;
    if (on) {
      const w = (els.mapStage && els.mapStage.clientWidth) || window.innerWidth || 1;
      const h = (els.mapStage && els.mapStage.clientHeight) || window.innerHeight || 1;
      const side = Math.ceil(Math.sqrt(w * w + h * h)) + 2;
      if (!mapRot.enlarged || mapRot.side !== side) {
        st.left = Math.round((w - side) / 2) + 'px';
        st.top = Math.round((h - side) / 2) + 'px';
        st.width = side + 'px';
        st.height = side + 'px';
        st.right = 'auto';
        st.bottom = 'auto';
        mapRot.side = side;
        mapRot.enlarged = true;
        sizeChanged = true;
      }
      st.transform = 'rotate(' + mapRot.deg.toFixed(2) + 'deg)';
    } else {
      if (mapRot.enlarged) {
        st.left = ''; st.top = ''; st.width = ''; st.height = ''; st.right = ''; st.bottom = '';
        mapRot.side = 0;
        mapRot.enlarged = false;
        sizeChanged = true;
      }
      st.transform = '';
    }
    els.mapCanvas.classList.toggle('is-rotated', on);
    if (sizeChanged && leafletMap && mapOpen && els.mapMode && !els.mapMode.hidden) {
      try { leafletMap.invalidateSize(false); } catch (_) {}
    }
    syncMapDragging();
  }
  function rotationCenter() {
    const r = els.mapStage ? els.mapStage.getBoundingClientRect() : null;
    if (!r) return { x: 0, y: 0, w: 1, h: 1 };
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }
  // экранные координаты → координаты контейнера Leaflet (без поворота и без масштаба)
  function clientToContainerPoint(cx, cy) {
    const c = rotationCenter();
    const cv = els.mapCanvas;
    const cw = (cv && cv.offsetWidth) || c.w, ch = (cv && cv.offsetHeight) || c.h;
    let vx = cx - c.x, vy = cy - c.y;
    if (mapRotActive()) {
      const a = -mapRotRad();
      const cos = Math.cos(a), sin = Math.sin(a);
      const rx = vx * cos - vy * sin;
      const ry = vx * sin + vy * cos;
      vx = rx; vy = ry;
    }
    return L.point(vx + cw / 2, vy + ch / 2);
  }
  // координаты контейнера Leaflet → координаты сцены (для редактора подписи)
  function containerPointToStagePoint(p) {
    const c = rotationCenter();
    const cv = els.mapCanvas;
    const cw = (cv && cv.offsetWidth) || c.w, ch = (cv && cv.offsetHeight) || c.h;
    let vx = p.x - cw / 2, vy = p.y - ch / 2;
    if (mapRotActive()) {
      const a = mapRotRad();
      const cos = Math.cos(a), sin = Math.sin(a);
      const rx = vx * cos - vy * sin;
      const ry = vx * sin + vy * cos;
      vx = rx; vy = ry;
    }
    return { x: vx + c.w / 2, y: vy + c.h / 2 };
  }
  // Панорамирование одним пальцем/мышью при повёрнутой карте: встроенный drag Leaflet
  // двигает canvas по экранным осям (из-за поворота карта уезжает не за пальцем),
  // поэтому при повороте он отключён, а дельту движения переводим в оси canvas.
  const rotPan = { active: false, id: null, sx: 0, sy: 0, lx: 0, ly: 0, moved: false, accX: 0, accY: 0 };
  function rotPanCancel() {
    rotPan.active = false; rotPan.id = null; rotPan.moved = false;
  }
  function onMapPointerDown(ev) {
    if (!mapOpen || mapPage !== 1 || !mapRotActive() || !leafletMap) return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    if (mapRt.drag) return;
    if (ev.target && ev.target.closest && ev.target.closest('.pm-icon, .pm-label, .pm-edge-hit')) return;
    if (rotPan.active) { rotPanCancel(); return; }
    mapRt.rotClickIgnore = 0;
    rotPan.active = true; rotPan.id = ev.pointerId;
    rotPan.sx = rotPan.lx = ev.clientX; rotPan.sy = rotPan.ly = ev.clientY;
    rotPan.moved = false; rotPan.accX = 0; rotPan.accY = 0;
  }
  function onMapPointerMove(ev) {
    if (!rotPan.active || ev.pointerId !== rotPan.id || !leafletMap) return;
    if (!mapRotActive()) { rotPanCancel(); return; }
    const dxs = ev.clientX - rotPan.lx, dys = ev.clientY - rotPan.ly;
    if (!dxs && !dys) return;
    if (!rotPan.moved) {
      if (Math.hypot(ev.clientX - rotPan.sx, ev.clientY - rotPan.sy) < 5) return;
      rotPan.moved = true;
      mapRt.userMoved = true;
    }
    rotPan.lx = ev.clientX; rotPan.ly = ev.clientY;
    if (ev.cancelable) ev.preventDefault();
    const a = mapRotRad();
    const cos = Math.cos(a), sin = Math.sin(a);
    rotPan.accX += dxs * cos + dys * sin;
    rotPan.accY += -dxs * sin + dys * cos;
    const px = Math.round(rotPan.accX), py = Math.round(rotPan.accY);
    if (px || py) {
      rotPan.accX -= px; rotPan.accY -= py;
      // panBy двигает центр карты, поэтому знак противоположен движению контента за пальцем
      try { leafletMap.panBy([-px, -py], { animate: false }); } catch (_) {}
    }
  }
  function onMapPointerUp(ev) {
    if (!rotPan.active || (ev && ev.pointerId !== rotPan.id)) return;
    const moved = rotPan.moved;
    rotPanCancel();
    if (moved) mapRt.rotClickIgnore = Date.now();
  }
  const mapTouch = { active: false, mode: '', angle0: 0, dist0: 1, deg0: 0 };
  function touchAngle(a, b) { return Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX) * 180 / Math.PI; }
  function touchDist(a, b) { return Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY); }
  function onMapTouchStart(ev) {
    if (!mapOpen || mapPage !== 1 || !ev.touches) { mapTouch.active = false; return; }
    if (ev.touches.length === 2) {
      rotPanCancel();
      mapTouch.active = true; mapTouch.mode = ''; mapTouch.deg0 = mapRot.deg;
      mapTouch.angle0 = touchAngle(ev.touches[0], ev.touches[1]);
      mapTouch.dist0 = Math.max(1, touchDist(ev.touches[0], ev.touches[1]));
    } else {
      mapTouch.active = false; mapTouch.mode = '';
    }
  }
  function onMapTouchMove(ev) {
    if (!mapTouch.active || !ev.touches || ev.touches.length !== 2) return;
    const ang = touchAngle(ev.touches[0], ev.touches[1]);
    const dist = touchDist(ev.touches[0], ev.touches[1]);
    let dAng = ang - mapTouch.angle0;
    while (dAng > 180) dAng -= 360;
    while (dAng < -180) dAng += 360;
    const dScale = Math.abs(dist / mapTouch.dist0 - 1);
    if (!mapTouch.mode) {
      // крутим только «скручивание»: если пальцы в основном разъезжаются — это зум, отдаём Leaflet
      if (Math.abs(dAng) > 6 && dScale < 0.18) mapTouch.mode = 'rotate';
      else if (dScale > 0.1) { mapTouch.active = false; return; }
      else return;
    }
    if (mapTouch.mode !== 'rotate') return;
    if (ev.cancelable) ev.preventDefault();
    if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
    mapRot.deg = mapTouch.deg0 + dAng;
    applyMapRotation();
  }
  function onMapTouchEnd(ev) {
    if (ev && ev.touches && ev.touches.length >= 2) return;
    mapTouch.active = false; mapTouch.mode = '';
  }
  function setManualUser(lat, lng) {
    if (!isFinite(lat) || !isFinite(lng)) return;
    mapUser.lat = Math.round(lat * 1e7) / 1e7;
    mapUser.lng = Math.round(lng * 1e7) / 1e7;
    mapUser.manual = true; mapUser.real = true; mapUser.errored = false;
    updateUserLayer();
    updateToolHint();
    toast('Точка вашего положения выбрана вручную');
  }
  // Возврат к автоматической геолокации: последняя GPS-точка подставляется сразу,
  // а watch перезапускается, чтобы получить свежие координаты.
  function resetUserToAuto() {
    mapUser.manual = false;
    mapUser.real = false;
    mapUser.errored = false;
    if (mapUser.lastLat != null && mapUser.lastLng != null) {
      mapUser.lat = mapUser.lastLat; mapUser.lng = mapUser.lastLng;
    }
    const g = window.navigator && window.navigator.geolocation;
    if (!g || typeof g.watchPosition !== 'function') {
      const c = mapFallbackCenter();
      mapUser.lat = c.lat; mapUser.lng = c.lng;
    } else {
      if (mapUser.watchId != null && typeof g.clearWatch === 'function') {
        try { g.clearWatch(mapUser.watchId); } catch (_) {}
      }
      mapUser.watchId = null;
      mapUser.active = true;
      try {
        mapUser.watchId = g.watchPosition(onMapPos, onMapGeoErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
      } catch (_) { mapUser.watchId = null; }
    }
    updateUserLayer();
    updateToolHint();
    toast('Снова автоматическая геолокация');
  }
  // Нажатие инструментом «Моё положение» прямо по своей точке (в пределах ~24px
  // от центра маркера) возвращает автоматическую геолокацию.
  function isOnUserDot(ev) {
    const oe = ev && ev.originalEvent;
    if (!oe || typeof oe.clientX !== 'number') return false;
    const dot = document.querySelector('.pm-user-dot');
    if (!dot) return false;
    const r = dot.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    return Math.hypot(oe.clientX - (r.left + r.width / 2), oe.clientY - (r.top + r.height / 2)) <= 24;
  }

  // ---------- добавление меток, соединение пунктиром ----------
  function onMapCanvasClick(ev) {
    if (!mapOpen || mapPage !== 1) return;
    // клик сразу после панорамирования повёрнутой карты — не ставим метку/точку
    if (mapRt.rotClickIgnore && Date.now() - mapRt.rotClickIgnore < 400) {
      mapRt.rotClickIgnore = 0;
      return;
    }
    let ll = ev && ev.latlng;
    if (mapRot.deg && ev && ev.originalEvent && leafletMap) {
      try {
        ll = leafletMap.containerPointToLatLng(clientToContainerPoint(ev.originalEvent.clientX, ev.originalEvent.clientY));
      } catch (_) { ll = null; }
    }
    if (mapTool === 'locate' && ll) {
      if (mapUser.manual && isOnUserDot(ev)) { resetUserToAuto(); return; }
      setManualUser(ll.lat, ll.lng);
      return;
    }
    if (mapTool === 'marker' && ll) {
      if (mapRt.editor) commitLabelEditor();
      if (mapEditor.markers.length >= MAP_MARKER_LIMIT) { toast('На одной карте не больше ' + MAP_MARKER_LIMIT + ' меток'); return; }
      const lat = Math.round(ll.lat * 1e7) / 1e7, lng = Math.round(ll.lng * 1e7) / 1e7;
      if (!isFinite(lat) || !isFinite(lng)) return;
      mapEditor.markers.push({ id: mapUid('m'), lat: lat, lng: lng });
      renderMapMarkers();
    }
  }
  function addEdgeBetween(a, b) {
    if (a === b || !edMarker(a) || !edMarker(b)) return false;
    if (edHasEdge(a, b)) { toast('Эти метки уже соединены'); return false; }
    if (mapEditor.edges.length >= MAP_EDGE_LIMIT) { toast('На одной карте не больше ' + MAP_EDGE_LIMIT + ' пунктиров'); return false; }
    mapEditor.edges.push({ id: mapUid('e'), a: a, b: b });
    renderMapEdges();
    updateTimeChip();
    positionLabelEditor();
    return true;
  }
  function markerNearClient(x, y, excludeId) {
    let best = null, bestD = 26;
    mapEditor.markers.forEach((m) => {
      if (m.id === excludeId) return;
      const mk = mapRt.markerObjs.get(m.id);
      const el = mk && mk.getElement();
      if (!el) return;
      const r = el.getBoundingClientRect();
      const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
      if (d <= bestD) { bestD = d; best = m.id; }
    });
    return best;
  }
  function clearPreview() {
    if (mapRt.preview && leafletMap) {
      try { leafletMap.removeLayer(mapRt.preview); } catch (_) {}
    }
    mapRt.preview = null;
    if (mapRt.drag && mapRt.drag.target) setMarkerTargetClass(mapRt.drag.target, false);
  }
  function finishConnectDrag(targetId, cancel) {
    const drag = mapRt.drag;
    mapRt.drag = null;
    if (drag && typeof drag.cleanup === 'function') { try { drag.cleanup(); } catch (_) {} }
    syncMapDragging();
    clearPreview();
    if (cancel || !drag) return;
    if (targetId && targetId !== drag.id) {
      addEdgeBetween(drag.id, targetId);
      mapRt.connectFrom = null;
      syncMarkerClasses();
      updateToolHint();
    }
  }
  function stopConnectDrag() {
    if (mapRt.drag) finishConnectDrag(null, true);
    mapRt.connectFrom = null;
    clearPreview();
    syncMarkerClasses();
  }
  function handleConnectTap(id) {
    if (mapTool !== 'connect' || !edMarker(id)) return;
    if (!mapRt.connectFrom) {
      mapRt.connectFrom = id;
      syncMarkerClasses();
      updateToolHint();
      return;
    }
    if (mapRt.connectFrom === id) {
      mapRt.connectFrom = null;
      syncMarkerClasses();
      updateToolHint();
      return;
    }
    const from = mapRt.connectFrom;
    mapRt.connectFrom = null;
    addEdgeBetween(from, id);
    syncMarkerClasses();
    updateToolHint();
  }
  function onMarkerPointerDown(ev, id) {
    if (mapTool !== 'connect' || !mapOpen || mapPage !== 1) return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    ev.stopPropagation();
    ev.preventDefault();
    if (mapRt.drag) finishConnectDrag(null, true);
    const drag = { id: id, pointerId: ev.pointerId, sx: ev.clientX, sy: ev.clientY, moved: false, target: null, cleanup: null };
    mapRt.drag = drag;
    const onMove = (e) => {
      if (mapRt.drag !== drag || e.pointerId !== drag.pointerId) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      if (!drag.moved) {
        drag.moved = true;
        try { leafletMap.dragging.disable(); } catch (_) {}
      }
      e.preventDefault();
      const a = edMarker(drag.id); if (!a) return;
      const cur = leafletMap.containerPointToLatLng(clientToContainerPoint(e.clientX, e.clientY));
      if (!mapRt.preview) {
        mapRt.preview = L.polyline([[a.lat, a.lng], [cur.lat, cur.lng]], {
          color: state.mapPrefs.edgeColor, weight: 4, opacity: 0.92, dashArray: '10 10', lineCap: 'round', interactive: false
        }).addTo(leafletMap);
      } else {
        mapRt.preview.setLatLngs([[a.lat, a.lng], [cur.lat, cur.lng]]);
      }
      const target = markerNearClient(e.clientX, e.clientY, drag.id);
      if (target !== drag.target) {
        if (drag.target) setMarkerTargetClass(drag.target, false);
        drag.target = target;
        if (target) setMarkerTargetClass(target, true);
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKey, true);
    };
    const onUp = (e) => {
      if (e && e.pointerId !== drag.pointerId) return;
      cleanup();
      if (mapRt.drag !== drag) return;
      if (drag.moved) {
        const target = drag.moved ? (markerNearClient(e.clientX, e.clientY, drag.id) || drag.target) : null;
        finishConnectDrag(target, false);
      } else {
        mapRt.drag = null;
        clearPreview();
        syncMapDragging();
        handleConnectTap(drag.id);
      }
    };
    const onCancel = (e) => {
      if (e && e.pointerId !== drag.pointerId) return;
      cleanup();
      if (mapRt.drag === drag) finishConnectDrag(null, true);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      if (mapRt.drag === drag) finishConnectDrag(null, true);
    };
    drag.cleanup = cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKey, true);
  }

  // ---------- удаление с перестройкой пунктиров ----------
  function spliceEdge(edgeId) {
    const i = mapEditor.edges.findIndex((e) => e.id === edgeId);
    if (i !== -1) mapEditor.edges.splice(i, 1);
  }
  function deleteEdge(edgeId) {
    const e = edEdge(edgeId);
    if (!e) return;
    const hadLabel = mapEditor.labels['e:' + edgeId] != null;
    spliceEdge(edgeId);
    delete mapEditor.labels['e:' + edgeId];
    if (mapRt.editor && mapRt.editor.key === 'e:' + edgeId) cancelLabelEditor();
    renderMapEdges();
    if (hadLabel) renderMapLabels();
    updateTimeChip();
    positionLabelEditor();
  }
  function dropLabel(key) {
    if (mapEditor.labels[key] == null) return;
    delete mapEditor.labels[key];
    if (mapRt.editor && mapRt.editor.key === key) cancelLabelEditor();
  }
  function deleteMarker(id) {
    const idx = mapEditor.markers.findIndex((m) => m.id === id);
    if (idx === -1) return;
    const inc = mapEditor.edges.filter((e) => e.a === id || e.b === id);
    const other = (e) => (e.a === id ? e.b : e.a);
    mapEditor.markers.splice(idx, 1);
    dropLabel('m:' + id);
    if (mapRt.connectFrom === id) mapRt.connectFrom = null;
    if (mapEditor.markers.length < 2) {
      // одной метки мало для пунктира — убираем все рёбра
      mapEditor.edges.slice().forEach((e) => { spliceEdge(e.id); dropLabel('e:' + e.id); });
    } else if (inc.length === 1) {
      // степень 1: X–Y → ищем свободную Z и соединяем Y–Z тем же ребром (id и подпись сохраняются)
      const e = inc[0], y = other(e);
      spliceEdge(e.id);
      const cand = mapEditor.markers.find((m) => m.id !== y && !edHasEdge(y, m.id));
      if (cand) mapEditor.edges.push({ id: e.id, a: y, b: cand.id });
      else dropLabel('e:' + e.id);
    } else if (inc.length === 2) {
      // степень 2: X–Y и X–Z → соединяем Y–Z первым ребром, вторую подпись удаляем
      const e1 = inc[0], e2 = inc[1];
      const y = other(e1), z = other(e2);
      spliceEdge(e1.id);
      spliceEdge(e2.id);
      dropLabel('e:' + e2.id);
      if (!edHasEdge(y, z)) mapEditor.edges.push({ id: e1.id, a: y, b: z });
      else dropLabel('e:' + e1.id);
    } else if (inc.length > 2) {
      inc.forEach((e) => { spliceEdge(e.id); dropLabel('e:' + e.id); });
    }
    // подчистим подписи без якорей
    Object.keys(mapEditor.labels).forEach((k) => { if (!labelAnchor(k)) delete mapEditor.labels[k]; });
    if (mapRt.editor && !labelAnchor(mapRt.editor.key)) cancelLabelEditor();
    renderMapAll();
  }

  // ---------- редактор подписи ----------
  function positionLabelEditor() {
    const ed = mapRt.editor;
    if (!ed || !leafletMap || !els.mapLabelEditor || els.mapLabelEditor.hidden) return;
    const anc = labelAnchor(ed.key);
    if (!anc) { cancelLabelEditor(); return; }
    const p = leafletMap.latLngToContainerPoint([anc.lat, anc.lng]);
    const sp = mapRotActive() ? containerPointToStagePoint(p) : p;
    const w = els.mapStage.clientWidth || window.innerWidth;
    const h = els.mapStage.clientHeight || window.innerHeight;
    const below = ed.kind === 'm';
    const ew = els.mapLabelEditor.offsetWidth || 130;
    const x = Math.max(ew / 2 + 6, Math.min(w - ew / 2 - 6, sp.x));
    let y = below ? sp.y + 21 : sp.y - 21;
    y = Math.max(58, Math.min(h - 190, y));
    els.mapLabelEditor.style.left = Math.round(x) + 'px';
    els.mapLabelEditor.style.top = Math.round(y) + 'px';
  }
  function finalizeEditor(ed) {
    const text = cleanText(els.mapLabelInput.value, MAP_LABEL_MAX);
    const prev = mapEditor.labels[ed.key] || '';
    if (text) {
      if (prev !== text) { mapEditor.labels[ed.key] = text; renderMapLabels(); positionLabelEditor(); }
    } else if (prev) {
      delete mapEditor.labels[ed.key];
      renderMapLabels();
    }
  }
  function openLabelEditor(key) {
    const anc = labelAnchor(key);
    if (!anc || !els.mapLabelEditor) return;
    if (mapRt.editor) commitLabelEditor();
    const cur = mapEditor.labels[key] || '';
    mapRt.editor = { key: key, kind: anc.kind, orig: cur };
    els.mapLabelEditor.hidden = false;
    els.mapLabelEditor.classList.toggle('is-below', anc.kind === 'm');
    els.mapLabelInput.value = cur;
    positionLabelEditor();
    try { els.mapLabelInput.focus({ preventScroll: true }); } catch (_) { try { els.mapLabelInput.focus(); } catch (__) {} }
    if (cur) { try { els.mapLabelInput.select(); } catch (_) {} }
  }
  function commitLabelEditor() {
    const ed = mapRt.editor;
    if (!ed) return;
    mapRt.editor = null;
    try { finalizeEditor(ed); } catch (_) {}
    els.mapLabelEditor.hidden = true;
    els.mapLabelInput.value = '';
    try { els.mapLabelInput.blur(); } catch (_) {}
  }
  function cancelLabelEditor() {
    if (!mapRt.editor) return;
    mapRt.editor = null;
    if (els.mapLabelEditor) els.mapLabelEditor.hidden = true;
    if (els.mapLabelInput) { els.mapLabelInput.value = ''; try { els.mapLabelInput.blur(); } catch (_) {} }
  }

  // ---------- инструменты ----------
  function applyTabSelection() {
    const topIdx = MAP_TOOLS.indexOf(mapTool);
    setTabSel('top', topIdx);
    setTabSel('sub', mapTool === 'pan' ? 0 : mapTool === 'nav' ? 1 : -1);
    setTabSel('dock', Math.max(0, Math.min(3, mapPage - 1)));
  }
  function updateToolHint() {
    if (!mapOpen || mapPage !== 1) { setHint(''); return; }
    if (nav.active) { updateNavHint(); return; }
    let t = '';
    if (mapTool === 'marker') t = 'Нажмите на карту, чтобы поставить метку';
    else if (mapTool === 'connect') t = mapRt.connectFrom ? 'Теперь нажмите на вторую метку' : 'Проведите от метки к метке или нажмите на две метки';
    else if (mapTool === 'delete') t = 'Нажмите на метку, пунктир или подпись, чтобы удалить';
    else if (mapTool === 'label') t = 'Нажмите на метку или пунктир, чтобы подписать';
    else if (mapTool === 'locate') t = mapUser.manual ? 'Точка выбрана вручную · нажмите на свою точку на карте, чтобы вернуть GPS' : 'Нажмите на карту, чтобы отметить своё положение вручную';
    setHint(t);
  }
  // Смена инструмента. Любая смена (кроме старта навигации) останавливает активную навигацию.
  function setMapTool(tool) {
    if (tool !== 'nav' && nav.active) endNavInternal();
    if (tool !== 'connect') { mapRt.connectFrom = null; if (mapRt.drag) finishConnectDrag(null, true); }
    if (tool !== 'label' && mapRt.editor) commitLabelEditor();
    mapTool = tool;
    if (els.mapMode) els.mapMode.dataset.tool = tool;
    mapRt.connectFrom = mapRt.connectFrom || null;
    clearPreview();
    syncMapZoomHandlers();
    applyTabSelection();
    syncMarkerClasses();
    updateToolHint();
  }
  // Двойной тап/клик увеличивает карту только в режиме «просто двигать карту»:
  // иначе быстрый тап по одной и той же метке (например, конец одного пунктира и начало следующего)
  // неожиданно приближал карту.
  function syncMapZoomHandlers() {
    if (!leafletMap) return;
    const on = mapTool === 'pan';
    try { if (leafletMap.doubleClickZoom) leafletMap.doubleClickZoom[on ? 'enable' : 'disable'](); } catch (_) {}
    try { if (leafletMap.doubleTapZoom) leafletMap.doubleTapZoom[on ? 'enable' : 'disable'](); } catch (_) {}
  }
  // Библиотека liquid-glass в своём rAF после клика возвращает отметку на нажатую вкладку,
  // поэтому пересинхронизируем выбор через два кадра — уже после её rAF.
  function resyncTabLater(kind, idx) {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!mapOpen) return;
      if (kind === 'top') setTabSel('top', MAP_TOOLS.indexOf(mapTool));
      else if (kind === 'sub') setTabSel('sub', mapTool === 'pan' ? 0 : mapTool === 'nav' ? 1 : -1);
      else setTabSel('dock', Math.max(0, Math.min(3, mapPage - 1)));
    }));
  }
  function onTopToolClick(tool) {
    if (MAP_TOOLS.indexOf(tool) === -1) return;
    // инструмент «Моё положение» помогает поменять точку; возврат к GPS —
    // повторным нажатием на саму точку местоположения (см. onMapCanvasClick)
    setMapTool(tool);
  }
  function onSubClick(sub) {
    if (sub === 'pan') {
      if (mapTool === 'pan' && !nav.active) { setMapTool('pan'); return; }
      if (nav.active) { stopNav(); return; }
      setMapTool('pan');
      return;
    }
    if (sub === 'nav') {
      if (nav.active) { stopNav(); resyncTabLater('sub', 0); return; }
      startNavPick();
    }
  }

  // ---------- навигатор по маршруту ----------
  function buildWalk(startId) {
    const adj = new Map();
    let total = 0;
    for (const e of mapEditor.edges) {
      if (!edMarker(e.a) || !edMarker(e.b)) continue;
      const idx = total++;
      if (!adj.has(e.a)) adj.set(e.a, []);
      if (!adj.has(e.b)) adj.set(e.b, []);
      adj.get(e.a).push({ to: e.b, idx: idx });
      adj.get(e.b).push({ to: e.a, idx: idx });
    }
    if (total === 0) return [startId];
    const used = new Set();
    const walk = [startId];
    function dfs(node) {
      if (used.size >= total) return;
      const list = adj.get(node) || [];
      for (let i = 0; i < list.length; i++) {
        const step = list[i];
        if (used.has(step.idx)) continue;
        used.add(step.idx);
        walk.push(step.to);
        if (used.size >= total) return;
        dfs(step.to);
        if (used.size >= total) return;
        walk.push(node);
      }
    }
    dfs(startId);
    return walk;
  }
  function clearNavLayer() {
    if (mapRt.layers.nav) mapRt.layers.nav.clearLayers();
    mapRt.navLines = [];
    syncMarkerClasses();
  }
  function renderNavLayer() {
    if (!leafletMap || !mapRt.layers.nav) return;
    const layer = mapRt.layers.nav;
    layer.clearLayers();
    mapRt.navLines = [];
    if (!nav.active) { syncMarkerClasses(); return; }
    const col = state.mapPrefs.userColor;
    const addLine = (pts, opts) => {
      if (!pts || pts.length < 2) return;
      const outer = L.polyline(pts, Object.assign({ color: col, weight: 12, opacity: 0.22, lineCap: 'round', lineJoin: 'round', interactive: false }, opts || {})).addTo(layer);
      const core = L.polyline(pts, Object.assign({ color: col, weight: 4.5, opacity: 0.96, lineCap: 'round', lineJoin: 'round', interactive: false }, opts || {})).addTo(layer);
      mapRt.navLines.push(outer, core);
    };
    if (nav.phase === 'approach' && nav.approach && nav.approach.pts && nav.approach.pts.length >= 2) {
      addLine(nav.approach.pts, nav.approach.fallback ? { dashArray: '2 10' } : null);
    } else if (nav.phase === 'route' && nav.walk.length > 1) {
      const from = Math.max(0, Math.min(nav.walk.length - 1, nav.seg - 1));
      const pts = [];
      for (let i = from; i < nav.walk.length; i++) {
        const m = edMarker(nav.walk[i]);
        if (m) pts.push([m.lat, m.lng]);
      }
      addLine(pts, null);
    }
    syncMarkerClasses();
  }
  function updateNavHint() {
    if (!mapOpen || mapPage !== 1) { setHint(''); return; }
    if (!nav.active) { setHint(''); return; }
    const u = currentUser();
    if (nav.phase === 'pick') { setHint('Нажмите на метку, с которой начать маршрут'); return; }
    if (nav.phase === 'approach') {
      const st = edMarker(nav.startId);
      if (!nav.approach) { setHint('Строим маршрут…'); return; }
      setHint('До старта: ' + formatDist(st ? distM(u, st) : NaN));
      return;
    }
    if (nav.phase === 'route') {
      const tgt = edMarker(nav.walk[nav.seg]);
      if (!tgt) { setHint(''); return; }
      setHint('К метке ' + Math.min(nav.walk.length, nav.seg + 1) + ' из ' + nav.walk.length + ' · ' + formatDist(distM(u, tgt)));
    }
  }
  function panToUserSoon(lat, lng) {
    if (!leafletMap) return;
    const now = Date.now();
    if (now - nav.lastPan < 900) return;
    nav.lastPan = now;
    try { leafletMap.panTo([lat, lng], { animate: true, duration: 0.6, easeLinearity: 0.4 }); } catch (_) { try { leafletMap.panTo([lat, lng]); } catch (__) {} }
  }
  function enterRoutePhase() {
    nav.phase = 'route';
    nav.approach = null;
    nav.seg = 1;
    if (els.mapMode) els.mapMode.classList.remove('nav-pick');
    renderNavLayer();
    updateNavHint();
    if (leafletMap) {
      const u = currentUser();
      if (leafletMap.getZoom() < 16) mapSetView([u.lat, u.lng], 16, true);
      else { nav.lastPan = 0; panToUserSoon(u.lat, u.lng); }
    }
    onNavUserUpdate(mapUserLat(), mapUserLng());
  }
  function onNavUserUpdate(lat, lng) {
    if (!nav.active || !mapOpen || mapPage !== 1) return;
    if (nav.phase === 'pick') return;
    const u = { lat: lat, lng: lng };
    if (nav.phase === 'approach') {
      const st = edMarker(nav.startId);
      if (!st) { stopNav(); return; }
      if (distM(u, st) <= NAV_ARRIVE) { enterRoutePhase(); return; }
      updateNavHint();
      panToUserSoon(lat, lng);
      return;
    }
    if (nav.phase === 'route') {
      let guard = 0;
      while (nav.phase === 'route' && nav.seg < nav.walk.length && guard++ < nav.walk.length + 2) {
        const tgt = edMarker(nav.walk[nav.seg]);
        if (!tgt) { nav.seg++; continue; }
        if (distM(u, tgt) <= NAV_ARRIVE) { nav.seg++; continue; }
        break;
      }
      if (nav.phase !== 'route') return;
      if (nav.seg >= nav.walk.length) { finishNav(); return; }
      renderNavLayer();
      updateNavHint();
      panToUserSoon(lat, lng);
    }
  }
  function fetchFootRoute(from, to, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      let timer = 0;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      timer = setTimeout(() => { try { if (ctrl) ctrl.abort(); } catch (_) {} finish(null); }, timeoutMs || 6500);
      try {
        const url = OSRM_FOOT + from.lng.toFixed(6) + ',' + from.lat.toFixed(6) + ';' + to.lng.toFixed(6) + ',' + to.lat.toFixed(6) + '?overview=full&geometries=geojson&steps=false';
        fetch(url, ctrl ? { signal: ctrl.signal } : {}).then((r) => (r && r.ok ? r.json() : null)).then((d) => {
          const r0 = d && d.code === 'Ok' && d.routes && d.routes[0];
          const coords = r0 && r0.geometry && r0.geometry.coordinates;
          if (Array.isArray(coords) && coords.length >= 2) {
            const pts = [];
            for (const c of coords) {
              if (Array.isArray(c) && isFinite(c[0]) && isFinite(c[1])) pts.push([+c[1], +c[0]]);
            }
            finish(pts.length >= 2 ? pts : null);
          } else finish(null);
        }).catch(() => finish(null));
      } catch (_) { finish(null); }
    });
  }
  function endNavInternal() {
    nav.active = false; nav.phase = 'idle'; nav.startId = null; nav.walk = []; nav.seg = 0; nav.approach = null; nav.token++;
    clearNavLayer();
    if (els.mapMode) els.mapMode.classList.remove('nav-pick');
  }
  function stopNav() {
    if (!nav.active) return;
    const wasTool = mapTool;
    endNavInternal();
    if (wasTool === 'nav') setMapTool('pan');
    else updateToolHint();
  }
  function finishNav() {
    if (!nav.active) return;
    const u = currentUser();
    endNavInternal();
    toast('Маршрут пройден');
    setMapTool('pan');
    if (leafletMap) { nav.lastPan = 0; panToUserSoon(u.lat, u.lng); }
  }
  function startNavPick() {
    if (!leafletMap) return;
    if (mapEditor.edges.length === 0 || mapEditor.markers.length < 2) {
      toast('Сначала поставьте метки и соедините их пунктиром');
      applyTabSelection();
      resyncTabLater('sub', 0);
      return;
    }
    if (mapRt.editor) commitLabelEditor();
    stopConnectDrag();
    nav.active = true; nav.phase = 'pick'; nav.startId = null; nav.walk = []; nav.seg = 0; nav.approach = null; nav.token++; nav.lastPan = 0;
    clearNavLayer();
    setMapTool('nav');
    if (els.mapMode) els.mapMode.classList.add('nav-pick');
    updateToolHint();
  }
  function beginNav(startId) {
    if (!nav.active || nav.phase !== 'pick') return;
    const st = edMarker(startId);
    if (!st) return;
    const walk = buildWalk(startId);
    if (walk.length < 2) { toast('От этой метки нет пунктиров'); return; }
    nav.startId = startId;
    nav.walk = walk;
    nav.seg = 1;
    nav.approach = null;
    nav.lastPan = 0;
    const token = ++nav.token;
    if (els.mapMode) els.mapMode.classList.remove('nav-pick');
    const u = currentUser();
    const d = distM(u, st);
    if (leafletMap) {
      if (leafletMap.getZoom() < 16) mapSetView([u.lat, u.lng], 16, true); else panToUserSoon(u.lat, u.lng);
    }
    if (d > NAV_NEAR_START) {
      nav.phase = 'approach';
      renderNavLayer();
      updateNavHint();
      const from = { lat: u.lat, lng: u.lng };
      fetchFootRoute(from, st, 6500).then((pts) => {
        if (token !== nav.token || !nav.active || nav.phase !== 'approach') return;
        nav.approach = pts && pts.length >= 2
          ? { pts: pts, fallback: false }
          : { pts: [[from.lat, from.lng], [st.lat, st.lng]], fallback: true };
        renderNavLayer();
        updateNavHint();
        onNavUserUpdate(mapUserLat(), mapUserLng());
      });
    } else {
      enterRoutePhase();
    }
  }

  // ---------- режим «Карта»: открытие, закрытие, страницы ----------
  function setMapPage(n) {
    n = Math.max(1, Math.min(4, n | 0));
    if (n !== mapPage && mapPage === 1) autoSaveMap();
    if (n !== 1) {
      if (mapRt.editor) commitLabelEditor();
      if (nav.active) stopNav();
      stopConnectDrag();
      hideToast();
    }
    mapPage = n;
    if (els.mapMode) els.mapMode.dataset.page = String(n);
    if (els.mapPageSaved) els.mapPageSaved.hidden = n !== 2;
    if (els.mapPagePlan) els.mapPagePlan.hidden = n !== 3;
    if (els.mapPageSettings) els.mapPageSettings.hidden = n !== 4;
    if (n === 2) { renderSavedMaps(); if (els.mapPageSaved) els.mapPageSaved.scrollTop = 0; }
    else if (n === 3) { renderPlanPage(); if (els.mapPagePlan) els.mapPagePlan.scrollTop = 0; }
    else if (n === 4) { updateBasePreviews(); syncSettingsUI(); if (els.mapPageSettings) els.mapPageSettings.scrollTop = 0; }
    applyTabSelection();
    updateTimeChip();
    updateToolHint();
    if (n === 1) {
      requestAnimationFrame(() => {
        if (!mapOpen || mapPage !== 1 || !leafletMap) return;
        try { leafletMap.invalidateSize(false); } catch (_) {}
        drawTrashLayer();
        positionLabelEditor();
      });
    }
    requestAnimationFrame(() => { refreshMapGlass(); });
  }
  function openMapMode() {
    if (mapOpen) return;
    closePanels(); hideToast();
    if (mapRt.editor) cancelLabelEditor();
    nav.active = false; nav.phase = 'idle'; nav.token++; nav.walk = []; nav.seg = 0; nav.approach = null;
    mapOpen = true;
    mapPage = 1;
    mapTool = 'pan';
    mapRot.deg = 0;
    applyMapRotation();
    mapEditor = blankEditor();
    mapRt.connectFrom = null; mapRt.userMoved = false; mapRt.fitted = false;
    document.body.classList.add('map-open');
    els.mapMode.hidden = false;
    els.mapMode.dataset.page = '1';
    els.mapPageSaved.hidden = true;
    els.mapPagePlan.hidden = true;
    els.mapPageSettings.hidden = true;
    const ok = ensureLeaflet();
    startMapGeo();
    if (ok && leafletMap) {
      const c = mapUser.real && mapUser.lat != null ? { lat: mapUser.lat, lng: mapUser.lng } : mapFallbackCenter();
      mapSetView([c.lat, c.lng], mapUser.real ? 16 : 15, false);
    }
    setMapTool('pan');
    renderMapAll();
    if (ok && leafletMap) {
      try { leafletMap.invalidateSize(false); } catch (_) {}
      drawTrashLayer();
    }
    requestAnimationFrame(() => {
      if (!mapOpen) return;
      if (leafletMap) { try { leafletMap.invalidateSize(false); } catch (_) {} drawTrashLayer(); }
      refreshMapGlass();
    });
    if (!ok) toast('Не удалось загрузить карту');
  }
  function closeMapMode() {
    if (!mapOpen) return;
    if (mapRt.editor) commitLabelEditor();
    if (nav.active) endNavInternal();
    stopConnectDrag();
    if (mapPage === 1) autoSaveMap();
    stopMapGeo();
    hideToast();
    mapOpen = false;
    document.body.classList.remove('map-open');
    els.mapMode.hidden = true;
    mapRot.deg = 0;
    applyMapRotation();
    setHint('');
    clearPreview();
  }
  function fitMapToEditor() {
    if (!leafletMap) return;
    const pts = mapEditor.markers.map((m) => [m.lat, m.lng]);
    mapRt.fitted = true;
    mapRt.userMoved = false;
    if (!pts.length) {
      const c = mapUser.real && mapUser.lat != null ? { lat: mapUser.lat, lng: mapUser.lng } : mapFallbackCenter();
      mapSetView([c.lat, c.lng], mapUser.real ? 16 : 15, false);
      return;
    }
    if (pts.length === 1) { mapSetView(pts[0], 16, false); return; }
    mapProgrammatic(() => {
      try {
        leafletMap.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [30, 86], paddingBottomRight: [30, 172], maxZoom: 17, animate: false });
      } catch (_) {}
    });
  }

  // ---------- сохранение, загрузка, новая карта, генератор лучшего маршрута ----------
  function autoMapName() {
    const used = new Set(state.maps.map((m) => String(m.name || '').trim().toLowerCase()));
    let n = 1;
    while (used.has('карта ' + n)) n++;
    return 'карта ' + n;
  }
  function editorSnapshot() {
    const labels = {};
    Object.keys(mapEditor.labels).forEach((k) => {
      const t = cleanText(mapEditor.labels[k], MAP_LABEL_MAX);
      if (t && labelAnchor(k)) labels[k] = t;
    });
    return {
      markers: mapEditor.markers.map((m) => ({ id: m.id, lat: m.lat, lng: m.lng })),
      edges: mapEditor.edges.filter((e) => edMarker(e.a) && edMarker(e.b)).map((e) => ({ id: e.id, a: e.a, b: e.b })),
      labels: labels
    };
  }
  function saveCurrentMap() {
    if (!mapOpen || mapPage !== 1) return;
    if (mapRt.editor) commitLabelEditor();
    if (!mapEditor.markers.length) { toast('Сначала поставьте хотя бы одну метку'); return; }
    const snap = editorSnapshot();
    const now = Date.now();
    let sm = mapEditor.id ? state.maps.find((m) => m.id === mapEditor.id) : null;
    if (sm) {
      sm.markers = snap.markers; sm.edges = snap.edges; sm.labels = snap.labels; sm.updatedAt = now;
    } else {
      let id = mapUid('map');
      while (state.maps.some((m) => m.id === id)) id = mapUid('map');
      sm = { id: id, name: autoMapName(), createdAt: now, updatedAt: now, markers: snap.markers, edges: snap.edges, labels: snap.labels };
      state.maps.push(sm);
      mapEditor.id = sm.id;
    }
    mapEditor.name = sm.name;
    saveState();
    toast('Карта сохранена в «Мои карты»');
    setMapPage(2);
  }
  function editorSignature() { return JSON.stringify(editorSnapshot()); }
  function storedMapSignature(sm) {
    if (!sm) return '';
    return JSON.stringify({
      markers: (sm.markers || []).map((m) => ({ id: m.id, lat: m.lat, lng: m.lng })),
      edges: (sm.edges || []).map((e) => ({ id: e.id, a: e.a, b: e.b })),
      labels: sm.labels || {}
    });
  }
  // Автосохранение при выходе из вкладки карты: сохраняем только если есть
  // изменения и включён тумблер «Автосохранение карты при выходе».
  function autoSaveMap() {
    if (!mapOpen) return false;
    if (!state.mapPrefs || state.mapPrefs.autoSave === false) return false;
    if (!mapEditor.markers.length) return false;
    if (mapRt.editor) commitLabelEditor();
    const sig = editorSignature();
    const sm = mapEditor.id ? state.maps.find((m) => m.id === mapEditor.id) : null;
    if (sm && storedMapSignature(sm) === sig) return false;
    const snap = editorSnapshot();
    const now = Date.now();
    if (sm) {
      sm.markers = snap.markers; sm.edges = snap.edges; sm.labels = snap.labels; sm.updatedAt = now;
    } else {
      let id = mapUid('map');
      while (state.maps.some((m) => m.id === id)) id = mapUid('map');
      const nm = { id: id, name: autoMapName(), createdAt: now, updatedAt: now, markers: snap.markers, edges: snap.edges, labels: snap.labels };
      state.maps.push(nm);
      mapEditor.id = nm.id;
      mapEditor.name = nm.name;
    }
    saveState();
    toast('Карта автосохранена');
    return true;
  }
  function hideMapPages() {
    mapPage = 1;
    if (els.mapMode) els.mapMode.dataset.page = '1';
    els.mapPageSaved.hidden = true;
    els.mapPagePlan.hidden = true;
    els.mapPageSettings.hidden = true;
  }
  function openSavedMap(id) {
    const sm = state.maps.find((m) => m.id === id);
    if (!sm) return;
    if (mapRt.editor) commitLabelEditor();
    if (nav.active) endNavInternal();
    stopConnectDrag();
    closeRename();
    const wasPage = mapPage;
    mapEditor = copyEditor(sm);
    mapRt.connectFrom = null;
    mapTool = 'pan';
    hideMapPages();
    if (wasPage !== 1) hideToast();
    els.mapMode.dataset.tool = 'pan';
    applyTabSelection();
    renderMapAll();
    fitMapToEditor();
    updateToolHint();
    requestAnimationFrame(() => {
      if (!mapOpen || mapPage !== 1) return;
      if (leafletMap) { try { leafletMap.invalidateSize(false); } catch (_) {} drawTrashLayer(); positionLabelEditor(); }
      refreshMapGlass();
    });
  }
  function newDraft() {
    if (mapRt.editor) commitLabelEditor();
    if (nav.active) endNavInternal();
    stopConnectDrag();
    closeRename();
    if (mapPage === 1) autoSaveMap();
    const wasPage = mapPage;
    mapEditor = blankEditor();
    mapRt.connectFrom = null;
    mapTool = 'pan';
    mapRt.userMoved = false; mapRt.fitted = false;
    hideMapPages();
    if (wasPage !== 1) hideToast();
    els.mapMode.dataset.tool = 'pan';
    applyTabSelection();
    renderMapAll();
    const c = mapUser.real && mapUser.lat != null ? { lat: mapUser.lat, lng: mapUser.lng } : mapFallbackCenter();
    mapSetView([c.lat, c.lng], mapUser.real ? 16 : 15, false);
    updateToolHint();
    requestAnimationFrame(() => {
      if (!mapOpen || mapPage !== 1) return;
      if (leafletMap) { try { leafletMap.invalidateSize(false); } catch (_) {} drawTrashLayer(); }
      refreshMapGlass();
    });
  }
  function generateBestRoute() {
    const origin = (mapUser.real && mapUser.lat != null && mapUser.lng != null)
      ? { lat: mapUser.lat, lng: mapUser.lng }
      : (function () { const o = searchOrigin(); return { lat: o.lat, lng: o.lon }; })();
    if (state.mapPrefs && state.mapPrefs.trashView === 'none') {
      toast('Мусорки скрыты — включите их отображение в настройках');
      return;
    }
    const pool = [];
    for (const it of baseItems) {
      if (!it || typeof it.lat !== 'number' || typeof it.lon !== 'number') continue;
      if (!isFinite(it.lat) || !isFinite(it.lon)) continue;
      if (!trashVisible(it)) continue;
      pool.push({ lat: it.lat, lng: it.lon, d: distKm(origin.lat, origin.lng, it.lat, it.lon), address: cleanText(it.address || '', MAP_LABEL_MAX) });
    }
    if (pool.length < 2) { toast('Недостаточно мусорок для маршрута'); return; }
    pool.sort((a, b) => a.d - b.d);
    const rest = pool.slice(0, Math.min(NAV_WAYPOINTS, pool.length));
    const order = [];
    let cur = origin;
    while (rest.length) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < rest.length; i++) {
        const d = distKm(cur.lat, cur.lng, rest[i].lat, rest[i].lng);
        if (d < bd) { bd = d; bi = i; }
      }
      cur = rest.splice(bi, 1)[0];
      order.push(cur);
    }
    // 2-opt: убираем самопересечения и длинные перескоки
    const n = order.length;
    for (let pass = 0; pass < 60; pass++) {
      let improved = false;
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = i === 0 ? origin : order[i - 1];
          const b = order[i], c = order[j];
          const dNext = j + 1 < n ? order[j + 1] : null;
          const before = distKm(a.lat, a.lng, b.lat, b.lng) + (dNext ? distKm(c.lat, c.lng, dNext.lat, dNext.lng) : 0);
          const after = distKm(a.lat, a.lng, c.lat, c.lng) + (dNext ? distKm(b.lat, b.lng, dNext.lat, dNext.lng) : 0);
          if (after + 1e-9 < before) {
            let lo = i, hi = j;
            while (lo < hi) { const tmp = order[lo]; order[lo] = order[hi]; order[hi] = tmp; lo++; hi--; }
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
    const now = Date.now();
    const stamp = now.toString(36) + Math.random().toString(36).slice(2, 5);
    const markers = [], edges = [], labels = {};
    order.forEach((p, i) => {
      const mid = 'g' + i.toString(36) + stamp;
      markers.push({ id: mid, lat: Math.round(p.lat * 1e7) / 1e7, lng: Math.round(p.lng * 1e7) / 1e7 });
      if (p.address) labels['m:' + mid] = p.address;
    });
    for (let i = 0; i < markers.length - 1; i++) {
      edges.push({ id: 'ge' + i.toString(36) + stamp, a: markers[i].id, b: markers[i + 1].id });
    }
    let id = mapUid('map');
    while (state.maps.some((m) => m.id === id)) id = mapUid('map');
    const sm = { id: id, name: autoMapName(), createdAt: now, updatedAt: now, markers: markers, edges: edges, labels: labels };
    state.maps.push(sm);
    saveState();
    openSavedMap(sm.id);
    toast('Лучший маршрут: ' + markers.length + ' ' + plural(markers.length, 'мусорка', 'мусорки', 'мусорок') + ' и ' + edges.length + ' ' + plural(edges.length, 'пунктир', 'пунктира', 'пунктиров'));
  }
  function onGenerateClick() {
    const btn = els.mapGenerateBtn;
    if (!btn || btn.classList.contains('is-busy')) return;
    const span = btn.querySelector('span');
    const old = span ? span.textContent : '';
    btn.classList.add('is-busy');
    if (span) span.textContent = 'Подбираем маршрут…';
    setTimeout(() => {
      try { generateBestRoute(); } catch (_) { toast('Не удалось построить маршрут'); }
      btn.classList.remove('is-busy');
      if (span) span.textContent = old;
    }, 50);
  }

  // ---------- страница 2: мои карты ----------
  function mapsWord(n) { return n + ' ' + plural(n, 'карта', 'карты', 'карт'); }
  function markersWord(n) { return n + ' ' + plural(n, 'метка', 'метки', 'меток'); }
  function edgesWord(n) { return n + ' ' + plural(n, 'пунктир', 'пунктира', 'пунктиров'); }
  function todayLocal() { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() }; }
  function planDayDiff(dateStr) {
    const y = +dateStr.slice(0, 4), m = +dateStr.slice(5, 7), d = +dateStr.slice(8, 10);
    const t = todayLocal();
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(t.y, t.m, t.d)) / DAY);
  }
  function formatPlanDate(dateStr) {
    if (!validPlanDate(dateStr)) return '';
    const y = +dateStr.slice(0, 4), m = +dateStr.slice(5, 7), d = +dateStr.slice(8, 10);
    return d + ' ' + MONTHS_GEN[m - 1] + ' ' + y;
  }
  function planRelative(dateStr) {
    const diff = planDayDiff(dateStr);
    if (diff < 0) return 'просрочено';
    if (diff === 0) return 'сегодня';
    if (diff === 1) return 'завтра';
    return 'через ' + diff + ' ' + plural(diff, 'день', 'дня', 'дней');
  }
  function planById(mapId) {
    for (const p of state.plans) if (p.mapId === mapId) return p;
    return null;
  }
  function renderSavedMaps() {
    if (!els.mapsList) return;
    const maps = state.maps || [];
    els.mapsSub.textContent = maps.length ? mapsWord(maps.length) + ' · маршруты и метки' : 'Сохранённые маршруты и метки';
    els.mapsList.replaceChildren();
    if (mapRt.renaming) { mapRt.renaming = null; }
    if (!maps.length) {
      if (els.mapsEmpty) {
        fillEmpty(els.mapsEmpty, {
          icon: MAP_IC.emptyMaps,
          title: 'Пока нет сохранённых карт',
          text: 'Поставьте метки, соедините их пунктиром и нажмите «Сохранить» — карта появится здесь.'
        });
        els.mapsEmpty.hidden = false;
      }
      return;
    }
    els.mapsEmpty.hidden = true;
    const frag = document.createDocumentFragment();
    maps.forEach((m) => {
      const card = document.createElement('article');
      card.className = 'saved-map';
      card.dataset.mapId = m.id;
      const main = document.createElement('div');
      main.className = 'saved-map-main';
      main.setAttribute('role', 'button'); main.tabIndex = 0;
      main.setAttribute('aria-label', 'Открыть карту ' + m.name);
      const nm = document.createElement('div'); nm.className = 'saved-map-name'; nm.textContent = m.name;
      const meta = document.createElement('div'); meta.className = 'saved-map-meta';
      meta.textContent = markersWord(m.markers.length) + ' · ' + edgesWord(m.edges.length);
      main.append(nm, meta);
      const pl = planById(m.id);
      if (pl) {
        const diff = planDayDiff(pl.date);
        const pr = document.createElement('div');
        pr.className = 'saved-map-plan' + (diff < 0 ? ' is-overdue' : diff === 0 ? ' is-today' : '');
        pr.innerHTML = MAP_IC.cal;
        const sp = document.createElement('span');
        sp.textContent = 'Напоминание: ' + formatPlanDate(pl.date) + (pl.time ? ' · ' + pl.time : '') + (diff === 0 ? ' · сегодня' : diff === 1 ? ' · завтра' : diff < 0 ? ' · просрочено' : '');
        pr.appendChild(sp);
        main.appendChild(pr);
      }
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'saved-map-edit'; edit.dataset.act = 'rename';
      edit.setAttribute('aria-label', 'Переименовать карту ' + m.name); edit.title = 'Переименовать';
      edit.innerHTML = MAP_IC.pencil;
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'saved-map-edit saved-map-del'; del.dataset.act = 'delete';
      del.setAttribute('aria-label', 'Удалить карту ' + m.name); del.title = 'Удалить';
      del.innerHTML = MAP_IC.trash;
      card.append(main, edit, del);
      frag.appendChild(card);
    });
    els.mapsList.appendChild(frag);
  }
  function closeRename() {
    const r = mapRt.renaming;
    if (!r) return;
    r.done = true; mapRt.renaming = null;
    if (r.form && r.form.parentNode) r.form.parentNode.removeChild(r.form);
    if (r.card) r.card.classList.remove('is-editing');
  }
  function deleteSavedMap(id) {
    const idx = state.maps.findIndex((m) => m.id === id);
    if (idx < 0) return;
    if (mapRt.renaming) closeRename();
    const removed = state.maps[idx];
    const removedPlans = state.plans.filter((p) => p.mapId === id);
    state.maps.splice(idx, 1);
    state.plans = state.plans.filter((p) => p.mapId !== id);
    if (mapEditor.id === id) mapEditor.id = null;
    saveState();
    renderSavedMaps();
    if (mapPage === 3) renderPlanPage();
    toast('Карта «' + removed.name + '» удалена', {
      actionLabel: 'Отменить',
      onAction: () => {
        if (!state.maps.some((m) => m.id === removed.id)) state.maps.splice(Math.min(idx, state.maps.length), 0, removed);
        removedPlans.forEach((p) => { if (!state.plans.some((x) => x.mapId === p.mapId)) state.plans.push(p); });
        saveState();
        renderSavedMaps();
        if (mapPage === 3) renderPlanPage();
        toast('Карта восстановлена');
      }
    });
  }
  function startRenameMap(card) {
    if (!card || card.classList.contains('is-editing')) return;
    const id = card.dataset.mapId;
    const sm = state.maps.find((m) => m.id === id);
    if (!sm) return;
    closeRename();
    card.classList.add('is-editing');
    const form = document.createElement('div'); form.className = 'rename-form';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.className = 'rename-input'; inp.maxLength = MAP_NAME_MAX; inp.value = sm.name;
    inp.setAttribute('aria-label', 'Новое имя карты'); inp.autocomplete = 'off'; inp.spellcheck = false;
    const ok = document.createElement('button');
    ok.type = 'button'; ok.className = 'saved-map-edit rename-ok'; ok.setAttribute('aria-label', 'Сохранить имя'); ok.title = 'Сохранить';
    ok.innerHTML = IC.check;
    form.append(inp, ok);
    card.appendChild(form);
    const r = { card: card, id: id, form: form, input: inp, done: false };
    mapRt.renaming = r;
    const finish = (save) => {
      if (r.done) return;
      r.done = true;
      if (mapRt.renaming === r) mapRt.renaming = null;
      const next = cleanText(inp.value, MAP_NAME_MAX);
      if (save && next && next !== sm.name) {
        sm.name = next; sm.updatedAt = Date.now();
        if (mapEditor.id === sm.id) mapEditor.name = next;
        saveState();
        toast('Карта переименована');
      }
      renderSavedMaps();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    inp.addEventListener('blur', () => { setTimeout(() => { finish(true); }, 0); });
    ok.addEventListener('mousedown', (e) => { e.preventDefault(); });
    ok.addEventListener('click', (e) => { e.preventDefault(); finish(true); });
    try { inp.focus({ preventScroll: true }); inp.select(); } catch (_) {}
  }

  // ---------- страница 3: план и напоминания ----------
  function renderPlanPage() {
    if (!els.planMaps) return;
    const maps = state.maps || [];
    const byId = new Map(maps.map((m) => [m.id, m]));
    const plans = (state.plans || []).filter((p) => byId.has(p.mapId)).slice().sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
    els.planUpcoming.replaceChildren();
    els.planMaps.replaceChildren();
    if (!maps.length) {
      els.planUpcoming.hidden = true; els.planMaps.hidden = true;
      if (els.planEmpty) {
        fillEmpty(els.planEmpty, {
          icon: MAP_IC.emptyPlan,
          title: 'Пока нечего планировать',
          text: 'Сохраните карту с метками на вкладке с карандашом — здесь можно будет поставить дату, когда её пройти.'
        });
        els.planEmpty.hidden = false;
      }
      return;
    }
    els.planEmpty.hidden = true;
    els.planUpcoming.hidden = false; els.planMaps.hidden = false;
    if (plans.length) {
      const title = document.createElement('div'); title.className = 'plan-upcoming-title'; title.textContent = 'Ближайшие напоминания';
      els.planUpcoming.appendChild(title);
      plans.forEach((p) => {
        const m = byId.get(p.mapId);
        const diff = planDayDiff(p.date);
        const card = document.createElement('div');
        card.className = 'plan-card' + (diff < 0 ? ' is-overdue' : diff === 0 ? ' is-today' : '');
        card.setAttribute('role', 'button'); card.tabIndex = 0;
        card.dataset.mapId = m.id;
        card.setAttribute('aria-label', 'Открыть карту ' + m.name + ', напоминание ' + formatPlanDate(p.date));
        const badge = document.createElement('div'); badge.className = 'plan-badge';
        const day = document.createElement('span'); day.className = 'plan-badge-day'; day.textContent = String(+p.date.slice(8, 10));
        const mon = document.createElement('span'); mon.className = 'plan-badge-mon'; mon.textContent = MONTHS_SHORT[+p.date.slice(5, 7) - 1] || '';
        badge.append(day, mon);
        const info = document.createElement('div'); info.className = 'plan-info';
        const nm = document.createElement('div'); nm.className = 'plan-name'; nm.textContent = m.name;
        const when = document.createElement('div'); when.className = 'plan-when';
        when.textContent = formatPlanDate(p.date) + (p.time ? ' · ' + p.time : '') + ' · ' + planRelative(p.date);
        info.append(nm, when);
        card.append(badge, info);
        els.planUpcoming.appendChild(card);
      });
    }
    const frag = document.createDocumentFragment();
    maps.forEach((m) => {
      const pl = planById(m.id);
      const row = document.createElement('div'); row.className = 'plan-map-row'; row.dataset.mapId = m.id;
      const info = document.createElement('div'); info.className = 'plan-map-info';
      const nm = document.createElement('div'); nm.className = 'plan-map-name'; nm.textContent = m.name;
      const note = document.createElement('div'); note.className = 'plan-map-note' + (pl ? ' has-plan' : '');
      note.textContent = pl
        ? 'Напоминание: ' + formatPlanDate(pl.date) + (pl.time ? ' · ' + pl.time : '') + ' · ' + planRelative(pl.date)
        : 'Без напоминания';
      info.append(nm, note);
      const inputs = document.createElement('div'); inputs.className = 'plan-when-inputs';
      const inp = document.createElement('input');
      inp.type = 'date'; inp.className = 'plan-date'; inp.dataset.mapId = m.id;
      inp.value = pl ? pl.date : '';
      inp.setAttribute('aria-label', 'Дата напоминания для карты ' + m.name);
      const tinp = document.createElement('input');
      tinp.type = 'time'; tinp.className = 'plan-time'; tinp.dataset.mapId = m.id;
      tinp.value = pl && pl.time ? pl.time : '';
      tinp.disabled = !pl;
      tinp.setAttribute('aria-label', 'Время напоминания для карты ' + m.name);
      inputs.append(inp, tinp);
      row.append(info, inputs);
      frag.appendChild(row);
    });
    els.planMaps.appendChild(frag);
  }
  function setPlanForMap(mapId, dateStr) {
    const sm = state.maps.find((m) => m.id === mapId);
    if (!sm) { renderPlanPage(); return; }
    const cur = planById(mapId);
    if (!dateStr) {
      if (cur) { state.plans = state.plans.filter((p) => p.mapId !== mapId); saveState(); }
      toast('Напоминание убрано');
      renderPlanPage(); renderSavedMaps();
      return;
    }
    if (!validPlanDate(dateStr)) { renderPlanPage(); return; }
    if (cur) {
      if (cur.date !== dateStr) { cur.date = dateStr; cur.createdAt = Date.now(); saveState(); }
      else { renderPlanPage(); return; }
    } else {
      state.plans.push({ id: mapUid('pl'), mapId: mapId, date: dateStr, time: '', createdAt: Date.now() });
      saveState();
    }
    toast('Напоминание: ' + formatPlanDate(dateStr));
    renderPlanPage(); renderSavedMaps();
  }
  function setPlanTimeForMap(mapId, timeStr) {
    const cur = planById(mapId);
    if (!cur) { renderPlanPage(); return; }
    const t = validPlanTime(timeStr) ? timeStr : '';
    if ((cur.time || '') === t) { renderPlanPage(); return; }
    cur.time = t; cur.createdAt = Date.now();
    saveState();
    renderPlanPage(); renderSavedMaps();
  }

  // ======================= события =======================
  function bindSwitch(inp, handler) {
    if (!inp) return;
    inp.addEventListener('change', () => {
      if (syncingSwitches) return;
      handler(inp.checked);
    });
  }
  function handleEmptyAct(act) {
    if (act === 'reset-filters') {
      closePanels();
      resetDistricts();
    } else if (act === 'search') {
      runSearch();
    } else if (act === 'go-search') {
      goToView(0);
    } else if (act === 'period-all') {
      state.prefs.periods = ['all'];
      saveState();
      syncSwitchInputs();
      renderViewed();
    }
  }
  function onDocClick(e) {
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    const actBtn = t.closest('[data-act]');
    if (actBtn) {
      const card = actBtn.closest('.card');
      if (card) { handleAct(actBtn.dataset.act, card.dataset.id); return; }
    }
    const emptyBtn = t.closest('[data-empty-act]');
    if (emptyBtn) { handleEmptyAct(emptyBtn.dataset.emptyAct); return; }
    if (t.closest('.toast')) return;
    if (!t.closest('#filters') && !t.closest('.cta-row')) closePanels();
  }

  // Во время перелёта капли liquid-glass показывает под ней снимок иконок, снятый в момент
  // нажатия (ещё со старым выбором). Переснимаем его, чтобы выбранная иконка была залитой
  // уже в полёте, а не только после остановки.
  function refreshDockInk() {
    if (!window.LiquidGlass || !LiquidGlass.glass || typeof LiquidGlass.glass.get !== 'function') return;
    try {
      const ctl = LiquidGlass.glass.get(els.dock);
      if (!ctl || !ctl.drop || typeof ctl.print !== 'function' || !ctl.ink) return;
      if (ctl.el.dataset.lgLive !== '') return;
      ctl.stale = true;
      ctl.print();
      ctl.drop.printed(true);
    } catch (_) { /* не критично для работы */ }
  }

  // ======================= Full / Lite: режимы liquid-glass =======================
  // Full — полный liquid-glass (по умолчанию); Lite снимает контроллеры
  // библиотеки (капля и преломление панели, стеклянные переключатели) — остаётся
  // статичное оформление из styles.css. Переключатель в правом верхнем углу
  // каждого раздела; выбор можно перетягивать пальцем между двумя капсулами.
  function applyLiteMode() {
    const lite = !!(state && state.prefs && state.prefs.lite);
    const full = !lite;
    const root = document.documentElement.classList;
    root.toggle('full', full);
    root.toggle('lite', lite);
    const glassOff = lite;
    root.toggle('no-glass', glassOff || !window.LiquidGlass);
    const lg = window.LiquidGlass;
    if (lg && lg.glass) {
      $$('[data-glass]').forEach((el) => {
        try {
          if (glassOff) {
            if (typeof lg.glass.remove === 'function') lg.glass.remove(el);
          } else if (typeof lg.glass.get === 'function' && !lg.glass.get(el)) {
            lg.glass(el);
          }
        } catch (_) { /* библиотека ещё не готова */ }
      });
    }
    syncLiteButtons();
    if (mapOpen) requestAnimationFrame(() => { refreshMapGlass(); });
  }
  function syncLiteButtons() {
    const lite = !!(state && state.prefs && state.prefs.lite);
    const full = !lite;
    const liteTitle = lite ? 'Lite включён — вернуть эффекты Liquid Glass' : 'Lite — выключить эффекты Liquid Glass';
    els.liteBtns.forEach((b) => {
      b.setAttribute('aria-pressed', lite ? 'true' : 'false');
      b.title = liteTitle;
    });
    if (els.fullBtns) els.fullBtns.forEach((b) => {
      b.setAttribute('aria-pressed', full ? 'true' : 'false');
      b.title = full ? 'Full включён — эффекты Liquid Glass включены' : 'Full — включить эффекты Liquid Glass';
    });
  }
  function setLiteMode(on) {
    state.prefs.lite = !!on;
    applyLiteMode();
    saveState();
  }
  function setFullMode() {
    if (!state.prefs.lite) { syncLiteButtons(); return; }
    state.prefs.lite = false;
    applyLiteMode();
    saveState();
  }
  // Перетягивание выбора между «Full» и «Lite»: палец/мышь ведут капсулу,
  // режим переключается, как только указатель оказывается над другой кнопкой.
  function wireModeSeg(seg) {
    if (!seg) return;
    let active = false, moved = false, sx = 0, sy = 0, downBtn = null;
    const btnAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el || !el.closest) return null;
      const b = el.closest('.mode-btn');
      return b && seg.contains(b) ? b : null;
    };
    const applyBtn = (b) => {
      if (!b) return;
      if (b.classList.contains('full-btn')) { if (state.prefs.lite) setFullMode(); }
      else if (b.classList.contains('lite-btn')) { if (!state.prefs.lite) setLiteMode(true); }
    };
    const toggleBtn = (b) => {
      if (!b) return;
      if (b.classList.contains('full-btn')) setFullMode();
      else setLiteMode(!state.prefs.lite);
    };
    seg.addEventListener('pointerdown', (e) => {
      if (typeof e.button === 'number' && e.button !== 0) return;
      active = true; moved = false; sx = e.clientX; sy = e.clientY;
      // setPointerCapture перенаправляет click на сам seg, поэтому нажатую кнопку
      // запоминаем сразу и обрабатываем короткий тап в pointerup.
      const t = e.target && e.target.closest ? e.target.closest('.mode-btn') : null;
      downBtn = t && seg.contains(t) ? t : null;
      seg.dataset.dragClick = '';
      try { seg.setPointerCapture(e.pointerId); } catch (_) {}
    });
    seg.addEventListener('pointermove', (e) => {
      if (!active) return;
      if (!moved && Math.hypot(e.clientX - sx, e.clientY - sy) > 6) moved = true;
      if (!moved) return;
      const b = btnAt(e.clientX, e.clientY);
      if (b) { applyBtn(b); seg.dataset.dragClick = '1'; }
    });
    const finish = (e) => {
      if (!active) return;
      const wasMoved = moved;
      const btn = downBtn;
      active = false; downBtn = null;
      if (e && e.type === 'pointercancel') { seg.dataset.dragClick = '1'; return; }
      if (!wasMoved && btn) {
        toggleBtn(btn);
        seg.dataset.dragClick = '1';
      }
    };
    seg.addEventListener('pointerup', finish);
    seg.addEventListener('pointercancel', finish);
    seg.addEventListener('click', (e) => {
      if (seg.dataset.dragClick === '1') {
        seg.dataset.dragClick = '';
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // клавиатурная активация (Enter/Space) без pointer-событий
      const t = e.target;
      const b = t && t.closest ? t.closest('.mode-btn') : null;
      if (!b || !seg.contains(b)) return;
      toggleBtn(b);
    });
  }

  function wireMapEvents() {
    if (!els.mapMode) return;
    els.mapOpenBtn.addEventListener('click', openMapMode);
    els.mapExit.addEventListener('click', closeMapMode);

    // верхняя полоска инструментов
    els.mapTools.forEach((b) => b.addEventListener('click', () => { onTopToolClick(b.dataset.tool); }));
    // нижняя строка: пальчик / play
    els.mapSubs.forEach((b) => b.addEventListener('click', () => { onSubClick(b.dataset.sub); }));
    // нижний док: страницы 1–4
    els.mapDockItems.forEach((b) => b.addEventListener('click', () => {
      const n = +b.dataset.mpage || 1;
      if (n === mapPage) { applyTabSelection(); return; }
      setMapPage(n);
    }));
    els.mapSave.addEventListener('click', saveCurrentMap);

    // страница 2: мои карты
    els.mapNewBtn.addEventListener('click', newDraft);
    if (els.planAddRoute) els.planAddRoute.addEventListener('click', () => {
      newDraft();
      toast('Поставьте метки и нажмите «Сохранить» — маршрут появится в плане');
    });
    els.mapGenerateBtn.addEventListener('click', onGenerateClick);
    els.mapsList.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      const card = t.closest('.saved-map');
      if (!card) return;
      if (t.closest('.saved-map-del')) { e.preventDefault(); deleteSavedMap(card.dataset.mapId); return; }
      if (t.closest('.saved-map-edit')) { e.preventDefault(); startRenameMap(card); return; }
      if (t.closest('.saved-map-main')) openSavedMap(card.dataset.mapId);
    });
    els.mapsList.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target;
      if (!t || !t.classList || !t.classList.contains('saved-map-main')) return;
      e.preventDefault();
      const card = t.closest('.saved-map');
      if (card) openSavedMap(card.dataset.mapId);
    });

    // страница 3: план
    els.planUpcoming.addEventListener('click', (e) => {
      const card = e.target && e.target.closest ? e.target.closest('.plan-card') : null;
      if (card) openSavedMap(card.dataset.mapId);
    });
    els.planUpcoming.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target && e.target.closest ? e.target.closest('.plan-card') : null;
      if (card) { e.preventDefault(); openSavedMap(card.dataset.mapId); }
    });
    els.planMaps.addEventListener('change', (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      const tinp = t.closest('.plan-time');
      if (tinp) { setPlanTimeForMap(tinp.dataset.mapId, tinp.value); return; }
      const inp = t.closest('.plan-date');
      if (inp) setPlanForMap(inp.dataset.mapId, inp.value);
    });

    // страница 4: настройки
    els.mapBaseSeg.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.seg-btn[data-base]') : null;
      if (b) setMapPref('base', b.dataset.base);
    });
    els.mapBaseSeg.addEventListener('glass:change', (e) => {
      const b = e.detail && e.detail.item;
      if (b && b.dataset && b.dataset.base) setMapPref('base', b.dataset.base);
    });
    if (els.mapTrashOpts) els.mapTrashOpts.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.trash-opt[data-trash]') : null;
      if (b) setMapPref('trashView', b.dataset.trash);
    });
    if (els.mapShapeSeg) els.mapShapeSeg.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.seg-btn[data-shape]') : null;
      if (b) setMapPref('markerShape', b.dataset.shape);
    });
    if (els.glowInputs) els.glowInputs.forEach((inp) => {
      inp.addEventListener('input', () => setMapPref(glowKeyOf(inp), inp.value));
      inp.addEventListener('change', () => setMapPref(glowKeyOf(inp), inp.value));
    });
    bindSwitch(els.swMaptime, (on) => setMapPref('showTime', on));
    bindSwitch(els.swMapheading, (on) => setMapPref('showHeading', on));
    bindSwitch(els.swEl, (on) => setMapPref('elOn', on));
    bindSwitch(els.swPaper, (on) => setMapPref('paperOn', on));
    bindSwitch(els.swMapautosave, (on) => setMapPref('autoSave', on));

    // поле ввода подписи
    els.mapLabelInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commitLabelEditor(); }
      else if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); e.stopPropagation(); cancelLabelEditor(); }
    });
    els.mapLabelInput.addEventListener('blur', () => { if (mapRt.editor) commitLabelEditor(); });

    // поворот карты двумя пальцами (зум остаётся за Leaflet)
    if (els.mapCanvas) {
      els.mapCanvas.addEventListener('touchstart', onMapTouchStart, { passive: true, capture: true });
      els.mapCanvas.addEventListener('touchmove', onMapTouchMove, { passive: false, capture: true });
      els.mapCanvas.addEventListener('touchend', onMapTouchEnd, { passive: true, capture: true });
      els.mapCanvas.addEventListener('touchcancel', onMapTouchEnd, { passive: true, capture: true });
      // панорамирование одним пальцем/мышью при повёрнутой карте
      els.mapCanvas.addEventListener('pointerdown', onMapPointerDown);
      window.addEventListener('pointermove', onMapPointerMove, true);
      window.addEventListener('pointerup', onMapPointerUp, true);
      window.addEventListener('pointercancel', onMapPointerUp, true);
    }

    // изменение размера окна / экранной клавиатуры
    window.addEventListener('resize', () => {
      if (!mapOpen) return;
      if (mapRotActive()) { applyMapRotation(); return; }
      if (leafletMap) { try { leafletMap.invalidateSize(false); } catch (_) {} drawTrashLayer(); }
      positionLabelEditor();
    });
    if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
      window.visualViewport.addEventListener('resize', () => { if (mapOpen) positionLabelEditor(); });
    }
  }

  function wireEvents() {
    if (wired) return;
    wired = true;
    els.modeSegs.forEach(wireModeSeg);
    els.searchBtn.addEventListener('click', () => { runSearch(); });
    els.sortBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePanel('sort'); });
    els.sortPanel.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.opt-sort') : null;
      if (b) selectSort(b.dataset.sort);
    });
    els.cityBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePanel('city'); });
    els.districtBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePanel('district'); });
    els.distDone.addEventListener('click', () => closePanels());
    els.distReset.addEventListener('click', (e) => { e.stopPropagation(); resetDistricts(); });
    els.cityPanel.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.opt-city') : null;
      if (b) selectCity(b.dataset.city);
    });
    els.districtList.addEventListener('change', (e) => {
      const inp = e.target && e.target.closest ? e.target.closest('input[data-kind]') : null;
      if (inp) onDistrictChange(inp);
    });

    // «Показать ещё» + автоподгрузка при приближении к концу списка
    els.loadMore.addEventListener('click', () => { renderBatch(); });
    if (typeof IntersectionObserver === 'function' && els.loadMoreWrap) {
      search.observer = new IntersectionObserver((entries) => {
        for (const en of entries) {
          if (en.isIntersecting && hasMore()) renderBatch();
        }
      }, { rootMargin: '700px 0px' });
      search.observer.observe(els.loadMoreWrap);
    }

    els.tabs.forEach((tab, i) => tab.addEventListener('click', () => showView(i)));
    els.dock.addEventListener('glass:change', (e) => {
      if (e.detail && typeof e.detail.index === 'number') showView(e.detail.index);
      refreshDockInk();
    });

    bindSwitch(els.swFavfirst, (on) => {
      state.prefs.favFirst = !!on;
      saveState();
      markSearchDirty();
    });
    bindSwitch(els.swHideterrible, (on) => {
      state.prefs.hideTerrible = !!on;
      saveState();
      applyHideTerrible(!!on);
      markSearchDirty();
    });
    bindSwitch(els.swOnlycity, (on) => {
      state.prefs.onlyCity = !!on;
      saveState();
      markSearchDirty();
    });
    els.periodInputs.forEach((inp) => {
      bindSwitch(inp, () => {
        state.prefs.periods = PERIODS.filter((p) => { const i = periodInput(p); return i && i.checked; });
        saveState();
        renderViewed();
      });
    });

    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || e.key === 'Esc') {
        if (mapOpen) {
          if (mapRt.editor) { cancelLabelEditor(); return; }
          if (nav.active) { stopNav(); return; }
          if (mapTool !== 'pan') { setMapTool('pan'); resyncTabLater('sub', 0); return; }
        }
        if (closePanels()) return;
        hideToast();
      }
    });
    window.addEventListener('pagehide', () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; postState(); }
    });
    wireMapEvents();
  }

  // ======================= загрузка и запуск =======================
  function rebuildCatalog() {
    cityMap = new Map();
    (meta.cities || []).forEach((c) => cityMap.set(c.id, c));
    catalog = new Map();
    baseItems.forEach((it) => { if (it && it.id) catalog.set(it.id, it); });
  }
  function loadLocal() {
    state = normalizeState(readLS(LS_STATE, null));
  }
  function loadCatalogFromWindow() {
    const data = window.MUSOR_DATA;
    if (!data || !data.meta || !Array.isArray(data.items)) return false;
    meta = data.meta;
    baseItems = data.items.slice();
    rebuildCatalog();
    return true;
  }
  function loadInit() {
    if (loadCatalogFromWindow()) {
      counts = {};
      (meta.cities || []).forEach((c) => { counts[c.id] = countBase(c.id); });
      return Promise.resolve();
    }
    return fetch('api/init', { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error('init'); return r.json(); })
      .then((d) => {
        meta = (d && d.meta) || { cities: [] };
        counts = (d && d.counts) || {};
        return fetch('data/places.json', { cache: 'no-store' });
      })
      .then((r) => { if (!r.ok) throw new Error('places'); return r.json(); })
      .then((d) => { baseItems = (d && d.items) || []; rebuildCatalog(); })
      .catch(() => { if (!meta.cities) meta = { cities: [] }; rebuildCatalog(); });
  }
  function fetchServerState() {
    if (typeof window.fetch !== 'function') return Promise.resolve(null);
    return fetch('api/state', { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) return null;
        return r.json().then(
          (d) => { if (d && typeof d === 'object') { serverMode = true; return d; } return null; },
          () => null
        );
      })
      .catch(() => null);
  }
  function finishInit() {
    sanitizePrefs();
    writeLS(LS_STATE, state);
    updateFilterLabels();
    updateSortLabel();
    syncSortPanelSelection();
    buildCityPanel();
    buildDistrictPanel();
    syncSwitchInputs();
    applyLiteMode(!!state.prefs.lite);
    buildSettingsUI();
    applyMapPrefs({ forceBase: true });
    syncSettingsUI();
    wireEvents();
    updateMore();
  }
  function init() {
    cacheEls();
    if (!window.LiquidGlass) document.documentElement.classList.add('no-glass');
    loadLocal();
    applyLiteMode(!!state.prefs.lite);
    loadGeoCache();
    loadInit().then(() => {
      sanitizePrefs();
      return fetchServerState();
    }).then((remote) => {
      if (remote && typeof remote === 'object') {
        const rs = normalizeState(remote);
        if ((rs.updatedAt || 0) > (state.updatedAt || 0)) {
          state = rs;
          sanitizePrefs();
          writeLS(LS_STATE, state);
          applyLiteMode(!!state.prefs.lite);
        } else if ((state.updatedAt || 0) > (rs.updatedAt || 0)) {
          postState();
        }
      }
    }).catch(() => {}).then(finishInit);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
