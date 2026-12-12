/* Live RTA (real-time analyzer) for the Room Analyzer — a reusable component.
 *
 *   const rta = RTA.mount(containerEl);
 *   rta.update(analyzerState);   // { connected, calibrated, rta: { centers, levels, resolution, weighting, unit },
 *                                //   targetCurve: [[freq, dB], …] | null, lowEnd, lowEndWarnDb, clip }
 *
 * Before the Room Analyzer is calibrated its bands come as dBFS (rta.unit "dBFS"): the shape is
 * drawn on a dBFS scale and labelled "not calibrated", never as dB SPL.
 *
 * Draws one bar per band on a canvas with a dB scale, peak-hold ticks that decay,
 * an optional target-curve overlay, and a "Low end" (C − A) readout underneath.
 * Colours come from the page's theme variables (--text, --muted, --line, --brand-text,
 * --warn, --bad), so it follows growpoint / pco-dark / pco-light. Used by Front of House
 * (/sound, tool "rta") and meant for the Director page too.
 */
(() => {
  const HOLD_MS = 1500; // peak ticks hold, then fall
  const FALL_DB_PER_S = 10;
  const RANGE_DB = 60;
  const LABELS = new Map([[31.5, '31'], [63, '63'], [125, '125'], [250, '250'], [500, '500'], [1000, '1k'], [2000, '2k'], [4000, '4k'], [8000, '8k'], [16000, '16k']]);

  /** Target curve value at frequency f (linear in dB over log-frequency, flat beyond the ends). */
  function curveAt(points, f) {
    if (!points?.length) return null;
    if (f <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i += 1) {
      const [f1, d1] = points[i - 1];
      const [f2, d2] = points[i];
      if (f <= f2) return d1 + (d2 - d1) * (Math.log(f / f1) / Math.log(f2 / f1));
    }
    return points.at(-1)[1];
  }

  function mount(container) {
    const wrap = document.createElement('div');
    wrap.className = 'rta-wrap';
    const canvas = document.createElement('canvas');
    canvas.className = 'rta-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Live room spectrum');
    const foot = document.createElement('div');
    foot.className = 'rta-foot';
    foot.innerHTML = '<span class="rta-low"><span class="k">Low end</span> <span class="v">—</span> <span class="u">dB (C − A)</span></span><span class="rta-meta"><span class="rta-res"></span><b class="rta-clip" hidden>Clip</b></span>';
    wrap.append(canvas, foot);
    container.append(wrap);

    let state = null;
    let peaks = []; // [{ db, at }]
    let lastCenters = '';

    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);

    function colours() {
      const cs = getComputedStyle(container);
      const v = (n, d) => cs.getPropertyValue(n).trim() || d;
      return { text: v('--text', '#eef1f7'), muted: v('--muted', '#8c94a8'), line: v('--line', '#262c3d'), bar: v('--brand-text', '#8fd0d7'), warn: v('--warn', '#f5b942'), bad: v('--bad', '#ff5a5a'), panel: v('--panel', '#141822') };
    }

    function updatePeaks(levels, now) {
      peaks = levels.map((lv, i) => {
        const p = peaks[i];
        if (lv == null) return p || null;
        if (!p || lv >= p.db) return { db: lv, at: now };
        const held = now - p.at;
        if (held <= HOLD_MS) return p;
        const fallen = p.db - ((held - HOLD_MS) / 1000) * FALL_DB_PER_S;
        return fallen > lv ? { db: fallen, at: p.at } : { db: lv, at: now };
      });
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
      const rta = state?.connected ? state.rta : null;
      const levels = rta?.levels || [];
      const centers = rta?.centers || [];
      const font = Math.max(11, Math.round(h / 22));
      ctx.font = `600 ${font}px system-ui, -apple-system, "Segoe UI", sans-serif`;

      // Scale: a 60 dB window whose top follows the loudest band (in 10 dB steps).
      const dbfs = rta?.unit === 'dBFS';
      const loud = Math.max(...levels.filter((v) => v != null), ...peaks.filter(Boolean).map((p) => p.db), dbfs ? -60 : 70);
      const top = dbfs ? Math.min(0, Math.max(-30, Math.ceil((loud + 4) / 10) * 10)) : Math.max(80, Math.ceil((loud + 4) / 10) * 10);
      const bottom = top - RANGE_DB;
      const padL = font * 2.6;
      const padB = font * 1.8;
      const padT = font * 0.6;
      const plotW = w - padL - 4;
      const plotH = h - padB - padT;
      const y = (db) => padT + plotH * (1 - (Math.min(top, Math.max(bottom, db)) - bottom) / RANGE_DB);

      // Grid + dB labels
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let db = bottom; db <= top; db += 10) {
        ctx.strokeStyle = c.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, Math.round(y(db)) + 0.5);
        ctx.lineTo(w - 4, Math.round(y(db)) + 0.5);
        ctx.stroke();
        ctx.fillStyle = c.muted;
        ctx.fillText(String(db), padL - font * 0.4, y(db));
      }

      if (!levels.some((v) => v != null)) {
        // Say why it's empty, across the middle of the chart.
        const lines = !state?.enabled ? ['Room Analyzer is off']
          : !state.connected ? ['Waiting for Room Analyzer…']
          : state.calibrated === false ? ['Not calibrated yet', 'Calibrate in the Room Analyzer app, or update it to', 'version 1.1 to see the spectrum’s shape before calibrating.']
          : ['No signal from the mic'];
        ctx.textAlign = 'center';
        ctx.fillStyle = c.panel;
        ctx.globalAlpha = 0.85;
        ctx.fillRect(padL, padT + plotH / 2 - font * (lines.length * 0.75 + 0.4), plotW, font * (lines.length * 1.5 + 0.8));
        ctx.globalAlpha = 1;
        lines.forEach((t, i) => {
          ctx.fillStyle = i ? c.muted : c.text;
          ctx.fillText(t, padL + plotW / 2, padT + plotH / 2 + (i - (lines.length - 1) / 2) * font * 1.5);
        });
        return;
      }

      const n = levels.length;
      const slot = plotW / n;
      const barW = Math.max(2, slot * 0.72);
      const x = (i) => padL + slot * i + (slot - barW) / 2;

      // Bars
      for (let i = 0; i < n; i += 1) {
        const lv = levels[i];
        if (lv == null) continue;
        const yy = y(lv);
        ctx.fillStyle = c.bar;
        ctx.globalAlpha = 0.85;
        ctx.fillRect(x(i), yy, barW, padT + plotH - yy);
      }
      ctx.globalAlpha = 1;

      // Peak-hold ticks
      ctx.fillStyle = c.text;
      for (let i = 0; i < n; i += 1) {
        const p = peaks[i];
        if (p) ctx.fillRect(x(i), Math.round(y(p.db)) - 1, barW, 2);
      }

      // Target curve, anchored to the measured average from 500 Hz to 2 kHz.
      const target = state?.targetCurve;
      if (target?.length >= 2) {
        const mid = centers.map((f, i) => [f, levels[i]]).filter(([f, lv]) => f >= 500 && f <= 2000 && lv != null);
        if (mid.length) {
          const measured = mid.reduce((a, [, lv]) => a + lv, 0) / mid.length;
          const tgt = mid.reduce((a, [f]) => a + curveAt(target, f), 0) / mid.length;
          const offset = measured - tgt;
          ctx.strokeStyle = c.warn;
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          centers.forEach((f, i) => {
            const px = x(i) + barW / 2;
            const py = y(curveAt(target, f) + offset);
            if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
          });
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Frequency labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = c.muted;
      centers.forEach((f, i) => {
        const label = LABELS.get(f);
        if (label) ctx.fillText(label, x(i) + barW / 2, h - font * 0.4);
      });
    }

    function update(next) {
      state = next;
      const rta = next?.connected ? next.rta : null;
      const key = `${rta?.unit || ''}|${rta?.centers?.join(',') || ''}`; // new bands or units: start the peaks again
      if (key !== lastCenters) { peaks = []; lastCenters = key; }
      if (rta?.levels) updatePeaks(rta.levels, Date.now());
      // Low end readout: amber above the warning, like the Level meter's colours.
      const low = foot.querySelector('.rta-low');
      const lv = next?.connected ? next.lowEnd : null;
      low.querySelector('.v').textContent = lv == null ? '—' : `${lv >= 0 ? '+' : ''}${lv.toFixed(1)}`;
      low.classList.toggle('none', lv == null);
      low.classList.toggle('warn', lv != null && lv > (next?.lowEndWarnDb ?? 8));
      const meta = foot.querySelector('.rta-meta');
      meta.querySelector('.rta-res').textContent = !rta ? '' : rta.unit === 'dBFS' ? `${rta.resolution} octave, dBFS — not calibrated` : `${rta.resolution} octave, ${rta.weighting}-weighted`;
      meta.querySelector('.rta-clip').hidden = !next?.clip; // its own red badge
      draw();
    }

    return { update, redraw: draw, destroy() { ro.disconnect(); wrap.remove(); } };
  }

  window.RTA = { mount, curveAt };
})();
