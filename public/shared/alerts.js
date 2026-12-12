// Production alerts banner (Front of House). Shows recent alerts from the Production Monitor:
// a critical device down or back, and network events. Only the newest alert per device shows,
// so "Back online" replaces that device's "down". Down sorts above Network above Back.
// Each line has a word label and a shape, not just a colour.
(function () {
  let list = [];
  let offset = 0;
  let tz;
  const dismissed = new Set();
  const LABEL = { critical: 'Down', warn: 'Network', ok: 'Back' };
  const time = (ms) => {
    try { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch { return new Date(ms).toLocaleTimeString(); }
  };
  function render() {
    const box = document.getElementById('alert-bar');
    if (!box) return;
    const now = Date.now() + offset;
    const seen = new Set();
    const show = [];
    for (const a of list) { // newest first
      const key = a.device || a.id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (a.until > now && !dismissed.has(a.id)) show.push(a);
    }
    const rank = { critical: 0, warn: 1, ok: 2 };
    show.sort((a, b) => (rank[a.level] ?? 3) - (rank[b.level] ?? 3) || b.at - a.at);
    box.classList.toggle('hidden', !show.length);
    box.replaceChildren(...show.slice(0, 3).map((a) => {
      const row = document.createElement('div');
      row.className = `alert-line ${a.level}`;
      const tag = document.createElement('span');
      tag.className = 'alert-tag';
      tag.append(Object.assign(document.createElement('i'), { className: 'shape' }), LABEL[a.level] || 'Alert');
      const msg = document.createElement('span');
      msg.className = 'alert-msg';
      msg.textContent = a.message;
      const at = document.createElement('span');
      at.className = 'alert-at';
      at.textContent = time(a.at);
      const x = document.createElement('button');
      x.className = 'alert-x';
      x.type = 'button';
      x.textContent = '×';
      x.setAttribute('aria-label', 'Dismiss this alert');
      x.onclick = () => { dismissed.add(a.id); render(); };
      row.append(tag, msg, at, x);
      return row;
    }));
  }
  setInterval(render, 5000);
  window.AlertBar = {
    set(alerts) {
      list = Array.isArray(alerts) ? alerts : [];
      render();
    },
    // The page's clock: server time offset and the church time zone (arrive with the state message).
    setClock(clockOffset = 0, zone) {
      offset = clockOffset;
      tz = zone;
      render();
    },
  };
})();
