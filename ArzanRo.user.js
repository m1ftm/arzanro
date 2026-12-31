// ==UserScript==
// @name         ArzānRo
// @description  قیمت و مکان‌های منتخب اسنپ و تپسی را با نشست خودت در صفحه رسمی می‌خواند و به ArzānRo برمی‌گرداند؛ سفر درخواست نمی‌کند.
// @version      1.9.0
// @match        https://app.snapp.taxi/*
// @match        https://app.tapsi.cab/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
/* ArzānRo iPhone userscript. Runs ONLY inside the official Snapp/Tapsi
 * passenger pages. It asks the price for the route ArzānRo put in the URL
 * fragment, using this page's own session, and hands the prices back via a
 * return link fragment. The token/cookie never leaves this page; nothing is
 * sent to any ArzānRo server (there is none). It never requests a ride.
 * Price schemas follow the unofficial MIT-licensed Yeghadam project and the
 * ArzānRo Android core; see NOTICE in the bundle. */
(function () {
  'use strict';

  /* ---------- pure logic (unit-tested in Node) ---------- */
  function validPoints(pts) {
    return Array.isArray(pts) && pts.length >= 2 && pts.length <= 6 && pts.every(function (p) {
      return p && isFinite(+p.lat) && isFinite(+p.lng) && Math.abs(+p.lat) <= 90 && Math.abs(+p.lng) <= 180;
    });
  }
  function b64e(obj) {
    var s = unescape(encodeURIComponent(JSON.stringify(obj)));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64d(str) {
    try {
      var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      return JSON.parse(decodeURIComponent(escape(atob(s))));
    } catch (e) { return null; }
  }
  function serviceForHost(host) {
    if (host === 'app.snapp.taxi') return 'snapp';
    if (host === 'app.tapsi.cab') return 'tapsi';
    return null;
  }
  function validPayload(p, service, now) {
    if (!p || p.v !== 1 || p.stage !== service || !validPoints(p.route)) return false;
    if (!p.at || Math.abs((now || Date.now()) - p.at) > 15 * 60 * 1000) return false;
    try { var u = new URL(p.ret); return u.protocol === 'https:' || u.hostname === 'localhost'; }
    catch (e) { return false; }
  }
  function snappBody(points) {
    return { points: points.map(function (p) { return { lat: String(p.lat), lng: String(p.lng) }; }),
      price_ride_recom: false, options: {}, locale: 'fa-IR', os: 6, version: 0,
      categories: [1], voucher_code: '', flexi_step: 0 };
  }
  function tapsiBody(points, now) {
    var t = now == null ? Date.now() : now;
    var ll = function (p) { return { latitude: +p.lat, longitude: +p.lng }; };
    return { origin: ll(points[0]), destinations: points.slice(1).map(ll), rider: null,
      needTrunk: false, silentMode: false, waitingTime: 0, gateway: 'CAB', initiatedVia: 'WEB',
      metadata: { flowType: 'ORIGIN_FIRST', previewType: 'ORIGIN_FIRST',
        ttpEvents: { destinationSelectedAt: t - 60000, cabSelectedAt: t - 50000, originSelectedAt: t - 1000 } } };
  }
  function parseSnapp(json) {
    if (!json || !json.data || !Array.isArray(json.data.services)) return null;
    var out = [];
    json.data.services.forEach(function (s) {
      if (!s || (s.category_id != null && s.category_id !== 1) || s.enabled === false) return;
      var rial = s.price && +s.price.final;
      if (!(rial > 0)) return;
      var id = s.id != null ? s.id : s.service_type;
      var eta = s.estimation && Array.isArray(s.estimation.eta) ? +s.estimation.eta[0] : null;
      out.push({ id: String(id), name: (s.info && s.info.name) ? String(s.info.name) : 'اسنپ',
        priceToman: Math.round(rial / 10), etaMin: (eta > 0 && eta < 600) ? Math.round(eta) : null,
        standard: +id === 1 });
    });
    return out;
  }
  var TAPSI_NAMES = { STANDARD: 'عادی', WAIT_AND_SAVE: 'عجله ندارم', PLUS: 'تپسی پلاس', TAPSI_MOTO: 'تپسی‌موتو',
    SHARED: 'سرویس با همسفر', SHARE: 'سرویس با همسفر', SHARED_RIDE: 'سرویس با همسفر',
    CARPOOL: 'سرویس با همسفر', POOL: 'سرویس با همسفر', LINE: 'سرویس با همسفر',
    TAPSI_LINE: 'سرویس با همسفر', HAMSAFAR: 'سرویس با همسفر' };
  function tapsiName(s) {
    if (TAPSI_NAMES[s.key]) return TAPSI_NAMES[s.key];
    var label = [s.title, s.name, s.subtitle, s.description].join(' ');
    if (/همسفر|shared|carpool/i.test(label)) return 'سرویس با همسفر';
    return 'سرویس دیگر';
  }
  function parseTapsi(json) {
    if (!json || !json.data || !Array.isArray(json.data.tabs)) return null;
    var out = [];
    json.data.tabs.forEach(function (tab) {
      if (!tab || tab.key !== 'CAR') return;
      (tab.items || []).forEach(function (it) {
        var s = it && it.service;
        if (!s || s.isAvailable === false || !Array.isArray(s.prices)) return;
        var step = s.prices[s.defaultPriceStep || 0] || s.prices[0];
        if (!step || !(step.passengerShare > 0)) return;
        out.push({ id: String(s.key || ''), name: tapsiName(s),
          priceToman: Math.round(step.passengerShare), etaMin: null, standard: s.key === 'STANDARD' });
      });
    });
    return out;
  }
  function nextUrl(p, service, result) {
    var results = Object.assign({}, p.results || {});
    results[service] = result;
    if (service === 'snapp') {
      var next = Object.assign({}, p, { stage: 'tapsi', results: results, at: Date.now() });
      return 'https://app.tapsi.cab/#arzanro=' + b64e(next);
    }
    return p.ret.split('#')[0] + '#arzanro-result=' + b64e({
      v: 1, nonce: p.nonce, route: p.route, labels: p.labels || [], results: results, at: Date.now() });
  }

  /* ---------- favorite places: SECURITY allowlist (Android v0.8 parity) ----------
   * Only explicit favorites/savedAddresses collections, explicit home/work
   * saved-address fields, or objects explicitly flagged favorite/saved in
   * the ACTIVE session's own network JSON. Page storage is NEVER scanned;
   * suggested/recent/search/public/map/ride data is refused. Ambiguous
   * multi-account data imports nothing. */
  function normKey(k) { return String(k || '').toLowerCase().replace(/[^a-z]/g, ''); }
  function canonName(name) {
    var s = String(name || '').replace(/ي/g, 'ی').replace(/ك/g, 'ک').toLowerCase()
      .replace(/[‌\s\-_]+/g, '').replace(/[«»"'()]/g, '');
    if (['خانه','منزل','home','خونه'].indexOf(s) >= 0) return 'home';
    if (['محلکار','کار','work','دفتر','office','محل'].indexOf(s) >= 0) return 'work';
    return s;
  }
  var GENERIC_NAMES = ['iran','ایران','پیشنهادتپسی','پیشنهاداسنپ','suggestion',
    'suggestions','recommended','venues','poi','tiles','tile','mbtiles','layers','layer','source','sources'];
  function junkName(name) {
    var s = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    if (!s || /:\/\//.test(s) || /^www\./i.test(s)) return true;
    if (/\.mbtiles\b/i.test(s) || /(mbtiles|tileset|house_numbers|glyphs|sprite)/i.test(s)) return true;
    if (!/\s/.test(s) && /\.(json|png|jpe?g|svg|webp|gif|js|css|html?|xml|txt|db|sqlite|bin|dat|pbf|mvt|woff2?|ttf)$/i.test(s)) return true;
    if (/^[A-Za-z0-9]+([._\-][A-Za-z0-9]+)+$/.test(s)) return true;
    return GENERIC_NAMES.indexOf(canonName(s)) >= 0;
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
    return canonName(s).replace(/[،,.\-–—\/\\|()«»"':;]/g, '');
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
  function cleanName(s) {
    s = String(s == null ? '' : s).replace(/[\\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s || /^[\d۰-۹\s+\-()]+$/.test(s) || junkName(s)) return '';
    return s.slice(0, 60).trim();
  }
  function iranPoint(lat, lng) {
    lat = +lat; lng = +lng;
    return isFinite(lat) && isFinite(lng) && lat >= 24 && lat <= 40.5 && lng >= 44 && lng <= 63.5
      ? { lat: lat, lng: lng } : null;
  }
  function coordsOf(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var d = iranPoint(obj.lat != null ? obj.lat : (obj.latitude != null ? obj.latitude : obj.y),
      obj.lng != null ? obj.lng : (obj.lon != null ? obj.lon :
        (obj.long != null ? obj.long : (obj.longitude != null ? obj.longitude : obj.x))));
    if (d) return d;
    var nests = [obj.location, obj.position, obj.point, obj.coordinate, obj.coordinates, obj.geo,
      obj.center, obj.geoPoint, obj.geopoint, obj.latLng, obj.latlng, obj.coords, obj.place, obj.addressPoint];
    for (var i = 0; i < nests.length; i++) {
      var n = nests[i];
      if (Array.isArray(n) && n.length >= 2) {
        var p = iranPoint(n[1], n[0]) || iranPoint(n[0], n[1]); /* GeoJSON or [lat,lng] */
        if (p) return p;
      }
      else if (n && typeof n === 'object') { var q = coordsOf(n); if (q) return q; }
    }
    return null;
  }
  var SENSITIVE = /token|auth|session|phone|otp|password|secret|cookie|credential/i;
  var REJECT = ['driver','driverid','plate','rideid','car','vehicle','token','accesstoken','refreshtoken'];
  var HARD_SENSITIVE = /token|auth|password|secret|cookie|credential/i;
  function hasReject(obj) {
    return Object.keys(obj).some(function (k) {
      return REJECT.indexOf(k.toLowerCase().replace(/[^a-z_]/g, '')) >= 0 || HARD_SENSITIVE.test(k);
    });
  }
  function customLabelOf(obj) {
    return cleanName(obj.alias || obj.customName || obj.custom_name || obj.tagName || obj.nickname ||
      obj.addressTitle || obj.addressName || obj.favoriteName || obj.favouriteName || obj.savedName ||
      obj.placeName || obj.placeLabel || obj.labelName || '');
  }
  function nameOf(obj) {
    var name = customLabelOf(obj) || cleanName(obj.name || obj.title || obj.label || obj.displayName ||
      obj.display_name || obj.caption || '');
    if (name) return name;
    var kind = canonName(obj.type || obj.category || obj.tag || obj.kind || '');
    return kind === 'home' ? 'خانه' : kind === 'work' ? 'محل کار' : '';
  }
  function addressOf(obj) {
    return String(obj.address || obj.fullAddress || obj.full_address || obj.formattedAddress ||
      obj.formatted_address || obj.description || obj.subtitle || '')
      .replace(/\s+/g, ' ').trim().slice(0, 160);
  }
  function savedKindOf(obj) {
    var raw = String(obj.type || obj.category || obj.tag || obj.kind || '').toLowerCase()
      .replace(/[^a-z]/g, '');
    if (canonName(raw) === 'home' || raw === 'home') return 'home';
    if (canonName(raw) === 'work' || raw === 'work') return 'work';
    if (['custom','other','favorite','favourite','saved','pinned','starred','personal'].indexOf(raw) >= 0)
      return 'custom';
    return '';
  }
  var FAV_COLLECTIONS = ['favorites','favourites','favoriteplaces','favouriteplaces',
    'savedplaces','savedaddresses','favoriteaddresses','favouriteaddresses','bookmarkedplaces','addressbook',
    'savedlocations','favoritelocations','favouritelocations','bookmarkedlocations','bookmarks',
    'pinnedplaces','pinnedlocations','starredplaces','starredlocations','myplaces','myaddresses',
    'userplaces','useraddresses','favoriteaddresslist','favouriteaddresslist','savedaddresslist'];
  var FAV_SINGLES = ['homeaddress','workaddress','favoriteaddress','favouriteaddress','savedaddress',
    'home','work','homeplace','workplace','homelocation','worklocation','favoriteplace',
    'favouriteplace','savedplace','pinnedplace'];
  var NON_FAV = /^(suggested|suggestions|recommended|recent|recents|history|search|results|popular|nearby|public|venues|poi|places|locations|destinations|origins|rides|trips|orders)$/i;
  var ACCOUNT_PARENT = /^(accounts|users|profiles|passengers|accountlist|userlist)$/i;
  var ACTIVE_KEYS = ['isactive','active','iscurrent','current','isselected','selected','isdefault','default','isinuse','inuse'];
  function flagValue(node, wanted) {
    return Object.keys(node || {}).some(function (k) {
      if (ACTIVE_KEYS.indexOf(normKey(k)) < 0) return false;
      var v = node[k];
      return v === wanted || String(v).toLowerCase() === String(wanted);
    });
  }
  function accountLike(node) {
    return !!node && typeof node === 'object' && !Array.isArray(node) && Object.keys(node).some(function (k) {
      return /^(account|user|profile|passenger)(id|_id)?$/i.test(k) || /^(phone|mobile|msisdn)$/i.test(k) ||
        /^(favorites|favourites|savedplaces|addresses)$/i.test(k);
    });
  }
  function explicitFavFlag(node) {
    return Object.keys(node || {}).some(function (k) {
      return ['isfavorite','isfavourite','favorite','favourite','issaved','saved','isbookmarked','bookmarked','ispinned','pinned','isstarred','starred']
        .indexOf(normKey(k)) >= 0 && (node[k] === true || String(node[k]).toLowerCase() === 'true');
    });
  }
  function distM(a, b) {
    var dLat = (a.lat - b.lat) * 111000, dLng = (a.lng - b.lng) * 90000;
    return Math.sqrt(dLat * dLat + dLng * dLng);
  }
  /* Duplicate ONLY when same canonical name AND near-identical coords.
   * Distinct named places near each other (or same name farther away)
   * are different saved places and must both survive. */
  function sameFavorite(a, b) {
    var ca = canonName(a && a.name), cb = canonName(b && b.name);
    return !!ca && ca === cb && distM(a, b) <= 25;
  }
  function extractFavoritesReport(json, max) {
    var out = [], seen = typeof WeakSet === 'function' ? new WeakSet() : null, budget = 20000;
    var cap = max || 60;
    var stats = { candidates: 0, imported: 0, skipped: 0,
      reasons: { duplicate: 0, invalidName: 0, invalidCoords: 0, rejected: 0, cap: 0, gated: 0, genericCity: 0 } };
    function skip(reason) { stats.skipped++; stats.reasons[reason] = (stats.reasons[reason] || 0) + 1; }
    function add(node, forcedName) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      stats.candidates++;
      if (hasReject(node)) { skip('rejected'); return; }
      if (isGenericRegionNode(node)) { skip('genericCity'); return; }
      var addr = addressOf(node);
      var name = forcedName || nameOf(node);
      if (!name && addr) {
        var segs = addr.split(/[،,]/);
        name = cleanName(segs[0]);
        if (isGenericCityPlace(name, '')) {
          name = segs.length > 1 ? cleanName(segs[1]) : '';
          if (isGenericCityPlace(name, '')) name = '';
        }
      }
      if (!name) { skip('invalidName'); return; }
      if (!forcedName && !customLabelOf(node) && isGenericCityPlace(name, addr)) { skip('genericCity'); return; }
      var point = coordsOf(node);
      if (!point) { skip('invalidCoords'); return; }
      var place = { name: name, address: addr, lat: point.lat, lng: point.lng };
      if (out.some(function (p) { return sameFavorite(p, place); })) { skip('duplicate'); return; }
      if (out.length >= cap) { skip('cap'); return; }
      out.push(place); stats.imported = out.length;
    }
    function walk(node, depth, parentKey, inFav) {
      if (!node || typeof node !== 'object' || depth > 10 || budget-- <= 0) return;
      if (seen) { if (seen.has(node)) return; seen.add(node); }
      if (!Array.isArray(node) && flagValue(node, false) &&
          (ACCOUNT_PARENT.test(String(parentKey || '')) || accountLike(node))) return;
      if (Array.isArray(node)) {
        var items = node.slice(0, 300);
        if (ACCOUNT_PARENT.test(String(parentKey || ''))) {
          items = items.filter(function (it) { return it && typeof it === 'object' && flagValue(it, true); });
          if (items.length !== 1) return; /* ambiguous active account: nothing */
        }
        items.forEach(function (it) { walk(it, depth + 1, parentKey, inFav); });
        return;
      }
      var gatedEligible = inFav === 'gated' && (!!savedKindOf(node) || !!customLabelOf(node) ||
        canonName(nameOf(node)) === 'home' || canonName(nameOf(node)) === 'work');
      if (inFav === true || explicitFavFlag(node) || gatedEligible) add(node);
      else if (inFav === 'gated' && coordsOf(node) && nameOf(node)) {
        stats.candidates++; skip('gated');
      }
      Object.keys(node).slice(0, 100).forEach(function (k) {
        if (SENSITIVE.test(k) || REJECT.indexOf(k.toLowerCase().replace(/[^a-z_]/g, '')) >= 0) return;
        var nk = normKey(k);
        if (NON_FAV.test(nk)) return;
        if (FAV_SINGLES.indexOf(nk) >= 0) {
          add(node[k], (nk.indexOf('home') === 0) ? 'خانه' : (nk.indexOf('work') === 0) ? 'محل کار' : '');
          return;
        }
        walk(node[k], depth + 1, k, FAV_COLLECTIONS.indexOf(nk) >= 0 ? true :
          inFav === true ? true : (nk === 'addresses' || nk === 'saved' || nk === 'addresslist') ? 'gated' : inFav);
      });
    }
    walk(json, 0, '', false);
    stats.imported = out.length;
    return { places: out, stats: stats };
  }
  function extractFavorites(json, max) { return extractFavoritesReport(json, max).places; }
  function validImportPayload(p, service, now) {
    if (!p || p.v !== 1 || p.kind !== 'import' || p.stage !== service) return false;
    if (!p.at || Math.abs((now || Date.now()) - p.at) > 15 * 60 * 1000) return false;
    try { var u = new URL(p.ret); return u.protocol === 'https:' || u.hostname === 'localhost'; }
    catch (e) { return false; }
  }
  function importNextUrl(p, service, result) {
    var results = Object.assign({}, p.results || {});
    results[service] = result;
    if (service === 'snapp') {
      var next = Object.assign({}, p, { stage: 'tapsi', results: results, at: Date.now() });
      return 'https://app.tapsi.cab/#arzanro-import=' + b64e(next);
    }
    return p.ret.split('#')[0] + '#arzanro-places=' + b64e({
      v: 1, nonce: p.nonce, results: results, at: Date.now() });
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { validPoints: validPoints, b64e: b64e, b64d: b64d, serviceForHost: serviceForHost,
      validPayload: validPayload, snappBody: snappBody, tapsiBody: tapsiBody,
      parseSnapp: parseSnapp, parseTapsi: parseTapsi, nextUrl: nextUrl,
      extractFavorites: extractFavorites, extractFavoritesReport: extractFavoritesReport,
      isGenericCityPlace: isGenericCityPlace,
      sameFavorite: sameFavorite, validImportPayload: validImportPayload,
      importNextUrl: importNextUrl };
    return;
  }

  /* ---------- page side ---------- */
  var SERVICE = serviceForHost(location.hostname);
  if (!SERVICE) return;
  var SCRIPT_VERSION = '۱.۹';
  var FA_NAME = SERVICE === 'snapp' ? 'اسنپ' : 'تپسی';
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function faNum(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬').replace(/\d/g, function (d) { return FA[d]; }); }
  function esc(s){return String(s||'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  function onReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  var lastPanelHtml = '';
  function panel(html) {
    lastPanelHtml = html;
    var old = document.getElementById('arzanro-panel');
    if (old) old.remove();
    var d = document.createElement('div');
    d.id = 'arzanro-panel'; d.setAttribute('dir', 'rtl');
    d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));' +
      'z-index:2147483647;background:#FFFDF8;color:#173A36;border:1px solid #E7E0D2;border-radius:22px;' +
      'padding:16px;font-family:system-ui,sans-serif;box-shadow:0 12px 36px rgba(0,0,0,.28);line-height:1.8';
    d.innerHTML = html;
    (document.body || document.documentElement).appendChild(d);
    return d;
  }
  var BTN = 'display:block;text-align:center;text-decoration:none;background:#0B6E5D;color:#fff;' +
    'border:none;width:100%;border-radius:16px;padding:14px;font-size:17px;font-weight:700;cursor:pointer;font-family:inherit';
  var BTN2 = 'display:block;text-align:center;background:#EAF4F1;color:#0B6E5D;border:none;width:100%;' +
    'border-radius:16px;padding:11px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;margin-top:8px';

  function tokenFromValue(v) {
    if (!v || typeof v !== 'string') return null;
    try { var j = JSON.parse(v); if (typeof j === 'string') v = j;
      else if (j && typeof j === 'object') v = j.accessToken || j.access_token || j.token || j.authToken || ''; } catch (e) {}
    if (!v || typeof v !== 'string' || v.length < 10) return null;
    return /^bearer /i.test(v) ? v : 'Bearer ' + v;
  }
  function authHeader() { /* Snapp token stays in this page */
    var keys = ['accessToken', 'access_token', 'authToken', 'token', 'snappAccessToken', 'passengerToken'];
    for (var i = 0; i < keys.length; i++) { var t = tokenFromValue(lsGet(keys[i])); if (t) return t; }
    try {
      for (var k = 0; k < localStorage.length; k++) {
        var key = localStorage.key(k) || '';
        if (/access_?token/i.test(key)) { var f = tokenFromValue(localStorage.getItem(key)); if (f) return f; }
      }
    } catch (e) {}
    return null;
  }

  function quote(points) {
    var tapsi = SERVICE === 'tapsi';
    var headers = { 'content-type': 'application/json' };
    if (tapsi) headers['x-agent'] = 'v2.2|passenger|WEBAPP|0||' + String(navigator.appVersion || '').split(' ')[0];
    else { var a = authHeader(); if (a) headers.authorization = a; }
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 15000);
    var init = { method: 'POST', credentials: 'include', headers: headers,
      body: JSON.stringify(tapsi ? tapsiBody(points) : snappBody(points)) };
    if (ctl) init.signal = ctl.signal;
    return fetch(tapsi ? 'https://api.tapsi.cab/api/v3.1/ride/preview' : '/api/v3/price', init)
      .then(function (r) {
        clearTimeout(timer);
        if (r.status === 401 || r.status === 403) return { status: 'auth', http: r.status };
        if (r.status === 429) return { status: 'rate', http: r.status };
        if (r.status === 400) return { status: 'unavailable', http: r.status };
        if (!r.ok) return { status: 'network', http: r.status };
        return r.json().then(function (json) {
          var options = tapsi ? parseTapsi(json) : parseSnapp(json);
          if (!options) return { status: 'changed', http: r.status };
          if (!options.length) return { status: 'unavailable', http: r.status };
          return { status: 'ok', http: r.status, options: options };
        }, function () { return { status: 'changed', http: r.status }; });
      })
      .catch(function () { clearTimeout(timer); return { status: 'network', http: 0 }; });
  }

  function statusFa(s) {
    return { auth: 'در ' + FA_NAME + ' وارد نشده‌ای. همین صفحه رسمی است؛ وارد شو و «دوباره بپرس» را بزن.',
      rate: FA_NAME + ' موقتاً محدود کرده؛ کمی بعد دوباره بزن.',
      unavailable: 'برای این مسیر در ' + FA_NAME + ' سرویسی نیست.',
      network: 'اتصال به ' + FA_NAME + ' نشد؛ VPN را خاموش کن و دوباره بزن.',
      changed: 'پاسخ ' + FA_NAME + ' عوض شده و ارزان‌رو نیازمند به‌روزرسانی است.' }[s] || 'قیمت نیامد.';
  }

  function run(p) {
    var labels = p.labels || [];
    panel('<b style="font-size:17px">ArzānRo · اسکریپت ' + SCRIPT_VERSION + '</b><div>در حال پرسیدن قیمت ' + FA_NAME +
      (labels[0] && labels[1] ? ' برای «' + esc(labels[0]) + ' ← ' + esc(labels[1]) + '»' : '') + '…</div>');
    /* throttle: same service+route at most once per 20 s, reuse cached */
    var key = 'arzanro:q:' + SERVICE + ':' + p.route.map(function (q) {
      return (+q.lat).toFixed(4) + ',' + (+q.lng).toFixed(4); }).join(';');
    var cached = null;
    try { cached = JSON.parse(lsGet(key) || 'null'); } catch (e) {}
    var done = function (result) {
      try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), result: result })); } catch (e) {}
      var next = nextUrl(p, SERVICE, result);
      var nextLabel = SERVICE === 'snapp' ? 'ادامه با تپسی ‹' : 'بازگشت به ArzānRo ‹';
      var body = '<b style="font-size:17px">ArzānRo · ' + FA_NAME + ' · اسکریپت ' + SCRIPT_VERSION + '</b>';
      if (result.status === 'ok') {
        body += result.options.map(function (o) {
          return '<div style="display:flex;justify-content:space-between;border-top:1px dashed #EDE6D8;padding:6px 0">' +
            '<span>' + esc(o.name) + '</span><b>' + faNum(o.priceToman) + ' تومان</b></div>';
        }).join('');
      } else {
        body += '<div>' + statusFa(result.status) + '</div>';
        if (result.status === 'auth' || result.status === 'network') {
          body += '<button id="arzanro-retry" style="' + BTN2 + '">دوباره بپرس</button>';
        }
      }
      /* Auto chain: Snapp -> Tapsi -> back to ArzānRo, no manual tap.
       * Auth/network pauses for login/retry; cancel stops the timer. */
      var auto = result.status !== 'auth' && result.status !== 'network';
      var autoText = SERVICE === 'snapp'
        ? 'خودکار می‌رویم تپسی تا قیمتش هم بیاید…'
        : 'خودکار برمی‌گردیم به ArzānRo تا مقایسه را ببینی…';
      if (auto) body += '<div id="arzanro-auto" style="margin-top:8px;color:#0B6E5D;font-weight:700">' + autoText + '</div>';
      body += '<a id="arzanro-next" href="' + next + '" style="' + BTN + ';margin-top:10px">' + nextLabel + '</a>' +
        (auto ? '<button id="arzanro-cancel" style="' + BTN2 + '">لغو رفتن خودکار</button>' : '') +
        '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>' +
        '<div style="font-size:12px;color:#8AA09C;margin-top:6px">فقط قیمت پرسیده شد؛ سفر درخواست نشده است.</div>';
      var d = panel(body);
      var retry = d.querySelector('#arzanro-retry');
      if (retry) retry.onclick = function () {
        try { localStorage.removeItem(key); } catch (e) {}
        run(p);
      };
      var navTimer = 0, navigated = false;
      function goNext() {
        if (navigated) return; navigated = true;
        clearTimeout(navTimer);
        try { sessionStorage.removeItem('arzanro:quote'); } catch (e) {}
        location.href = next;
      }
      if (auto) navTimer = setTimeout(goNext, 2600);
      var cancel = d.querySelector('#arzanro-cancel');
      if (cancel) cancel.onclick = function () {
        clearTimeout(navTimer);
        var a = d.querySelector('#arzanro-auto');
        if (a) a.textContent = 'رفتن خودکار لغو شد؛ هر وقت خواستی دکمه‌ی بالا را بزن.';
        cancel.remove();
      };
      var nextLink = d.querySelector('#arzanro-next');
      if (nextLink) nextLink.onclick = function (e) { e.preventDefault(); goNext(); };
      d.querySelector('#arzanro-close').onclick = function () {
        clearTimeout(navTimer);
        try { sessionStorage.removeItem('arzanro:quote'); } catch (e) {}
        d.remove();
      };
    };
    if (cached && Date.now() - cached.at < 20000 && cached.result) done(cached.result);
    else quote(p.route).then(function (r) {
      if (r.status === 'auth' || r.status === 'network') {
        setTimeout(function () { quote(p.route).then(done); }, 2500);
      } else done(r);
    });
  }

  function badge() {
    if (document.getElementById('arzanro-badge')) return;
    var b = document.createElement('button');
    b.id = 'arzanro-badge'; b.textContent = 'ArzānRo ✓ ' + SCRIPT_VERSION;
    b.style.cssText = 'position:fixed;left:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:2147483646;' +
      'background:#0B6E5D;color:#fff;border:none;border-radius:999px;padding:8px 16px;font-size:14px;' +
      'font-weight:700;font-family:system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.25)';
    b.onclick = function () {
      panel('<b style="font-size:17px">ArzānRo فعال است ✓</b>' +
        '<div>مبدأ و مقصد را در ArzānRo انتخاب کن و «مقایسه قیمت‌ها» را بزن؛ قیمت ' + FA_NAME +
        ' همین‌جا پرسیده می‌شود. سفر خودکار درخواست نمی‌شود.</div>' +
        '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>')
        .querySelector('#arzanro-close').onclick = function () {
          document.getElementById('arzanro-panel').remove(); };
    };
    document.body.appendChild(b);
  }


  /* ---------- favorite import: watch THIS session's network only ---------- */
  var importFound = [];
  var importEpoch = null;
  var hookAtMs = -1, hookReadyState = '';
  try { hookAtMs = Math.round(performance.now()); hookReadyState = document.readyState; } catch (e) {}
  var importDiag = { scanned: 0, json: 0, hinted: 0, found: 0, candidates: 0, imported: 0,
    skipped: 0, skipReasons: {}, uiClicked: false, uiAttempts: 0, hintKeys: [], paths: [],
    fetchSeen: 0, xhrSeen: 0, wsSeen: 0, perfSeen: 0, perfHinted: 0, replayed: 0,
    statuses: {}, frameScanned: 0 };
  function noteStatus(st) { var k = String(st || 0); importDiag.statuses[k] = (importDiag.statuses[k] || 0) + 1; }
  var IS_TOP = true;
  try { IS_TOP = window.top === window; } catch (e) { IS_TOP = false; }
  function noteSkip(reason, count) {
    importDiag.skipped += count || 1;
    importDiag.skipReasons[reason] = (importDiag.skipReasons[reason] || 0) + (count || 1);
  }
  function diagPath(url) {
    try {
      var u = new URL(url, location.href);
      return u.pathname.split('/').map(function (seg) {
        return /^\d+$/.test(seg) || seg.length > 24 ? ':id' : seg;
      }).join('/').slice(0, 80);
    } catch (e) { return ''; }
  }
  function noteHintKeys(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json)) return;
    var add = function (k) {
      if (/^[A-Za-z0-9_.\-]{1,40}$/.test(k) && importDiag.hintKeys.indexOf(k) < 0 &&
          importDiag.hintKeys.length < 20) importDiag.hintKeys.push(k);
    };
    Object.keys(json).slice(0, 20).forEach(add);
    var data = json.data;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      Object.keys(data).slice(0, 20).forEach(function (k) { add('data.' + k); });
    }
  }
  function sessionFingerprint() {
    var raw = authHeader() || '';
    if (!raw && SERVICE === 'tapsi') { try { raw = document.cookie || ''; } catch (e) {} }
    if (!raw) { var g = signedInGuess(); return g === true ? 'signed-in' : g === false ? 'signed-out' : 'unknown-session'; }
    var h = 2166136261;
    for (var i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
    return 's' + (h >>> 0);
  }
  function signedInGuess() {
    if (SERVICE === 'tapsi') {
      var v = lsGet('isSignedIn');
      return v === 'true' ? true : v === 'false' ? false : null;
    }
    /* No token found only means the key guess failed; it does NOT prove
     * logged-out. Unknown must never stop the chain (v1.5 fix). */
    return authHeader() ? true : null;
  }
  function ownHost(url) {
    try {
      var host = new URL(url, location.href).hostname.toLowerCase();
      var suffixes = SERVICE === 'tapsi' ? ['tapsi.cab', 'tap30.services'] : ['snapp.taxi'];
      return suffixes.some(function (s) { return host === s || host.slice(-(s.length + 1)) === '.' + s; });
    } catch (e) { return false; }
  }
  function scanJson(url, json) {
    if (!json || typeof json !== 'object' || !ownHost(url)) return;
    importDiag.json++;
    if (/(favorites?|favourites?|saved|address)/i.test(String(url))) {
      importDiag.hinted++; noteHintKeys(json);
      var dp = diagPath(url);
      if (dp && importDiag.paths.indexOf(dp) < 0 && importDiag.paths.length < 10) importDiag.paths.push(dp);
    }
    var epoch = sessionFingerprint();
    if (epoch === 'signed-out') return; /* no active-session attribution */
    if (importEpoch === null) importEpoch = epoch;
    if (epoch !== importEpoch) {
      var generic = function (e) { return e === 'unknown-session' || e === 'signed-in'; };
      if (generic(importEpoch) && !generic(epoch)) importEpoch = epoch; /* token appeared: keep found */
      else if (!generic(epoch)) { importFound = []; importEpoch = epoch; } /* real account switch */
      /* epoch generic after real: keep the real epoch and found places */
    }
    var report = extractFavoritesReport(json, 60);
    importDiag.candidates += report.stats.candidates;
    Object.keys(report.stats.reasons).forEach(function (reason) {
      if (report.stats.reasons[reason]) noteSkip(reason, report.stats.reasons[reason]);
    });
    report.places.forEach(function (p) {
      if (importFound.some(function (e) { return sameFavorite(e, p); })) { noteSkip('duplicate'); return; }
      if (importFound.length >= 60) { noteSkip('cap'); return; }
      importFound.push(p);
    });
    importDiag.found = importFound.length;
    importDiag.imported = importFound.length;
    if (!IS_TOP) {
      try { window.parent.postMessage({ arzanroFrame: 1, service: SERVICE,
        scanned: importDiag.scanned, places: importFound }, location.origin); } catch (e) {}
    }
  }
  if (IS_TOP) window.addEventListener('message', function (e) {
    try {
      if (e.origin !== location.origin || !e.data || e.data.arzanroFrame !== 1 ||
          e.data.service !== SERVICE || !Array.isArray(e.data.places)) return;
      importDiag.frameScanned = Math.max(importDiag.frameScanned, +e.data.scanned || 0);
      e.data.places.slice(0, 60).forEach(function (pl) {
        if (!pl || !cleanName(pl.name) || !iranPoint(pl.lat, pl.lng)) return;
        var place = { name: cleanName(pl.name), address: String(pl.address || '').slice(0, 160),
          lat: +pl.lat, lng: +pl.lng };
        if (!importFound.some(function (x) { return sameFavorite(x, place); }) &&
            importFound.length < 60) importFound.push(place);
      });
      importDiag.found = importFound.length;
      importDiag.imported = importFound.length;
    } catch (err) {}
  });
  var nativeFetchRef = null;
  function hookNetwork() {
    if (window.__arzanHooked) return;
    window.__arzanHooked = true;
    try { hookAtMs = Math.round(performance.now()); hookReadyState = document.readyState; } catch (e) {}
    var nativeFetch = window.fetch;
    nativeFetchRef = typeof nativeFetch === 'function' ? nativeFetch : null;
    if (nativeFetchRef) {
      window.fetch = function () {
        var args = arguments;
        var url = '';
        try { url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || ''; } catch (e) {}
        var watched = ownHost(url);
        if (watched) { importDiag.fetchSeen++; importDiag.scanned++; }
        return nativeFetch.apply(this, args).then(function (r) {
          try {
            if (watched) {
              noteStatus(r && r.status);
              if (r && r.ok) r.clone().json().then(function (j) { scanJson(url, j); }, function () {});
            }
          } catch (e) {}
          return r;
        }, function (err) { if (watched) noteStatus(0); throw err; });
      };
    }
    var XHR = window.XMLHttpRequest;
    if (XHR && XHR.prototype) {
      var open = XHR.prototype.open, send = XHR.prototype.send;
      XHR.prototype.open = function (method, url) { this.__arzanUrl = url; return open.apply(this, arguments); };
      XHR.prototype.send = function () {
        var xhr = this;
        var watched = ownHost(xhr.__arzanUrl || '');
        if (watched) { importDiag.xhrSeen++; importDiag.scanned++; }
        xhr.addEventListener('load', function () {
          try {
            if (!watched) return;
            noteStatus(xhr.status);
            if (xhr.status < 200 || xhr.status >= 300) return;
            var rt = xhr.responseType || '';
            if (rt === 'json') { if (xhr.response) scanJson(xhr.__arzanUrl, xhr.response); }
            else if (rt === '' || rt === 'text') {
              if (typeof xhr.responseText === 'string' && xhr.responseText.length < 2000000)
                scanJson(xhr.__arzanUrl, JSON.parse(xhr.responseText));
            } else if (rt === 'blob' && xhr.response && xhr.response.text) {
              xhr.response.text().then(function (t) {
                try { if (t.length < 2000000) scanJson(xhr.__arzanUrl, JSON.parse(t)); } catch (e) {}
              }, function () {});
            }
          } catch (e) {}
        });
        xhr.addEventListener('error', function () { if (watched) noteStatus(0); });
        return send.apply(this, arguments);
      };
    }
    /* Some SPAs deliver account data over WebSocket; parse text JSON only. */
    try {
      var NativeWS = window.WebSocket;
      if (typeof NativeWS === 'function' && !NativeWS.__arzanHooked) {
        var HookedWS = function (url, protocols) {
          var ws = protocols ? new NativeWS(url, protocols) : new NativeWS(url);
          try {
            var watched = ownHost(String(url || '').replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:'));
            ws.addEventListener('message', function (ev) {
              try {
                if (!watched || typeof ev.data !== 'string' || ev.data.length > 2000000) return;
                importDiag.wsSeen++; importDiag.scanned++;
                scanJson(String(url), JSON.parse(ev.data));
              } catch (e) {}
            });
          } catch (e) {}
          return ws;
        };
        HookedWS.prototype = NativeWS.prototype;
        HookedWS.CONNECTING = NativeWS.CONNECTING; HookedWS.OPEN = NativeWS.OPEN;
        HookedWS.CLOSING = NativeWS.CLOSING; HookedWS.CLOSED = NativeWS.CLOSED;
        HookedWS.__arzanHooked = true;
        window.WebSocket = HookedWS;
      }
    } catch (e) {}
  }
  /* If injection happened after the page's own favorites request, the hook
   * never sees its body — but PerformanceResourceTiming still lists the
   * URL. Replay ONLY such evidence-based, hinted GETs with this session. */
  var replayedUrls = {};
  function pollPerformance() {
    try {
      var entries = performance.getEntriesByType('resource') || [];
      var seen = 0, hinted = 0;
      entries.forEach(function (en) {
        if (!en || !ownHost(en.name)) return;
        if (!/api|gateway|passenger|account|profile|address|favorite|saved/i.test(en.name)) return;
        seen++;
        if (!/(favorites?|favourites?|saved|address)/i.test(en.name)) return;
        hinted++;
        var dp = diagPath(en.name);
        if (dp && importDiag.paths.indexOf(dp) < 0 && importDiag.paths.length < 10) importDiag.paths.push(dp);
        if (replayedUrls[en.name] || !nativeFetchRef) return;
        replayedUrls[en.name] = true;
        importDiag.replayed++;
        nativeFetchRef.call(window, en.name, { credentials: 'include',
          headers: { accept: 'application/json' } }).then(function (r) {
          noteStatus(r && r.status);
          if (r && r.ok) return r.clone().json().then(function (j) { scanJson(en.name, j); }, function () {});
        }, function () { noteStatus(0); });
      });
      importDiag.perfSeen = Math.max(importDiag.perfSeen, seen);
      importDiag.perfHinted = Math.max(importDiag.perfHinted, hinted);
    } catch (e) {}
  }
  function diagText(extra) {
    var d = importDiag;
    var lines = ['ArzānRo عیب‌یابی آوردن مکان‌ها',
      'سرویس: ' + FA_NAME + ' | اسکریپت: ' + SCRIPT_VERSION,
      'پاسخ شبکه: ' + d.scanned + ' (fetch ' + d.fetchSeen + '، xhr ' + d.xhrSeen +
        '، ws ' + d.wsSeen + '، فریم ' + d.frameScanned + ')',
      'json: ' + d.json + ' | منتخب‌نما: ' + d.hinted + ' | عملکرد: ' + d.perfSeen +
        ' | عملکرد منتخب‌نما: ' + d.perfHinted + ' | بازپخش: ' + d.replayed,
      'نامزد: ' + d.candidates + ' | واردشده: ' + importFound.length + ' | ردشده: ' + d.skipped +
        ' ' + JSON.stringify(d.skipReasons),
      'وضعیت‌ها: ' + JSON.stringify(d.statuses),
      'باز کردن بخش مکان‌ها: ' + (d.uiClicked ? 'کلیک شد' : 'کلیک نشد') + ' (' + d.uiAttempts + ' تلاش)',
      'هوک شبکه: ' + hookAtMs + 'ms / ' + hookReadyState,
      'مسیرها: ' + (d.paths.join(' ، ') || '—'),
      'کلیدها: ' + (d.hintKeys.join(' ، ') || '—')];
    if (extra) lines.push(extra);
    return lines.join('\n');
  }
  function copyDiag(extra) {
    var text = diagText(extra);
    var done = function () {
      var b = document.getElementById('arzanro-copydiag');
      if (b) b.textContent = 'کپی شد ✓ همین متن را برای ارزان‌رو بفرست';
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
        return;
      }
    } catch (e) {}
    fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove(); done();
    } catch (e) {
      var b = document.getElementById('arzanro-copydiag');
      if (b) b.textContent = 'کپی نشد؛ از این پنل اسکرین‌شات بگیر';
    }
  }
  function importReasonFa(reason) {
    return { ok: 'منتخب‌های حساب فعال پیدا شد.',
      auth: 'در این سرویس وارد نشده‌ای یا نشستت دیده نمی‌شود.',
      'session-not-detected': 'نشست فعال این سرویس دیده نشد؛ برای امنیت چیزی وارد نشد.',
      'no-explicit-favorites': 'پاسخ‌های شبکه‌ی این صفحه هیچ منتخب صریحی (favorites/savedAddresses/خانه/محل کار) نداشت؛ پیشنهاد و سفر عمداً وارد نمی‌شود.' }[reason] || reason;
  }
  function tryOpenFavoritesUi() {
    if (!document.body || importDiag.uiAttempts >= 6) return;
    importDiag.uiAttempts++;
    var els = document.querySelectorAll('button,[role="button"],a,li,div,span');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (!e.getClientRects().length || e.children.length > 4) continue;
      var t = String(e.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length > 40) continue;
      if (/مکان‌های ذخیره|آدرس‌های ذخیره|مکان‌های منتخب|آدرس‌های منتخب|آدرس‌های من|مکان‌های من|منتخب|ذخیره‌شده|خانه و محل کار|saved places|favorites|my addresses/i.test(t) &&
          !/درخواست|پرداخت|لغو|حذف/.test(t)) {
        importDiag.uiClicked = true;
        try { e.click(); } catch (err) {}
        return;
      }
    }
    /* Saved places often live behind profile/menu; open that first, the
     * next attempt then finds the saved-places row. */
    for (var j = 0; j < els.length; j++) {
      var m = els[j];
      if (!m.getClientRects().length || m.children.length > 4) continue;
      var mt = String(m.textContent || '').replace(/\s+/g, ' ').trim();
      if (mt.length > 30) continue;
      if (/^(حساب کاربری|پروفایل|حساب من|منوی کاربری|profile|account|menu)$/i.test(mt) ||
          /حساب کاربری|پروفایل من/.test(mt)) {
        try { m.click(); } catch (err2) {}
        return;
      }
    }
  }
  /* Import control via delegation: SPA re-renders may recreate the panel
   * from lastPanelHtml, which would drop direct handlers; delegation on
   * document keeps cancel/skip/next/retry working regardless. */
  var importCtl = null;
  document.addEventListener('click', function (e) {
    if (!e.target || !e.target.id) return;
    if (e.target.id === 'arzanro-copydiag') { e.preventDefault(); copyDiag(); return; }
    if (!importCtl) return;
    var id = e.target.id;
    if (id === 'arzanro-cancel-wait') { e.preventDefault(); importCtl.cancelWait(); }
    else if (id === 'arzanro-skip') { e.preventDefault(); importCtl.finish(); }
    else if (id === 'arzanro-cancel') { e.preventDefault(); importCtl.cancelNav(); }
    else if (id === 'arzanro-next') { e.preventDefault(); importCtl.goNext(); }
    else if (id === 'arzanro-retry') { e.preventDefault(); importCtl.retry(); }
    else if (id === 'arzanro-close') { e.preventDefault(); importCtl.close(); }
    else if (id === 'arzanro-copydiag') { e.preventDefault(); copyDiag(); }
  }, true);

  function runImport(p) {
    hookNetwork();
    var started = Date.now(), lastFoundAt = 0, lastCount = importFound.length;
    var finished = false, cancelled = false, navTimer = 0, countTimer = 0, navigated = false;
    var WAIT_MS = SERVICE === 'tapsi' ? 30000 : 24000;
    var statusLine = function () {
      var elapsed = Date.now() - started;
      var remain = Math.max(0, Math.ceil((WAIT_MS - elapsed) / 1000));
      return 'در حال خواندن مکان‌های منتخب ' + FA_NAME + ' از حساب فعالت…' +
        '<br>پاسخ شبکه دیده‌شده: ' + faNum(importDiag.scanned) +
        ' (fetch ' + faNum(importDiag.fetchSeen) + ' · xhr ' + faNum(importDiag.xhrSeen) +
        ' · ws ' + faNum(importDiag.wsSeen) + ' · فریم ' + faNum(importDiag.frameScanned) + ')' +
        '<br>منتخب‌نما: ' + faNum(importDiag.hinted) +
        ' · عملکرد منتخب‌نما: ' + faNum(importDiag.perfHinted) +
        ' · نامزد منتخب: ' + faNum(importDiag.candidates) +
        ' · واردشده: ' + faNum(importFound.length) +
        ' · ردشده: ' + faNum(importDiag.skipped) +
        '<br><b>تا ' + faNum(remain) + ' ثانیه دیگر خودکار ادامه می‌دهیم</b> (' +
        (SERVICE === 'snapp' ? 'بعدش تپسی' : 'بعدش بازگشت به ArzānRo') +
        ')؛ دستت به چیزی نزن. اگر وارد نشده‌ای، همین‌جا وارد شو؛ زنجیره نمی‌ایستد و دلیلش را برمی‌گرداند.';
    };
    var waitHtml = function () {
      return '<b style="font-size:17px">ArzānRo · اسکریپت ' + SCRIPT_VERSION + '</b>' +
        '<div id="arzanro-import-status">' + statusLine() + '</div>' +
        '<button id="arzanro-skip" style="' + BTN + ';margin-top:10px">همین حالا ادامه بده ‹</button>' +
        '<button id="arzanro-copydiag" style="' + BTN2 + '">کپی عیب‌یابی</button>' +
        '<button id="arzanro-cancel-wait" style="' + BTN2 + '">لغو زنجیره</button>';
    };
    onReady(function () { if (!finished && !cancelled) panel(waitHtml()); });

    var finish = function () {
      if (finished || cancelled) return; finished = true;
      var epoch = sessionFingerprint();
      var guess = signedInGuess();
      /* Only an explicit signed-out signal counts as auth. Unknown session
       * (token key guess failed) never discards places and never stops. */
      var signedOut = guess === false;
      var generic = function (e) { return e === 'unknown-session' || e === 'signed-in' || e === 'signed-out'; };
      var epochMismatch = !generic(epoch) && !generic(importEpoch) && epoch !== importEpoch;
      var places = (!signedOut && !epochMismatch) ? importFound : [];
      var reason = places.length ? 'ok'
        : signedOut ? 'auth'
        : epochMismatch ? 'session-not-detected'
        : 'no-explicit-favorites';
      var diag = { scanned: importDiag.scanned, json: importDiag.json,
        hinted: importDiag.hinted, found: places.length,
        candidates: importDiag.candidates, imported: places.length,
        skipped: importDiag.skipped, skipReasons: importDiag.skipReasons,
        uiClicked: importDiag.uiClicked, uiAttempts: importDiag.uiAttempts,
        fetchSeen: importDiag.fetchSeen, xhrSeen: importDiag.xhrSeen, wsSeen: importDiag.wsSeen,
        perfSeen: importDiag.perfSeen, perfHinted: importDiag.perfHinted,
        replayed: importDiag.replayed, statuses: importDiag.statuses,
        frameScanned: importDiag.frameScanned, hookAtMs: hookAtMs,
        hookReadyState: hookReadyState, reason: reason,
        signedIn: guess === true ? 'yes' : guess === false ? 'no' : 'unknown',
        waitedMs: Date.now() - started,
        hintKeys: importDiag.hintKeys.slice(0, 20), paths: importDiag.paths.slice(0, 10) };
      var result = places.length
        ? { status: 'ok', diag: diag, places: places.map(function (pl) {
            return { name: pl.name, address: pl.address || '', lat: pl.lat, lng: pl.lng,
              source: SERVICE, provenance: [{ v: 2, service: SERVICE, method: 'network',
                kind: 'favorite', epoch: 1, at: Date.now() }] };
          }) }
        : { status: signedOut ? 'auth' : 'uncertain', diag: diag, places: [] };
      try { sessionStorage.removeItem('arzanro:import'); } catch (e) {}
      var next = importNextUrl(p, SERVICE, result);
      var nextLabel = SERVICE === 'snapp' ? 'ادامه با تپسی ‹' : 'بازگشت به ArzānRo ‹';
      var body = '<b style="font-size:17px">ArzānRo · مکان‌های ' + FA_NAME + ' · اسکریپت ' + SCRIPT_VERSION + '</b>';
      if (result.status === 'ok') {
        body += '<div>' + faNum(places.length) + ' مکان منتخب از حساب فعالت پیدا شد:</div>' +
          places.slice(0, 8).map(function (pl) {
            return '<div style="border-top:1px dashed #EDE6D8;padding:5px 0">★ ' + esc(pl.name) + '</div>';
          }).join('') + (places.length > 8 ? '<div>و ' + faNum(places.length - 8) + ' مکان دیگر…</div>' : '');
      } else {
        body += '<div>' + importReasonFa(reason) + '</div>' +
          '<div style="font-size:13px;color:#5B726C">پاسخ شبکه: ' + faNum(diag.scanned) +
          ' · پاسخ منتخب‌نما: ' + faNum(diag.hinted) +
          ' · نامزد: ' + faNum(diag.candidates) +
          ' · واردشده: ' + faNum(diag.imported) +
          ' · ردشده: ' + faNum(diag.skipped) + '</div>' +
          '<button id="arzanro-retry" style="' + BTN2 + '">دوباره بخوان</button>' +
          '<button id="arzanro-copydiag" style="' + BTN2 + '">کپی عیب‌یابی</button>';
      }
      /* Chain ALWAYS continues (even 0 found / auth) unless user cancels;
       * the reason travels back to ArzānRo instead of stopping in Snapp. */
      var auto = true;
      var goText = SERVICE === 'snapp' ? 'خودکار می‌رویم تپسی…' : 'خودکار برمی‌گردیم به ArzānRo…';
      body += '<div id="arzanro-auto" style="margin-top:8px;color:#0B6E5D;font-weight:700">' +
        goText + ' <span id="arzanro-count">۳</span></div>';
      body += '<a id="arzanro-next" href="' + next + '" style="' + BTN + ';margin-top:10px">' + nextLabel + '</a>' +
        '<button id="arzanro-cancel" style="' + BTN2 + '">لغو رفتن خودکار</button>' +
        (result.status === 'ok' ? '<button id="arzanro-copydiag" style="' + BTN2 + '">کپی عیب‌یابی</button>' : '') +
        '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>';
      importCtl = {
        finish: finish,
        goNext: function () {
          if (navigated) return; navigated = true;
          clearTimeout(navTimer); clearInterval(countTimer);
          location.href = next;
        },
        cancelNav: function () {
          clearTimeout(navTimer); clearInterval(countTimer);
          var a = document.getElementById('arzanro-auto');
          if (a) a.textContent = 'رفتن خودکار لغو شد؛ هر وقت خواستی دکمه‌ی بالا را بزن.';
          var c = document.getElementById('arzanro-cancel');
          if (c) c.remove();
          lastPanelHtml = (document.getElementById('arzanro-panel') || {}).innerHTML || lastPanelHtml;
        },
        cancelWait: function () {}, retry: function () {}, close: function () {}
      };
      importCtl.retry = function () {
        clearTimeout(navTimer); clearInterval(countTimer);
        importFound = []; importEpoch = null;
        importDiag = { scanned: 0, json: 0, hinted: 0, found: 0, candidates: 0, imported: 0, skipped: 0, skipReasons: {}, uiClicked: false, uiAttempts: 0, hintKeys: [], paths: [], fetchSeen: 0, xhrSeen: 0, wsSeen: 0, perfSeen: 0, perfHinted: 0, replayed: 0, statuses: {}, frameScanned: 0 }; replayedUrls = {};
        try {
          sessionStorage.setItem('arzanro:import', JSON.stringify(
            Object.assign({}, p, { at: Date.now() })));
        } catch (e) {}
        location.reload();
      };
      importCtl.close = function () {
        clearTimeout(navTimer); clearInterval(countTimer);
        var d = document.getElementById('arzanro-panel');
        if (d) d.remove();
        lastPanelHtml = '';
      };
      onReady(function () {
        panel(body);
        var left = 3;
        countTimer = setInterval(function () {
          left--;
          var c = document.getElementById('arzanro-count');
          if (c && left > 0) c.textContent = faNum(left);
          if (left <= 0) clearInterval(countTimer);
        }, 1000);
        navTimer = setTimeout(function () { importCtl.goNext(); }, 3000);
      });
    };

    importCtl = {
      finish: finish,
      goNext: function () { finish(); },
      cancelNav: function () {},
      cancelWait: function () {
        if (finished || cancelled) return; cancelled = true;
        try { sessionStorage.removeItem('arzanro:import'); } catch (e) {}
        onReady(function () {
          panel('<b style="font-size:17px">ArzānRo · اسکریپت ' + SCRIPT_VERSION + '</b>' +
            '<div>زنجیره‌ی آوردن مکان‌ها لغو شد؛ از ArzānRo هر وقت خواستی دوباره بزن.</div>' +
            '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>');
        });
      },
      retry: function () {},
      close: function () {
        var d = document.getElementById('arzanro-panel');
        if (d) d.remove();
        lastPanelHtml = '';
      }
    };

    var tick = function () {
      if (finished || cancelled) return;
      if (importFound.length !== lastCount) { lastCount = importFound.length; lastFoundAt = Date.now(); }
      var el = document.getElementById('arzanro-import-status');
      if (el) el.innerHTML = statusLine();
      lastPanelHtml = waitHtml(); /* keep-alive copy stays current + delegated */
      var elapsed = Date.now() - started;
      pollPerformance();
      if (elapsed > 2500 && importDiag.uiAttempts < 1) tryOpenFavoritesUi();
      if (elapsed > 6000 && importDiag.uiAttempts < 2) tryOpenFavoritesUi();
      if (!importFound.length && elapsed > 11000 && importDiag.uiAttempts < 3) tryOpenFavoritesUi();
      if (!importFound.length && elapsed > 17000 && importDiag.uiAttempts < 4) tryOpenFavoritesUi();
      if (!importFound.length && elapsed > 23000 && importDiag.uiAttempts < 6) tryOpenFavoritesUi();
      if (importFound.length && elapsed > 10000 && Date.now() - lastFoundAt > 4000) return finish();
      if (elapsed > WAIT_MS) return finish();
      setTimeout(tick, 500);
    };
    setTimeout(tick, 500);
    setTimeout(finish, WAIT_MS + 500); /* hard guarantee: never stop in Snapp */
  }

  /* SPA may strip/redirect the fragment: persist payload, watch hash,
   * and keep panel/badge alive if the app re-renders body. */
  function dispatch() {
  var m = /#arzanro=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
  var go = /#arzanro-go=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
  var imp = /#arzanro-import=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
  var storedImport = null;
  try { storedImport = JSON.parse(sessionStorage.getItem('arzanro:import') || 'null'); } catch (e) {}
  if (imp || storedImport) {
    var ip = imp ? b64d(imp[1]) : storedImport;
    if (imp) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }
    if (validImportPayload(ip, SERVICE)) {
      /* Hook already installed at document-start (page world), so this
       * page load's own favorites responses are captured; no reload. */
      runImport(ip);
    } else {
      try { sessionStorage.removeItem('arzanro:import'); } catch (e) {}
      onReady(function () {
        panel('<b>ArzānRo</b><div>درخواست آوردن مکان معتبر نبود؛ از ArzānRo دوباره بزن.</div>' +
          '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>')
          .querySelector('#arzanro-close').onclick = function () {
            document.getElementById('arzanro-panel').remove(); };
      });
    }
  } else if (m) {
    var p = b64d(m[1]);
    try { sessionStorage.setItem('arzanro:quote', JSON.stringify(p)); } catch (e) {}
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (validPayload(p, SERVICE)) onReady(function () { run(p); });
    else onReady(function () {
      panel('<b>ArzānRo</b><div>درخواست قیمت معتبر نبود؛ از ArzānRo دوباره مقایسه کن.</div>' +
        '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>')
        .querySelector('#arzanro-close').onclick = function () {
          document.getElementById('arzanro-panel').remove(); };
    });
  } else if (go) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    onReady(function () {
      badge();
      panel('<b style="font-size:17px">ArzānRo</b><div>مسیرت به ' + FA_NAME +
        ' منتقل شد؛ مبدأ و مقصد را همین‌جا بررسی و خودت تأیید کن. ارزان‌رو سفر درخواست نمی‌کند.</div>' +
        '<button id="arzanro-close" style="' + BTN2 + '">باشه</button>')
        .querySelector('#arzanro-close').onclick = function () {
          document.getElementById('arzanro-panel').remove(); };
    });
  } else {
    var storedQuote = null;
    try { storedQuote = JSON.parse(sessionStorage.getItem('arzanro:quote') || 'null'); } catch (e) {}
    if (storedQuote && validPayload(storedQuote, SERVICE)) {
      try { sessionStorage.removeItem('arzanro:quote'); } catch (e) {}
      onReady(function () { run(storedQuote); });
    } else onReady(badge);
  }
  }
  hookNetwork(); /* always, at document-start, before page requests */
  if (!IS_TOP) return; /* same-host frame: hook + postMessage only, no UI */
  dispatch();
  window.addEventListener('hashchange', function () {
    if (/#arzanro(-import|-go)?=/.test(location.hash || '')) dispatch();
  });
  setInterval(function () {
    if (!IS_TOP || !document.body) return;
    if (lastPanelHtml && !document.getElementById('arzanro-panel')) panel(lastPanelHtml);
    else if (!lastPanelHtml) badge();
  }, 1500);
})();
