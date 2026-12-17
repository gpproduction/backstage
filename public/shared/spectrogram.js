/* Scrolling spectrogram (waterfall) for the Room Analyzer — a reusable component.
 *
 *   const sg = Spectrogram.mount(containerEl, { seconds: 30 });
 *   sg.update(analyzerState);   // same state as RTA.update: { connected, enabled, rta: { centers, levels }, lastFrameAt }
 *
 * Newest at the top, scrolling down. Each band sits under the Spectrum's bar for it, and the colour
 * blends smoothly between bands and between frames. Every frame from the analyzer is drawn (the
 * server sends all of them, see `frames` in server/analyzer.js); a frame holds until the next one,
 * so only a real dropout of over 1.5 s shows as a dark band. Brighter = louder, on a 60 dB scale
 * whose top follows the loudest band seen. The history lives in the page, so a screen that was just
 * opened starts empty and fills in.
 */
(() => {
  const RANGE_DB = 60;
  const SLOT_MS = 50; // the picture's time step: finer than the ~100 ms between frames
  const HOLD_MS = 1500; // a frame fills the time until the next; longer than this is a dropout
  const SUB = 8; // columns drawn per band, blended between neighbouring bands
  const LABELS = new Map([[31.5, '31'], [63, '63'], [125, '125'], [250, '250'], [500, '500'], [1000, '1k'], [2000, '2k'], [4000, '4k'], [8000, '8k'], [16000, '16k']]);
  // Dark → blue → cyan → yellow → white, like a thermal map.
  const STOPS = [[0, [8, 12, 24]], [0.3, [16, 58, 140]], [0.55, [30, 150, 210]], [0.75, [120, 220, 190]], [0.9, [245, 225, 100]], [1, [255, 255, 255]]];
  const RGB = Array.from({ length: 256 }, (_, i) => {
    const t = i / 255;
    let k = 1;
    while (k < STOPS.length - 1 && t > STOPS[k][0]) k += 1;
    const [t0, c0] = STOPS[k - 1];
    const [t1, c1] = STOPS[k];
    const u = Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));
    return c0.map((v, j) => Math.round(v + (c1[j] - v) * u));
  });
  const PALETTE = RGB.map((c) => `rgb(${c.join(',')})`);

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
    let lastFrameAt = null; // server time of the newest frame taken
    const img = document.createElement('canvas'); // the picture at band × slot resolution, then scaled up smoothly
    let built = null; // { grid, bottom, n } the picture was built for; null = rebuild on the next draw
    let raf = 0;
    let lastCenters = '';
    let top = 90;

    const ro = new ResizeObserver(() => { built = null; draw(); });
    ro.observe(canvas);

    function colours() {
      const cs = getComputedStyle(container);
      const v = (n, d) => cs.getPropertyValue(n).trim() || d;
      return { muted: v('--muted', '#8c94a8'), line: v('--line', '#262c3d'), bg: v('--panel-2', '#1b2030') };
    }

    /** Paint the picture: one pixel per (sub-band, time slot). Returns the time its top slot ends at. */
    function buildPicture(cols, slots, n, bottom, now) {
      img.width = cols;
      img.height = slots;
      const ictx = img.getContext('2d');
      const data = ictx.createImageData(cols, slots);
      const px = data.data;
      const grid = Math.ceil(now / SLOT_MS) * SLOT_MS; // the newest slot ends here
      let r = rows.length - 1;
      for (let k = 0; k < slots; k += 1) {
        const tc = grid - (k + 0.5) * SLOT_MS; // this slot's middle
        while (r >= 0 && rows[r].t > tc) r -= 1; // the frame on screen at that moment
        const row = r >= 0 && tc - rows[r].t <= HOLD_MS ? rows[r] : null;
        if (!row) continue; // dropout or before the history starts: left clear (background shows)
        const base = k * cols * 4;
        for (let x = 0; x < cols; x += 1) {
          // Band position of this column's centre; blend the two nearest bands' levels in dB.
          const f = (x + 0.5) / SUB - 0.5;
          const i0 = Math.max(0, Math.min(n - 1, Math.floor(f)));
          const i1 = Math.min(n - 1, i0 + 1);
          const a = row.levels[i0] ?? bottom;
          const b = row.levels[i1] ?? bottom;
          const w = Math.max(0, Math.min(1, f - i0));
          const lv = a + (b - a) * (w * w * (3 - 2 * w)); // smoothstep: no ridges at band centres
          const c = RGB[Math.round(Math.max(0, Math.min(1, (lv - bottom) / RANGE_DB)) * 255)];
          const o = base + x * 4;
          px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
        }
      }
      ictx.putImageData(data, 0, 0);
      return grid;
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
        const bottom = top - RANGE_DB;
        // Build the picture one pixel per (sub-band, time slot), on a grid fixed to the clock so it
        // scrolls smoothly: the grid moves by a fraction of a slot between draws.
        const cols = n * SUB;
        const slots = Math.ceil((seconds * 1000 + HOLD_MS) / SLOT_MS) + 2; // spare at the bottom while it slides
        if (!built || built.bottom !== bottom || built.n !== n || img.width !== cols || img.height !== slots) {
          built = { grid: buildPicture(cols, slots, n, bottom, now), bottom, n };
        }
        const grid = built.grid;
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, padT, plotW, plotH);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // Slot k's top edge is at time grid - k*SLOT_MS, which sits (now - that) below the plot's top.
        const pxPerMs = plotH / (seconds * 1000);
        ctx.drawImage(img, 0, 0, cols, slots, padL, padT + (now - grid) * pxPerMs, plotW, slots * SLOT_MS * pxPerMs);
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
      // Every frame the analyzer sent since the last update comes in `frames` (server time `at`).
      // Rows keep the analyzer's own spacing, placed on this screen's clock by the newest one, so
      // Wi-Fi jitter doesn't squash or stretch them. The state re-sent every 2 s has no frames.
      const frames = rta && Array.isArray(next.frames) && next.frames.length ? next.frames
        : rta?.levels && next.lastFrameAt ? [{ at: next.lastFrameAt, levels: rta.levels }] : [];
      const fresh = frames.filter((f) => lastFrameAt == null || f.at > lastFrameAt);
      if (fresh.length) {
        const newest = fresh[fresh.length - 1].at;
        for (const f of fresh) {
          let t = now - (newest - f.at);
          const prev = rows[rows.length - 1];
          if (prev && t <= prev.t) t = prev.t + 1;
          rows.push({ t, levels: f.levels.slice() });
        }
        lastFrameAt = newest;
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
      built = null; // new data: repaint the picture
      draw();
      // Between updates, slide the picture down every animation frame so it scrolls smoothly.
      if (!raf && rows.length) {
        const tick = () => {
          raf = 0;
          if (!rows.length || !canvas.isConnected || !canvas.clientHeight) return; // starts again with the next update
          draw();
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      }
    }

    return { update, redraw: draw, destroy() { cancelAnimationFrame(raf); raf = 0; ro.disconnect(); wrap.remove(); } };
  }

  window.Spectrogram = { mount };
})();
