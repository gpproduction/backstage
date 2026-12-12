/* Scrolling spectrogram (waterfall) for the Room Analyzer — a reusable component.
 *
 *   const sg = Spectrogram.mount(containerEl, { seconds: 30 });
 *   sg.update(analyzerState);   // same state as RTA.update: { connected, enabled, rta: { centers, levels }, lastFrameAt }
 *
 * Newest at the top, scrolling down. One column per band, so it lines up with the Spectrum's bars.
 * Brighter = louder, on a 60 dB scale whose top follows the loudest band seen. The history lives
 * in the page, so a screen that was just opened starts empty and fills in.
 */
(() => {
  const RANGE_DB = 60;
  const LABELS = new Map([[31.5, '31'], [63, '63'], [125, '125'], [250, '250'], [500, '500'], [1000, '1k'], [2000, '2k'], [4000, '4k'], [8000, '8k'], [16000, '16k']]);
  // Dark → blue → cyan → yellow → white, like a thermal map.
  const STOPS = [[0, [8, 12, 24]], [0.3, [16, 58, 140]], [0.55, [30, 150, 210]], [0.75, [120, 220, 190]], [0.9, [245, 225, 100]], [1, [255, 255, 255]]];
  const PALETTE = Array.from({ length: 256 }, (_, i) => {
    const t = i / 255;
    let k = 1;
    while (k < STOPS.length - 1 && t > STOPS[k][0]) k += 1;
    const [t0, c0] = STOPS[k - 1];
    const [t1, c1] = STOPS[k];
    const u = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
    return `rgb(${c0.map((v, j) => Math.round(v + (c1[j] - v) * u)).join(',')})`;
  });

  function mount(container, { seconds = 30 } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'sg-wrap';
    const canvas = document.createElement('canvas');
    canvas.className = 'sg-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Room spectrum over the last ${seconds} seconds`);
    const foot = document.createElement('div');
    foot.className = 'sg-foot';
    foot.innerHTML = '<span class="sg-scale"></span><span class="sg-key"><span>quiet</span><i></i><span>loud</span></span>';
    foot.querySelector('i').style.background = `linear-gradient(90deg, ${PALETTE.filter((_, i) => i % 32 === 0 || i === 255).join(',')})`;
    wrap.append(canvas, foot);
    container.append(wrap);

    let state = null;
    let rows = []; // [{ t, levels }]
    let lastFrameAt = null;
    let lastCenters = '';
    let top = 90;

    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);

    function colours() {
      const cs = getComputedStyle(container);
      const v = (n, d) => cs.getPropertyValue(n).trim() || d;
      return { muted: v('--muted', '#8c94a8'), line: v('--line', '#262c3d'), bg: v('--panel-2', '#1b2030') };
    }

    function draw() {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, canvas.clientWidth);
      const h = Math.max(1, canvas.clientHeight);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const c = colours();
      const font = Math.max(11, Math.round(h / 22));
      ctx.font = `600 ${font}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      const padL = font * 2.6;
      const padB = font * 1.8;
      const padT = font * 0.6;
      const plotW = w - padL - 4;
      const plotH = h - padB - padT;
      const now = Date.now();
      const yOf = (t) => padT + ((now - t) / (seconds * 1000)) * plotH;

      ctx.fillStyle = c.bg;
      ctx.fillRect(padL, padT, plotW, plotH);

      const centers = state?.rta?.centers || [];
      const n = centers.length || rows[0]?.levels.length || 0;
      if (!rows.some((r) => r.levels.some((v) => v != null)) || !n) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = c.muted;
        const msg = !state?.enabled ? 'Room Analyzer is off'
          : !state.connected ? 'Waiting for Room Analyzer…'
          : state.calibrated === false ? 'Not calibrated yet: calibrate in the Room Analyzer, or update it to 1.1'
          : 'No signal from the mic';
        ctx.fillText(msg, padL + plotW / 2, padT + plotH / 2);
      } else {
        const slot = plotW / n;
        const bottom = top - RANGE_DB;
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, padT, plotW, plotH);
        ctx.clip();
        for (let r = rows.length - 1; r >= 0; r -= 1) {
          const row = rows[r];
          const newer = rows[r + 1];
          // Each row reaches up to the next newer one (frames come ~10 a second); gaps stay dark.
          const y1 = yOf(row.t);
          const y0 = newer && newer.t - row.t < 600 ? yOf(newer.t) : y1 - plotH / (seconds * 10);
          if (y0 > padT + plotH) continue;
          for (let i = 0; i < n; i += 1) {
            const lv = row.levels[i];
            if (lv == null) continue;
            const u = Math.max(0, Math.min(1, (lv - bottom) / RANGE_DB));
            ctx.fillStyle = PALETTE[Math.round(u * 255)];
            ctx.fillRect(padL + slot * i, Math.floor(y0), Math.ceil(slot), Math.ceil(y1 - y0) + 1);
          }
        }
        ctx.restore();
      }

      // Time labels down the left, and band labels along the bottom.
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = c.muted;
      const step = seconds > 20 ? 10 : 5;
      for (let s = 0; s <= seconds; s += step) {
        const yy = padT + (s / seconds) * plotH;
        ctx.fillText(s === 0 ? 'now' : `${s}s`, padL - font * 0.4, Math.min(padT + plotH - font * 0.5, Math.max(padT + font * 0.5, yy)));
      }
      if (n) {
        const slot = plotW / n;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        centers.forEach((f, i) => {
          const label = LABELS.get(f);
          if (label) ctx.fillText(label, padL + slot * i + slot / 2, h - font * 0.4);
        });
      }
    }

    function update(next) {
      state = next;
      const rta = next?.connected ? next.rta : null;
      const key = `${rta?.unit || ''}|${rta?.centers?.join(',') || ''}`;
      if (rta && key !== lastCenters) { rows = []; lastCenters = key; }
      const now = Date.now();
      // Only new frames become rows (the server also re-sends the same state every 2 s).
      if (rta?.levels && next.lastFrameAt !== lastFrameAt) {
        lastFrameAt = next.lastFrameAt;
        rows.push({ t: now, levels: rta.levels.slice() });
      }
      while (rows.length && rows[0].t < now - seconds * 1000 - 1000) rows.shift();
      // Scale: the top follows the loudest band in view, in 10 dB steps.
      const dbfs = rta?.unit === 'dBFS';
      let loud = dbfs ? -60 : 70;
      for (const r of rows) for (const v of r.levels) if (v != null && v > loud) loud = v;
      top = dbfs ? Math.min(0, Math.max(-30, Math.ceil((loud + 4) / 10) * 10)) : Math.max(80, Math.ceil((loud + 4) / 10) * 10);
      foot.querySelector('.sg-scale').textContent = !rows.length ? ''
        : dbfs ? `${top - RANGE_DB} to ${top} dBFS, not calibrated, last ${seconds} s`
        : `${top - RANGE_DB}–${top} dB, ${rta?.weighting || 'Z'}-weighted, last ${seconds} s`;
      draw();
    }

    return { update, redraw: draw, destroy() { ro.disconnect(); wrap.remove(); } };
  }

  window.Spectrogram = { mount };
})();
