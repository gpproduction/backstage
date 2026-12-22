/* Front of House (sound desk): Open Sound Meter levels, Spotify now-playing + controls, order of service. */
(() => {
  const $ = (id) => document.getElementById(id);
  let osm = null; // Level meter data from the chosen source (Open Sound Meter or Room Analyzer)
  let analyzer = null; // Room Analyzer state (spectrum)
  let rtaView = null;
  let sgView = null;
  let pp = null; // ProPresenter state
  let wsConnected = false;
  let sp = null;
  let signedIn = false;
  let bootId = null;
  let tz;
  let state = null; // latest dashboard state (plan times, settings)
  let clockOffset = 0; // server time ≈ Date.now() + clockOffset

  // ---- helpers ---------------------------------------------------------------------
  const fmt1 = (v) => (v == null ? '—' : v.toFixed(1)); // an empty reading is a quiet dash, styled .none
  const mmss = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const level = (v, o) => (v == null ? '' : v >= o.alarm ? 'alarm' : v >= o.warn ? 'warn' : '');
  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { signedIn = false; renderSpotify(); throw new Error('Sign in to control Spotify'); }
    if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
    return data;
  }
  async function get(url) {
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
    return data;
  }

  // ---- clock -------------------------------------------------------------------------
  setInterval(() => {
    let t;
    try { t = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: tz }); } catch { t = new Date().toLocaleTimeString(); }
    $('clock').textContent = t;
    tickCountdown();
    tickProgress();
    tickAlarm();
    if (state) renderNow();
  }, 1000);

  // ---- service starting alarm (same bar and settings as Backstage) -------------------
  // Admin → Backstage TV → Service starting alarm. ?alarm=preview shows it any time.
  const alarmPreview = new URLSearchParams(location.search).get('alarm') === 'preview';
  const previewStart = Date.now() + 2 * 60_000;
  function tickAlarm() {
    const bar = $('start-alarm');
    const cfg = state?.display?.startAlarm || {};
    const lead = (Number(cfg.minutes) || 2) * 60_000;
    const now = Date.now() + clockOffset;
    let next = (state?.plan?.times || []).filter((t) => t.type === 'service')
      .find((t) => Date.parse(t.startsAt) > now && Date.parse(t.startsAt) - now <= lead);
    if (alarmPreview && !next) next = { startsAt: new Date(previewStart > now ? previewStart : now + lead).toISOString(), type: 'service', name: 'Preview' };
    const show = Boolean(next && ((cfg.enabled !== false && cfg.foh !== false) || alarmPreview));
    bar.classList.toggle('hidden', !show);
    if (!show) return;
    const left = Math.max(0, Math.ceil((Date.parse(next.startsAt) - now) / 1000));
    const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
    set('alarm-title', cfg.title ?? 'Service starts in');
    set('alarm-time', `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
    set('alarm-msg', [next.name === 'Preview' ? 'Preview' : `${next.name || fmtTime(next.startsAt)} service`, cfg.message ?? 'Worship team to the stage'].filter(Boolean).join('. '));
  }

  // ---- countdown to the next service time (same as Backstage) ---------------------------
  const fmtTime = (iso) => { try { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch { return new Date(iso).toLocaleTimeString(); } };
  const fmtDuration = (sec) => {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  };
  const div = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; };
  // During a recorded service: the Planning Center section (header) the live item is in, and how
  // long that section has run so far (counting up), against its planned length.
  function liveSection(s, now) {
    const live = s?.live;
    const items = s?.plan?.items || [];
    if (!live?.recording || live.test || !live.currentItemId || !live.startsAt || now < Date.parse(live.startsAt)) return null;
    const idx = items.findIndex((i) => i.id === live.currentItemId);
    if (idx < 0) return null;
    let h = idx;
    while (h >= 0 && items[h].type !== 'header') h -= 1;
    const members = [];
    for (let j = h + 1; j < items.length && items[j].type !== 'header'; j += 1) members.push(items[j]);
    const running = (id) => (id === live.currentItemId ? Math.max(0, (now - live.currentStartedAt) / 1000) : 0);
    const secs = members.reduce((a, i) => a + (live.actuals?.[i.id] || 0) + running(i.id), 0);
    const planned = members.reduce((a, i) => a + (i.length || 0), 0);
    return { title: h >= 0 ? items[h].title : items[idx].title, secs, planned };
  }

  function tickCountdown() {
    const box = $('service-countdown');
    const times = (state?.plan?.times || []).filter((t) => t.type === 'service' || t.type === 'rehearsal');
    const on = urlCountdown ?? state?.sound?.showServiceCountdown !== false;
    if (!on || !times.length) { box.replaceChildren(); return; }
    const now = Date.now() + clockOffset;
    const current = times.find((t) => Date.parse(t.startsAt) <= now && now < Date.parse(t.endsAt));
    const next = times.find((t) => Date.parse(t.startsAt) > now);
    const label = (t) => t.name || (t.type === 'service' ? `${fmtTime(t.startsAt)} Service` : 'Rehearsal');
    const sec = liveSection(state, now);
    box.classList.toggle('live', Boolean(current || sec));
    box.classList.toggle('over', Boolean(sec?.planned && sec.secs > sec.planned));
    let parts = [];
    if (sec) parts = [sec.planned ? `${sec.title}, ${fmtDuration(sec.planned)} planned` : sec.title, fmtDuration(sec.secs)];
    else if (current && current.type === 'service') parts = [`${label(current)} in progress`, `ends ${fmtTime(current.endsAt)}`];
    else if (next && Date.parse(next.startsAt) - now < 12 * 3600_000) parts = [`${label(next)} starts in`, fmtDuration((Date.parse(next.startsAt) - now) / 1000)];
    else if (next) {
      let day; try { day = new Date(next.startsAt).toLocaleDateString('en-US', { weekday: 'short', timeZone: tz }); } catch { day = ''; }
      parts = ['Next', `${day} ${fmtTime(next.startsAt)}`.trim()];
    }
    if (!parts.length) { box.replaceChildren(); return; }
    if (box.textContent !== parts.join('')) box.replaceChildren(div('label', parts[0]), div('value', parts[1]));
  }

  // ---- level meter --------------------------------------------------------------------
  const LOW = 60, HIGH = 110;
  const pct = (v) => Math.max(0, Math.min(100, ((v - LOW) / (HIGH - LOW)) * 100));
  // Peak follows the meter's weighting. Room Analyzer before 1.2 only sends the raw (Z) peak: label it so.
  const peakLabel = (o) => (o.kind === 'analyzer' ? `Peak ${o.peakCurve || o.curve || 'A'}` : 'Peak');
  const peakHelp = (o) => (o.kind === 'analyzer' && o.peakCurve && o.peakCurve !== o.curve
    ? `Unweighted, so low-end thumps count in full. Update the Room Analyzer app to 1.2 for Peak ${o.curve}.`
    : 'The waveform’s highest point since Reset. It runs well above the meter: that’s normal for music.');
  // ---- level graph: the main reading over the last 10 minutes ----------------------------
  // Kept in this browser (one point every 5 seconds) so a reload doesn't start it from nothing.
  const SPARK_MS = 10 * 60_000, SPARK_STEP = 5000;
  let spark = [];
  try { spark = JSON.parse(localStorage.getItem('foh-spark') || '[]').filter((p) => Array.isArray(p) && Date.now() - p[0] < SPARK_MS); } catch { spark = []; }
  let sparkSaved = 0;
  function pushSpark(v, o) {
    const t = Date.now();
    const last = spark[spark.length - 1];
    if (last && t - last[0] < SPARK_STEP) last[1] = Math.max(last[1], v); // the loudest in each step
    else spark.push([t, v]);
    while (spark.length && t - spark[0][0] > SPARK_MS) spark.shift();
    if (t - sparkSaved > 30_000) { sparkSaved = t; try { localStorage.setItem('foh-spark', JSON.stringify(spark)); } catch { /* private window */ } }
    drawSpark(o);
  }
  function drawSpark(o) {
    const box = $('spark');
    if (spark.length < 2) { box.classList.add('empty'); $('spark-label').textContent = 'The level over the last 10 minutes shows here.'; return; }
    box.classList.remove('empty');
    const vals = spark.map((p) => p[1]);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 12) { const mid = (hi + lo) / 2; lo = mid - 6; hi = mid + 6; } // a quiet room doesn't look like a storm
    lo -= 2; hi += 2;
    const now = Date.now();
    const x = (t) => (300 * (1 - (now - t) / SPARK_MS)).toFixed(1);
    const y = (v) => (58 - ((v - lo) / (hi - lo)) * 54).toFixed(1);
    const line = spark.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])} ${y(p[1])}`).join(' ');
    $('spark-line').setAttribute('d', line);
    $('spark-area').setAttribute('d', `${line} L${x(spark[spark.length - 1][0])} 60 L${x(spark[0][0])} 60 Z`);
    const top = Math.max(...vals);
    box.className = `spark ${top >= (o.alarm || 100) ? 'alarm' : top >= (o.warn || 95) ? 'warn' : ''}`;
    $('spark-label').textContent = `Loudest in 10 min: ${top.toFixed(1)}`;
  }

  function renderMeter() {
    const card = $('meter');
    const o = osm || {};
    $('spl-unit').textContent = `dB(${o.curve || 'A'})`;
    $('spl-time').textContent = o.time || 'Slow';
    $('mark-warn').style.left = `${pct(o.warn || 95)}%`;
    $('mark-alarm').style.left = `${pct(o.alarm || 100)}%`;
    const live = o.connected && o.spl != null;
    const uncal = o.connected && o.calibrated === false;
    // Toggle only the level classes (don't overwrite "tool"/"hidden" used by the tool picker).
    const lvl = live ? level(o.spl, o) : 'off';
    for (const c of ['warn', 'alarm', 'off']) card.classList.toggle(c, c === lvl);
    // No number: say why in words, at a size that doesn't look like a broken display.
    $('spl').classList.toggle('empty', !live);
    $('spl').textContent = live ? fmt1(o.spl) : uncal ? 'Not calibrated' : o.connected ? 'No signal' : o.enabled ? 'Waiting…' : 'Off';
    $('meter').querySelector('.unit').classList.toggle('hidden', !live);
    $('bar-fill').style.width = live ? `${pct(o.fast ?? o.spl)}%` : '0';
    renderReadings(o);
    const label = o.label || 'Open Sound Meter';
    // A chip says whether the meter is receiving; hover it for which computer it comes from.
    const chip = $('meter-src');
    chip.textContent = live ? 'Online' : !o.enabled ? 'Off' : o.connected ? 'No signal' : 'Waiting';
    chip.className = `chip ${live ? 'on' : o.enabled && !o.connected ? 'bad' : ''}`;
    chip.title = o.connected ? `${label}: ${o.source || ''}${o.host ? ` (${o.host})` : ''}` : label;
    if (live) pushSpark(o.spl, o);
    const msg = $('meter-msg');
    msg.className = 'msg';
    const page = o.kind === 'analyzer' ? 'analyzer' : 'osm';
    if (!o.enabled) msg.innerHTML = `Not connected. Turn it on in <a href="/admin/#settings/${page}" target="_blank">Admin → ${label}</a>.`;
    else if (o.error) { msg.className = 'msg error'; msg.textContent = o.error; }
    else if (!o.connected) msg.textContent = o.kind === 'analyzer' ? 'Waiting for Room Analyzer… (is the app running on the FOH Mac?)' : 'Waiting for Open Sound Meter… (in OSM, open Remote and tick “Server”).';
    else if (uncal) msg.textContent = `The Room Analyzer${o.source ? ` on ${o.source}` : ''} is hearing the mic, but needs calibrating before it can show dB. In the app, click Calibrate and follow the steps (you'll need a sound level calibrator or a meter to match).`;
    else msg.textContent = '';
  }

  // ---- Level readings: chosen and ordered in Admin → Front of House ------------------
  let levelReadings = null; // [{ key, show }] from the state message
  const DEFAULT_READINGS = ['leq', 'leq1', 'max1', 'maxAS', 'peak'];
  const since = (t) => fmtTime(new Date(t).toISOString());
  function reading(key, o) {
    const m = /^leq(\d+)$/.exec(key);
    if (m && m[1] !== '1') return { label: `Leq ${m[1]} min`, v: o.leqs?.[m[1]] ?? null };
    switch (key) {
      case 'leq': return { label: `Leq ${o.leqMinutes || 15} min`, v: o.leq };
      case 'leq1': return { label: 'Leq 1 min', v: o.leq1 };
      case 'max1': return { label: 'Max 1 min', v: o.max1, title: 'The loudest reading in the last minute' };
      case 'maxAS': {
        const mx = o.maxAS || {};
        return { label: 'Max A Slow', v: mx.db, title: mx.at ? `The loudest A-weighted Slow reading since Reset, reached at ${since(mx.at)}` : 'The loudest A-weighted Slow reading since Reset' };
      }
      case 'peak': {
        // The true peak since Reset. It's well above the meter's reading (that's normal), so it isn't
        // coloured against the amber/red marks. Open Sound Meter doesn't send one.
        const pk = o.peak || {};
        return {
          label: peakLabel(o), labelTitle: peakHelp(o), v: pk.db ?? null, plain: true,
          title: o.kind !== 'analyzer' ? 'Open Sound Meter doesn’t send a peak; use the Room Analyzer for this.'
            : pk.at ? `Reached at ${since(pk.at)}` : '',
        };
      }
      default: return null;
    }
  }
  function renderReadings(o) {
    const keys = levelReadings ? levelReadings.filter((r) => r.show).map((r) => r.key) : DEFAULT_READINGS;
    const box = $('stats');
    box.replaceChildren(...keys.map((key) => {
      const r = reading(key, o);
      if (!r) return null;
      const div = document.createElement('div');
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = r.label;
      if (r.labelTitle) k.title = r.labelTitle;
      const v = document.createElement('span');
      v.className = `v ${r.v == null ? 'none' : r.plain ? '' : level(r.v, o)}`;
      v.textContent = fmt1(r.v);
      if (r.title) v.title = r.title;
      div.append(k, v);
      return div;
    }).filter(Boolean));
    box.classList.toggle('hidden', !box.children.length);
    const n = box.children.length;
    box.style.setProperty('--cols', String(n <= 6 ? Math.max(n, 1) : Math.ceil(n / 2)));
    // Reset starts Max A Slow and Peak again: shown with either of them.
    const held = keys.includes('maxAS') || keys.includes('peak');
    $('level-foot').classList.toggle('hidden', !held);
    const from = o.maxAS?.since || o.max?.since;
    $('level-since').textContent = from ? `Max A Slow and peak since ${since(from)}` : '';
  }
  // Reset: start Max A Slow and Peak again. No sign-in needed.
  $('level-reset').addEventListener('click', async () => {
    const b = $('level-reset');
    b.disabled = true;
    try { await fetch('/api/sound/level/reset-peak', { method: 'POST' }); } finally { b.disabled = false; }
  });

  // ---- Room Analyzer spectrum -----------------------------------------------------------
  function renderRta() {
    if (!window.RTA || $('rta').classList.contains('hidden')) return;
    rtaView ??= window.RTA.mount($('rta-box'));
    const a = analyzer || {};
    $('rta-src').textContent = a.connected ? `${a.source}${a.input ? `, ${a.input}` : ''}` : 'Room Analyzer';
    rtaView.update(a);
  }

  function renderSpectrogram() {
    if (!window.Spectrogram || $('spectrogram').classList.contains('hidden')) return;
    sgView ??= window.Spectrogram.mount($('sg-box'), { seconds: 30 });
    const a = analyzer || {};
    $('sg-src').textContent = a.connected ? `${a.source}${a.input ? `, ${a.input}` : ''}` : 'Room Analyzer';
    sgView.update(a);
  }

  // ---- Production chat ---------------------------------------------------------------------
  // This computer is the FOH station unless the link says otherwise (?station=Stage).
  let chatState = null;
  let chatView = null;
  function renderChat() {
    if (!window.Chat || !chatState || $('chat-card').classList.contains('hidden')) return;
    chatView ??= window.Chat.mount($('chat-box'), {
      station: new URLSearchParams(location.search).get('station') || 'FOH',
      pickStation: false,
      storageKey: 'backstage.chat.station.foh',
      time: (ms) => fmtTime(ms),
      onSignedIn: () => { signedIn = true; renderSpotify(); if (sp?.connected && !pickersLoaded) { pickersLoaded = true; loadPickers(); } },
      onUnread: (n) => { $('chat-src').textContent = n ? `${n} new` : ''; $('chat-card').classList.toggle('has-new', n > 0); },
    });
    chatView.update(chatState);
  }

  // ---- Spotify ----------------------------------------------------------------------------
  // The card takes its colour from the album cover: the average colour of a tiny copy, made a little
  // richer and darker so white text stays readable. Without a cover (or if the image can't be read)
  // the card keeps the panel colour.
  let tintUrl = null;
  function tintFromArt(url) {
    if (url === tintUrl) return;
    tintUrl = url;
    const card = $('spotify');
    if (!url) { card.style.removeProperty('--art'); card.classList.remove('tinted'); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (tintUrl !== url) return;
      try {
        const c = document.createElement('canvas');
        c.width = 12; c.height = 12;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, 12, 12);
        const px = g.getImageData(0, 0, 12, 12).data;
        // Weight colourful pixels more than grey ones, so a cover with a bright patch on black isn't just grey.
        let r = 0, gr = 0, b = 0, w = 0;
        for (let i = 0; i < px.length; i += 4) {
          const mx = Math.max(px[i], px[i + 1], px[i + 2]), mn = Math.min(px[i], px[i + 1], px[i + 2]);
          const wt = 1 + ((mx - mn) / 255) * 4;
          r += px[i] * wt; gr += px[i + 1] * wt; b += px[i + 2] * wt; w += wt;
        }
        let [h, s, l] = rgbToHsl(r / w, gr / w, b / w);
        s = Math.min(0.75, s * 1.25); l = Math.min(0.42, Math.max(0.24, l));
        card.style.setProperty('--art', `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`);
        card.classList.add('tinted');
      } catch { card.classList.remove('tinted'); }
    };
    img.onerror = () => { if (tintUrl === url) card.classList.remove('tinted'); };
    img.src = url;
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    const h = mx === r ? ((g - b) / d + (g < b ? 6 : 0)) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
  }

  function renderSpotify() {
    const card = $('spotify');
    const p = sp?.player;
    card.classList.toggle('locked', !signedIn || !sp?.connected);
    $('sp-title').textContent = p?.title || (sp?.connected ? 'Nothing is playing' : '—');
    $('sp-artist').textContent = p?.artist || '';
    $('sp-art').style.backgroundImage = p?.art ? `url("${encodeURI(p.art)}")` : '';
    $('sp-art').classList.toggle('has-art', Boolean(p?.art));
    tintFromArt(p?.art);
    $('sp-state-t').textContent = !p?.title ? 'Spotify' : p.isPlaying ? 'Playing' : 'Paused';
    $('sp-state').classList.toggle('on', Boolean(p?.isPlaying));
    // Which playlist it's playing from, when that's one of the playlists in the picker.
    const pl = p?.context ? playlists.find((x) => x.uri === p.context) : null;
    $('sp-list').textContent = pl ? `${pl.name} playlist` : '';
    for (const t of $('sp-shelf').children) {
      const on = t.dataset.uri === p?.context;
      t.classList.toggle('on', on);
      t.setAttribute('aria-current', on ? 'true' : 'false');
    }
    $('sp-device').textContent = p?.device ? `On ${p.device.name}` : '';
    const pp = $('sp-playpause');
    pp.classList.toggle('playing', Boolean(p?.isPlaying));
    pp.title = p?.isPlaying ? 'Pause' : 'Play';
    pp.setAttribute('aria-label', pp.title);
    if (p?.device && document.activeElement !== $('sp-volume')) setVolume(p.device.volume ?? 50);
    // The device name is the "Play on" picker once signed in and the device list is loaded.
    const devSel = $('sp-devices');
    if (p?.device?.id && [...devSel.options].some((o) => o.value === p.device.id)) devSel.value = p.device.id;
    else if (p?.device?.id && devSel.options.length && devSel.dataset.active !== p.device.id) loadDevices().catch(() => {}); // a device we haven't listed
    devSel.dataset.active = p?.device?.id || '';
    card.classList.toggle('has-devices', devSel.options.length > 0);
    tickProgress();
    const msg = $('sp-msg');
    msg.className = 'msg';
    if (!sp?.configured) msg.innerHTML = 'Not connected. Connect it in <a href="/admin/#settings/spotify" target="_blank">Admin → Spotify</a>.';
    else if (sp.error) { msg.className = 'msg error'; msg.textContent = sp.error; }
    else if (!signedIn) msg.textContent = 'Sign in with the admin password to control playback.';
    else msg.textContent = '';
    $('sp-signin').classList.toggle('hidden', Boolean(signedIn || !sp?.configured));
  }

  // Sign in on this page, so it works in a browser tab and in the installed app alike
  // (an installed app keeps its own cookies, separate from the browser's).
  $('sp-signin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    $('sp-signin-err').textContent = '';
    try {
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('sp-password').value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Sign-in failed (${res.status})`);
      $('sp-password').value = '';
      signedIn = true;
      chatView?.setSignedIn(true);
      renderSpotify();
      if (sp?.connected) { pickersLoaded = true; loadPickers(); }
    } catch (err) {
      $('sp-signin-err').textContent = err.message;
      $('sp-password').select();
    } finally {
      btn.disabled = false;
    }
  });

  function tickProgress() {
    const p = sp?.player;
    if (!p || !p.durationMs) { $('sp-progress').style.width = '0'; $('sp-pos').textContent = '0:00'; $('sp-dur').textContent = '0:00'; return; }
    const pos = Math.min(p.durationMs, p.progressMs + (p.isPlaying ? Date.now() - p.at : 0));
    $('sp-progress').style.width = `${(pos / p.durationMs) * 100}%`;
    $('sp-pos').textContent = mmss(pos);
    $('sp-dur').textContent = mmss(p.durationMs);
  }

  async function act(action, body) {
    try {
      $('sp-msg').className = 'msg';
      await post(`/api/sound/spotify/${action}`, body);
    } catch (err) {
      $('sp-msg').className = 'msg error';
      $('sp-msg').textContent = err.message;
    }
  }
  for (const b of document.querySelectorAll('[data-act]')) b.addEventListener('click', () => act(b.dataset.act));
  $('sp-playpause').addEventListener('click', () => act(sp?.player?.isPlaying ? 'pause' : 'play'));
  // The slider's filled part follows the value (styled in CSS with --v), with the number beside it.
  function setVolume(v) {
    $('sp-volume').value = v;
    $('sp-volume').style.setProperty('--v', `${v}%`);
    $('sp-vol-v').textContent = `${v}%`;
  }
  let volTimer;
  $('sp-volume').addEventListener('input', (e) => {
    setVolume(Number(e.target.value));
    clearTimeout(volTimer);
    volTimer = setTimeout(() => act('volume', { volume: Number(e.target.value) }), 250);
  });
  $('sp-devices').addEventListener('change', (e) => { if (e.target.value) act('transfer', { deviceId: e.target.value, play: Boolean(sp?.player?.isPlaying) }); });

  // Spotify devices for the "Play on" picker; the active one is selected.
  async function loadDevices() {
    const devs = await get('/api/sound/spotify-devices');
    const active = devs.find((d) => d.isActive)?.id || sp?.player?.device?.id || '';
    $('sp-devices').replaceChildren(...(devs.length ? [] : [new Option('No devices: open Spotify', '')]),
      ...devs.map((d) => new Option(`on ${d.name}`, d.id, false, d.id === active)));
    if (!active && devs.length) $('sp-devices').prepend(new Option('Play on…', '', true, true));
    $('spotify').classList.toggle('has-devices', true);
  }

  // Playlists as a row of covers, like Spotify: one click plays it on the chosen device.
  let playlists = [];
  const NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l11-2v12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="6.5" cy="18" r="2.5" fill="currentColor"/><circle cx="17.5" cy="16" r="2.5" fill="currentColor"/></svg>';
  function renderShelf() {
    const shelf = $('sp-shelf');
    shelf.replaceChildren(...playlists.map((l) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile';
      b.dataset.uri = l.uri;
      b.setAttribute('role', 'listitem');
      b.title = `Play ${l.name}${l.tracks != null ? `, ${l.tracks} songs` : ''}`;
      const art = document.createElement('span');
      art.className = 'tile-art';
      if (l.image) art.style.backgroundImage = `url("${encodeURI(l.image)}")`;
      else art.innerHTML = NOTE;
      const name = document.createElement('span');
      name.className = 'tile-name';
      name.textContent = l.name;
      b.append(art, name);
      b.addEventListener('click', () => act('play', { contextUri: l.uri, deviceId: $('sp-devices').value || undefined }));
      return b;
    }));
    $('sp-pick').classList.toggle('empty', !playlists.length);
  }

  async function loadPickers() {
    if (!signedIn || !sp?.connected) return;
    try {
      playlists = await get('/api/sound/spotify-playlists');
      renderShelf();
      await loadDevices();
      renderSpotify(); // shows which playlist is playing, now that the names are known
    } catch (err) {
      $('sp-msg').className = 'msg error';
      $('sp-msg').textContent = err.message;
    }
  }
  $('sp-devices').addEventListener('focus', loadPickers);

  // ---- which tools to show ------------------------------------------------------------------
  // Admin → Front of House, or per computer with ?tools=level,order
  const urlTools = new URLSearchParams(location.search).get('tools');
  // Theme: ?theme= on the link wins, else Admin → Front of House.
  const urlTheme = new URLSearchParams(location.search).get('theme');
  // Holiday theme (Admin → Backstage TV). ?holiday=0 / =1 on a link overrides it for one screen.
  const urlHolidayRaw = new URLSearchParams(location.search).get('holiday');
  const urlHoliday = urlHolidayRaw == null ? null : !['0', 'false', 'off', 'no'].includes(urlHolidayRaw);
  // Countdown to the next service: ?countdown=0 / =1 on the link wins, else Admin → Front of House.
  const urlCountdownRaw = new URLSearchParams(location.search).get('countdown');
  const urlCountdown = urlCountdownRaw == null ? null : !['0', 'false', 'off', 'no'].includes(urlCountdownRaw);
  let theme = 'growpoint';
  function applyTheme(t) {
    t = ['pco-dark', 'pco-light'].includes(t) ? t : 'growpoint';
    document.documentElement.dataset.theme = t;
    if (t === theme) return;
    theme = t;
    // Embedded order of service / mic list follow the same theme.
    for (const f of document.querySelectorAll('.frame iframe')) f.src = withTheme(f.closest('.frame').dataset.src);
  }
  const withTheme = (src) => `${src}&theme=${theme}`;
  // Where each card starts out (its column and order in the page), so a reset puts it back.
  const COLS = ['left', 'mid', 'right'];
  const home = new Map(); // card -> column id
  const homeOrder = [];
  for (const id of COLS) for (const card of $(id).querySelectorAll(':scope > .tool')) { home.set(card, id); homeOrder.push(card); }
  const cardsOf = (tool) => homeOrder.filter((c) => c.dataset.tool === tool);

  // Put the cards where they were dragged to (Admin's saved layout); cards it doesn't mention
  // (new ones, say) stay in their usual column, after the arranged ones.
  function placeCards(layout) {
    const listed = new Set(COLS.flatMap((c) => layout?.[c] || []));
    for (const id of COLS) {
      const col = $(id);
      const want = [
        ...(layout?.[id] || []).flatMap(cardsOf),
        ...homeOrder.filter((c) => home.get(c) === id && !listed.has(c.dataset.tool)),
      ];
      // Only move what's out of place: moving an embedded page (the order of service) reloads it.
      const now = [...col.querySelectorAll(':scope > .tool')];
      if (want.length === now.length && want.every((c, i) => c === now[i])) continue;
      for (const c of want) col.append(c);
    }
  }

  let appliedTools = '';
  let pendingTools = null; // a settings change that arrived while arranging, applied after
  function applyTools(list, layout) {
    if (arranging) { pendingTools = [list, layout]; return; }
    const key = list.join(',') + JSON.stringify(layout || null);
    if (key === appliedTools) return;
    appliedTools = key;
    placeCards(layout);
    const on = new Set(list);
    for (const card of document.querySelectorAll('.tool')) {
      const show = on.has(card.dataset.tool);
      card.classList.toggle('hidden', !show);
      // Embedded dashboard views load only when shown.
      if (card.dataset.src) {
        if (show && !card.querySelector('iframe')) {
          const f = document.createElement('iframe');
          f.src = withTheme(card.dataset.src);
          f.title = card.dataset.tool;
          card.append(f);
        } else if (!show) card.replaceChildren();
      }
    }
    renderRta();
    renderSpectrogram();
    renderChat();
    if (state) renderNow();
    layoutColumns();
  }
  // Three columns: sound | order of service | the small tools. An empty column is left out and the
  // others share its width (while arranging, all three show so a card can be dropped in any).
  function layoutColumns() {
    const cols = COLS.filter((id) => arranging || $(id).querySelector('.tool:not(.hidden)'));
    for (const id of COLS) $(id).classList.toggle('hidden', !cols.includes(id));
    $('main').className = cols.length === 1 ? `only only-${cols[0]}` : `cols-${cols.join('-')}`;
    $('main').style.visibility = 'visible';
  }

  // ---- sidebar: the Backstage screens and links chosen in Admin → Front of House ------------------
  const ICON = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const SCREENS = {
    backstage: ['/backstage', 'Backstage TV', ICON('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>')],
    chat: ['/chat/', 'Production chat', ICON('<path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/>')],
    monitor: ['/monitor/', 'Production Monitor', ICON('<path d="M3 12h4l2-5 4 10 2-5h6"/>')],
    phone: ['/phone', 'Phone app', ICON('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>')],
    admin: ['/admin', 'Admin', ICON('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>')],
  };
  let railKey = '';
  function renderRail(sb) {
    const screens = Array.isArray(sb?.screens) ? sb.screens : ['backstage', 'chat', 'monitor', 'admin'];
    const links = Array.isArray(sb?.links) ? sb.links : [];
    const key = JSON.stringify([screens, links]);
    if (key === railKey) return;
    railKey = key;
    const link = (href, label, inner, cls) => {
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.setAttribute('aria-label', label);
      a.title = label;
      if (cls) a.className = cls;
      a.innerHTML = inner;
      return a;
    };
    const letter = (name) => `<span class="rail-letter" aria-hidden="true">${[...name.trim()][0]?.toUpperCase().replace(/[<>&"]/g, '') || '?'}</span>`;
    $('rail-links').replaceChildren(
      ...screens.filter((k) => k !== 'admin' && SCREENS[k]).map((k) => link(SCREENS[k][0], SCREENS[k][1], SCREENS[k][2])),
      ...links.filter((l) => /^https?:\/\//i.test(l.url || '')).map((l) => link(l.url, l.name, letter(l.name), 'custom')),
    );
    $('rail-end').replaceChildren(...(screens.includes('admin') ? [link(...SCREENS.admin)] : []));
  }

  // ---- arrange: drag cards between columns, hide them, add them back ----------------------------
  const TOOL_NAMES = { now: 'Now', next: 'Next', level: 'Level meter', rta: 'Spectrum', spectrogram: 'Spectrogram', chat: 'Production chat', spotify: 'Spotify', timers: 'ProPresenter timers', recording: 'Recording and stream', announcements: 'Announcements', order: 'Order of service', roster: 'Mic and IEM assignments' };
  let arranging = false;
  let dragged = null;
  // The cards showing now, plus Announcements if it's ticked but hidden because this plan has none.
  const toolsNow = () => {
    const list = [...new Set([...document.querySelectorAll('.tool:not(.hidden)')].map((c) => c.dataset.tool))];
    const hasAnn = Boolean(state?.announcements?.enabled && state.announcements.groups?.length);
    if (!hasAnn && state?.sound?.tools?.includes('announcements') && !list.includes('announcements')) list.push('announcements');
    return list;
  };
  const layoutNow = () => Object.fromEntries(COLS.map((id) => [id, [...new Set([...$(id).querySelectorAll(':scope > .tool')].map((c) => c.dataset.tool))]]));

  async function saveArrangement(body) {
    $('arrange-text').textContent = 'Saving…';
    try {
      const res = await fetch('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sound: body }) });
      if (res.status === 401) { signedIn = false; showArrangeSignin(true); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
      $('arrange-text').textContent = 'Saved. Drag a card to move it, or use Hide on a card you don’t need.';
    } catch (err) {
      $('arrange-text').textContent = `That didn’t save: ${err.message}. Try again, or check that Backstage is running.`;
    }
  }
  function showArrangeSignin(show) {
    $('arrange-signin').classList.toggle('hidden', !show);
    $('main').classList.toggle('locked-arrange', show);
    if (show) {
      $('arrange-text').textContent = 'Sign in with the admin password to arrange Front of House.';
      setTimeout(() => $('arrange-password').focus(), 0);
    }
  }
  function renderArrangeAdd() {
    const box = $('arrange-add');
    if (urlTools) { box.replaceChildren(); return; }
    const shown = new Set(toolsNow());
    const hasAnn = Boolean(state?.announcements?.enabled && state.announcements.groups?.length);
    const hidden = Object.keys(TOOL_NAMES).filter((t) => !shown.has(t) && (t !== 'announcements' || hasAnn));
    box.replaceChildren(...(hidden.length ? [Object.assign(document.createElement('span'), { className: 'arr-add-label', textContent: 'Add' })] : []),
      ...hidden.map((t) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip-btn';
        b.textContent = TOOL_NAMES[t];
        b.addEventListener('click', () => {
          const card = cardsOf(t)[0];
          for (const c of cardsOf(t)) c.classList.remove('hidden');
          if (card?.dataset.src && !card.querySelector('iframe')) {
            const f = document.createElement('iframe');
            f.src = withTheme(card.dataset.src);
            f.title = t;
            card.append(f);
          }
          decorate(card);
          card?.scrollIntoView({ block: 'nearest' });
          afterChange(true);
        });
        return b;
      }));
  }
  function decorate(card) {
    if (!card || card.querySelector(':scope > .arr-cover')) return;
    card.draggable = true;
    const cover = document.createElement('div');
    cover.className = 'arr-cover';
    const name = document.createElement('span');
    name.className = 'arr-name';
    name.textContent = TOOL_NAMES[card.dataset.tool] || card.dataset.tool;
    cover.append(name);
    if (!urlTools) {
      const hide = document.createElement('button');
      hide.type = 'button';
      hide.className = 'arr-hide';
      hide.textContent = 'Hide';
      hide.setAttribute('aria-label', `Hide ${name.textContent}`);
      hide.addEventListener('click', () => {
        for (const c of cardsOf(card.dataset.tool)) { c.classList.add('hidden'); if (c.dataset.src) c.replaceChildren(); }
        afterChange(true);
      });
      cover.append(hide);
    }
    card.append(cover);
  }
  function afterChange(toolsChanged) {
    renderArrangeAdd();
    renderRta(); renderSpectrogram(); renderChat();
    if (state) renderNow();
    saveArrangement(toolsChanged ? { tools: toolsNow(), layout: layoutNow() } : { layout: layoutNow() });
  }
  function setArranging(on) {
    if (on === arranging) return;
    arranging = on;
    document.body.classList.toggle('arranging', on);
    $('arrange-bar').classList.toggle('hidden', !on);
    $('arrange-btn').setAttribute('aria-pressed', String(on));
    $('arrange-btn').classList.toggle('on', on);
    if (on) {
      for (const card of document.querySelectorAll('.tool:not(.hidden)')) decorate(card);
      renderArrangeAdd();
      $('arrange-text').textContent = 'Drag a card to move it, or use Hide on a card you don’t need. Changes are saved as you go.';
      showArrangeSignin(!signedIn);
    } else {
      for (const card of document.querySelectorAll('.tool')) { card.draggable = false; card.querySelector(':scope > .arr-cover')?.remove(); }
      showArrangeSignin(false);
      appliedTools = '';
      // Anything that arrived while arranging (or our own save coming back) applies now.
      if (pendingTools) { const [l, lay] = pendingTools; pendingTools = null; applyTools(l, lay); }
    }
    layoutColumns();
  }
  $('arrange-btn').addEventListener('click', () => setArranging(!arranging));
  $('arrange-done').addEventListener('click', () => setArranging(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && arranging) setArranging(false); });
  $('arrange-reset').addEventListener('click', () => {
    placeCards(null);
    saveArrangement({ layout: null });
  });
  $('arrange-signin').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('arrange-password').value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Sign-in failed (${res.status})`);
      $('arrange-password').value = '';
      signedIn = true;
      chatView?.setSignedIn(true);
      renderSpotify();
      if (sp?.connected && !pickersLoaded) { pickersLoaded = true; loadPickers(); }
      showArrangeSignin(false);
      $('arrange-text').textContent = 'Drag a card to move it, or use Hide on a card you don’t need. Changes are saved as you go.';
    } catch (err) {
      $('arrange-text').textContent = `${err.message}. Check the password and try again.`;
      $('arrange-password').select();
    }
  });
  document.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.tool');
    if (!arranging || !card || $('main').classList.contains('locked-arrange')) { if (arranging) e.preventDefault(); return; }
    dragged = card;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', card.dataset.tool);
    requestAnimationFrame(() => card.classList.add('dragging'));
  });
  for (const id of COLS) {
    $(id).addEventListener('dragover', (e) => {
      if (!dragged) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const col = $(id);
      const after = [...col.querySelectorAll(':scope > .tool:not(.hidden)')].filter((c) => c !== dragged)
        .find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
      if (after) { if (dragged.nextElementSibling !== after) col.insertBefore(dragged, after); }
      else if (col.lastElementChild !== dragged) col.append(dragged);
    });
    $(id).addEventListener('drop', (e) => e.preventDefault());
  }
  document.addEventListener('dragend', () => {
    if (!dragged) return;
    dragged.classList.remove('dragging');
    dragged = null;
    afterChange(false);
  });

  // ---- Now and Next: the live item timed like Backstage, its section, and what's next ------------
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // Not recording: the item ProPresenter is on (its presentation name against the plan's titles).
  function ppItemId(items) {
    const active = norm(pp?.activePresentation);
    if (!active) return null;
    const c = items.filter((i) => i.type !== 'header').map((i) => ({ id: i.id, t: norm(i.title) })).filter((i) => i.t);
    return (c.find((i) => i.t === active) || c.find((i) => Math.min(i.t.length, active.length) >= 4 && (active.includes(i.t) || i.t.includes(active))))?.id || null;
  }
  function itemSecs(item, now) {
    const l = state?.live;
    let secs = l?.actuals?.[item.id] || 0;
    if (l?.recording && l.currentItemId === item.id) secs += Math.max(0, (now - l.currentStartedAt) / 1000);
    return secs;
  }
  function leadersOf(item) {
    const ls = item.leaders || [];
    const first = (l) => {
      const short = l.short || String(l.name || '').trim().split(/\s+/)[0];
      return l.prefix && state?.display?.showPrefixes !== false ? `${l.prefix} ${short}` : short;
    };
    return ls.length ? ls.map(first).join(' & ') : item.leader || '';
  }
  const el = (tag, cls, ...kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
    return n;
  };
  function bar(frac, over) {
    const i = el('i', '');
    i.style.width = `${Math.min(100, Math.max(0, frac * 100)).toFixed(1)}%`;
    return el('div', `nbar${over ? ' over' : ''}`, i);
  }
  let nowKey = '';
  function renderNow() {
    const card = $('now-card'), nextCard = $('next-card');
    const showNow = !card.classList.contains('hidden'), showNext = !nextCard.classList.contains('hidden');
    if (!showNow && !showNext) return;
    const items = state?.plan?.items || [];
    const live = state?.live;
    const now = Date.now() + clockOffset;
    const rec = Boolean(live?.recording);
    const id = rec ? live.currentItemId : ppItemId(items);
    const idx = items.findIndex((i) => i.id === id);
    const out = [];
    if (idx < 0) {
      // Nothing live: what's coming instead.
      const times = (state?.plan?.times || []).filter((t) => t.type === 'service' || t.type === 'rehearsal');
      const cur = times.find((t) => Date.parse(t.startsAt) <= now && now < Date.parse(t.endsAt));
      const nxt = times.find((t) => Date.parse(t.startsAt) > now);
      const name = (t) => t.name || (t.type === 'service' ? `The ${fmtTime(t.startsAt)} service` : 'Rehearsal');
      let when = '';
      if (nxt && !cur) {
        const ms = Date.parse(nxt.startsAt) - now;
        if (ms < 3600_000) when = `${name(nxt)} starts in ${Math.max(1, Math.round(ms / 60_000))} min.`;
        else {
          let day = '';
          try { day = new Date(nxt.startsAt).toLocaleDateString('en-US', { weekday: 'long', timeZone: tz }); } catch { /* keep it short */ }
          const today = (d) => { try { return new Date(d).toLocaleDateString('en-US', { timeZone: tz }); } catch { return ''; } };
          when = `${name(nxt)} starts ${today(nxt.startsAt) === today(now) ? 'today' : day} at ${fmtTime(nxt.startsAt)}.`;
        }
      }
      out.push(el('h2', '', 'Now'),
        el('div', 'n-title', cur ? `${name(cur)} in progress` : nxt ? 'Not started yet' : state?.plan ? 'No service time coming up' : 'No plan on Backstage'),
        when ? el('div', 'n-who', when) : null,
        el('div', 'n-note', 'The live item shows here once ProPresenter is on an item from the plan.'));
    } else {
      const item = items[idx];
      const secs = rec ? itemSecs(item, now) : 0;
      const over = Boolean(rec && item.length && secs > item.length);
      let h = idx;
      while (h >= 0 && items[h].type !== 'header') h -= 1;
      const members = [];
      for (let j = h + 1; j < items.length && items[j].type !== 'header'; j += 1) members.push(items[j]);
      const secSecs = members.reduce((a, i) => a + itemSecs(i, now), 0);
      const secPlan = members.reduce((a, i) => a + (i.length || 0), 0);
      const who = [leadersOf(item), item.key ? `key of ${item.key}` : ''].filter(Boolean).join(', ');
      out.push(el('div', 'n-head', el('h2', '', 'Now'), live?.test ? el('span', 'chip warn', 'Test run') : rec ? null : el('span', 'chip', 'From ProPresenter')),
        el('div', 'n-title', item.title),
        who ? el('div', 'n-who', who) : null);
      if (rec) {
        out.push(el('div', `n-clock${over ? ' over' : ''}`, el('b', '', fmtDuration(secs)), item.length ? el('span', '', ` of ${fmtDuration(item.length)}`) : null));
        if (item.length) out.push(bar(secs / item.length, over));
        if (h >= 0) out.push(el('div', `n-sec${secPlan && secSecs > secPlan ? ' over' : ''}`, el('span', '', items[h].title), el('span', '', el('b', '', fmtDuration(secSecs)), secPlan ? ` of ${fmtDuration(secPlan)}` : '')));
      } else if (item.length) out.push(el('div', 'n-note', `${fmtDuration(item.length)} planned. Timing starts when the service does.`));
    }
    const key = out.map((n) => n.textContent).join('|') + (card.className);
    if (showNow && key !== nowKey) { nowKey = key; card.replaceChildren(...out); }
    if (!showNext) return;
    // Next: the item after the live one (or the first item of the service when nothing is live).
    const nextItem = items.slice(idx + 1).find((i) => i.type !== 'header' && (idx >= 0 || i.position === 'during'));
    nextCard.classList.toggle('empty', !nextItem);
    if (!nextItem) { if (nextCard.textContent) nextCard.replaceChildren(); return; }
    const sub = [leadersOf(nextItem), nextItem.length ? fmtDuration(nextItem.length) : ''].filter(Boolean).join(', ');
    const nk = `${nextItem.id}|${nextItem.key}|${sub}`;
    if (nextCard.dataset.k !== nk) {
      nextCard.dataset.k = nk;
      nextCard.replaceChildren(el('h2', '', 'Next'), el('div', 'n-title small', nextItem.title, nextItem.key ? el('span', 'key', nextItem.key) : null), sub ? el('div', 'n-who', sub) : null);
    }
  }

  // ---- Announcements ---------------------------------------------------------------------------
  function renderAnnouncements(a) {
    const box = $('announcements');
    if (!a?.enabled) { box.innerHTML = '<div class="msg">Turn on Announcements in Admin → Backstage TV.</div>'; return; }
    if (!a.groups.length) { box.innerHTML = '<div class="msg">No announcements in this plan.</div>'; return; }
    box.replaceChildren(...a.groups.flatMap((g) => {
      const parts = [];
      if (a.groups.length > 1) { const t = document.createElement('div'); t.className = 'ann-title'; t.textContent = g.title; parts.push(t); }
      // Shown as written: plain lines as-is, "-" lines as bullets, blank lines as spacing.
      for (const l of g.lines) {
        const d = document.createElement('div');
        if (l.blank) d.className = 'ann-gap';
        else {
          d.className = `ann-line${l.bullet ? ' bullet' : ''}${l.heading ? ' heading' : ''}`;
          d.textContent = l.text;
          if (l.indent) d.style.marginLeft = `${l.indent * 1.2}rem`;
        }
        parts.push(d);
      }
      return parts;
    }));
  }

  // ---- ProPresenter timers --------------------------------------------------------------------
  function renderTimers(pp) {
    const box = $('timers');
    if (!pp?.connected) { box.innerHTML = '<div class="msg">ProPresenter not connected</div>'; return; }
    if (!pp.timers?.length) { box.innerHTML = '<div class="msg">ProPresenter has no timers set up.</div>'; return; }
    box.replaceChildren(...pp.timers.map((t) => {
      const neg = String(t.time || '').startsWith('-');
      const [h, m, s] = String(t.time || '0:0:0').replace('-', '').split(':').map(Number);
      const secs = (h * 3600 + m * 60 + s) * (neg ? -1 : 1);
      const txt = (neg ? '-' : '') + (h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`);
      const cls = secs < 0 || /overr/.test(t.state || '') ? 'overrun' : t.state !== 'running' ? 'stopped' : secs <= 60 ? 'warning' : '';
      const row = document.createElement('div');
      row.className = `t-row ${cls}`;
      row.innerHTML = '<span class="t-name"></span><span class="t-time"></span>';
      row.firstChild.textContent = t.name;
      row.lastChild.textContent = txt;
      return row;
    }));
  }

  // ---- HyperDeck / OBS ------------------------------------------------------------------------
  function renderRecording(media) {
    const pills = [];
    const pill = (label, cls, word, tc) => {
      const p = document.createElement('span');
      p.className = `rec ${cls}`;
      p.innerHTML = '<i class="dot"></i><span class="lbl"></span><b></b><span class="tc"></span>';
      p.querySelector('.lbl').textContent = label;
      p.querySelector('b').textContent = word;
      p.querySelector('.tc').textContent = tc || '';
      return p;
    };
    const obsTime = (tc) => (tc ? tc.split('.')[0].replace(/^00:/, '') : '');
    const h = media?.hyperdeck;
    if (h?.enabled) pills.push(!h.connected ? pill('HyperDeck', 'offline', 'Offline') : h.status === 'record' ? pill('HyperDeck', 'on', 'Recording', h.timecode) : pill('HyperDeck', '', h.status === 'play' ? 'Playing' : 'Stopped', h.timecode));
    const o = media?.obs;
    if (o?.enabled) {
      if (!o.connected) pills.push(pill('OBS', 'offline', 'Offline'));
      else {
        pills.push(o.stream?.reconnecting ? pill('Stream', 'warn', 'Reconnecting', obsTime(o.stream.timecode)) : o.stream?.active ? pill('Stream', 'on', 'Live', obsTime(o.stream.timecode)) : pill('Stream', '', 'Off'));
        pills.push(o.record?.paused ? pill('Record', 'warn', 'Paused', obsTime(o.record.timecode)) : o.record?.active ? pill('Record', 'on', 'Recording', obsTime(o.record.timecode)) : pill('Record', '', 'Off'));
      }
    }
    // Footer: the same running timers as pills, always visible (like Backstage).
    $('media').replaceChildren(...pills.map((p) => {
      const f = p.cloneNode(true);
      f.className = p.className.replace(/^rec\b/, 'pill') + (/\b(on|warn|offline)\b/.test(p.className) ? '' : ' idle');
      const lbl = f.querySelector('.lbl');
      lbl.className = 'pill-label';
      if (lbl.textContent === 'Record') lbl.textContent = 'OBS Record'; // same wording as Backstage
      return f;
    }));
    if (!pills.length) { $('recording').innerHTML = '<div class="msg">HyperDeck and OBS aren’t set up (Admin, under Connections).</div>'; return; }
    $('recording').replaceChildren(...pills);
  }

  // ---- live connection ---------------------------------------------------------------------
  // ---- connection status (footer) -------------------------------------------------------
  function renderStatus() {
    const set = (id, cls, title) => { const n = $(id); n.className = cls; n.title = title || ''; };
    const pco = state?.pco;
    set('status-pco', !state ? '' : pco?.ok ? 'ok' : 'bad', pco?.error || (pco?.lastSync ? `Last sync ${fmtTime(pco.lastSync)}` : ''));
    const ppOn = state?.propresenterEnabled ?? state?.showTimers;
    set('status-pp', !state ? '' : !ppOn ? 'off' : pp?.connected ? 'ok' : 'bad', pp?.connected ? 'Connected' : pp?.error || (ppOn ? 'Not connected' : 'Turned off in Settings'));
    const u = state?.unifi;
    set('status-unifi', !u?.enabled ? 'hidden' : u.connected ? 'ok' : 'bad', u?.error || '');
    $('status-osm-label').textContent = osm?.label || 'Open Sound Meter';
    // The analyzer's own dot, unless it's already the Level meter's source.
    set('status-analyzer', !analyzer?.enabled || osm?.kind === 'analyzer' ? 'hidden' : analyzer.connected ? 'ok' : 'bad', analyzer?.connected ? 'Receiving spectrum' : 'Waiting for Room Analyzer');
    set('status-osm', !osm?.enabled ? 'hidden' : osm.connected ? 'ok' : 'bad', osm?.error || (osm?.connected ? 'Receiving levels' : 'No levels received'));
    // Spotify shows once it's linked (or has an error); not connected = sign-in needed or offline.
    set('status-spotify', !(sp?.connected || sp?.error) ? 'hidden' : sp.connected ? 'ok' : 'bad', sp?.error || 'Connected');
    set('status-ws', wsConnected ? 'ok' : 'bad');
  }

  let retry = 1000;
  let pickersLoaded = false;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { retry = 1000; wsConnected = true; renderStatus(); };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state') {
        if (bootId && msg.payload.bootId !== bootId) location.reload(); // server updated
        bootId = msg.payload.bootId;
        tz = msg.payload.display?.timezone;
        state = msg.payload;
        if (state.serverTime) clockOffset = state.serverTime - Date.now();
        window.AlertBar?.setClock(clockOffset, tz);
        applyTheme(urlTheme || msg.payload.sound?.theme);
        {
          const next = Array.isArray(msg.payload.sound?.levelReadings) ? msg.payload.sound.levelReadings : null;
          if (JSON.stringify(next) !== JSON.stringify(levelReadings)) { levelReadings = next; renderMeter(); }
        }
        renderAnnouncements(msg.payload.announcements);
        // The Announcements tool only appears when this plan actually has announcements.
        const hasAnn = Boolean(msg.payload.announcements?.enabled && msg.payload.announcements.groups?.length);
        // Before v0.37 the URL name 'now' meant both cards.
      const urlList = urlTools ? urlTools.split(',').map((t) => t.trim()).flatMap((t) => (t === 'now' && !urlTools.includes('next') ? ['now', 'next'] : [t])) : null;
      applyTools((urlList || msg.payload.sound?.tools || ['now', 'next', 'level', 'spotify', 'order'])
          .filter((t) => t !== 'announcements' || hasAnn), msg.payload.sound?.layout || null);
        renderRail(msg.payload.sound?.sidebar);
        {
          const h = msg.payload.display?.holiday || {};
          const on = urlHoliday ?? Boolean(h.enabled && h.foh !== false);
          window.Holiday?.apply(on ? { snow: h.snow !== false, lights: h.lights !== false, pile: h.pile !== false, caps: h.caps !== false } : null);
        }
        // Logo follows Backstage's settings (show/hide, uploaded logo).
        const d = msg.payload.display || {};
        $('logo').classList.toggle('hidden', d.showLogo === false);
        const logoSrc = `/branding/logo?v=${d.logoVersion || 0}`;
        if ($('logo').getAttribute('src') !== logoSrc) $('logo').setAttribute('src', logoSrc);
        renderNow();
        const p = msg.payload.plan;
        $('plan-meta').textContent = p ? [p.serviceTypeName, p.dates].filter(Boolean).join(', ') : '';
      }
      if (msg.type === 'alerts') window.AlertBar?.set(msg.payload);
      if (msg.type === 'chat') { chatState = msg.payload; renderChat(); }
      if (msg.type === 'level') { osm = msg.payload; renderMeter(); }
      if (msg.type === 'analyzer') { analyzer = msg.payload; renderRta(); renderSpectrogram(); renderStatus(); }
      if (msg.type === 'propresenter') { pp = msg.payload; renderTimers(pp); if (state) renderNow(); }
      if (msg.type === 'media') renderRecording(msg.payload);
      if (msg.type === 'spotify') {
        sp = msg.payload;
        renderSpotify();
        if (!pickersLoaded && sp.connected && signedIn) { pickersLoaded = true; loadPickers(); }
      }
      renderStatus();
    };
    ws.onclose = () => { wsConnected = false; renderStatus(); setTimeout(connect, retry); retry = Math.min(retry * 2, 15000); };
    ws.onerror = () => ws.close();
  }

  fetch('/api/auth/status').then((r) => r.json()).then((s) => { signedIn = Boolean(s.signedIn); renderSpotify(); }).catch(() => {});
  renderMeter();
  renderSpotify();
  connect();
})();
