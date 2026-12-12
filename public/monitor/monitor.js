/* Production Monitor page: polls /api/monitor/status and /api/monitor/events every 2 seconds.
   If Backstage stops answering, a banner says so and the last data stays on screen. */
(() => {
  const $ = (id) => document.getElementById(id);
  const GROUP_ORDER = ['Video', 'Control', 'Audio', 'Computers', 'Smart Plugs'];
  const STATUS = { up: 'Up', blip: 'Missed a check', down: 'Down', unknown: 'Waiting', unmonitored: 'Not monitored' };
  const KIND = { outage: 'Outage', blip: 'Missed', network: 'Network', monitor: 'Monitor' };
  const params = new URLSearchParams(location.search);

  // Filters are remembered per viewer (this browser).
  const recall = (k, d) => { try { const v = localStorage.getItem(`pm-${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } };
  const keep = (k, v) => { try { localStorage.setItem(`pm-${k}`, JSON.stringify(v)); } catch { /* private mode */ } };
  const state = { critOnly: recall('critOnly', false), hidePlugs: recall('hidePlugs', true), kind: 'all', days: 1 };
  let last = null;
  let lastEvents = [];
  let tz;

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (sec, opts) => { try { return new Date(sec * 1000).toLocaleString('en-US', { timeZone: tz, ...opts }); } catch { return new Date(sec * 1000).toLocaleString('en-US', opts); } };
  const time = (sec) => fmt(sec, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const hm = (sec) => fmt(sec, { hour: 'numeric', minute: '2-digit' });
  const dayKey = (sec) => fmt(sec, { year: 'numeric', month: 'numeric', day: 'numeric' });
  const when = (sec) => (dayKey(sec) === dayKey(Date.now() / 1000) ? time(sec) : `${fmt(sec, { weekday: 'short', month: 'short', day: 'numeric' })}, ${time(sec)}`);
  const dur = (s) => { s = Math.round(s); if (s < 60) return `${s}s`; if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`; return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
  const visible = (d) => (!state.critOnly || d.critical) && (!state.hidePlugs || d.group !== 'Smart Plugs');

  function applyTheme(t) {
    t = params.get('theme') || t;
    document.documentElement.dataset.theme = ['pco-dark', 'pco-light'].includes(t) ? t : 'growpoint';
  }

  // ---- header and banner --------------------------------------------------------------------
  function renderTop(p) {
    // One set of numbers: the banner, the totals and the rows all follow the same filters.
    const vis = p.devices.filter(visible).filter((d) => d.status !== 'unmonitored');
    const down = vis.filter((d) => d.status === 'down');
    const blip = vis.filter((d) => d.status === 'blip');
    const hiddenDown = p.devices.filter((d) => d.status === 'down' && !visible(d));
    const el = $('overall');
    const text = el.querySelector('.text');
    const hiddenTxt = hiddenDown.length ? ` (${hiddenDown.length} hidden ${hiddenDown.length === 1 ? 'device is' : 'devices are'} down)` : '';
    if (down.length) { el.className = 'banner s-down'; text.textContent = `${down.length} down: ${down.map((d) => d.name).join(', ')}${hiddenTxt}`; }
    else if (blip.length) { el.className = 'banner s-blip'; text.textContent = `${blip.length} missed the last check${hiddenTxt}`; }
    else { el.className = 'banner s-up'; text.textContent = `All ${vis.length} devices answering${hiddenTxt}`; }
    el.querySelector('.text').title = hiddenDown.length ? `Hidden by the filters: ${hiddenDown.map((d) => d.name).join(', ')}` : '';
    $('since').textContent = `Checking every ${p.interval}s, running since ${when(p.started)}, updated ${time(p.now)}`;
    const c = p.counts;
    const shown = new Set(vis.map((d) => d.name));
    const today = lastEvents.filter((e) => dayKey(e.start) === dayKey(p.now));
    const kpi = (id, v, cls) => { const k = $(id); k.className = `kpi ${v ? cls : ''}`; k.querySelector('.v').textContent = v; };
    kpi('kDown', down.length, 'hot');
    kpi('kOut', today.filter((e) => e.kind === 'outage' && shown.has(e.device)).length, 'warm');
    kpi('kBlip', today.filter((e) => e.kind === 'blip' && shown.has(e.device)).length, 'plain');
    kpi('kNet', today.filter((e) => e.kind === 'network').length, 'warm');
    document.title = c.down ? `(${c.down} down) Production Monitor` : 'Production Monitor';
    $('sample').classList.toggle('hidden', !p.demo);
    const note = $('pingNote');
    if (p.ping?.method === 'none' && c.unmonitored) {
      note.textContent = `Ping isn't available here (${p.ping.reason}), so ${c.unmonitored} devices aren't monitored. The four TCP-checked services still are.`;
      note.classList.remove('hidden');
    } else note.classList.add('hidden');
  }

  // ---- what's broken right now: open outages, and a network event from the last 10 minutes ------------
  function renderIncidents(p) {
    const box = $('incidents');
    const down = p.devices.filter((d) => d.status === 'down' && visible(d))
      .sort((a, b) => (b.critical - a.critical) || (a.downSince - b.downSince));
    const net = lastEvents.find((e) => e.kind === 'network' && p.now - e.start < 600);
    const cards = down.map((d) => `<div class="incident s-down"><div class="t"><span class="shape"></span>${esc(d.name)} down ${dur(p.now - d.downSince)}</div>
      <div class="d">Since ${time(d.downSince)}, ${esc(d.ip)}, ${esc(d.location)}</div></div>`);
    if (net) {
      cards.push(`<div class="incident network"><div class="t">${net.devices.length} devices dropped together, ${hm(net.start)}</div>
        <div class="d">${esc(net.note)} ${esc(net.devices.join(', '))}</div></div>`);
    }
    box.innerHTML = cards.join('');
    box.classList.toggle('hidden', !cards.length);
  }

  // ---- devices: one row each, grouped ----------------------------------------------------------------
  const lastProblem = (name) => lastEvents.find((e) => (e.kind === 'outage' || e.kind === 'blip') && e.device === name);
  const cls = (b) => (!b ? '' : b[1] === 0 ? 'ok' : b[1] / b[0] >= 0.5 ? 'bad' : 'warn');

  function renderDevices(p) {
    const groups = new Map();
    for (const d of p.devices.filter(visible)) {
      if (!groups.has(d.group)) groups.set(d.group, []);
      groups.get(d.group).push(d);
    }
    const order = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? 99 : i; };
    const names = [...groups.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    const head = `<div class="row head"><span>Status</span><span>Device</span><span>Last 60 minutes</span><span>Latency</span><span>Loss 1h</span><span>Uptime 24h</span><span class="last">Last problem</span></div>`;
    let html = '';
    for (const g of names) {
      const list = groups.get(g).sort((a, b) => (b.status === 'down') - (a.status === 'down') || b.critical - a.critical || a.name.localeCompare(b.name));
      const downN = list.filter((d) => d.status === 'down').length;
      html += `<section class="group"><h2>${esc(g)} <span class="n">${list.length}${downN ? `, ${downN} down` : ''}</span></h2>${head}`;
      for (const d of list) {
        const lat = d.pingMs ?? d.tcpMs;
        let st = STATUS[d.status] || d.status;
        if (d.status === 'down' && d.downSince) st = `Down ${dur(p.now - d.downSince)}`;
        const svc = d.port ? `, port ${d.port} <span class="${d.tcpOk === false ? 'svc-bad' : ''}">${d.tcpOk ? 'answering' : d.tcpOk === false ? 'not answering' : ''}</span>` : '';
        const ld = lastProblem(d.name);
        const lastTxt = ld ? `${when(ld.start)}, ${ld.kind === 'outage' ? `down ${dur(ld.duration ?? (p.now - ld.start))}` : 'missed a check'}` : 'No problems';
        const strip = d.strip.map((b, i) => `<i class="${cls(b)}" data-i="${i}" tabindex="-1"></i>`).join('');
        const loss = d.loss1h;
        const up = d.uptime24h;
        html += `<div class="row s-${d.status}${d.status === 'down' ? ' down' : ''}" data-ip="${esc(d.ip)}" data-name="${esc(d.name)}">
          <span class="st"><span class="shape"></span>${esc(st)}</span>
          <div class="who"><div class="name">${esc(d.name)}${d.critical ? '' : ' <span class="crit">non-critical</span>'}</div>
            <div class="where">${esc(d.ip)}${svc}, ${esc(d.location)}</div></div>
          <div class="strip-wrap"><div class="strip" aria-label="Last 60 minutes">${strip}</div><div class="axis"><span>60 min ago</span><span>now</span></div></div>
          <div class="stats">
            <span class="num" data-k="Latency">${lat == null ? '—' : `${lat.toFixed(1)} ms`}</span>
            <span class="num ${loss >= 5 ? 'bad' : loss >= 1 ? 'warn' : ''}" data-k="Loss 1h">${loss == null ? '—' : `${loss}%`}</span>
            <span class="num ${up != null && up < 98 ? 'bad' : up != null && up < 99.5 ? 'warn' : ''}" data-k="Uptime 24h">${up == null ? '—' : `${up}%`}</span>
          </div>
          <span class="last">${esc(lastTxt)}</span>
        </div>`;
      }
      html += '</section>';
    }
    $('groups').innerHTML = html || '<p class="empty">No devices match these filters.</p>';
  }

  // ---- event log --------------------------------------------------------------------------------------
  function renderEvents() {
    const list = lastEvents.filter((e) => state.kind === 'all' || e.kind === state.kind).slice(0, 400);
    $('events').innerHTML = list.map((e) => {
      const who = e.device ? esc(e.device) : e.devices ? esc(`${e.devices.length} devices: ${e.devices.join(', ')}`) : '';
      const len = e.kind === 'outage' ? (e.end != null ? `, ${dur(e.duration ?? 0)}` : ', still down') : e.kind === 'blip' ? `, ${dur(e.duration || 0)}` : '';
      return `<div class="ev"><div class="when">${when(e.start)}${len}</div>
        <div class="what"><span class="tag ${esc(e.kind)}">${KIND[e.kind] || esc(e.kind)}</span><span class="who">${who || esc(e.note)}</span></div>
        ${who && e.note ? `<div class="ev-note">${esc(e.note)}</div>` : ''}${e.location ? `<div class="ev-note">${esc(e.location)}</div>` : ''}</div>`;
    }).join('') || '<div class="empty">Nothing logged in this period.</div>';
  }

  // ---- polling ------------------------------------------------------------------------------------------
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const get = (u) => fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
      const [s, ev] = await Promise.all([get('/api/monitor/status'), get(`/api/monitor/events?days=${state.days}`)]);
      $('stale').classList.add('hidden');
      tz = s.timezone;
      applyTheme(s.theme);
      const off = !s.running;
      $('off').classList.toggle('hidden', !off);
      $('main').classList.toggle('hidden', off);
      if (off) { $('since').textContent = 'Off'; return; }
      last = s;
      lastEvents = ev;
      renderTop(s);
      renderIncidents(s);
      renderDevices(s);
      renderEvents();
    } catch {
      $('stale').classList.remove('hidden'); // keep the last data on screen
    } finally {
      busy = false;
    }
  }

  // ---- clock ---------------------------------------------------------------------------------------------
  setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: tz }); }, 1000);

  // ---- minute tooltip: "9:41 AM, 29 of 30 checks answered, avg 0.6 ms, max 1.2 ms" ----------------------------
  const tip = $('tip');
  function showTip(target, x, y) {
    const row = target.closest('.row');
    const d = last?.devices.find((v) => v.ip === row?.dataset.ip && v.name === row?.dataset.name);
    if (!d) { tip.style.display = 'none'; return; }
    const i = Number(target.dataset.i);
    const b = d.strip[i];
    const minute = (Math.floor(last.now / 60) - 59 + i) * 60;
    tip.innerHTML = b ? `<b>${hm(minute)}</b>, ${b[0] - b[1]} of ${b[0]} checks answered${b[2] != null ? `, avg ${b[2]} ms, max ${b[3]} ms` : ''}` : `<b>${hm(minute)}</b>, no data`;
    tip.style.display = 'block';
    tip.style.left = `${Math.max(8, Math.min(x - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, y - tip.offsetHeight - 10)}px`;
  }
  document.addEventListener('mousemove', (ev) => {
    if (ev.target.parentElement?.classList.contains('strip')) showTip(ev.target, ev.clientX, ev.target.getBoundingClientRect().top);
    else tip.style.display = 'none';
  });
  document.addEventListener('scroll', () => { tip.style.display = 'none'; }, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') tip.style.display = 'none'; });

  // ---- controls ----------------------------------------------------------------------------------------------
  function toggle(id, key) {
    const b = $(id);
    b.setAttribute('aria-pressed', String(state[key]));
    b.addEventListener('click', () => {
      state[key] = !state[key];
      keep(key, state[key]);
      b.setAttribute('aria-pressed', String(state[key]));
      if (last) { renderTop(last); renderIncidents(last); renderDevices(last); }
    });
  }
  toggle('critOnly', 'critOnly');
  toggle('hidePlugs', 'hidePlugs');
  for (const b of document.querySelectorAll('#kindSeg button')) {
    b.addEventListener('click', () => {
      state.kind = b.dataset.k;
      for (const x of document.querySelectorAll('#kindSeg button')) x.setAttribute('aria-pressed', String(x === b));
      renderEvents();
    });
  }
  for (const b of document.querySelectorAll('#daySeg button')) {
    b.addEventListener('click', () => {
      state.days = Number(b.dataset.d);
      for (const x of document.querySelectorAll('#daySeg button')) x.setAttribute('aria-pressed', String(x === b));
      tick();
    });
  }

  applyTheme('growpoint');
  // Logo follows Backstage's settings.
  fetch('/api/dashboard').then((r) => r.json()).then((d) => {
    $('logo').classList.toggle('hidden', d.display?.showLogo === false);
    $('logo').src = `/branding/logo?v=${d.display?.logoVersion || 0}`;
  }).catch(() => {});
  tick();
  setInterval(tick, 2000);
})();
