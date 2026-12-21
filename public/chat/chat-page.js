// /chat: the production chat on its own, for the ProPresenter operator (and anyone else).
// Choose the station once; ?station=ProPresenter on the link picks it for that computer.
(() => {
  const $ = (id) => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  let tz;
  const time = (ms) => {
    try { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch { return new Date(ms).toLocaleTimeString(); }
  };
  const view = window.Chat.mount($('chat'), {
    station: q.get('station') || undefined,
    storageKey: 'backstage.chat.station.page',
    time,
    // The window's title carries the count, so it shows in the Dock and the window list.
    onUnread: (n) => { document.title = n ? `(${n}) Production chat` : 'Production chat'; },
  });
  if (q.get('theme')) document.documentElement.dataset.theme = q.get('theme');

  let retry = 1000;
  let bootId = null;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    const conn = (ok, text) => { $('conn').classList.toggle('bad', !ok); $('conn-text').textContent = text; };
    ws.onopen = () => { retry = 1000; conn(true, 'Live'); };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state') {
        if (bootId && msg.payload.bootId !== bootId) location.reload(); // Backstage updated
        bootId = msg.payload.bootId;
        tz = msg.payload.display?.timezone;
        if (!q.get('theme') && msg.payload.sound?.theme) document.documentElement.dataset.theme = msg.payload.sound.theme;
      }
      if (msg.type === 'chat') view.update(msg.payload);
    };
    ws.onclose = () => { conn(false, 'Offline, reconnecting'); setTimeout(connect, retry); retry = Math.min(retry * 2, 15000); };
  }
  connect();
})();
