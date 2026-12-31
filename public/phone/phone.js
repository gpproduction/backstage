/* Phone app (/phone): the production director's view on an iPhone.
 *
 *   Now      what's live (timed like Backstage), what's next, level, stream, recording, service times.
 *            Which cards show, and their order, are set in Admin → Phone app.
 *   Chat     the production chat, sent as the phone's station (Director unless changed).
 *   Monitor  the Production Monitor's devices, grouped like the Monitor page.
 *
 * Reads the same live data as Backstage and Front of House over /ws, plus /api/monitor/status every
 * few seconds while the page is open. It only reads: nothing here talks to production gear.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'style') n.setAttribute('style', v);
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v); // onclick: () => …
      else if (v !== false && v != null) n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
    return n;
  };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  let state = null; // dashboard state: plan, live, display, phone settings
  let level = null; // Level meter (Open Sound Meter or Room Analyzer)
  let media = null; // HyperDeck and OBS
  let pp = null; // ProPresenter
  let mon = null; // Production Monitor status
  let monError = '';
  let bootId = null;
  let clockOffset = 0;
  const now = () => Date.now() + clockOffset;
  const tz = () => state?.display?.timezone;

  const fmtTime = (ms) => { try { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz() }); } catch { return new Date(ms).toLocaleTimeString(); } };
  const fmtDur = (sec) => {
    sec = Math.max(0, Math.round(sec));
    const hr = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return hr ? `${hr}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  };
  const ago = (sec) => (sec < 90 ? `${Math.max(1, Math.round(sec))} sec` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} hr`);
  const badge = (cls, text, dot = true) => h('span', { class: `badge ${cls}` }, dot ? h('i') : null, text);

  // ---- tabs (Apple HIG › Tab bars: always all three, filled icon on the selected one) ----------
  const TABS = { now: 'Service', team: 'Team', chat: 'Chat', monitor: 'Monitor' };
  // ?tab=chat or ?tab=monitor (a tapped notification) wins over the last tab used.
  const askedTab = new URLSearchParams(location.search).get('tab');
  let tab = TABS[askedTab] ? askedTab : TABS[store.get('backstage.phone.tab')] ? store.get('backstage.phone.tab') : 'now';
  function showTab(name) {
    tab = name;
    store.set('backstage.phone.tab', name);
    for (const b of document.querySelectorAll('nav.tabs button')) {
      const on = b.dataset.tab === name;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    for (const id of Object.keys(TABS)) $(`tab-${id}`).hidden = id !== name;
    $('title').textContent = TABS[name];
    $('main').scrollTop = 0;
    if (name === 'chat') { toBottom(); chat?.markRead(); } // newest message, like Messages; opening Chat clears its count
    if (name === 'monitor') pollMonitor();
  }
  for (const b of document.querySelectorAll('nav.tabs button')) {
    b.addEventListener('click', () => showTab(b.dataset.tab));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const ids = Object.keys(TABS);
      const next = ids[(ids.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
      showTab(next);
      document.querySelector(`nav.tabs button[data-tab="${next}"]`).focus();
    });
  }
  function setCount(id, n, label) {
    const el = $(id);
    el.textContent = n > 99 ? '99+' : String(n);
    el.classList.toggle('hidden', !n);
    el.closest('button').setAttribute('aria-label', n ? `${label}, ${n} ${label === 'Chat' ? 'new' : 'down'}` : label);
  }

  // Monitor tab: a red count for critical devices down; a small dot when only others are down.
  function setMonitorBadge(down) {
    const el = $('count-monitor');
    const crit = down.filter((d) => d.critical).length;
    const other = down.length - crit;
    el.classList.toggle('hidden', !down.length);
    el.classList.toggle('minor', !crit && other > 0);
    el.textContent = crit ? (crit > 99 ? '99+' : String(crit)) : '';
    const parts = [crit ? `${crit} critical down` : '', other ? `${other} other ${other === 1 ? 'device' : 'devices'} down` : ''].filter(Boolean);
    el.closest('button').setAttribute('aria-label', parts.length ? `Monitor, ${parts.join(' and ')}` : 'Monitor');
  }

  // ---- the plan: current item, its section, next ------------------------------------------------
  const items = () => state?.plan?.items || [];
  const normalise = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // Same match as Backstage: ProPresenter's presentation name against the plan's item titles.
  function ppItemId() {
    const active = normalise(pp?.activePresentation);
    if (!active) return null;
    const c = items().filter((i) => i.type !== 'header').map((i) => ({ id: i.id, t: normalise(i.title) })).filter((i) => i.t);
    return (c.find((i) => i.t === active) || c.find((i) => Math.min(i.t.length, active.length) >= 4 && (active.includes(i.t) || i.t.includes(active))))?.id || null;
  }
  const live = () => state?.live;
  const recording = () => Boolean(live()?.recording); // test runs are timed too, as on Backstage
  // Seconds an item has run in the shown service (with the running part), as on Backstage.
  function actual(item) {
    const l = live();
    let secs = l?.actuals?.[item.id] || 0;
    if (l?.recording && l.currentItemId === item.id) secs += Math.max(0, (now() - l.currentStartedAt) / 1000);
    return secs;
  }
  function currentId() { return live()?.recording ? live().currentItemId : ppItemId(); }
  function sectionOf(idx) {
    const list = items();
    let hd = idx;
    while (hd >= 0 && list[hd].type !== 'header') hd -= 1;
    const members = [];
    for (let j = hd + 1; j < list.length && list[j].type !== 'header'; j += 1) members.push(list[j]);
    return { title: hd >= 0 ? list[hd].title : null, members };
  }
  function leaders(item) {
    const ls = item.leaders || [];
    const first = (l) => {
      const short = l.short || String(l.name || '').trim().split(/\s+/)[0];
      return l.prefix && state?.display?.showPrefixes !== false ? `${l.prefix} ${short}` : short;
    };
    return ls.length ? ls.map(first).join(' & ') : item.leader || '';
  }
  const times = () => (state?.plan?.times || []).filter((t) => t.type === 'service' || t.type === 'rehearsal');
  const label = (t) => t.name || (t.type === 'service' ? `${fmtTime(Date.parse(t.startsAt))} service` : 'Rehearsal');

  // ---- Now: one function per card, in the order Admin sets --------------------------------------
  const CARDS = {
    problems() {
      const down = (mon?.devices || []).filter((d) => d.status === 'down');
      return down.map((d) => h('div', { class: 'alert', role: 'status' }, badge('b-warn', 'Down'),
        h('div', {}, h('b', {}, `${d.name} not answering`),
          h('div', { class: 's' }, [d.downSince ? `for ${ago(mon.now - d.downSince)}` : '', d.lastOk ? `last seen ${fmtTime(d.lastOk * 1000)}` : ''].filter(Boolean).join(', ')))));
    },
    current() {
      const list = items();
      const id = currentId();
      const idx = list.findIndex((i) => i.id === id);
      if (idx < 0) {
        // Nothing live: say what's coming instead.
        const t = times();
        const cur = t.find((x) => Date.parse(x.startsAt) <= now() && now() < Date.parse(x.endsAt));
        const next = t.find((x) => Date.parse(x.startsAt) > now());
        const big = cur ? `${label(cur)} in progress` : next ? `${label(next)} starts in ${fmtDur((Date.parse(next.startsAt) - now()) / 1000)}` : state?.plan ? 'No service time coming up' : 'No plan on Backstage';
        return h('div', { class: 'panel waiting' }, h('span', { class: 'caps' }, 'Current item'),
          h('div', { class: 'big num' }, big),
          h('div', { class: 's' }, 'The live item shows here once ProPresenter is on an item from the plan.'));
      }
      const item = list[idx];
      const rec = recording();
      const secs = rec ? actual(item) : 0;
      const over = rec && item.length && secs > item.length;
      const sec = sectionOf(idx);
      const secSecs = sec.members.reduce((a, i) => a + actual(i), 0);
      const secPlan = sec.members.reduce((a, i) => a + (i.length || 0), 0);
      const who = [leaders(item), item.key ? `key of ${item.key}` : ''].filter(Boolean).join(', ');
      return h('div', { class: `panel live${over ? ' over' : ''}` },
        h('div', { class: 'row-between' }, h('span', { class: 'caps' }, 'Current item'),
          live()?.test ? badge('b-warn', 'Test') : rec ? badge('b-live', 'Live') : badge('b-n', 'ProPresenter', false)),
        h('div', { class: 'item' }, item.title),
        who ? h('div', { class: 'who' }, who) : null,
        rec
          ? h('div', { class: 'clockrow' }, h('span', { class: 'el', id: 'el' }, fmtDur(secs)), item.length ? h('span', { class: 'of' }, `of ${fmtDur(item.length)}`) : null)
          : item.length ? h('div', { class: 'clockrow' }, h('span', { class: 'of' }, `${fmtDur(item.length)} planned. Timing starts when the service does.`)) : null,
        rec && item.length ? h('div', { class: 'meter' }, h('i', { style: `width:${Math.min(100, (secs / item.length) * 100).toFixed(1)}%` })) : null,
        sec.title && rec ? h('div', { class: `section-row${secPlan && secSecs > secPlan ? ' over' : ''}` }, h('span', {}, sec.title),
          h('span', {}, h('b', {}, fmtDur(secSecs)), secPlan ? ` of ${fmtDur(secPlan)}` : '')) : null);
    },
    next() {
      const list = items();
      const idx = list.findIndex((i) => i.id === currentId());
      const nextItem = list.slice(idx + 1).find((i) => i.type !== 'header' && (idx >= 0 || i.position === 'during'));
      if (!nextItem) return null;
      const who = leaders(nextItem);
      return h('div', { class: 'panel next row-between' },
        h('div', { style: 'min-width:0' }, h('span', { class: 'caps' }, 'Next'), h('div', { class: 't' }, nextItem.title)),
        h('div', { class: 'm' }, who || '', who && nextItem.length ? h('br') : null, nextItem.length ? fmtDur(nextItem.length) : ''));
    },
    level() {
      const o = level || {};
      const on = o.connected && o.spl != null;
      const v = o.leq ?? o.spl;
      const cls = v == null ? '' : v >= o.alarm ? 'lvl-alarm' : v >= o.warn ? 'lvl-warn' : 'lvl-ok';
      return tile('Level',
        on ? h('div', { class: `v ${cls}` }, (v ?? 0).toFixed(1), h('small', {}, `dB(${o.curve || 'A'})`))
          : h('div', { class: 'v word' }, o.enabled ? (o.connected ? 'No signal' : 'Waiting') : 'Off'),
        h('div', { class: 's' }, on ? `Leq ${o.leqMinutes || 15} min. Now ${o.spl.toFixed(1)}` : o.label || 'Level meter'));
    },
    sofar() {
      const during = items().filter((i) => i.type !== 'header' && i.position === 'during');
      const secs = during.reduce((a, i) => a + actual(i), 0);
      const plan = during.reduce((a, i) => a + (i.length || 0), 0);
      const started = secs > 0 || recording();
      return tile('Service so far',
        started ? h('div', { class: `v${plan && secs > plan ? ' over' : ''}` }, fmtDur(secs)) : h('div', { class: 'v word' }, 'Not started'),
        plan ? h('div', { class: 's' }, `of ${fmtDur(plan)} planned`) : null);
    },
    stream() {
      const o = media?.obs;
      const tc = (t) => (t ? t.split('.')[0].replace(/^00:/, '') : '');
      if (!o?.enabled) return tile('Stream', h('div', { class: 'v word' }, 'Not set up'), h('div', { class: 's' }, 'OBS is off in Admin'));
      if (!o.connected) return tile('Stream', h('div', {}, badge('b-bad', 'OBS offline')));
      const st = o.stream || {};
      return tile('Stream',
        h('div', {}, st.reconnecting ? badge('b-warn', 'Reconnecting') : st.active ? badge('b-live', 'Live') : badge('b-n', 'Off', false)),
        st.active || st.reconnecting ? h('div', { class: 'tc' }, tc(st.timecode)) : null);
    },
    recording() {
      const hd = media?.hyperdeck;
      if (!hd?.enabled) return tile('HyperDeck', h('div', { class: 'v word' }, 'Not set up'), h('div', { class: 's' }, 'HyperDeck is off in Admin'));
      return tile('HyperDeck',
        h('div', {}, !hd.connected ? badge('b-bad', 'Offline') : hd.status === 'record' ? badge('b-live', 'Recording') : badge('b-n', hd.status === 'play' ? 'Playing' : 'Stopped', false)),
        hd.connected && hd.timecode ? h('div', { class: 'tc' }, hd.timecode) : null);
    },
    obsrecord() {
      const o = media?.obs;
      const tc = (t) => (t ? t.split('.')[0].replace(/^00:/, '') : '');
      if (!o?.enabled) return tile('OBS record', h('div', { class: 'v word' }, 'Not set up'), h('div', { class: 's' }, 'OBS is off in Admin'));
      if (!o.connected) return tile('OBS record', h('div', {}, badge('b-bad', 'OBS offline')));
      const r = o.record || {};
      return tile('OBS record',
        h('div', {}, r.paused ? badge('b-warn', 'Paused') : r.active ? badge('b-live', 'Recording') : badge('b-n', 'Off', false)),
        r.active ? h('div', { class: 'tc' }, tc(r.timecode)) : null);
    },
    order() {
      // The same layout as Backstage TV and Front of House: section names as plain text with their
      // time; each item's title and key, who leads it in its own column, and "2:14 / 4:30".
      const list = items();
      if (!list.length) return null;
      const cur = currentId();
      const rec = recording();
      const rows = [];
      list.forEach((i, n) => {
        if (i.type === 'header') {
          const members = [];
          for (let j = n + 1; j < list.length && list[j].type !== 'header'; j += 1) members.push(list[j]);
          const planned = members.reduce((a, m) => a + (m.length || 0), 0);
          const done = members.reduce((a, m) => a + actual(m), 0);
          const live = rec && members.some((m) => m.id === cur);
          rows.push(h('li', { class: 'hd' }, h('span', {}, i.title),
            h('span', { class: 'tm' }, done || live
              ? [h('b', { class: planned && done > planned ? 'over' : 'under' }, fmtDur(done)), planned ? ` of ${fmtDur(planned)}` : '']
              : planned ? fmtDur(planned) : '')));
          return;
        }
        const secs = actual(i);
        const isLive = rec && i.id === cur;
        const over = Boolean(i.length && secs > i.length);
        const who = leaders(i);
        rows.push(h('li', { class: [i.id === cur ? 'now' : '', i.position && i.position !== 'during' ? 'prepost' : ''].join(' ').trim() },
          h('span', { class: 'main' },
            h('span', { class: 'title' }, i.title, i.key ? h('span', { class: 'key' }, i.key) : null)),
          h('span', { class: 'lead' }, who),
          h('span', { class: 'tm' }, secs || isLive
            ? [h('b', { class: isLive ? (over ? 'live over' : 'live') : over ? 'over' : 'under' }, fmtDur(secs)), i.length ? ` / ${fmtDur(i.length)}` : '']
            : i.length ? fmtDur(i.length) : '')));
      });
      return h('div', { class: 'panel' }, h('span', { class: 'caps' }, 'Order of service'), h('ol', { class: 'order' }, rows));
    },
    times() {
      const t = times();
      if (!t.length) return null;
      const cur = t.find((x) => Date.parse(x.startsAt) <= now() && now() < Date.parse(x.endsAt));
      const next = t.find((x) => Date.parse(x.startsAt) > now());
      const day = (iso) => { try { return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', timeZone: tz() }); } catch { return ''; } };
      const soon = (x) => (Date.parse(x.startsAt) - now() < 12 * 3600_000 ? fmtTime(Date.parse(x.startsAt)) : `${day(x.startsAt)} ${fmtTime(Date.parse(x.startsAt))}`);
      return h('div', { class: 'panel service row-between' },
        h('div', {}, h('span', { class: 'caps' }, cur ? `This ${cur.type === 'service' ? 'service' : 'rehearsal'}` : 'Now'),
          h('div', { class: 'v' }, cur ? `Ends ${fmtTime(Date.parse(cur.endsAt))}` : 'Nothing on')),
        next ? h('div', { style: 'text-align:right' }, h('span', { class: 'caps' }, `Next ${next.type === 'service' ? 'service' : 'rehearsal'}`), h('div', { class: 'v' }, soon(next))) : null);
    },
  };
  function tile(name, ...kids) { return h('div', { class: 'panel tile' }, h('span', { class: 'caps' }, name), ...kids); }
  const TILES = new Set(['level', 'sofar', 'stream', 'recording', 'obsrecord']);

  function renderNow() {
    if (!state) return;
    const cards = (state.phone?.cards || []).filter((c) => c.show);
    const out = [];
    let pair = null; // tiles next to each other go two across
    for (const c of cards) {
      const node = CARDS[c.id]?.();
      if (!node || (Array.isArray(node) && !node.length)) continue;
      if (TILES.has(c.id)) {
        if (!pair) { pair = h('div', { class: 'grid' }); out.push(pair); }
        pair.append(node);
        continue;
      }
      pair = null;
      out.push(...[node].flat());
    }
    if (!out.length) out.push(h('p', { class: 'empty' }, 'Nothing is turned on for this tab. Choose cards in Admin → Phone app.'));
    $('now').replaceChildren(...out);
  }

  // ---- Team: the same people, mics and IEMs as Backstage TV ---------------------------------------
  const initials = (name) => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const hasPhoto = (url) => url && /^https:\/\//.test(url) && !/no_photo|default|placeholder/i.test(url);
  // "IEM 3" already says it's an IEM, "VOX 1" a mic: skip the little label then (as Backstage TV).
  const namesItself = (label, name) => (label === 'IEM' ? /\biem\b/i : /\b(vox|hh|mic|headset|lav)/i).test(name || '');
  function avatar(m) {
    if (!hasPhoto(m.photo)) return h('div', { class: 'avatar' }, initials(m.name));
    const img = h('img', { class: 'avatar', src: m.photo, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.onerror = () => img.replaceWith(h('div', { class: 'avatar' }, initials(m.name)));
    return img;
  }
  function devChip(label, dev, mismatch) {
    if (!dev) return null;
    return h('span', { class: `dchip${mismatch ? ' mismatch' : ''}` },
      label && !namesItself(label, dev.name) ? h('span', { class: 'k' }, label) : null, dev.name);
  }
  function renderTeam() {
    const box = $('team');
    if (!state) { box.replaceChildren(h('p', { class: 'empty' }, 'Loading…')); return; }
    if (!state.plan) { box.replaceChildren(h('p', { class: 'empty' }, state.pco?.error || 'Waiting for Planning Center.')); return; }
    const teams = (state.teams || []).filter((t) => t.members?.length);
    if (!teams.length) { box.replaceChildren(h('p', { class: 'empty' }, 'No one to show yet. Assign mics and IEMs, or tick Show for people in Admin.')); return; }
    const people = teams.flatMap((t) => t.members);
    const arrived = people.filter((m) => m.arrivedAt).length;
    const mixups = people.filter((m) => m.mismatch).length;
    const out = [h('div', { class: 'panel summary row-between' },
      h('div', {}, h('span', { class: 'caps' }, 'This service'), h('b', {}, `${people.length} ${people.length === 1 ? 'person' : 'people'}`)),
      state.unifi?.enabled || arrived ? badge(arrived === people.length ? 'b-ok' : 'b-n', `${arrived} arrived`) : null)];
    if (mixups) out.push(h('p', { class: 'note warn' }, `${mixups === 1 ? 'One person has' : `${mixups} people have`} a mic and IEM that aren’t a pair. They’re marked in yellow.`));
    const showPrefix = state.display?.showPrefixes !== false;
    for (const t of teams) {
      out.push(h('div', { class: 'group' }, h('span', { class: 'caps' }, t.name), h('div', { class: 'rows' }, t.members.map((m) => {
        const tags = [
          m.arrivedAt ? h('span', { class: 'arrived-tag' }, `Arrived ${fmtTime(m.arrivedAt)}`) : null,
          m.status === 'U' ? h('span', { class: 'unconf-tag' }, 'Unconfirmed') : null,
        ].filter(Boolean);
        return h('div', { class: `person${m.arrivedAt ? ' arrived' : ''}` }, avatar(m),
          h('div', { class: 'who' },
            h('span', { class: 'name' }, m.prefix && showPrefix ? `${m.prefix} ${m.name}` : m.name),
            h('span', { class: 'pos' }, ...tags, (m.positions || []).join(', ')),
            h('div', { class: 'dchips' }, devChip('Mic', m.mic, m.mismatch), devChip('IEM', m.iem, m.mismatch), devChip('', m.other))));
      }))));
    }
    box.replaceChildren(...out);
  }

  // ---- Monitor ------------------------------------------------------------------------------------
  const GROUP_ORDER = ['Video', 'Control', 'Audio', 'Computers', 'Smart Plugs']; // same as the Monitor page
  function renderMonitor() {
    const box = $('monitor');
    const down = (mon?.devices || []).filter((d) => d.status === 'down');
    setMonitorBadge(down);
    if (monError) { box.replaceChildren(h('p', { class: 'empty' }, monError)); return; }
    if (!mon) { box.replaceChildren(h('p', { class: 'empty' }, 'Loading…')); return; }
    if (!mon.running) { // same test as the Monitor page (the demo runs it while it's switched off)
      box.replaceChildren(h('p', { class: 'empty' }, 'The Production Monitor is off. Turn it on in Admin → Production Monitor.'));
      return;
    }
    const devs = mon.devices.filter((d) => d.status !== 'unmonitored');
    const showAll = state?.phone?.monitorAll !== false;
    const shown = showAll ? devs : devs.filter((d) => d.status !== 'up');
    const answering = devs.filter((d) => d.status !== 'down').length;
    const out = [h('div', { class: 'panel summary row-between' },
      h('div', {}, h('span', { class: 'caps' }, 'Production Monitor'), h('b', {}, `${answering} of ${devs.length} answering`)),
      down.length ? badge('b-warn', `${down.length} down`) : badge('b-ok', 'All OK'))];
    const groups = new Map();
    for (const d of shown) { if (!groups.has(d.group)) groups.set(d.group, []); groups.get(d.group).push(d); }
    const order = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? 99 : i; };
    for (const g of [...groups.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b))) {
      const list = groups.get(g).sort((a, b) => (b.status === 'down') - (a.status === 'down') || b.critical - a.critical || a.name.localeCompare(b.name));
      out.push(h('div', { class: 'group' }, h('span', { class: 'caps' }, g), h('div', { class: 'rows' }, list.map((d) => {
        const ms = d.pingMs ?? d.tcpMs;
        const st = d.status === 'down' ? badge('b-warn', 'Down') : d.status === 'blip' ? badge('b-warn', 'Blip') : badge('b-ok', 'OK');
        const right = d.status === 'down' && d.downSince ? ago(mon.now - d.downSince) : ms != null ? `${Math.round(ms)} ms` : '';
        const sub = d.status === 'down' && d.lastOk ? `last seen ${fmtTime(d.lastOk * 1000)}` : d.location || '';
        return h('div', { class: 'dev' }, h('div', { class: 'n' }, d.name, sub ? h('small', {}, sub) : null), h('span', { class: 'r' }, right), st);
      }))));
    }
    if (!showAll && !groups.size) out.push(h('p', { class: 'empty' }, 'Everything is answering.'));
    box.replaceChildren(...out);
  }
  let monTimer = null;
  async function pollMonitor() {
    clearTimeout(monTimer);
    try {
      const res = await fetch('/api/monitor/status', { cache: 'no-store' });
      if (!res.ok) throw new Error(`Backstage answered ${res.status}`);
      mon = await res.json();
      monError = '';
    } catch (e) {
      monError = `Can't reach the Production Monitor right now (${e.message}).`;
    }
    renderMonitor();
    if (tab === 'now') renderNow();
    // Every 3 seconds while open on screen; once a minute in the background.
    monTimer = setTimeout(pollMonitor, document.hidden ? 60_000 : 3000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollMonitor(); });

  // ---- Chat: the shared panel, as the phone's station -----------------------------------------------
  let chat = null;
  let chatStation = null;
  let chatState = null;
  function toBottom() { requestAnimationFrame(() => { $('main').scrollTop = $('main').scrollHeight; }); }
  // Typing in chat: the keyboard takes the tab bar's place, so the box sits on the keyboard.
  document.addEventListener('focusin', (e) => { if (e.target.closest?.('#chat .chat-compose')) document.documentElement.classList.add('chat-typing'); });
  document.addEventListener('focusout', (e) => { if (e.target.closest?.('#chat .chat-compose')) setTimeout(() => {
    if (document.activeElement?.closest?.('#chat .chat-compose')) return;
    const m = $('main');
    const atEnd = m.scrollHeight - m.scrollTop - m.clientHeight < 60;
    document.documentElement.classList.remove('chat-typing');
    if (atEnd) toBottom(); // the tab bar is back: keep the newest message above the box
  }, 200); });

  function mountChat() {
    const station = state?.phone?.station || 'Director';
    if (chat && station === chatStation) return;
    chatStation = station;
    $('chat').replaceChildren();
    chat = window.Chat.mount($('chat'), {
      station, pickStation: false, storageKey: 'backstage.phone.station',
      scroller: () => $('main'),
      viewing: () => tab === 'chat' && document.visibilityState === 'visible',
      onNewAtEnd: () => { if (tab === 'chat') toBottom(); },
      time: (ms) => fmtTime(ms),
      onUnread: (n) => setCount('count-chat', n, 'Chat'),
    });
    if (chatState) chat.update(chatState);
  }

  // Clear messages: takes them off every screen (Front of House, Camera Control, the chat page).
  // History keeps them. Uses the same admin sign-in as sending.
  function renderClear() {
    const has = Boolean(chatState?.enabled && chatState.messages?.length);
    $('chat-clear').disabled = !has;
    $('chat-clear').classList.toggle('hidden', !chatState?.enabled);
  }
  $('chat-clear').addEventListener('click', async () => {
    const note = $('chat-note');
    if (!confirm('Clear the messages off every screen? History keeps them.')) return;
    $('chat-clear').disabled = true;
    try {
      const res = await fetch('/api/admin/chat/clear', { method: 'POST' });
      if (res.status === 401) throw new Error('Sign in with the admin password below, then tap Clear messages again.');
      if (!res.ok) throw new Error(`That didn’t clear (error ${res.status}). Check that Backstage is running, then try again.`);
      note.textContent = 'Cleared. History still has the messages.';
      note.className = 'chat-note';
    } catch (err) {
      note.textContent = err.message.includes('fetch') ? 'Backstage didn’t answer. Check the Wi-Fi, then try again.' : err.message;
      note.className = 'chat-note error';
      if (/Sign in/.test(err.message)) chat?.setSignedIn?.(false);
    } finally {
      renderClear();
      clearTimeout(renderClear.t);
      renderClear.t = setTimeout(() => { note.textContent = ''; }, 6000);
    }
  });

  // ---- Settings: Admin → Phone app, right here ------------------------------------------------------
  // Every change saves straight away (needs the admin sign-in, the same one as chat). Cards can be
  // dragged into order with a finger or a mouse by their handle, or moved with the arrow keys.
  const CARD_INFO = {
    problems: ['Problems', 'Anything the Production Monitor says is down, across the top'],
    current: ['Current item', 'The live item and how long it has run against its plan'],
    next: ['Next item', 'What comes next, who leads it and its planned length'],
    level: ['Sound level', 'Leq and the live reading'],
    sofar: ['Service so far', 'Time since the service started, against the plan'],
    stream: ['Stream', 'OBS stream status and time'],
    recording: ['HyperDeck', 'Recording status and timecode'],
    obsrecord: ['OBS record', 'OBS recording status and time'],
    order: ['Order of service', 'The whole order with each item’s time, under the cards'],
    times: ['Service times', 'When this service ends and the next one starts'],
  };
  const sheet = $('settings');
  const sheetBody = $('settings-body');
  let draft = null; // { station, cards, monitorAll } being edited
  let signedIn = null;
  let saveTimer = null;
  let saving = Promise.resolve();
  let lastFocus = null;

  function sheetNote(text, error = false) {
    const n = $('settings-note');
    if (!n) return;
    n.textContent = text;
    n.className = `sheet-note${error ? ' error' : ''}`;
  }
  async function checkSignIn() {
    try { signedIn = Boolean((await (await fetch('/api/auth/status')).json()).signedIn); } catch { signedIn = null; }
  }
  async function openSettings() {
    lastFocus = document.activeElement;
    const p = state?.phone || {};
    draft = {
      station: p.station || 'Director',
      cards: (p.cards || []).filter((c) => CARD_INFO[c.id]).map((c) => ({ id: c.id, show: c.show !== false })),
      monitorAll: p.monitorAll !== false,
    };
    sheet.hidden = false;
    document.documentElement.classList.add('sheet-open');
    renderSettings();
    await checkSignIn();
    await loadPush();
    if (!mon?.devices) await pollMonitor(); // the device list for notifications
    renderSettings();
    $('settings-done').focus();
  }
  function closeSettings() {
    clearTimeout(saveTimer);
    if (saveTimer) { saveTimer = null; save(); }
    sheet.hidden = true;
    document.documentElement.classList.remove('sheet-open');
    lastFocus?.focus?.();
  }
  // ---- History: each item's recorded time and average level (Admin, History on the phone) ----
  // Opens on this service when it has been recorded (or is being recorded now), else the latest.
  const hsheet = $('history');
  const hbody = $('history-body');
  const hist = { plans: null, planId: null, time: null, detail: null, error: null, lastFocus: null };
  async function openHistory() {
    hist.lastFocus = document.activeElement;
    Object.assign(hist, { plans: null, detail: null, error: null });
    hsheet.hidden = false;
    document.documentElement.classList.add('sheet-open');
    renderHistory();
    $('history-done').focus();
    await loadHistoryList();
  }
  function closeHistory() {
    hsheet.hidden = true;
    document.documentElement.classList.remove('sheet-open');
    hist.lastFocus?.focus?.();
  }
  $('history-btn').addEventListener('click', openHistory);
  $('history-done').addEventListener('click', closeHistory);
  hsheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHistory(); });

  async function histFetch(url) {
    const res = await fetch(url);
    if (res.status === 401) { signedIn = false; throw Object.assign(new Error('Sign in to see the history.'), { signin: true }); }
    if (!res.ok) throw new Error(`Backstage couldn’t load the history (error ${res.status}). Try again in a moment.`);
    return res.json();
  }
  async function loadHistoryList() {
    try {
      // Trends over the last four weeks: enough to see a habit, short enough for a phone.
      const list = await histFetch('/api/admin/history?weeks=4');
      hist.plans = list.plans || [];
      hist.trends = list.trends || null;
      signedIn = true;
      const cur = state?.plan?.id;
      if (!hist.plans.some((p) => p.planId === hist.planId)) hist.planId = hist.plans.some((p) => p.planId === cur) ? cur : hist.plans[0]?.planId || null;
      hist.error = null;
      await loadHistoryDetail();
    } catch (err) { hist.error = err; renderHistory(); }
  }
  async function loadHistoryDetail() {
    hist.detail = null;
    renderHistory();
    if (!hist.planId) return;
    try {
      hist.detail = await histFetch(`/api/admin/history/${encodeURIComponent(hist.planId)}`);
      const svcs = hist.detail.services || [];
      // The service time running now, else the last one with anything recorded.
      const live = state?.plan?.id === hist.planId ? state?.live?.planTimeId : null;
      if (!svcs.some((x) => x.planTimeId === hist.time)) hist.time = (svcs.find((x) => x.planTimeId === live) || [...svcs].reverse().find((x) => x.actual > 0) || svcs[0])?.planTimeId || null;
      hist.error = null;
    } catch (err) { hist.error = err; }
    renderHistory();
  }

  function histSignIn() {
    const pw = h('input', { type: 'password', placeholder: 'Admin password', autocomplete: 'current-password', 'aria-label': 'Admin password' });
    const go = h('button', { type: 'submit', class: 'primary-btn' }, 'Sign in');
    const msg = h('p', { class: 'sheet-note', role: 'status' });
    const form = h('form', { class: 'group signin' },
      h('p', { class: 'help' }, 'The history needs the admin password. It’s the same sign-in as chat and Settings, and lasts 30 days.'),
      h('div', { class: 'row-input' }, h('input', { type: 'text', name: 'username', value: 'admin', autocomplete: 'username', hidden: true }), pw, go), msg);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      go.disabled = true;
      try {
        const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
        if (res.status === 401) throw new Error('That password isn’t right. Check it and try again.');
        if (res.status === 429) throw new Error('Too many tries. Wait a few minutes, then try again.');
        if (!res.ok) throw new Error(`Signing in didn’t work (error ${res.status}). Try again.`);
        signedIn = true;
        chat?.setSignedIn?.(true);
        hist.error = null;
        renderHistory();
        await loadHistoryList();
      } catch (err) {
        msg.textContent = /fetch|network/i.test(err.message) ? 'Backstage didn’t answer. Check the connection, then try again.' : err.message;
        msg.className = 'sheet-note error';
      } finally { go.disabled = false; }
    });
    setTimeout(() => pw.focus(), 50);
    return form;
  }

  // 9m 41s, 1h 2m, 3s; and a difference from plan with its colour class.
  const histDur = (secs) => {
    secs = Math.round(Math.abs(secs || 0));
    const hh = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), x = secs % 60;
    return hh ? `${hh}h ${m}m${x ? ` ${x}s` : ''}` : m ? `${m}m${x ? ` ${x}s` : ''}` : `${x}s`;
  };
  const histDiff = (secs) => (secs > 0 ? `+${histDur(secs)}` : secs < 0 ? `−${histDur(secs)}` : 'On time');
  const histDiffCls = (secs) => (secs > 0 ? 'long' : secs < 0 ? 'short' : 'even');

  function renderHistory() {
    if (hsheet.hidden) return;
    const note = (text, error = false) => h('p', { class: `sheet-note${error ? ' error' : ''}`, role: 'status' }, text);
    if (hist.error?.signin) { hbody.replaceChildren(histSignIn()); return; }
    if (hist.error && !hist.plans) {
      hbody.replaceChildren(note(/fetch|network/i.test(hist.error.message) ? 'Backstage didn’t answer, so the history didn’t load. Check the connection, then try again.' : hist.error.message, true),
        h('div', { class: 'test-row' }, h('button', { type: 'button', class: 'plain-btn', onclick: loadHistoryList }, 'Try again')));
      return;
    }
    if (!hist.plans) { hbody.replaceChildren(note('Loading the history…')); return; }
    if (!hist.plans.length) {
      hbody.replaceChildren(note('No services have been recorded yet. Backstage saves each item’s time and sound level while a service runs in ProPresenter.'));
      return;
    }
    const cur = state?.plan?.id;
    const parts = [];
    // Which service
    const pick = h('select', { class: 'h-pick', 'aria-label': 'Service', onchange: (e) => { hist.planId = e.target.value; hist.time = null; loadHistoryDetail(); } },
      ...hist.plans.map((p) => h('option', { value: p.planId, selected: p.planId === hist.planId },
        `${p.planId === cur ? 'This service, ' : ''}${p.dates}${p.serviceTypeName ? `, ${p.serviceTypeName}` : ''}`)));
    parts.push(pick);
    const d = hist.detail;
    if (!d) { parts.push(note(hist.error ? hist.error.message : 'Loading this service…', Boolean(hist.error))); hbody.replaceChildren(...parts); return; }
    const svcs = d.services || [];
    const s = svcs.find((x) => x.planTimeId === hist.time) || svcs[0];
    // Which service time, when there's more than one
    if (svcs.length > 1) {
      parts.push(h('div', { class: 'h-times', role: 'tablist', 'aria-label': 'Service time' }, ...svcs.map((x) =>
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(x === s), onclick: () => { hist.time = x.planTimeId; renderHistory(); } }, x.label))));
    }
    if (!s) { parts.push(note('Nothing was recorded for this service.')); hbody.replaceChildren(...parts); return; }
    // The recap, laid out like Admin's: tiles, then a row per item with a bar of planned against actual.
    const so = s.sound, pt = s.planTimeId;
    const items = (d.items || []).filter((i) => i.type !== 'header' || i.section?.items);
    const timed = items.filter((i) => i.type !== 'header' && i.length && i.actual?.[pt]).map((i) => ({ i, delta: i.actual[pt] - i.length }));
    const longest = timed.filter((x) => x.delta > 0).sort((x, y) => y.delta - x.delta)[0];
    const earliest = timed.filter((x) => x.delta < 0).sort((x, y) => x.delta - y.delta)[0];
    const tile = (label, big, cls, sub) => h('div', { class: 'h-tile' },
      h('span', { class: 'h-tl' }, label), h('span', { class: `h-big ${cls || ''}` }, big), sub ? h('span', { class: 'h-ts' }, sub) : null);
    const peakCls = (v) => (v == null || !so ? '' : so.alarm != null && v >= so.alarm ? 'loud' : so.warn != null && v >= so.warn ? 'warn' : '');
    parts.push(h('div', { class: 'h-tiles' },
      tile('Service', s.actual ? histDur(s.actual) : 'Not started', '',
        s.actual && s.delta != null && s.planned ? h('span', {}, h('span', { class: `h-diff ${histDiffCls(s.delta)}` }, histDiff(s.delta)), ` against ${histDur(s.planned)}`) : null),
      longest ? tile('Ran longest', histDiff(longest.delta), 'long', longest.i.title) : tile('Ran longest', 'Nothing', 'none', 'Every item finished on time or early.'),
      earliest ? tile('Finished earliest', histDiff(earliest.delta), 'short', earliest.i.title) : null,
      so ? tile('Sound', `${so.leq.toFixed(1)} dB`, peakCls(so.leq), `Peak ${so.peak != null ? so.peak.toFixed(1) : 'not recorded'}, ${so.overWarnMin} min over amber, ${so.overAlarmMin} over red`) : null));
    const part = { pre: 'Pre', during: 'During', post: 'Post' };
    const bar = (planned, actual) => {
      const base = (Math.min(planned, actual) / Math.max(planned, actual)) * 100;
      return h('span', { class: 'h-bar', 'aria-hidden': 'true' }, h('span', { class: 'on', style: `width:${base}%` }),
        h('span', { class: actual > planned ? 'long' : 'short', style: `width:${100 - base}%` }));
    };
    const levels = (x) => (x ? h('span', { class: 'h-lv' }, x.peak != null ? h('span', { class: peakCls(x.peak) }, `Peak ${x.peak.toFixed(1)}`) : null, x.peak != null ? ', ' : '', `avg ${x.leq.toFixed(1)}`) : null);
    const itemRow = (i) => {
      const a = i.actual?.[pt] || 0, delta = a && i.length ? a - i.length : null;
      return h('li', { class: i.position !== 'during' ? 'outside' : '' },
        h('div', { class: 'h-r1' },
          part[i.position] ? h('span', { class: `h-part ${i.position}` }, part[i.position]) : null,
          h('span', { class: 't' }, i.title),
          h('span', { class: 'h-time' }, a ? histDur(a) : (hist.planId === cur ? 'Not yet' : 'Didn’t run'))),
        a && i.length ? bar(i.length, a) : null,
        h('div', { class: 'h-r3' },
          h('span', {}, i.length ? `Planned ${histDur(i.length)}` : '', delta != null ? ', ' : '', delta != null ? h('span', { class: `h-diff ${histDiffCls(delta)}` }, histDiff(delta)) : null),
          levels(i.sound?.[pt])));
    };
    let g = null;
    const flush = () => { if (g?.rows.length) parts.push(h('ul', { class: 'group h-items' }, ...g.rows.map(itemRow))); };
    for (const i of items) {
      if (i.type === 'header') {
        flush(); g = { rows: [] };
        const st = i.section.actual?.[pt] || 0, ss = i.section.sound?.[pt];
        parts.push(h('div', { class: 'h-section' }, h('span', {}, i.title),
          h('span', { class: 'h-sv' }, st ? histDur(st) : '', ss ? h('span', { class: 'h-lv' }, `, avg ${ss.leq.toFixed(1)} dB`) : null)));
      } else { if (!g) g = { rows: [] }; g.rows.push(i); }
    }
    flush();
    parts.push(h('p', { class: 'help' }, 'Each bar compares the planned time with the actual time: blue is planned time used, red is time past plan, and green is planned time left over. Peak and avg are the sound level in dB while the item was live in ProPresenter.'));
    // Trends: recurring items (not songs) over recent weeks, each week with its bar.
    const t = hist.trends;
    if (t?.items?.length) {
      const cols = t.columns || [];
      const short = (dates) => { const m = /^([A-Za-z]+) (\d+)/.exec(dates || ''); return m ? `${m[1].slice(0, 3)} ${m[2]}` : dates; };
      parts.push(h('h3', { class: 'h-trends-h' }, `Trends over the last ${t.weeks} week${t.weeks === 1 ? '' : 's'}`));
      if (t.service) {
        const dd = t.service.avgActual - t.service.avgPlanned;
        parts.push(h('p', { class: 'h-trend-svc' }, `The average service ran ${histDur(t.service.avgActual)}, `,
          h('span', { class: `h-diff ${histDiffCls(dd)}` }, histDiff(dd)), ` against ${histDur(t.service.avgPlanned)} planned.`));
      }
      parts.push(h('ul', { class: 'group h-trends' }, ...t.items.map((i) => h('li', {},
        h('div', { class: 'h-r1' }, h('span', { class: 't' }, i.title),
          h('span', { class: 'h-avg' }, 'Average ', h('span', { class: `h-diff ${histDiffCls(i.avgDelta)}` }, histDiff(i.avgDelta)))),
        h('div', { class: 'h-weeks' }, ...cols.map((c, n) => {
          const v = i.byWeek?.[n], pl = i.plannedByWeek?.[n] ?? i.avgPlanned;
          return h('div', { class: 'h-wk' }, h('span', { class: 'd' }, short(c.dates)),
            v == null || !pl ? h('span', { class: 'h-bar none' }) : bar(pl, pl + v),
            h('span', { class: `v ${v == null ? '' : `h-diff ${histDiffCls(v)}`}` }, v == null ? 'Not in' : histDiff(v)));
        }))))),
        h('p', { class: 'help' }, 'Items that came up in two or more of these weeks, longest over plan first. Songs are left out because they change each week. Each week averages its service times.'));
    }
    hbody.replaceChildren(...parts);
  }

  $('settings-btn').addEventListener('click', openSettings);
  $('settings-done').addEventListener('click', closeSettings);
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSettings(); });

  function queueSave(delay = 250) {
    clearTimeout(saveTimer);
    sheetNote('Saving…');
    saveTimer = setTimeout(() => { saveTimer = null; save(); }, delay);
  }
  function save() {
    const body = { phone: { station: draft.station.trim(), cards: draft.cards.map((c) => ({ ...c })), monitorAll: draft.monitorAll } };
    if (!body.phone.station) { sheetNote('Give the phone a station name for chat, like Director.', true); return; }
    saving = saving.then(async () => {
      try {
        const res = await fetch('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (res.status === 401) { signedIn = false; renderSettings(); sheetNote('Sign in with the admin password, then make the change again.', true); return; }
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `That didn’t save (error ${res.status}). Try again.`);
        sheetNote('Saved. Open phones update straight away.');
      } catch (err) {
        sheetNote(/fetch|network/i.test(err.message) ? 'Backstage didn’t answer, so that didn’t save. Check the connection, then try again.' : err.message, true);
      }
    });
  }

  const toggle = (checked, label, onChange) => {
    const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label });
    input.checked = checked;
    input.addEventListener('change', () => onChange(input.checked));
    return h('span', { class: 'switch' }, input, h('span', { class: 'track', 'aria-hidden': 'true' }));
  };

  function renderSettings() {
    if (sheet.hidden || !draft) return;
    const parts = [];
    if (signedIn === false) {
      const pw = h('input', { type: 'password', placeholder: 'Admin password', autocomplete: 'current-password', 'aria-label': 'Admin password' });
      const go = h('button', { type: 'submit', class: 'primary-btn' }, 'Sign in');
      const msg = h('p', { class: 'sheet-note', role: 'status' });
      const form = h('form', { class: 'group signin' },
        h('p', { class: 'help' }, 'Changing settings needs the admin password. It’s the same sign-in as chat and lasts 30 days.'),
        h('div', { class: 'row-input' }, h('input', { type: 'text', name: 'username', value: 'admin', autocomplete: 'username', hidden: true }), pw, go), msg);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        go.disabled = true;
        try {
          const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
          if (res.status === 401) throw new Error('That password isn’t right. Check it and try again.');
          if (res.status === 429) throw new Error('Too many tries. Wait a few minutes, then try again.');
          if (!res.ok) throw new Error(`Signing in didn’t work (error ${res.status}). Try again.`);
          signedIn = true;
          chat?.setSignedIn?.(true);
          renderSettings();
          sheetNote('Signed in. Changes now save as you make them.');
        } catch (err) {
          msg.textContent = /fetch|network/i.test(err.message) ? 'Backstage didn’t answer. Check the connection, then try again.' : err.message;
          msg.className = 'sheet-note error';
        } finally { go.disabled = false; }
      });
      parts.push(form);
      setTimeout(() => pw.focus(), 50);
    }
    const locked = signedIn !== true;

    // Service tab: drag to order, switch to show
    const list = h('ol', { class: 'group card-list', 'aria-label': 'Cards on the Service tab, in order' });
    draft.cards.forEach((c) => {
      const [name, desc] = CARD_INFO[c.id];
      const handle = h('button', { type: 'button', class: 'handle', 'aria-label': `Move ${name}. Drag, or use the up and down arrow keys.` },
        null);
      handle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14M5 12h14M5 16h14" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>';
      const row = h('li', { class: 'card-row', 'data-id': c.id },
        handle,
        h('span', { class: 'text' }, h('span', { class: 'name' }, name), h('span', { class: 'desc' }, desc)),
        toggle(c.show, `Show ${name}`, (on) => { c.show = on; queueSave(); }));
      handle.addEventListener('pointerdown', (e) => startDrag(e, row, list));
      handle.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const i = draft.cards.findIndex((x) => x.id === c.id);
        const j = i + (e.key === 'ArrowUp' ? -1 : 1);
        if (j < 0 || j >= draft.cards.length) return;
        [draft.cards[i], draft.cards[j]] = [draft.cards[j], draft.cards[i]];
        renderSettings();
        sheetBody.querySelector(`.card-row[data-id="${c.id}"] .handle`)?.focus();
        queueSave(600);
      });
      list.append(row);
    });
    parts.push(h('h3', {}, 'Service tab'),
      h('p', { class: 'help' }, 'Switch cards on or off. Drag the handle on the left to change the order.'), list);

    // Monitor tab
    parts.push(h('h3', {}, 'Monitor tab'),
      h('div', { class: 'group' }, h('label', { class: 'setting-row' },
        h('span', { class: 'text' }, h('span', { class: 'name' }, 'Show every device'), h('span', { class: 'desc' }, 'Off shows only the devices with problems')),
        toggle(draft.monitorAll, 'Show every device', (on) => { draft.monitorAll = on; queueSave(); }))));

    // Chat
    const station = h('input', { type: 'text', maxlength: '24', placeholder: 'Director', autocomplete: 'off', 'aria-label': 'Chat as' });
    station.value = draft.station;
    station.addEventListener('change', () => { draft.station = station.value; queueSave(0); });
    station.addEventListener('keydown', (e) => { if (e.key === 'Enter') station.blur(); });
    parts.push(h('h3', {}, 'Chat'),
      h('div', { class: 'group' }, h('label', { class: 'setting-row field' }, h('span', { class: 'name' }, 'Chat as'), station)),
      h('p', { class: 'help' }, `The station your messages come from. Your team can write @${draft.station || 'Director'} to reach only you.`));

    parts.push(...pushSection());

    parts.push(h('p', { class: 'sheet-note', id: 'settings-note', role: 'status' }),
      h('p', { class: 'help' }, 'These are the same settings as Admin → Phone app, and they apply to every phone using Backstage.'));
    sheetBody.replaceChildren(...parts);
    // Signed out: everything but the sign-in is greyed out until the password is in.
    if (locked) sheetBody.querySelectorAll('.card-list button, .card-list input, .group:not(.signin) input').forEach((x) => { x.disabled = true; });
    sheetBody.classList.toggle('locked', locked);
  }

  // ---- Notifications (server/push.js): this phone's own choice, kept on Backstage -------------------
  // An iPhone shows them for the Home Screen app opened from an https address (the NAS's Tailscale
  // one). Turning them on asks iOS once, then signs this phone up with Backstage.
  const pushState = { on: false, prefs: { chat: true, down: true, recovered: true, network: true, devices: null }, busy: false, msg: '', error: false, filter: '' };
  const pushSupported = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const keyBytes = (b64) => {
    const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };
  const swReg = () => navigator.serviceWorker.register('/phone/sw.js', { scope: '/phone/' });
  async function currentSub() {
    if (!pushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration('/phone/');
    return (await reg?.pushManager.getSubscription()) || null;
  }
  async function loadPush() {
    pushState.on = false;
    try {
      const sub = await currentSub();
      if (!sub || Notification.permission !== 'granted') return;
      const res = await fetch('/api/admin/push/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      const out = res.ok ? await res.json() : {};
      if (out.prefs) { pushState.on = true; pushState.prefs = out.prefs; }
    } catch { /* shown as off */ }
  }
  const pushPost = async (path, body) => {
    const res = await fetch(`/api/admin/push/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (res.status === 401) { signedIn = false; throw new Error('Sign in with the admin password, then try again.'); }
    if (!res.ok) throw new Error(out.error || `That didn’t work (error ${res.status}). Try again.`);
    return out;
  };
  function pushNote(text, error = false) { pushState.msg = text; pushState.error = error; renderSettings(); }
  async function pushOn() {
    // Ask iOS first, straight from the tap: it only shows its question for a tap.
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      pushState.on = false;
      return pushNote(perm === 'denied'
        ? 'Notifications are blocked for Backstage. Turn them on in the iPhone’s Settings → Notifications → Backstage, then try again.'
        : 'Notifications stay off until you allow them. Tap the switch again to be asked.', true);
    }
    const reg = await swReg();
    await navigator.serviceWorker.ready;
    const { publicKey } = await (async () => {
      const res = await fetch('/api/admin/push/key');
      if (res.status === 401) { signedIn = false; throw new Error('Sign in with the admin password, then try again.'); }
      if (!res.ok) throw new Error(`Backstage didn’t give its notification key (error ${res.status}). Try again.`);
      return res.json();
    })();
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      // Signed up with an older key (Backstage was reset): start again.
      const same = btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === publicKey.replace(/=+$/, '');
      if (!same) { await sub.unsubscribe(); sub = null; }
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    const out = await pushPost('subscribe', { subscription: sub.toJSON(), prefs: pushState.prefs });
    pushState.on = true;
    pushState.prefs = out.prefs;
    pushNote('Notifications are on for this phone. Send a test to check.');
  }
  async function pushOff() {
    const sub = await currentSub();
    if (sub) {
      await pushPost('unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    pushState.on = false;
    pushNote('Notifications are off for this phone.');
  }
  // rerender false: for the device list, so the search box keeps its place and focus.
  async function pushRun(fn, rerender = true) {
    if (pushState.busy && rerender) return;
    pushState.busy = rerender;
    if (rerender) renderSettings();
    try { await fn(); } catch (err) {
      pushNote(/fetch|network/i.test(err.message) ? 'Backstage didn’t answer. Check the connection, then try again.' : err.message, true);
    } finally { pushState.busy = false; if (rerender) renderSettings(); }
  }

  // Which devices: the ones marked critical in Admin, or ones this phone picks.
  function deviceChoice(savePrefs) {
    const devs = (mon?.devices || []).filter((d) => d.status !== 'unmonitored');
    const critical = devs.filter((d) => d.critical);
    const picking = Array.isArray(pushState.prefs.devices);
    const choice = (on, name, desc, pick) => {
      const row = h('button', { type: 'button', class: `setting-row choice${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false' },
        h('span', { class: 'text' }, h('span', { class: 'name' }, name), h('span', { class: 'desc' }, desc)),
        h('span', { class: 'tick', 'aria-hidden': 'true' }, on ? '✓' : ''));
      row.addEventListener('click', pick);
      return row;
    };
    const out = [h('h3', {}, 'Which devices'),
      h('div', { class: 'group' },
        choice(!picking, 'Critical devices', critical.length
          ? `The ${critical.length} marked critical in Admin → Production Monitor`
          : 'None are marked critical in Admin → Production Monitor yet', () => {
          if (!picking) return;
          pushState.prefs = { ...pushState.prefs, devices: null }; savePrefs();
        }),
        choice(picking, 'Devices I choose', 'Pick them from the list below', () => {
          if (picking) return;
          pushState.prefs = { ...pushState.prefs, devices: critical.map((d) => d.name) }; savePrefs(); // start from the critical ones
        }))];
    if (!picking) return out;
    if (!devs.length) return [...out, h('p', { class: 'help' }, 'The Production Monitor has no devices to choose from yet. Add them in Admin → Production Monitor.')];

    // The list: grouped like the Monitor tab, a search box, a switch per device. Saves after a pause.
    const chosen = new Set(pushState.prefs.devices);
    const count = h('p', { class: 'help count' });
    const setCount = () => { count.textContent = `${chosen.size} of ${devs.length} devices chosen.`; };
    let t = null;
    const changed = () => {
      setCount();
      clearTimeout(t);
      t = setTimeout(() => { pushState.prefs = { ...pushState.prefs, devices: devs.map((d) => d.name).filter((n) => chosen.has(n)) }; savePrefs(false); }, 500);
    };
    const groups = new Map();
    for (const d of devs) { const g = d.group || 'Other'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(d); }
    const list = h('div', { class: 'dev-list' });
    for (const [g, ds] of groups) {
      const box = h('div', { class: 'group' });
      for (const d of ds) {
        box.append(h('label', { class: 'setting-row dev', 'data-q': `${d.name} ${d.location || ''} ${g}`.toLowerCase() },
          h('span', { class: 'text' }, h('span', { class: 'name' }, d.name),
            h('span', { class: 'desc' }, [d.critical ? 'Critical' : '', d.location || ''].filter(Boolean).join(', '))),
          toggle(chosen.has(d.name), `Notify for ${d.name}`, (on) => { if (on) chosen.add(d.name); else chosen.delete(d.name); changed(); })));
      }
      list.append(h('div', { class: 'dev-group' }, h('h4', {}, g), box));
    }
    const search = h('input', { type: 'search', placeholder: 'Search devices', 'aria-label': 'Search devices', autocomplete: 'off' });
    search.value = pushState.filter;
    const none = h('p', { class: 'help', hidden: true }, 'No device matches that search.');
    const filter = () => {
      pushState.filter = search.value;
      const q = search.value.trim().toLowerCase();
      let any = false;
      for (const gEl of list.children) {
        let shown = 0;
        for (const row of gEl.querySelectorAll('.dev')) { const hit = !q || row.dataset.q.includes(q); row.hidden = !hit; if (hit) shown += 1; }
        gEl.hidden = !shown;
        any ||= shown > 0;
      }
      none.hidden = any;
    };
    search.addEventListener('input', filter);
    setCount();
    filter();
    return [...out, h('div', { class: 'search-row' }, search), count, none, list];
  }

  function pushSection() {
    const head = h('h3', {}, 'Notifications');
    if (!pushSupported()) {
      const why = !window.isSecureContext
        ? `Notifications need the phone app opened from Backstage’s secure (https) address, such as the NAS’s Tailscale address, and added to the Home Screen. This one is ${location.host}, which isn’t secure. Docs: Phone app → Notifications.`
        : 'Add this page to the Home Screen (Share → Add to Home Screen) and open it from there to turn on notifications.';
      return [head, h('p', { class: 'help' }, why)];
    }
    const blocked = Notification.permission === 'denied';
    const master = toggle(pushState.on, 'Notifications on this phone', (on) => pushRun(on ? pushOn : pushOff));
    const savePrefs = (rerender = true) => pushRun(async () => {
      const s2 = await currentSub();
      if (s2) pushState.prefs = (await pushPost('subscribe', { subscription: s2.toJSON(), prefs: pushState.prefs })).prefs;
      if (rerender) pushNote('Saved.'); else pushState.msg = 'Saved.';
    }, rerender);
    const sub = (kind, name, desc) => h('label', { class: 'setting-row' },
      h('span', { class: 'text' }, h('span', { class: 'name' }, name), h('span', { class: 'desc' }, desc)),
      toggle(pushState.prefs[kind] !== false, name, (on) => { pushState.prefs = { ...pushState.prefs, [kind]: on }; savePrefs(); }));
    const test = h('button', { type: 'button', class: 'plain-btn' }, 'Send a test notification');
    test.addEventListener('click', () => pushRun(async () => {
      const s = await currentSub();
      if (!s) throw new Error('Turn notifications on first.');
      await pushPost('test', { endpoint: s.endpoint });
      pushNote('Sent. It should appear in a few seconds, even with the app open.');
    }));
    const group = h('div', { class: 'group' },
      h('label', { class: 'setting-row' },
        h('span', { class: 'text' }, h('span', { class: 'name' }, 'Notifications on this phone'),
          h('span', { class: 'desc' }, blocked ? 'Blocked in the iPhone’s Settings → Notifications → Backstage' : 'They arrive even when Tailscale is off. Opening the app needs it on.')),
        master),
      ...(pushState.on ? [
        sub('chat', 'Chat messages', `Messages to ${draft.station || 'Director'} or to everyone`),
        sub('down', 'A device goes down', 'One of the devices below stops answering'),
        sub('recovered', 'A device comes back', 'It answers again; replaces its “down” notification'),
        sub('network', 'Network problems', 'Several devices dropping at the same time'),
      ] : []));
    if (pushState.busy || (blocked && !pushState.on)) group.querySelectorAll('input').forEach((x) => { x.disabled = true; });
    return [head, group,
      pushState.on ? h('div', { class: 'test-row' }, test) : null,
      ...(pushState.on && (pushState.prefs.down || pushState.prefs.recovered) ? deviceChoice(savePrefs) : []),
      pushState.msg ? h('p', { class: `sheet-note${pushState.error ? ' error' : ''}`, role: 'status' }, pushState.msg) : null,
      h('p', { class: 'help' }, 'Each phone chooses its own. They come through Apple’s push service, so they reach the phone anywhere.'),
    ].filter(Boolean);
  }
  // Keep the notification script current, and switch tabs when a tapped notification opens the app.
  if (pushSupported()) {
    if (Notification.permission === 'granted') swReg().catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data?.type !== 'open') return;
      const t = new URL(e.data.url, location.origin).searchParams.get('tab');
      if (TABS[t]) { if (!sheet.hidden) closeSettings(); showTab(t); }
    });
  }

  // Drag a card row by its handle (pointer events, so a finger and a mouse both work). Listens on the
  // whole page: moving the row in the list would drop a pointer capture on the handle.
  function startDrag(e, row, list) {
    if (e.button > 0 || row.querySelector('.handle').disabled) return;
    e.preventDefault();
    const id = e.pointerId;
    const grab = e.clientY - row.getBoundingClientRect().top; // where in the row it was picked up
    let lastY = e.clientY;
    let raf = 0;
    row.classList.add('dragging');
    list.classList.add('sorting');
    const place = () => {
      row.style.transform = '';
      // Swap with a neighbour once the dragged row's middle passes the neighbour's middle.
      for (;;) {
        const mid = lastY - grab + row.offsetHeight / 2;
        const prev = row.previousElementSibling, next = row.nextElementSibling;
        if (prev && mid < prev.getBoundingClientRect().top + prev.offsetHeight / 2) list.insertBefore(row, prev);
        else if (next && mid > next.getBoundingClientRect().top + next.offsetHeight / 2) list.insertBefore(next, row);
        else break;
      }
      row.style.transform = `translateY(${lastY - grab - row.getBoundingClientRect().top}px)`;
    };
    const scroll = () => {
      // Near the top or bottom of the sheet, scroll it and keep the row under the finger.
      const box = sheetBody.getBoundingClientRect();
      const step = lastY < box.top + 60 ? -10 : lastY > box.bottom - 60 ? 10 : 0;
      if (!step) { raf = 0; return; }
      const before = sheetBody.scrollTop;
      sheetBody.scrollTop += step;
      if (sheetBody.scrollTop !== before) place();
      raf = requestAnimationFrame(scroll);
    };
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      ev.preventDefault();
      lastY = ev.clientY;
      place();
      if (!raf) raf = requestAnimationFrame(scroll);
    };
    const end = (ev) => {
      if (ev.pointerId !== id) return;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      cancelAnimationFrame(raf);
      row.classList.remove('dragging');
      list.classList.remove('sorting');
      row.style.transform = '';
      const order = [...list.children].map((li) => li.dataset.id);
      const changed = order.join() !== draft.cards.map((c) => c.id).join();
      draft.cards.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));
      if (changed) queueSave(0);
    };
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  }

  // iOS 26 Home Screen apps: the page can be laid out shorter than the screen (by the status bar's
  // height) while innerHeight and getBoundingClientRect still report the full height, so anything
  // pinned to the bottom lands too high. Measured on an iPhone: screen 956, innerHeight 956, page
  // (clientHeight) 894, tab bar drawn 62 pt too high. Things placed from the top land right, so as a
  // Home Screen app the page is given the real screen height and the tab bar is placed from the top
  // (html.fit in phone.css). Safari itself is fine and is left alone.
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  // An invisible box pinned to the page's edges, for the numbers below (it also reads the safe areas).
  const probe = h('div', { 'aria-hidden': 'true', style: 'position:fixed;top:0;left:0;right:0;bottom:0;visibility:hidden;pointer-events:none;z-index:-1;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)' });
  document.body.append(probe);
  const fit = { full: 0, on: false };
  function fitScreen() {
    const landscape = innerWidth > innerHeight;
    fit.full = Math.round(landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height));
    const typing = document.activeElement?.matches?.('input, textarea'); // the keyboard is up: normal layout
    fit.on = standalone && !typing && fit.full > 0;
    const root = document.documentElement;
    if (fit.on) {
      root.style.setProperty('--app-h', `${fit.full}px`);
      root.style.setProperty('--nav-h', `${document.querySelector('nav.tabs')?.offsetHeight || 0}px`);
    }
    root.classList.toggle('fit', fit.on);
    renderFitDebug();
  }
  // /phone?debug: the numbers behind the fit, to check on a real iPhone.
  // In the Home Screen app, three quick taps on the clock show or hide them.
  const debugBox = document.body.appendChild(h('pre', { style: 'position:fixed;left:8px;right:8px;top:45%;z-index:9;margin:0;padding:10px;border-radius:10px;background:#000c;color:#fff;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;pointer-events:none' }));
  debugBox.hidden = !new URLSearchParams(location.search).has('debug');
  {
    let taps = [];
    document.querySelector('header.top')?.addEventListener('click', (e) => {
      if (!e.target.closest('.clock, #clock, time')) return;
      const t = Date.now(); taps = [...taps.filter((x) => t - x < 900), t];
      if (taps.length >= 3) { taps = []; debugBox.hidden = !debugBox.hidden; fitScreen(); }
    });
  }
  function renderFitDebug() {
    if (debugBox.hidden) return;
    const r = probe.getBoundingClientRect();
    const cs = getComputedStyle(probe);
    debugBox.textContent = [
      `standalone ${standalone} (navigator ${navigator.standalone})`,
      `screen ${screen.width} x ${screen.height}, dpr ${devicePixelRatio}`,
      `inner ${innerWidth} x ${innerHeight}, client ${document.documentElement.clientHeight}`,
      `visual viewport ${Math.round(visualViewport?.height)} at ${Math.round(visualViewport?.offsetTop)}, scrollY ${scrollY}`,
      `fixed box ${Math.round(r.top)} to ${Math.round(r.bottom)}`,
      `safe areas top ${cs.paddingTop}, bottom ${cs.paddingBottom}`,
      `fit ${fit.on ? 'on' : 'off'}, page height ${fit.on ? fit.full : 'normal'}, main ${Math.round(document.querySelector('main').getBoundingClientRect().height)}`,
      `tab bar ${Math.round(document.querySelector('nav.tabs')?.getBoundingClientRect().top)} to ${Math.round(document.querySelector('nav.tabs')?.getBoundingClientRect().bottom)}`,
    ].join('\n');
  }
  fitScreen();
  addEventListener('resize', fitScreen);
  addEventListener('orientationchange', () => setTimeout(fitScreen, 300));
  addEventListener('pageshow', fitScreen);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(fitScreen, 300); });
  // The keyboard coming up: back to the normal layout so the bar rides above it.
  document.addEventListener('focusin', (e) => { if (e.target.matches?.('input, textarea')) fitScreen(); });
  document.addEventListener('focusout', (e) => {
    if (!e.target.matches?.('input, textarea')) return;
    setTimeout(() => {
      if (document.activeElement?.matches?.('input, textarea')) return;
      window.scrollTo(0, 0); // after the keyboard closes the page can stay shifted
      fitScreen();
    }, 350);
  });

  // ---- header ---------------------------------------------------------------------------------------
  function renderHeader() {
    const p = state?.plan;
    $('plan-meta').textContent = p ? [p.serviceTypeName, p.dates].filter(Boolean).join(', ') : 'No plan on Backstage';
  }
  function tick() {
    try { $('clock').textContent = new Date(now()).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz() }); } catch { $('clock').textContent = new Date().toLocaleTimeString(); }
    if (tab === 'now') renderNow();
  }
  setInterval(tick, 1000);

  // ---- live connection --------------------------------------------------------------------------------
  let retry = 1000;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?topics=state,level,media,propresenter,chat`);
    ws.onopen = () => { retry = 1000; $('conn').classList.add('hidden'); };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state') {
        if (bootId && msg.payload.bootId !== bootId) { location.reload(); return; } // Backstage updated
        bootId = msg.payload.bootId;
        state = msg.payload;
        if (state.serverTime) clockOffset = state.serverTime - Date.now();
        renderHeader();
        mountChat();
        renderMonitor();
        renderTeam();
        tick();
      }
      if (msg.type === 'level') level = msg.payload;
      if (msg.type === 'media') media = msg.payload;
      if (msg.type === 'propresenter') pp = msg.payload;
      if (msg.type === 'chat') { chatState = msg.payload; chat?.update(chatState); renderClear(); }
    };
    ws.onclose = () => {
      $('conn').classList.remove('hidden');
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, 15000);
    };
    ws.onerror = () => ws.close();
  }

  showTab(tab);
  tick();
  connect();
  pollMonitor();
})();
