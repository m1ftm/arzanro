/* ArzānRo iPhone PWA. Route is picked once here; prices are quoted by the
 * Safari userscript inside the official Snapp/Tapsi pages with the user's
 * own session. Results return in the URL fragment (never sent to a server).
 * This app never books a ride. */
(function () {
  'use strict';
  var C = window.ArzanCore;
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function faNum(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬').replace(/\d/g, function (d) { return FA[d]; }); }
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
  function validResult(r, now) {
    if (!r || r.v !== 1 || !C.validPoints(r.route)) return false;
    if (!r.at || Math.abs((now || Date.now()) - r.at) > 15 * 60 * 1000) return false;
    return ['snapp', 'tapsi'].every(function (id) {
      var s = r.results && r.results[id];
      if (!s) return true;
      if (s.status !== 'ok') return typeof s.status === 'string';
      return Array.isArray(s.options) && s.options.length > 0 && s.options.every(function (o) {
        return o && o.priceToman > 0 && o.priceToman < 10000000 && typeof o.name === 'string';
      });
    });
  }
  function validPlacesResult(r, now) {
    if (!r || r.v !== 1 || !r.results) return false;
    if (!r.at || Math.abs((now || Date.now()) - r.at) > 15 * 60 * 1000) return false;
    return ['snapp', 'tapsi'].every(function (id) {
      var s = r.results[id];
      if (!s) return true;
      if (['ok', 'auth', 'uncertain'].indexOf(s.status) < 0) return false;
      if (!Array.isArray(s.places) || s.places.length > 30) return false;
      return s.places.every(function (p) {
        return p && typeof p.name === 'string' && p.name.length <= 60 &&
          isFinite(+p.lat) && +p.lat >= 24 && +p.lat <= 40.5 &&
          isFinite(+p.lng) && +p.lng >= 44 && +p.lng <= 63.5 &&
          Array.isArray(p.provenance) && p.provenance.some(function (e) {
            return e && e.v === 2 && e.service === id && e.method === 'network' && e.kind === 'favorite';
          });
      });
    });
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { b64e: b64e, b64d: b64d, validResult: validResult,
      validPlacesResult: validPlacesResult, faNum: faNum };
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var pick = { origin: null, destination: null, originLabel: '', destinationLabel: '' };
  var armed = 'origin';
  var map = null, markers = {};
  var sample = /[?&]sample=1/.test(location.search);

  function esc(s){return String(s||'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.classList.add('show'); setTimeout(function () { t.classList.remove('show'); }, 3600); }
  function label(which) { return which === 'origin' ? pick.originLabel : pick.destinationLabel; }
  function renderFields() {
  
  /* ---------- full-screen picker (Android parity) ---------- */
  var picking = null, candidate = null, candidateLabel = '', pinDragging = false, revTimer = 0;
  function flyCandidate(pt, label) {
    candidate = { lat: +pt.lat, lng: +pt.lng };
    candidateLabel = label || '';
    $('pickerAddr').textContent = label || 'در حال جستجو…';
    if (map) map.flyTo({ center: [candidate.lng, candidate.lat], zoom: Math.max(map.getZoom(), 15), duration: 600 });
    if (!label) scheduleReverse();
  }
  function updateCandidateFromCenter() {
    if (!map) return;
    var c = map.getCenter();
    candidate = { lat: c.lat, lng: c.lng };
    candidateLabel = '';
    $('pickerAddr').textContent = 'در حال جستجو…';
  }
  function scheduleReverse() {
    clearTimeout(revTimer);
    revTimer = setTimeout(function () {
      if (!candidate) return;
      var pt = candidate;
      fetch(C.nominatimReverseUrl(pt)).then(function (r) { return r.json(); }).then(function (j) {
        var name = C.parseNominatimReverse(j);
        if (name && candidate && C.distanceM(candidate, pt) < 30) {
          candidateLabel = name;
          $('pickerAddr').textContent = name;
        } else if (candidate && C.distanceM(candidate, pt) < 30) {
          $('pickerAddr').textContent = 'نقطه روی نقشه';
        }
      }).catch(function () { $('pickerAddr').textContent = 'نقطه روی نقشه'; });
    }, 600);
  }
  function renderPickerPlaces() {
    var row = $('pickerPlaces'); row.innerHTML = '';
    places().forEach(function (p) {
      var b = document.createElement('button'); b.className = 'chip'; b.type = 'button';
      b.innerHTML = '<span class="star">★</span> ' + (p.sources || []).map(function (s) {
        return '<span class="srcdot ' + s + '"></span>';
      }).join('');
      b.appendChild(document.createTextNode(p.name));
      b.onclick = function () { flyCandidate(p, p.name); };
      row.appendChild(b);
    });
  }
  function openPicker(which) {
    /* Picker/search/GPS/stars NEVER require login. */
    var t = $('toast'); if (t) t.classList.remove('show');
    picking = which; armed = which;
    document.body.classList.add('picking');
    $('pickerTitle').textContent = which === 'origin' ? 'کجا هستید؟' : 'مقصد کجاست؟';
    $('centerBubble').textContent = which === 'origin' ? 'اینجا هستید' : 'مقصد اینجاست';
    $('pickerConfirm').textContent = which === 'origin' ? 'تأیید مبدأ' : 'تأیید مقصد';
    $('pickerSearch').style.display = 'none';
    $('pickerGpsStatus').style.display = 'none';
    renderPickerPlaces();
    setTimeout(function () {
      if (map) map.resize();
      var existing = pick[which] || pick.origin || pick.destination;
      if (existing) flyCandidate(existing, label(which) || '');
      else if (map) { updateCandidateFromCenter(); scheduleReverse(); }
    }, 60);
  }
  function closePicker() {
    picking = null;
    document.body.classList.remove('picking');
    setTimeout(function () { if (map) { map.resize(); syncMarkers(); } }, 60);
  }
  function confirmPicker() {
    if (!picking || !candidate) return;
    var which = picking;
    setPoint(which, candidate, candidateLabel || 'نقطه روی نقشه');
    if (which === 'origin' && !pick.destination) openPicker('destination');
    else { closePicker(); toast('مبدأ و مقصد آماده‌اند؛ «مقایسه قیمت‌ها» را بزن.'); }
  }
  $('pickerConfirm').onclick = confirmPicker;
  $('pickerClose').onclick = closePicker;
  $('pickerAddrBtn').onclick = function () {
    var s = $('pickerSearch');
    s.style.display = s.style.display === 'block' ? 'none' : 'block';
    if (s.style.display === 'block') $('pickerSearchInput').focus();
  };
  var pickSearchTimer = 0;
  $('pickerSearchInput').addEventListener('input', function () {
    clearTimeout(pickSearchTimer);
    var q = this.value.trim();
    if (q.length < 2) { $('pickerResults').innerHTML = ''; return; }
    pickSearchTimer = setTimeout(function () {
      fetch(C.nominatimSearchUrl(q)).then(function (r) { return r.json(); }).then(function (j) {
        var box = $('pickerResults'); box.innerHTML = '';
        C.parseNominatimSearch(j).slice(0, 6).forEach(function (r) {
          var b = document.createElement('button'); b.className = 'result'; b.type = 'button';
          b.textContent = r.label;
          b.onclick = function () { box.innerHTML = ''; $('pickerSearchInput').value = '';
            $('pickerSearch').style.display = 'none'; flyCandidate(r.point, r.label); };
          box.appendChild(b);
        });
      }).catch(function () {});
    }, 450);
  });
  $('pickerGpsBtn').onclick = function () {
    var st = $('pickerGpsStatus');
    st.style.display = 'block'; st.className = ''; st.id = 'pickerGpsStatus';
    if (!navigator.geolocation) {
      st.className = 'warn';
      st.textContent = 'موقعیت‌یاب در دسترس نیست؛ پین را روی نقشه بگذار.';
      return;
    }
    st.textContent = 'در حال پیدا کردن موقعیت…';
    navigator.geolocation.getCurrentPosition(function (pos) {
      st.textContent = 'موقعیتت پیدا شد؛ پین روی موقعیت توست.';
      flyCandidate({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    }, function (err) {
      st.className = 'warn';
      st.textContent = err && err.code === 1
        ? 'اجازه موقعیت داده نشده؛ در Settings ← Privacy ← Location Services لوکیشن سافاری را روشن کن، یا پین را دستی بگذار.'
        : 'موقعیت پیدا نشد؛ لوکیشن گوشی روشن است؟ پین را روی نقشه بگذار.';
    }, { enableHighAccuracy: true, timeout: 15000 });
  };
  (function () {
    var pin = $('centerPin');
    pin.addEventListener('pointerdown', function (e) {
      pinDragging = true;
      try { pin.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    pin.addEventListener('pointermove', function (e) {
      if (!pinDragging || !map) return;
      var rect = map.getContainer().getBoundingClientRect();
      var ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
      candidate = { lat: ll.lat, lng: ll.lng };
      candidateLabel = '';
      $('pickerAddr').textContent = 'در حال جستجو…';
      pin.style.left = e.clientX + 'px';
      pin.style.top = e.clientY + 'px';
    });
    function endDrag() {
      if (!pinDragging) return;
      pinDragging = false;
      pin.style.left = '50%'; pin.style.top = '42%';
      if (candidate) flyCandidate(candidate);
    }
    pin.addEventListener('pointerup', endDrag);
    pin.addEventListener('pointercancel', endDrag);
  })();

  ['origin', 'destination'].forEach(function (w) {
      var el = $(w + 'Field');
      el.querySelector('.val').textContent = pick[w] ? (label(w) || 'نقطه روی نقشه') : (w === 'origin' ? 'مبدأ کجاست؟' : 'مقصد کجاست؟');
      el.classList.toggle('empty', !pick[w]);
      el.classList.toggle('armed', armed === w);
    });
    $('compareBtn').disabled = !(pick.origin && pick.destination);
    $('compareBtn').textContent = (pick.origin && pick.destination) ? 'مقایسه قیمت‌ها' : 'اول مبدأ و مقصد را انتخاب کن';
  }
  function markerEl(cls, text) { var d = document.createElement('div'); d.className = 'pin ' + cls; d.innerHTML = '<span>' + text + '</span>'; return d; }
  function syncMarkers() {
    if (!map || typeof maplibregl === 'undefined') return;
  
  /* ---------- full-screen picker (Android parity) ---------- */
  var picking = null, candidate = null, candidateLabel = '', pinDragging = false, revTimer = 0;
  function flyCandidate(pt, label) {
    candidate = { lat: +pt.lat, lng: +pt.lng };
    candidateLabel = label || '';
    $('pickerAddr').textContent = label || 'در حال جستجو…';
    if (map) map.flyTo({ center: [candidate.lng, candidate.lat], zoom: Math.max(map.getZoom(), 15), duration: 600 });
    if (!label) scheduleReverse();
  }
  function updateCandidateFromCenter() {
    if (!map) return;
    var c = map.getCenter();
    candidate = { lat: c.lat, lng: c.lng };
    candidateLabel = '';
    $('pickerAddr').textContent = 'در حال جستجو…';
  }
  function scheduleReverse() {
    clearTimeout(revTimer);
    revTimer = setTimeout(function () {
      if (!candidate) return;
      var pt = candidate;
      fetch(C.nominatimReverseUrl(pt)).then(function (r) { return r.json(); }).then(function (j) {
        var name = C.parseNominatimReverse(j);
        if (name && candidate && C.distanceM(candidate, pt) < 30) {
          candidateLabel = name;
          $('pickerAddr').textContent = name;
        } else if (candidate && C.distanceM(candidate, pt) < 30) {
          $('pickerAddr').textContent = 'نقطه روی نقشه';
        }
      }).catch(function () { $('pickerAddr').textContent = 'نقطه روی نقشه'; });
    }, 600);
  }
  function renderPickerPlaces() {
    var row = $('pickerPlaces'); row.innerHTML = '';
    places().forEach(function (p) {
      var b = document.createElement('button'); b.className = 'chip'; b.type = 'button';
      b.innerHTML = '<span class="star">★</span> ' + (p.sources || []).map(function (s) {
        return '<span class="srcdot ' + s + '"></span>';
      }).join('');
      b.appendChild(document.createTextNode(p.name));
      b.onclick = function () { flyCandidate(p, p.name); };
      row.appendChild(b);
    });
  }
  function openPicker(which) {
    /* Picker/search/GPS/stars NEVER require login. */
    var t = $('toast'); if (t) t.classList.remove('show');
    picking = which; armed = which;
    document.body.classList.add('picking');
    $('pickerTitle').textContent = which === 'origin' ? 'کجا هستید؟' : 'مقصد کجاست؟';
    $('centerBubble').textContent = which === 'origin' ? 'اینجا هستید' : 'مقصد اینجاست';
    $('pickerConfirm').textContent = which === 'origin' ? 'تأیید مبدأ' : 'تأیید مقصد';
    $('pickerSearch').style.display = 'none';
    $('pickerGpsStatus').style.display = 'none';
    renderPickerPlaces();
    setTimeout(function () {
      if (map) map.resize();
      var existing = pick[which] || pick.origin || pick.destination;
      if (existing) flyCandidate(existing, label(which) || '');
      else if (map) { updateCandidateFromCenter(); scheduleReverse(); }
    }, 60);
  }
  function closePicker() {
    picking = null;
    document.body.classList.remove('picking');
    setTimeout(function () { if (map) { map.resize(); syncMarkers(); } }, 60);
  }
  function confirmPicker() {
    if (!picking || !candidate) return;
    var which = picking;
    setPoint(which, candidate, candidateLabel || 'نقطه روی نقشه');
    if (which === 'origin' && !pick.destination) openPicker('destination');
    else { closePicker(); toast('مبدأ و مقصد آماده‌اند؛ «مقایسه قیمت‌ها» را بزن.'); }
  }
  $('pickerConfirm').onclick = confirmPicker;
  $('pickerClose').onclick = closePicker;
  $('pickerAddrBtn').onclick = function () {
    var s = $('pickerSearch');
    s.style.display = s.style.display === 'block' ? 'none' : 'block';
    if (s.style.display === 'block') $('pickerSearchInput').focus();
  };
  var pickSearchTimer = 0;
  $('pickerSearchInput').addEventListener('input', function () {
    clearTimeout(pickSearchTimer);
    var q = this.value.trim();
    if (q.length < 2) { $('pickerResults').innerHTML = ''; return; }
    pickSearchTimer = setTimeout(function () {
      fetch(C.nominatimSearchUrl(q)).then(function (r) { return r.json(); }).then(function (j) {
        var box = $('pickerResults'); box.innerHTML = '';
        C.parseNominatimSearch(j).slice(0, 6).forEach(function (r) {
          var b = document.createElement('button'); b.className = 'result'; b.type = 'button';
          b.textContent = r.label;
          b.onclick = function () { box.innerHTML = ''; $('pickerSearchInput').value = '';
            $('pickerSearch').style.display = 'none'; flyCandidate(r.point, r.label); };
          box.appendChild(b);
        });
      }).catch(function () {});
    }, 450);
  });
  $('pickerGpsBtn').onclick = function () {
    var st = $('pickerGpsStatus');
    st.style.display = 'block'; st.className = ''; st.id = 'pickerGpsStatus';
    if (!navigator.geolocation) {
      st.className = 'warn';
      st.textContent = 'موقعیت‌یاب در دسترس نیست؛ پین را روی نقشه بگذار.';
      return;
    }
    st.textContent = 'در حال پیدا کردن موقعیت…';
    navigator.geolocation.getCurrentPosition(function (pos) {
      st.textContent = 'موقعیتت پیدا شد؛ پین روی موقعیت توست.';
      flyCandidate({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    }, function (err) {
      st.className = 'warn';
      st.textContent = err && err.code === 1
        ? 'اجازه موقعیت داده نشده؛ در Settings ← Privacy ← Location Services لوکیشن سافاری را روشن کن، یا پین را دستی بگذار.'
        : 'موقعیت پیدا نشد؛ لوکیشن گوشی روشن است؟ پین را روی نقشه بگذار.';
    }, { enableHighAccuracy: true, timeout: 15000 });
  };
  (function () {
    var pin = $('centerPin');
    pin.addEventListener('pointerdown', function (e) {
      pinDragging = true;
      try { pin.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    pin.addEventListener('pointermove', function (e) {
      if (!pinDragging || !map) return;
      var rect = map.getContainer().getBoundingClientRect();
      var ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
      candidate = { lat: ll.lat, lng: ll.lng };
      candidateLabel = '';
      $('pickerAddr').textContent = 'در حال جستجو…';
      pin.style.left = e.clientX + 'px';
      pin.style.top = e.clientY + 'px';
    });
    function endDrag() {
      if (!pinDragging) return;
      pinDragging = false;
      pin.style.left = '50%'; pin.style.top = '42%';
      if (candidate) flyCandidate(candidate);
    }
    pin.addEventListener('pointerup', endDrag);
    pin.addEventListener('pointercancel', endDrag);
  })();

  ['origin', 'destination'].forEach(function (w) {
      if (markers[w]) { markers[w].remove(); markers[w] = null; }
      if (pick[w]) markers[w] = new maplibregl.Marker({ element: markerEl(w, w === 'origin' ? 'مبدأ' : 'مقصد'), anchor: 'bottom' })
        .setLngLat([pick[w].lng, pick[w].lat]).addTo(map);
    });
    drawRoute();
    if (pick.origin && pick.destination) {
      var b = new maplibregl.LngLatBounds([pick.origin.lng, pick.origin.lat], [pick.origin.lng, pick.origin.lat]);
      b.extend([pick.destination.lng, pick.destination.lat]);
      map.fitBounds(b, { padding: 70, maxZoom: 15, duration: 600 });
    }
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
    pick[which] = { lat: +pt.lat, lng: +pt.lng };
    if (which === 'origin') pick.originLabel = name || ''; else pick.destinationLabel = name || '';
    if (!name) reverse(pt, which);
    armed = which === 'origin' && !pick.destination ? 'destination' : which;
    renderFields(); syncMarkers(); renderPlaces();
  }
  var routeTimer = 0, routeKey = '', durMarker = null;
  function drawRoute() {
    if (!map || !map.getSource || !map.getSource('route')) return;
    var src = map.getSource('route');
    if (!(pick.origin && pick.destination)) {
      src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} });
      if (durMarker) { durMarker.remove(); durMarker = null; }
      return;
    }
    var straight = [[pick.origin.lng, pick.origin.lat], [pick.destination.lng, pick.destination.lat]];
    src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: straight }, properties: {} });
    var key = straight.flat().map(function (n) { return n.toFixed(5); }).join(',');
    if (key === routeKey) return;
    routeKey = key;
    clearTimeout(routeTimer);
    routeTimer = setTimeout(function () {
      var url = 'https://router.project-osrm.org/route/v1/driving/' +
        pick.origin.lng + ',' + pick.origin.lat + ';' + pick.destination.lng + ',' + pick.destination.lat +
        '?overview=full&geometries=geojson';
      fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        var route = j && j.routes && j.routes[0];
        if (!route || !route.geometry || key !== routeKey) return;
        src.setData({ type: 'Feature', geometry: route.geometry, properties: {} });
        try { map.setPaintProperty('route', 'line-dasharray', null); } catch (e) {}
        if (route.duration > 0) {
          var coords = route.geometry.coordinates, mid = coords[Math.floor(coords.length / 2)];
          if (durMarker) durMarker.remove();
          var el = document.createElement('div');
          el.style.cssText = 'background:#2F6BFF;color:#fff;border-radius:999px;padding:3px 12px;font-weight:700;font-size:13px;box-shadow:0 3px 10px rgba(0,0,0,.25)';
          el.textContent = faNum(Math.round(route.duration / 60)) + ' دقیقه';
          durMarker = new maplibregl.Marker({ element: el }).setLngLat(mid).addTo(map);
        }
      }).catch(function () { /* dotted straight fallback stays */ });
    }, 500);
  }
  function initMap() {
    if (typeof maplibregl === 'undefined' || !window.ArzanTapsiStyle) { $('map').innerHTML = '<div class="mapfail">نقشه لود نشد؛ اینترنت را بررسی کن.</div>'; return; }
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
    map = new maplibregl.Map({ container: 'map', style: style, center: [51.389, 35.6892], zoom: 11.5,
      minZoom: 5, maxZoom: 18, attributionControl: false, dragRotate: false, pitchWithRotate: false });
    map.touchZoomRotate.disableRotation();
    map.on('click', function (e) { if (picking) flyCandidate({ lat: e.lngLat.lat, lng: e.lngLat.lng }); else setPoint(armed, { lat: e.lngLat.lat, lng: e.lngLat.lng }); });
    map.on('move', function () { if (picking && !pinDragging) updateCandidateFromCenter(); });
    map.on('moveend', function () { if (picking) scheduleReverse(); });
    map.on('load', function () {
      map.addSource('route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] }, properties: {} } });
      map.addLayer({ id: 'route', type: 'line', source: 'route',
        layout: { 'line-cap': 'round' }, paint: { 'line-color': '#2E5BFF', 'line-width': 4, 'line-dasharray': [0.1, 2] } });
      syncMarkers();
    });
    map.on('error', function () {});
  }

  /* Favorite places: manual stars + strict account import (allowlist in
   * the userscript, provenance re-validated here by core). Uncertain
   * provenance is refused, so no place arrives from someone else. */
  function places() {
    try {
      var raw = JSON.parse(localStorage.getItem('arzanro:places') || '[]');
      if (!Array.isArray(raw)) return [];
      raw = raw.map(function (p) {
        return p && p.manual == null && !p.sources
          ? Object.assign({}, p, { manual: true, starred: true }) : p;
      });
      return C.parseImportedPlaces(raw);
    } catch (e) { return []; }
  }
  function savePlaces(p) { localStorage.setItem('arzanro:places', JSON.stringify(p.slice(0, 30))); }
  function renderPlaces() {
    var row = $('places'); row.innerHTML = '';
    var manage = $('placesManage'); if (manage) manage.innerHTML = '';
    places().forEach(function (p, i) {
      var b = document.createElement('button'); b.className = 'chip';
      b.innerHTML = '<span class="star">★</span> ' + (p.sources || []).map(function (s) {
        return '<span class="srcdot ' + s + '"></span>';
      }).join('');
      b.appendChild(document.createTextNode(p.name));
      b.onclick = function () { setPoint(armed, p, p.name); if (map) map.flyTo({ center: [p.lng, p.lat], zoom: 14 }); };
      row.appendChild(b);
      if (manage) {
        var r = document.createElement('div'); r.className = 'placerow';
        var nm = document.createElement('span'); nm.className = 'nm';
        nm.innerHTML = '<span class="star">★</span> ' + (p.sources || []).map(function (s) {
          return '<span class="srcdot ' + s + '"></span>';
        }).join('');
        nm.appendChild(document.createTextNode(p.name));
        r.appendChild(nm);
        [['↑', -1, 'بالا'], ['↓', 1, 'پایین']].forEach(function (cfg) {
          var mb = document.createElement('button'); mb.type = 'button'; mb.textContent = cfg[0];
          mb.setAttribute('aria-label', cfg[2]);
          mb.onclick = function () { var a = places(), j = i + cfg[1];
            if (j < 0 || j >= a.length) return;
            var t = a[i]; a[i] = a[j]; a[j] = t; savePlaces(a); renderPlaces(); };
          r.appendChild(mb);
        });
        var del = document.createElement('button'); del.type = 'button'; del.className = 'del';
        del.textContent = 'حذف'; del.onclick = function () {
          if (confirm('«' + p.name + '» حذف شود؟')) { var a = places(); a.splice(i, 1); savePlaces(a); renderPlaces(); } };
        r.appendChild(del); manage.appendChild(r);
      }
    });
    $('placesWrap').style.display = places().length ? '' : 'none';
  }
  $('savePlaceBtn').onclick = function () {
    var pt = pick[armed] || pick.origin || pick.destination;
    if (!pt) { toast('اول یک نقطه روی نقشه انتخاب کن.'); return; }
    var name = prompt('اسم این مکان؟', label(armed) || '');
    if (!name || !name.trim()) return;
    var a = places(); a.push({ name: name.trim().slice(0, 40), lat: pt.lat, lng: pt.lng, manual: true, starred: true, sources: [] }); savePlaces(a); renderPlaces();
    toast('«' + name.trim() + '» ذخیره شد؛ از فهرست ستاره‌ها انتخابش کن.');
  };


  /* ---------- full-screen picker (Android parity) ---------- */
  var picking = null, candidate = null, candidateLabel = '', pinDragging = false, revTimer = 0;
  function flyCandidate(pt, label) {
    candidate = { lat: +pt.lat, lng: +pt.lng };
    candidateLabel = label || '';
    $('pickerAddr').textContent = label || 'در حال جستجو…';
    if (map) map.flyTo({ center: [candidate.lng, candidate.lat], zoom: Math.max(map.getZoom(), 15), duration: 600 });
    if (!label) scheduleReverse();
  }
  function updateCandidateFromCenter() {
    if (!map) return;
    var c = map.getCenter();
    candidate = { lat: c.lat, lng: c.lng };
    candidateLabel = '';
    $('pickerAddr').textContent = 'در حال جستجو…';
  }
  function scheduleReverse() {
    clearTimeout(revTimer);
    revTimer = setTimeout(function () {
      if (!candidate) return;
      var pt = candidate;
      fetch(C.nominatimReverseUrl(pt)).then(function (r) { return r.json(); }).then(function (j) {
        var name = C.parseNominatimReverse(j);
        if (name && candidate && C.distanceM(candidate, pt) < 30) {
          candidateLabel = name;
          $('pickerAddr').textContent = name;
        } else if (candidate && C.distanceM(candidate, pt) < 30) {
          $('pickerAddr').textContent = 'نقطه روی نقشه';
        }
      }).catch(function () { $('pickerAddr').textContent = 'نقطه روی نقشه'; });
    }, 600);
  }
  function renderPickerPlaces() {
    var row = $('pickerPlaces'); row.innerHTML = '';
    places().forEach(function (p) {
      var b = document.createElement('button'); b.className = 'chip'; b.type = 'button';
      b.innerHTML = '<span class="star">★</span> ' + (p.sources || []).map(function (s) {
        return '<span class="srcdot ' + s + '"></span>';
      }).join('');
      b.appendChild(document.createTextNode(p.name));
      b.onclick = function () { flyCandidate(p, p.name); };
      row.appendChild(b);
    });
  }
  function openPicker(which) {
    /* Picker/search/GPS/stars NEVER require login. */
    var t = $('toast'); if (t) t.classList.remove('show');
    picking = which; armed = which;
    document.body.classList.add('picking');
    $('pickerTitle').textContent = which === 'origin' ? 'کجا هستید؟' : 'مقصد کجاست؟';
    $('centerBubble').textContent = which === 'origin' ? 'اینجا هستید' : 'مقصد اینجاست';
    $('pickerConfirm').textContent = which === 'origin' ? 'تأیید مبدأ' : 'تأیید مقصد';
    $('pickerSearch').style.display = 'none';
    $('pickerGpsStatus').style.display = 'none';
    renderPickerPlaces();
    setTimeout(function () {
      if (map) map.resize();
      var existing = pick[which] || pick.origin || pick.destination;
      if (existing) flyCandidate(existing, label(which) || '');
      else if (map) { updateCandidateFromCenter(); scheduleReverse(); }
    }, 60);
  }
  function closePicker() {
    picking = null;
    document.body.classList.remove('picking');
    setTimeout(function () { if (map) { map.resize(); syncMarkers(); } }, 60);
  }
  function confirmPicker() {
    if (!picking || !candidate) return;
    var which = picking;
    setPoint(which, candidate, candidateLabel || 'نقطه روی نقشه');
    if (which === 'origin' && !pick.destination) openPicker('destination');
    else { closePicker(); toast('مبدأ و مقصد آماده‌اند؛ «مقایسه قیمت‌ها» را بزن.'); }
  }
  $('pickerConfirm').onclick = confirmPicker;
  $('pickerClose').onclick = closePicker;
  $('pickerAddrBtn').onclick = function () {
    var s = $('pickerSearch');
    s.style.display = s.style.display === 'block' ? 'none' : 'block';
    if (s.style.display === 'block') $('pickerSearchInput').focus();
  };
  var pickSearchTimer = 0;
  $('pickerSearchInput').addEventListener('input', function () {
    clearTimeout(pickSearchTimer);
    var q = this.value.trim();
    if (q.length < 2) { $('pickerResults').innerHTML = ''; return; }
    pickSearchTimer = setTimeout(function () {
      fetch(C.nominatimSearchUrl(q)).then(function (r) { return r.json(); }).then(function (j) {
        var box = $('pickerResults'); box.innerHTML = '';
        C.parseNominatimSearch(j).slice(0, 6).forEach(function (r) {
          var b = document.createElement('button'); b.className = 'result'; b.type = 'button';
          b.textContent = r.label;
          b.onclick = function () { box.innerHTML = ''; $('pickerSearchInput').value = '';
            $('pickerSearch').style.display = 'none'; flyCandidate(r.point, r.label); };
          box.appendChild(b);
        });
      }).catch(function () {});
    }, 450);
  });
  $('pickerGpsBtn').onclick = function () {
    var st = $('pickerGpsStatus');
    st.style.display = 'block'; st.className = ''; st.id = 'pickerGpsStatus';
    if (!navigator.geolocation) {
      st.className = 'warn';
      st.textContent = 'موقعیت‌یاب در دسترس نیست؛ پین را روی نقشه بگذار.';
      return;
    }
    st.textContent = 'در حال پیدا کردن موقعیت…';
    navigator.geolocation.getCurrentPosition(function (pos) {
      st.textContent = 'موقعیتت پیدا شد؛ پین روی موقعیت توست.';
      flyCandidate({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    }, function (err) {
      st.className = 'warn';
      st.textContent = err && err.code === 1
        ? 'اجازه موقعیت داده نشده؛ در Settings ← Privacy ← Location Services لوکیشن سافاری را روشن کن، یا پین را دستی بگذار.'
        : 'موقعیت پیدا نشد؛ لوکیشن گوشی روشن است؟ پین را روی نقشه بگذار.';
    }, { enableHighAccuracy: true, timeout: 15000 });
  };
  (function () {
    var pin = $('centerPin');
    pin.addEventListener('pointerdown', function (e) {
      pinDragging = true;
      try { pin.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    pin.addEventListener('pointermove', function (e) {
      if (!pinDragging || !map) return;
      var rect = map.getContainer().getBoundingClientRect();
      var ll = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
      candidate = { lat: ll.lat, lng: ll.lng };
      candidateLabel = '';
      $('pickerAddr').textContent = 'در حال جستجو…';
      pin.style.left = e.clientX + 'px';
      pin.style.top = e.clientY + 'px';
    });
    function endDrag() {
      if (!pinDragging) return;
      pinDragging = false;
      pin.style.left = '50%'; pin.style.top = '42%';
      if (candidate) flyCandidate(candidate);
    }
    pin.addEventListener('pointerup', endDrag);
    pin.addEventListener('pointercancel', endDrag);
  })();

  ['origin', 'destination'].forEach(function (w) {
    $(w + 'Field').onclick = function () { openPicker(w); };
  });
  $('swapBtn').onclick = function () {
    var o = pick.origin, d = pick.destination, ol = pick.originLabel, dl = pick.destinationLabel;
    pick.origin = d; pick.destination = o; pick.originLabel = dl; pick.destinationLabel = ol;
    renderFields(); syncMarkers();
  };
  $('gpsBtn').onclick = function () {
    if (!navigator.geolocation) { toast('موقعیت‌یاب در دسترس نیست.'); return; }
    toast('در حال پیدا کردن موقعیت…');
    navigator.geolocation.getCurrentPosition(function (pos) {
      var pt = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      setPoint('origin', pt); if (map) map.flyTo({ center: [pt.lng, pt.lat], zoom: 15 });
    }, function () { toast('موقعیت پیدا نشد؛ اجازه موقعیت را در سافاری بده یا پین را روی نقشه بگذار.'); },
    { enableHighAccuracy: true, timeout: 15000 });
  };
  var searchTimer = 0;
  $('search').addEventListener('input', function () {
    clearTimeout(searchTimer);
    var q = this.value.trim();
    if (q.length < 2) { $('results').innerHTML = ''; return; }
    searchTimer = setTimeout(function () {
      fetch(C.nominatimSearchUrl(q)).then(function (r) { return r.json(); }).then(function (j) {
        var box = $('results'); box.innerHTML = '';
        C.parseNominatimSearch(j).slice(0, 6).forEach(function (r) {
          var b = document.createElement('button'); b.className = 'result'; b.textContent = r.label;
          b.onclick = function () { setPoint(armed, r.point, r.label); box.innerHTML = ''; $('search').value = '';
            if (map) map.flyTo({ center: [r.point.lng, r.point.lat], zoom: 14 }); };
          box.appendChild(b);
        });
      }).catch(function () {});
    }, 450);
  });

  function returnUrl() { return location.href.split('#')[0].split('?')[0]; }
  $('compareBtn').onclick = function () {
    if (!pick.origin || !pick.destination) return;
    var last = +localStorage.getItem('arzanro:lastQuote') || 0;
    if (Date.now() - last < 20000) { toast('کمی صبر کن و دوباره بزن.'); return; }
    localStorage.setItem('arzanro:lastQuote', String(Date.now()));
    var payload = { v: 1, stage: 'snapp', nonce: Math.random().toString(36).slice(2) + Date.now().toString(36),
      route: [pick.origin, pick.destination], labels: [pick.originLabel, pick.destinationLabel],
      ret: returnUrl(), at: Date.now(), results: {} };
    try { sessionStorage.setItem('arzanro:nonce', payload.nonce); } catch (e) {}
    toast('اول اسنپ، بعد تپسی؛ قیمت هر دو برمی‌گردد همین‌جا.');
    location.href = 'https://app.snapp.taxi/#arzanro=' + b64e(payload);
  };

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
  function renderResults(r) {
    pick.origin = r.route[0]; pick.destination = r.route[r.route.length - 1];
    pick.originLabel = (r.labels && r.labels[0]) || ''; pick.destinationLabel = (r.labels && r.labels[1]) || '';
    renderFields(); syncMarkers();
    var mains = {}, html = '';
    ['snapp', 'tapsi'].forEach(function (id) {
      var s = r.results[id];
      mains[id] = s && s.status === 'ok' ? C.mainOption(s.options) : null;
    });
    var cmp = C.compareMain(mains.snapp, mains.tapsi);
    if (cmp.cheapest) {
      var cheapId = cmp.cheapest === 'a' ? 'snapp' : 'tapsi';
      $('verdict').textContent = (cheapId === 'snapp' ? 'اسنپ ' : 'تپسی ') + faNum(cmp.diffToman) + ' تومان ارزان‌تر است';
      $('verdict').style.display = '';
    } else $('verdict').style.display = 'none';
    ['snapp', 'tapsi'].forEach(function (id) {
      var s = r.results[id], fa = id === 'snapp' ? 'اسنپ' : 'تپسی';
      var isCheap = cmp.cheapest && ((cmp.cheapest === 'a') === (id === 'snapp'));
      html += '<section class="card' + (isCheap ? ' cheap' : '') + '"><div class="cardhead">' +
        '<span class="mono ' + id + '">' + fa + '</span>' +
        (isCheap ? '<span class="badge">ارزان‌ترین ✓</span>' : '') + '</div>';
      if (mains[id]) {
        html += '<div class="price">' + faNum(mains[id].priceToman) + ' <small>تومان</small></div>' +
          '<div class="muted">' + esc(mains[id].name) + (mains[id].etaMin ? ' · مدت سفر تقریبی ' + faNum(mains[id].etaMin) + ' دقیقه' : '') + '</div>';
        s.options.filter(function (o) { return o !== mains[id]; }).forEach(function (o) {
          html += '<div class="variant"><span>' + esc(o.name) + '</span><b>' + faNum(o.priceToman) + ' تومان</b></div>';
        });
        html += '<a class="go ' + (isCheap ? 'primary' : '') + '" href="' + goUrl(id, r.route) + '">با ' + fa + ' برو ‹</a>';
      } else {
        html += '<div class="muted">' + statusFa(s && s.status) + '</div>' +
          '<a class="go" href="' + (id === 'snapp' ? 'https://app.snapp.taxi/' : 'https://app.tapsi.cab/') + '">ورود به ' + fa + '</a>';
      }
      html += '</section>';
    });
    $('cards').innerHTML = html;
    $('cards').scrollIntoView({ behavior: 'smooth' });
  }

  var importBtn = $('importPlacesBtn');
  if (importBtn) importBtn.onclick = function () {
    var last = +localStorage.getItem('arzanro:lastImport') || 0;
    if (Date.now() - last < 30000) { toast('کمی صبر کن و دوباره بزن.'); return; }
    localStorage.setItem('arzanro:lastImport', String(Date.now()));
    var payload = { v: 1, kind: 'import', stage: 'snapp',
      nonce: Math.random().toString(36).slice(2) + Date.now().toString(36),
      ret: returnUrl(), at: Date.now(), results: {} };
    try { sessionStorage.setItem('arzanro:importNonce', payload.nonce); } catch (e) {}
    toast('اول اسنپ، بعد تپسی؛ مکان‌های منتخبت برمی‌گردد همین‌جا.');
    location.href = 'https://app.snapp.taxi/#arzanro-import=' + b64e(payload);
  };
  function handlePlacesHash() {
    var m = /#arzanro-places=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
    if (!m) return false;
    var r = b64d(m[1]);
    history.replaceState(null, '', location.pathname + location.search);
    if (!validPlacesResult(r)) { toast('نتیجه آوردن مکان معتبر نبود؛ دوباره بزن.'); return true; }
    var msgs = [];
    ['snapp', 'tapsi'].forEach(function (id) {
      var s = r.results[id], fa = id === 'snapp' ? 'اسنپ' : 'تپسی';
      if (!s) return;
      if (s.status === 'ok' && s.places.length) {
        savePlaces(C.mergeImportedPlaces(places(), s.places, id));
        try { localStorage.setItem('arzanro:loggedIn:' + id, '1'); } catch (e) {}
        msgs.push(faNum(s.places.length) + ' مکان از ' + fa + ' آمد');
      } else if (s.status === 'auth') {
        msgs.push('در ' + fa + ' وارد نشده‌ای؛ مکان‌هایش نیامد');
      } else {
        msgs.push('مکان قطعیِ حساب فعال ' + fa + ' پیدا نشد؛ برای امنیت چیزی وارد نشد');
      }
    });
    renderPlaces();
    toast(msgs.join(' · ') || 'مکانی نیامد.');
    var wrap = $('placesWrap');
    if (wrap && places().length) wrap.scrollIntoView({ behavior: 'smooth' });
    return true;
  }
  function handleHash() {
    if (handlePlacesHash()) return;
    var m = /#arzanro-result=([A-Za-z0-9\-_]+)/.exec(location.hash || '');
    if (!m) return;
    var r = b64d(m[1]);
    history.replaceState(null, '', location.pathname + location.search);
    if (validResult(r)) renderResults(r);
    else toast('نتیجه قیمت معتبر نبود؛ دوباره مقایسه کن.');
  }

  if (sample) {
    $('sampleTag').style.display = '';
    setTimeout(function () {
      renderResults({ v: 1, at: Date.now(), route: [{ lat: 35.701, lng: 51.391 }, { lat: 35.804, lng: 51.421 }],
        labels: ['میدان انقلاب', 'تجریش'], results: {
          snapp: { status: 'ok', options: [{ name: 'اسنپ اکو', priceToman: 84500, etaMin: 23, standard: true }, { name: 'اسنپ پلاس', priceToman: 112000 }] },
          tapsi: { status: 'ok', options: [{ name: 'عادی', priceToman: 76800, etaMin: 25, standard: true }, { name: 'عجله ندارم', priceToman: 69500 }] } } });
    }, 600);
  }

  /* local login state: cross-origin sessions cannot be read, so the user
   * marks «وارد شدم» after returning from the official page. Never claimed
   * as a verified session. */
  (function () {
    var services = { snapp: ['اسنپ', 'https://app.snapp.taxi/'], tapsi: ['تپسی', 'https://app.tapsi.cab/'] };
    function isIn(id) { try { return localStorage.getItem('arzanro:loggedIn:' + id) === '1'; } catch (e) { return false; } }
    function renderLogin() {
      Object.keys(services).forEach(function (id) {
        var col = $('loginCol-' + id); if (!col) return;
        if (isIn(id)) {
          col.innerHTML = '<div class="loginstatus">' + services[id][0] + ': وارد شده‌ای ✓' +
            '<a href="' + services[id][1] + '" data-login="' + id + '">ورود دوباره</a></div>';
        }
      });
      document.querySelectorAll('[data-login]').forEach(function (a) {
        a.onclick = function () { try { sessionStorage.setItem('arzanro:loginPending', a.getAttribute('data-login')); } catch (e) {} };
      });
      document.querySelectorAll('[data-done]').forEach(function (b) {
        b.onclick = function () {
          var id = b.getAttribute('data-done');
          try { localStorage.setItem('arzanro:loggedIn:' + id, '1'); sessionStorage.removeItem('arzanro:loginPending'); } catch (e) {}
          renderLogin(); toast(services[id][0] + ': وارد شده‌ای ✓');
        };
      });
    }
    function checkPending() {
      var id = null;
      try { id = sessionStorage.getItem('arzanro:loginPending'); } catch (e) {}
      if (!id || isIn(id)) return;
      var b = document.querySelector('[data-done="' + id + '"]');
      if (b) b.classList.add('hot'); /* no toast: picker must never look login-gated */
    }
    window.addEventListener('pageshow', checkPending);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) checkPending(); });
    renderLogin(); checkPending();
  })();

  /* setup box: remember done locally */
  (function () {
    var box = $('setupBox'), show = $('showSetup'), done = $('setupDoneBtn');
    if (!box) return;
    function apply() {
      var isDone = false;
      try { isDone = localStorage.getItem('arzanro:setupDone') === '1'; } catch (e) {}
      box.style.display = isDone ? 'none' : '';
      if (show) show.style.display = isDone ? 'block' : 'none';
    }
    if (done) done.addEventListener('click', function () {
      try { localStorage.setItem('arzanro:setupDone', '1'); } catch (e) {}
      apply(); toast('راه‌اندازی پنهان شد؛ از این به بعد فقط با همین لینک.');
    });
    if (show) show.addEventListener('click', function () {
      try { localStorage.removeItem('arzanro:setupDone'); } catch (e) {}
      apply();
    });
    apply();
  })();
  initMap(); renderFields(); renderPlaces(); handleHash();
  if ('serviceWorker' in navigator && /^https:$/.test(location.protocol)) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) return;
      try {
        if (sessionStorage.getItem('arzanro:swReloaded') === '8') return;
        sessionStorage.setItem('arzanro:swReloaded', '8');
      } catch (e) {}
      location.reload();
    });
    navigator.serviceWorker.register('sw.js?v=8', { updateViaCache: 'none' })
      .then(function (reg) { return reg.update(); })
      .catch(function () {});
  }
})();
