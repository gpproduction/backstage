/* GrowPoint Backstage admin — assignments, device inventory, integrations. */
(() => {
  const $ = (id) => document.getElementById(id);

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style') node.style.cssText = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'value') node.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled') node[k] = Boolean(v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c instanceof Node ? c : String(c));
    return node;
  }

  let toastTimer;
  function toast(msg, isError = false) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 5000 : 2000);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.startsWith('/api/auth')) { showLogin(); throw new Error('Signed out'); }
    if (!res.ok) { const err = new Error(data.error || `Request failed (${res.status})`); err.data = data; throw err; }
    return data;
  }

  // ---- auth ------------------------------------------------------------------
  let setupMode = false;
  async function boot() {
    const s = await api('/api/auth/status');
    if (s.signedIn) return startApp();
    showLogin(!s.configured);
  }

  function showLogin(firstRun = setupMode) {
    setupMode = firstRun;
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
    $('login-confirm').classList.toggle('hidden', !firstRun);
    $('login-confirm').required = firstRun;
    $('login-submit').textContent = firstRun ? 'Create password' : 'Sign in';
    $('login-hint').textContent = firstRun ? 'First time here: choose an admin password.' : '';
    $('login-password').focus();
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').textContent = '';
    const password = $('login-password').value;
    try {
      if (setupMode) {
        if (password !== $('login-confirm').value) throw new Error('Passwords do not match');
        await api('/api/auth/setup', { method: 'POST', body: { password } });
      } else {
        await api('/api/auth/login', { method: 'POST', body: { password } });
      }
      $('login-password').value = '';
      $('login-confirm').value = '';
      startApp();
    } catch (err) {
      $('login-error').textContent = err.message;
    }
  });

  $('logout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    showLogin(false);
  });

  // ---- tabs --------------------------------------------------------------------
  let currentTab = 'assign';
  const renderers = { assign: renderAssign, devices: renderDevices, live: renderLive, history: renderHistory, settings: renderSettings };
  // Sidebar: tabs (This Service, Live timing, History, Mics and IEMs) and Settings pages, one list.
  $('side-nav').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab], button[data-page]');
    if (!b) return;
    closeMenu();
    if (b.dataset.tab) switchTab(b.dataset.tab);
    else openPage(b.dataset.page);
  });
  // Phones: the sidebar folds into a Menu button.
  const closeMenu = () => { $('side').classList.remove('open'); $('menu-btn').setAttribute('aria-expanded', 'false'); };
  $('menu-btn').addEventListener('click', () => {
    const open = !$('side').classList.contains('open');
    $('side').classList.toggle('open', open);
    $('menu-btn').setAttribute('aria-expanded', String(open));
  });
  let showSettingsPage = null; // set by renderSettings
  function openPage(page) {
    settingsPage = PAGE_ALIASES[page] || page;
    if (currentTab === 'settings' && showSettingsPage) showSettingsPage(settingsPage);
    else switchTab('settings');
  }
  function markSidebar() {
    for (const b of $('side-nav').querySelectorAll('button[data-tab], button[data-page]')) {
      const on = currentTab === 'settings' ? b.dataset.page === settingsPage : b.dataset.tab === currentTab;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
  }
  function switchTab(tab) {
    currentTab = tab;
    clearInterval(livePoll); // the Live tab polls only while it's open
    livePoll = null;
    for (const name of Object.keys(renderers)) $(`tab-${name}`).classList.toggle('hidden', name !== tab);
    location.hash = tab === 'settings' ? `settings/${settingsPage}` : tab;
    markSidebar();
    window.scrollTo(0, 0);
    renderers[tab]();
  }
  // Pages that were merged: old links (#settings/obs) still land on the right one.
  const PAGE_ALIASES = { hyperdeck: 'media', obs: 'media', osm: 'soundsrc', analyzer: 'soundsrc', studiolive: 'soundsrc', updates: 'system', password: 'system' };

  // Status dots in the sidebar: green connected, red turned on but not connected, none when off.
  async function refreshDots() {
    const dot = (page, st) => { const i = $('side-nav').querySelector(`button[data-page="${page}"] .sdot`); if (i) { i.className = `sdot ${st}`; i.title = st === 'on' ? 'Connected' : st === 'bad' ? 'Not connected' : ''; } };
    try {
      const d = await (await fetch('/api/dashboard')).json();
      const one = (enabled, connected) => (!enabled ? 'off' : connected ? 'on' : 'bad');
      const any = (...xs) => (xs.includes('bad') ? 'bad' : xs.includes('on') ? 'on' : 'off');
      dot('pco', d.pco?.ok ? 'on' : 'bad');
      dot('propresenter', !settings?.propresenter?.enabled && !settings?.demo ? 'off' : d.propresenter?.connected ? 'on' : 'bad');
      dot('media', any(one(d.media?.hyperdeck?.enabled, d.media?.hyperdeck?.connected), one(d.media?.obs?.enabled, d.media?.obs?.connected)));
      dot('soundsrc', any(one(d.osm?.enabled, d.osm?.connected), one(d.analyzer?.enabled, d.analyzer?.connected)));
      dot('unifi', one(d.unifi?.enabled, d.unifi?.connected));
      dot('spotify', one(d.spotify?.configured, d.spotify?.connected));
    } catch { /* leave the dots as they were */ }
    try {
      const m = await (await fetch('/api/monitor/status')).json();
      dot('monitor', !m.enabled ? 'off' : m.running && m.ping?.method !== 'none' && !m.counts?.down ? 'on' : 'bad');
    } catch { /* leave it */ }
  }

  let settings = null;
  let settingsPage = (location.hash.split('/')[1] || 'pco'); // which Settings page is open
  settingsPage = { hyperdeck: 'media', obs: 'media', osm: 'soundsrc', analyzer: 'soundsrc', studiolive: 'soundsrc', updates: 'system', password: 'system' }[settingsPage] || settingsPage;
  // Show times in the church's time zone (Admin → Backstage TV), not the browser's.
  const churchTz = () => {
    const tz = settings?.display?.timezone;
    try { if (tz) new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz || undefined; } catch { return undefined; }
  };
  async function startApp() {
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    settings = await api('/api/admin/settings');
    api('/api/health').then((h) => { $('version').textContent = `v${h.version}${h.commit ? ` (build ${h.commit})` : ''}`; }).catch(() => {});
    $('demo-note').classList.toggle('hidden', !settings.demo);
    const fromHash = location.hash.slice(1).split('/')[0]; // e.g. #settings/osm → settings
    switchTab(renderers[fromHash] ? fromHash : (settings.pco.hasSecret || settings.pco.envCredentials || settings.demo ? 'assign' : 'settings'));
    refreshDots();
    setInterval(refreshDots, 30000);
  }

  // ---- Assign tab ------------------------------------------------------------------
  let selectedPlan = null; // { id, serviceTypeId }
  let devices = [];

  // This Service: the plan on Backstage at a glance. Each part says what's wrong, not just a number.
  async function drawGlance(box) {
    let d; let m = null;
    try { d = await (await fetch('/api/dashboard')).json(); } catch { box.replaceChildren(); return; }
    try { m = await (await fetch('/api/monitor/status')).json(); } catch { /* no monitor part */ }
    const tz = churchTz();
    const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
    const names = (list) => (list.length <= 2 ? list.join(' and ') : `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`);
    const part = (label, value, note, cls = '') => el('div', {}, el('span', {}, label), el('b', { class: cls }, value), note ? el('small', {}, note) : null);
    const parts = [];

    const times = (d.plan?.times || []).filter((t) => t.startsAt);
    const services = times.filter((t) => t.type === 'service');
    const now = Date.now();
    const svc = services.find((t) => Date.parse(t.endsAt || t.startsAt) > now) || services.at(-1);
    if (svc) {
      const other = services.filter((t) => t !== svc).map((t) => time(t.startsAt));
      const rehearsal = times.find((t) => t.type !== 'service');
      const note = [rehearsal ? `${rehearsal.name || 'Rehearsal'} at ${time(rehearsal.startsAt)}` : '', other.length ? `also ${other.join(', ')}` : ''].filter(Boolean).join(', ');
      parts.push(part('Service', time(svc.startsAt), note ? note[0].toUpperCase() + note.slice(1) : null));
    } else parts.push(part('Service', 'No service times', 'Planning Center has none for this plan.'));

    const people = (d.teams || []).flatMap((t) => t.members || []);
    const unconfirmed = people.filter((p) => p.status === 'U').map((p) => p.name);
    const unNote = unconfirmed.length ? `${names(unconfirmed)} ${unconfirmed.length === 1 ? "hasn't" : "haven't"} confirmed` : 'Everyone has confirmed';
    if (d.unifi?.enabled) {
      const arrived = people.filter((p) => p.arrivedAt).length;
      parts.push(part('People', `${arrived} of ${people.length} have arrived`, unNote));
    } else parts.push(part('People', `${people.length} on Backstage`, unNote));

    const clashes = d.conflicts || [];
    const mismatched = people.filter((p) => p.mismatch);
    const issues = clashes.length + mismatched.length;
    const issueNote = clashes.length ? `${clashes[0].deviceName || 'A device'} is given to ${names(clashes[0].people)}`
      : mismatched.length ? `${mismatched[0].mic?.name} is usually with ${mismatched[0].mismatch.pairedIem || 'another IEM'}, not ${mismatched[0].iem?.name}`
        : 'Every mic is with its usual IEM';
    parts.push(part('Assignments', issues ? `${issues} to check` : 'All clear', issueNote, issues ? 'warn-text' : ''));

    if (m) {
      const down = (m.devices || []).filter((x) => x.status === 'down');
      const since = (x) => (x.downSince ? `, for ${Math.max(1, Math.round((m.now - x.downSince) / 60))} min` : '');
      if (!m.enabled && !m.running) parts.push(part('Production Monitor', 'Off', 'Turn it on under Production Monitor.'));
      else parts.push(part('Production Monitor', down.length ? `${down.length} not answering` : 'Everything answering',
        down.length ? `${down[0].name}${since(down[0])}${down.length > 1 ? `, and ${down.length - 1} more` : ''}` : `${(m.devices || []).filter((x) => x.status !== 'unmonitored').length} devices`, down.length ? 'bad-text' : ''));
    }
    box.replaceChildren(...parts);
  }

  async function renderAssign() {
    const root = $('tab-assign');
    root.replaceChildren(el('p', { class: 'muted' }, 'Loading plans…'));
    let plansRes;
    try {
      [plansRes, devices] = await Promise.all([api('/api/admin/plans'), api('/api/admin/devices')]);
    } catch (err) {
      root.replaceChildren(el('div', { class: 'section' }, el('p', { class: 'error' }, err.message)));
      return;
    }
    const { plans, activeId, status, shown } = plansRes;

    if (!plans.length) {
      root.replaceChildren(el('div', { class: 'section' },
        el('h2', {}, 'No upcoming plans'),
        el('p', { class: 'muted' }, status.error || 'Planning Center returned no upcoming plans for the selected service types.'),
        el('button', { class: 'primary', onclick: () => switchTab('settings') }, 'Go to settings')));
      return;
    }

    if (!selectedPlan || !plans.some((p) => p.id === selectedPlan.id)) {
      const p = plans.find((x) => x.id === activeId) || plans[0];
      selectedPlan = { id: p.id, serviceTypeId: p.serviceTypeId };
    }

    const select = el('select', {
      onchange: (e) => {
        const p = plans.find((x) => x.id === e.target.value);
        selectedPlan = { id: p.id, serviceTypeId: p.serviceTypeId };
        syncShowBtn();
        loadPlan();
      },
    }, plans.map((p) => el('option', { value: p.id, selected: p.id === selectedPlan.id },
      `${p.dates}, ${p.serviceTypeName}${p.title ? `, ${p.title}` : p.seriesTitle ? `, ${p.seriesTitle}` : ''}${p.id === activeId ? ' (on Backstage)' : ''}`)));

    const planBody = el('div', { id: 'plan-body' });
    const label = (p) => (p ? [p.dates, p.title || p.serviceTypeName].filter(Boolean).join(', ') : 'another service');
    // Send the chosen service to Backstage and Front of House, or let Backstage pick again.
    const show = async (body, done) => {
      try {
        await api('/api/admin/plans/show', { method: 'POST', body });
        toast(done);
        renderAssign();
      } catch (err) { toast(err.message, true); }
    };
    const showBtn = el('button', {
      class: 'primary',
      onclick: (e) => {
        const p = plans.find((x) => x.id === selectedPlan.id);
        e.target.disabled = true;
        show({ planId: p.id, serviceTypeId: p.serviceTypeId }, `Backstage and Front of House now show ${label(p)}.`);
      },
    }, 'Show on Backstage');
    const syncShowBtn = () => {
      const here = selectedPlan.id === activeId;
      showBtn.classList.toggle('hidden', here); // the plan below already says "Showing on Backstage"
    };
    const sentNote = shown?.mode === 'sent'
      ? el('div', { class: 'sent-note' },
        el('span', {}, 'Sent to Backstage: ', el('strong', {}, label(plans.find((p) => p.id === activeId))), '. It goes back to the next service by itself 2 hours after this one ends.'),
        el('button', { class: 'small', onclick: () => show({ auto: true }, 'Backstage is back to showing the next service.') }, 'Back to the next service'))
      : null;
    const glance = el('div', { class: 'glance', 'aria-live': 'polite' });
    root.replaceChildren(
      el('div', { class: 'page-head' }, el('h1', {}, 'This Service')),
      sentNote || '',
      glance,
      el('div', { class: 'plan-bar' },
        select,
        showBtn,
        el('button', { onclick: () => loadPlan(true) }, 'Refresh from Planning Center'),
        el('span', { class: 'muted help' }, status.lastSync ? `Last sync ${new Date(status.lastSync).toLocaleTimeString([], { timeZone: churchTz() })}` : ''),
      ),
      planBody,
    );
    syncShowBtn();
    loadPlan();
    drawGlance(glance);

    // `quiet` = refresh after a save: keep the current page on screen (no "Loading…")
    // and put the scroll position back, so the page doesn't jump to the top.
    async function loadPlan(fresh = false, { quiet = false } = {}) {
      const scrollY = window.scrollY;
      if (!quiet) planBody.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
      try {
        const data = await api(`/api/admin/plans/${selectedPlan.serviceTypeId}/${selectedPlan.id}${fresh ? '?fresh=1' : ''}`);
        planBody.style.minHeight = quiet ? `${planBody.offsetHeight}px` : '';
        renderPlan(planBody, data, plans.find((p) => p.id === selectedPlan.id), activeId, () => loadPlan(false, { quiet: true }));
        if (quiet) {
          window.scrollTo(0, scrollY);
          planBody.style.minHeight = '';
        }
        if (fresh) toast('Loaded the latest from Planning Center.');
      } catch (err) {
        planBody.replaceChildren(el('div', { class: 'section' }, el('p', { class: 'error' }, err.message)));
      }
    }
  }

  // Which Assign teams start open: remembered choice on this computer, else Worship/Production/guests.
  function teamOpen(team) {
    try {
      const saved = localStorage.getItem(`assign.team.${team.id}`);
      if (saved != null) return saved === '1';
    } catch { /* storage unavailable */ }
    return team.id === '__extras' || /worship|production/i.test(team.name);
  }
  function rememberTeamOpen(teamId, open) {
    try { localStorage.setItem(`assign.team.${teamId}`, open ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  function avatar(m) {
    const initials = m.name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
    if (!m.photo || !/^https:\/\//.test(m.photo) || /no_photo|default|placeholder/i.test(m.photo)) return el('div', { class: 'mini-avatar' }, initials);
    const img = el('img', { class: 'mini-avatar', src: m.photo, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.onerror = () => img.replaceWith(el('div', { class: 'mini-avatar' }, initials));
    return img;
  }

  function deviceOptions(type, current, usedBy) {
    const list = devices.filter((d) => d.type === type && (d.active || d.id === current));
    return [
      el('option', { value: '' }, '—'),
      ...list.map((d) => {
        const other = usedBy.get(d.id);
        return el('option', { value: d.id, selected: d.id === current }, `${d.name}${other ? `, in use by ${other}` : ''}`);
      }),
    ];
  }

  // StudioLive channel names for this plan: preview, send, reset (Admin → Sound meters and mixer).
  function mixerNames(plan, meta) {
    if (!settings?.studiolive?.enabled) return '';
    const st = meta?.serviceTypeId || plan.serviceTypeId;
    const box = el('div');
    const status = el('div', { class: 'help' });
    const show = (rows, { sent = false } = {}) => {
      const kindLabel = (e) => (e.kind === 'aux' ? `Aux ${e.ch}` : `Ch ${e.ch}`);
      box.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'timing-table' },
        el('thead', {}, el('tr', {}, ['Mixer', 'Device', sent ? 'Was' : 'Now on the console', sent ? 'Now' : 'Will be', ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, rows.map((e) => {
          const now = sent ? e.before : e.now;
          const next = sent ? e.after : e.name;
          const same = !sent && now === e.name;
          return el('tr', {},
            el('td', {}, kindLabel(e)),
            el('td', {}, e.device, e.role === 'tuned' ? el('span', { class: 'muted' }, ' (tuned)') : null),
            el('td', { class: 'muted' }, now === undefined ? '' : now === null ? 'no such channel' : now || '(blank)'),
            el('td', {}, el('strong', {}, next ?? '—')),
            el('td', {}, sent ? (e.missing ? el('span', { class: 'error' }, 'no such channel') : e.ok ? el('span', { class: 'ok-text' }, '✓') : el('span', { class: 'error' }, 'not changed'))
              : same ? el('span', { class: 'muted' }, 'already set') : ''));
        })))));
    };
    const preview = async (reset = false) => {
      status.className = 'help'; status.textContent = 'Reading the mixer…';
      try {
        const r = await api(`/api/admin/studiolive/plan/${st}/${plan.id}${reset ? '?reset=1' : ''}`);
        if (!r.entries.length) { status.textContent = 'No devices have mixer channels yet. Add them under Mics and IEMs (Mixer ch, Tuned ch, Mixer aux).'; box.replaceChildren(); return; }
        status.className = r.error ? 'help error' : 'help';
        status.textContent = r.error ? `Couldn't read the mixer (${r.error}). Showing the names that would be sent.` : reset ? 'Reset preview: every channel goes back to its device name.' : '';
        show(r.entries);
      } catch (err) { status.className = 'help error'; status.textContent = err.message; }
    };
    const send = async (reset = false, confirmed = false) => {
      if (!confirmed && !confirm(reset ? 'Set every mixer channel back to its device name (VOX 1, V1, IEM 1…)?' : 'Rename the mixer channels for this plan?')) return;
      status.className = 'help'; status.textContent = 'Sending names to the mixer…';
      try {
        const r = await api(`/api/admin/studiolive/send/${st}/${plan.id}`, { method: 'POST', body: { reset, confirm: confirmed } });
        const ok = r.results.filter((x) => x.ok).length;
        status.className = ok === r.results.length ? 'help ok-text' : 'help error';
        status.textContent = ok === r.results.length ? `✓ All ${ok} channel names are on the mixer.` : `${ok} of ${r.results.length} names took. See the list below.`;
        show(r.results, { sent: true });
      } catch (err) {
        if (err.data?.needsConfirm && confirm('A service is running right now. The scribble strips will change on the console. Rename anyway?')) return send(reset, true);
        status.className = 'help error'; status.textContent = err.message;
      }
    };
    return el('div', { class: 'section' },
      el('h2', {}, 'Mixer channel names'),
      intro('Names the StudioLive channels after this plan’s mic and IEM people.', 'Clean vocal “Alex”, tuned vocal “V1. Alex”, aux mix “IEM 1 - Alex”. Channels with nobody on them go back to the device name. Nothing changes on the console until you press Send.'),
      el('div', { class: 'row' },
        el('button', { onclick: () => preview(false) }, 'Preview names'),
        el('button', { class: 'primary', onclick: () => send(false) }, 'Send names to mixer'),
        el('button', { class: 'ghost', onclick: () => send(true) }, 'Reset to device names')),
      status, box);
  }

  function renderPlan(root, data, meta, activeId, reload) {
    const { plan, teams, conflicts } = data;
    const conflictIds = new Set(conflicts.map((c) => c.deviceId));

    // device -> who has it (for the "in use" hint)
    const usage = new Map();
    for (const t of teams) for (const m of t.members) for (const f of ['mic', 'iem', 'other']) if (m[f]) usage.set(m[f].id, m.name);

    const header = el('div', { class: 'section plain' },
      el('div', { class: 'row' },
        el('h2', { style: 'margin:0' }, `${plan.dates}${plan.title ? `: ${plan.title}` : ''}`),
        plan.id === activeId ? el('span', { class: 'badge live' }, 'Showing on Backstage') : el('span', { class: 'badge' }, 'Not on Backstage'),
        el('a', { href: plan.url, target: '_blank', rel: 'noopener' }, 'Open in Planning Center ↗'),
      ),
      intro('Changes save as you pick and show on Backstage within a second.', '“Show” puts someone on Backstage even without a device (Worship Team is on by default); anyone with a device always shows. Picking a mic also picks its linked IEM; you can still change the IEM on its own. Worship Team and speaking-pastor choices are remembered for future plans (other teams are set by hand each week): an amber dot in a dropdown means it was filled in from last time.'),
      meta?.times?.length ? el('p', { class: 'help' }, meta.times.map((t) => `${t.name || (t.type === 'service' ? 'Service' : t.type)} ${new Date(t.startsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: churchTz() })}`).join(', ')) : null,
    );

    const conflictBox = conflicts.length ? el('div', { class: 'section conflicts' },
      el('h2', {}, 'Conflicts'),
      el('ul', {}, conflicts.map((c) => el('li', {}, `${c.deviceName} is assigned to ${c.people.join(' and ')}`)))) : null;

    const blocks = teams.map((team) => {
      const rows = team.members.map((m) => {
        const cell = (field) => {
          const current = m[field]?.id || '';
          const others = new Map([...usage].filter(([id, name]) => name !== m.name && id));
          const sel = el('select', {
            onchange: async (e) => {
              try {
                const r = await api(`/api/admin/plans/${plan.id}/assignments/${encodeURIComponent(m.key)}`, { method: 'PUT', body: { field, deviceId: e.target.value || null, scope: m.scope || null } });
                const other = field === 'mic' ? 'iem' : 'mic';
                if (field !== 'other' && other in (r.changes || {})) {
                  const d = devices.find((x) => x.id === r.changes[other]);
                  toast(d ? `Saved ${m.name}, with ${d.name} linked.` : `Saved ${m.name}, and cleared the linked ${other.toUpperCase()}.`);
                } else toast(`Saved ${m.name}`);
                reload();
              } catch (err) { toast(err.message, true); }
            },
          }, deviceOptions(field, current, others));
          // Yellow when this person's mic and IEM aren't a pair (e.g. VOX 1 with IEM 5).
          const outOfSync = m.mismatch && (field === 'mic' || field === 'iem');
          // Amber dot inside the dropdown = filled in automatically from last time (not picked for this plan yet).
          const remembered = m[field]?.source === 'default';
          if (remembered) sel.title = 'Filled in automatically from last time. Pick it again (or another) to set it for this plan.';
          return el('td', { class: [current && conflictIds.has(current) ? 'conflict' : '', outOfSync ? 'mismatch' : ''].join(' ') },
            // The warning hangs under the dropdown (it doesn't push it up), so both dropdowns stay in line.
            el('div', { class: 'select-wrap' + (remembered ? ' remembered' : '') }, sel, remembered ? el('i', { class: 'auto-dot', 'aria-label': 'remembered from last time' }) : null,
              outOfSync && field === 'iem'
                ? el('div', { class: 'mismatch-note' }, `⚠ ${m.mic.name} is paired with ${m.mismatch.pairedIem || 'another IEM'}`)
                : null));
        };
        // "Show on dashboard": always on (and locked) while they have a device.
        const showBox = el('input', {
          type: 'checkbox',
          checked: m.shown,
          disabled: m.hasDevice,
          title: m.hasDevice ? 'Shown because they have a device assigned' : 'Show this person on Backstage even without a device',
          onchange: async (e) => {
            try {
              await api('/api/admin/visibility', { method: 'PUT', body: { teamId: team.id, key: m.key, show: e.target.checked } });
              toast(`${m.name} ${e.target.checked ? 'will show' : 'hidden'} on Backstage`);
              reload();
            } catch (err) { toast(err.message, true); }
          },
        });
        return el('tr', { class: m.mismatch ? 'has-note' : '' },
          el('td', { class: 'show-cell' }, showBox),
          el('td', { class: 'person-cell' + (m.shown ? '' : ' unassigned') },
            avatar(m),
            el('div', {},
            el('div', { class: 'person-name' }, m.name, m.status === 'U' ? el('span', { class: 'status-U' }, '  unconfirmed') : null),
            el('div', { class: 'help' }, m.positions.join(', ')),
            m.arrivedAt ? el('div', { class: 'arrived-note' }, `✓ Arrived ${new Date(m.arrivedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: churchTz() })}`) : null),
            m.extra ? el('button', {
              class: 'small danger',
              onclick: async () => { await api(`/api/admin/plans/${plan.id}/extras/${encodeURIComponent(m.key)}`, { method: 'DELETE' }); reload(); },
            }, 'Remove') : null),
          cell('mic'),
          cell('iem'),
          cell('other'));
      });
      // Collapsible: Worship & Production (and added guests) start open, other teams closed.
      // A team you open or close stays that way on this computer.
      const open = teamOpen(team);
      const withDevice = team.members.filter((m) => m.hasDevice).length;
      const shown = team.members.filter((m) => m.shown).length;
      const block = el('div', { class: 'section team-block' + (team.inFilter ? '' : ' dim') + (open ? ' open' : '') });
      const body = el('div', { class: 'table-wrap team-body' + (open ? '' : ' hidden') }, el('table', { class: 'assign-table' },
        el('thead', {}, el('tr', {}, el('th', { title: 'Show on Backstage' }, 'Show'), el('th', { style: 'width:34%' }, 'Person'), el('th', {}, 'Mic'), el('th', {}, 'IEM'), el('th', {}, 'Other'))),
        el('tbody', {}, rows)));
      const head = el('button', {
        class: 'team-head team-toggle',
        'aria-expanded': String(open),
        onclick: () => {
          const nowOpen = body.classList.toggle('hidden') === false;
          block.classList.toggle('open', nowOpen);
          head.setAttribute('aria-expanded', String(nowOpen));
          rememberTeamOpen(team.id, nowOpen);
        },
      },
        el('span', { class: 'chev' }, '▸'),
        el('h3', {}, team.name),
        el('span', { class: 'help' }, `${team.members.length} ${team.members.length === 1 ? 'person' : 'people'}, ${withDevice} with devices, ${shown} shown`),
        team.inFilter ? null : el('span', { class: 'badge' }, 'hidden on Backstage'));
      block.append(head, body);
      return block;
    });

    const guestName = el('input', { placeholder: 'Name (e.g. Guest Speaker)' });
    const guestRole = el('input', { placeholder: 'Role' });
    const guests = el('div', { class: 'section' },
      el('h2', {}, 'Add someone not in Planning Center'),
      el('form', {
        class: 'row',
        onsubmit: async (e) => {
          e.preventDefault();
          try {
            await api(`/api/admin/plans/${plan.id}/extras`, { method: 'POST', body: { name: guestName.value, role: guestRole.value } });
            reload();
          } catch (err) { toast(err.message, true); }
        },
      }, guestName, guestRole, el('button', { class: 'primary', type: 'submit' }, 'Add')),
    );

    const reset = el('div', { class: 'row' },
      el('button', {
        class: 'danger',
        onclick: async () => {
          if (!confirm('Clear this plan\'s manual changes and go back to everyone\'s remembered defaults?')) return;
          await api(`/api/admin/plans/${plan.id}/reset`, { method: 'POST' });
          reload();
        },
      }, 'Reset this plan to defaults'));

    if (!devices.length) {
      root.replaceChildren(header, el('div', { class: 'section' },
        el('p', {}, 'You have no microphones or IEMs yet.'),
        el('button', { class: 'primary', onclick: () => switchTab('devices') }, 'Add devices')));
      return;
    }
    root.replaceChildren(header, conflictBox || '', ...blocks, guests, mixerNames(plan, meta), reset);
  }

  // ---- Live tab ---------------------------------------------------------------------------
  let livePoll = null;
  const fmtDur = (secs) => {
    secs = Math.max(0, Math.round(secs || 0));
    const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  };
  const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: churchTz() });

  async function renderLive() {
    const root = $('tab-live');
    const minutesSel = el('select', {}, [[30, '30 minutes'], [60, '1 hour'], [120, '2 hours']].map(([v, t]) => el('option', { value: v, selected: v === 60 }, t)));
    const statusBox = el('div');
    const tableBox = el('div');
    const controls = el('div', { class: 'row' });
    root.replaceChildren(
      el('div', { class: 'page-head' }, el('h1', {}, 'Live timing'),
        el('button', { onclick: () => openPage('live') }, 'Live timing settings')),
      el('div', { class: 'section' },
        el('h2', {}, 'Production test'),
        intro('Record item times any time, without a service.', 'Click through ProPresenter and watch item times update here and on Backstage. Test times are saved separately and never mix with real service times. The dashboard shows a “TEST MODE” badge while it’s on, and it turns itself off when the time runs out. During a real service time, real recording always takes priority.'),
        controls),
      el('div', { class: 'section' }, el('h2', {}, 'Right now'), statusBox),
      el('div', { class: 'section' },
        el('h2', {}, 'Service timing'),
        intro('How long each item was live in ProPresenter, per service time.', 'Recorded during service times only, never rehearsals. Totals count the main service only; pre-service items like the countdown keep their own time. Past weeks are under History.'),
        tableBox));

    let busy = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        const d = await api('/api/admin/live');
        draw(d);
      } catch (err) {
        statusBox.replaceChildren(el('p', { class: 'error' }, err.message));
      } finally { busy = false; }
    }

    function draw(d) {
      const testOn = Boolean(d.test && d.test.until > d.now);
      const realWindow = d.window && !d.window.test;

      // Controls
      controls.replaceChildren(
        testOn
          ? el('span', { class: 'badge test' }, `Test mode on until ${clock(d.test.until)}`)
          : el('span', { class: 'badge' }, 'Test mode off'),
        testOn
          ? el('button', { class: 'danger', onclick: async () => { await api('/api/admin/live/test', { method: 'DELETE' }); toast('Turned production test mode off.'); refresh(); } }, 'Stop test')
          : el('span', { class: 'row' }, minutesSel, el('button', {
            class: 'primary',
            disabled: !d.plan,
            onclick: async () => {
              await api('/api/admin/live/test', { method: 'POST', body: { minutes: Number(minutesSel.value) } });
              toast('Production test mode is on. Click through ProPresenter.');
              refresh();
            },
          }, 'Start production test')));

      // Status
      const matched = d.items.find((i) => i.id === d.matchedItemId);
      const ppLine = !d.propresenter.enabled
        ? el('span', { class: 'error' }, 'ProPresenter is not turned on in Settings.')
        : d.propresenter.connected
          ? el('span', { class: 'ok-text' }, '● Connected')
          : el('span', { class: 'error' }, `● Not connected${d.propresenter.error ? ` — ${d.propresenter.error}` : ''}`);
      const mode = realWindow
        ? `Recording the ${clock(d.window.start)} service`
        : testOn ? 'Recording test times' : 'Not recording (outside service times — start a production test to try it)';
      statusBox.replaceChildren(el('dl', { class: 'facts' },
        el('dt', {}, 'Plan on Backstage'), el('dd', {}, d.plan ? `${d.plan.serviceTypeName ? `${d.plan.serviceTypeName}, ` : ''}${d.plan.dates}` : 'None'),
        el('dt', {}, 'ProPresenter'), el('dd', {}, ppLine),
        el('dt', {}, 'On screen now'), el('dd', {}, d.propresenter.activePresentation || el('span', { class: 'muted' }, 'Nothing is on screen in ProPresenter.')),
        el('dt', {}, 'Matched item'), el('dd', {},
          matched ? el('strong', {}, matched.title)
            : d.propresenter.activePresentation ? el('span', { class: 'warn-text' }, 'No match — rename the presentation (or the plan item) so the titles agree')
              : el('span', { class: 'muted' }, '—')),
        el('dt', {}, 'Timing'), el('dd', {}, mode)));

      // Service timing: one column per service time (plus Test when there are test times).
      const services = (d.plan?.times || []).filter((t) => t.type === 'service');
      const cols = services.map((t) => ({ id: t.id, label: clock(t.startsAt), test: false }));
      if (d.records.test || d.current?.planTimeId === 'test') cols.push({ id: 'test', label: 'Test', test: true });
      const secsFor = (col, id) => (d.records[col.id]?.[id] || 0)
        + (d.current?.planTimeId === col.id && d.current.itemId === id ? Math.max(0, (d.now - d.current.startedAt) / 1000) : 0);
      const items = d.items.filter((i) => i.type !== 'header');
      const known = new Set(items.map((i) => i.id));
      const counts = (id) => !known.has(id) || items.find((i) => i.id === id).position === 'during';
      const totalFor = (col) => {
        const ids = new Set([...Object.keys(d.records[col.id] || {}), ...(d.current?.planTimeId === col.id ? [d.current.itemId] : [])]);
        return [...ids].reduce((a, id) => a + (counts(id) ? secsFor(col, id) : 0), 0);
      };
      if (!items.length) { tableBox.replaceChildren(el('p', { class: 'muted' }, 'No plan is loaded yet. Check Admin → Planning Center.')); return; }
      if (!cols.length) { tableBox.replaceChildren(el('p', { class: 'muted' }, 'This plan has no service times in Planning Center.')); return; }
      tableBox.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'timing-table' },
        el('thead', {}, el('tr', {},
          el('th', {}, 'Item'), el('th', {}, 'Planned'),
          cols.map((c) => el('th', {}, c.label, d.records[c.id] ? el('button', {
            class: 'small ghost danger',
            title: c.test ? 'Clear test times' : 'Clear recorded times for this service',
            onclick: async () => {
              if (!confirm(c.test ? 'Clear all test times for this plan?' : `Clear the recorded times for the ${c.label} service?`)) return;
              await api(`/api/admin/plans/${d.plan.id}/live/${c.id}`, { method: 'DELETE' });
              toast(c.test ? 'Cleared the test times.' : `Cleared the ${c.label} service times.`);
              refresh();
            },
          }, 'Clear') : null)))),
        el('tbody', {},
          items.map((i) => el('tr', { class: [d.current?.itemId === i.id ? 'live-row' : '', i.position !== 'during' ? 'prepost' : ''].join(' ') },
            el('td', {}, i.title),
            el('td', { class: 'num' }, i.length ? fmtDur(i.length) : ''),
            cols.map((c) => {
              const secs = secsFor(c, i.id);
              const isLive = d.current?.planTimeId === c.id && d.current.itemId === i.id;
              return el('td', { class: 'num' + (i.length && secs > i.length ? ' over' : '') }, secs ? fmtDur(secs) : '',
                isLive ? el('span', { class: 'badge ' + (c.test ? 'test' : 'live') }, c.test ? 'TEST' : 'LIVE') : null);
            }))),
          el('tr', { class: 'total' },
            el('td', {}, 'Main service total'),
            el('td', { class: 'num' }, fmtDur(items.filter((i) => i.position === 'during').reduce((a, i) => a + (i.length || 0), 0))),
            cols.map((c) => { const t = totalFor(c); return el('td', { class: 'num' }, t ? fmtDur(t) : ''); }))))));
    }

    await refresh();
    livePoll = setInterval(refresh, 1000);
  }

  // ---- History tab -----------------------------------------------------------------------
  // Past services with recorded item times: planned vs actual, recurring-item trends, CSV.
  // "Sunday, December 14, 2026" or "December 14, 2026" → "Dec 14"
  const shortDate = (d) => { const m = String(d).match(/([A-Z][a-z]{2})[a-z]*\.? (\d{1,2})\b/); return m ? `${m[1]} ${m[2]}` : String(d); };
  const signed = (secs) => (secs > 0 ? `+${fmtDur(secs)}` : secs < 0 ? `−${fmtDur(-secs)}` : '±0:00');
  const deltaClass = (secs, planned) => (secs == null ? '' : secs > Math.max(30, planned * 0.05) ? 'over' : secs < 0 ? 'under' : '');

  // Planned against actual: blue up to whichever ends first, then red for the time it ran
  // past plan or green for the time it left over. Used by a service's recap and by Trends.
  const planBar = (planned, actual, pLabel = fmtDur(planned), aLabel = fmtDur(actual)) => {
    const total = Math.max(planned || 0, actual || 0);
    if (!planned || !total) return '';
    const base = (Math.min(planned, actual) / total) * 100;
    return el('span', { class: 'rbar', title: `Planned ${pLabel}, ran ${aLabel}` },
      el('span', { class: 'rb-on', style: `width:${base}%` }),
      el('span', { class: `rb-rest ${actual > planned ? 'long' : 'short'}`, style: `width:${100 - base}%` }));
  };

  async function renderHistory() {
    const root = $('tab-history');
    root.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    let data;
    try { data = await api('/api/admin/history'); } catch (err) { root.replaceChildren(el('p', { class: 'error' }, err.message)); return; }
    const { plans, trends } = data;

    if (!plans.length) {
      root.replaceChildren(el('div', { class: 'section' },
        el('h2', {}, 'History'),
        el('p', { class: 'muted' }, 'No services recorded yet. Item times are recorded automatically during Planning Center service times while ProPresenter is connected, and the sound level while the Level meter is receiving (production tests aren’t included).')));
      return;
    }

    // Trends across recent weeks
    const t = trends;
    const trendsBox = el('div', { class: 'section' },
      el('div', { class: 'row', style: 'justify-content:space-between' },
        el('h2', { style: 'margin:0' }, `Trends over the last ${t.weeks} week${t.weeks === 1 ? '' : 's'}`),
        el('a', { class: 'btn', href: '/api/admin/history/export.csv' }, 'Export all (CSV)')),
      t.service ? el('p', {}, 'Average service: ',
        el('strong', {}, fmtDur(t.service.avgActual)), ` actual vs ${fmtDur(t.service.avgPlanned)} planned `,
        el('span', { class: `delta ${deltaClass(t.service.avgActual - t.service.avgPlanned, t.service.avgPlanned)}` }, `(${signed(t.service.avgActual - t.service.avgPlanned)})`),
        ` across ${t.service.services} service${t.service.services === 1 ? '' : 's'}.`) : null,
      t.sound ? el('p', {}, 'Average sound level: ',
        el('strong', {}, `${t.sound.avgLeq.toFixed(1)} dB(${t.sound.curve})`), ` Leq, peaks around ${t.sound.avgPeak.toFixed(1)}, loudest service ${t.sound.loudest.toFixed(1)}`,
        ` across ${t.sound.services} service${t.sound.services === 1 ? '' : 's'}.`) : null,
      t.items.length
        // Items × weeks (the "Monitor grid" layout): a habit (over every week) and one bad week look different.
        // Only running long is tinted; on time or short stays plain.
        ? el('div', { class: 'table-wrap' }, el('table', { class: 'timing-table trend-grid' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Recurring item'),
            (t.columns || []).map((c) => el('th', { title: c.dates }, shortDate(c.dates))),
            el('th', {}, 'Avg planned'), el('th', {}, 'Avg difference'))),
          el('tbody', {}, t.items.map((i) => el('tr', {},
            el('td', {}, i.title),
            (i.byWeek || []).map((v, n) => el('td', { class: `num cell ${v != null && deltaClass(v, i.avgPlanned) === 'over' ? 'over' : ''}` },
              v == null ? el('span', { class: 'muted' }, '—') : [signed(v), planBar(i.plannedByWeek?.[n] ?? i.avgPlanned, (i.plannedByWeek?.[n] ?? i.avgPlanned) + v)])),
            el('td', { class: 'num' }, fmtDur(i.avgPlanned)),
            el('td', { class: `num delta ${deltaClass(i.avgDelta, i.avgPlanned)}` }, signed(i.avgDelta), planBar(i.avgPlanned, i.avgPlanned + i.avgDelta)))))),
          el('p', { class: 'help' }, 'Each week shows how far over or under plan the item ran (averaged across that week’s service times). In each bar, blue is planned time used, red is time past plan, and green is planned time left over. An amber cell means it ran long that week.'))
        : el('p', { class: 'help' }, 'Trends for recurring items (Welcome, Message, Announcements…) appear once two or more weeks are recorded. Songs are left out because they change each week.'));

    // One card per recorded plan; click to expand planned vs actual per item
    const cards = plans.map((p) => {
      const body = el('div', { class: 'hist-body hidden' });
      const card = el('div', { class: 'section hist-card' },
        el('button', {
          class: 'hist-head',
          onclick: async () => {
            const open = body.classList.toggle('hidden') === false;
            card.classList.toggle('open', open);
            if (open && !body.childElementCount) body.replaceChildren(await historyTable(p, () => renderHistory()));
          },
        },
          el('span', { class: 'chev' }, '▸'),
          el('span', { class: 'hist-title' }, el('strong', {}, p.dates), el('span', { class: 'help' }, [p.serviceTypeName, p.title].filter(Boolean).join(', '))),
          el('span', { class: 'hist-svcs' }, p.services.map((s) => el('span', { class: 'pill-time' },
            `${s.label} `, el('strong', {}, fmtDur(s.actual)),
            s.delta != null ? el('span', { class: `delta ${deltaClass(s.delta, s.planned)}` }, ` ${signed(s.delta)}`) : null,
            s.sound ? el('span', { class: `snd ${soundClass(s.sound.leq, s.sound)}`, title: `Leq over the service, dB(${s.sound.curve})` }, `, ${s.sound.leq.toFixed(1)} dB`) : null)))),
        body);
      return card;
    });

    root.replaceChildren(el('div', { class: 'page-head' }, el('h1', {}, 'History')), trendsBox, el('h2', { class: 'hist-h' }, 'Recorded services'), ...cards);
  }

  const soundClass = (v, s) => (v == null || s.alarm == null ? '' : v >= s.alarm ? 'loud' : v >= s.warn ? 'warn' : '');

  async function historyTable(p, reload) {
    const d = await api(`/api/admin/history/${encodeURIComponent(p.planId)}`);
    const wrap = el('div', { class: 'recap' });
    if (!d.services.length) { wrap.append(el('p', { class: 'help' }, 'No item times were recorded for this service.')); return wrap; }
    // Headings with nothing under them are left out; the rest become group rows.
    const rows = d.items.filter((i) => i.type !== 'header' || i.section?.items);
    const part = { pre: 'Pre', during: 'During', post: 'Post' };
    const dur = (secs) => {   // 9m 41s, 1h 2m, 3s: easier to read down a column than 9:41
      secs = Math.round(Math.abs(secs || 0));
      const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), x = secs % 60;
      return h ? `${h}h ${m}m${x ? ` ${x}s` : ''}` : m ? `${m}m${x ? ` ${x}s` : ''}` : `${x}s`;
    };
    const diff = (secs) => (secs > 0 ? `+${dur(secs)}` : secs < 0 ? `−${dur(secs)}` : 'On time');
    const diffClass = (secs) => (secs > 0 ? 'long' : secs < 0 ? 'short' : 'even');
    let pick = 0;

    const bar = (planned, actual) => planBar(planned, actual, dur(planned), dur(actual));

    const draw = () => {
      const s = d.services[pick], pt = s.planTimeId;
      const timed = rows.filter((i) => i.type !== 'header' && i.length && i.actual[pt]).map((i) => ({ i, delta: i.actual[pt] - i.length }));
      const longest = timed.filter((x) => x.delta > 0).sort((x, y) => y.delta - x.delta)[0];
      const earliest = timed.filter((x) => x.delta < 0).sort((x, y) => x.delta - y.delta)[0];
      const peakClass = (v) => (v == null ? '' : soundClass(v, s.sound || {}));

      const tile = (label, big, cls, sub) => el('div', { class: 'rtile' },
        el('div', { class: 'rt-label' }, label), el('div', { class: `rt-big ${cls || ''}` }, big), sub ? el('div', { class: 'rt-sub' }, sub) : null);
      const tiles = el('div', { class: 'rtiles' },
        tile('Service', dur(s.actual), '', s.delta != null ? el('span', {}, el('span', { class: `rdiff ${diffClass(s.delta)}` }, diff(s.delta)), ` against ${dur(s.planned)} planned`) : null),
        longest ? tile('Ran longest', el('span', { class: 'rdiff long' }, diff(longest.delta)), '', `${longest.i.title}, ${dur(longest.i.actual[pt])} of ${dur(longest.i.length)}`)
          : tile('Ran longest', 'Nothing', 'muted', 'Every item finished on time or early.'),
        earliest ? tile('Finished earliest', el('span', { class: 'rdiff short' }, diff(earliest.delta)), '', `${earliest.i.title}, ${dur(earliest.i.actual[pt])} of ${dur(earliest.i.length)}`) : null,
        s.sound ? tile('Sound', `${s.sound.leq.toFixed(1)} dB(${s.sound.curve})`, soundClass(s.sound.leq, s.sound),
          `Peak ${s.sound.peak != null ? s.sound.peak.toFixed(1) : 'not recorded'}, ${s.sound.overWarnMin} min over amber, ${s.sound.overAlarmMin} over red`) : null);

      const head = el('tr', {}, el('th', {}, 'Part'), el('th', {}, 'Item'), el('th', { class: 'rb-col' }, ''),
        el('th', { class: 'num' }, 'Planned'), el('th', { class: 'num' }, 'Actual'), el('th', { class: 'num' }, 'Difference'),
        el('th', { class: 'num', title: 'Loudest moment while the item was live in ProPresenter' }, 'Peak'),
        el('th', { class: 'num', title: 'Average level while the item was live in ProPresenter' }, 'Avg dB'));
      const body = rows.map((i) => {
        if (i.type === 'header') {
          const a = i.section.actual[pt], so = i.section.sound?.[pt];
          return el('tr', { class: 'rgroup' }, el('td', { colspan: 4 }, i.title),
            el('td', { class: 'num' }, a ? dur(a) : ''), el('td', {}),
            el('td', { class: `num ${peakClass(so?.peak)}` }, so?.peak != null ? so.peak.toFixed(1) : ''),
            el('td', { class: 'num' }, so ? so.leq.toFixed(1) : ''));
        }
        const a = i.actual[pt], so = i.sound?.[pt], delta = a && i.length ? a - i.length : null;
        return el('tr', {},
          el('td', {}, part[i.position] ? el('span', { class: `rpart ${i.position}` }, part[i.position]) : ''),
          el('td', { class: 'ritem' }, i.title),
          el('td', { class: 'rb-col' }, a && i.length ? bar(i.length, a) : ''),
          el('td', { class: 'num muted' }, i.length ? dur(i.length) : ''),
          el('td', { class: 'num ract' }, a ? dur(a) : el('span', { class: 'muted' }, 'Not live')),
          el('td', { class: `num rdiff ${delta == null ? '' : diffClass(delta)}` }, delta == null ? '' : diff(delta)),
          el('td', { class: `num ${peakClass(so?.peak)}` }, so?.peak != null ? so.peak.toFixed(1) : ''),
          el('td', { class: 'num' }, so ? so.leq.toFixed(1) : ''));
      });
      const times = d.services.length > 1 ? el('div', { class: 'recap-times', role: 'tablist', 'aria-label': 'Service time' },
        d.services.map((x, n) => el('button', { role: 'tab', 'aria-selected': String(n === pick), class: n === pick ? 'on' : '', onclick: () => { pick = n; draw(); } }, x.label))) : null;
      wrap.replaceChildren(
        d.hasSnapshot ? '' : el('p', { class: 'help' }, 'This was recorded before plan copies were saved, so item names come from the current plan where possible.'),
        times || '', tiles,
        el('div', { class: 'table-wrap' }, el('table', { class: 'recap-table' }, el('thead', {}, head), el('tbody', {}, body))),
        s.sound ? el('p', { class: 'help' }, `Peak and Avg dB are measured while each item was live in ProPresenter, dB(${s.sound.curve}). Sound was measured for ${s.sound.minutes} minutes${s.sound.source ? ` by ${s.sound.source}` : ''}.`) : '');
    };
    draw();
    return el('div', {}, wrap,
      d.chat?.length ? el('details', { class: 'hist-chat' },
        el('summary', {}, `Production chat (${d.chat.length} message${d.chat.length === 1 ? '' : 's'})`),
        el('table', { class: 'timing-table' }, el('tbody', {}, d.chat.map((m) => el('tr', {},
          el('td', { class: 'num' }, new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: churchTz() })),
          el('td', {}, el('strong', {}, m.from), ` to ${m.to === 'all' ? 'everyone' : m.to}`),
          el('td', {}, m.cue ? el('strong', {}, m.text) : m.text, m.item ? el('div', { class: 'help' }, `during ${m.item}`) : ''),
          el('td', { class: 'help' }, Object.keys(m.acks || {}).length ? `Got it: ${Object.keys(m.acks).join(', ')}` : '')))))) : '',
      el('div', { class: 'row', style: 'margin-top:0.7rem' },
        el('a', { class: 'btn', href: `/api/admin/history/export.csv?planId=${encodeURIComponent(p.planId)}` }, 'Export this service (CSV)'),
        el('button', {
          class: 'ghost danger',
          onclick: async () => {
            if (!confirm(`Delete the recorded times and sound levels for ${p.dates}? This can’t be undone.`)) return;
            await api(`/api/admin/history/${encodeURIComponent(p.planId)}`, { method: 'DELETE' });
            toast(`Deleted the recorded times for ${p.dates}.`); reload();
          },
        }, 'Delete these times')));
  }

  // ---- Devices tab -------------------------------------------------------------------
  // A section intro: one short line, with the longer explanation behind "More".
  function intro(short, ...more) {
    const visible = el('p', { class: 'help' }, short);
    if (!more.length) return el('div', { class: 'intro' }, visible);
    return el('div', { class: 'intro' }, visible, el('details', {}, el('summary', {}, 'More'), el('div', { class: 'more help' }, ...more)));
  }

  // A table row that shows plain text and turns into inputs when clicked (or Enter when focused).
  // Done, Escape or Enter in a text box puts it back. Only one row is open at a time.
  function clickEditRow(label, view, editor, actions = () => []) {
    const tr = el('tr', { class: 'click-edit', tabindex: 0, title: `Click to change ${label}` });
    const close = () => {
      tr.classList.remove('editing');
      tr.replaceChildren(...view(), el('td', { class: 'row-actions' }));
    };
    tr.open = () => {
      if (tr.classList.contains('editing')) return;
      document.querySelectorAll('tr.click-edit.editing').forEach((r) => r.close());
      tr.classList.add('editing');
      tr.replaceChildren(...editor(), el('td', { class: 'row-actions' }, el('button', { class: 'small', onclick: (e) => { e.stopPropagation(); close(); tr.focus(); } }, 'Done'), ...actions()));
      tr.querySelector('input:not([type="checkbox"]), select')?.focus();
    };
    tr.close = close;
    tr.addEventListener('click', (e) => { if (!e.target.closest('button, a, input, select, label')) tr.open(); });
    tr.addEventListener('keydown', (e) => {
      const editing = tr.classList.contains('editing');
      if (!editing && e.key === 'Enter' && e.target === tr) { e.preventDefault(); tr.open(); }
      else if (editing && (e.key === 'Escape' || (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox'))) { e.preventDefault(); close(); tr.focus(); }
    });
    close();
    return tr;
  }

  async function renderDevices() {
    const root = $('tab-devices');
    devices = await api('/api/admin/devices');

    const saveTimers = new Map();
    const save = (d, patch) => {
      Object.assign(d, patch);
      clearTimeout(saveTimers.get(d.id));
      saveTimers.set(d.id, setTimeout(async () => {
        try { await api(`/api/admin/devices/${d.id}`, { method: 'PUT', body: d }); toast(`Saved ${d.name}.`); } catch (err) { toast(err.message, true); }
      }, 400));
    };
    const move = async (d, dir) => {
      const i = devices.indexOf(d);
      const j = i + dir;
      if (j < 0 || j >= devices.length) return;
      [devices[i], devices[j]] = [devices[j], devices[i]];
      await api('/api/admin/devices-order', { method: 'PUT', body: { ids: devices.map((x) => x.id) } });
      renderDevices();
    };

    const linkSelect = (d) => {
      const partners = devices.filter((x) => x.type === (d.type === 'mic' ? 'iem' : 'mic'));
      return el('select', {
        onchange: async (e) => {
          try {
            await api(`/api/admin/devices/${d.id}/link`, { method: 'PUT', body: { linkedId: e.target.value || null } });
            const partner = devices.find((x) => x.id === e.target.value);
            toast(partner ? `Linked ${d.name} with ${partner.name}.` : `${d.name} is no longer linked.`);
            renderDevices();
          } catch (err) { toast(err.message, true); }
        },
      }, el('option', { value: '' }, '— none —'), partners.map((p) => el('option', { value: p.id, selected: p.id === d.linkedId }, p.name)));
    };

    // StudioLive channel numbers (Admin → Sound meters and mixer).
    const mixerInput = (d, key, title) => el('td', { style: 'width:5.5rem' }, el('input', {
      type: 'number', min: 1, max: 200, value: d[key] ?? '', title, placeholder: '—',
      oninput: (e) => save(d, { [key]: e.target.value === '' ? null : Number(e.target.value) }),
    }));
    const table = (type, label) => {
      const list = devices.filter((d) => d.type === type);
      return el('div', { class: 'section' },
        el('div', { class: 'row', style: 'justify-content:space-between' },
          el('h2', { style: 'margin:0' }, `${label} (${list.length})`),
          el('button', {
            class: 'primary',
            onclick: async () => {
              const n = list.length + 1;
              await api('/api/admin/devices', { method: 'POST', body: { type, name: type === 'mic' ? `Mic ${n}` : type === 'iem' ? `IEM ${n}` : 'New item', channel: type === 'other' ? '' : String(n) } });
              renderDevices();
            },
          }, `+ Add ${type === 'mic' ? 'mic' : type === 'iem' ? 'IEM' : 'item'}`)),
        list.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'devices-table click-table' },
          el('thead', {}, el('tr', {}, ['', 'Name', 'Channel', 'Frequency', 'Type / model', type === 'mic' ? 'Linked IEM' : type === 'iem' ? 'Linked mic' : '',
            ...(type === 'iem' ? ['Mixer aux'] : ['Mixer ch', type === 'mic' ? 'Tuned ch' : '']), 'Notes', ''].map((h) => el('th', {}, h)))),
          el('tbody', {}, list.map((d) => clickEditRow(d.name, () => {
            const partner = devices.find((x) => x.id === d.linkedId);
            const n = (v) => (v == null || v === '' ? el('span', { class: 'muted' }, '—') : String(v));
            return [
              el('td', { style: 'white-space:nowrap' },
                el('button', { class: 'small ghost move', title: 'Move up', 'aria-label': `Move ${d.name} up`, onclick: () => move(d, -1) }, '↑'),
                el('button', { class: 'small ghost move', title: 'Move down', 'aria-label': `Move ${d.name} down`, onclick: () => move(d, 1) }, '↓')),
              el('td', {}, el('strong', {}, d.name), d.active ? null : el('span', { class: 'chip' }, 'out of use')),
              el('td', {}, n(d.channel)),
              el('td', {}, n(d.frequency)),
              el('td', {}, n(d.kind)),
              el('td', {}, type === 'other' ? '' : partner ? partner.name : n('')),
              ...(type === 'iem' ? [el('td', {}, n(d.mixerAux))] : [el('td', {}, n(d.mixerCh)), el('td', {}, type === 'mic' ? n(d.mixerChTuned) : '')]),
              el('td', {}, d.notes || ''),
            ];
          }, () => [
            el('td', {}),
            el('td', {}, el('input', { value: d.name, 'aria-label': 'Name', oninput: (e) => save(d, { name: e.target.value }) }),
              el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: d.active, onchange: (e) => save(d, { active: e.target.checked }) }), 'In use')),
            el('td', { style: 'width:6rem' }, el('input', { value: d.channel, 'aria-label': 'Channel', oninput: (e) => save(d, { channel: e.target.value }) })),
            el('td', {}, el('input', { value: d.frequency, 'aria-label': 'Frequency', placeholder: 'e.g. 518.250 MHz', oninput: (e) => save(d, { frequency: e.target.value }) })),
            el('td', {}, el('input', { value: d.kind, 'aria-label': 'Type or model', placeholder: type === 'mic' ? 'Handheld / Headset' : type === 'iem' ? 'Pack / Wired' : 'DI / Pack / Mic', oninput: (e) => save(d, { kind: e.target.value }) })),
            el('td', {}, type === 'other' ? '' : linkSelect(d)),
            ...(type === 'iem'
              ? [mixerInput(d, 'mixerAux', 'Aux mix number on the StudioLive, named “IEM 1 - Alex”')]
              : [mixerInput(d, 'mixerCh', 'StudioLive input channel named “Alex”'), type === 'mic' ? mixerInput(d, 'mixerChTuned', 'StudioLive tuned vocal channel named “V1. Alex”') : el('td', {})]),
            el('td', {}, el('input', { value: d.notes, 'aria-label': 'Notes', oninput: (e) => save(d, { notes: e.target.value }) })),
          ], () => [el('button', {
            class: 'small danger',
            onclick: async (e) => {
              e.stopPropagation();
              if (!confirm(`Delete ${d.name}? It will be unassigned everywhere.`)) return;
              await api(`/api/admin/devices/${d.id}`, { method: 'DELETE' });
              renderDevices();
            },
          }, 'Delete')]))
          ))) : el('p', { class: 'muted' }, `No ${type === 'mic' ? 'microphones' : type === 'iem' ? 'in-ear monitors' : 'other devices'} yet. Add one with the button above.`));
    };

    root.replaceChildren(
      el('div', { class: 'page-head' }, el('h1', {}, 'Mics and IEMs')),
      el('div', { class: 'section' },
        el('h2', {}, 'Mic and IEM links'),
        intro('Picking a mic for someone also gives them its linked IEM.', 'You can still change the IEM per person, and picking just an IEM never adds a mic. Set links in the tables below, or pair them up by list order:'),
        el('button', {
          onclick: async () => {
            if (!confirm('Replace all links, pairing the 1st mic with the 1st IEM, 2nd with 2nd, and so on?')) return;
            const r = await api('/api/admin/devices/auto-link', { method: 'POST' });
            toast(`Linked ${r.linked} mic and IEM pairs by list order.`);
            renderDevices();
          },
        }, 'Pair mics and IEMs by list order')),
      intro('Your wireless gear. Click a row to change it; changes save as you type.'),
      table('mic', 'Microphones'),
      table('iem', 'In-ear monitors'),
      table('other', 'Other (acoustic packs, instrument mics, DIs…)'),
    );
  }

  // ---- Settings tab -------------------------------------------------------------------
  async function renderSettings() {
    const root = $('tab-settings');
    settings = await api('/api/admin/settings');
    const s = structuredClone(settings);

    const field = (label, input, help) => el('label', { class: 'field' }, el('span', {}, label), input, help ? el('div', { class: 'help' }, help) : null);
    const check = (label, obj, key) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: obj[key], onchange: (e) => { obj[key] = e.target.checked; } }), label);
    const themeSelect = (obj, key) => el('select', { onchange: (e) => { obj[key] = e.target.value; } },
      [['growpoint', 'GrowPoint (navy)'], ['pco-dark', 'Planning Center Dark'], ['pco-light', 'Planning Center Light']].map(([v, t]) => el('option', { value: v, selected: (obj[key] || 'growpoint') === v }, t)));
    s.display.announcements ??= { enabled: false, source: 'both', noteCategory: 'Announcements', hideInOrder: true };
    s.display.songNotes ??= { enabled: true, noteCategories: '' };
    s.display.holiday ??= { enabled: false, snow: true, lights: true, pile: true, caps: true, foh: true };
    s.display.startAlarm ??= { enabled: true, minutes: 2, title: 'Service starts in', message: 'Worship team to the stage' };
    s.display.startAlarm.foh ??= true;

    async function saveSection(section) {
      try {
        await api('/api/admin/settings', { method: 'PUT', body: { [section]: s[section] } });
        toast('Saved your settings.');
        settings = await api('/api/admin/settings');
      } catch (err) { toast(err.message, true); }
    }

    // Planning Center ---------------------------------------------------------------
    const appId = el('input', { value: s.pco.appId, placeholder: 'Application ID', autocomplete: 'off', oninput: (e) => { s.pco.appId = e.target.value.trim(); } });
    const secret = el('input', { type: 'password', value: s.pco.secret, placeholder: 'Secret', autocomplete: 'new-password', oninput: (e) => { s.pco.secret = e.target.value.trim(); } });
    const pcoResult = el('span', { class: 'help' });
    const stBox = el('div', { class: 'checklist' }, el('span', { class: 'muted' }, 'Connect to load service types…'));
    const teamBox = el('div', {}, el('span', { class: 'muted' }, 'Pick service types to load teams…'));
    const planSel = el('select', { onchange: (e) => { s.pco.planSelection = e.target.value; s.pco.pinnedServiceTypeId = e.target.selectedOptions[0]?.dataset.st || null; } });

    async function loadServiceTypes() {
      try {
        const types = await api('/api/admin/pco/service-types');
        stBox.replaceChildren(...types.map((t) => el('label', { class: 'check' },
          el('input', {
            type: 'checkbox',
            checked: s.pco.serviceTypeIds.includes(t.id),
            onchange: (e) => {
              s.pco.serviceTypeIds = e.target.checked ? [...s.pco.serviceTypeIds, t.id] : s.pco.serviceTypeIds.filter((x) => x !== t.id);
              loadTeams();
            },
          }), t.name)));
        loadTeams();
      } catch (err) {
        stBox.replaceChildren(el('span', { class: 'error' }, err.message));
      }
    }

    async function loadTeams() {
      if (!s.pco.serviceTypeIds.length) { teamBox.replaceChildren(el('span', { class: 'muted' }, 'Pick service types to load teams…')); return; }
      try {
        const teams = await api(`/api/admin/pco/teams?serviceTypeIds=${s.pco.serviceTypeIds.join(',')}`);
        const byId = new Map(teams.map((t) => [t.id, t]));
        s.pco.teamIds = s.pco.teamIds.filter((id) => byId.has(id));
        // Which teams show all their members by default (null = any team named like "Worship").
        const defaultShown = () => (Array.isArray(s.pco.defaultVisibleTeamIds)
          ? s.pco.defaultVisibleTeamIds
          : teams.filter((t) => /worship/i.test(t.name)).map((t) => t.id));
        const draw = () => {
          const chosen = s.pco.teamIds.map((id) => byId.get(id));
          const rest = teams.filter((t) => !s.pco.teamIds.includes(t.id));
          teamBox.replaceChildren(
            el('div', { class: 'help' }, 'Ticked teams appear on Backstage in this order. Leave all unticked to show every team. “Show everyone” puts all of that team’s scheduled people on Backstage even without a device (you can still turn people off one by one on This Service). People with a device always show.'),
            ...chosen.map((t, i) => el('div', { class: 'check' },
              el('input', { type: 'checkbox', checked: true, onchange: () => { s.pco.teamIds = s.pco.teamIds.filter((x) => x !== t.id); draw(); } }),
              el('span', { style: 'flex:1' }, t.name),
              el('label', { class: 'check small-check' },
                el('input', {
                  type: 'checkbox',
                  checked: defaultShown().includes(t.id),
                  onchange: (e) => {
                    const cur = defaultShown().filter((x) => x !== t.id);
                    s.pco.defaultVisibleTeamIds = e.target.checked ? [...cur, t.id] : cur;
                  },
                }), 'Show everyone'),
              el('button', { class: 'small ghost move', title: 'Move up', 'aria-label': `Move ${t.name} up`, disabled: i === 0, onclick: () => { const a = s.pco.teamIds; [a[i - 1], a[i]] = [a[i], a[i - 1]]; draw(); } }, '↑'),
              el('button', { class: 'small ghost move', title: 'Move down', 'aria-label': `Move ${t.name} down`, disabled: i === chosen.length - 1, onclick: () => { const a = s.pco.teamIds; [a[i + 1], a[i]] = [a[i], a[i + 1]]; draw(); } }, '↓'))),
            ...rest.map((t) => el('label', { class: 'check' },
              el('input', { type: 'checkbox', onchange: () => { s.pco.teamIds = [...s.pco.teamIds, t.id]; draw(); } }), t.name)),
          );
        };
        draw();
      } catch (err) {
        teamBox.replaceChildren(el('span', { class: 'error' }, err.message));
      }
    }

    // Leader column: pick from the item-note columns actually used in the current plan.
    const leaderBox = el('div', {}, el('span', { class: 'muted' }, 'Loading columns from Planning Center…'));
    async function loadLeaderColumns() {
      const chosen = () => String(s.pco.leaderNoteCategories || '').split(',').map((x) => x.trim()).filter(Boolean);
      const setChosen = (list) => { s.pco.leaderNoteCategories = list.join(', '); };
      let data = { categories: [] };
      try { data = await api('/api/admin/pco/note-categories'); } catch { /* fall back to manual entry */ }
      const names = new Set(data.categories.map((c) => c.name));
      const manual = el('input', {
        value: chosen().filter((c) => !names.has(c)).join(', '),
        placeholder: 'Other column name(s), comma-separated',
        oninput: (e) => setChosen([...chosen().filter((c) => names.has(c)), ...e.target.value.split(',').map((x) => x.trim()).filter(Boolean)]),
      });
      leaderBox.replaceChildren(
        el('p', { class: 'help' }, `Fallback: for items with no one in the Leader column, show the text from one of these item-note columns instead. These are the columns used in the current plan${data.plan ? ` (${data.plan})` : ''}:`),
        data.categories.length
          ? el('div', {}, data.categories.map((c) => el('label', { class: 'check', style: 'align-items:flex-start' },
            el('input', {
              type: 'checkbox',
              checked: chosen().includes(c.name),
              onchange: (e) => setChosen(e.target.checked ? [...chosen(), c.name] : chosen().filter((x) => x !== c.name)),
            }),
            el('span', {}, el('strong', {}, c.name), el('span', { class: 'help' }, ` — ${c.count} item(s), e.g. ${c.examples.join(', ')}`)))))
          : el('p', { class: 'muted' }, 'No item notes found in the current plan.'),
        field('Not listed? Type the column name', manual));
    }

    async function loadPlanChoices() {
      const { plans } = await api('/api/admin/plans').catch(() => ({ plans: [] }));
      planSel.replaceChildren(
        el('option', { value: 'auto', selected: s.pco.planSelection === 'auto' }, 'Automatic: the next or current service'),
        ...plans.map((p) => el('option', { value: p.id, 'data-st': p.serviceTypeId, selected: s.pco.planSelection === p.id }, `Sent: ${p.dates} — ${p.title || p.serviceTypeName} (until it ends)`)),
      );
    }

    const pcoSection = el('div', { class: 'section' },
      el('h2', {}, 'Planning Center'),
      s.pco.envCredentials ? el('p', { class: 'help' }, 'Credentials are provided by the server environment (PCO_APP_ID / PCO_SECRET).') : el('div', {},
        el('p', { class: 'help' }, 'Create a Personal Access Token at ', el('a', { href: 'https://api.planningcenteronline.com/oauth/applications', target: '_blank', rel: 'noopener' }, 'api.planningcenteronline.com/oauth/applications'), ' (signed in as someone with Services access), then paste the Application ID and Secret here.'),
        el('div', { class: 'grid2' }, field('Application ID', appId), field('Secret', secret))),
      el('div', { class: 'row', style: 'margin-top:0.7rem' },
        el('button', {
          onclick: async () => {
            pcoResult.textContent = 'Testing…';
            try {
              const r = await api('/api/admin/pco/test', { method: 'POST', body: { appId: s.pco.appId, secret: s.pco.secret } });
              pcoResult.textContent = `✓ Connected to ${r.organization}`;
              pcoResult.className = 'help ok-text';
              await api('/api/admin/settings', { method: 'PUT', body: { pco: { appId: s.pco.appId, secret: s.pco.secret } } });
              loadServiceTypes();
            } catch (err) {
              pcoResult.textContent = err.message;
              pcoResult.className = 'help error';
            }
          },
        }, 'Test & connect'),
        pcoResult),
      el('h3', {}, 'Service types to pull plans from'), stBox,
      el('h3', {}, 'Teams on Backstage'), teamBox,
      el('h3', {}, 'Which plan is shown'),
      el('div', { class: 'grid2' },
        field('Plan', planSel, 'Automatic switches to the next plan two hours after the last service ends.'),
        field('Refresh every (seconds)', el('input', { type: 'number', min: 20, value: s.pco.pollSeconds, oninput: (e) => { s.pco.pollSeconds = Number(e.target.value); } }))),
      check('Hide people who declined', s.pco, 'hideDeclined'),
      el('h3', {}, 'Leader column'),
      check('Use Planning Center’s Leader column (the people or positions you pick in the plan)', s.pco, 'useNativeLeaders'),
      leaderBox,
      el('div', { class: 'row', style: 'margin-top:0.8rem' }, el('button', { class: 'primary', onclick: () => saveSection('pco') }, 'Save Planning Center settings')),
    );

    // ProPresenter -------------------------------------------------------------------
    const ppResult = el('div', { class: 'help' });
    const timerBox = el('div', {});
    // Timers to show: loaded from ProPresenter automatically when this page opens.
    // Names are remembered so the choice is still visible when ProPresenter is off.
    s.propresenter.timerNames ??= {};
    const drawTimers = (timers) => {
      const live = timers?.length ? timers : Object.entries(s.propresenter.timerNames).map(([id, name]) => ({ id, name, time: null }));
      for (const t of timers || []) s.propresenter.timerNames[t.id] = t.name;
      timerBox.replaceChildren(
        el('h3', {}, 'Timers to show'),
        el('p', { class: 'help' }, 'Applies to Backstage and Front of House. Leave all unticked to show every timer.'),
        live.length
          ? el('div', { class: 'checklist' }, live.map((t) => el('label', { class: 'check' },
            el('input', {
              type: 'checkbox',
              checked: s.propresenter.timerIds.includes(t.id),
              onchange: (e) => { s.propresenter.timerIds = e.target.checked ? [...s.propresenter.timerIds, t.id] : s.propresenter.timerIds.filter((x) => x !== t.id); },
            }), t.time ? `${t.name}  (${t.time})` : t.name)))
          : el('p', { class: 'muted' }, 'Connect to ProPresenter to see its timers.'),
        !timers?.length && live.length ? el('p', { class: 'help' }, 'ProPresenter isn’t reachable right now — showing the timers it had last time.') : '',
        live.length ? el('div', { class: 'row', style: 'margin-top:0.6rem' }, el('button', { class: 'primary', onclick: () => saveSection('propresenter') }, 'Save timer selection')) : '');
    };
    const testPP = async () => {
      ppResult.textContent = 'Connecting to ProPresenter…';
      ppResult.className = 'help';
      try {
        const r = await api('/api/admin/propresenter/test', { method: 'POST', body: { host: s.propresenter.host, port: s.propresenter.port } });
        ppResult.textContent = `✓ Connected${r.version?.name ? ` to ${r.version.name}` : ''}${r.version?.host_description ? ` (${r.version.host_description})` : ''} — ${r.timers.length} timer(s) found`;
        ppResult.className = 'help ok-text';
        drawTimers(r.timers);
      } catch (err) {
        ppResult.textContent = err.message;
        ppResult.className = 'help error';
        drawTimers([]);
      }
    };
    const ppSection = el('div', { class: 'section' },
      el('h2', {}, 'ProPresenter'),
      intro('Connect to ProPresenter 7 on the network.', 'In ProPresenter 7 open Settings → Network, tick “Enable Network”, and note the IP address and port shown there. This server must be on the same network.'),
      check('Connect to ProPresenter', s.propresenter, 'enabled'),
      el('div', { class: 'grid2' },
        field('Host / IP address', el('input', { value: s.propresenter.host, placeholder: '192.168.1.50', oninput: (e) => { s.propresenter.host = e.target.value.trim(); } })),
        field('Port', el('input', { type: 'number', value: s.propresenter.port, oninput: (e) => { s.propresenter.port = Number(e.target.value); } }))),
      check('Highlight the item that is live in ProPresenter (matched by presentation name to the Planning Center item title)', s.propresenter, 'showActiveItem'),
      el('div', { class: 'row', style: 'margin-top:0.6rem' },
        el('button', { onclick: testPP }, 'Test connection'),
        el('button', { class: 'primary', onclick: () => saveSection('propresenter') }, 'Save ProPresenter settings')),
      ppResult,
      timerBox,
    );
    if (s.propresenter.host || settings.demo) testPP(); else drawTimers([]);

    // Display ---------------------------------------------------------------------------
    const origin = location.origin;
    const logoImg = el('img', { class: 'logo-preview', alt: 'Logo', src: `/branding/logo?v=${Date.now()}` });
    const logoInput = el('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/svg+xml',
      class: 'hidden',
      onchange: async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(file);
        });
        try {
          await api('/api/admin/logo', { method: 'POST', body: { dataUrl } });
          logoImg.src = `/branding/logo?v=${Date.now()}`;
          toast('Updated the logo on every screen.');
        } catch (err) { toast(err.message, true); }
        e.target.value = '';
      },
    });
    const logoBox = el('div', { class: 'logo-box' },
      el('div', { class: 'logo-stage' }, logoImg),
      el('div', {},
        el('div', { class: 'row' },
          el('button', { onclick: () => logoInput.click() }, 'Upload logo…'),
          el('button', {
            class: 'ghost',
            onclick: async () => {
              await api('/api/admin/logo', { method: 'DELETE' });
              logoImg.src = `/branding/logo?v=${Date.now()}`;
              toast('Switched back to the GrowPoint logo.');
            },
          }, 'Reset to GrowPoint logo')),
        el('div', { class: 'help' }, 'Backstage is dark, so use a white or light logo on a transparent background (PNG or SVG).'),
        logoInput));
    const displaySection = el('div', { class: 'section' },
      el('h2', {}, 'Backstage screen'),
      el('div', { class: 'grid2' },
        field('Theme', themeSelect(s.display, 'theme'), 'One TV can use a different theme with its link, e.g. /backstage?theme=pco-light')),
      intro('Sets the greeting and clock time zone.', 'The header greets the room with “Good Morning”, “Good Afternoon” or “Good Evening” based on the time zone below.'),
      logoBox,
      check('Show the logo', s.display, 'showLogo'),
      el('div', { class: 'grid2' },
        field('Time zone', el('input', { value: s.display.timezone, oninput: (e) => { s.display.timezone = e.target.value.trim(); } }), 'IANA name, e.g. America/New_York'),
        field('Full page reload every (hours)', el('input', { type: 'number', min: 0, value: s.display.reloadHours, oninput: (e) => { s.display.reloadHours = Number(e.target.value); } }), '0 = never. Live updates happen instantly regardless.')),
      check('Show ProPresenter timers', s.display, 'showTimers'),
      check('Show order of service', s.display, 'showOrderOfService'),
      check('Show countdown to the next service time', s.display, 'showServiceCountdown'),
      check('Show name prefixes from Planning Center (e.g. “Pastor Pat Kim”)', s.display, 'showPrefixes'),
      el('div', { class: 'grid2' },
        field('Show item descriptions from Planning Center', el('select', { onchange: (e) => { s.display.itemDescriptions = e.target.value; } },
          [['announcements', 'Announcements only'], ['all', 'All items'], ['none', 'None']].map(([v, t]) => el('option', { value: v, selected: (s.display.itemDescriptions || 'announcements') === v }, t))),
          '“Announcements only” shows the description on items with “announcement” in the title.')),
      el('h3', {}, 'Holiday theme'),
      intro('Festive decorations for the season.', 'They’re decoration only and never cover the times or names. Turn it off again after Christmas. One screen can override it with ', el('code', {}, '?holiday=0'), ' or ', el('code', {}, '?holiday=1'), ' on its link.'),
      check('Holiday theme on', s.display.holiday, 'enabled'),
      el('div', { class: 'checks' },
        check('Falling snow', s.display.holiday, 'snow'),
        check('Christmas lights under the header', s.display.holiday, 'lights'),
        check('Snow piled along the bottom', s.display.holiday, 'pile'),
        check('Snow on panels and section headers', s.display.holiday, 'caps'),
        check('Also on Front of House', s.display.holiday, 'foh')),
      el('h3', {}, 'Song notes'),
      intro('Arrangement reminders (“Tag the bridge 2x”) under each song.', 'They come from the song item’s description in Planning Center, plus any item-note columns you list below.'),
      check('Show song notes', s.display.songNotes, 'enabled'),
      el('div', { class: 'grid2' },
        field('Also include these item-note columns', el('input', { value: s.display.songNotes.noteCategories || '', placeholder: 'e.g. Vocals, Band', oninput: (e) => { s.display.songNotes.noteCategories = e.target.value; } }), 'Comma-separated. Leave empty for the description only.')),
      el('h3', {}, 'Service starting alarm'),
      intro('A red countdown bar on Backstage and Front of House before each service.', 'It counts down the last few minutes before each service time in Planning Center (not rehearsals). To see it any time, open ', el('code', {}, `${origin}/backstage?alarm=preview`), '.'),
      check('Show the service starting alarm', s.display.startAlarm, 'enabled'),
      check('Also on Front of House', s.display.startAlarm, 'foh'),
      el('div', { class: 'grid2' },
        field('Minutes before the service', el('input', { type: 'number', min: 1, max: 15, value: s.display.startAlarm.minutes ?? 2, oninput: (e) => { s.display.startAlarm.minutes = Number(e.target.value) || 2; } })),
        field('Heading', el('input', { value: s.display.startAlarm.title ?? 'Service starts in', oninput: (e) => { s.display.startAlarm.title = e.target.value; } }), 'Shown before the countdown.'),
        field('Message', el('input', { value: s.display.startAlarm.message ?? '', oninput: (e) => { s.display.startAlarm.message = e.target.value; } }), 'Shown after the service time. Leave empty for none.')),
      el('h3', {}, 'Announcements'),
      intro('Shows announcements from Planning Center in their own box.', 'The box sits under the timers on Backstage and is a tool on Front of House, so a long list doesn’t crowd the order of service. It uses the description of any item with “announcement” in its title, and/or plan notes in the category below. Each line becomes a bullet.'),
      check('Show the Announcements box', s.display.announcements, 'enabled'),
      el('div', { class: 'grid2' },
        field('Take announcements from', el('select', { onchange: (e) => { s.display.announcements.source = e.target.value; } },
          [['both', 'Announcement items and plan notes'], ['items', 'Announcement items in the order of service'], ['notes', 'Plan notes only']].map(([v, t]) => el('option', { value: v, selected: (s.display.announcements.source || 'both') === v }, t)))),
        field('Plan note category', el('input', { value: s.display.announcements.noteCategory || 'Announcements', oninput: (e) => { s.display.announcements.noteCategory = e.target.value; } }), 'Only used for plan notes.')),
      check('Move announcement details out of the order of service while the box is on (the item stays, for timing)', s.display.announcements, 'hideInOrder'),
      el('div', { class: 'row', style: 'margin-top:0.6rem' }, el('button', { class: 'primary', onclick: () => saveSection('display') }, 'Save Backstage settings')),
      el('h3', {}, 'Dashboard links'),
      el('ul', { class: 'help' },
        el('li', {}, el('code', {}, `${origin}/backstage`), ' — Backstage, everything (same as /dashboard/)'),
        el('li', {}, el('code', {}, `${origin}/foh`), ' — Front of House (same as /sound/)'),
        el('li', {}, el('code', {}, `${origin}/dashboard/?layout=timers`), ' — big timers only (stage/greenroom clock)'),
        el('li', {}, el('code', {}, `${origin}/dashboard/?layout=roster`), ' — mic/IEM list only'),
        el('li', {}, el('code', {}, `${origin}/dashboard/?layout=order`), ' — order of service only'),
        el('li', {}, el('code', {}, `${origin}/dashboard/?teams=Worship Team`), ' — only certain teams (comma-separated)'),
        el('li', {}, 'Add ', el('code', {}, '&scale=1.3'), ' to make text larger on a distant TV.')),
    );

    // Password -----------------------------------------------------------------------------
    const cur = el('input', { type: 'password', autocomplete: 'current-password' });
    const next = el('input', { type: 'password', autocomplete: 'new-password' });
    const pwSection = el('div', { class: 'section' },
      el('h2', {}, 'Admin password'),
      el('div', { class: 'grid2' }, field('Current password', cur), field('New password', next)),
      el('div', { class: 'row', style: 'margin-top:0.6rem' }, el('button', {
        onclick: async () => {
          try { await api('/api/admin/password', { method: 'POST', body: { current: cur.value, next: next.value } }); toast('Changed the password. Other devices are signed out.'); cur.value = ''; next.value = ''; } catch (err) { toast(err.message, true); }
        },
      }, 'Change password')));

    // HyperDeck & OBS ------------------------------------------------------------------
    const testButton = (url, body, resultEl, describe) => el('button', {
      onclick: async () => {
        resultEl.textContent = 'Testing…';
        resultEl.className = 'help';
        try {
          const r = await api(url, { method: 'POST', body: body() });
          resultEl.textContent = describe(r);
          resultEl.className = 'help ok-text';
        } catch (err) {
          resultEl.textContent = err.message;
          resultEl.className = 'help error';
        }
      },
    }, 'Test connection');

    const hdResult = el('div', { class: 'help' });
    const hdSection = el('div', { class: 'section' },
      el('h2', {}, 'HyperDeck'),
      intro('Shows HyperDeck record status and timecode.', 'It appears along the bottom of Backstage and Front of House. On the HyperDeck, make sure Ethernet/remote control is enabled and note its IP address (shown on its front-panel Setup menu or in Blackmagic HyperDeck Setup).'),
      check('Connect to HyperDeck', s.hyperdeck, 'enabled'),
      el('div', { class: 'grid2' },
        field('IP address', el('input', { value: s.hyperdeck.host, placeholder: '192.168.1.60', oninput: (e) => { s.hyperdeck.host = e.target.value.trim(); } })),
        field('Port', el('input', { type: 'number', value: s.hyperdeck.port, oninput: (e) => { s.hyperdeck.port = Number(e.target.value); } }), 'Normally 9993')),
      el('div', { class: 'row', style: 'margin-top:0.6rem' },
        testButton('/api/admin/hyperdeck/test', () => ({ host: s.hyperdeck.host, port: s.hyperdeck.port }), hdResult,
          (r) => `✓ Connected to ${r.model}${r.status ? ` — ${r.status}` : ''}${r.timecode ? ` at ${r.timecode}` : ''}`),
        el('button', { class: 'primary', onclick: () => saveSection('hyperdeck') }, 'Save HyperDeck settings')),
      hdResult);

    const obsResult = el('div', { class: 'help' });
    const obsSection = el('div', { class: 'section' },
      el('h2', {}, 'OBS'),
      intro('Shows OBS stream and recording time.', 'It appears along the bottom of Backstage and Front of House. In OBS open Tools → WebSocket Server Settings, tick “Enable WebSocket server”, and use “Show Connect Info” for the IP, port and password.'),
      check('Connect to OBS', s.obs, 'enabled'),
      el('div', { class: 'grid2' },
        field('IP address', el('input', { value: s.obs.host, placeholder: '192.168.1.70', oninput: (e) => { s.obs.host = e.target.value.trim(); } })),
        field('Port', el('input', { type: 'number', value: s.obs.port, oninput: (e) => { s.obs.port = Number(e.target.value); } }), 'Normally 4455'),
        field('Password', el('input', { type: 'password', value: s.obs.password, autocomplete: 'new-password', placeholder: 'Leave blank if authentication is off', oninput: (e) => { s.obs.password = e.target.value; } }))),
      el('div', { class: 'row', style: 'margin-top:0.6rem' },
        testButton('/api/admin/obs/test', () => ({ host: s.obs.host, port: s.obs.port, password: s.obs.password }), obsResult,
          (r) => `✓ Connected${r.obsVersion ? ` to OBS ${r.obsVersion}` : ''}`),
        el('button', { class: 'primary', onclick: () => saveSection('obs') }, 'Save OBS settings')),
      obsResult);

    // StudioLive (mixer channel names) ----------------------------------------------------
    s.studiolive ??= { enabled: false, host: '', port: 53000, maxLength: 0 };
    const slResult = el('div', { class: 'help' });
    const slRenameResult = el('div', { class: 'help' });
    const slCh = el('input', { type: 'number', min: 1, max: 200, placeholder: 'e.g. 64', style: 'max-width:8rem' });
    const slName = el('input', { value: 'Backstage test', maxlength: 24 });
    const slSection = el('div', { class: 'section' },
      el('h2', {}, 'StudioLive (mixer channel names)'),
      intro('Names StudioLive channels after who is on each mic and IEM.', 'A mic names its clean vocal channel (“Alex”) and its tuned vocal channel (“V1. Alex”); an IEM names its aux mix (“IEM 1 - Alex”). Set each device’s channel numbers under Mics and IEMs. Only channel names are ever changed: nothing that affects sound.', el('p', {}, 'This uses the same network connection as UC Surface. It isn’t an official PreSonus feature, so check it with the test below before relying on it.')),
      check('Use the StudioLive', s.studiolive, 'enabled'),
      el('div', { class: 'grid2' },
        field('Mixer IP address', el('input', { value: s.studiolive.host, placeholder: '192.168.1.33', oninput: (e) => { s.studiolive.host = e.target.value.trim(); } })),
        field('Port', el('input', { type: 'number', value: s.studiolive.port ?? 53000, oninput: (e) => { s.studiolive.port = Number(e.target.value); } }), 'Normally 53000'),
        field('Longest name (characters)', el('input', { type: 'number', min: 0, max: 32, value: s.studiolive.maxLength ?? 0, oninput: (e) => { s.studiolive.maxLength = Number(e.target.value); } }), '0 = no limit. Set it if the scribble strips cut names off.')),
      el('div', { class: 'row', style: 'margin-top:0.6rem' },
        el('button', { class: 'primary', onclick: () => saveSection('studiolive') }, 'Save StudioLive settings'),
        el('button', {
          onclick: async () => {
            slResult.className = 'help'; slResult.textContent = 'Saving and connecting…';
            try {
              await api('/api/admin/settings', { method: 'PUT', body: { studiolive: s.studiolive } });
              const r = await api('/api/admin/studiolive/test', { method: 'POST' });
              slResult.className = 'help ok-text';
              slResult.textContent = `✓ Connected — ${r.line} input channels, ${r.aux} aux mixes. Channel ${r.sample.join(', ')}`;
            } catch (err) { slResult.className = 'help error'; slResult.textContent = err.message; }
          },
        }, 'Test connection')),
      slResult,
      el('h3', {}, 'Try a rename first'),
      el('p', { class: 'help' }, 'Renames one spare input channel and reads it back, so you can see the console accepts names. Rename it back afterwards the same way.'),
      el('div', { class: 'row' }, el('span', {}, 'Channel'), slCh, el('span', {}, 'to'), slName,
        el('button', {
          onclick: async () => {
            slRenameResult.className = 'help'; slRenameResult.textContent = 'Renaming…';
            try {
              const r = await api('/api/admin/studiolive/rename', { method: 'POST', body: { kind: 'line', ch: Number(slCh.value), name: slName.value } });
              if (r.missing) throw new Error(`The console has no channel ${r.ch}`);
              slRenameResult.className = r.ok ? 'help ok-text' : 'help error';
              slRenameResult.textContent = r.ok ? `✓ Channel ${r.ch} was “${r.before}”, now “${r.after}”. Check the scribble strip.` : `Sent, but the console still says “${r.after}”. It may not accept names this way.`;
            } catch (err) { slRenameResult.className = 'help error'; slRenameResult.textContent = err.message; }
          },
        }, 'Rename')),
      slRenameResult);

    // UniFi Access ----------------------------------------------------------------------
    const unifiResult = el('div', { class: 'help' });
    const unifiSection = el('div', { class: 'section' },
      el('h2', {}, 'UniFi Access (arrivals)'),
      intro('Shows “Arrived” on Backstage when someone badges in.', 'People are matched by name, so their UniFi Access name needs to match their Planning Center name (nicknames like Mackenzie “Kenzie” Smith also match “Kenzie Smith”).', el('p', {}, 'Create the token in UniFi Access → Settings → General → Advanced → API Token, with permission to view system logs. The console must be reachable from the NAS on port 12445.')),
      check('Connect to UniFi Access', s.unifi, 'enabled'),
      el('div', { class: 'grid2' },
        field('UniFi console IP address', el('input', { value: s.unifi.host, placeholder: '192.168.1.1', oninput: (e) => { s.unifi.host = e.target.value.trim(); } })),
        field('Port', el('input', { type: 'number', value: s.unifi.port, oninput: (e) => { s.unifi.port = Number(e.target.value); } }), 'Normally 12445'),
        field('API token', el('input', { type: 'password', value: s.unifi.token, autocomplete: 'new-password', oninput: (e) => { s.unifi.token = e.target.value; } })),
        field('Count arrivals from (minutes before)', el('input', { type: 'number', min: 0, max: 240, value: s.unifi.leadMinutes ?? 60, oninput: (e) => { s.unifi.leadMinutes = Number(e.target.value); } }),
          'Badge-ins count from this long before the first rehearsal or service time of the day. Days with no plan times show no arrivals.')),
      el('div', { class: 'row', style: 'margin-top:0.6rem' },
        el('button', {
          onclick: async () => {
            unifiResult.className = 'help';
            unifiResult.textContent = 'Testing…';
            try {
              const r = await api('/api/admin/unifi/test', { method: 'POST', body: { host: s.unifi.host, port: s.unifi.port, token: s.unifi.token } });
              unifiResult.replaceChildren(
                el('div', { class: 'ok-text' }, `✓ Connected — ${r.events} door event(s) today. ${r.matched.length} person(s) on this week's plan badged in today${r.matched.length ? `: ${r.matched.join(', ')}` : ''}.`),
                el('div', { class: 'help' }, r.windowStart
                  ? `Arrivals on Backstage count from ${new Date(r.windowStart).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: churchTz() })} today.`
                  : 'No arrivals are shown right now: there is no rehearsal or service time today, or it is still more than the lead time before the first one.'),
                r.recent.length ? el('table', { style: 'margin-top:0.5rem' },
                  el('thead', {}, el('tr', {}, ['Name in UniFi', 'Time', 'Door', 'Result', 'Matches plan'].map((h) => el('th', {}, h)))),
                  el('tbody', {}, r.recent.map((e) => el('tr', {},
                    el('td', {}, e.name),
                    el('td', {}, e.at ? new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: churchTz() }) : ''),
                    el('td', {}, e.door || ''),
                    el('td', {}, e.result || ''),
                    el('td', {}, e.matches.length ? e.matches.join(', ') : el('span', { class: 'muted' }, '—')))))) : '');
            } catch (err) {
              unifiResult.className = 'help error';
              unifiResult.textContent = err.message;
            }
          },
        }, 'Test connection'),
        el('button', { class: 'primary', onclick: () => saveSection('unifi') }, 'Save UniFi settings')),
      unifiResult);

    // Live item timing -----------------------------------------------------------------
    const liveSection = el('div', { class: 'section' },
      el('h2', {}, 'Live item timing'),
      intro('Times each item while it’s live in ProPresenter.', 'Like Services LIVE: when an order-of-service item goes live in ProPresenter, Backstage starts counting how long you have been on it, and the actual time is saved for each service time. It only records during Planning Center service times, never rehearsals. An item stays live until the next one starts.'),
      check('Record actual item times', s.live, 'enabled'),
      el('div', { class: 'grid2' },
        field('Start recording before each service (minutes)', el('input', { type: 'number', min: 0, max: 120, value: s.live.preRollMinutes, oninput: (e) => { s.live.preRollMinutes = Number(e.target.value); } }), 'Item times start counting this many minutes before each service time (default 5). Anything live before then isn’t counted.'),
        field('Keep recording after each service ends (minutes)', el('input', { type: 'number', min: 0, max: 120, value: s.live.postRollMinutes, oninput: (e) => { s.live.postRollMinutes = Number(e.target.value); } }), 'In case the service runs long.')),
      el('div', { class: 'row', style: 'margin-top:0.6rem' }, el('button', { class: 'primary', onclick: () => saveSection('live') }, 'Save timing settings')));

    // Open Sound Meter ----------------------------------------------------------------------
    const osmStatus = el('div', { class: 'help' });
    const sel = (obj, key, options) => el('select', { onchange: (e) => { obj[key] = e.target.value; } },
      options.map(([v, t]) => el('option', { value: v, selected: String(obj[key]) === v }, t)));
    const num = (obj, key, attrs = {}) => el('input', { type: 'number', value: obj[key], ...attrs, oninput: (e) => { obj[key] = Number(e.target.value); } });
    const osmSection = el('div', { class: 'section' },
      el('h2', {}, 'Open Sound Meter'),
      intro('Shows the live level from Open Sound Meter on Front of House.', 'In Open Sound Meter, open the Remote panel (sidebar) and tick “Server”. The OSM computer must be on the same network as the NAS; no IP address is needed — Backstage listens for it.'),
      check('Listen for Open Sound Meter', s.osm, 'enabled'),
      el('div', { class: 'grid2' },
        field('Measurement to show', el('input', { value: s.osm.source, placeholder: 'Blank = the first one found', oninput: (e) => { s.osm.source = e.target.value; } }), 'The measurement’s name in Open Sound Meter, e.g. “Measurement 1”.'),
        field('Weighting', sel(s.osm, 'curve', [['A', 'A (dBA)'], ['C', 'C (dBC)'], ['Z', 'Z (flat)'], ['B', 'B']])),
        field('Meter speed', sel(s.osm, 'time', [['Slow', 'Slow'], ['Fast', 'Fast']])),
        field('Leq window (minutes)', num(s.osm, 'leqMinutes', { min: 1, max: 60 })),
        field('Amber at (dB)', num(s.osm, 'warn', { min: 40, max: 130 })),
        field('Red at (dB)', num(s.osm, 'alarm', { min: 40, max: 130 })),
        field('Calibration offset (dB)', num(s.osm, 'offset', { step: 0.1 }), 'Normally 0 — Backstage already matches OSM’s SPL readout.')),
      el('div', { class: 'row', style: 'margin-top:0.6rem' }, el('button', { class: 'primary', onclick: () => saveSection('osm') }, 'Save Open Sound Meter settings')),
      osmStatus);
    fetch('/api/dashboard').then((r) => r.json()).then((d) => {
      const o = d.osm || {};
      osmStatus.textContent = !o.enabled ? '' : o.connected ? `✓ Receiving “${o.source}”${o.host ? ` from ${o.host}` : ''} — ${o.spl?.toFixed(1)} dB` : o.error || (o.sources?.length ? `Found: ${o.sources.map((x) => x.name).join(', ')} — waiting for levels…` : 'Waiting for Open Sound Meter… (Remote → Server ticked? same network?)');
      osmStatus.className = o.connected ? 'help ok-text' : o.error ? 'help error' : 'help';
    }).catch(() => {});

    // Room Analyzer ------------------------------------------------------------------------------
    s.analyzer ??= { enabled: false, key: '', warn: 95, alarm: 100, lowEndWarnDb: 8, resolution: '1/3', targetCurve: null, leqMinutes: 15 };
    const raKey = el('input', { value: s.analyzer.key || '', readonly: true, placeholder: 'Turn it on and save to make a key', style: 'font-family:ui-monospace,Menlo,monospace' });
    const raStatus = el('div', { class: 'help' });
    const ago = (iso) => {
      const days = Math.floor((Date.now() - Date.parse(iso)) / 86400_000);
      return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
    };
    const drawRaStatus = (a) => {
      if (!a?.enabled) { raStatus.className = 'help'; raStatus.textContent = 'Turned off. Tick “Accept the Room Analyzer” to use it.'; return; }
      if (!a.connected) {
        raStatus.className = a.error ? 'help error' : 'help';
        raStatus.textContent = a.error || (a.clients ? 'Connected, but no levels arriving yet…' : 'Waiting for Room Analyzer… (is the app running on the FOH Mac, with this address and key?)');
        return;
      }
      raStatus.className = 'help ok-text';
      raStatus.textContent = [`✓ Receiving from ${a.source}`, a.input, a.cal?.at ? `calibrated ${ago(a.cal.at)}` : 'not calibrated yet', a.spl != null ? `${a.spl.toFixed(1)} dB(A)` : null].filter(Boolean).join(' — ');
    };
    const raSection = el('div', { class: 'section' },
      el('h2', {}, 'Room Analyzer'),
      intro('GrowPoint’s own level meter and spectrum, from the FOH Mac.', 'The Room Analyzer app runs on the FOH Mac with a calibrated measurement mic and sends its readings here. It shows on Front of House as the Level meter and the Spectrum tool.'),
      field('The app', el('div', { class: 'row' },
        el('a', { class: 'btn', href: '/download/room-analyzer' }, 'Download Room Analyzer for Mac')),
        `For the FOH Mac (macOS 14 or later), or type ${location.host}/download/room-analyzer on it. Unzip it and drag Room Analyzer into Applications. The first time you open it, macOS may say it can’t check the app: open System Settings → Privacy & Security, scroll down and click Open Anyway. Then let it use the microphone.`),
      check('Accept the Room Analyzer', s.analyzer, 'enabled'),
      field('Analyzer key', el('div', { class: 'row' }, raKey,
        el('button', {
          onclick: async () => {
            if (!s.analyzer.key) return toast('Tick “Accept the Room Analyzer” and save first.', true);
            try { await navigator.clipboard.writeText(s.analyzer.key); toast('Copied the key. Paste it into the Room Analyzer.'); } catch { raKey.select(); toast('The key is selected. Press ⌘C to copy it.', true); }
          },
        }, 'Copy key'),
        el('button', {
          class: 'ghost',
          onclick: async () => {
            if (s.analyzer.key && !confirm('Make a new key? The Room Analyzer will disconnect until you paste the new key into it.')) return;
            const r = await api('/api/admin/analyzer/key', { method: 'POST' });
            s.analyzer.key = r.key; raKey.value = r.key;
            settings = await api('/api/admin/settings');
            toast('Made a new key. Paste it into the Room Analyzer to reconnect.');
          },
        }, 'New key')),
        `In the Room Analyzer app, set Backstage to ${location.host} and paste this key.`),
      field('Level meter source', sel(s, 'levelSource', [['osm', 'Open Sound Meter'], ['analyzer', 'Room Analyzer']]), 'Which one feeds the Level meter on Front of House. The Spectrum tool always uses the Room Analyzer.'),
      el('div', { class: 'grid2' },
        field('Weighting', sel(s.analyzer, 'curve', [['A', 'A — dB(A), what most venue and hearing limits use'], ['C', 'C — dB(C), counts the low end'], ['Z', 'Z — dB(Z), flat, unweighted SPL']]), 'What the big number on the Level meter shows, and what Leq, Max and the amber/red marks use. All three are sound pressure level; the letter is how much the lows and very highs count.'),
        field('Time weighting', sel(s.analyzer, 'time', [['Slow', 'Slow (1 s)'], ['Fast', 'Fast (125 ms)']])),
        field('Amber at (dB)', num(s.analyzer, 'warn', { min: 40, max: 140 })),
        field('Red at (dB)', num(s.analyzer, 'alarm', { min: 40, max: 140 })),
        field('Low end warning (C − A, dB)', num(s.analyzer, 'lowEndWarnDb', { min: 0, max: 40, step: 0.5 }), 'The Spectrum’s “Low end” turns amber above this.'),
        field('Leq window (minutes)', num(s.analyzer, 'leqMinutes', { min: 1, max: 60 })),
        field('Spectrum resolution', sel(s.analyzer, 'resolution', [['1/3', '1/3 octave'], ['1/6', '1/6 octave']]), 'What the Room Analyzer should send.')),
      field('Target curve (optional)', el('textarea', {
        rows: 5, placeholder: '31.5 6\n63 6\n125 3\n1000 0\n10000 -4',
        style: 'font-family:ui-monospace,Menlo,monospace;width:100%;max-width:28rem',
        oninput: (e) => { s.analyzer.targetCurve = e.target.value || null; },
      }, typeof s.analyzer.targetCurve === 'string' ? s.analyzer.targetCurve : ''), 'One “frequency dB” pair per line, relative. Drawn over the spectrum, lined up with the measured level from 500 Hz to 2 kHz. Leave empty for none.'),
      el('div', { class: 'row', style: 'margin-top:0.6rem' },
        el('button', {
          class: 'primary',
          onclick: async () => {
            try {
              await api('/api/admin/settings', { method: 'PUT', body: { analyzer: s.analyzer, levelSource: s.levelSource } });
              settings = await api('/api/admin/settings');
              s.analyzer.key = settings.analyzer.key; raKey.value = s.analyzer.key || '';
              toast('Saved your settings.');
            } catch (err) { toast(err.message, true); }
          },
        }, 'Save Room Analyzer settings')),
      raStatus);
    const pollRa = () => fetch('/api/dashboard').then((r) => r.json()).then((d) => drawRaStatus(d.analyzer)).catch(() => {});
    pollRa();
    const raTimer = setInterval(() => { if (!document.body.contains(raSection)) return; pollRa(); }, 2000);
    window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#settings')) clearInterval(raTimer); }, { once: true });

    // Production Monitor ---------------------------------------------------------------------------
    // The same TCP rule as server/monitor.js: only these four services ever get a TCP connection.
    const SAFE_TCP = [[80, /ptz/i], [8000, /companion|south ?booth/i], [1025, /propresenter/i], [8080, /camera control|video control/i]];
    const tcpOk = (d) => Number(d.port) > 0 && !/atem|hyperdeck|videohub|stream ?deck|dock|kasa|plug/i.test(d.name || '') && !/smart plugs/i.test(d.group || '')
      && SAFE_TCP.some(([p, rx]) => p === Number(d.port) && rx.test(d.name || ''));
    s.monitor ??= { enabled: false, devices: [] };
    const moStatus = el('div', { class: 'help' });
    const moDevBox = el('div', { class: 'wide-box' });
    const moImportResult = el('div', { class: 'help' });
    const GROUPS = ['Video', 'Control', 'Audio', 'Computers', 'Smart Plugs', 'Other'];
    const moDirty = el('span', { class: 'help warn-text' });
    const markDirty = () => { moDirty.textContent = 'Changes not saved yet. Click Save Production Monitor settings to keep them.'; };
    // Saves everything in this section (a removed device saves at once through this too).
    let pollMoLater = () => {};
    const saveMo = async (done) => {
      try {
        await api('/api/admin/settings', { method: 'PUT', body: { monitor: s.monitor } });
        settings = await api('/api/admin/settings');
        s.monitor = structuredClone(settings.monitor);
        drawMoDevices();
        moDirty.textContent = '';
        toast(done);
        setTimeout(() => pollMoLater(), 2500);
      } catch (err) { toast(`Couldn't save: ${err.message}`, true); }
    };
    // Leaving with unsaved changes asks first.
    window.addEventListener('beforeunload', (e) => { if (moDirty.textContent && document.body.contains(moDirty)) e.preventDefault(); });
    const checkText = (d) => (d.enabled === false ? 'Not checked' : d.port && tcpOk(d) ? `Port ${d.port} + ping` : d.port ? 'Ping (port ignored)' : 'Ping');
    const drawMoDevices = (openLast = false) => {
      const list = s.monitor.devices;
      const txt = (d, key, attrs = {}) => el('input', {
        value: d[key] ?? '', ...attrs,
        oninput: (e) => { d[key] = attrs.type === 'number' ? (e.target.value === '' ? undefined : Number(e.target.value)) : e.target.value; markDirty(); },
      });
      const order = (g) => { const k = GROUPS.indexOf(g || 'Other'); return k < 0 ? GROUPS.length : k; };
      const sorted = list.map((d, i) => [d, i]).sort((a, b) => order(a[0].group) - order(b[0].group) || a[1] - b[1]);
      const rows = sorted.map(([d]) => clickEditRow(d.name || 'this device', () => [
        el('td', { class: 'dev-name' }, el('span', {}, d.name || '(no name)'), d.critical ? el('span', { class: 'chip critical' }, 'Critical') : null),
        el('td', { class: 'mono dev-sub' }, d.ip),
        el('td', { class: 'dev-sub' }, d.location ? d.location.replace(/\s+·\s+/g, ', ') : 'Not set'),
        el('td', { class: d.port && !tcpOk(d) ? 'warn-text' : 'dev-sub' }, checkText(d)),
      ], () => {
        const note = el('div', { class: 'help' });
        const drawNote = () => { note.textContent = checkText(d); note.className = d.port && !tcpOk(d) ? 'help warn-text' : 'help'; };
        drawNote();
        const port = txt(d, 'port', { type: 'number', min: 1, max: 65535, placeholder: 'No port', style: 'width:7rem', 'aria-label': 'Port' });
        port.addEventListener('input', drawNote);
        const name = txt(d, 'name', { placeholder: 'Name', 'aria-label': 'Name' });
        name.addEventListener('input', drawNote);
        return [
          el('td', {}, name,
            el('select', { 'aria-label': 'Group', style: 'margin-top:0.35rem', onchange: (e) => { d.group = e.target.value; markDirty(); drawNote(); } }, GROUPS.map((g) => el('option', { value: g, selected: (d.group || 'Other') === g }, g))),
            el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: Boolean(d.critical), onchange: (e) => { d.critical = e.target.checked; markDirty(); } }), 'Critical')),
          el('td', {}, txt(d, 'ip', { placeholder: '192.168.1.x', inputmode: 'decimal', 'aria-label': 'IP address' })),
          el('td', {}, txt(d, 'location', { placeholder: 'Amp Room USW, port 13', 'aria-label': 'Where it connects' })),
          el('td', {}, port, el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: d.enabled !== false, onchange: (e) => { d.enabled = e.target.checked ? undefined : false; markDirty(); drawNote(); } }), 'Check it'), note),
        ];
      }, () => [el('button', {
        class: 'small danger',
        onclick: async (e) => { // saves straight away, so it's gone from every screen
          e.stopPropagation();
          const name = d.name || 'the device';
          if (!confirm(`Remove ${name} from the Production Monitor?`)) return;
          list.splice(list.indexOf(d), 1);
          drawMoDevices();
          await saveMo(`Removed ${name}. It no longer shows on the Monitor page, Front of House or the phone.`);
        },
      }, 'Remove')]));
      moDevBox.replaceChildren(
        el('div', { class: 'table-wrap' }, el('table', { class: 'devices-table click-table' },
          el('thead', {}, el('tr', {}, ['Name', 'IP address', 'Where it connects', 'Checked by', ''].map((h) => el('th', {}, h)))),
          el('tbody', {}, rows.flatMap((r, k) => {
            const g = sorted[k][0].group || 'Other';
            const prev = k ? sorted[k - 1][0].group || 'Other' : null;
            if (g === prev) return [r];
            const n = sorted.filter(([x]) => (x.group || 'Other') === g);
            const crit = n.filter(([x]) => x.critical).length;
            return [el('tr', { class: 'group-row' }, el('th', { colspan: 5, scope: 'colgroup' },
              el('span', { class: 'g-name' }, g),
              el('span', { class: 'g-count' }, `${n.length} ${n.length === 1 ? 'device' : 'devices'}${crit ? `, ${crit} critical` : ''}`))), r];
          })))),
        el('div', { class: 'row', style: 'margin-top:0.5rem' },
          el('button', { onclick: () => { list.push({ name: '', ip: '192.168.1.', group: 'Other', location: '', critical: false }); markDirty(); drawMoDevices(true); } }, 'Add a device'),
          el('span', { class: 'help' }, `${list.length} devices. Click a row to change it.`)));
      if (openLast) rows.at(-1)?.open();
    };
    drawMoDevices();
    const drawMoStatus = (st) => {
      if (!st?.running) { moStatus.className = 'help'; moStatus.textContent = settings.monitor?.enabled ? 'Starting…' : 'Off.'; return; }
      if (!st.enabled) { moStatus.className = 'help'; moStatus.textContent = 'Off. The monitor page is showing sample data while Backstage is in demo mode.'; return; }
      const c = st.counts;
      const how = st.ping.method === 'fping' || st.ping.method === 'ping' ? `pinging with ${st.ping.method}` : st.ping.method === 'demo' ? 'demo data' : `ping unavailable: ${st.ping.reason}`;
      moStatus.className = c.down ? 'help error' : st.ping.method === 'none' ? 'help warn-text' : 'help ok-text';
      moStatus.textContent = `${c.down ? `${c.down} down now` : `✓ Watching ${c.total} devices`}, ${how}. ${c.outagesToday} outages, ${c.blipsToday} missed checks and ${c.networkToday} network events today.`;
    };
    // New on the network (UniFi) ---------------------------------------------------------------
    s.discovery ??= { enabled: false, host: '', port: 443, apiKey: '', site: 'default', autoAdd: false };
    const dsStatus = el('div', { class: 'help', style: 'margin:0.6rem 0' });
    const dsList = el('div', {});
    let dsWifi = false;
    const ago2 = (t) => {
      if (!t) return '';
      const m = Math.round((Date.now() / 1000 - t) / 60);
      return m < 2 ? 'Just now' : m < 60 ? `${m} minutes ago` : m < 1440 ? `${Math.round(m / 60)} hours ago`
        : new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    };
    const reloadDevices = async () => {
      settings = await api('/api/admin/settings');
      s.monitor = structuredClone(settings.monitor);
      drawMoDevices();
    };
    const drawDs = (v) => {
      const st = v.state;
      if (st.demo) { dsStatus.className = 'help'; dsStatus.textContent = 'Showing sample devices while Backstage is in demo mode.'; }
      else if (!st.enabled) { dsStatus.className = 'help'; dsStatus.textContent = 'Off. Add the console address and an API key or a local account, turn it on and save.'; }
      else if (st.error) { dsStatus.className = 'help error'; dsStatus.textContent = st.error; }
      else if (st.lastPoll) {
        dsStatus.className = 'help ok-text';
        dsStatus.textContent = `✓ Connected to UniFi, checked ${ago2(st.lastPoll / 1000).toLowerCase()}. ${st.ports ? 'It says which switch port each device is on.' : 'This console doesn’t say which switch port a device is on, so Where it connects shows the switch only.'}`;
      } else { dsStatus.className = 'help'; dsStatus.textContent = 'Checking…'; }
      const rows = v.candidates.map((c) => el('tr', {},
        el('td', { class: 'dev-name' }, c.name, c.wired ? null : el('span', { class: 'chip' }, 'Wi-Fi')),
        el('td', { class: 'mono dev-sub' }, c.ip),
        el('td', { class: 'dev-sub' }, c.where || 'Not known'),
        el('td', { class: 'dev-sub' }, c.firstSeen ? ago2(c.firstSeen) : ''),
        el('td', { class: 'row-actions' },
          el('button', { class: 'small primary', onclick: async () => {
            try {
              await api('/api/admin/discovery/add', { method: 'POST', body: { mac: c.mac } });
              await reloadDevices();
              toast(`Added ${c.name} to Other. Click it in Devices above to rename it, choose its group or mark it critical.`);
              loadDs();
            } catch (err) { toast(err.message, true); }
          } }, 'Add'), ' ',
          el('button', { class: 'small', onclick: async () => {
            await api('/api/admin/discovery/ignore', { method: 'POST', body: { mac: c.mac } });
            toast(`Ignored ${c.name}. It won’t be listed here again.`);
            loadDs();
          } }, 'Ignore'))));
      const wifiBox = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: dsWifi, onchange: (e) => { dsWifi = e.target.checked; loadDs(); } }),
        `Show Wi-Fi devices too${v.wifiCount ? ` (${v.wifiCount})` : ''}`);
      dsList.replaceChildren(
        st.enabled || st.demo ? el('div', {},
          rows.length
            ? el('div', { class: 'table-wrap' }, el('table', { class: 'devices-table' },
              el('thead', {}, el('tr', {}, ['Name', 'IP address', 'Where it connects', 'First seen', ''].map((h) => el('th', {}, h)))),
              el('tbody', {}, rows)))
            : el('p', { class: 'help' }, st.lastPoll ? 'Every connected device is already in the Production Monitor or ignored.' : ''),
          el('div', { class: 'row', style: 'margin-top:0.5rem' }, wifiBox,
            el('button', { class: 'small', onclick: async () => { dsStatus.textContent = 'Checking…'; try { drawDs(await api('/api/admin/discovery/refresh', { method: 'POST', body: { wifi: dsWifi } })); } catch (err) { toast(err.message, true); } } }, 'Check now'),
            v.ignoredCount ? el('button', { class: 'small', onclick: async () => { await api('/api/admin/discovery/unignore-all', { method: 'POST' }); loadDs(); } }, `Show the ${v.ignoredCount} ignored again`) : null),
          v.added.length ? el('div', {}, el('h4', { class: 'sub-h' }, 'Added recently'),
            el('ul', { class: 'plain-list' }, v.added.slice(0, 8).map((a) => el('li', {}, el('span', {}, a.name), el('span', { class: 'muted' }, `, ${a.ip}, ${a.auto ? 'added by itself' : 'added here'} ${ago2(a.at).toLowerCase()}`))))) : null)
          : null);
    };
    const loadDs = () => api(`/api/admin/discovery${dsWifi ? '?wifi=1' : ''}`).then(drawDs).catch(() => {});
    const dsPw = el('input', { type: 'password', value: s.discovery.password || '', autocomplete: 'new-password', oninput: (e) => { s.discovery.password = e.target.value; } });
    const dsKey = el('input', { type: 'password', value: s.discovery.apiKey || '', placeholder: 'Paste the API key', autocomplete: 'new-password', oninput: (e) => { s.discovery.apiKey = e.target.value.trim(); } });
    const dsSection = [
      el('h3', {}, 'New on the network'),
      intro('Lists devices that connect to the network but aren’t monitored yet, from your UniFi console.',
        'Every 5 minutes Backstage asks the UniFi console which devices are connected. It only talks to the console, never to the devices it finds. Make an API key in UniFi Network → Settings → Integrations (Control Plane → Integrations on some versions) and paste it here. A device added by itself goes in Other and isn’t critical, so it only notifies phones that chose it. If a device Backstage knows gets a new IP address, the monitor follows it.'),
      check('Find new devices with UniFi', s.discovery, 'enabled'),
      el('div', { class: 'grid2' },
        field('UniFi console address', el('input', { value: s.discovery.host || '', placeholder: s.unifi?.host || '192.168.1.1', oninput: (e) => { s.discovery.host = e.target.value.trim(); } }),
          s.unifi?.host && !s.discovery.host ? `Usually the same console as UniFi Access (${s.unifi.host}).` : null),
        field('API key', dsKey, 'Made by an Owner or Super Admin in UniFi Network → Settings → Integrations.'),
        field('Site', el('input', { value: s.discovery.site || 'default', oninput: (e) => { s.discovery.site = e.target.value.trim(); } }), 'Leave as default unless your console has more than one site.')),
      el('h4', { class: 'sub-h' }, 'No API key? Sign in with a local account instead'),
      el('div', { class: 'help' }, 'Ask the console’s Owner to create an account in UniFi → Admins & Users with Restrict to local access only and a view-only role for UniFi Network, then enter it here. It has to be a local account without two-step sign-in, not a UI.com account. Leave the API key empty to use it.'),
      el('div', { class: 'grid2' },
        field('Username', el('input', { value: s.discovery.username || '', autocomplete: 'off', oninput: (e) => { s.discovery.username = e.target.value.trim(); } })),
        field('Password', dsPw)),
      check('Add new wired devices to the Production Monitor by themselves', s.discovery, 'autoAdd'),
      el('div', { class: 'help' }, 'Only devices that first connect after you turn this on. Phones and laptops on Wi-Fi are never added by themselves. A device you remove isn’t added back.'),
      el('div', { class: 'row', style: 'margin-top:0.6rem' }, el('button', {
        class: 'primary',
        onclick: async () => {
          try {
            const body = { ...s.discovery, host: s.discovery.host || s.unifi?.host || '' };
            await api('/api/admin/settings', { method: 'PUT', body: { discovery: body } });
            settings = await api('/api/admin/settings');
            s.discovery = structuredClone(settings.discovery);
            dsKey.value = s.discovery.apiKey || '';
            dsPw.value = s.discovery.password || '';
            toast('Saved the UniFi settings. Checking the network now.');
            dsStatus.className = 'help'; dsStatus.textContent = 'Checking…';
            drawDs(await api('/api/admin/discovery/refresh', { method: 'POST', body: { wifi: dsWifi } }));
          } catch (err) { toast(err.message, true); }
        },
      }, 'Save UniFi settings')),
      dsStatus, dsList,
    ];
    loadDs();
    const dsTimer = setInterval(() => { if (!document.body.contains(dsList)) { clearInterval(dsTimer); return; } loadDs(); }, 60000);

    const moSection = el('div', { class: 'section wide' },
      el('h2', {}, 'Production Monitor'),
      intro('Watches every production device from the NAS.', 'Backstage pings each device every 2 seconds and logs each drop: missed checks, outages and network events (several devices dropping together). Nothing runs on the production Macs.'),
      check('Monitor the production network', s.monitor, 'enabled'),
      el('div', { class: 'row' }, el('a', { href: '/monitor/', target: '_blank', class: 'btn' }, 'Open Production Monitor'),
        el('button', {
          onclick: async () => {
            moStatus.className = 'help'; moStatus.textContent = 'Testing ping…';
            const r = await api('/api/admin/monitor/self-test', { method: 'POST' });
            moStatus.className = r.ping.method === 'none' ? 'help error' : 'help ok-text';
            moStatus.textContent = r.ping.method === 'none' ? r.ping.reason : `✓ Ping works here (${r.ping.method}).`;
          },
        }, 'Test ping')),
      moStatus,
      el('h3', {}, 'Timing'),
      el('div', { class: 'grid2' },
        field('Check every (seconds)', num(s.monitor, 'intervalSeconds', { min: 1, max: 60 })),
        field('Give up on a check after (ms)', num(s.monitor, 'timeoutMs', { min: 200, max: 5000, step: 100 })),
        field('Outage after this many misses in a row', num(s.monitor, 'outageAfterMisses', { min: 1, max: 10 })),
        field('Network event: devices dropping together', num(s.monitor, 'networkMinDevices', { min: 2, max: 20 })),
        field('…within (seconds)', num(s.monitor, 'networkWindowSeconds', { min: 2, max: 60 })),
        field('Keep the event log for (days)', num(s.monitor, 'keepEventDays', { min: 1, max: 90 })),
        field('Theme', themeSelect(s.monitor, 'theme'))),
      el('h3', {}, 'Alerts'),
      intro('Choose what reaches the Front of House banner. The webhook gets every alert.', 'Critical devices going down or coming back, and every network event (several devices dropping at once), raise an alert. The Production Monitor page always shows what is down right now and keeps the full log. To get alerts on your phone too, paste a webhook address (Slack, ntfy, Pushover, Home Assistant…); Backstage sends each alert to it as JSON.'),
      field('Show on Front of House', el('select', { onchange: (e) => { s.monitor.fohAlerts = e.target.value; markDirty(); } },
        [['down', 'Only critical devices going down and coming back'], ['all', 'Those, plus network events'], ['off', 'Nothing']]
          .map(([v, t]) => el('option', { value: v, selected: (s.monitor.fohAlerts || 'down') === v }, t)))),
      field('Webhook address (optional)', el('input', { value: s.monitor.webhookUrl || '', placeholder: 'https://ntfy.sh/your-topic', oninput: (e) => { s.monitor.webhookUrl = e.target.value; } })),
      el('h3', {}, 'Devices'),
      moDevBox,
      el('div', { class: 'row', style: 'margin-top:0.8rem' },
        el('button', { class: 'primary', onclick: () => saveMo('Saved the Production Monitor settings.') }, 'Save Production Monitor settings'), moDirty),
      ...dsSection,
      el('h3', {}, 'Bring in the old monitor’s history'),
      intro('Copies up to 30 days of events from the old monitor.', 'If the standalone Production Monitor is still running on the Southbooth Mac mini, Backstage can copy its last 30 days of events over the network. Turn this monitor on and save first.'),
      el('div', { class: 'row' },
        (() => { const u = el('input', { value: 'http://192.168.1.39:8090', style: 'min-width:16rem' }); return el('span', { class: 'row' }, u, el('button', {
          onclick: async () => {
            moImportResult.className = 'help'; moImportResult.textContent = 'Copying…';
            try {
              const r = await api('/api/admin/monitor/import', { method: 'POST', body: { url: u.value } });
              moImportResult.className = 'help ok-text';
              moImportResult.textContent = `✓ Added ${r.added} events${r.skipped ? ` (${r.skipped} were already here)` : ''}.`;
            } catch (err) { moImportResult.className = 'help error'; moImportResult.textContent = err.message; }
          },
        }, 'Copy its history')); })()),
      moImportResult);
    const pollMo = () => fetch('/api/monitor/status').then((r) => r.json()).then(drawMoStatus).catch(() => {});
    pollMoLater = pollMo;
    pollMo();
    const moTimer = setInterval(() => { if (!document.body.contains(moSection)) { clearInterval(moTimer); return; } if (moSection.offsetParent) pollMo(); }, 5000);

    // Spotify ------------------------------------------------------------------------------------
    const spBox = el('div');
    const drawSpotify = () => {
      const sp = settings.spotify || {};
      if (sp.connected) {
        // Which playlists Front of House shows and may play. Spotify doesn't share playlist folders
        // with other apps, so the choice is per playlist.
        let only = Array.isArray(sp.fohPlaylists);
        const chosen = new Set(sp.fohPlaylists || []);
        const listBox = el('div', { class: 'pl-list' }, el('p', { class: 'help' }, 'Loading your playlists from Spotify…'));
        const filter = el('input', { type: 'search', placeholder: 'Find a playlist', 'aria-label': 'Find a playlist', class: 'pl-filter' });
        let all = [];
        const drawList = () => {
          const q = filter.value.trim().toLowerCase();
          const shown = all.filter((p) => !q || p.name.toLowerCase().includes(q));
          listBox.replaceChildren(...(shown.length ? shown.map((p) => el('label', { class: 'check pl-item' },
            el('input', { type: 'checkbox', checked: chosen.has(p.uri), disabled: !only, onchange: (e) => { if (e.target.checked) chosen.add(p.uri); else chosen.delete(p.uri); count.textContent = countText(); } }),
            el('span', {}, p.name, p.tracks != null ? el('span', { class: 'help' }, `, ${p.tracks} songs`) : null)))
            : [el('p', { class: 'help' }, all.length ? 'No playlist matches that name.' : 'This Spotify account has no playlists yet. Make one in Spotify, then reload this page.')]));
          listBox.classList.toggle('off', !only);
        };
        const countText = () => (only ? `${chosen.size} of ${all.length} playlists chosen.` : `All ${all.length} playlists show on Front of House.`);
        const count = el('p', { class: 'help' });
        const mode = (value, label) => el('label', { class: 'check' }, el('input', { type: 'radio', name: 'sp-mode', checked: only === value, onchange: () => { only = value; drawList(); count.textContent = countText(); } }), label);
        api('/api/admin/spotify/playlists').then((list) => { all = list; drawList(); count.textContent = countText(); })
          .catch((err) => { listBox.replaceChildren(el('p', { class: 'help error' }, `Couldn’t load your playlists: ${err.message}. Check that Spotify is still connected, then reload this page.`)); });
        filter.addEventListener('input', drawList);
        spBox.replaceChildren(
          el('p', { class: 'ok-text' }, '✓ Spotify is connected.'),
          el('h3', {}, 'Playlists on Front of House'),
          el('p', { class: 'help', style: 'margin:0 0 0.6rem' }, 'Choose which playlists show in the playlist menu on Front of House. Spotify doesn’t share playlist folders with other apps, so tick the playlists themselves. Front of House can only start the ones you choose.'),
          mode(false, 'All my playlists'),
          mode(true, 'Only the playlists I tick'),
          filter, listBox, count,
          el('div', { class: 'row', style: 'margin-top:0.6rem' },
            el('button', {
              class: 'primary',
              onclick: async () => {
                if (only && !chosen.size) return toast('Tick at least one playlist, or choose All my playlists.', true);
                try {
                  await api('/api/admin/settings', { method: 'PUT', body: { spotify: { fohPlaylists: only ? [...chosen] : null } } });
                  settings = await api('/api/admin/settings');
                  toast('Saved. Front of House shows the new list the next time its playlist menu loads.');
                } catch (err) { toast(err.message, true); }
              },
            }, 'Save playlists'),
            el('button', { class: 'danger', onclick: async () => { await api('/api/admin/spotify/disconnect', { method: 'POST' }); settings = await api('/api/admin/settings'); drawSpotify(); } }, 'Disconnect Spotify')));
        return;
      }
      const clientId = el('input', { value: sp.clientId || '', placeholder: 'Client ID (32 characters)' });
      const pasted = el('input', { placeholder: 'Paste the whole address here (starts with http://127.0.0.1:8888/callback?code=…)' });
      const out = el('div', { class: 'help' });
      spBox.replaceChildren(
        el('ol', { class: 'help steps' },
          el('li', {}, 'Go to ', el('a', { href: 'https://developer.spotify.com/dashboard', target: '_blank', rel: 'noopener' }, 'developer.spotify.com/dashboard'), ', sign in with the church Spotify account, and click Create app (any name, e.g. “Backstage”). Tick “Web API”.'),
          el('li', {}, 'Under Redirect URIs add exactly: ', el('code', {}, sp.redirectUri || 'http://127.0.0.1:8888/callback'), ' and save.'),
          el('li', {}, 'Copy the app’s Client ID into the box below and click Connect Spotify. Sign in and click Agree.'),
          el('li', {}, 'Your browser then lands on a page that won’t load — that’s expected. Copy the whole address from the address bar, paste it below and click Finish.')),
        el('div', { class: 'row' }, clientId, el('button', {
          class: 'primary',
          onclick: async () => {
            try {
              const r = await api('/api/admin/spotify/begin', { method: 'POST', body: { clientId: clientId.value } });
              window.open(r.url, '_blank', 'noopener');
              out.className = 'help'; out.textContent = 'A Spotify sign-in tab opened. After agreeing, copy the address of the page it lands on.';
            } catch (err) { out.className = 'help error'; out.textContent = err.message; }
          },
        }, 'Connect Spotify')),
        el('div', { class: 'row', style: 'margin-top:0.5rem' }, pasted, el('button', {
          onclick: async () => {
            try {
              await api('/api/admin/spotify/finish', { method: 'POST', body: { url: pasted.value } });
              settings = await api('/api/admin/settings'); drawSpotify(); toast('Connected to Spotify.');
            } catch (err) { out.className = 'help error'; out.textContent = err.message; }
          },
        }, 'Finish')),
        out);
    };
    drawSpotify();
    const spSection = el('div', { class: 'section' },
      el('h2', {}, 'Spotify'),
      intro('Spotify playback on Front of House.', 'Shows what’s playing and lets Front of House play and pause, skip, set the volume and start one of the playlists chosen below. Controls need Spotify Premium and an admin sign-in on that computer.'),
      spBox);

    // Updates ------------------------------------------------------------------------------
    const updResult = el('div', { class: 'help' });
    const updSection = el('div', { class: 'section' }, el('h2', {}, 'Updates'), el('p', { class: 'muted' }, 'Checking…'));
    api('/api/admin/update').then((u) => {
      updSection.replaceChildren(
        el('h2', {}, 'Updates'),
        el('p', {}, `Running v${u.version}${u.commit ? ` (build ${u.commit})` : ''}.`),
        u.autoUpdate
          ? el('div', {},
            el('label', { class: 'check' }, el('input', {
              type: 'checkbox', checked: u.auto,
              onchange: async (e) => {
                try { await api('/api/admin/settings', { method: 'PUT', body: { updates: { auto: e.target.checked } } }); toast(e.target.checked ? 'Automatic updates on' : 'Automatic updates off'); } catch (err) { toast(err.message, true); }
              },
            }), 'Install new versions automatically'),
            intro('New versions install by themselves.', 'It installs within a few minutes of being published. It waits while a service or rehearsal is on (from 30 minutes before until 15 minutes after). The screens go blank for about a minute while it restarts, then reload on their own.'),
            u.watcher?.enabled ? el('p', { class: 'help' },
              u.watcher.error ? `Last check failed: ${u.watcher.error}`
                : u.watcher.waiting ? `A new version is ready and will install once ${u.watcher.waiting.replace(/ is on$/, '')} is over.`
                  : u.watcher.available ? 'A new version is ready and installing.'
                    : u.watcher.lastCheck ? `Up to date (checked ${new Date(u.watcher.lastCheck).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: churchTz() })}).` : 'Checking for updates shortly…') : null,
            el('p', { class: 'help' }, 'Or install right away:'),
            el('div', { class: 'row' }, el('button', {
              class: 'primary',
              onclick: async (e) => {
                e.target.disabled = true;
                const before = (await api('/api/health')).bootId;
                await api('/api/admin/update', { method: 'POST' });
                updResult.className = 'help';
                updResult.textContent = 'Checking GitHub for a new version… (this page reloads by itself if one is installed)';
                const started = Date.now();
                const poll = setInterval(async () => {
                  const h = await fetch('/api/health').then((r) => r.json()).catch(() => null);
                  if (h && h.bootId !== before) { clearInterval(poll); location.reload(); }
                  else if (Date.now() - started > 180_000) {
                    clearInterval(poll);
                    updResult.textContent = 'No new version found — you’re up to date.';
                    e.target.disabled = false;
                  }
                }, 3000);
              },
            }, 'Install updates now')),
            updResult)
          : el('p', { class: 'help' }, 'Automatic updates aren’t set up on this server yet. See docs/AUTO-UPDATE.md.'));
    }).catch(() => {});

    // Sound desk ------------------------------------------------------------------------------
    const TOOLS = [
      ['now', 'Now', 'The live item timed like Backstage, with its section’s time'],
      ['next', 'Next', 'The item after the live one, who leads it and how long it is'],
      ['level', 'Level meter', 'Live SPL with the readings chosen below and a graph of the last 10 minutes, from Open Sound Meter or the Room Analyzer'],
      ['rta', 'Spectrum (RTA)', 'Live room spectrum and low end from the Room Analyzer'],
      ['spectrogram', 'Spectrogram', 'The last 30 seconds of the room spectrum, scrolling, from the Room Analyzer'],
      ['chat', 'Production chat', 'Messages with Camera Control, ProPresenter and the stage; @ sends to one station'],
      ['spotify', 'Spotify', 'Now playing, play/pause/skip, volume, playlists'],
      ['timers', 'ProPresenter timers', 'The same timers as Backstage'],
      ['recording', 'Recording & stream', 'HyperDeck timecode, OBS stream and record time'],
      ['announcements', 'Announcements', 'From Planning Center (set up under Backstage)'],
      ['order', 'Order of service', 'Leaders, keys and live item timing'],
      ['roster', 'Mic & IEM assignments', 'Who has which mic, IEM and other device'],
    ];
    const chosenTools = new Set(s.sound?.tools || ['now', 'next', 'level', 'spotify', 'order']);
    // Sidebar: which Backstage screens it links to, and extra links (a web address each).
    const SIDEBAR = [['backstage', 'Backstage TV'], ['chat', 'Production chat'], ['monitor', 'Production Monitor'], ['phone', 'Phone app'], ['admin', 'Admin']];
    const sideScreens = new Set(s.sound?.sidebar?.screens || ['backstage', 'chat', 'monitor', 'admin']);
    const sideLinks = (s.sound?.sidebar?.links || []).map((l) => ({ ...l }));
    const linkList = el('div', { class: 'link-list' });
    const drawLinks = () => linkList.replaceChildren(
      ...sideLinks.map((l, i) => el('div', { class: 'link-row' },
        el('input', { value: l.name, maxlength: 40, placeholder: 'Name, like Companion', 'aria-label': 'Link name', oninput: (e) => { l.name = e.target.value; } }),
        el('input', { value: l.url, type: 'url', placeholder: 'http://192.168.1.20:8000', 'aria-label': 'Web address', oninput: (e) => { l.url = e.target.value; } }),
        el('button', { class: 'small ghost', type: 'button', onclick: () => { sideLinks.splice(i, 1); drawLinks(); } }, 'Remove'))),
      sideLinks.length < 12 ? el('button', { class: 'small', type: 'button', onclick: () => { sideLinks.push({ name: '', url: '' }); drawLinks(); linkList.querySelector('.link-row:last-of-type input')?.focus(); } }, 'Add a link') : null);
    drawLinks();
    const soundTheme = themeSelect(s.sound || (s.sound = {}), 'theme');
    const soundCountdown = el('input', { type: 'checkbox', checked: s.sound.showServiceCountdown !== false });
    // Level readings: every number the Level section can show, in the order it shows them.
    // Same list and defaults as LEVEL_READINGS in server/levels.js.
    const READINGS = [
      ['leq', 'Leq, main window', 'Over the minutes set for the meter (15 unless changed)', true],
      ['leq1', 'Leq 1 min', 'The average over the last minute', true],
      ['max1', 'Max 1 min', 'The loudest reading in the last minute', true],
      ['maxAS', 'Max A Slow', 'The loudest A-weighted Slow reading since Reset', true],
      ['peak', 'Peak', 'The waveform’s highest point since Reset (Room Analyzer only)', true],
      ['leq5', 'Leq 5 min', 'The average over the last 5 minutes', false],
      ['leq10', 'Leq 10 min', 'The average over the last 10 minutes', false],
      ['leq15', 'Leq 15 min', 'The average over the last 15 minutes', false],
      ['leq30', 'Leq 30 min', 'The average over the last 30 minutes', false],
    ];
    const readingInfo = new Map(READINGS.map(([k, name, desc]) => [k, { name, desc }]));
    const readings = [];
    for (const r of Array.isArray(s.sound.levelReadings) ? s.sound.levelReadings : []) {
      if (readingInfo.has(r?.key) && !readings.some((x) => x.key === r.key)) readings.push({ key: r.key, show: r.show !== false });
    }
    for (const [key, , , show] of READINGS) if (!readings.some((x) => x.key === key)) readings.push({ key, show });
    const readingList = el('div', { class: 'reading-list' });
    const drawReadings = () => readingList.replaceChildren(...readings.map((r, i) => {
      const info = readingInfo.get(r.key);
      const swap = (j) => { [readings[i], readings[j]] = [readings[j], readings[i]]; drawReadings(); readingList.querySelectorAll('.reading')[j]?.querySelector(j < i ? '.up' : '.down')?.focus(); };
      return el('div', { class: `reading${r.show ? '' : ' off'}` },
        el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: r.show, onchange: (e) => { r.show = e.target.checked; drawReadings(); } }),
          el('span', {}, el('strong', {}, info.name), el('span', { class: 'help' }, info.desc))),
        el('button', { class: 'small ghost move up', disabled: i === 0, title: 'Move up', 'aria-label': `Move ${info.name} up`, onclick: () => swap(i - 1) }, '↑'),
        el('button', { class: 'small ghost move down', disabled: i === readings.length - 1, title: 'Move down', 'aria-label': `Move ${info.name} down`, onclick: () => swap(i + 1) }, '↓'));
    }));
    drawReadings();
    const soundSection = el('div', { class: 'section' },
      el('h2', {}, 'Front of House'),
      intro('Choose the cards on Front of House.', 'To move them, click Arrange cards at the bottom of the sidebar on Front of House and drag them between the three columns. You can hide a card there too. On a narrower screen the middle column moves to the right and the other two share the left.'),
      el('div', { class: 'grid2', style: 'margin-bottom:0.8rem' }, field('Theme', soundTheme)),
      el('label', { class: 'check', style: 'margin-bottom:0.8rem' }, soundCountdown, 'Show countdown to the next service time (in the header, like Backstage)'),
      el('div', { class: 'tool-grid' }, TOOLS.map(([key, name, desc]) => el('label', { class: 'tool' },
        el('input', { type: 'checkbox', checked: chosenTools.has(key), onchange: (e) => { if (e.target.checked) chosenTools.add(key); else chosenTools.delete(key); } }),
        el('span', {}, el('strong', {}, name), el('span', { class: 'help' }, desc))))),
      el('h3', { style: 'margin:1.4rem 0 0.2rem' }, 'Sidebar'),
      el('p', { class: 'help', style: 'margin:0 0 0.6rem' }, 'The screens down the left of Front of House. Each opens in its own window, so Front of House stays put. The sidebar is hidden on narrow screens.'),
      el('div', { class: 'tool-grid' }, SIDEBAR.map(([key, name]) => el('label', { class: 'tool' },
        el('input', { type: 'checkbox', checked: sideScreens.has(key), onchange: (e) => { if (e.target.checked) sideScreens.add(key); else sideScreens.delete(key); } }),
        el('span', {}, el('strong', {}, name))))),
      el('p', { class: 'help', style: 'margin:0.8rem 0 0.4rem' }, 'Other links, like Companion or a mixer’s web page. Each shows as its first letter.'),
      linkList,
      el('h3', { style: 'margin:1.4rem 0 0.2rem' }, 'Level readings'),
      el('p', { class: 'help', style: 'margin:0 0 0.6rem' }, 'The numbers under the Level meter on Front of House, in this order. Reset on Front of House starts Max A Slow and Peak again.'),
      readingList,
      el('div', { class: 'row', style: 'margin-top:0.8rem' },
        el('button', {
          class: 'primary',
          onclick: async () => {
            const links = sideLinks.map((l) => ({ name: l.name.trim(), url: l.url.trim() })).filter((l) => l.name || l.url);
            const bad = links.find((l) => !l.name || !/^https?:\/\/\S+$/i.test(l.url));
            if (bad) return toast(bad.name ? `The link for “${bad.name}” needs a full web address, starting with http:// or https://.` : 'Give each sidebar link a name.', true);
            s.sound = { tools: TOOLS.map(([k]) => k).filter((k) => chosenTools.has(k)), theme: soundTheme.value, showServiceCountdown: soundCountdown.checked, levelReadings: readings.map((r) => ({ ...r })),
              sidebar: { screens: SIDEBAR.map(([k]) => k).filter((k) => sideScreens.has(k)), links } };
            await saveSection('sound');
          },
        }, 'Save Front of House settings'),
        el('a', { href: '/foh', target: '_blank', class: 'btn' }, 'Open Front of House')),
      el('p', { class: 'help', style: 'margin-top:0.8rem' }, 'One computer can show a different set with a link, e.g. ', el('code', {}, `${origin}/foh?tools=level,order`), '. Open Sound Meter and Spotify are set up under Connections.'));

    // Phone app ---------------------------------------------------------------------------------
    const PHONE_CARDS = [
      ['problems', 'Problems', 'Anything the Production Monitor says is down, across the top', true],
      ['current', 'Current item', 'The live item, how long it has run against its plan, and its section, like Backstage', true],
      ['next', 'Next item', 'What comes next, who leads it and its planned length', true],
      ['level', 'Sound level', 'Leq and the live reading from the Level meter', true],
      ['sofar', 'Service so far', 'Time since the service started, against the plan', true],
      ['stream', 'Stream', 'OBS stream status and time', true],
      ['recording', 'HyperDeck', 'HyperDeck recording status and timecode', true],
      ['obsrecord', 'OBS record', 'OBS recording status and time', true],
      ['order', 'Order of service', 'The whole order with each item’s time, under the cards', false],
      ['times', 'Service times', 'When this service ends and when the next one starts', true],
    ];
    s.phone ??= {};
    const cardInfo = new Map(PHONE_CARDS.map(([k, name, desc]) => [k, { name, desc }]));
    const phoneCards = [];
    for (const c of Array.isArray(s.phone.cards) ? s.phone.cards : []) {
      if (cardInfo.has(c?.id) && !phoneCards.some((x) => x.id === c.id)) phoneCards.push({ id: c.id, show: c.show !== false });
    }
    PHONE_CARDS.forEach(([id, , , show], i) => { // a new card goes in after the one before it, as the server does
      if (phoneCards.some((x) => x.id === id)) return;
      const after = i ? phoneCards.findIndex((x) => x.id === PHONE_CARDS[i - 1][0]) : -1;
      phoneCards.splice(after + 1, 0, { id, show });
    });
    const cardList = el('div', { class: 'reading-list' });
    const drawCards = () => cardList.replaceChildren(...phoneCards.map((c, i) => {
      const info = cardInfo.get(c.id);
      const swap = (j) => { [phoneCards[i], phoneCards[j]] = [phoneCards[j], phoneCards[i]]; drawCards(); cardList.querySelectorAll('.reading')[j]?.querySelector(j < i ? '.up' : '.down')?.focus(); };
      return el('div', { class: `reading${c.show ? '' : ' off'}` },
        el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: c.show, onchange: (e) => { c.show = e.target.checked; drawCards(); } }),
          el('span', {}, el('strong', {}, info.name), el('span', { class: 'help' }, info.desc))),
        el('button', { class: 'small ghost move up', disabled: i === 0, title: 'Move up', 'aria-label': `Move ${info.name} up`, onclick: () => swap(i - 1) }, '↑'),
        el('button', { class: 'small ghost move down', disabled: i === phoneCards.length - 1, title: 'Move down', 'aria-label': `Move ${info.name} down`, onclick: () => swap(i + 1) }, '↓'));
    }));
    drawCards();
    const phoneStation = el('input', { value: s.phone.station ?? 'Director', maxlength: 24, placeholder: 'Director', autocomplete: 'off' });
    const phoneAll = el('input', { type: 'checkbox', checked: s.phone.monitorAll !== false });
    const phoneSection = el('div', { class: 'section' },
      el('h2', {}, 'Phone app'),
      intro('Your view of the service on an iPhone: what’s live, chat and the Production Monitor.',
        'On the phone, open ', el('a', { href: '/phone', target: '_blank' }, `${origin}/phone`), ' in Safari and choose Share → Add to Home Screen. It opens full screen like an app. Sending chat messages needs the admin password once (it lasts 30 days). It only reads from Backstage: it never talks to the production gear.'),
      el('div', { class: 'grid2' },
        field('Chat as', phoneStation, 'The station your messages come from. It’s added to the chat stations, so your team can write @' + (s.phone.station || 'Director') + ' to reach only you.')),
      el('h3', {}, 'Service tab'),
      el('p', { class: 'help', style: 'margin:0 0 0.6rem' }, 'Choose what shows, top to bottom. Sound level, Service so far, Stream, HyperDeck and OBS record sit two across when they’re next to each other.'),
      cardList,
      el('h3', {}, 'Monitor tab'),
      el('label', { class: 'check' }, phoneAll, 'Show every device, not only the ones with problems'),
      el('p', { class: 'help', style: 'margin-top:0.8rem' }, 'The Now, Chat and Monitor tabs are always there, so they don’t move around. If Production chat or the Production Monitor is off, its tab says so.'),
      el('div', { class: 'row', style: 'margin-top:0.8rem' },
        el('button', {
          class: 'primary',
          onclick: async () => {
            const station = phoneStation.value.trim();
            if (!station) return toast('Give the phone a station name for chat, like Director.', true);
            s.phone = { station, cards: phoneCards.map((c) => ({ ...c })), monitorAll: phoneAll.checked };
            await saveSection('phone');
          },
        }, 'Save phone app settings'),
        el('a', { href: '/phone', target: '_blank', class: 'btn' }, 'Open the phone app')));

    // Production chat -------------------------------------------------------------------------
    s.chat ??= { enabled: true, stations: [], key: '' };
    const lines = (v) => v.split('\n').map((x) => x.trim()).filter(Boolean);
    const chatStations = el('textarea', { rows: 5, 'aria-label': 'Stations, one per line' }, (s.chat.stations || []).join('\n'));
    const chatKey = el('input', { value: s.chat.key || '', readonly: true, style: 'font-family:ui-monospace,Menlo,monospace' });
    const chatSection = el('div', { class: 'section' },
      el('h2', {}, 'Production chat'),
      intro('Short messages between Front of House, Camera Control, ProPresenter and the stage.',
        'A message goes to everyone unless it starts with @ and a station, like “@FOH drums up?”; typing @ opens a list of stations. Every station sees every message; ones for a station that haven’t been answered are marked New until someone there taps Got it. Messages are saved with the service, so History shows them afterwards, and screens show the last 12 hours. It’s a backup to the headsets, not a replacement: anything that has to happen right now still goes on talkback.'),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: s.chat.enabled !== false, onchange: (e) => { s.chat.enabled = e.target.checked; } }), 'Turn on production chat'),
      el('div', { class: 'grid2' },
        field('Stations, one per line', chatStations, `Who sends and receives, and the names people type after @. Camera Control sends as the one you choose in its settings. The phone app’s station (${s.phone?.station || 'Director'}) is always one too.`)),
      el('h3', {}, 'Where to use it'),
      el('ul', { class: 'help' },
        el('li', {}, el('strong', {}, 'Front of House: '), 'add Production chat under Front of House (it sends as FOH).'),
        el('li', {}, el('strong', {}, 'ProPresenter and anyone else: '), 'open ', el('a', { href: '/chat', target: '_blank' }, `${origin}/chat`), ', sign in once (it lasts 30 days) and choose the station. In Safari, File → Add to Dock makes it its own app.'),
        el('li', {}, el('strong', {}, 'Camera Control: '), 'in its settings, enter this Backstage address and the key below.')),
      field('Backstage address for Camera Control', el('input', { value: origin, readonly: true, style: 'font-family:ui-monospace,Menlo,monospace' })),
      field('Camera Control key', el('div', { class: 'row' }, chatKey,
        el('button', { onclick: async () => { try { await navigator.clipboard.writeText(chatKey.value); toast('Copied the key. Paste it into Camera Control.'); } catch { chatKey.select(); toast('The key is selected. Press ⌘C to copy it.', true); } } }, 'Copy'),
        el('button', { onclick: async () => {
          if (!confirm('Make a new key? Camera Control stops sending until you paste the new key into it.')) return;
          try { const r = await api('/api/admin/chat/key', { method: 'POST' }); s.chat.key = r.key; chatKey.value = r.key; toast('Made a new key.'); } catch (err) { toast(err.message, true); }
        } }, 'New key'))),
      el('div', { class: 'row', style: 'margin-top:0.8rem' },
        el('button', { class: 'primary', onclick: async () => {
          s.chat = { ...s.chat, stations: lines(chatStations.value) };
          delete s.chat.cues;
          if (!s.chat.stations.length) return toast('Keep at least one station.', true);
          await saveSection('chat');
        } }, 'Save production chat settings'),
        el('button', { class: 'ghost', onclick: async () => {
          if (!confirm('Clear the messages off every screen? History keeps them.')) return;
          try { await api('/api/admin/chat/clear', { method: 'POST' }); toast('Cleared the screens. History still has the messages.'); } catch (err) { toast(err.message, true); }
        } }, 'Clear the screens')));

    // Settings pages, opened from the sidebar. Some pages hold more than one section.
    const PAGES = [
      ['pco', pcoSection], ['live', liveSection],
      ['dashboard', displaySection], ['sound', soundSection], ['phone', phoneSection],
      ['monitor', moSection], ['chat', chatSection],
      ['propresenter', ppSection], ['media', [hdSection, obsSection]], ['unifi', unifiSection],
      ['soundsrc', [osmSection, raSection, slSection]], ['spotify', spSection],
      ['system', [updSection, pwSection]],
    ];
    const content = el('div', { class: 'settings-content' });
    const show = (key) => {
      const page = PAGES.find(([k]) => k === (PAGE_ALIASES[key] || key)) || PAGES[0];
      settingsPage = page[0];
      history.replaceState(null, '', `#settings/${page[0]}`);
      markSidebar();
      content.replaceChildren(...[page[1]].flat());
      window.scrollTo(0, 0);
    };
    showSettingsPage = show;
    root.replaceChildren(content);
    show(settingsPage);
    if (s.pco.hasSecret || s.pco.envCredentials || s.demo) loadServiceTypes();
    loadPlanChoices();
    loadLeaderColumns();
  }

  boot().catch((err) => toast(err.message, true));
})();
