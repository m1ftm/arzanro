/* ArzānRo iPhone PWA — Android v0.8.1 UI/flow, as close as the browser
 * allows. Route picked once here (fresh every launch, session-only);
 * prices/favorites quoted by the Safari userscript inside official
 * Snapp/Tapsi pages with the user's own session; results return in the
 * URL fragment (never sent to a server). Never books a ride. */
(function () {
  'use strict';
  var C = window.ArzanCore;
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function faNum(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬').replace(/\d/g, function (d) { return FA[d]; }); }
  function b64e(obj) { return btoa(unescape(encodeURIComponent(JSON.stringify(obj)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function b64d(str) {
    try { var s = String(str).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
      return JSON.parse(decodeURIComponent(escape(atob(s)))); } catch (e) { return null; }
  }
  function validResult(r, now) {
    if (!r || r.v !== 1 || !C.validPoints(r.route)) return false;
    if (!r.at || Math.abs((now || Date.now()) - r.at) > 15 * 60 * 1000) return false;
    return ['snapp', 'tapsi'].every(function (id) {
      var s = r.results && r.results[id]; if (!s) return true;
      if (s.status !== 'ok') return typeof s.status === 'string';
      return Array.isArray(s.options) && s.options.length > 0 && s.options.every(function (o) {
        return o && o.priceToman > 0 && o.priceToman < 10000000 && typeof o.name === 'string'; });
    });
  }
  /* Stored result: same shape checks, but no 15-minute expiry — prices
   * persist across reloads/SW updates until a new route/compare clears
   * them; the stale badge + quote time keep old prices honest. */
  function validStoredResult(r, now) {
    if (!r || !r.at || r.at > (now || Date.now()) + 15 * 60 * 1000) return false;
    return validResult(r, r.at);
  }
  function validImportedPlace(p, id) {
    return !!(p && typeof p.name === 'string' && p.name.length <= 60 &&
      isFinite(+p.lat) && +p.lat >= 24 && +p.lat <= 40.5 &&
      isFinite(+p.lng) && +p.lng >= 44 && +p.lng <= 63.5 &&
      Array.isArray(p.provenance) && p.provenance.some(function (e) {
        return e && e.v === 2 && e.service === id && e.method === 'network' && e.kind === 'favorite'; }));
  }
  function validPlacesResult(r, now) {
    if (!r || r.v !== 1 || !r.results) return false;
    if (!r.at || Math.abs((now || Date.now()) - r.at) > 15 * 60 * 1000) return false;
    return ['snapp', 'tapsi'].every(function (id) {
      var s = r.results[id]; if (!s) return true;
      if (['ok', 'auth', 'uncertain'].indexOf(s.status) < 0) return false;
      return Array.isArray(s.places) && s.places.length <= 60;
    });
  }
  /* Union of sanitized place lists (primary+backup+legacy+IDB+transfer):
   * dedupes by proximity/name, preserves first-seen (user) order. */
  function unionPlaces(lists) {
    var out = [], seenKeys = {};
    (lists || []).forEach(function (list) {
      if (!Array.isArray(list) || !list.length) return;
      /* Exact transfer duplicates (same service + name + coords) never
       * enter twice, even if a transfer link is pasted repeatedly. */
      var fresh = list.filter(function (pl) {
        if (!pl) return false;
        var svc = pl.manual ? 'manual'
          : (Array.isArray(pl.sources) ? pl.sources.slice().sort().join('+') : '');
        var key = svc + '|' + C.canonicalPlaceName(pl.name) + '|' +
          (+pl.lat).toFixed(4) + ',' + (+pl.lng).toFixed(4);
        if (seenKeys[key]) return false;
        seenKeys[key] = 1; return true;
      });
      if (fresh.length) out = C.mergeImportedPlaces(out, fresh, null);
    });
    return out.slice(0, 60);
  }
  /* Individual deletion tombstones: a deleted place must not resurrect
   * from backup/legacy/IDB stores or a re-pasted transfer link. */
  function placeSig(pl) {
    return C.canonicalPlaceName(pl && pl.name) + '|' +
      (+(pl && pl.lat)).toFixed(4) + ',' + (+(pl && pl.lng)).toFixed(4);
  }
  function filterDeleted(list, tombs) {
    var set = {};
    (tombs || []).forEach(function (t) { set[t] = 1; });
    return (Array.isArray(list) ? list : []).filter(function (pl) {
      return pl && !set[placeSig(pl)];
    });
  }
  function deleteOnePlace(list, idx) {
    var a = (Array.isArray(list) ? list : []).slice();
    if (idx < 0 || idx >= a.length) return { list: a, removed: null, tomb: null };
    var removed = a.splice(idx, 1)[0];
    return { list: a, removed: removed, tomb: placeSig(removed) };
  }
  /* Clear imported (account) places, keeping manual stars; all=true
   * clears everything. Merged manual+imported keeps only its manual side. */
  function clearImportedPlaces(list, all) {
    if (all) return [];
    return (Array.isArray(list) ? list : []).filter(function (pl) {
      return pl && pl.manual;
    }).map(function (pl) {
      return Object.assign({}, pl, { sources: [], provenance: [] });
    });
  }
  /* An empty save must never wipe a non-empty store (stale read, IDB race,
   * pageshow restore). Only an explicit user delete may empty the list. */
  function blockEmptySave(next, existing, allowEmpty) {
    return !(next && next.length) && !!(existing && existing.length) && !allowEmpty;
  }
  function validTransferPlace(pl) {
    return !!(pl && typeof pl.name === 'string' && pl.name.length <= 60 &&
      isFinite(+pl.lat) && +pl.lat >= 24 && +pl.lat <= 40.5 &&
      isFinite(+pl.lng) && +pl.lng >= 44 && +pl.lng <= 63.5 &&
      (!!pl.manual || (Array.isArray(pl.provenance) && pl.provenance.some(function (e) {
        return e && e.v === 2 && (e.service === 'snapp' || e.service === 'tapsi') &&
          e.method === 'network' && e.kind === 'favorite'; }))));
  }
  function validTransfer(r, now) {
    if (!r || r.v !== 1 || r.kind !== 'transfer' || !Array.isArray(r.places) ||
        !r.places.length || r.places.length > 60) return false;
    if (!r.at || Math.abs((now || Date.now()) - r.at) > 7 * 24 * 3600 * 1000) return false;
    return r.places.some(validTransferPlace);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { b64e: b64e, b64d: b64d, validResult: validResult, validStoredResult: validStoredResult, validPlacesResult: validPlacesResult, faNum: faNum, unionPlaces: unionPlaces, blockEmptySave: blockEmptySave, validTransfer: validTransfer,
      validImportedPlace: validImportedPlace, validTransferPlace: validTransferPlace,
      clearImportedPlaces: clearImportedPlaces, placeSig: placeSig,
      filterDeleted: filterDeleted, deleteOnePlace: deleteOnePlace };
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var SVC = { snapp: { fa: 'اسنپ', url: 'https://app.snapp.taxi/', go: 'با اسنپ برو' },
              tapsi: { fa: 'تپسی', url: 'https://app.tapsi.cab/', go: 'با تپسی برو' } };
  var GOLD_STAR = '<svg viewBox="0 0 24 24" fill="#F2B705" stroke="#F2B705" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>';
  var I = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5 9.5 17.5 19.5 6.5"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v13M6 12l6 6 6-6"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3.5 12.5v-9h9L21 12l-8.5 8.5z"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 21s-6.5-5.4-6.5-10.4A6.5 6.5 0 0 1 12 4a6.5 6.5 0 0 1 6.5 6.6C18.5 15.6 12 21 12 21z"/><circle cx="12" cy="10.6" r="2.4" fill="#fff"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3.5V8h-4.5"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v5M12 16.4v.1"/></svg>'
  };
  /* Route is session-only EXCEPT the last compared route+prices, which
 * persist (arzanro:lastResult) so returning prices never flash away. */
  var pick = { origin: null, destination: null, originLabel: '', destinationLabel: '' };
  var armed = 'origin', map = null, markers = {}, lastResult = null;
  var sample = /[?&]sample=1/.test(location.search);
  function esc(s) { return String(s || '').replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.classList.add('show'); setTimeout(function () { t.classList.remove('show'); }, 3600); }
  function label(w) { return w === 'origin' ? pick.originLabel : pick.destinationLabel; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  /* ---------- places (manual stars + strict account import) ---------- */
  /* Places persistence: primary + backup localStorage keys AND an
   * IndexedDB mirror, restored on every load. iOS may partition storage
   * between a Safari tab and the home-screen app, and ITP can evict
   * localStorage; the mirror + backup make a close/reopen (and a SW
   * update) unable to lose imported/manual places or their order.
   * Route reset NEVER touches places. */
  var PLACES_KEY = 'arzanro:places';
  var PLACES_BACKUP_KEY = 'arzanro:places:backup:v2';
  var PLACES_DELETED_KEY = 'arzanro:places:deleted:v1';
  var PLACES_LEGACY_KEYS = ['arzanro:importedPlaces', 'arzanro:savedPlaces', 'arzanro:favorites'];
  function parsePlacesRaw(raw) {
    try {
      var arr = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
      if (!Array.isArray(arr)) return [];
      arr = arr.map(function (p) { return p && p.manual == null && !p.sources ? Object.assign({}, p, { manual: true, starred: true }) : p; });
      return C.parseImportedPlaces(arr);
    } catch (e) { return []; }
  }
  function isStandalone() {
    try { return !!navigator.standalone ||
      (window.matchMedia && matchMedia('(display-mode: standalone)').matches); }
    catch (e) { return false; }
  }
  function entryModeFa() { return isStandalone() ? 'اپ صفحه اصلی' : 'تب سافاری'; }
  function deletedTombs() {
    try { var a = JSON.parse(store(PLACES_DELETED_KEY) || '[]');
      return Array.isArray(a) ? a.filter(function (t) { return typeof t === 'string'; }) : [];
    } catch (e) { return []; }
  }
  function saveTombs(tombs) { store(PLACES_DELETED_KEY, JSON.stringify((tombs || []).slice(-200))); }
  function readAllPlaces() {
    return filterDeleted(unionPlaces([parsePlacesRaw(store(PLACES_KEY)),
      parsePlacesRaw(store(PLACES_BACKUP_KEY))]
      .concat(PLACES_LEGACY_KEYS.map(function (k) { return parsePlacesRaw(store(k)); }))),
      deletedTombs());
  }
  function places() {
    var all = readAllPlaces();
    var primary = parsePlacesRaw(store(PLACES_KEY));
    if (all.length && all.length !== primary.length) savePlaces(all); /* heal */
    return all;
  }
  function idbPlaces(mode, value, allowEmpty) {
    try {
      if (!window.indexedDB) return;
      var req = indexedDB.open('arzanro', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
      req.onsuccess = function () {
        try {
          var tx = req.result.transaction('kv', mode === 'get' ? 'readonly' : 'readwrite');
          var os = tx.objectStore('kv');
          if (mode === 'get') {
            var g = os.get(PLACES_KEY);
            g.onsuccess = function () {
              var merged = filterDeleted(unionPlaces([readAllPlaces(), parsePlacesRaw(g.result)]), deletedTombs());
              if (merged.length && merged.length !== readAllPlaces().length) {
                savePlaces(merged); renderPlaces();
              } else if (readAllPlaces().length) {
                idbPlaces('put', store(PLACES_KEY));
              }
            };
          } else if (value && (parsePlacesRaw(value).length || allowEmpty)) {
            os.put(value, PLACES_KEY);
          }
        } catch (e) {}
      };
    } catch (e) {}
  }
  function savePlaces(p, opts) {
    opts = opts || {};
    var existing = readAllPlaces();
    if (blockEmptySave(p, existing, opts.allowEmpty)) {
      /* Refuse to wipe: rewrite the surviving union everywhere instead. */
      var keepJson = JSON.stringify(existing.slice(0, 60));
      store(PLACES_KEY, keepJson); store(PLACES_BACKUP_KEY, keepJson);
      idbPlaces('put', keepJson);
      return false;
    }
    var list = (p || []).slice(0, 60);
    var json = JSON.stringify(list);
    store(PLACES_KEY, json);
    store(PLACES_BACKUP_KEY, json);
    idbPlaces('put', json, opts.allowEmpty);
    store('arzanro:places:meta', JSON.stringify({ count: list.length,
      at: Date.now(), mode: isStandalone() ? 'standalone' : 'safari' }));
    var ok = parsePlacesRaw(store(PLACES_KEY)).length === list.length;
    if (!ok && list.length) toast('ذخیره مکان‌ها روی این گوشی تأیید نشد؛ از همان آیکن صفحه اصلی باز کن و دوباره بیار.');
    return ok;
  }
  var lastDeleted = null;
  function deletePlaceAt(idx) {
    var cur = places();
    var r = deleteOnePlace(cur, idx);
    if (!r.removed) return;
    if (!confirm('«' + r.removed.name + '» حذف شود؟')) return;
    var tombs = deletedTombs();
    if (tombs.indexOf(r.tomb) < 0) tombs.push(r.tomb);
    saveTombs(tombs);
    lastDeleted = { place: r.removed, idx: idx, tomb: r.tomb };
    savePlaces(r.list, { allowEmpty: true });
    var json = JSON.stringify(r.list.slice(0, 60));
    PLACES_LEGACY_KEYS.forEach(function (k) { store(k, json); });
    renderPlaces(); renderSettingsPlaces();
    toast('«' + r.removed.name + '» حذف شد. برای برگرداندن، در تنظیمات «برگرداندن حذف» را بزن.');
    var ub = $('undoDeleteBtn'); if (ub) ub.style.display = '';
  }
  function undoDelete() {
    if (!lastDeleted) return;
    saveTombs(deletedTombs().filter(function (t) { return t !== lastDeleted.tomb; }));
    var a = places();
    a.splice(Math.min(lastDeleted.idx, a.length), 0, lastDeleted.place);
    lastDeleted = null;
    savePlaces(a); renderPlaces(); renderSettingsPlaces();
    var ub = $('undoDeleteBtn'); if (ub) ub.style.display = 'none';
    toast('مکان برگشت ✓');
  }
  function clearPlaces(all) {
    var before = places();
    var keep = clearImportedPlaces(before, all);
    if (before.length === keep.length) {
      toast(all ? 'مکانی برای پاک کردن نیست.' : 'مکان آورده‌شده‌ای نیست؛ مکان‌های دستی می‌مانند.');
      return;
    }
    var msg = all
      ? 'همه‌ی ' + C.faDigits(before.length) + ' مکان (آورده‌شده و دستی) از این ورودی پاک شود؟'
      : C.faDigits(before.length - keep.length) +
        ' مکان آورده‌شده از اسنپ و تپسی پاک شود؟ مکان‌های دستی می‌مانند.';
    if (!confirm(msg)) return;
    savePlaces(keep, { allowEmpty: true });
    var keepJson = JSON.stringify(keep.slice(0, 60));
    PLACES_LEGACY_KEYS.forEach(function (k) { store(k, keepJson); });
    renderPlaces(); renderSettingsPlaces();
    toast(all ? 'همه‌ی مکان‌ها پاک شد.' :
      'مکان‌های آورده‌شده پاک شد؛ حالا می‌توانی دوباره بیاوری یا لینک انتقال تازه را وارد کنی.');
  }
  function restorePlaces() {
    var list = places();
    if (list.length) { savePlaces(list); }
    idbPlaces('get');
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    return list;
  }
  /* iOS partitions storage: the home-screen app and a Safari tab do NOT
   * share localStorage/IDB. The quote/import chain leaves the standalone
   * app, runs in Safari, and returns to a Safari tab — so imported places
   * land in Safari storage and the home icon looks empty. Bridge: copy a
   * transfer link here, paste it in Settings inside the other entry. */
  function transferCode() {
    var slim = places().map(function (p) {
      var o = { name: p.name, lat: Math.round(p.lat * 1e6) / 1e6,
        lng: Math.round(p.lng * 1e6) / 1e6, sources: p.sources || [],
        provenance: p.provenance || [] };
      if (p.address) o.address = p.address;
      if (p.manual) o.manual = true;
      if (p.starred) o.starred = true;
      return o;
    });
    return b64e({ v: 1, kind: 'transfer', at: Date.now(), places: slim });
  }
  function applyTransfer(raw) {
    var compact = String(raw || '').replace(/\s+/g, '');
    var m = /arzanro-transfer=([A-Za-z0-9\-_]+)/.exec(compact);
    var r = b64d(m ? m[1] : compact);
    if (!validTransfer(r)) { toast('لینک انتقال معتبر نیست یا قدیمی شده؛ دوباره کپی کن.'); return false; }
    var accepted = r.places.filter(validTransferPlace);
    var merged = filterDeleted(unionPlaces([places(), parsePlacesRaw(accepted)]), deletedTombs());
    savePlaces(merged);
    renderPlaces();
    toast(C.faDigits(accepted.length) + ' مکان از لینک آمد؛ جمعاً ' + C.faDigits(merged.length) +
      ' مکان روی «' + entryModeFa() + '» ذخیره شد ✓' +
      (accepted.length < r.places.length ? ' (' + C.faDigits(r.places.length - accepted.length) + ' رد شد)' : ''));
    return true;
  }
  function copyTransfer() {
    if (!places().length) { toast('اول مکان‌ها را بیاور تا چیزی برای انتقال باشد.'); return; }
    var link = returnUrl() + '#arzanro-transfer=' + transferCode();
    var done = function () {
      toast('لینک انتقال کپی شد؛ حالا آیکن ArzānRo روی صفحه اصلی را باز کن، تنظیمات ← انتقال مکان‌ها ← بچسبان و «وارد کن» را بزن.');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(done, function () { window.prompt('این لینک را کپی کن:', link); });
    } else window.prompt('این لینک را کپی کن:', link);
  }
  function dots(p) { return (p.sources || []).map(function (s) { return '<span class="dot ' + s + '"></span>'; }).join(''); }
  function chipsHtml(list, attr) {
    return '<div class="importedchips">' + list.map(function (p, i) {
      return '<div class="importedchip"><span class="favstar" aria-hidden="true">' + GOLD_STAR + '</span>' +
        '<button class="chipmain" data-' + attr + '="' + i + '">' + dots(p) + '<span>' + esc(p.name) + '</span></button></div>';
    }).join('') + '</div>';
  }
  function renderPlaces() {
    var list = places(), box = $('importedBox');
    box.innerHTML = list.length ? chipsHtml(list, 'imported')
      : '<div class="importempty">هنوز مکانی نیست؛ «آوردن از اسنپ و تپسی» را بزن تا مکان‌های منتخب حسابت بیایند، یا نقطه‌ای را با اسم ذخیره کن.</div>';
    box.querySelectorAll('[data-imported]').forEach(function (b) {
      b.onclick = function () { var p = list[+b.getAttribute('data-imported')];
        setPoint(armed, p, p.name); if (map) map.flyTo({ center: [p.lng, p.lat], zoom: 14 }); };
      var press;
      b.addEventListener('pointerdown', function () { press = setTimeout(function () {
        var p = list[+b.getAttribute('data-imported')];
        deletePlaceAt(+b.getAttribute('data-imported'));
      }, 650); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { b.addEventListener(ev, function () { clearTimeout(press); }); });
    });
    var note = $('importNote');
    if (note) {
      if (list.length && !isStandalone()) {
        note.innerHTML = '✓ ' + C.faDigits(list.length) + ' مکان روی «تب سافاری» ذخیره شده. ' +
          'آیفون حافظه‌ی آیکن صفحه اصلی را جدا نگه می‌دارد؛ برای انتقال به آن آیکن: ' +
          '<button type="button" class="transferbtn" id="transferCopyBtn">کپی لینک انتقال به اپ صفحه اصلی</button>';
        var tb = $('transferCopyBtn'); if (tb) tb.onclick = copyTransfer;
      } else if (list.length) {
        note.textContent = '✓ ' + C.faDigits(list.length) + ' مکان روی «اپ صفحه اصلی» ذخیره شده و با بستن و باز کردن می‌ماند.';
      } else if (isStandalone()) {
        note.textContent = 'اگر مکان‌ها را در سافاری آورده‌ای و این‌جا نیستند، در سافاری «کپی لینک انتقال» را بزن و این‌جا از تنظیمات ← انتقال مکان‌ها بچسبان؛ حافظه‌ی این دو ورودی در آیفون جداست.';
      } else note.textContent = '';
    }
    renderSettingsPlaces();
  }
  function renderSettingsPlaces() {
    var box = $('settingsPlaces'); if (!box) return;
    var list = places();
    if (!list.length) { box.innerHTML = '<div class="favempty">هنوز مکان منتخبی نیست؛ از صفحه‌ی اصلی «آوردن از اسنپ و تپسی» را بزن تا این‌جا بیایند و جایشان را جابه‌جا کنی.</div>'; return; }
    box.innerHTML = list.map(function (p, i) {
      return '<div class="favrow" data-favrow="' + i + '"><span class="favstar">' + GOLD_STAR + '</span>' + dots(p) +
        '<span class="favname">' + esc(p.name) + '</span>' +
        '<button class="favbtn" data-move="-1" data-idx="' + i + '" aria-label="بالا"' + (i === 0 ? ' disabled' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 14.5 12 8l6.5 6.5"/></svg></button>' +
        '<button class="favbtn" data-move="1" data-idx="' + i + '" aria-label="پایین"' + (i === list.length - 1 ? ' disabled' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 9.5 12 16l6.5-6.5"/></svg></button>' +
        '<button class="favbtn favdel" data-del="' + i + '" aria-label="حذف ' + esc(p.name) + '" title="حذف">×</button>' +
        '<button class="draghandle" data-drag="' + i + '" aria-label="کشیدن برای جابه‌جایی"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg></button></div>';
    }).join('');
    box.querySelectorAll('[data-move]').forEach(function (b) {
      b.onclick = function () { var a = places(), i = +b.getAttribute('data-idx'), j = i + (+b.getAttribute('data-move'));
        if (j < 0 || j >= a.length) return; var t = a[i]; a[i] = a[j]; a[j] = t; savePlaces(a); renderPlaces(); };
    });
    box.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () { deletePlaceAt(+b.getAttribute('data-del')); };
    });
    box.querySelectorAll('[data-drag]').forEach(function (h) {
      h.addEventListener('pointerdown', function (e) {
        var row = h.closest('.favrow'), startY = e.clientY, idx = +h.getAttribute('data-drag');
        var rows = Array.prototype.slice.call(box.querySelectorAll('.favrow'));
        var rowH = row.offsetHeight + 8; row.classList.add('dragging');
        try { h.setPointerCapture(e.pointerId); } catch (err) {}
        function move(ev) {
          var dy = ev.clientY - startY;
          row.style.transform = 'translateY(' + dy + 'px)';
          var target = Math.max(0, Math.min(rows.length - 1, idx + Math.round(dy / rowH)));
          rows.forEach(function (r, i) { if (r !== row) r.style.transform = (i > idx && i <= target) ? 'translateY(' + (-rowH) + 'px)' : (i < idx && i >= target) ? 'translateY(' + rowH + 'px)' : ''; });
          row._target = target;
        }
        function up() {
          h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
          var target = row._target == null ? idx : row._target;
          var a = places(), item = a.splice(idx, 1)[0]; a.splice(target, 0, item); savePlaces(a); renderPlaces();
        }
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
        e.preventDefault();
      });
    });
  }

  /* ---------- fields / route ---------- */
  function renderFields() {
    ['origin', 'destination'].forEach(function (w) {
      var t = $('fieldtext-' + w);
      t.textContent = pick[w] ? (label(w) || 'نقطه روی نقشه') : 'روی نقشه انتخاب کن';
      t.classList.toggle('ph', !pick[w]);
      $('field-' + w).classList.toggle('armed', armed === w);
      $('clear-' + w).style.visibility = pick[w] ? '' : 'hidden';
    });
    var ready = !!(pick.origin && pick.destination);
    $('quoteBtn').disabled = !ready;
    $('pickHint').textContent = ready ? 'هر دو نقطه آماده‌اند؛ قیمت هر دو سرویس همین‌جا می‌آید.'
      : pick.origin ? 'حالا مقصد را روی نقشه انتخاب کن.' : 'اول مبدأ را روی نقشه بگذار یا جستجو کن.';
  }
  function markerEl(which) {
    var d = document.createElement('div'); d.className = 'route-marker';
    d.innerHTML = which === 'origin'
      ? '<span class="rm-label">مبدأ</span><div class="pin-origin"></div>'
      : '<span class="rm-label"><span class="rm-time"></span>مقصد</span><div class="pin-dest"></div>';
    return d;
  }
  var routeTimer = 0, routeKey = '', durMarker = null;
  function syncMarkers() {
    if (!map || typeof maplibregl === 'undefined') return;
    ['origin', 'destination'].forEach(function (w) {
      if (markers[w]) { markers[w].remove(); markers[w] = null; }
      if (pick[w]) markers[w] = new maplibregl.Marker({ element: markerEl(w) }).setLngLat([pick[w].lng, pick[w].lat]).addTo(map);
    });
    drawRoute();
    if (pick.origin && pick.destination && !picking) {
      var b = new maplibregl.LngLatBounds([pick.origin.lng, pick.origin.lat], [pick.origin.lng, pick.origin.lat]);
      b.extend([pick.destination.lng, pick.destination.lat]);
      map.fitBounds(b, { padding: 70, maxZoom: 15, duration: 600 });
    }
  }
  function drawRoute() {
    if (!map || !map.getSource || !map.getSource('route')) return;
    var src = map.getSource('route');
    if (!(pick.origin && pick.destination)) {
      src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} });
      if (durMarker) { durMarker.remove(); durMarker = null; } routeKey = ''; return;
    }
    var straight = [[pick.origin.lng, pick.origin.lat], [pick.destination.lng, pick.destination.lat]];
    src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: straight }, properties: {} });
    try { map.setPaintProperty('route', 'line-dasharray', [0.1, 2]); } catch (e) {}
    var key = straight.flat().map(function (n) { return n.toFixed(5); }).join(',');
    if (key === routeKey) return; routeKey = key;
    clearTimeout(routeTimer);
    routeTimer = setTimeout(function () {
      fetch(C.osrmRouteUrl([pick.origin, pick.destination])).then(function (r) { return r.json(); }).then(function (j) {
        var route = C.parseOsrmRoute(j); if (!route || key !== routeKey) return;
        src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: route.coords }, properties: {} });
        try { map.setPaintProperty('route', 'line-dasharray', null); } catch (e) {}
        if (route.durationMin > 0) {
          var mid = C.routeMidpoint(route.coords);
          if (durMarker) durMarker.remove();
          var el = document.createElement('div'); el.className = 'route-duration';
          el.innerHTML = '<span class="rd-bubble"><span class="rd-clock">◷</span>' + C.faDigits(route.durationMin) + ' دقیقه</span>';
          durMarker = new maplibregl.Marker({ element: el }).setLngLat(mid).addTo(map);
          var tm = markers.destination && markers.destination.getElement().querySelector('.rm-time');
          if (tm) { tm.textContent = C.arrivalClock(Date.now(), route.durationMin); tm.classList.add('on'); }
        }
      }).catch(function () { /* dotted straight fallback stays */ });
    }, 500);
  }
  function reverse(pt, which) {
    fetch(C.nominatimReverseUrl(pt)).then(function (r) { return r.json(); }).then(function (j) {
      var name = C.parseNominatimReverse(j);
      if (name && pick[which] && C.distanceM(pick[which], pt) < 5) {
        if (which === 'origin') pick.originLabel = name; else pick.destinationLabel = name;
        renderFields();
      }
    }).catch(function () {});
  }
  function setPoint(which, pt, name) {
    clearStoredResult();
    pick[which] = { lat: +pt.lat, lng: +pt.lng };
    store('arzanro:lastPicked', JSON.stringify({ lat: pick[which].lat, lng: pick[which].lng, at: Date.now() }));
    if (which === 'origin') pick.originLabel = name || ''; else pick.destinationLabel = name || '';
    if (!name) reverse(pt, which);
    armed = which === 'origin' && !pick.destination ? 'destination' : which;
    renderFields(); syncMarkers();
  }
  ['origin', 'destination'].forEach(function (w) {
    $('fieldmain-' + w).onclick = function () { openPicker(w); };
    $('searchbtn-' + w).onclick = function () { openPicker(w, true); };
    $('clear-' + w).onclick = function () { clearStoredResult(); pick[w] = null; if (w === 'origin') pick.originLabel = ''; else pick.destinationLabel = ''; armed = w; renderFields(); syncMarkers(); };
  });
  $('swapBtn').onclick = function () {
    clearStoredResult();
    var o = pick.origin, d = pick.destination, ol = pick.originLabel, dl = pick.destinationLabel;
    pick.origin = d; pick.destination = o; pick.originLabel = dl; pick.destinationLabel = ol;
    renderFields(); syncMarkers();
  };

  /* ---------- full-screen picker (Android parity) ---------- */
  /* Picker/search/GPS/stars NEVER require login */
  var picking = null, candidate = null, candidateLabel = '', pinDragging = false, revTimer = 0, revPending = false;
  var pickerNeedsPoint = false, pickerTouched = false, pickerSeq = 0, suppressMove = false;
  function validPt(pt) { return pt && isFinite(+pt.lat) && isFinite(+pt.lng) &&
    +pt.lat >= 24 && +pt.lat <= 40.5 && +pt.lng >= 44 && +pt.lng <= 63.5; }
  function lastKnownPos() {
    var keys = ['arzanro:lastPos', 'arzanro:lastPicked'];
    for (var i = 0; i < keys.length; i++) {
      try { var pt = JSON.parse(store(keys[i]) || 'null');
        if (validPt(pt)) return { lat: +pt.lat, lng: +pt.lng }; } catch (e) {}
    }
    return null;
  }
  function rememberPos(pt) {
    if (validPt(pt)) store('arzanro:lastPos', JSON.stringify({ lat: +pt.lat, lng: +pt.lng, at: Date.now() }));
  }
  function pickerStatus(msg, warn) {
    var el = $('pickerGpsStatus'); if (!el) return;
    el.style.display = 'block'; el.className = 'on' + (warn ? ' warn' : ''); el.textContent = msg;
    setTimeout(function () { resizePickerMap(false); }, 30);
  }
  function setConfirmEnabled() { var b=$('pickerConfirm'); if(b){
    b.disabled = pickerNeedsPoint || !candidate;
    b.textContent = pickerNeedsPoint ? 'موقعیتت را پیدا کن یا روی نقشه بزن'
      : (picking==='origin'?'تأیید مبدأ':'تأیید مقصد'); } }
  /* Canvas must match the fullscreen container or tiles/labels render
   * at the home-map size and the visible city is wrong/blank. */
  function resizePickerMap(recenter) {
    if (!map || !picking) return;
    var sh = $('pickerSheet');
    if (sh) document.documentElement.style.setProperty('--picker-sheet-h', sh.offsetHeight + 'px');
    map.resize();
    if (sh) map.setPadding({ top: 0, bottom: sh.offsetHeight, left: 0, right: 0 });
    if (recenter !== false && candidate && !pinDragging && !(map.isMoving && map.isMoving())) {
      suppressMove = true;
      map.jumpTo({ center: [candidate.lng, candidate.lat], zoom: map.getZoom() });
      setTimeout(function () { suppressMove = false; }, 80);
    }
    if (map.triggerRepaint) map.triggerRepaint();
  }
  function flyCandidate(pt, name) {
    pickerNeedsPoint = false;
    candidate = { lat: +pt.lat, lng: +pt.lng }; candidateLabel = name || '';
    revPending = !name; setConfirmEnabled();
    $('pickerAddr').textContent = name || 'در حال جستجو…';
    $('pickerAddr').classList.toggle('wait', !name);
    if (map) map.flyTo({ center: [candidate.lng, candidate.lat], zoom: Math.max(map.getZoom(), 16.5), duration: 600 });
    if (!name) scheduleReverse();
  }
  function updateCandidateFromCenter() {
    if (!map) return; var c = map.getCenter();
    candidate = { lat: c.lat, lng: c.lng }; candidateLabel = ''; revPending = true; setConfirmEnabled();
    $('pickerAddr').textContent = 'در حال جستجو…'; $('pickerAddr').classList.add('wait');
  }
  function scheduleReverse() {
    clearTimeout(revTimer);
    revTimer = setTimeout(function () {
      if (!candidate) return; var pt = candidate;
      var ctl = ('AbortController' in window) ? new AbortController() : null;
      var killer = ctl ? setTimeout(function () { ctl.abort(); }, 4500) : 0;
      fetch(C.nominatimReverseUrl(pt), ctl ? { signal: ctl.signal } : undefined)
        .then(function (r) { return r.json(); }).then(function (j) {
        clearTimeout(killer);
        if (!candidate) return;
        if (C.distanceM(candidate, pt) >= 30) { scheduleReverse(); return; }
        candidateLabel = C.parseNominatimReverse(j) || 'نقطه روی نقشه'; revPending = false; setConfirmEnabled();
        $('pickerAddr').textContent = candidateLabel; $('pickerAddr').classList.remove('wait');
      }).catch(function () { clearTimeout(killer); if (!candidate) return; candidateLabel='نقطه روی نقشه'; revPending=false; setConfirmEnabled(); $('pickerAddr').textContent = 'نقطه روی نقشه'; $('pickerAddr').classList.remove('wait'); });
    }, 600);
  }
  function renderPickerPlaces() {
    var list = places(), row = $('pickerPlaces');
    row.innerHTML = list.length ? chipsHtml(list, 'picker-place') : '';
    row.querySelectorAll('[data-picker-place]').forEach(function (b) {
      b.onclick = function () { var p = list[+b.getAttribute('data-picker-place')]; pickerTouched = true; flyCandidate(p, p.name); };
    });
  }
  function setHomeHidden(hidden) {
    ['homeHeader', 'routeCard', 'openNotice', 'accountRow', 'main', 'homeCredit', 'setupBox', 'showSetup'].forEach(function (id) {
      var el = $(id); if (el) el.style.display = hidden ? 'none' : '';
    });
    if (!hidden) applySetup();
  }
  function autoLocatePicker(seq) {
    function go() {
      locate(function (pt) {
        rememberPos(pt);
        if (!picking || seq !== pickerSeq) return;
        if (pickerTouched) { pickerStatus('موقعیتت پیدا شد؛ هر وقت خواستی دکمه‌ی «موقعیت من» را بزن.'); return; }
        pickerStatus('موقعیتت پیدا شد؛ پین روی موقعیت توست.');
        flyCandidate(pt);
      }, $('pickerGpsStatus'), { auto: true, seq: seq });
    }
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(function (st) {
        if (!picking || seq !== pickerSeq) return;
        if (st.state === 'denied') {
          pickerStatus('اجازه‌ی موقعیت داده نشده؛ دکمه‌ی «موقعیت من» را بزن و اجازه بده، یا روی نقشه انتخاب کن.', true);
          return;
        }
        go();
      }).catch(go);
    } else go();
  }
  function openPicker(which, search) {
    $('toast').classList.remove('show');
    picking = which; armed = which; pickerTouched = false; candidate = null; pickerNeedsPoint = false;
    var seq = ++pickerSeq;
    document.body.classList.add('picking'); setHomeHidden(true);
    $('pickerTitle').textContent = which === 'origin' ? 'کجا هستید؟' : 'مقصد کجاست؟';
    $('centerBubble').textContent = which === 'origin' ? 'اینجا هستید' : 'مقصد اینجاست';
    $('pickerConfirm').textContent = which === 'origin' ? 'تأیید مبدأ' : 'تأیید مقصد';
    $('pickerSearch').style.display = search ? 'block' : 'none';
    $('pickerGpsStatus').className = ''; $('pickerGpsStatus').style.display = 'none';
    renderPickerPlaces();
    /* Resize/repaint repeatedly: iOS Safari settles dvh + sheet height
     * after fullscreen, and a stale canvas hides the user's city. */
    [0, 60, 250, 600].forEach(function (ms) {
      setTimeout(function () { if (picking && seq === pickerSeq) resizePickerMap(true); }, ms);
    });
    requestAnimationFrame(function () { resizePickerMap(true); });
    setTimeout(function () {
      if (!picking || seq !== pickerSeq) return;
      resizePickerMap(false);
      var existing = pick[which] || pick.origin || pick.destination;
      if (existing) { flyCandidate(existing, pick[which] ? (label(which) || '') : ''); }
      else {
        /* Open on the user's city: GPS first, last known/starred while
         * it resolves, Iran overview only if nothing is known. */
        var last = lastKnownPos(), starred = places()[0];
        if (last) {
          flyCandidate(last);
          pickerStatus('موقعیت قبلی‌ات آمد؛ در حال پیدا کردن موقعیت تازه…');
        } else if (starred) {
          flyCandidate(starred, starred.name);
          pickerStatus('از مکان منتخبت شروع کردیم؛ در حال پیدا کردن موقعیتت…');
        } else {
          pickerNeedsPoint = true; candidate = null; candidateLabel = ''; revPending = false;
          setConfirmEnabled();
          $('pickerAddr').textContent = 'موقعیتت هنوز معلوم نیست؛ اجازه‌ی لوکیشن را بده یا روی نقشه بزن';
          $('pickerAddr').classList.add('wait');
          if (map) { suppressMove = true;
            map.jumpTo({ center: [53.7, 32.4], zoom: 5.5 });
            setTimeout(function () { suppressMove = false; }, 80); }
          pickerStatus('در حال پیدا کردن موقعیتت… اجازه‌ی لوکیشن را بده.');
        }
        autoLocatePicker(seq);
      }
      resizePickerMap(true);
      if (search) $('pickerSearchInput').focus();
    }, 60);
  }
  function closePicker() {
    pickerSeq++; picking = null; pickerNeedsPoint = false; document.body.classList.remove('picking'); setHomeHidden(false);
    if (map) map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    setTimeout(function () { if (map) { map.resize(); syncMarkers(); } }, 60);
  }
  $('pickerConfirm').onclick = function () {
    if (!picking || !candidate) return;
    var which = picking;
    setPoint(which, candidate, candidateLabel || 'نقطه روی نقشه');
    if (which === 'origin' && !pick.destination) openPicker('destination');
    else closePicker();
  };
  $('pickerClose').onclick = closePicker;
  $('zoomIn').onclick = function () { if (map) map.zoomIn(); };
  $('zoomOut').onclick = function () { if (map) map.zoomOut(); };
  $('pickerAddrBtn').onclick = function () {
    var s = $('pickerSearch');
    s.style.display = s.style.display === 'block' ? 'none' : 'block';
    if (s.style.display === 'block') $('pickerSearchInput').focus();
    setTimeout(function () { resizePickerMap(true); }, 30);
  };
  var pickSearchTimer = 0;
  $('pickerSearchInput').addEventListener('input', function () {
    clearTimeout(pickSearchTimer); var q = this.value.trim();
    if (q.length < 2) { $('pickerResults').innerHTML = ''; return; }
    pickSearchTimer = setTimeout(function () {
      fetch(C.nominatimSearchUrl(q)).then(function (r) { return r.json(); }).then(function (j) {
        var res = C.parseNominatimSearch(j).slice(0, 6);
        $('pickerResults').innerHTML = res.length
          ? '<div class="results">' + res.map(function (r, i) {
              return '<button data-result="' + i + '"><span><span class="rlabel">' + esc(r.label) + '</span><span class="rdetail">' + esc(r.detail || '') + '</span></span></button>';
            }).join('') + '</div>'
          : '<div class="searchnote">پیدا نشد؛ نقشه را حرکت بده و نقطه را انتخاب کن.</div>';
        $('pickerResults').querySelectorAll('[data-result]').forEach(function (b) {
          b.onclick = function () { var r = res[+b.getAttribute('data-result')];
            $('pickerResults').innerHTML = ''; $('pickerSearchInput').value = ''; $('pickerSearch').style.display = 'none';
            pickerTouched = true; flyCandidate(r.point, r.label); };
        });
      }).catch(function () { $('pickerResults').innerHTML = '<div class="searchnote">جستجو نشد؛ نقشه را حرکت بده و نقطه را انتخاب کن.</div>'; });
    }, 450);
  });
  function gpsError(err) {
    $('gpsDialogTitle').textContent = err && err.code === 1 ? 'اجازه‌ی موقعیت داده نشده' : 'لوکیشن خاموش است';
    $('gpsDialogText').textContent = err && err.code === 1
      ? 'در Settings ← Privacy ← Location Services لوکیشن سافاری را روشن کن، یا پین را دستی روی نقشه بگذار.'
      : 'لوکیشن گوشی روشن است؟ روشنش کن و دوباره بزن، یا پین را دستی روی نقشه بگذار.';
    $('gpsDialogPrimary').textContent = 'فهمیدم';
    $('gpsDialog').classList.add('on');
  }
  $('gpsDialogPrimary').onclick = function () { $('gpsDialog').classList.remove('on'); };
  $('gpsDialogLater').onclick = function () { $('gpsDialog').classList.remove('on'); };
  function locate(onOk, statusEl, opts) {
    opts = opts || {};
    if (!navigator.geolocation) {
      if (statusEl) { statusEl.style.display = 'block'; statusEl.className = 'on warn';
        statusEl.textContent = 'این مرورگر موقعیت نمی‌دهد؛ پین را دستی روی نقشه بگذار.'; }
      if (!opts.auto) gpsError(null);
      return;
    }
    if (statusEl) { statusEl.style.display = 'block'; statusEl.className = 'on'; statusEl.textContent = 'در حال پیدا کردن موقعیت…'; }
    navigator.geolocation.getCurrentPosition(function (pos) {
      var pt = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      rememberPos(pt);
      if (statusEl && !opts.auto) statusEl.textContent = 'موقعیتت پیدا شد؛ پین روی موقعیت توست.';
      onOk(pt);
    }, function (err) {
      if (statusEl) { statusEl.style.display = 'block'; statusEl.className = 'on warn';
        statusEl.textContent = err && err.code === 1
          ? 'اجازه‌ی موقعیت داده نشده؛ دکمه‌ی «موقعیت من» را بزن و اجازه بده، یا روی نقشه انتخاب کن.'
          : 'موقعیت پیدا نشد؛ دکمه‌ی «موقعیت من» را دوباره بزن یا روی نقشه انتخاب کن.'; }
      if (!opts.auto) gpsError(err);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }
  $('pickerGpsBtn').onclick = function () { pickerTouched = true; locate(function (pt) { flyCandidate(pt); }, $('pickerGpsStatus')); };
  $('gpsBtn').onclick = function () {
    $('gpsBtn').classList.add('busy');
    locate(function (pt) { $('gpsBtn').classList.remove('busy'); setPoint('origin', pt);
      if (map) map.flyTo({ center: [pt.lng, pt.lat], zoom: 15 }); }, null);
    setTimeout(function () { $('gpsBtn').classList.remove('busy'); }, 16000);
  };
  (function () {
    var pin = $('centerPin');
    pin.addEventListener('pointerdown', function (e) { pickerTouched = true; pinDragging = true; pin.classList.add('dragging', 'lifted');
      try { pin.setPointerCapture(e.pointerId); } catch (err) {} e.preventDefault(); });
    pin.addEventListener('pointermove', function (e) {
      if (!pinDragging || !map) return;
      var rect = map.getContainer().getBoundingClientRect();
      var ll = map.unproject([e.clientX - rect.left, e.clientY - 72 - rect.top]);
      candidate = { lat: ll.lat, lng: ll.lng }; candidateLabel = '';
      $('pickerAddr').textContent = 'در حال جستجو…';
      pin.style.left = e.clientX + 'px'; pin.style.top = (e.clientY - 72) + 'px';
    });
    function endDrag() { if (!pinDragging) return; pinDragging = false; pin.classList.remove('dragging', 'lifted');
      pin.style.left = '50%'; pin.style.top = 'calc((100dvh - var(--picker-sheet-h,320px)) / 2)'; if (candidate) flyCandidate(candidate); }
    pin.addEventListener('pointerup', endDrag); pin.addEventListener('pointercancel', endDrag);
  })();

  /* ---------- map (Tapsi vector, like Android) ---------- */
  function initMap() {
    if (typeof maplibregl === 'undefined' || !window.ArzanTapsiStyle) {
      $('mapBanner').style.display = 'flex'; return;
    }
    var style = JSON.parse(JSON.stringify(window.ArzanTapsiStyle.style));
    style.glyphs = 'arzan-glyphs://{fontstack}/{range}';
    try { maplibregl.addProtocol('arzan-glyphs', function (params) {
      var key = decodeURIComponent(params.url.replace('arzan-glyphs://', ''));
      var b64 = (window.ArzanGlyphs || {})[key];
      if (!b64) return Promise.resolve({ data: new ArrayBuffer(0) });
      var bin = atob(b64), buf = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      return Promise.resolve({ data: buf.buffer });
    }); } catch (e) {}
    try { maplibregl.setRTLTextPlugin(new URL('maplibre/mapbox-gl-rtl-text.js', location.href).href, null, true); } catch (e) {}
    var startPos = lastKnownPos();
    map = new maplibregl.Map({ container: 'map', style: style,
      center: startPos ? [startPos.lng, startPos.lat] : [53.7, 32.4],
      zoom: startPos ? 13 : 5.5,
      minZoom: 5, maxZoom: 18, attributionControl: false, dragRotate: false, pitchWithRotate: false });
    map.touchZoomRotate.disableRotation();
    map.on('click', function (e) {
      if (picking) { pickerTouched = true; flyCandidate({ lat: e.lngLat.lat, lng: e.lngLat.lng }); }
      else setPoint(armed, { lat: e.lngLat.lat, lng: e.lngLat.lng });
    });
    map.on('move', function (e) {
      if (!picking || pinDragging || suppressMove || !(e && e.originalEvent)) return;
      if (pickerNeedsPoint && !(e && e.originalEvent)) return;
      if (e && e.originalEvent) { pickerTouched = true; pickerNeedsPoint = false; }
      updateCandidateFromCenter();
    });
    map.on('moveend', function () { if (picking && candidate && !pickerNeedsPoint) scheduleReverse(); });
    window.addEventListener('resize', function () { if (picking) resizePickerMap(true); });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', function () {
      if (picking) setTimeout(function () { resizePickerMap(false); }, 60); });
    window.addEventListener('orientationchange', function () {
      setTimeout(function () { if (picking) resizePickerMap(true); }, 250); });
    map.on('load', function () {
      map.addSource('route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} } });
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#2E5BFF', 'line-width': 4, 'line-dasharray': [0.1, 2] } });
      syncMarkers();
      map.resize(); if (map.triggerRepaint) map.triggerRepaint();
      if (picking) resizePickerMap(true);
    });
    map.on('error', function (e) {
      var msg = e && e.error && e.error.message || '';
      if (/tile|source|style|glyph|sprite/i.test(msg)) $('mapBanner').style.display = 'flex';
    });
  }
  $('mapRetry').onclick = function () { location.reload(); };

  /* ---------- accounts (local mark; session itself stays official) ---------- */
  function isIn(id) { return store('arzanro:loggedIn:' + id) === '1'; }
  function renderAccounts() {
    $('accountRow').innerHTML = ['snapp', 'tapsi'].map(function (id) {
      return '<div class="acct"><div class="acct-head"><span class="dot ' + id + '"></span><b>' + SVC[id].fa + '</b>' +
        '<span class="st">' + (isIn(id) ? 'وارد شده‌ای' : 'وارد نشده‌ای') + '</span></div>' +
        '<div class="acct-actions">' +
        (isIn(id) ? '<a href="' + SVC[id].url + '" data-login="' + id + '">ورود دوباره</a>'
          : '<a href="' + SVC[id].url + '" data-login="' + id + '">ورود</a>' +
            '<button class="donebtn" data-done="' + id + '">وارد شدم ✓</button>') + '</div></div>';
    }).join('');
    $('accountRow').querySelectorAll('[data-login]').forEach(function (a) {
      a.onclick = function () { try { sessionStorage.setItem('arzanro:loginPending', a.getAttribute('data-login')); } catch (e) {} };
    });
    $('accountRow').querySelectorAll('[data-done]').forEach(function (b) {
      b.onclick = function () { var id = b.getAttribute('data-done');
        store('arzanro:loggedIn:' + id, '1');
        try { sessionStorage.removeItem('arzanro:loginPending'); } catch (e) {}
        renderAccounts(); toast(SVC[id].fa + ': وارد شده‌ای ✓'); };
    });
  }

  /* ---------- quote / import via official-page userscript chain ---------- */
  function returnUrl() { return location.href.split('#')[0].split('?')[0]; }
  function startQuote() {
    if (!pick.origin || !pick.destination) return;
    var last = +store('arzanro:lastQuote') || 0;
    if (Date.now() - last < 20000) { toast('کمی صبر کن و دوباره بزن.'); return; }
    store('arzanro:lastQuote', String(Date.now()));
    clearStoredResult(); /* new compare replaces the persisted prices */
    var payload = { v: 1, stage: 'snapp', nonce: Math.random().toString(36).slice(2) + Date.now().toString(36),
      route: [pick.origin, pick.destination], labels: [pick.originLabel, pick.destinationLabel],
      ret: returnUrl(), at: Date.now(), results: {} };
    toast('خودکار می‌رویم اسنپ، بعد تپسی و برمی‌گردیم همین‌جا؛ دستت به چیزی نزن.');
    location.href = 'https://app.snapp.taxi/#arzanro=' + b64e(payload);
  }
  $('quoteBtn').onclick = startQuote;
  $('importBtn').onclick = function () {
    var last = +store('arzanro:lastImport') || 0;
    if (Date.now() - last < 30000) { toast('کمی صبر کن و دوباره بزن.'); return; }
    store('arzanro:lastImport', String(Date.now()));
    var payload = { v: 1, kind: 'import', stage: 'snapp',
      nonce: Math.random().toString(36).slice(2) + Date.now().toString(36),
      ret: returnUrl(), at: Date.now(), results: {} };
    toast('خودکار می‌رویم اسنپ، بعد تپسی و برمی‌گردیم؛ مکان‌های منتخبت همین‌جا می‌آید.');
    location.href = 'https://app.snapp.taxi/#arzanro-import=' + b64e(payload);
  };
  $('savePlaceBtn').onclick = function () {
    var pt = pick[armed] || pick.origin || pick.destination;
    if (!pt) { toast('اول یک نقطه روی نقشه انتخاب کن.'); return; }
    $('placeDialogText').textContent = 'این نقطه با چه اسمی ذخیره شود؟';
    $('placeDialogInput').value = label(armed) || '';
    $('placeDialog').style.display = 'block';
    $('placeDialogInput').focus();
    $('placeDialogOk').onclick = function () {
      var name = $('placeDialogInput').value.trim();
      $('placeDialog').style.display = 'none';
      if (!name) return;
      var a = places(); a.push({ name: name.slice(0, 40), lat: pt.lat, lng: pt.lng, manual: true, starred: true, sources: [] });
      savePlaces(a); renderPlaces(); toast('«' + name + '» ذخیره شد.');
    };
  };
  $('placeDialogCancel').onclick = function () { $('placeDialog').style.display = 'none'; };

  function statusFa(s) {
    return { auth: 'وارد نشده‌ای؛ در صفحه رسمی وارد شو و دوباره مقایسه کن.',
      rate: 'سرویس موقتاً محدود کرده؛ کمی بعد دوباره بزن.',
      unavailable: 'برای این مسیر سرویسی نیست.',
      network: 'اتصال نشد؛ VPN را خاموش کن و دوباره بزن.',
      changed: 'پاسخ سرویس عوض شده؛ نیازمند به‌روزرسانی ارزان‌روست.' }[s] || 'قیمت نیامد.';
  }
  function goUrl(id, route) {
    if (id === 'tapsi') return C.tapsiRouteUrl(route);
    var o = route[0], d = route[route.length - 1];
    return 'https://app.snapp.taxi/pre-ride?origin_lat=' + o.lat + '&origin_lng=' + o.lng +
      '&destination_lat=' + d.lat + '&destination_lng=' + d.lng +
      '#arzanro-go=' + b64e({ v: 1, route: route, at: Date.now() });
  }
  function emptyHtml() {
    var art = '<svg class="art" viewBox="0 0 150 104" fill="none" aria-hidden="true">' +
      '<path d="M18 82 C50 40 96 66 128 26" stroke="#B9CBC2" stroke-width="3" stroke-dasharray="2 8" stroke-linecap="round"/>' +
      '<circle cx="18" cy="82" r="9" fill="#fff" stroke="#2E5BFF" stroke-width="5"/>' +
      '<rect x="116" y="14" width="22" height="22" rx="7" fill="#1FA85C"/><rect x="122.5" y="20.5" width="9" height="9" rx="2.5" fill="#fff"/></svg>';
    return '<div class="card empty">' + art + '<h2>قیمت هر دو را همین‌جا ببین</h2>' +
      '<p>مبدأ و مقصد را یک بار انتخاب کن؛ دیگر لازم نیست در هر سرویس جدا مشخصشان کنی.</p>' +
      '<ol class="steps">' +
      '<li><span class="n">۱</span><span>روی مبدأ بزن، نقشه را حرکت بده تا پین وسط روی نقطه‌ات بیاید و تأیید کن؛ مقصد هم همین‌طور.</span></li>' +
      '<li><span class="n">۲</span><span>قیمت هر دو سرویس را همین‌جا ببین.</span></li>' +
      '<li><span class="n">۳</span><span>با ارزان‌ترین برو؛ مسیر آماده منتقل می‌شود و آنجا تأیید می‌کنی.</span></li></ol></div>';
  }
  function storeResult(r) {
    if (sample) return;
    try { localStorage.setItem('arzanro:lastResult', JSON.stringify(r)); } catch (e) {}
  }
  function storedResult() {
    try {
      var r = JSON.parse(store('arzanro:lastResult') || 'null');
      return validStoredResult(r) ? r : null;
    } catch (e) { return null; }
  }
  /* Only a new route/compare clears persisted prices. */
  function clearStoredResult() {
    if (!lastResult && !store('arzanro:lastResult')) return;
    lastResult = null;
    try { localStorage.removeItem('arzanro:lastResult'); } catch (e) {}
    var main = $('main');
    if (main && main.querySelector('.card.route')) main.innerHTML = emptyHtml();
  }
  function renderResults(r) {
    lastResult = r;
    storeResult(r); /* persist BEFORE anything can reload the page */
    pick.origin = r.route[0]; pick.destination = r.route[r.route.length - 1];
    pick.originLabel = (r.labels && r.labels[0]) || ''; pick.destinationLabel = (r.labels && r.labels[1]) || '';
    armed = 'destination'; renderFields(); syncMarkers();
    var mains = {};
    ['snapp', 'tapsi'].forEach(function (id) {
      var s = r.results[id]; mains[id] = s && s.status === 'ok' ? C.mainOption(s.options) : null;
      if (mains[id]) store('arzanro:loggedIn:' + id, '1');
    });
    renderAccounts();
    var cmp = C.compareMain(mains.snapp, mains.tapsi);
    var cheapId = cmp.cheapest ? (cmp.cheapest === 'a' ? 'snapp' : 'tapsi') : null;
    var h = '<div class="card route"><div class="viz"><span class="odot"></span><span class="dash"></span>' +
      '<span class="dpin">' + I.pin + '</span></div><div class="rt"><b>' +
      esc(pick.originLabel || 'مبدأ') + ' ← ' + esc(pick.destinationLabel || 'مقصد') + '</b>' +
      '<span>قیمت هر دو برای همین مسیر · ' + C.faClock(r.at) + '</span></div></div>';
    if (cheapId && cmp.diffToman > 0) h += '<div class="verdict">' + I.tag + '<span>' + SVC[cheapId].fa + ' ' + C.faMoney(cmp.diffToman) + ' تومان ارزان‌تر است</span></div>';
    else if (mains.snapp && mains.tapsi) h += '<div class="verdict equal">' + I.tag + '<span>قیمت هر دو یکی است</span></div>';
    ['snapp', 'tapsi'].forEach(function (id) {
      var s = r.results[id], isCheap = cheapId === id;
      h += '<section class="card' + (isCheap ? ' cheapest' : '') + '"><div class="svc">' +
        '<div class="mono ' + id + '">' + SVC[id].fa + '</div><div class="who">' +
        (mains[id] ? '<div class="variant">' + esc(mains[id].name) + '</div>' : '') + '</div>' +
        (isCheap ? '<span class="badge">' + I.check + 'ارزان‌ترین</span>' : '') + '</div>';
      if (mains[id]) {
        h += '<div class="price"><span class="num">' + C.faMoney(mains[id].priceToman) + '</span><span class="unit">تومان</span></div>';
        if (isCheap && cmp.diffToman > 0) h += '<div class="diff">' + I.down + C.faMoney(cmp.diffToman) + ' تومان کمتر از ' + SVC[id === 'snapp' ? 'tapsi' : 'snapp'].fa + '</div>';
        h += '<div class="meta">' +
          (mains[id].etaMin ? '<span class="mi">' + I.clock + 'مدت سفر تقریبی ' + C.faDigits(mains[id].etaMin) + ' دقیقه</span>' : '') +
          '<span class="mi">' + I.clock + 'قیمت ساعت ' + C.faClock(r.at) + '</span>' +
          (C.isStale(r.at, Date.now()) ? '<span class="stale">قیمت قدیمی است؛ تازه‌اش کن</span>' : '') + '</div>';
        var others = s.options.filter(function (o) { return o !== mains[id]; });
        if (others.length) h += '<div class="variants"><div class="vlabel">گزینه‌های دیگر</div>' + others.map(function (o) {
          return '<div class="vrow"><span class="vn">' + esc(o.name) + '</span><span class="vp">' + C.faMoney(o.priceToman) + ' <small>تومان</small></span></div>';
        }).join('') + '</div>';
        h += '<a class="gobtn ' + (isCheap ? 'go' : 'soft') + '" href="' + goUrl(id, r.route) + '"><span class="golabel">' + SVC[id].go + '</span>' + I.chev + '</a>';
      } else {
        h += '<div class="state ' + (s && s.status === 'auth' ? 'auth' : 'err') + '">' + (s && s.status === 'auth' ? I.lock : I.alert) +
          '<span>' + esc(statusFa(s && s.status)) + '</span></div>' +
          '<div class="duo"><a class="gobtn soft" href="' + SVC[id].url + '"><span class="golabel">ورود به ' + SVC[id].fa + '</span>' + I.chev + '</a></div>';
      }
      h += '</section>';
    });
    h += '<button class="ghost" id="refreshBtn">' + I.refresh + 'تازه کردن قیمت‌ها</button>';
    $('main').innerHTML = h;
    $('refreshBtn').onclick = startQuote;
    $('main').scrollIntoView({ behavior: 'smooth' });
  }
  function handlePlacesHash() {
    var m = /#arzanro-places=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
    if (!m) return false;
    var r = b64d(m[1]);
    history.replaceState(null, '', location.pathname + location.search);
    if (!validPlacesResult(r)) { toast('نتیجه آوردن مکان معتبر نبود؛ دوباره بزن.'); return true; }
    var msgs = [], status = [], diag = {};
    var reasonFa = { ok: 'منتخب حساب فعال پیدا شد',
      auth: 'وارد نشده‌ای',
      'session-not-detected': 'نشست فعال دیده نشد؛ برای امنیت چیزی وارد نشد',
      'no-explicit-favorites': 'پاسخ صفحه منتخب صریح نداشت؛ برای امنیت چیزی وارد نشد' };
    ['snapp', 'tapsi'].forEach(function (id) {
      var s = r.results[id]; if (!s) return;
      var d = s.diag && typeof s.diag === 'object' ? s.diag : {};
      var acceptedPlaces = (s.places || []).filter(function (pl) { return validImportedPlace(pl, id); });
      var provenanceSkipped = (s.places || []).length - acceptedPlaces.length;
      diag[id] = { scanned: +d.scanned || 0, hinted: +d.hinted || 0,
        found: +d.found || acceptedPlaces.length,
        candidates: +d.candidates || 0, imported: acceptedPlaces.length,
        skipped: (+d.skipped || 0) + provenanceSkipped,
        skipReasons: (d.skipReasons && typeof d.skipReasons === 'object') ? d.skipReasons : {},
        reason: String(d.reason || s.status),
        signedIn: String(d.signedIn || 'unknown'), uiClicked: !!d.uiClicked,
        uiAttempts: +d.uiAttempts || 0, fetchSeen: +d.fetchSeen || 0, xhrSeen: +d.xhrSeen || 0,
        wsSeen: +d.wsSeen || 0, perfSeen: +d.perfSeen || 0, perfHinted: +d.perfHinted || 0,
        replayed: +d.replayed || 0, frameScanned: +d.frameScanned || 0,
        statuses: (d.statuses && typeof d.statuses === 'object') ? d.statuses : {},
        hookAtMs: +d.hookAtMs || 0, hookReadyState: String(d.hookReadyState || ''),
        hintKeys: Array.isArray(d.hintKeys) ? d.hintKeys.slice(0, 20) : [],
        paths: Array.isArray(d.paths) ? d.paths.slice(0, 10) : [] };
      if (provenanceSkipped) diag[id].skipReasons.provenance =
        (diag[id].skipReasons.provenance || 0) + provenanceSkipped;
      var line;
      if (s.status === 'ok' && acceptedPlaces.length) {
        savePlaces(filterDeleted(C.mergeImportedPlaces(places(), acceptedPlaces, id), deletedTombs()));
        store('arzanro:loggedIn:' + id, '1');
        line = C.faDigits(acceptedPlaces.length) + ' مکان از ' + SVC[id].fa + ' آمد و ذخیره شد' +
          ' (نامزد ' + C.faDigits(diag[id].candidates) +
          '، ردشده ' + C.faDigits(diag[id].skipped) + ')';
      } else {
        line = SVC[id].fa + ': ' + (reasonFa[diag[id].reason] || 'مکان قطعی پیدا نشد') +
          ' (پاسخ شبکه ' + C.faDigits(diag[id].scanned) +
          '، منتخب‌نما ' + C.faDigits(diag[id].hinted) +
          '، نامزد ' + C.faDigits(diag[id].candidates) +
          '، واردشده ' + C.faDigits(diag[id].imported) +
          '، ردشده ' + C.faDigits(diag[id].skipped) + ')';
      }
      msgs.push(line);
      status.push('<div><span class="dot ' + id + '"></span>' + esc(line) + '</div>');
    });
    var totalLine = 'جمعاً ' + C.faDigits(places().length) + ' مکان روی «' + entryModeFa() + '» ذخیره شد' +
      (isStandalone() ? ' ✓' : '؛ برای آیکن صفحه اصلی از دکمه‌ی «کپی لینک انتقال» پایین مکان‌ها استفاده کن.');
    msgs.push(totalLine);
    status.push('<div>' + esc(totalLine) + '</div>');
    store('arzanro:lastImportResult', JSON.stringify({ at: r.at, msgs: msgs, diag: diag }));
    $('importStatus').innerHTML = status.join('');
    renderPlaces(); renderAccounts();
    toast(msgs.join(' · ') || 'مکانی نیامد.');
    return true;
  }
  function handleHash() {
    var tm = /#arzanro-transfer=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
    if (tm) { history.replaceState(null, '', location.pathname + location.search);
      applyTransfer(tm[1]); return true; }
    if (handlePlacesHash()) return true;
    var m = /#arzanro-result=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
    if (!m) return false;
    var r = b64d(m[1]);
    /* Persist first, then clear the fragment: a SW-update reload right
     * after this must restore the prices, not flash them away. */
    if (validResult(r)) storeResult(r);
    history.replaceState(null, '', location.pathname + location.search);
    if (validResult(r)) { renderResults(r); return true; }
    toast('نتیجه قیمت معتبر نبود؛ دوباره مقایسه کن.');
    return false;
  }
  function restoreImportStatus() {
    var imp = null;
    try { imp = JSON.parse(store('arzanro:lastImportResult') || 'null'); } catch (e) {}
    if (!imp || !Array.isArray(imp.msgs) || !imp.msgs.length) return;
    $('importStatus').innerHTML = imp.msgs.map(function (m, i) {
      var id = i === 0 ? 'snapp' : 'tapsi';
      return '<div><span class="dot ' + id + '"></span>' + esc(m) + '</div>';
    }).join('');
  }
  function restoreResult() {
    var r = storedResult();
    if (!r) return false;
    renderResults(r);
    return true;
  }

  /* ---------- settings / diagnostics / setup ---------- */
  function importDiagLine(imp, id) {
    var d = imp && imp.diag && imp.diag[id];
    if (!d) return '—';
    var reasons = d.skipReasons ? Object.keys(d.skipReasons).filter(function (k) {
      return d.skipReasons[k] > 0;
    }).map(function (k) { return k + '×' + C.faDigits(d.skipReasons[k]); }).join('، ') : '';
    return 'دلیل ' + d.reason + ' | ورود ' + d.signedIn +
      ' | پاسخ شبکه ' + C.faDigits(d.scanned || 0) +
      ' | منتخب‌نما ' + C.faDigits(d.hinted || 0) +
      ' | نامزد ' + C.faDigits(d.candidates || 0) +
      ' | پیدا‌شده ' + C.faDigits(d.found || 0) +
      ' | واردشده ' + C.faDigits(d.imported || 0) +
      ' | ردشده ' + C.faDigits(d.skipped || 0) +
      (reasons ? ' (' + reasons + ')' : '') +
      ' | fetch ' + C.faDigits(d.fetchSeen || 0) + ' xhr ' + C.faDigits(d.xhrSeen || 0) +
      ' ws ' + C.faDigits(d.wsSeen || 0) + ' فریم ' + C.faDigits(d.frameScanned || 0) +
      ' | عملکرد ' + C.faDigits(d.perfSeen || 0) + '/' + C.faDigits(d.perfHinted || 0) +
      ' بازپخش ' + C.faDigits(d.replayed || 0) +
      ' | وضعیت‌ها ' + JSON.stringify(d.statuses || {}) +
      ' | کلیک مکان‌ها ' + (d.uiClicked ? 'شد' : 'نشد') + ' (' + C.faDigits(d.uiAttempts || 0) + ')' +
      ' | هوک ' + C.faDigits(d.hookAtMs || 0) + 'ms/' + (d.hookReadyState || '—') +
      (d.paths && d.paths.length ? ' | مسیرها ' + d.paths.join('، ') : '') +
      (d.hintKeys && d.hintKeys.length ? ' | کلیدها ' + d.hintKeys.join('، ') : '');
  }
  function diagText() {
    var imp = null; try { imp = JSON.parse(store('arzanro:lastImportResult') || 'null'); } catch (e) {}
    return ['ArzānRo نسخه وب ۲۲ (مثل اندروید ۰.۸.۲)',
      'اسنپ: ' + (isIn('snapp') ? 'وارد شده‌ای (نشانه محلی)' : 'وارد نشده‌ای') +
      ' | تپسی: ' + (isIn('tapsi') ? 'وارد شده‌ای (نشانه محلی)' : 'وارد نشده‌ای'),
      'مکان‌های ذخیره‌شده: ' + C.faDigits(places().length) + ' روی «' + entryModeFa() + '»' +
      ' (اصلی ' + C.faDigits(parsePlacesRaw(store(PLACES_KEY)).length) +
      '، پشتیبان ' + C.faDigits(parsePlacesRaw(store(PLACES_BACKUP_KEY)).length) + ')',
      'آخرین آوردن مکان: ' + (imp ? C.faClock(imp.at) + ' — ' + imp.msgs.join(' · ') : '—'),
      'عیب‌یابی آوردن اسنپ: ' + importDiagLine(imp, 'snapp'),
      'عیب‌یابی آوردن تپسی: ' + importDiagLine(imp, 'tapsi'),
      'آخرین قیمت: ' + (lastResult ? C.faClock(lastResult.at) : '—'),
      'مسیر: ' + (pick.origin && pick.destination ? 'انتخاب شده' : 'انتخاب نشده'),
      'نقشه: نقشه تپسی (وکتور)'].join('\n');
  }
  $('settingsBtn').onclick = function () {
    document.body.classList.add('settings-open');
    $('settings').style.display = 'block';
    renderSettingsPlaces(); $('diagText').textContent = diagText();
  };
  $('settingsClose').onclick = function () {
    document.body.classList.remove('settings-open');
    $('settings').style.display = 'none';
    setTimeout(function () { if (map) map.resize(); }, 60);
  };
  $('copyDiag').onclick = function () {
    var t = diagText();
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { toast('عیب‌یابی کپی شد.'); });
    else toast(t);
  };
  $('guideBtn').onclick = function () { location.href = 'guide.html'; };
  if ($('transferCopyBtn2')) $('transferCopyBtn2').onclick = copyTransfer;
  if ($('transferApplyBtn')) $('transferApplyBtn').onclick = function () {
    if (applyTransfer($('transferInput').value)) $('transferInput').value = '';
  };
  if ($('undoDeleteBtn')) $('undoDeleteBtn').onclick = undoDelete;
  if ($('clearImportedBtn')) $('clearImportedBtn').onclick = function () { clearPlaces(false); };
  if ($('clearAllPlacesBtn')) $('clearAllPlacesBtn').onclick = function () { clearPlaces(true); };
  function applySetup() {
    var done = store('arzanro:setupDone') === '1';
    $('setupBox').style.display = done ? 'none' : '';
    $('showSetup').style.display = done ? 'block' : 'none';
  }
  $('setupDoneBtn').onclick = function () { store('arzanro:setupDone', '1'); applySetup(); toast('راه‌اندازی پنهان شد؛ از این به بعد فقط با همین لینک.'); };
  $('showSetup').onclick = function () { store('arzanro:setupDone', '0'); applySetup(); $('setupBox').scrollIntoView({ behavior: 'smooth' }); };
  $('setupBtn').onclick = function () { store('arzanro:setupDone', '0'); applySetup(); $('setupBox').scrollIntoView({ behavior: 'smooth' }); };

  /* first-run notice, like Android */
  if (!store('arzanro:noticeAccepted')) $('notice').style.display = 'block';
  $('acceptBtn').onclick = function () { store('arzanro:noticeAccepted', '1'); $('notice').style.display = 'none'; };
  $('declineBtn').onclick = function () { $('notice').style.display = 'none'; toast('بدون قبول این توضیح نمی‌شود ادامه داد؛ صفحه را ببند.'); };

  if (sample) {
    $('sampleChip').innerHTML = '<span class="chip sample">داده نمونه</span>';
    $('mapSample').innerHTML = '<span class="chip sample">داده نمونه</span>';
    setTimeout(function () {
      renderResults({ v: 1, at: Date.now(), route: [{ lat: 35.701, lng: 51.391 }, { lat: 35.804, lng: 51.421 }],
        labels: ['میدان انقلاب', 'تجریش'], results: {
          snapp: { status: 'ok', options: [{ name: 'اسنپ اکو', priceToman: 84500, etaMin: 23, standard: true }, { name: 'اسنپ پلاس', priceToman: 112000 }] },
          tapsi: { status: 'ok', options: [{ name: 'عادی', priceToman: 76800, etaMin: 25, standard: true }, { name: 'عجله ندارم', priceToman: 69500 }, { name: 'تپسی پلاس', priceToman: 104000 }] } } });
    }, 600);
  }

  try { var _u = new URL(location.href); if (_u.searchParams.has('v')) { _u.searchParams.delete('v'); history.replaceState(null, '', _u.pathname + (_u.search || '') + location.hash); } } catch (e) {}
  restorePlaces();
  initMap(); renderFields(); renderPlaces(); renderAccounts(); applySetup(); restoreImportStatus();
  if (!handleHash() && !restoreResult() && !sample) $('main').innerHTML = emptyHtml();
  window.addEventListener('hashchange', function () { handleHash(); });
  window.addEventListener('pageshow', function () {
    restorePlaces(); renderPlaces();
    if (!lastResult) restoreResult();
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { restorePlaces(); renderPlaces(); }
  });
  if ('serviceWorker' in navigator && /^https:$/.test(location.protocol)) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) return;
      try { if (sessionStorage.getItem('arzanro:swReloaded') === '21') return;
        sessionStorage.setItem('arzanro:swReloaded', '21'); } catch (e) {}
      location.reload();
    });
    navigator.serviceWorker.register('sw.js?v=22', { updateViaCache: 'none' })
      .then(function (reg) { return reg.update(); }).catch(function () {});
  }
})();
