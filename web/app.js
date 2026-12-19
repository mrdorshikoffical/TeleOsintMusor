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
  function freshState() {
    return { favorites: [], terrible: [], interacted: [], viewed: {}, prefs: defaultPrefs(), updatedAt: 0 };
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
      'terrible-grid', 'terrible-empty', 'terrible-sub', 'sw-favfirst', 'sw-hideterrible', 'sw-onlycity', 'dock', 'toast'];
    ids.forEach((id) => { els[camel(id)] = document.getElementById(id); });
    els.views = VIEW_IDS.map((id) => document.getElementById(id));
    // только исходные кнопки панели: библиотека liquid-glass добавляет внутрь #dock свои клоны
    els.tabs = $$('#dock > .dock-item');
    els.periodInputs = $$('.period-panel input[data-period]');
    els.sortOptions = $$('.opt-sort', els.sortPanel);
    els.liteBtns = $$('.lite-btn');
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

  // ======================= Lite: выключение эффектов liquid-glass =======================
  // Кнопка Lite в правом верхнем углу каждого раздела снимает контроллеры библиотеки
  // (капля и преломление панели, стеклянные переключатели) — остаётся статичное
  // оформление из styles.css. Повторное нажатие создаёт контроллеры заново.
  function applyLiteMode(on) {
    on = !!on;
    document.documentElement.classList.toggle('lite', on);
    const lg = window.LiquidGlass;
    if (lg && lg.glass) {
      $$('[data-glass]').forEach((el) => {
        try {
          if (on) {
            if (typeof lg.glass.remove === 'function') lg.glass.remove(el);
          } else if (typeof lg.glass.get === 'function' && !lg.glass.get(el)) {
            lg.glass(el);
          }
        } catch (_) { /* библиотека ещё не готова */ }
      });
    }
    syncLiteButtons();
  }
  function syncLiteButtons() {
    const on = !!(state && state.prefs && state.prefs.lite);
    const title = on ? 'Lite включён — вернуть эффекты Liquid Glass' : 'Lite — выключить эффекты Liquid Glass';
    els.liteBtns.forEach((b) => {
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.title = title;
    });
  }
  function setLiteMode(on) {
    state.prefs.lite = !!on;
    applyLiteMode(state.prefs.lite);
    saveState();
  }

  function wireEvents() {
    if (wired) return;
    wired = true;
    els.liteBtns.forEach((b) => b.addEventListener('click', () => { setLiteMode(!state.prefs.lite); }));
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
        if (closePanels()) return;
        hideToast();
      }
    });
    window.addEventListener('pagehide', () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; postState(); }
    });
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
