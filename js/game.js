/* Where Were We? — main game orchestration.
 * Depends on window.GameScoring (js/scoring.js), window.PhotoMask (js/mask.js)
 * and Leaflet (CDN). Loads data/rounds.json via fetch. */
(function () {
  'use strict';

  var Scoring = window.GameScoring;
  var Mask = window.PhotoMask;

  var els = {};

  var state = {
    meta: { title: 'Where Were We?', subtitle: '', greeting: '', scoreScaleKm: 2000 },
    allRounds: [],
    rounds: [],        // valid rounds (numeric lat/lng)
    skipped: 0,        // rounds skipped because lat/lng missing
    order: [],         // indices into state.rounds, in play order
    pos: 0,            // position within order
    photoIndex: 0,
    maskPct: 10,
    images: [],        // [{ path, img }] for the current round
    guessed: false,
    guess: null,       // { lat, lng }
    results: [],       // [{ round, guess, distanceKm, score, maskPct }]
    runningScore: 0,
    map: null,
    guessMarker: null,
    actualMarker: null,
    line: null,
    summaryMap: null,
    summaryGroups: []
  };

  /* ---------------- helpers ---------------- */

  function fmt(n) {
    return Math.round(n).toLocaleString('en-US');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function currentRound() {
    return state.rounds[state.order[state.pos]];
  }

  function photoSeed(photo) {
    var r = currentRound();
    return (r && r.id != null ? r.id : state.pos) + ':' + photo.path;
  }

  function loadOne(path) {
    return new Promise(function (resolve) {
      if (!path) { resolve(null); return; }
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = path;
    });
  }

  function loadImages(round) {
    var photos = (round.photos && round.photos.length) ? round.photos.slice() : [];
    return Promise.all(photos.map(function (p) {
      return loadOne(p).then(function (img) { return { path: p, img: img }; });
    })).then(function (items) {
      var ok = items.filter(function (it) { return !!it.img; });
      els.photoStage.classList.toggle('photo-missing', photos.length > 0 && ok.length === 0);
      return ok;
    });
  }

  function showScreen(name) {
    els.screenStart.classList.toggle('active', name === 'start');
    els.screenRound.classList.toggle('active', name === 'round');
    els.screenResults.classList.toggle('active', name === 'results');
    window.scrollTo(0, 0);
    if (name === 'round' && state.map) {
      setTimeout(function () { state.map.invalidateSize(); }, 60);
    }
    if (name === 'results' && state.summaryMap) {
      setTimeout(function () { state.summaryMap.invalidateSize(); }, 80);
    }
  }

  /* ---------------- data loading ---------------- */

  function loadData() {
    fetch('data/rounds.json')
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(applyData)
      .catch(function (err) {
        els.loadError.textContent =
          'Could not load data/rounds.json (' + err.message + '). ' +
          'Serve the site over HTTP (GitHub Pages or a local server), not file://.';
        els.loadError.classList.remove('hidden');
        els.btnStart.disabled = true;
      });
  }

  function applyData(data) {
    data = data || {};
    var meta = data.meta || {};
    state.meta = {
      title: meta.title || 'Where Were We?',
      subtitle: meta.subtitle || '',
      greeting: meta.greeting || '',
      scoreScaleKm: (typeof meta.scoreScaleKm === 'number' && isFinite(meta.scoreScaleKm) && meta.scoreScaleKm > 0)
        ? meta.scoreScaleKm
        : 2000
    };

    state.allRounds = Array.isArray(data.rounds) ? data.rounds : [];
    state.rounds = state.allRounds.filter(function (r) {
      return !!r &&
        typeof r.lat === 'number' && isFinite(r.lat) &&
        typeof r.lng === 'number' && isFinite(r.lng);
    });
    state.skipped = state.allRounds.length - state.rounds.length;
    if (state.skipped > 0) {
      console.warn('Where Were We?: skipped ' + state.skipped + ' round(s) with missing lat/lng.');
    }

    document.title = state.meta.title;
    els.gameTitle.textContent = state.meta.title;
    els.gameSubtitle.textContent = state.meta.subtitle;
    els.gameSubtitle.classList.toggle('hidden', !state.meta.subtitle);
    if (els.gameGreeting) {
      els.gameGreeting.textContent = state.meta.greeting;
      els.gameGreeting.classList.toggle('hidden', !state.meta.greeting);
    }

    var n = state.rounds.length;
    if (els.chipRounds) els.chipRounds.textContent = n + (n === 1 ? ' Round' : ' Rounds');
    if (els.chipMax) els.chipMax.textContent = 'Max ' + fmt(n * 5000) + ' pts';

    if (els.skipNotice && state.skipped > 0) {
      els.skipNotice.textContent = 'ℹ️ ' + state.skipped + ' round' + (state.skipped > 1 ? 's were' : ' was') +
        ' skipped (missing map coordinates).';
      els.skipNotice.classList.remove('hidden');
    }

    if (n === 0) {
      els.loadError.textContent = 'No playable rounds found in data/rounds.json — every round needs numeric lat/lng.';
      els.loadError.classList.remove('hidden');
      els.btnStart.disabled = true;
    }
  }

  /* ---------------- game flow ---------------- */

  function startGame() {
    var n = state.rounds.length;
    if (!n) return;
    state.order = [];
    for (var i = 0; i < n; i++) state.order.push(i);
    if (els.shuffleCheckbox.checked) {
      // Fisher–Yates
      for (var j = n - 1; j > 0; j--) {
        var k = Math.floor(Math.random() * (j + 1));
        var tmp = state.order[j];
        state.order[j] = state.order[k];
        state.order[k] = tmp;
      }
    }
    state.results = [];
    state.runningScore = 0;
    state.pos = 0;
    showScreen('round');
    initMap();
    loadRound(0);
  }

  function loadRound(pos) {
    state.pos = pos;
    var round = currentRound();
    var total = state.order.length;

    state.maskPct = pos === 0
      ? 0
      : ((els.shuffleToggle && els.shuffleToggle.checked) || state.skipped > 0 || typeof round.maskPercent !== 'number' || !isFinite(round.maskPercent))
        ? Scoring.getDefaultMaskPercent(pos, total)
        : round.maskPercent;
    state.photoIndex = 0;
    state.guessed = false;
    state.guess = null;

    // HUD
    els.hudRound.textContent = 'Round ' + (pos + 1) + ' / ' + total;
    els.hudMask.textContent = state.maskPct <= 0
      ? 'No Mask'
      : Math.round(state.maskPct) + '% Hidden';
    els.hudProgressFill.style.width = (total > 1 ? (pos / total) * 100 : 0) + '%';
    els.hudScore.textContent = fmt(state.runningScore) + ' pts';

    // Reset map & controls
    clearMapLayers();
    if (state.map) state.map.setView([25, 10], 2);
    els.btnSubmit.disabled = true;
    els.mapInstruction.textContent = 'Click the map to place your pin';
    els.resultOverlay.classList.add('hidden');
    els.lightbox.classList.add('hidden');
    setMapExpanded(false);

    loadImages(round).then(function (images) {
      state.images = images;
      renderPhoto();
      renderThumbs();
    });
  }

  function nextRound() {
    els.resultOverlay.classList.add('hidden');
    els.btnNextRound.blur();
    if (state.pos + 1 >= state.order.length) {
      showResults();
    } else {
      loadRound(state.pos + 1);
    }
  }

  /* ---------------- map (round) ---------------- */

  function tileLayer() {
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
    });
  }

  function initMap() {
    if (state.map) return;
    if (typeof L === 'undefined') {
      els.mapInstruction.textContent = '⚠️ Map library (Leaflet CDN) failed to load — check your connection.';
      return;
    }
    state.map = L.map('map', { worldCopyJump: true }).setView([25, 10], 2);
    tileLayer().addTo(state.map);
    state.map.on('click', onMapClick);
  }

  function onMapClick(e) {
    if (state.guessed || !state.map) return;
    state.guess = { lat: e.latlng.lat, lng: e.latlng.lng };
    if (state.guessMarker) state.map.removeLayer(state.guessMarker);
    state.guessMarker = L.circleMarker(e.latlng, {
      radius: 9,
      color: '#ffffff',
      weight: 2.5,
      fillColor: '#3d6fb4',
      fillOpacity: 0.95
    }).addTo(state.map).bindPopup('Your guess');
    state.guessMarker.openPopup();
    els.btnSubmit.disabled = false;
    els.mapInstruction.textContent = 'Pin placed! Submit your guess when ready.';
  }

  function clearMapLayers() {
    if (!state.map) return;
    [state.guessMarker, state.actualMarker, state.line].forEach(function (layer) {
      if (layer) state.map.removeLayer(layer);
    });
    state.guessMarker = null;
    state.actualMarker = null;
    state.line = null;
  }

  function setMapExpanded(on) {
    els.mapPanel.classList.toggle('expanded', on);
    document.body.classList.toggle('no-scroll', on);
    setTimeout(function () { if (state.map) state.map.invalidateSize(); }, 60);
  }

  /* ---------------- photo panel ---------------- */

  function renderPhoto() {
    var canvas = els.photoCanvas;
    var photo = state.images[state.photoIndex];
    if (!photo) {
      var ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    } else {
      Mask.drawMaskedPhoto(canvas, photo.img, state.guessed ? 0 : state.maskPct, photoSeed(photo));
    }
    var total = state.images.length;
    var multi = total > 1;
    if (multi) {
      els.photoCount.textContent = 'Photo ' + (state.photoIndex + 1) + ' of ' + total;
      els.photoCount.classList.remove('hidden');
    } else {
      els.photoCount.classList.add('hidden');
    }
    els.btnPrevPhoto.disabled = !multi || state.photoIndex <= 0;
    els.btnNextPhoto.disabled = !multi || state.photoIndex >= total - 1;
  }

  function renderThumbs() {
    var strip = els.thumbStrip;
    strip.innerHTML = '';
    var multi = state.images.length > 1;
    strip.classList.toggle('hidden', !multi);
    state.images.forEach(function (photo, i) {
      var c = document.createElement('canvas');
      c.className = 'thumb' + (i === state.photoIndex ? ' active' : '');
      c.setAttribute('aria-label', 'Photo ' + (i + 1));
      strip.appendChild(c);
      Mask.drawMaskedPhoto(c, photo.img, state.guessed ? 0 : state.maskPct, photoSeed(photo));
      c.addEventListener('click', function () {
        if (state.photoIndex === i) return;
        state.photoIndex = i;
        renderPhoto();
        renderThumbs();
      });
    });
  }

  function stepPhoto(dir) {
    var n = state.images.length;
    if (n <= 1) return;
    state.photoIndex = (state.photoIndex + dir + n) % n;
    renderPhoto();
    renderThumbs();
  }

  /* ---------------- lightbox ---------------- */

  function renderLightbox() {
    var photo = state.images[state.photoIndex];
    if (!photo) return;
    var canvas = els.lightboxCanvas;
    var nw = photo.img.naturalWidth || photo.img.width || 800;
    var nh = photo.img.naturalHeight || photo.img.height || 600;
    var availW = Math.min(window.innerWidth * 0.92, 1200);
    var availH = window.innerHeight * 0.80;
    var scale = Math.min(availW / nw, availH / nh);
    canvas.style.width = Math.max(1, Math.round(nw * scale)) + 'px';
    canvas.style.height = Math.max(1, Math.round(nh * scale)) + 'px';
    // Still masked while guessing, fully revealed after the guess.
    Mask.drawMaskedPhoto(canvas, photo.img, state.guessed ? 0 : state.maskPct, photoSeed(photo));
  }

  function openLightbox() {
    if (!state.images.length) return;
    renderLightbox();
    els.lightbox.classList.remove('hidden');
  }

  function closeLightbox() {
    els.lightbox.classList.add('hidden');
  }

  /* ---------------- guessing & result ---------------- */

  function submitGuess() {
    if (!state.guess || state.guessed) return;
    state.guessed = true;
    var round = currentRound();

    var distanceKm = Scoring.haversineDistanceKm(
      state.guess.lat, state.guess.lng, round.lat, round.lng);
    var score = Scoring.calculateScore(distanceKm, state.meta.scoreScaleKm);
    state.runningScore += score;
    state.results.push({
      round: round,
      guess: state.guess,
      distanceKm: distanceKm,
      score: score,
      maskPct: state.maskPct
    });

    // Smoothly reveal the full photo(s).
    var photo = state.images[state.photoIndex];
    if (photo) Mask.revealPhoto(els.photoCanvas, photo.img, 900);
    renderThumbs(); // thumbnails become unmasked now
    if (!els.lightbox.classList.contains('hidden')) renderLightbox();

    // Map: actual pin + dashed line + fit bounds.
    if (state.map) {
      var actualLL = L.latLng(round.lat, round.lng);
      var guessLL = L.latLng(state.guess.lat, state.guess.lng);
      if (state.actualMarker) state.map.removeLayer(state.actualMarker);
      state.actualMarker = L.circleMarker(actualLL, {
        radius: 9,
        color: '#ffffff',
        weight: 2.5,
        fillColor: '#3e8e5f',
        fillOpacity: 0.95
      }).addTo(state.map).bindPopup('<strong>' + escapeHtml(round.title || 'Actual location') + '</strong>');
      if (state.line) state.map.removeLayer(state.line);
      state.line = L.polyline([guessLL, actualLL], {
        color: '#22303f',
        weight: 3,
        dashArray: '8 8',
        opacity: 0.85
      }).addTo(state.map);
      state.map.fitBounds(L.latLngBounds([guessLL, actualLL]).pad(0.4), { maxZoom: 6 });
    }

    // HUD
    els.hudScore.textContent = fmt(state.runningScore) + ' pts';
    els.hudProgressFill.style.width = (((state.pos + 1) / state.order.length) * 100) + '%';

    // Result card
    els.resultRoundNum.textContent = String(state.pos + 1);
    els.resultTitle.textContent = round.title || ('Round ' + (state.pos + 1));
    els.resultDate.textContent = round.date || '';
    els.resultDate.classList.toggle('hidden', !round.date);
    els.resultScore.textContent = '+' + fmt(score) + ' pts';
    els.resultDistance.textContent = Scoring.formatDistance(distanceKm) + ' away';
    els.resultNote.textContent = round.note || '';
    els.resultNote.classList.toggle('hidden', !round.note);
    els.btnNextRound.textContent = (state.pos + 1 >= state.order.length)
      ? 'See Final Results →'
      : 'Next Round →';
    els.resultOverlay.classList.remove('hidden');
    els.btnSubmit.disabled = true;
    els.mapInstruction.textContent = 'Round complete — the photo is revealed!';
  }

  /* ---------------- results screen ---------------- */

  function showResults() {
    showScreen('results');
    var total = state.runningScore;
    var max = state.order.length * 5000;
    els.finalScore.textContent = fmt(total);
    els.finalMax.textContent = fmt(max);
    var rating = Scoring.getScoreRating(total, max);
    els.ratingBadge.textContent = rating.label;
    els.ratingMessage.textContent = rating.message;

    buildSummaryMap();
    buildRoundCards();
    launchConfetti(els.confettiCanvas);
  }

  function buildSummaryMap() {
    if (typeof L === 'undefined') return;
    if (!state.summaryMap) {
      state.summaryMap = L.map('summary-map', { worldCopyJump: true }).setView([25, 10], 2);
      tileLayer().addTo(state.summaryMap);
    }
    state.summaryGroups.forEach(function (g) { state.summaryMap.removeLayer(g); });
    state.summaryGroups = [];
    var all = [];
    state.results.forEach(function (r) {
      var g = L.layerGroup();
      var actualLL = L.latLng(r.round.lat, r.round.lng);
      var guessLL = L.latLng(r.guess.lat, r.guess.lng);
      L.circleMarker(actualLL, {
        radius: 8, color: '#ffffff', weight: 2, fillColor: '#c4633c', fillOpacity: 0.95
      }).addTo(g).bindPopup(
        '<strong>' + escapeHtml(r.round.title || 'Round') + '</strong><br>' +
        escapeHtml(r.round.date || '') + '<br>Score: ' + fmt(r.score) + ' pts'
      );
      L.circleMarker(guessLL, {
        radius: 6, color: '#ffffff', weight: 2, fillColor: '#3d6fb4', fillOpacity: 0.9
      }).addTo(g).bindPopup('Your guess — ' + Scoring.formatDistance(r.distanceKm) + ' away');
      L.polyline([guessLL, actualLL], {
        color: '#22303f', weight: 2, dashArray: '6 6', opacity: 0.7
      }).addTo(g);
      g.addTo(state.summaryMap);
      state.summaryGroups.push(g);
      all.push(actualLL, guessLL);
    });
    if (all.length) {
      state.summaryMap.fitBounds(L.latLngBounds(all).pad(0.15));
    }
    setTimeout(function () {
      if (state.summaryMap) state.summaryMap.invalidateSize();
    }, 80);
  }

  function buildRoundCards() {
    var wrap = els.roundCards;
    wrap.innerHTML = '';
    state.results.forEach(function (r, i) {
      var card = document.createElement('div');
      card.className = 'round-card card';
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.title = 'Show this round on the map';

      var thumb = document.createElement('canvas');
      thumb.className = 'round-thumb';
      card.appendChild(thumb);

      var body = document.createElement('div');
      body.className = 'round-card-body';
      var metaLine = [r.round.date, r.round.note].filter(Boolean).join(' · ');
      body.innerHTML =
        '<h3>' + escapeHtml(r.round.title || ('Round ' + (i + 1))) + '</h3>' +
        (metaLine ? '<p class="round-meta">' + escapeHtml(metaLine) + '</p>' : '') +
        '<p class="round-stats">' + escapeHtml(Scoring.formatDistance(r.distanceKm)) +
        ' away · <strong>+' + fmt(r.score) + ' pts</strong></p>';
      card.appendChild(body);

      function focusOnMap() {
        if (!state.summaryMap || typeof L === 'undefined') return;
        var b = L.latLngBounds([
          L.latLng(r.guess.lat, r.guess.lng),
          L.latLng(r.round.lat, r.round.lng)
        ]).pad(0.4);
        state.summaryMap.fitBounds(b, { maxZoom: 8 });
      }
      card.addEventListener('click', focusOnMap);
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focusOnMap(); }
      });

      wrap.appendChild(card);

      // Unmasked thumbnail (first photo of the round).
      var firstPhoto = (r.round.photos && r.round.photos[0]) || null;
      loadOne(firstPhoto).then(function (img) {
        if (img) Mask.drawMaskedPhoto(thumb, img, 0, (r.round.id != null ? r.round.id : i) + ':' + firstPhoto);
      });
    });
  }

  /* ---------------- confetti (pure canvas) ---------------- */

  function launchConfetti(canvas) {
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var W = window.innerWidth;
    var H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';

    var colors = ['#c4633c', '#e39a2d', '#3e8e5f', '#3d6fb4', '#22303f', '#f2e3c6'];
    var parts = [];
    for (var i = 0; i < 170; i++) {
      parts.push({
        x: Math.random() * canvas.width,
        y: -20 * dpr - Math.random() * canvas.height * 0.35,
        w: (6 + Math.random() * 6) * dpr,
        h: (8 + Math.random() * 8) * dpr,
        vx: (Math.random() - 0.5) * 2.4 * dpr,
        vy: (2 + Math.random() * 3.2) * dpr,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.25,
        color: colors[i % colors.length],
        circle: Math.random() < 0.3
      });
    }

    var start = null;
    var DURATION = 3800;
    function frame(ts) {
      if (start === null) start = ts;
      var t = ts - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.06 * dpr;
        p.vx *= 0.995;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.circle) {
          ctx.beginPath();
          ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        }
        ctx.restore();
      }
      if (t < DURATION) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    requestAnimationFrame(frame);
  }

  /* ---------------- events ---------------- */

  function wireEvents() {
    els.btnStart.addEventListener('click', startGame);
    els.btnSubmit.addEventListener('click', submitGuess);
    els.btnNextRound.addEventListener('click', nextRound);
    els.btnPrevPhoto.addEventListener('click', function () { stepPhoto(-1); });
    els.btnNextPhoto.addEventListener('click', function () { stepPhoto(1); });

    els.photoCanvas.addEventListener('click', openLightbox);
    els.btnCloseLightbox.addEventListener('click', closeLightbox);
    els.lightbox.addEventListener('click', function (e) {
      if (e.target === els.lightbox) closeLightbox();
    });

    els.btnExpandMap.addEventListener('click', function () { setMapExpanded(true); });
    els.btnCloseMap.addEventListener('click', function () { setMapExpanded(false); });

    els.btnPlayAgain.addEventListener('click', function () {
      state.results = [];
      state.runningScore = 0;
      state.pos = 0;
      showScreen('start');
    });

    document.addEventListener('keydown', function (e) {
      if (e.repeat) return;

      // Lightbox open: Esc closes, arrows browse photos.
      if (!els.lightbox.classList.contains('hidden')) {
        if (e.key === 'Escape') closeLightbox();
        else if (e.key === 'ArrowLeft' && state.images.length > 1) { e.preventDefault(); stepPhoto(-1); renderLightbox(); }
        else if (e.key === 'ArrowRight' && state.images.length > 1) { e.preventDefault(); stepPhoto(1); renderLightbox(); }
        return;
      }

      if (els.screenRound.classList.contains('active')) {
        if (!els.resultOverlay.classList.contains('hidden')) {
          // Result shown: Enter/Space advances.
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            nextRound();
          }
          return;
        }
        if (els.mapPanel.classList.contains('expanded') && e.key === 'Escape') {
          setMapExpanded(false);
          return;
        }
        if (e.key === 'ArrowLeft' && state.images.length > 1) { e.preventDefault(); stepPhoto(-1); }
        else if (e.key === 'ArrowRight' && state.images.length > 1) { e.preventDefault(); stepPhoto(1); }
      } else if (els.screenStart.classList.contains('active')) {
        if (e.key === 'Enter' && !els.btnStart.disabled &&
            !(e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON'))) {
          e.preventDefault();
          startGame();
        }
      }
    });
  }

  /* ---------------- init ---------------- */

  function cacheEls() {
    var ids = {
      screenStart: 'screen-start',
      screenRound: 'screen-round',
      screenResults: 'screen-results',
      gameTitle: 'game-title',
      gameSubtitle: 'game-subtitle',
      gameGreeting: 'game-greeting',
      chipRounds: 'chip-rounds',
      chipMax: 'chip-max',
      skipNotice: 'skip-notice',
      loadError: 'load-error',
      shuffleCheckbox: 'shuffle-checkbox',
      btnStart: 'btn-start',
      hudRound: 'hud-round',
      hudMask: 'hud-mask',
      hudProgressFill: 'hud-progress-fill',
      hudScore: 'hud-score',
      photoStage: 'photo-stage',
      photoCanvas: 'photo-canvas',
      photoCount: 'photo-count',
      btnPrevPhoto: 'btn-prev-photo',
      btnNextPhoto: 'btn-next-photo',
      thumbStrip: 'thumb-strip',
      mapPanel: 'map-panel',
      mapInstruction: 'map-instruction',
      btnExpandMap: 'btn-expand-map',
      btnCloseMap: 'btn-close-map',
      btnSubmit: 'btn-submit',
      resultOverlay: 'result-overlay',
      resultRoundNum: 'result-round-num',
      resultTitle: 'result-title',
      resultDate: 'result-date',
      resultScore: 'result-score',
      resultDistance: 'result-distance',
      resultNote: 'result-note',
      btnNextRound: 'btn-next-round',
      lightbox: 'lightbox',
      lightboxCanvas: 'lightbox-canvas',
      btnCloseLightbox: 'btn-close-lightbox',
      finalScore: 'final-score',
      finalMax: 'final-max',
      ratingBadge: 'rating-badge',
      ratingMessage: 'rating-message',
      confettiCanvas: 'confetti-canvas',
      roundCards: 'round-cards',
      btnPlayAgain: 'btn-play-again'
    };
    Object.keys(ids).forEach(function (key) {
      els[key] = document.getElementById(ids[key]);
    });
  }

  function init() {
    cacheEls();
    wireEvents();
    loadData();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
