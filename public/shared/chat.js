/* Production chat panel — shared by Front of House (a card) and /chat (its own window).
 *
 *   const c = Chat.mount(el, { station: 'FOH', pickStation: false, time: (ms) => '7:45 PM', onUnread: (n) => {} });
 *   c.update(chatState);   // the 'chat' WebSocket message: { enabled, stations, messages (newest first) }
 *
 * A message goes to everyone unless it starts with @ and a station ("@FOH drums up?"). Typing @ at the
 * start opens a list of stations to pick from (arrow keys and Return, or click). Backstage reads the
 * mention the same way for Camera Control.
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
    let state = { enabled: true, stations: [], messages: [] };
    let station = opts.station || remembered() || '';
    let signedIn = null; // unknown until /api/auth/status answers
    const time = opts.time || ((ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

    const who = h('select', { 'aria-label': 'This station', onchange: (e) => { station = e.target.value; remember(station); render(); } });
    const whoRow = h('label', { class: 'chat-who' }, 'You are ', who);
    const listId = `chat-to-${Math.random().toString(36).slice(2, 8)}`;
    const input = h('input', {
      type: 'text', maxlength: 300, placeholder: 'Message all, or @ a station', 'aria-label': 'Message',
      autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': listId,
    });
    const picker = h('ul', { class: 'chat-picker hidden', role: 'listbox', id: listId, 'aria-label': 'Send to' });
    const toLine = h('div', { class: 'chat-to', 'aria-live': 'polite' });
    const err = h('div', { class: 'chat-err', role: 'alert' });
    const compose = h('form', {
      class: 'chat-compose',
      onsubmit: (e) => {
        e.preventDefault();
        // Sending takes you back down to the newest message, even if you'd scrolled up.
        if (input.value.trim()) send(input.value).then((ok) => { if (ok) { input.value = ''; updateTo(); stick = true; toEnd(); } });
      },
    }, h('div', { class: 'chat-field' }, input, picker), h('button', { type: 'submit', class: 'primary' }, 'Send'));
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
    // Every screen: oldest first like Messages, yours on the right, the box at the bottom.
    // (layout 'list' keeps the old newest-first list with the box on top.)
    const thread = opts.layout !== 'list';
    const scroller = opts.scroller || (() => list); // the phone scrolls the whole page; elsewhere the list scrolls
    const toEnd = opts.onNewAtEnd || (() => requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; }));
    let stick = false; // the next new message scrolls into view whatever: you just sent one
    input.addEventListener('focus', () => { if (thread) toEnd(); }); // going to write: back to the bottom
    if (thread) {
      root.classList.add('thread');
      input.placeholder = 'Message';
      const sendBtn = compose.querySelector('button[type="submit"]');
      sendBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>';
      sendBtn.setAttribute('aria-label', 'Send');
      sendBtn.classList.add('send-round');
      root.append(whoRow, note, list, h('div', { class: 'chat-dock' }, err, signin, toLine, compose));
    } else root.append(whoRow, compose, toLine, signin, err, note, list);

    fetch('/api/auth/status').then((r) => r.json()).then((s) => { signedIn = Boolean(s.signedIn); render(); }).catch(() => {});

    async function post(url, body) {
      err.textContent = '';
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { signedIn = false; render(); throw new Error('Sign in with the admin password to send.'); }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not send');
      return res.json();
    }
    async function send(text) {
      try { await post('/api/chat', { from: station, text }); return true; } catch (ex) { err.textContent = ex.message; return false; }
    }

    // ---- @ picker -------------------------------------------------------------------------------
    // Same rule as Backstage (server/chat.js parseMention): an @station at the very start.
    const others = () => (state.stations || []).filter((s) => s !== station);
    function mention(text) {
      const t = text.trimStart();
      if (!t.startsWith('@')) return null;
      const rest = t.slice(1);
      const names = [...(state.stations || []), 'everyone', 'all'].sort((x, y) => y.length - x.length);
      for (const name of names) {
        if (rest.slice(0, name.length).toLowerCase() !== name.toLowerCase()) continue;
        const after = rest.slice(name.length);
        if (after && !/^[\s,:.\-–—]/.test(after)) continue;
        return name === 'everyone' || name === 'all' ? 'all' : name;
      }
      return undefined; // starts with @ but no station matches (yet)
    }
    let options = [];
    let active = 0;
    function updateTo() {
      const m = mention(input.value);
      toLine.textContent = m === undefined ? 'Keep typing a station name, or pick one from the list.'
        : m === null || m === 'all' ? 'To everyone' : `To ${m} only`;
      toLine.classList.toggle('direct', Boolean(m && m !== 'all'));
    }
    function openPicker() {
      const v = input.value;
      const head = v.slice(0, input.selectionStart ?? v.length);
      // Open while the caret is in an @mention at the start that hasn't been finished with a space.
      let q = null;
      if (head.startsWith('@') && !(typeof mention(head) === 'string' && /[\s,:]$/.test(head))) q = head.slice(1).toLowerCase();
      options = q == null ? [] : ['everyone', ...others()].filter((s) => s.toLowerCase().startsWith(q));
      if (active >= options.length) active = 0;
      picker.replaceChildren(...options.map((s, i) => h('li', {
        role: 'option', id: `${listId}-${i}`, class: i === active ? 'active' : '', 'aria-selected': i === active ? 'true' : 'false',
        onmousedown: (e) => { e.preventDefault(); choose(s); },
      }, h('span', { class: 'at' }, '@'), s, s === 'everyone' ? h('span', { class: 'hint' }, 'all stations') : null)));
      const open = options.length > 0;
      picker.classList.toggle('hidden', !open);
      toLine.classList.toggle('behind', open);
      input.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) input.setAttribute('aria-activedescendant', `${listId}-${active}`); else input.removeAttribute('aria-activedescendant');
    }
    function closePicker() { options = []; picker.classList.add('hidden'); toLine.classList.remove('behind'); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
    function choose(name) {
      // The picker is open only while typing the mention, so what's after the caret is the message.
      const rest = input.value.slice(input.selectionStart ?? input.value.length).replace(/^\S*/, '').replace(/^[\s,:]+/, '');
      input.value = `@${name} ${rest}`;
      const pos = name.length + 2;
      input.setSelectionRange(pos, pos);
      closePicker();
      updateTo();
      input.focus();
    }
    input.addEventListener('input', () => { active = 0; openPicker(); updateTo(); });
    input.addEventListener('click', openPicker);
    input.addEventListener('blur', () => setTimeout(closePicker, 100));
    input.addEventListener('keydown', (e) => {
      if (!options.length || picker.classList.contains('hidden')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
        openPicker();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        choose(options[active]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePicker();
      }
    });
    async function ack(id) {
      try { await post(`/api/chat/${encodeURIComponent(id)}/ack`, { from: station }); } catch (ex) { err.textContent = ex.message; }
    }

    const forMe = (m) => m.from !== station && (m.to === 'all' || m.to === station);
    // Messages count as read once they've been on screen: the page open and in front (the phone
    // says when its Chat tab is showing). Read ones leave the count; Got it isn't needed for that.
    const SEEN = `${KEY}.seen`;
    const seen = new Set((() => { try { return JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch { return []; } })());
    const viewing = opts.viewing || (() => document.visibilityState === 'visible' && document.hasFocus());
    function markRead() {
      let changed = false;
      for (const m of state.messages) if (!seen.has(m.id)) { seen.add(m.id); changed = true; }
      if (changed) {
        const keep = [...seen].slice(-300);
        try { localStorage.setItem(SEEN, JSON.stringify(keep)); } catch { /* storage unavailable */ }
      }
      opts.onUnread?.(unread());
    }
    const lookAgain = () => { if (viewing()) markRead(); };
    document.addEventListener('visibilitychange', lookAgain);
    window.addEventListener('focus', lookAgain);
    function unread() { return state.messages.filter((m) => forMe(m) && !m.acks?.[station] && !seen.has(m.id)).length; }

    function render() {
      const st = state.stations || [];
      if (!st.includes(station)) station = opts.station && st.includes(opts.station) ? opts.station : (st.includes(remembered()) ? remembered() : '');
      // Who am I
      who.replaceChildren(h('option', { value: '', disabled: true, selected: !station }, 'Choose…'), ...st.map((s) => h('option', { value: s, selected: s === station }, s)));
      // A page with a fixed station only shows the picker if that station isn't in the list.
      whoRow.classList.toggle('hidden', opts.pickStation === false && Boolean(station));
      const canSend = state.enabled && signedIn !== false && Boolean(station);
      compose.classList.toggle('hidden', !state.enabled || signedIn === false);
      toLine.classList.toggle('hidden', !state.enabled || signedIn === false || !station);
      for (const b of compose.querySelectorAll('button, input')) b.disabled = !canSend;
      updateTo();
      signin.classList.toggle('hidden', !state.enabled || signedIn !== false);
      note.textContent = !state.enabled ? 'Production chat is turned off (Admin → Production chat).'
        : !station ? 'Choose which station this is to send messages.' : '';
      if (thread) { renderThread(); if (viewing()) markRead(); else opts.onUnread?.(unread()); return; }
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
      if (viewing()) markRead(); else opts.onUnread?.(unread());
    }

    // Messages, oldest at the top. A time between messages more than 10 minutes apart; the sender's
    // name over the first of a run of theirs; "Got it" under yours, like Read in Messages.
    function renderThread() {
      const msgs = [...state.messages].sort((a, b) => a.at - b.at);
      const out = [];
      let prev = null;
      for (const m of msgs) {
        const mine = m.from === station;
        const mineToSee = forMe(m);
        const isNew = mineToSee && !m.acks?.[station];
        const acked = Object.keys(m.acks || {}).filter((s) => s !== m.from);
        if (!prev || m.at - prev.at > 10 * 60_000) out.push(h('li', { class: 'stamp' }, time(m.at)));
        const run = prev && prev.from === m.from && prev.to === m.to && m.at - prev.at < 3 * 60_000 && !(out.at(-1)?.classList.contains('stamp'));
        const label = mine ? (m.to === 'all' ? null : `To ${m.to}`)
          : `${m.from}${m.to === 'all' ? '' : m.to === station ? ' to you' : ` to ${m.to}`}`;
        const bubble = h('div', { class: 'bubble', title: time(m.at) }, m.text);
        out.push(h('li', { class: ['msg', mine ? 'mine' : 'theirs', isNew ? 'new' : '', !mine && !mineToSee ? 'other' : '', run ? 'run' : ''].filter(Boolean).join(' ') },
          label && !run ? h('div', { class: 'who' }, label) : null,
          // Got it sits beside the bubble as a small text button, so it can't pass for another message.
          isNew && station && signedIn !== false
            ? h('div', { class: 'line' }, bubble, h('button', { type: 'button', class: 'got-it', title: `Let ${m.from} know you've seen it`, onclick: () => ack(m.id) },
              h('span', { 'aria-hidden': 'true' }, '✓'), ' Got it'))
            : bubble,
          m.item && !run ? h('div', { class: 'sub' }, `During ${m.item}`) : null,
          mine && acked.length ? h('div', { class: 'sub' }, `Got it: ${acked.join(', ')}`) : null,
));
        prev = m;
      }
      if (!msgs.length && state.enabled) out.push(h('li', { class: 'empty' }, 'No messages yet. Write one below to send it to every station.'));
      // A new message scrolls into view only if you were already at the bottom (or just sent one):
      // reading back up the chat, it stays where you are.
      const sc = scroller();
      const atEnd = lastCount <= 0 || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60;
      const grew = msgs.length !== lastCount;
      lastCount = msgs.length;
      list.replaceChildren(...out);
      if (grew && (atEnd || stick)) { stick = false; toEnd(); }
    }
    let lastCount = -1;

    return {
      update(next) { state = { ...state, ...(next || {}), messages: next?.messages || [] }; render(); },
      setSignedIn(v) { signedIn = Boolean(v); render(); },
      markRead() { if (viewing()) markRead(); },
      get station() { return station; },
    };
  }

  window.Chat = { mount };
})();
