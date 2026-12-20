# Room Analyzer: build plan for Claude Code

Keep this file in the Backstage repo as `docs/ROOM-ANALYZER-PLAN.md`. To start a phase, tell Claude Code:

> Read `docs/ROOM-ANALYZER-PLAN.md` and do Phase 1. Stop when Phase 1's checklist is done and tests pass, and tell me what to try.

---

## Goal

GrowPoint's own room analyzer, replacing Open Sound Meter as the level source and adding a live RTA. It has two parts:

1. **Room Analyzer**: a small native macOS app on the FOH Mac. It reads a calibrated measurement mic through the audio interface and works out SPL and a fractional-octave spectrum.
2. **Backstage**: receives the analyzer's data and shows it on Front of House (`/sound`) and the future Director page. It stores levels and spectrum per service item in History and raises alerts.

```
Measurement mic → audio interface → Room Analyzer (FOH Mac, Swift)
                                        │  WebSocket, ~10 frames/sec
                                        ▼
                                   Backstage (Node) → /sound, Director, History, alerts
```

The production director does mic calibration with a calibrator. The software only has to make calibration easy and remember it.

## Ground rules

- Work one phase at a time. At the end of each phase, run all tests, update the docs, bump the Backstage version in `package.json`, and stop for review.
- **Open Sound Meter support must keep working.** In Backstage settings the level source becomes a choice: Open Sound Meter or Room Analyzer.
- Match the existing code style:
  - **Backstage:** Node 20 ES modules, Express 5, `ws`, no new runtime dependencies unless really needed. Pure helpers are exported and unit-tested with `node --test`. Each integration is a module with `start()`, `restart()`, `getState()` and an `events` EventEmitter, plus a `DEMO=1` mode. Follow `server/osm.js` as the model.
  - **Room Analyzer:** follow `gpproduction/camera-control`. That means SwiftUI on macOS 14+, Swift Package Manager, `build.sh` to make the `.app`, `swift test`, and setup saved as plain JSON in `~/Library/Application Support/RoomAnalyzer/config.json` with a `config.last-good.json` copy. Reuse the DesignKit colours and Figtree font. Use only Apple frameworks (AVFoundation / AVAudioEngine, Accelerate / vDSP, Network): no third-party packages.
- Write docs in the same plain, friendly style as `docs/SOUND-DESK.md`, for church volunteers.
- Never block or slow down the audio thread. Do the DSP off the real-time callback, using a lock-free ring buffer or a dedicated queue.

---

## Wire protocol (v1)

The analyzer connects to Backstage at `ws://<backstage>:8080/ws/analyzer` and sends the header `x-analyzer-key: <key>`. The key is created in Backstage under Admin → Settings → Room Analyzer, with a "copy key" button. Backstage rejects connections with a wrong key.

The existing `/ws` WebSocket server must keep working. If two `ws` servers on one HTTP server conflict, switch both to `noServer: true` with one `upgrade` handler that routes by path.

Messages are JSON text frames:

```jsonc
// every 5 s, and right after connecting
{ "type": "hello", "v": 1, "device": "FOH Mac", "app": "Room Analyzer 1.0",
  "input": "Focusrite Scarlett 2i2 — In 1", "sampleRate": 48000,
  "cal": { "offsetDb": 127.4, "at": "2026-12-14T14:02:00Z", "correctionFile": "EMM6-12345.txt" } }

// ~10 per second
{ "type": "frame", "v": 1, "t": 1765720000123,
  "spl": { "A": { "fast": 88.1, "slow": 87.6 },
           "C": { "fast": 94.0, "slow": 93.2 },
           "Z": { "fast": 95.3, "slow": 94.8 } },          // calibrated dB SPL; null = silence
  "rta": { "resolution": "1/3", "weighting": "Z",
           "centers": [25, 31.5, 40, "…", 20000],          // send centers only in the first frame after hello and whenever they change
           "levels": [62.1, 65.0, 70.2, "…", 48.9] },       // calibrated dB per band
  "peakDbfs": -6.2, "peaks": { "A": -18.4, "C": -7.1, "Z": -6.2 }, "clip": false }
```

Backstage treats a source as offline when no frame has arrived for 3 s.

---

## Phase 1: Backstage receives and shows the analyzer (with a fake sender)

Build the Backstage side first so the UI can be developed before the Swift app exists.

- [x] `server/analyzer.js`, modelled on `server/osm.js`:
  - Validate frames (numbers in range, array lengths match) and drop bad frames without crashing.
  - Keep the latest frame plus one sample per second for Leq and max.
  - Expose `getState()` and emit `change`, throttled to about 10 Hz for the WebSocket broadcast.
  - Add a `DEMO=1` mode that produces a believable worship-service spectrum and level wander.
- [x] Move `leq()` and `maxOver()` from `osm.js` into a shared `server/levels.js`, used by both sources. Keep the existing OSM tests passing.
- [x] Settings in `server/store.js`:
  - `analyzer: { enabled, key, warn: 95, alarm: 100, lowEndWarnDb: 8, resolution: '1/3', targetCurve: null }`
  - `settings.levelSource: 'osm' | 'analyzer'`
  - Add migration defaults for existing data files.
- [x] Admin → Settings → **Room Analyzer**:
  - enable checkbox
  - generate/copy key
  - level source picker
  - thresholds
  - a status line ("Receiving from FOH Mac — Focusrite… — calibrated 3 days ago", or "Waiting for Room Analyzer…")
- [x] The existing **Level meter** on `/sound` reads from whichever source is selected, with no visual change.
- [x] A new `/sound` tool, **`rta`** (`?tools=level,rta,spotify,order`):
  - a canvas bar chart, one bar per band, with a dB scale
  - peak-hold ticks that decay
  - an optional target-curve overlay
  - a **C − A** readout labelled "Low end". It turns amber above `lowEndWarnDb`.
  - It must look right in all three themes (`growpoint`, `pco-dark`, `pco-light`).
  - Build it as a reusable component so the Director page can use it later.
- [x] `Tools/fake-analyzer.js`: a Node script that connects with a key and sends synthetic frames (pink-ish spectrum, slow level drift, an occasional clip). Similar in spirit to Camera Control's `Tools/fake_atem.py`.
- [x] Tests:
  - frame validation
  - key check
  - Leq/max shared helpers
  - level-source switching
  - the WebSocket upgrade routing (both `/ws` and `/ws/analyzer` work)
- [x] Docs: a new "Room Analyzer" section in `docs/SOUND-DESK.md`, and update the README feature list.

## Phase 2: the Room Analyzer Mac app

Create a new repo, `gpproduction/room-analyzer`, in the same layout as camera-control.

**Audio input**

- [ ] AVAudioEngine input tap.
- [ ] Pick the input device and channel. Request 48 kHz and show the actual rate.
- [ ] Add `NSMicrophoneUsageDescription` to the bundle's Info.plist in `build.sh`.
- [ ] If the input device disappears or changes, show it loudly. A calibration is only valid for the same device, channel and gain.

**SPL engine**

- [ ] A- and C-weighting as IIR filters at the actual sample rate (bilinear transform of the IEC 61672-1 analog poles), plus Z (unweighted).
- [ ] Exponential time weighting on the squared signal: Fast τ = 0.125 s, Slow τ = 1 s.
- [ ] Output `dB SPL = dBFS + calOffset`.

**RTA engine**

- [ ] vDSP FFT, size 16384 by default (setting: 8192 / 16384 / 32768), Hann window, 50% overlap.
- [ ] Power-average with an exponential average of about 1 s (setting: Fast / Medium / Slow).
- [ ] Group into fractional-octave bands by summing bin power between the IEC 61260 band edges (base-10 nominal centres):
  - 1/3-octave: 25 Hz–20 kHz
  - 1/6-octave: optional
  - Mark or skip low bands that contain fewer than 2 bins.
- [ ] Apply calibration to the band levels.

**Mic correction file**

- [ ] Import the common two-column `freq dB` text format. Ignore lines starting with `"`, `*` or other non-numeric headers.
- [ ] Interpolate on a log-frequency axis and subtract per bin before banding.

**Calibrate**

- [ ] Steps: "Put the calibrator on the mic → choose 94 or 114 dB → Calibrate".
- [ ] Measure the Z-weighted Slow level over 3 s. Check that the energy is around 1 kHz (warn if not), then set `offsetDb = target − measured dBFS`.
- [ ] Save the offset with the date, device, channel and correction file. Show "Last calibrated …" everywhere it matters.

**Clip and headroom**

- [ ] Track the sample peak in dBFS. Flag a clip at ≥ −0.5 dBFS.

**Sender**

- [ ] Connect to the Backstage address and key from settings using the Network framework's WebSocket. Reconnect automatically with backoff.
- [ ] Send `hello` and `frame` exactly as in the protocol above.
- [ ] Settings hold the Backstage address (optional: Bonjour discovery later).

**UI**

- [ ] A `MenuBarExtra` showing the current dB(A) and a coloured dot for the connection.
- [ ] A window with a big SPL readout, live RTA bars, input meter, calibration panel and connection status.
- [ ] Launch at login (SMAppService).

**Tests (`swift test`)**

- [ ] Run sine sweeps through the A and C filters and check them against the IEC 61672 table within class 1 tolerance (e.g. A: 100 Hz −19.1, 1 kHz 0.0, 10 kHz −2.5; C: 31.5 Hz −3.0, 1 kHz 0.0).
- [ ] Band-edge maths.
- [ ] Banding of a known white/pink noise spectrum.
- [ ] Calibration offset maths.
- [ ] Correction-file parsing, including malformed lines.
- [ ] Frame JSON encoding matches the protocol.

**README**

- [ ] Recommended mic chain.
- [ ] How to calibrate.
- [ ] How to connect to Backstage.
- [ ] Safeguards.

## Phase 3: per-item history and alerts in Backstage

Done first (v0.23.0): **per service**. `server/servicelevels.js` adds up the Level meter's reading once a second from a service's start to its end (longer if ProPresenter is still on one of its items), never in test mode, and saves `db.live[planId][planTimeId].sound` every minute and on shutdown. History shows Leq, peak and minutes over amber / red for each service, trends average them, and the CSV has the columns. The per-item work below builds on it.

**Per-item accumulation**

- [ ] While `server/live.js` has a matched live item inside a real service window (the same rule as live item timing: never rehearsals), accumulate per item:
  - energy-averaged band levels
  - Leq(A) and Leq(C)
  - max(A) Slow
- [ ] Production test mode is stored separately, the same way live timing does it.
- [ ] Save the results into the History snapshot so they survive plan edits.

**History UI**

- [ ] For each service item: Leq, max, low end (C − A) and a small spectrum chart.
- [ ] Compare a recurring item (e.g. "Worship set", "Message") with recent weeks, reusing the trends logic in `server/history.js`.
- [ ] Add the new columns to the CSV export.

**Alerts**

All alerts go in a shared alert list that the Director page will show. On `/sound` they appear as a banner.

- [ ] SPL above `alarm` for more than 10 s
- [ ] C − A above `lowEndWarnDb` for more than 30 s
- [ ] analyzer offline during a service window
- [ ] clipping
- [ ] calibration older than 30 days

**Tests**

- [ ] accumulation maths
- [ ] the service-window gating
- [ ] alert debounce
- [ ] CSV columns

## Phase 4 (later): dual-channel transfer function

Don't build this until Phases 1–3 are in use. It's here so earlier phases don't paint us into a corner.

- [ ] Use a second input channel as the reference (console matrix or L/R feed) against the mic.
- [ ] Delay finder by cross-correlation (FFT-based), with a manual delay trim.
- [ ] Transfer function magnitude and phase, with coherence. Apply coherence blanking and fractional-octave smoothing.
- [ ] Captured traces that can be saved and compared on screen.
- [ ] Extend the protocol with a `tf` message (v2). Backstage shows it on an engineer-only page.
