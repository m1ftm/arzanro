// ==UserScript==
// @name         ArzānRo
// @description  قیمت اسنپ و تپسی را با نشست خودت در صفحه رسمی می‌پرسد و به ArzānRo برمی‌گرداند؛ سفر درخواست نمی‌کند.
// @version      1.0.0
// @match        https://app.snapp.taxi/*
// @match        https://app.tapsi.cab/*
// @run-at       document-idle
// @inject-into  content
// @grant        none
// @noframes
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
  var TAPSI_NAMES = { STANDARD: 'عادی', WAIT_AND_SAVE: 'عجله ندارم', PLUS: 'تپسی پلاس', TAPSI_MOTO: 'تپسی‌موتو' };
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
        out.push({ id: String(s.key || ''), name: TAPSI_NAMES[s.key] || 'سرویس دیگر',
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
  if (typeof module === 'object' && module.exports) {
    module.exports = { validPoints: validPoints, b64e: b64e, b64d: b64d, serviceForHost: serviceForHost,
      validPayload: validPayload, snappBody: snappBody, tapsiBody: tapsiBody,
      parseSnapp: parseSnapp, parseTapsi: parseTapsi, nextUrl: nextUrl };
    return;
  }

  /* ---------- page side ---------- */
  var SERVICE = serviceForHost(location.hostname);
  if (!SERVICE) return;
  var FA_NAME = SERVICE === 'snapp' ? 'اسنپ' : 'تپسی';
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function faNum(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬').replace(/\d/g, function (d) { return FA[d]; }); }
  function esc(s){return String(s||'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  function panel(html) {
    var old = document.getElementById('arzanro-panel');
    if (old) old.remove();
    var d = document.createElement('div');
    d.id = 'arzanro-panel'; d.setAttribute('dir', 'rtl');
    d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));' +
      'z-index:2147483647;background:#FFFDF8;color:#173A36;border:1px solid #E7E0D2;border-radius:22px;' +
      'padding:16px;font-family:system-ui,sans-serif;box-shadow:0 12px 36px rgba(0,0,0,.28);line-height:1.8';
    d.innerHTML = html;
    document.body.appendChild(d);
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
    panel('<b style="font-size:17px">ArzānRo</b><div>در حال پرسیدن قیمت ' + FA_NAME +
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
      var body = '<b style="font-size:17px">ArzānRo · ' + FA_NAME + '</b>';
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
      body += '<a href="' + next + '" style="' + BTN + ';margin-top:10px">' + nextLabel + '</a>' +
        '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>' +
        '<div style="font-size:12px;color:#8AA09C;margin-top:6px">فقط قیمت پرسیده شد؛ سفر درخواست نشده است.</div>';
      var d = panel(body);
      var retry = d.querySelector('#arzanro-retry');
      if (retry) retry.onclick = function () {
        try { localStorage.removeItem(key); } catch (e) {}
        run(p);
      };
      d.querySelector('#arzanro-close').onclick = function () { d.remove(); };
    };
    if (cached && Date.now() - cached.at < 20000 && cached.result) done(cached.result);
    else quote(p.route).then(done);
  }

  function badge() {
    if (document.getElementById('arzanro-badge')) return;
    var b = document.createElement('button');
    b.id = 'arzanro-badge'; b.textContent = 'ArzānRo ✓';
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

  var m = /#arzanro=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
  var go = /#arzanro-go=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
  if (m) {
    var p = b64d(m[1]);
    history.replaceState(null, '', location.pathname + location.search); /* route leaves the URL */
    if (validPayload(p, SERVICE)) run(p);
    else panel('<b>ArzānRo</b><div>درخواست قیمت معتبر نبود؛ از ArzānRo دوباره مقایسه کن.</div>' +
      '<button id="arzanro-close" style="' + BTN2 + '">بستن</button>')
      .querySelector('#arzanro-close').onclick = function () {
        document.getElementById('arzanro-panel').remove(); };
  } else if (go) {
    history.replaceState(null, '', location.pathname + location.search);
    badge();
    panel('<b style="font-size:17px">ArzānRo</b><div>مسیرت به ' + FA_NAME +
      ' منتقل شد؛ مبدأ و مقصد را همین‌جا بررسی و خودت تأیید کن. ارزان‌رو سفر درخواست نمی‌کند.</div>' +
      '<button id="arzanro-close" style="' + BTN2 + '">باشه</button>')
      .querySelector('#arzanro-close').onclick = function () {
        document.getElementById('arzanro-panel').remove(); };
  } else {
    badge();
  }
})();
