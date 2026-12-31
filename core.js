/* ArzanRo core: pure price/route logic shared by the compare page, the injected
 * service-page watcher, and the Node unit tests. No network, no storage here.
 * Price schemas follow the unofficial MIT-licensed Yeghadam project
 * (github.com/MehdiHadizadeh/yeghadam); see NOTICE.md. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ArzanCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var REFRESH_MIN_GAP_MS = 20000;   // manual refresh throttle
  var STALE_MS = 2 * 60 * 1000;     // quotes older than this are labelled old

  /* ---------- service routing (single source of truth) ----------
   * v0.4 bug: service WebViews created for hidden quoting were added
   * VISIBLE on top of the compare page, so Snapp kept appearing over
   * everything. Routing is explicit by service id end-to-end (tab, CTA,
   * quote, import, reload, manual pick); an unknown id maps to NOTHING,
   * never to Snapp by default. Native mirrors this table. */
  var SERVICES = [
    { id: 'snapp', fa: 'اسنپ', mono: 'س',
      home: 'https://app.snapp.taxi/', host: 'app.snapp.taxi',
      hosts: ['app.snapp.taxi', 'snapp.taxi', 'www.snapp.taxi'],
      quoteUrl: '/api/v3/price', quoteHost: 'app.snapp.taxi',
      packages: ['cab.snapp.passenger', 'cab.snapp.passenger.play'] },
    { id: 'tapsi', fa: 'تپسی', mono: 'ت',
      home: 'https://app.tapsi.cab/', host: 'app.tapsi.cab',
      hosts: ['app.tapsi.cab', 'tapsi.cab', 'www.tapsi.cab'],
      quoteUrl: 'https://api.tapsi.cab/api/v3.1/ride/preview',
      quoteHost: 'api.tapsi.cab',
      packages: ['taxi.tap30.passenger', 'taxi.tapsi.passenger',
        'taxi.tap30.passenger.play', 'taxi.tap30.passenger.ha'] }
  ];
  function serviceById(id) {
    for (var i = 0; i < SERVICES.length; i++) {
      if (SERVICES[i].id === id) return SERVICES[i];
    }
    return null;
  }
  function serviceIndex(id) {
    var s = serviceById(id);
    return s ? SERVICES.indexOf(s) : -1;
  }
  /* Candidate deep links carrying origin+destination into the installed
   * native app, best first. No documented Snapp/Tapsi route deep link was
   * found in public sources (2026-12-31); native tries each ONLY if
   * Android resolves it to that service's installed app, and route
   * acceptance inside the native app is never claimed. Mirrors Java. */
  function nativeOpenCandidates(id, points) {
    var s = serviceById(id);
    var pts = cleanPoints(points);
    if (!s || !pts) return [];
    var o = pts[0], d = pts[pts.length - 1];
    var params = 'origin_lat=' + o.lat + '&origin_lng=' + o.lng +
      '&destination_lat=' + d.lat + '&destination_lng=' + d.lng +
      '&origin=' + o.lat + ',' + o.lng +
      '&destination=' + d.lat + ',' + d.lng;
    if (id === 'tapsi') {
      var preview = 'preview?origin=' +
        encodeURIComponent(JSON.stringify([o.lng, o.lat])) +
        '&destinations=' + encodeURIComponent(JSON.stringify(
          pts.slice(1).map(function (p) { return [p.lng, p.lat]; })));
      return [
        { kind: 'deeplink', uri: 'tapsi://' + preview + '&' + params },
        { kind: 'deeplink', uri: 'tap30://' + preview + '&' + params },
        { kind: 'applink', uri: s.home + preview }
      ];
    }
    return [
      { kind: 'deeplink', uri: 'snapp://pre-ride?' + params },
      { kind: 'deeplink', uri: 'snapp://ride?' + params },
      { kind: 'applink', uri: s.home + 'pre-ride?' + params }
    ];
  }
  /* Which open path to take, given what Android resolved. */
  /* v0.6.1: route-ready beats native-app. Live test: native Snapp opened
   * but ignored the route, and no documented route deep link exists, so
   * «با اسنپ/تپسی برو» always opens the official web version with the
   * route ready, silently (no toast/notice). */
  function openPathSelection(installed, resolvedKind) { return 'web'; }
  function openNoticeFa(path, serviceFa, installed) { return ''; }
  function isTapsiPreviewPath(path) {
    return /(^|\/)preview\/?$/.test(String(path || ''));
  }
  /* v0.7.6: which on-screen dialog a GPS failure gets (Snapp-style):
   * 'off' -> turn location on, 'denied' -> grant permission, else none.
   * Native sends the kind; message sniffing is only a fallback. */
  function gpsDialogKind(kind, message) {
    if (kind === 'off' || kind === 'denied') return kind;
    var m = String(message || '');
    if (m.indexOf('خاموش') >= 0) return 'off';
    if (m.indexOf('اجازه موقعیت داده نشد') >= 0) return 'denied';
    return '';
  }
  function locationErrorFa(kind) {
    if (kind === 'denied') return 'اجازه موقعیت داده نشد؛ از تنظیمات گوشی اجازه موقعیت ArzānRo را بده یا پین را روی نقشه بگذار.';
    if (kind === 'off') return 'موقعیت‌یاب گوشی خاموش است؛ روشنش کن یا پین را روی نقشه بگذار.';
    return 'موقعیت پیدا نشد؛ پین را روی نقشه بگذار.';
  }
  /* Login sheet auto-close: signed in and off the auth page, having
   * transitioned from signed-out or from the auth page. Mirrors Java. */
  function loginSheetDecision(opts) {
    opts = opts || {};
    if (opts.mode !== 'login') return { close: false, retry: false };
    var close = opts.signedIn === true && opts.authPage !== true &&
      (opts.wasSignedIn !== true || opts.wasAuthPage === true);
    return { close: close, retry: close && !!opts.pending };
  }
  function serviceForHost(host) {
    var h = String(host || '').toLowerCase();
    for (var i = 0; i < SERVICES.length; i++) {
      if (SERVICES[i].hosts.indexOf(h) >= 0) return SERVICES[i].id;
    }
    return null;
  }
  /* Where a quote for this service must go, and only there. */
  function quoteTarget(id) {
    var s = serviceById(id);
    return s ? { id: s.id, host: s.quoteHost, url: s.quoteUrl } : null;
  }
  /* Auto-quote decision for the compare page: quote when the route is
   * complete and its key differs from the last auto-quoted key. Fires on
   * completion, on changing a point of a complete route (chip/search/
   * GPS/drag, debounced by the caller), and once for a restored route. */
  function shouldAutoQuoteRoute(complete, key, lastAutoSentKey) {
    return !!complete && !!key && key !== lastAutoSentKey;
  }

  /* ---------- coordinates / routes ---------- */
  function coord(v) {
    return (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) ? +v : NaN;
  }
  function validPoints(pts) {
    return Array.isArray(pts) && pts.length >= 2 && pts.length <= 6 && pts.every(function (p) {
      return p && isFinite(coord(p.lat)) && isFinite(coord(p.lng)) &&
        Math.abs(+p.lat) <= 90 && Math.abs(+p.lng) <= 180;
    });
  }
  function cleanPoints(pts) {
    if (!validPoints(pts)) return null;
    return pts.map(function (p) { return { lat: +p.lat, lng: +p.lng }; });
  }
  // Rounded to ~11 m so tiny pin-placement differences do not churn the route.
  function routeKey(pts) {
    if (!validPoints(pts)) return '';
    return pts.map(function (p) { return (+p.lat).toFixed(4) + ',' + (+p.lng).toFixed(4); }).join(';');
  }
  function distanceM(a, b) {
    var rad = function (d) { return d * Math.PI / 180; };
    var dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }
  function normalizeFa(s) {
    return String(s || '').replace(/[ـ‌]/g, '').replace(/[أإآ]/g, 'ا')
      .replace(/ي/g, 'ی').replace(/ك/g, 'ک');
  }

  /* ---------- Snapp ---------- */
  function snappPriceBody(points) {
    return {
      points: points.map(function (p) { return { lat: String(p.lat), lng: String(p.lng) }; }),
      price_ride_recom: false, options: {}, locale: 'fa-IR', os: 6, version: 0,
      categories: [1], voucher_code: '', flexi_step: 0
    };
  }
  function schemaKeys(json) {
    var keys = [];
    function add(prefix, obj) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
      Object.keys(obj).slice(0, 20).forEach(function (k) { keys.push(prefix + k); });
    }
    add('', json);
    if (json && json.data) add('data.', json.data);
    return keys.slice(0, 30);
  }
  // Returns {options:[{id,name,priceToman,etaMin,standard}], schemaKeys} or null on schema change.
  function parseSnapp(json) {
    if (!json || !json.data || !Array.isArray(json.data.services)) return null;
    var options = [];
    json.data.services.forEach(function (s) {
      if (!s) return;
      if (s.category_id != null && s.category_id !== 1) return; // car category only
      if (s.enabled === false) return;
      var finalRial = s.price && +s.price.final;
      if (!(finalRial > 0)) return;
      var id = s.id != null ? s.id : s.service_type;
      var eta = s.estimation && Array.isArray(s.estimation.eta) ? +s.estimation.eta[0] : null;
      options.push({
        id: String(id),
        name: (s.info && s.info.name) ? String(s.info.name) : 'اسنپ',
        priceToman: Math.round(finalRial / 10), // Snapp answers in rial
        etaMin: (eta > 0 && eta < 600) ? Math.round(eta) : null,
        standard: +id === 1
      });
    });
    return { options: options, schemaKeys: schemaKeys(json) };
  }

  /* ---------- Tapsi ---------- */
  var TAPSI_NAMES = {
    STANDARD: 'عادی', WAIT_AND_SAVE: 'عجله ندارم', PLUS: 'تپسی پلاس', TAPSI_MOTO: 'تپسی‌موتو',
    SHARED: 'سرویس با همسفر', SHARE: 'سرویس با همسفر', SHARED_RIDE: 'سرویس با همسفر',
    CARPOOL: 'سرویس با همسفر', POOL: 'سرویس با همسفر', LINE: 'سرویس با همسفر',
    TAPSI_LINE: 'سرویس با همسفر', HAMSAFAR: 'سرویس با همسفر'
  };
  function tapsiName(s) {
    if (TAPSI_NAMES[s.key]) return TAPSI_NAMES[s.key];
    var label = [s.title, s.name, s.subtitle, s.description].join(' ');
    if (/همسفر|shared|carpool/i.test(label)) return 'سرویس با همسفر';
    return 'سرویس دیگر';
  }
  function tapsiPriceBody(points, now) {
    var t = now == null ? Date.now() : now;
    var ll = function (p) { return { latitude: +p.lat, longitude: +p.lng }; };
    return {
      origin: ll(points[0]), destinations: points.slice(1).map(ll), rider: null,
      needTrunk: false, silentMode: false, waitingTime: 0, gateway: 'CAB', initiatedVia: 'WEB',
      metadata: {
        flowType: 'ORIGIN_FIRST', previewType: 'ORIGIN_FIRST',
        ttpEvents: { destinationSelectedAt: t - 60000, cabSelectedAt: t - 50000, originSelectedAt: t - 1000 }
      }
    };
  }
  // Tapsi gives no trip minutes, only the expected trip end as Tehran clock text.
  function tapsiTripMinutes(text, now) {
    var m = /([0-9۰-۹]{1,2}):([0-9۰-۹]{2})/.exec(String(text || ''));
    if (!m) return null;
    var num = function (s) {
      return +s.replace(/[۰-۹]/g, function (d) { return d.charCodeAt(0) - 0x06f0; });
    };
    var end = num(m[1]) * 60 + num(m[2]);
    if (!(end >= 0 && end < 1440)) return null;
    var t = ((((now == null ? Date.now() : now) / 60000 + 210) % 1440) + 1440) % 1440; // UTC+3:30
    var mins = Math.round((((end - t) % 1440) + 1440) % 1440);
    return mins > 0 && mins < 600 ? mins : null;
  }
  function parseTapsi(json, now) {
    if (!json || !json.data || !Array.isArray(json.data.tabs)) return null;
    var options = [];
    json.data.tabs.forEach(function (tab) {
      if (!tab || tab.key !== 'CAR') return;
      (tab.items || []).forEach(function (it) {
        var s = it && it.service;
        if (!s || s.isAvailable === false || !Array.isArray(s.prices)) return;
        var step = s.prices[s.defaultPriceStep || 0] || s.prices[0];
        if (!step || !(step.passengerShare > 0)) return;
        options.push({
          id: String(s.key || ''),
          name: tapsiName(s),
          priceToman: Math.round(step.passengerShare), // Tapsi answers in toman
          etaMin: tapsiTripMinutes(s.subtitle, now),
          standard: s.key === 'STANDARD'
        });
      });
    });
    return { options: options, schemaKeys: schemaKeys(json) };
  }
  function tapsiRoutePoints(search) {
    try {
      var q = new URLSearchParams(search);
      var o = JSON.parse(q.get('origin')), d = JSON.parse(q.get('destinations'));
      if (!Array.isArray(o) || !Array.isArray(d) || !d.length || !d.every(Array.isArray)) return null;
      var pts = [o].concat(d).map(function (p) { return { lat: +p[1], lng: +p[0] }; });
      return validPoints(pts) ? pts : null;
    } catch (e) { return null; }
  }
  function tapsiRouteUrl(points) {
    var origin = JSON.stringify([points[0].lng, points[0].lat]);
    var dests = JSON.stringify(points.slice(1).map(function (p) { return [p.lng, p.lat]; }));
    return 'https://app.tapsi.cab/preview?origin=' + encodeURIComponent(origin) +
      '&destinations=' + encodeURIComponent(dests);
  }

  /* ---------- comparison ---------- */
  function mainOption(options) {
    if (!options || !options.length) return null;
    for (var i = 0; i < options.length; i++) if (options[i].standard) return options[i];
    return options.slice().sort(function (a, b) { return a.priceToman - b.priceToman; })[0];
  }
  // a/b are main options (or null). Returns {cheapest:'a'|'b'|null, diffToman}
  function compareMain(a, b) {
    if (!a || !b) return { cheapest: null, diffToman: 0 };
    if (a.priceToman === b.priceToman) return { cheapest: null, diffToman: 0 };
    return a.priceToman < b.priceToman
      ? { cheapest: 'a', diffToman: b.priceToman - a.priceToman }
      : { cheapest: 'b', diffToman: a.priceToman - b.priceToman };
  }

  /* ---------- rate-limit / freshness gates ---------- */
  function refreshGate(lastAt, now) {
    var wait = REFRESH_MIN_GAP_MS - (now - (lastAt || 0));
    return wait > 0 ? { ok: false, waitMs: wait } : { ok: true, waitMs: 0 };
  }
  function shouldAutoQuote(routeKeyNow, lastAutoKey) {
    return !!routeKeyNow && routeKeyNow !== lastAutoKey;
  }
  function isStale(at, now) { return !at || now - at > STALE_MS; }

  /* ---------- map-first route state (picked once in ArzanRo) ---------- */
  function cleanPoint(p) {
    if (!p || !isFinite(coord(p.lat)) || !isFinite(coord(p.lng)) ||
        Math.abs(+p.lat) > 90 || Math.abs(+p.lng) > 180) return null;
    return { lat: +p.lat, lng: +p.lng };
  }
  function cleanLabel(s) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > 90 ? s.slice(0, 90) : s;
  }
  function emptyRoute() {
    return { origin: null, destination: null, originLabel: '', destinationLabel: '' };
  }
  function cloneRoute(r) {
    r = r || emptyRoute();
    return {
      origin: cleanPoint(r.origin), destination: cleanPoint(r.destination),
      originLabel: cleanLabel(r.originLabel), destinationLabel: cleanLabel(r.destinationLabel)
    };
  }
  function setRoutePoint(route, which, point, label) {
    var r = cloneRoute(route);
    var p = cleanPoint(point);
    if (which !== 'origin' && which !== 'destination') return r;
    r[which] = p;
    r[which + 'Label'] = p ? cleanLabel(label || 'نقطه روی نقشه') : '';
    return r;
  }
  function clearRoutePoint(route, which) { return setRoutePoint(route, which, null, ''); }
  function swapRoute(route) {
    var r = cloneRoute(route);
    return {
      origin: r.destination, destination: r.origin,
      originLabel: r.destinationLabel, destinationLabel: r.originLabel
    };
  }
  function routePoints(route) {
    var r = cloneRoute(route);
    return r.origin && r.destination ? [r.origin, r.destination] : null;
  }
  function serializeRoute(route) { return JSON.stringify(cloneRoute(route)); }
  function parseRoute(json) {
    try { return cloneRoute(typeof json === 'string' ? JSON.parse(json) : json); }
    catch (e) { return emptyRoute(); }
  }
  function normalizePlace(place) {
    if (!place) return null;
    var p = cleanPoint(place.point || place);
    if (!p) return null;
    return { point: p, label: cleanLabel(place.label || 'نقطه روی نقشه') };
  }
  function recentKey(route) {
    var pts = routePoints(route);
    return pts ? routeKey(pts) : '';
  }
  function upsertRecent(recents, route, max) {
    var r = cloneRoute(route);
    if (!routePoints(r)) return Array.isArray(recents) ? recents.slice(0, max || 5) : [];
    var key = recentKey(r);
    var out = [{ route: r, at: Date.now() }];
    (Array.isArray(recents) ? recents : []).forEach(function (item) {
      var old = item && item.route ? cloneRoute(item.route) : null;
      if (old && routePoints(old) && recentKey(old) !== key) {
        out.push({ route: old, at: +item.at || 0 });
      }
    });
    return out.slice(0, max || 5);
  }
  function parseRecents(json, max) {
    try {
      var arr = typeof json === 'string' ? JSON.parse(json) : json;
      if (!Array.isArray(arr)) return [];
      var out = [];
      arr.forEach(function (item) {
        var r = item && item.route ? cloneRoute(item.route) : null;
        if (r && routePoints(r)) out.push({ route: r, at: +item.at || 0 });
      });
      return out.slice(0, max || 5);
    } catch (e) { return []; }
  }

  /* ---------- Nominatim (address search / reverse labels) ---------- */
  function shortLabel(name, displayName, address) {
    var parts = [];
    function add(v) {
      v = cleanLabel(v);
      if (v && parts.indexOf(v) < 0) parts.push(v);
    }
    add(name);
    if (address) {
      add(address.road || address.pedestrian || address.footway || address.path);
      add(address.neighbourhood || address.suburb || address.quarter);
      add(address.city || address.town || address.village || address.county);
    }
    if (!parts.length && displayName) {
      String(displayName).split(',').slice(0, 3).forEach(add);
    }
    return cleanLabel(parts.slice(0, 3).join('، ')) || 'نقطه روی نقشه';
  }
  function nominatimSearchUrl(query, bounds) {
    var q = String(query || '').trim();
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2' +
      '&accept-language=fa&countrycodes=ir&limit=6&addressdetails=1&q=' +
      encodeURIComponent(q);
    if (bounds && isFinite(bounds.west) && isFinite(bounds.north) &&
        isFinite(bounds.east) && isFinite(bounds.south)) {
      url += '&viewbox=' + [bounds.west, bounds.north, bounds.east, bounds.south]
        .map(function (v) { return (+v).toFixed(5); }).join(',') + '&bounded=0';
    }
    return url;
  }
  function nominatimReverseUrl(point) {
    var p = cleanPoint(point);
    if (!p) return '';
    return 'https://nominatim.openstreetmap.org/reverse?format=jsonv2' +
      '&accept-language=fa&addressdetails=1&zoom=17&lat=' + p.lat.toFixed(6) +
      '&lon=' + p.lng.toFixed(6);
  }
  function parseNominatimSearch(json) {
    if (!Array.isArray(json)) return [];
    var out = [];
    json.forEach(function (item) {
      var p = item ? cleanPoint({ lat: item.lat, lng: item.lon }) : null;
      if (!p) return;
      out.push({
        point: p,
        label: shortLabel(item.name, item.display_name, item.address),
        detail: cleanLabel(String(item.display_name || '').split(',').slice(0, 4).join('، '))
      });
    });
    return out.slice(0, 6);
  }
  function parseNominatimReverse(json) {
    if (!json || json.error) return 'نقطه روی نقشه';
    return shortLabel(json.name, json.display_name, json.address);
  }
  function geocodeCacheKey(point) {
    var p = cleanPoint(point);
    return p ? p.lat.toFixed(4) + ',' + p.lng.toFixed(4) : '';
  }

  /* v0.7.4 route display (Tapsi-like blue road route): OSRM public
   * router geometry; failure falls back to a dotted straight line and
   * never blocks prices. Duration only from real routing/quote data. */
  function osrmRouteUrl(pts) {
    var clean = cleanPoints(pts);
    if (!clean || clean.length !== 2) return '';
    return 'https://router.project-osrm.org/route/v1/driving/' +
      clean.map(function (q) { return q.lng.toFixed(6) + ',' + q.lat.toFixed(6); }).join(';') +
      '?overview=full&geometries=geojson';
  }
  function parseOsrmRoute(json) {
    var r = json && json.code === 'Ok' && Array.isArray(json.routes) ? json.routes[0] : null;
    var coords = r && r.geometry && Array.isArray(r.geometry.coordinates)
      ? r.geometry.coordinates : null;
    if (!coords || coords.length < 2) return null;
    var out = [];
    for (var i = 0; i < coords.length; i++) {
      var c = coords[i];
      if (!Array.isArray(c) || !isFinite(+c[0]) || !isFinite(+c[1])) return null;
      out.push([+c[0], +c[1]]);
    }
    var dur = +r.duration;
    return { coords: out,
      durationMin: isFinite(dur) && dur > 0 ? Math.max(1, Math.round(dur / 60)) : null };
  }
  function routeMidpoint(coords) {
    if (!Array.isArray(coords) || !coords.length) return null;
    var c = coords[Math.floor(coords.length / 2)];
    return Array.isArray(c) ? { lat: +c[1], lng: +c[0] } : null;
  }
  function arrivalClock(nowMs, durationMin) {
    if (!isFinite(+durationMin) || +durationMin <= 0) return '';
    return faClock((+nowMs || Date.now()) + (+durationMin) * 60000);
  }

  /* Which services to quote now. Auto: once per route per service.
   * Manual: both, but throttled when this route already has quotes. */
  function quotePlan(opts) {
    opts = opts || {};
    var key = opts.routeKey || '';
    var lastAuto = Array.isArray(opts.lastAutoKeys) ? opts.lastAutoKeys : ['', ''];
    if (!key) return { quote: [false, false], blocked: true, waitMs: 0, reason: 'noroute' };
    if (opts.manual) {
      var gate = refreshGate(opts.lastManualAt || 0, opts.now || Date.now());
      if (opts.hasQuotes && !gate.ok) {
        return { quote: [false, false], blocked: true, waitMs: gate.waitMs, reason: 'throttle' };
      }
      return { quote: [true, true], blocked: false, waitMs: 0, reason: 'manual' };
    }
    var quote = [lastAuto[0] !== key, lastAuto[1] !== key];
    return {
      quote: quote, blocked: !quote[0] && !quote[1], waitMs: 0,
      reason: quote[0] || quote[1] ? 'auto' : 'already'
    };
  }

  /* ---------- map tiles: provider fallback (no API key) ----------
   * v0.3 used CARTO light_all; since 25 Sep 2026 CARTO raster basemaps
   * require an API key and serve an «API KEY REQUIRED» placeholder tile
   * without one (seen on Mohammad Reza's phone). Primary is now plain
   * OpenStreetMap, fallback Esri World Street Map, then a visible banner. */
  var TILE_PROVIDERS = {
    'tapsi-vector': {
      label: 'نقشه تپسی (وکتور)',
      url: 'https://tap30.services/v20250416/data/iran-vector/{z}/{x}/{y}.pbf',
      attribution: '© OpenStreetMap · نقشه تپسی'
    },
    'snapp-vector': {
      label: 'نقشه اسنپ (وکتور)',
      url: 'https://tile.snappmaps.ir/data/v4/{z}/{x}/{y}.pbf',
      attribution: '© OpenStreetMap · نقشه اسنپ'
    },
    'osm-fallback': {
      label: 'OpenStreetMap (پشتیبان)',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '© OpenStreetMap'
    },
    osm: {
      label: 'OpenStreetMap',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '© OpenStreetMap'
    },
    esri: {
      label: 'Esri',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/' +
        'World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      attribution: '© Esri © OpenStreetMap'
    }
  };
  /* stats: {provider:'snapp-vector'|'osm-fallback'|'osm'|'esri', ok, err}. Returns 'stay'|'switch'|'banner'.
   * Switch once from OSM to Esri when tiles are clearly failing; banner when
   * the fallback fails too. A few stray errors among many good tiles stay. */
  function tileFallbackDecision(stats) {
    var ok = Math.max(0, +((stats || {}).ok) || 0);
    var err = Math.max(0, +((stats || {}).err) || 0);
    var failing = (ok === 0 && err >= 6) ||
      (err >= 12 && err / (ok + err) >= 0.8);
    if (!failing) return 'stay';
    var prov = stats && stats.provider;
    if (prov === 'tapsi-vector' || prov === 'snapp-vector') return 'switch'; // -> next vector / OSM raster
    if (prov === 'osm-fallback' || prov === 'osm') return 'switch'; // -> Esri
    return 'banner';
  }
  function tileDiagFa(stats) {
    stats = stats || {};
    var provider = TILE_PROVIDERS[stats.provider] || TILE_PROVIDERS.osm;
    var s = provider.label + '، موفق ' + faDigits(Math.max(0, +stats.ok || 0)) +
      '، خطا ' + faDigits(Math.max(0, +stats.err || 0));
    if (stats.glyphOk != null || stats.glyphErr != null) {
      s += ' | گلیف موفق ' + faDigits(Math.max(0, +stats.glyphOk || 0)) +
        ' خطا ' + faDigits(Math.max(0, +stats.glyphErr || 0));
    }
    if (stats.gl != null) s += ' | WebGL ' + (stats.gl ? 'هست' : 'نیست');
    if (stats.styleLoaded != null) {
      s += ' | استایل ' + (stats.styleLoaded ? 'لود شد' : 'لود نشد');
    }
    if (stats.probe) s += ' | پروب تایل: ' + stats.probe;
    if (stats.fallbackReason) s += ' | دلیل پشتیبان: ' + stats.fallbackReason;
    return s;
  }
  /* v0.6.1 zero-progress watchdog: live v0.6 diagnostics showed tile
   * ok=0 AND err=0 (tiles never requested / worker or GL silently dead),
   * so error-count fallback never fired. No first tile within the budget
   * means switch to the raster fallback, whatever the error count. */
  var MAP_WATCHDOG_MS = 7000;
  function mapWatchdogDecision(stats, elapsedMs) {
    if (stats && (+stats.ok || 0) > 0) return 'stay';
    return (+elapsedMs || 0) >= MAP_WATCHDOG_MS ? 'switch' : 'stay';
  }

  /* ---------- saved places import (Snapp/Tapsi -> ArzanRo chips) ----------
   * Extraction runs INSIDE each official service page; only sanitized
   * {name, address, lat, lng} fields may cross the bridge. No documented
   * saved-addresses API exists, so discovery accepts ONLY explicit
   * favorite/saved-address structures in the active session's own JSON
   * responses. Page storage and place-shaped suggested/recent/public
   * data are refused; manual pick remains the fallback. */
  var IMPORT_MIN_GAP_MS = 30000;    // one import run per 30 s at most
  var IMPORT_MAX_PLACES = 60;
  var PLACE_DEDUPE_M = 25;          // near-identical coords only, with same name+service
  // Iran-ish bounding box: saved places outside it are not his taxi places.
  function iranishPoint(p) {
    var c = cleanPoint(p);
    return c && c.lat >= 24 && c.lat <= 40.5 && c.lng >= 44 && c.lng <= 63.5 ? c : null;
  }
  var SENSITIVE_KEY = /token|auth|session|phone|otp|password|secret|cookie|credential/i;
  function isSensitiveKey(k) { return SENSITIVE_KEY.test(String(k || '')); }
  var PLACE_URL_HINT = /(?:^|[\/_-])(?:favorites?|favourites?|saved[-_]?places?|saved[-_]?addresses|favorite[-_]?places?|bookmarked[-_]?places?|address[-_]?book)(?:$|[\/_?&#-])/i;
  function placeUrlHint(url) { return PLACE_URL_HINT.test(String(url || '')); }
  var PROVENANCE_VERSION = 2;
  function cleanProvenanceEntry(e) {
    if (!e || e.v !== PROVENANCE_VERSION) return null;
    if (e.service !== 'snapp' && e.service !== 'tapsi') return null;
    var manual = e.method === 'manual' && e.kind === 'manual';
    var favorite = e.method === 'network' && e.kind === 'favorite';
    if (!manual && !favorite) return null;
    var epoch = Math.floor(+e.epoch), at = Math.floor(+e.at);
    if (!(epoch >= 0) || !(at > 0)) return null;
    return { v: PROVENANCE_VERSION, service: e.service, method: e.method,
      kind: e.kind, epoch: epoch, at: at };
  }
  function cleanProvenance(place, sources) {
    var raw = place && Array.isArray(place.provenance) ? place.provenance : [];
    var out = [];
    raw.forEach(function (e) {
      var c = cleanProvenanceEntry(e);
      if (c && sources.indexOf(c.service) >= 0 && !out.some(function (x) {
        return x.service === c.service && x.method === c.method &&
          x.kind === c.kind && x.epoch === c.epoch && x.at === c.at;
      })) out.push(c);
    });
    if (place && place.manual) sources.forEach(function (service) {
      if (!out.some(function (x) { return x.service === service && x.kind === 'manual'; })) {
        out.push({ v: PROVENANCE_VERSION, service: service, method: 'manual',
          kind: 'manual', epoch: 0, at: Math.floor(+place.importedAt) > 0
            ? Math.floor(+place.importedAt) : 1 });
      }
    });
    return out;
  }
  function provenanceFor(place, service, kind) {
    return !!place && (place.provenance || []).some(function (e) {
      return e.service === service && (!kind || e.kind === kind);
    });
  }
  // Canonical name for dedupe/mapping: Persian normalization + synonyms.
  function canonicalPlaceName(name) {
    var s = normalizeFa(name).toLowerCase()
      .replace(/[‌\s\-_]+/g, '')
      .replace(/[«»"'()]/g, '');
    if (s === 'خانه' || s === 'منزل' || s === 'home' || s === 'خونه') return 'home';
    if (s === 'محلکار' || s === 'کار' || s === 'work' || s === 'دفتر' ||
        s === 'office' || s === 'محل') return 'work';
    return s;
  }
  function placeKind(name) {
    var c = canonicalPlaceName(name);
    return c === 'home' || c === 'work' ? c : '';
  }
  /* Junk names harvested from map-tile/config data inside the service
   * pages (live Tapsi import, 2026-12-31: venues.mbtiles,
   * house_numbers.mbtiles, work/closure.mbtiles/, work/poi.mbtiles/,
   * iran, پیشنهاد تپسی). Filenames, paths, URLs, technical tokens and
   * generic country/suggestion labels are not saved places. */
  var GENERIC_PLACE_NAMES = ['iran', 'ایران', 'پیشنهادتپسی', 'پیشنهاداسنپ',
    'suggestion', 'suggestions', 'recommended', 'venues', 'poi', 'tiles',
    'tile', 'mbtiles', 'layers', 'layer', 'source', 'sources'];
  function isJunkPlaceName(name) {
    var s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    if (!s) return true;
    if (/:\/\//.test(s) || /^www\./i.test(s)) return true; // URL
    if (/\.mbtiles\b/i.test(s)) return true;
    if (!/\s/.test(s) &&
        /\.(json|png|jpe?g|svg|webp|gif|js|css|html?|xml|txt|db|sqlite|bin|dat|pbf|mvt|woff2?|ttf)$/i.test(s)) {
      return true;                                    // filename
    }
    // No-space latin technical token: house_numbers, poi-layer, map.tiles
    if (/^[A-Za-z0-9]+([._\-][A-Za-z0-9]+)+$/.test(s)) return true;
    if (/(mbtiles|tileset|house_numbers|glyphs|sprite)/i.test(s)) return true;
    return GENERIC_PLACE_NAMES.indexOf(canonicalPlaceName(s)) >= 0;
  }
  /* Generic city/province entries (شهر تهران، کرج، استان البرز…) are
   * service-area options, not the user's saved places. v22: a name made
   * only of city/province/generic words is generic whatever address the
   * service attached (district/region text included); a bare city name
   * survives only with a street-level address (خیابان/کوچه/میدان/پلاک…).
   * Home/work/custom labels and manual stars are never filtered. */
  var GENERIC_CITY_NAMES = ['تهران','کرج','مشهد','اصفهان','شیراز','تبریز','قم',
    'اهواز','کرمانشاه','ارومیه','رشت','زاهدان','همدان','کرمان','یزد','اردبیل',
    'بندرعباس','اراک','زنجان','سنندج','قزوین','خرمآباد','گرگان','ساری','بابل',
    'بابلسر','آمل','قائمشهر','اسلامشهر','شهریار','قدس','ملارد','ورامین','پیشوا',
    'دماوند','پردیس','بومهن','رودهن','لواسان','شمیران','شهرری','ری','تجریش',
    'نیشابور','سبزوار','کاشان','دزفول','آبادان','خرمشهر','بروجرد','ملایر','مراغه',
    'بجنورد','بیرجند','ایلام','یاسوج','شهرکرد','بوشهر','بندرلنگه','قشم','کیش',
    'سمنان','شاهرود','دامغان','گنبدکاووس','علیآباد','کردکوی','بندرگز','رامسر',
    'تنکابن','چالوس','نوشهر','نور','محمودآباد','فریدونکنار','بهشهر','نکا','جویبار',
    'لاهیجان','لنگرود','رودسر','آستارا','تالش','انزلی','بندرانزلی','فومن','صومعهسرا',
    'خوی','مهاباد','بوکان','سقز','مریوان','بانه','پیرانشهر','نقده','میاندوآب',
    'مرند','اهر','میانه','بناب','سراب','هشترود','کلیبر','جلفا','شبستر',
    'البرز','خراسانرضوی','خراسانشمالی','خراسانجنوبی','آذربایجانشرقی','آذربایجانغربی',
    'خوزستان','فارس','گیلان','مازندران','گلستان','مرکزی','لرستان','کهگیلویهوبویراحمد',
    'چهارمحالوبختیاری','سیستانوبلوچستان','هرمزگان','کردستان','tehran','karaj',
    'mashhad','isfahan','esfahan','shiraz','tabriz','qom','ahvaz','kermanshah',
    'urmia','rasht','zahedan','hamadan','kerman','yazd','ardabil','bandarabbas',
    'arak','zanjan','sanandaj','qazvin','gorgan','sari','babol','alborz','iran'];
  var GENERIC_WORDS = ['شهر','استان','شهرستان','بخش','منطقه','ناحیه','محدوده',
    'ایران','بزرگ','مرکزی','حومه','اطراف','city','province','region','state',
    'county','district','area','greater','metro'];
  var STREET_MARKERS = ['خیابان','کوچه','بلوار','میدان','پلاک','جاده','بزرگراه',
    'اتوبان','چهارراه','سه راه','بن بست','بن‌بست','گذر','پیروزی','ولیعصر'];
  function genericCityCanon(s) {
    return canonicalPlaceName(s).replace(/[،,.\-–—\/\\|()«»"':;]/g, '');
  }
  function stripGenericWords(c) {
    var rest = c, changed = true;
    var words = GENERIC_CITY_NAMES.concat(GENERIC_WORDS)
      .slice().sort(function (a, b) { return b.length - a.length; });
    while (changed && rest) {
      changed = false;
      for (var i = 0; i < words.length; i++) {
        if (rest.indexOf(words[i]) === 0) { rest = rest.slice(words[i].length); changed = true; break; }
        if (rest.length > words[i].length &&
            rest.slice(rest.length - words[i].length) === words[i]) {
          rest = rest.slice(0, rest.length - words[i].length); changed = true; break;
        }
      }
    }
    return rest;
  }
  function hasStreetDetail(address) {
    var a = String(address || '');
    return STREET_MARKERS.some(function (m) { return a.indexOf(m) >= 0; });
  }
  function isGenericCityPlace(name, address) {
    var c = genericCityCanon(name);
    if (!c || c === 'home' || c === 'work') return false;
    if (stripGenericWords(c)) return false; /* real name beyond city words */
    /* Name is only city/province/generic words. Keep only when the
     * address is street-level AND the name is a single bare city. */
    var bare = GENERIC_CITY_NAMES.indexOf(c) >= 0;
    return !(bare && hasStreetDetail(address));
  }
  function isGenericRegionNode(node) {
    var t = String((node && (node.type || node.category || node.kind || node.level)) || '')
      .toLowerCase().replace(/[^a-z]/g, '');
    return ['city','region','province','state','county','district','districtcity',
      'municipality','town','village','area','zone','servicearea']
      .indexOf(t) >= 0;
  }
  function cleanPlaceName(s, allowJunk) {
    s = String(s == null ? '' : s).replace(/[\\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (/^[\d۰-۹\s+\-()]+$/.test(s)) return ''; // phone/number-like, not a name
    if (!allowJunk && isJunkPlaceName(s)) return '';
    return s.slice(0, 60).trim();
  }
  function cleanPlaceAddress(s) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > 160 ? s.slice(0, 160) : s;
  }
  // One sanitized imported place, or null. sources: subset of [snapp,tapsi].
  function cleanImportedPlace(place) {
    if (!place) return null;
    var p = iranishPoint(place.point || place);
    var keep = !!place.manual;
    var name = cleanPlaceName(place.name || place.label || place.title, keep);
    if (!p || !name) return null;
    if (!keep && isGenericCityPlace(name, place.address || '')) return null;
    var sources = [];
    (Array.isArray(place.sources) ? place.sources : [place.source]).forEach(function (s) {
      if ((s === 'snapp' || s === 'tapsi') && sources.indexOf(s) < 0) sources.push(s);
    });
    (Array.isArray(place.provenance) ? place.provenance : []).forEach(function (e) {
      var c = cleanProvenanceEntry(e);
      if (c && sources.indexOf(c.service) < 0) sources.push(c.service);
    });
    return {
      name: name,
      address: cleanPlaceAddress(place.address || ''),
      lat: p.lat, lng: p.lng,
      sources: sources,
      manual: !!place.manual,
      starred: !!place.starred,
      provenance: cleanProvenance(place, sources)
    };
  }
  function samePlace(a, b) {
    if (!a || !b) return false;
    var ca = canonicalPlaceName(a.name), cb = canonicalPlaceName(b.name);
    if (!ca || ca !== cb || distanceM(a, b) > PLACE_DEDUPE_M) return false;
    var as = Array.isArray(a.sources) ? a.sources : (a.source ? [a.source] : []);
    var bs = Array.isArray(b.sources) ? b.sources : (b.source ? [b.source] : []);
    if (a.manual || b.manual) return true;
    if (!as.length || !bs.length) return true; /* same extraction context */
    return as.some(function (x) { return bs.indexOf(x) >= 0; });
  }
  function mergeTwoPlaces(a, b) {
    var out = cleanImportedPlace(a);
    var other = cleanImportedPlace(b);
    if (!out) return other;
    if (!other) return out;
    other.sources.forEach(function (s) {
      if (out.sources.indexOf(s) < 0) out.sources.push(s);
    });
    out.manual = out.manual || other.manual;
    out.starred = out.starred || other.starred;
    if ((other.address || '').length > (out.address || '').length) {
      out.address = other.address; // prefer the richer address label
    }
    // Prefer a real name over a generic one.
    if (canonicalPlaceName(out.name) === 'مکانذخیرهشده' &&
        canonicalPlaceName(other.name) !== 'مکانذخیرهشده') out.name = other.name;
    out.provenance = cleanProvenance({ manual: out.manual,
      provenance: (out.provenance || []).concat(other.provenance || []) },
      out.sources);
    return out;
  }
  /* Merge incoming places from one service into the current list.
   * Re-import replaces that service's previous AUTO set; manual picks and
   * the other service's places are untouched. Dedupes by proximity and/or
   * normalized name; merged source becomes both services. */
  /* Starred favorites first, stable otherwise. */
  function sortImportedPlaces(places) {
    return (Array.isArray(places) ? places.slice() : [])
      .map(function (p, i) { return { p: p, i: i }; })
      .sort(function (a, b) {
        return ((b.p.starred ? 1 : 0) - (a.p.starred ? 1 : 0)) || (a.i - b.i);
      })
      .map(function (x) { return x.p; });
  }
  /* v0.8.1 user order: Settings reorder is the order everywhere
   * (home + picker rows). Import preserves the user's order for
   * places that still exist — including sole-service places that are
   * replaced by the fresh import — and appends genuinely new places
   * at the end. No starred-first resorting on merge/parse. */
  function reorderImportedPlace(places, from, to) {
    var out = Array.isArray(places) ? places.slice() : [];
    from = Math.floor(+from); to = Math.floor(+to);
    if (!isFinite(from) || !isFinite(to) || from < 0 || from >= out.length) {
      return out;
    }
    to = Math.max(0, Math.min(out.length - 1, to));
    if (from === to) return out;
    var moved = out.splice(from, 1)[0];
    out.splice(to, 0, moved);
    return out;
  }
  function moveImportedPlace(places, index, dir) {
    return reorderImportedPlace(places, index, (+index) + (dir < 0 ? -1 : 1));
  }
  function mergeImportedPlaces(current, incoming, service) {
    var starredBefore = (Array.isArray(current) ? current : [])
      .map(cleanImportedPlace).filter(function (p) { return p && p.starred; });
    var out = [];       // {p, order} kept places, order = user position
    var replaced = [];  // sole-service auto places awaiting fresh match
    (Array.isArray(current) ? current : []).forEach(function (place, idx) {
      var p = cleanImportedPlace(place);
      if (!p) return;
      if (!p.manual && service) {
        p.sources = p.sources.filter(function (s) { return s !== service; });
        p.provenance = (p.provenance || []).filter(function (e) {
          return e.service !== service;
        });
        if (!p.sources.length) { replaced.push({ p: p, order: idx }); return; }
      }
      out.push({ p: p, order: idx });
    });
    var newSeq = 0;
    (Array.isArray(incoming) ? incoming : []).forEach(function (place) {
      var p = cleanImportedPlace(place);
      if (!p) return;
      if (service) {
        // SECURITY: uncertain provenance is refused, never imported.
        if (!provenanceFor(p, service, 'favorite')) return;
        if (p.sources.indexOf(service) < 0) p.sources.push(service);
        p.sources = p.sources.filter(function (s) {
          return s === service || provenanceFor(p, s, 'favorite') ||
            provenanceFor(p, s, 'manual');
        });
      }
      var hit = -1;
      for (var i = 0; i < out.length; i++) {
        if (samePlace(out[i].p, p)) { hit = i; break; }
      }
      if (hit >= 0) { out[hit].p = mergeTwoPlaces(out[hit].p, p); return; }
      // Same place returning from this service's fresh set: keep the
      // exact slot the user gave it before the replacement.
      var rHit = -1;
      for (var j = 0; j < replaced.length; j++) {
        if (samePlace(replaced[j].p, p)) { rHit = j; break; }
      }
      if (rHit >= 0) {
        var slot = replaced.splice(rHit, 1)[0];
        out.push({ p: mergeTwoPlaces(slot.p, p), order: slot.order });
      } else {
        out.push({ p: p, order: 100000 + (newSeq++) });
      }
    });
    // Star only survives on a place still present after replacement.
    // No starred resurrection: account switch/full replacement must be
    // able to remove the previous account's auto places for good.
    starredBefore.forEach(function (old) {
      out.forEach(function (e) { if (samePlace(e.p, old)) e.p.starred = true; });
    });
    return out.sort(function (a, b) { return a.order - b.order; })
      .map(function (e) { return e.p; })
      .slice(0, IMPORT_MAX_PLACES);
  }
  function parseImportedPlacesWithReport(json) {
    try {
      var arr = typeof json === 'string' ? JSON.parse(json) : json;
      if (!Array.isArray(arr)) return { places: [], purged: 0 };
      var out = [], purged = 0;
      arr.forEach(function (place) {
        var p = cleanImportedPlace(place);
        if (!p) { purged++; return; }
        if (!p.manual) {
          var before = p.sources.slice();
          p.sources = p.sources.filter(function (service) {
            return provenanceFor(p, service, 'favorite');
          });
          p.provenance = (p.provenance || []).filter(function (e) {
            return e.kind === 'favorite' && p.sources.indexOf(e.service) >= 0;
          });
          if (p.sources.length !== before.length) purged++;
          if (!p.sources.length) return;
        }
        out.push(p);
      });
      return { places: out.slice(0, IMPORT_MAX_PLACES),
        purged: purged };
    } catch (e) { return { places: [], purged: 0 }; }
  }
  function parseImportedPlaces(json) {
    return parseImportedPlacesWithReport(json).places;
  }
  function provenanceDiagFa(places) {
    var counts = {};
    (Array.isArray(places) ? places : []).forEach(function (p) {
      (p.provenance || []).forEach(function (e) {
        var k = e.service + '/' + e.method + '/' + e.kind +
          '/epoch' + e.epoch + '/' + faClock(e.at);
        counts[k] = (counts[k] || 0) + 1;
      });
    });
    var keys = Object.keys(counts).sort();
    return keys.length ? keys.map(function (k) {
      return k + '×' + faDigits(counts[k]);
    }).join('، ') : '—';
  }
  /* Map an imported خانه/محل کار onto the existing chips only when that
   * chip is still empty. A manually saved chip is never overwritten; a
   * differing imported place stays a separate chip and is reported. */
  function applyImportedHomeWork(savedPlaces, imported) {
    var places = {};
    ['home', 'work'].forEach(function (k) {
      var v = normalizePlace(savedPlaces && savedPlaces[k]);
      if (v) places[k] = v;
    });
    var conflicts = [];
    (Array.isArray(imported) ? imported : []).forEach(function (place) {
      var p = cleanImportedPlace(place);
      if (!p) return;
      var kind = placeKind(p.name);
      if (!kind) return;
      if (!places[kind]) {
        places[kind] = {
          point: { lat: p.lat, lng: p.lng },
          label: p.address || p.name
        };
      } else if (distanceM(places[kind].point, p) >= PLACE_DEDUPE_M &&
                 conflicts.indexOf(kind) < 0) {
        conflicts.push(kind);
      }
    });
    return { places: places, conflicts: conflicts };
  }
  function importGate(lastAt, now, running) {
    if (running) return { ok: false, waitMs: 0, reason: 'running' };
    var wait = IMPORT_MIN_GAP_MS - (now - (lastAt || 0));
    return wait > 0 && lastAt
      ? { ok: false, waitMs: wait, reason: 'throttle' }
      : { ok: true, waitMs: 0, reason: 'ok' };
  }
  // Manual-pick name suggestion from the tapped element's label text.
  function guessPlaceName(label) {
    var s = cleanPlaceName(label);
    var kind = placeKind(s);
    if (kind === 'home') return 'خانه';
    if (kind === 'work') return 'محل کار';
    if (s && s.length <= 40 && !/درخواست|لغو|پرداخت|تایید|تأیید/.test(s)) return s;
    return 'مکان ذخیره‌شده';
  }
  var IMPORT_METHOD_FA = {
    network: 'شبکه', storage: 'حافظه صفحه', mixed: 'شبکه و حافظه صفحه',
    manual: 'دستی', none: '—'
  };
  function importStatusFa(serviceFa, status, count) {
    if (status === 'loading') return 'در حال خواندن مکان‌های ' + serviceFa + '…';
    if (status === 'ok') {
      return faDigits(count || 0) + ' مکان از ' + serviceFa + ' آمد';
    }
    if (status === 'none') return 'در ' + serviceFa + ' مکان ذخیره‌شده‌ای پیدا نشد';
    if (status === 'uncertain') return 'مکان قطعیِ حساب فعال ' + serviceFa +
      ' پیدا نشد؛ برای امنیت چیزی وارد نشد';
    if (status === 'auth') return 'اول وارد حساب ' + serviceFa + ' شو';
    if (status === 'blocked') {
      return serviceFa + ' باز نشد (پیام VPN)؛ انتخاب دستی هنوز ممکن است';
    }
    return 'خواندن مکان‌های ' + serviceFa + ' نشد؛ انتخاب دستی را امتحان کن';
  }

  /* --- place-shaped object discovery (runs in the service page) --- */
  var REJECT_KEYS = ['driver', 'driverid', 'driver_id', 'plate', 'rideid',
    'ride_id', 'car', 'vehicle', 'token', 'accesstoken', 'refreshtoken'];
  function hasRejectKey(obj) {
    return Object.keys(obj).some(function (k) {
      return REJECT_KEYS.indexOf(k.toLowerCase().replace(/[^a-z_]/g, '')) >= 0 ||
        isSensitiveKey(k);
    });
  }
  function coordsOf(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var direct = iranishPoint({
      lat: obj.lat != null ? obj.lat : (obj.latitude != null ? obj.latitude : obj.y),
      lng: obj.lng != null ? obj.lng : (obj.lon != null ? obj.lon :
        (obj.long != null ? obj.long : (obj.longitude != null ? obj.longitude : obj.x)))
    });
    if (direct) return direct;
    var nests = [obj.location, obj.position, obj.point, obj.coordinate,
      obj.coordinates, obj.geo, obj.center, obj.geoPoint, obj.geopoint,
      obj.latLng, obj.latlng, obj.coords, obj.place, obj.addressPoint];
    for (var i = 0; i < nests.length; i++) {
      var n = nests[i];
      if (Array.isArray(n) && n.length >= 2) {
        var p = iranishPoint({ lat: n[1], lng: n[0] }) ||
          iranishPoint({ lat: n[0], lng: n[1] }); // GeoJSON or [lat,lng]
        if (p) return p;
      } else if (n && typeof n === 'object') {
        var q = coordsOf(n);
        if (q) return q;
      }
    }
    return null;
  }
  function customLabelOf(obj) {
    return cleanPlaceName(obj.alias || obj.customName || obj.custom_name ||
      obj.tagName || obj.nickname || obj.addressTitle || obj.addressName ||
      obj.favoriteName || obj.favouriteName || obj.savedName || obj.placeName ||
      obj.placeLabel || obj.labelName || '');
  }
  function nameOf(obj) {
    var name = customLabelOf(obj) || cleanPlaceName(obj.name || obj.title ||
      obj.label || obj.displayName || obj.display_name || obj.caption || '');
    if (name) return name;
    var type = String(obj.type || obj.category || obj.tag || obj.kind || '');
    var kind = placeKind(type);
    if (kind === 'home') return 'خانه';
    if (kind === 'work') return 'محل کار';
    return '';
  }
  function savedKindOf(obj) {
    var raw = String(obj.type || obj.category || obj.tag || obj.kind || '')
      .toLowerCase().replace(/[^a-z]/g, '');
    if (placeKind(raw) === 'home' || raw === 'home') return 'home';
    if (placeKind(raw) === 'work' || raw === 'work') return 'work';
    if (['custom','other','favorite','favourite','saved','pinned','starred','personal']
        .indexOf(raw) >= 0) return 'custom';
    return '';
  }
  function addressOf(obj) {
    return cleanPlaceAddress(obj.address || obj.fullAddress ||
      obj.full_address || obj.formattedAddress || obj.formatted_address ||
      obj.description || obj.subtitle || '');
  }
  /* Recursively collect place-shaped objects: a name/title/label (or a
   * home/work type) AND Iran-ish coordinates, with optional address.
   * Driver/car/ride/token-bearing objects are rejected; their subtrees
   * are still walked except sensitive-key branches. Bounded walk. */
  /* Multi-account scoping (Snapp can hold 2 accounts): a place is only
   * imported from the ACTIVE account. Account-like branches explicitly
   * marked inactive are skipped, and an account collection with no
   * active marker is ambiguous, so none of it is imported. */
  var ACCOUNT_PARENT_KEY = /^(accounts|users|profiles|passengers|accountlist|userlist)$/i;
  var ACTIVE_FLAG_KEYS = ['isactive', 'active', 'iscurrent', 'current',
    'isselected', 'selected', 'isdefault', 'default', 'isinuse', 'inuse'];
  function flagValue(node, wanted) {
    var keys = Object.keys(node || {});
    for (var i = 0; i < keys.length; i++) {
      var norm = keys[i].toLowerCase().replace(/[^a-z]/g, '');
      if (ACTIVE_FLAG_KEYS.indexOf(norm) < 0) continue;
      var v = node[keys[i]];
      if (v === wanted || String(v).toLowerCase() === String(wanted)) return true;
    }
    return false;
  }
  function accountLike(node) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    return Object.keys(node).some(function (k) {
      return /^(account|user|profile|passenger)(id|_id)?$/i.test(k) ||
        /^(phone|mobile|msisdn)$/i.test(k) ||
        /^(favorites|favourites|savedplaces|addresses)$/i.test(k);
    });
  }
  function inactiveAccountBranch(node, parentKey) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    if (!flagValue(node, false)) return false;
    return ACCOUNT_PARENT_KEY.test(String(parentKey || '')) || accountLike(node);
  }
  var FAVORITE_COLLECTION_KEYS = ['favorites','favourites','favoriteplaces',
    'favouriteplaces','savedplaces','savedaddresses','favoriteaddresses',
    'favouriteaddresses','bookmarkedplaces','addressbook','savedlocations',
    'favoritelocations','favouritelocations','bookmarkedlocations','bookmarks',
    'pinnedplaces','pinnedlocations','starredplaces','starredlocations',
    'myplaces','myaddresses','userplaces','useraddresses','favoriteaddresslist',
    'favouriteaddresslist','savedaddresslist'];
  var FAVORITE_SINGLE_KEYS = ['homeaddress','workaddress','favoriteaddress',
    'favouriteaddress','savedaddress','home','work','homeplace','workplace',
    'homelocation','worklocation','favoriteplace','favouriteplace','savedplace',
    'pinnedplace'];
  var NON_FAVORITE_CONTEXT = /^(suggested|suggestions|recommended|recent|recents|history|search|results|popular|nearby|public|venues|poi|places|locations|destinations|origins|rides|trips|orders)$/i;
  function normKey(k) { return String(k || '').toLowerCase().replace(/[^a-z]/g, ''); }
  function explicitFavoriteFlag(node) {
    return Object.keys(node || {}).some(function (k) {
      var n = normKey(k);
      return ['isfavorite','isfavourite','favorite','favourite','issaved',
        'saved','isbookmarked','bookmarked','ispinned','pinned','isstarred',
        'starred'].indexOf(n) >= 0 &&
        (node[k] === true || String(node[k]).toLowerCase() === 'true');
    });
  }
  /* SECURITY allowlist extraction: only explicit favorite/saved-address
   * collections, explicit home/work saved-address fields, or objects
   * explicitly flagged favorite/saved. Suggested/recent/search/public/
   * map/ride/place-shaped data is never enough. Account collections
   * require exactly the active account; ambiguity imports nothing. */
  function extractPlaces(json, max) {
    var out = [];
    var seen = typeof WeakSet === 'function' ? new WeakSet() : null;
    var budget = 20000;
    function add(node, forcedName) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      if (hasRejectKey(node) || isGenericRegionNode(node)) return;
      var name = forcedName || nameOf(node);
      if (!name && addressOf(node)) {
        var segs = addressOf(node).split(/[،,]/);
        name = cleanPlaceName(segs[0]);
        if (isGenericCityPlace(name, '')) {
          name = segs.length > 1 ? cleanPlaceName(segs[1]) : '';
          if (isGenericCityPlace(name, '')) name = '';
        }
      }
      var point = name ? coordsOf(node) : null;
      if (!name || !point) return;
      var place = cleanImportedPlace({ name: name, address: addressOf(node),
        lat: point.lat, lng: point.lng });
      if (place && !out.some(function (p) { return samePlace(p, place); })) {
        out.push(place);
      }
    }
    function walk(node, depth, parentKey, inFavorites) {
      if (!node || typeof node !== 'object' || depth > 10 || budget-- <= 0) return;
      if (seen) {
        if (seen.has(node)) return;
        seen.add(node);
      }
      if (inactiveAccountBranch(node, parentKey)) return;
      if (Array.isArray(node)) {
        var items = node.slice(0, 300);
        if (ACCOUNT_PARENT_KEY.test(String(parentKey || ''))) {
          items = items.filter(function (item) {
            return item && typeof item === 'object' && flagValue(item, true);
          });
          if (items.length !== 1) return; // ambiguous active account
        }
        items.forEach(function (item) { walk(item, depth + 1, parentKey, inFavorites); });
        return;
      }
      var gatedEligible = inFavorites === 'gated' && (!!savedKindOf(node) ||
        !!customLabelOf(node) || placeKind(nameOf(node)) === 'home' ||
        placeKind(nameOf(node)) === 'work');
      if (inFavorites === true || explicitFavoriteFlag(node) || gatedEligible) add(node);
      Object.keys(node).slice(0, 100).forEach(function (k) {
        if (isSensitiveKey(k) ||
            REJECT_KEYS.indexOf(k.toLowerCase().replace(/[^a-z_]/g, '')) >= 0) return;
        var nk = normKey(k);
        if (NON_FAVORITE_CONTEXT.test(nk)) return;
        var child = node[k];
        if (FAVORITE_SINGLE_KEYS.indexOf(nk) >= 0) {
          add(child, nk.indexOf('home') === 0 ? 'خانه'
            : nk.indexOf('work') === 0 ? 'محل کار' : '');
          return;
        }
        walk(child, depth + 1, k,
          FAVORITE_COLLECTION_KEYS.indexOf(nk) >= 0 ? true :
          inFavorites === true ? true :
          (nk === 'addresses' || nk === 'saved' || nk === 'addresslist') ? 'gated' :
          inFavorites);
      });
    }
    walk(json, 0, '', false);
    return out.slice(0, max || IMPORT_MAX_PLACES);
  }
  /* Page storage is NEVER an import source in v0.8: it can cache a
   * previous/other account and cannot prove active-session attribution. */
  function extractPlacesFromStorage(entries) { return []; }
  /* Schema hints for diagnostics: key NAMES only, never values. */
  function placeHintKeys(json) {
    var keys = [];
    function add(k) {
      if (/^[A-Za-z0-9_.\-]{1,40}$/.test(k) && keys.indexOf(k) < 0) keys.push(k);
    }
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      Object.keys(json).slice(0, 20).forEach(add);
      var data = json.data;
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        Object.keys(data).slice(0, 20).forEach(function (k) { add('data.' + k); });
      }
    }
    return keys.slice(0, 30);
  }

  /* ---------- diagnostics formatting (no tokens/coords/IP) ---------- */
  var CONNECTION_FA = {
    wifi: 'وای‌فای', mobile: 'اینترنت همراه', ethernet: 'اترنت',
    none: 'بدون اتصال', unknown: 'نامشخص'
  };
  function networkDiagFa(net) {
    net = net || {};
    var vpn = net.vpn === true ? 'دیده می‌شود'
      : net.vpn === false ? 'دیده نمی‌شود' : 'نامشخص';
    var dns = String(net.privateDns || '').trim();
    return 'VPN اندروید: ' + vpn +
      ' | اتصال: ' + (CONNECTION_FA[net.connection] || CONNECTION_FA.unknown) +
      ' | DNS خصوصی: ' + (dns || 'خودکار');
  }
  function pageDiagFa(page) {
    page = page || {};
    var host = String(page.host || '').trim() || '—';
    var title = String(page.title || '').replace(/\s+/g, ' ').trim();
    if (title.length > 60) title = title.slice(0, 60) + '…';
    var err = String(page.pageError || '').trim() || '—';
    return 'صفحه: ' + host + (title ? ' («' + title + '»)' : '') +
      ' | خطای صفحه: ' + err;
  }

  /* ---------- Persian formatting ---------- */
  var FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  function faDigits(v) {
    return String(v).replace(/[0-9]/g, function (d) { return FA_DIGITS[+d]; });
  }
  function faMoney(toman) {
    var s = String(Math.round(+toman || 0));
    var grouped = s.replace(/\B(?=(\d{3})+(?!\d))/g, '٬');
    return faDigits(grouped);
  }
  function faClock(ts) {
    var d = new Date(ts);
    var hh = ('0' + d.getHours()).slice(-2), mm = ('0' + d.getMinutes()).slice(-2);
    return faDigits(hh + ':' + mm);
  }

  var ERROR_FA = {
    auth: 'اول وارد حسابت شو',
    unavailable: 'برای این مسیر قیمتی داده نشد',
    network: 'داده نیامد؛ اگر VPN روشن است خاموشش کن و دوباره امتحان کن',
    rate: 'سرویس گفته کمی صبر کن (محدودیت درخواست)؛ چند دقیقه بعد دوباره امتحان کن',
    changed: 'ساختار پاسخ سرویس عوض شده؛ این نسخه شاید نیاز به آپدیت داشته باشد',
    timeout: 'مهلت تمام شد و پاسخی نیامد؛ دوباره امتحان کن',
    watcher: 'صفحه سرویس آماده نشد؛ یک بار صفحه ورودش را باز کن و دوباره امتحان کن',
    loading: 'در حال گرفتن قیمت…',
    none: 'قیمتی نیامد'
  };
  function errorFa(status) { return ERROR_FA[status] || ERROR_FA.none; }
  /* Per-service card message: names the service and, when known, the HTTP
   * code, so a failure is never a silent blank or the other service's. */
  function quoteErrorFa(status, http, serviceFa) {
    var fa = serviceFa || 'سرویس';
    if (status === 'auth') {
      return 'برای دیدن قیمت ' + fa + '، اول وارد حسابت شو.';
    }
    if (status === 'unavailable') return fa + ' برای این مسیر قیمتی نداد.';
    if (status === 'rate') {
      return fa + ' گفته کمی صبر کن (محدودیت درخواست)؛ چند دقیقه بعد دوباره امتحان کن.';
    }
    if (status === 'changed') {
      return 'پاسخ ' + fa + ' خوانده نشد؛ ساختارش عوض شده و این نسخه شاید نیاز به آپدیت داشته باشد.';
    }
    if (status === 'timeout') {
      return 'مهلت تمام شد و ' + fa + ' پاسخ نداد؛ دوباره امتحان کن.';
    }
    if (status === 'watcher') {
      return 'صفحه ' + fa + ' آماده نشد؛ یک بار «ورود به ' + fa +
        '» را بزن تا لود شود، بعد دوباره امتحان کن.';
    }
    if (status === 'network') {
      return fa + ' پاسخ نداد' +
        (http ? ' (کد ' + faDigits(http) + ')' : '') +
        '؛ اینترنت را بررسی کن و اگر VPN روشن است خاموشش کن.';
    }
    return 'قیمتی از ' + fa + ' نیامد.';
  }
  /* One diagnostics line per service for quote debugging. Copy-safe:
   * status/http/counts/times only — no tokens, coords, or addresses. */
  function quoteDiagFa(diag, quote) {
    diag = diag || {};
    quote = quote || {};
    var yn = function (v) { return v === true ? 'بله' : v === false ? 'نه' : 'نامشخص'; };
    return 'قیمت‌گیری: صفحه آماده؟ ' + yn(diag.watcherReady) +
      ' | درخواست فرستاده شد؟ ' + yn(diag.quoteSent) +
      ' | کد پاسخ: ' + (diag.quoteHttp ? faDigits(diag.quoteHttp) : '—') +
      ' | نتیجه: ' + (diag.quoteParse || quote.status || '—') +
      ' | تعداد قیمت: ' + faDigits(diag.quoteCount || 0) +
      ' | تلاش آخر: ' + (diag.quoteAttemptAt ? faClock(diag.quoteAttemptAt) : '—');
  }

  return {
    REFRESH_MIN_GAP_MS: REFRESH_MIN_GAP_MS, STALE_MS: STALE_MS,
    validPoints: validPoints, cleanPoints: cleanPoints, routeKey: routeKey,
    distanceM: distanceM, normalizeFa: normalizeFa,
    snappPriceBody: snappPriceBody, parseSnapp: parseSnapp,
    tapsiPriceBody: tapsiPriceBody, parseTapsi: parseTapsi, tapsiTripMinutes: tapsiTripMinutes,
    tapsiRoutePoints: tapsiRoutePoints, tapsiRouteUrl: tapsiRouteUrl,
    mainOption: mainOption, compareMain: compareMain,
    refreshGate: refreshGate, shouldAutoQuote: shouldAutoQuote, isStale: isStale,
    cleanPoint: cleanPoint, cleanLabel: cleanLabel, emptyRoute: emptyRoute,
    cloneRoute: cloneRoute, setRoutePoint: setRoutePoint,
    clearRoutePoint: clearRoutePoint, swapRoute: swapRoute, routePoints: routePoints,
    serializeRoute: serializeRoute, parseRoute: parseRoute,
    normalizePlace: normalizePlace, upsertRecent: upsertRecent, parseRecents: parseRecents,
    shortLabel: shortLabel, nominatimSearchUrl: nominatimSearchUrl,
    nominatimReverseUrl: nominatimReverseUrl, parseNominatimSearch: parseNominatimSearch,
    parseNominatimReverse: parseNominatimReverse, geocodeCacheKey: geocodeCacheKey,
    osrmRouteUrl: osrmRouteUrl, parseOsrmRoute: parseOsrmRoute,
    routeMidpoint: routeMidpoint, arrivalClock: arrivalClock,
    quotePlan: quotePlan,
    TILE_PROVIDERS: TILE_PROVIDERS, tileFallbackDecision: tileFallbackDecision,
    tileDiagFa: tileDiagFa, mapWatchdogDecision: mapWatchdogDecision,
    MAP_WATCHDOG_MS: MAP_WATCHDOG_MS, isTapsiPreviewPath: isTapsiPreviewPath,
    locationErrorFa: locationErrorFa, gpsDialogKind: gpsDialogKind, networkDiagFa: networkDiagFa, pageDiagFa: pageDiagFa,
    faDigits: faDigits, faMoney: faMoney, faClock: faClock, errorFa: errorFa,
    quoteErrorFa: quoteErrorFa, quoteDiagFa: quoteDiagFa,
    SERVICES: SERVICES, serviceById: serviceById, serviceIndex: serviceIndex,
    serviceForHost: serviceForHost, quoteTarget: quoteTarget,
    nativeOpenCandidates: nativeOpenCandidates,
    openPathSelection: openPathSelection, openNoticeFa: openNoticeFa,
    loginSheetDecision: loginSheetDecision,
    shouldAutoQuoteRoute: shouldAutoQuoteRoute,
    schemaKeys: schemaKeys,
    IMPORT_MIN_GAP_MS: IMPORT_MIN_GAP_MS, IMPORT_MAX_PLACES: IMPORT_MAX_PLACES,
    iranishPoint: iranishPoint, isSensitiveKey: isSensitiveKey,
    placeUrlHint: placeUrlHint, canonicalPlaceName: canonicalPlaceName,
    placeKind: placeKind, cleanImportedPlace: cleanImportedPlace,
    isJunkPlaceName: isJunkPlaceName, isGenericCityPlace: isGenericCityPlace, sortImportedPlaces: sortImportedPlaces,
    reorderImportedPlace: reorderImportedPlace,
    moveImportedPlace: moveImportedPlace,
    samePlace: samePlace, mergeImportedPlaces: mergeImportedPlaces,
    parseImportedPlaces: parseImportedPlaces,
    parseImportedPlacesWithReport: parseImportedPlacesWithReport,
    provenanceDiagFa: provenanceDiagFa, PROVENANCE_VERSION: PROVENANCE_VERSION,
    applyImportedHomeWork: applyImportedHomeWork, importGate: importGate,
    guessPlaceName: guessPlaceName, IMPORT_METHOD_FA: IMPORT_METHOD_FA,
    importStatusFa: importStatusFa, extractPlaces: extractPlaces,
    extractPlacesFromStorage: extractPlacesFromStorage,
    placeHintKeys: placeHintKeys
  };
});
