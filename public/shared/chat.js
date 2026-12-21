/* Production chat panel — shared by Front of House (a card) and /chat (its own window).
 *
 *   const c = Chat.mount(el, { station: 'FOH', pickStation: false, time: (ms) => '7:45 PM', onUnread: (n) => {} });
 *   c.update(chatState);   // the 'chat' WebSocket message: { enabled, stations, cues, messages (newest first) }
 *
 * Sending needs an Admin sign-in (30 days on this browser); the form is built in, so it works in
 * an installed web app too. Messages for this station (or everyone) that it hasn't answered with
 * "Got it" are marked New, and onUnread gets how many there are.
 */
(() => {
  const h = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else if (v !== false && v != null) n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
    return n;
  };
  function mount(root, opts = {}) {
    // Each page remembers its own station (Front of House and /chat can be open on one Mac).
    const KEY = opts.storageKey || 'backstage.chat.station';
    const remembered = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
    const remember = (s) => { try { localStorage.setItem(KEY, s); } catch { /* storage unavailable */ } };
    let state = { enabled: true, stations: [], cues: [], messages: [] };
    let station = opts.station || remembered() || '';
    let signedIn = null; // unknown until /api/auth/status answers
    let to = 'all';
    const time = opts.time || ((ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

    const who = h('select', { 'aria-label': 'This station', onchange: (e) => { station = e.target.value; remember(station); render(); } });
    const whoRow = h('label', { class: 'chat-who' }, 'You are ', who);
    const toSel = h('select', { 'aria-label': 'Send to', onchange: (e) => { to = e.target.value; } });
    const input = h('input', { type: 'text', maxlength: 280, placeholder: 'Message', 'aria-label': 'Message', autocomplete: 'off' });
    const err = h('div', { class: 'chat-err', role: 'alert' });
    const cues = h('div', { class: 'chat-cues' });
    const compose = h('form', {
      class: 'chat-compose',
      onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) send(input.value, false).then((ok) => { if (ok) input.value = ''; }); },
    }, toSel, input, h('button', { type: 'submit', class: 'primary' }, 'Send'));
    const pw = h('input', { type: 'password', placeholder: 'Admin password', autocomplete: 'current-password', 'aria-label': 'Admin password', required: true });
    const signin = h('form', {
      class: 'chat-signin hidden',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        try {
          const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Incorrect password');
          pw.value = '';
          signedIn = true;
          opts.onSignedIn?.();
          render();
        } catch (ex) { err.textContent = ex.message; }
      },
    }, h('input', { type: 'text', name: 'username', value: 'admin', autocomplete: 'username', hidden: true }), pw, h('button', { type: 'submit' }, 'Sign in to send'));
    const note = h('div', { class: 'chat-note' });
    const list = h('ol', { class: 'chat-list', 'aria-live': 'polite' });
    root.classList.add('chat');
    root.append(whoRow, cues, compose, signin, err, note, list);

    fetch('/api/auth/status').then((r) => r.json()).then((s) => { signedIn = Boolean(s.signedIn); render(); }).catch(() => {});

    async function post(url, body) {
      err.textContent = '';
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { signedIn = false; render(); throw new Error('Sign in with the admin password to send.'); }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not send');
      return res.json();
    }
    async function send(text, cue) {
      try { await post('/api/chat', { from: station, to, text, cue }); return true; } catch (ex) { err.textContent = ex.message; return false; }
    }
    async function ack(id) {
      try { await post(`/api/chat/${encodeURIComponent(id)}/ack`, { from: station }); } catch (ex) { err.textContent = ex.message; }
    }

    const forMe = (m) => m.from !== station && (m.to === 'all' || m.to === station);
    function unread() { return state.messages.filter((m) => forMe(m) && !m.acks?.[station]).length; }

    function render() {
      const st = state.stations || [];
      if (!st.includes(station)) station = opts.station && st.includes(opts.station) ? opts.station : (st.includes(remembered()) ? remembered() : '');
      // Who am I
      who.replaceChildren(h('option', { value: '', disabled: true, selected: !station }, 'Choose…'), ...st.map((s) => h('option', { value: s, selected: s === station }, s)));
      // A page with a fixed station only shows the picker if that station isn't in the list.
      whoRow.classList.toggle('hidden', opts.pickStation === false && Boolean(station));
      // Who to
      const others = st.filter((s) => s !== station);
      if (to !== 'all' && !others.includes(to)) to = 'all';
      toSel.replaceChildren(h('option', { value: 'all', selected: to === 'all' }, 'Everyone'), ...others.map((s) => h('option', { value: s, selected: s === to }, `To ${s}`)));
      // Cues
      cues.replaceChildren(...(state.cues || []).map((c) => h('button', { type: 'button', class: 'cue', onclick: () => send(c, true) }, c)));
      const canSend = state.enabled && signedIn !== false && Boolean(station);
      for (const n of [cues, compose]) n.classList.toggle('hidden', !state.enabled || signedIn === false);
      for (const b of [...cues.querySelectorAll('button'), ...compose.querySelectorAll('button, input, select')]) b.disabled = !canSend;
      signin.classList.toggle('hidden', !state.enabled || signedIn !== false);
      note.textContent = !state.enabled ? 'Production chat is turned off (Admin → Settings → Production chat).'
        : !station ? 'Choose which station this is to send messages.' : '';
      // Messages, newest first
      list.replaceChildren(...state.messages.map((m) => {
        const mine = m.from === station;
        const mineToSee = forMe(m);
        const isNew = mineToSee && !m.acks?.[station];
        const acked = Object.keys(m.acks || {});
        return h('li', { class: ['msg', m.cue ? 'cue' : '', mine ? 'mine' : '', isNew ? 'new' : '', !mine && !mineToSee ? 'other' : ''].filter(Boolean).join(' ') },
          h('div', { class: 'meta' },
            isNew ? h('span', { class: 'new-tag' }, 'New') : null,
            h('strong', {}, m.from), ` to ${m.to === 'all' ? 'everyone' : m.to}`,
            h('span', { class: 'at' }, time(m.at)),
            m.item ? h('span', { class: 'item' }, `during ${m.item}`) : null),
          h('div', { class: 'text' }, m.text),
          (acked.length || isNew) ? h('div', { class: 'acks' },
            acked.length ? h('span', {}, `Got it: ${acked.join(', ')}`) : null,
            isNew && station && signedIn !== false ? h('button', { type: 'button', class: 'small', onclick: () => ack(m.id) }, 'Got it') : null) : null);
      }));
      if (!state.messages.length && state.enabled) list.append(h('li', { class: 'empty' }, 'No messages yet.'));
      opts.onUnread?.(unread());
    }

    return {
      update(next) { state = { ...state, ...(next || {}), messages: next?.messages || [] }; render(); },
      setSignedIn(v) { signedIn = Boolean(v); render(); },
      get station() { return station; },
    };
  }

  window.Chat = { mount };
})();
