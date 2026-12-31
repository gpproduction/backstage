# Front of House (sound desk page)

`http://192.168.1.100:8080/sound/` shows three things side by side:

| | |
|---|---|
| **Level** | Live SPL from Open Sound Meter or the Room Analyzer: the big number (dB(A), Slow by default; choose A, C or Z and Slow or Fast in Admin → Sound meters and mixer), a bar meter with amber and red marks, **Leq 15 min**, **Leq 1 min**, **Max 1 min** and **Peak** with a **Reset** button. |
| **Spotify** | What's playing on the church account, with ⏮ ⏯ ⏭, a volume slider, a playlist picker and a "play on" device picker. |
| **Order of service** | The same live view as the dashboard: leaders, keys, and live item timing. |

## Installing it as a Mac app

Front of House can sit in the Dock and open in its own window, with no address bar or tabs. It's still the same page
from the NAS, so it updates itself the same way and nothing extra is installed.

- **Safari** (macOS Sonoma 14 or later): open `http://192.168.1.100:8080/foh`, then choose **File → Add to Dock…**,
  and click **Add**.
- **Chrome:** open the same address, open the **⋮ menu**, choose **Cast, save, and share**, then
  **Install page as app…**.

The app keeps its own sign-in, separate from the browser's. To use the Spotify controls in it, type the admin password
in the Spotify box on the page and click **Sign in**. It stays signed in for 30 days.

## Choosing the tools

Go to **Admin → Front of House** and tick what you want:
- **Now**: the live item with its time counting up against the plan (the same timing as Backstage), a bar for how far through it is, and its section's time. Before the service starts it says what's next and when ("Sound Check starts Wednesday at 4:00 PM.").
- **Next**: the item after the live one, who leads it and how long it is. Now and Next have separate tick boxes, so you can show either, both or neither.
- **Level meter**: the live level, with a chip saying whether it's receiving (hover it for which computer), a graph of the last 10 minutes underneath (it turns amber or red when the level reached the amber or red mark, and survives a reload), and the readings you choose, with the readings you choose under **Level readings** on the same settings page. Tick each one to show it and use the arrows to set the order Front of House shows them in:
  - **Leq, main window** (the meter's Leq minutes, 15 unless changed), **Leq 1 min** and **Max 1 min**
  - **Max A Slow**: the loudest A-weighted Slow reading since someone last clicked **Reset**. It's always A Slow, whatever the meter is set to show. Both the Room Analyzer and Open Sound Meter send an A Slow level, so it's taken straight from them, not worked out.
  - **Peak**: the waveform's highest point since Reset, on the meter's weighting, like Open Sound Meter's "Peak SPL A" (Room Analyzer only)
  - **Leq 5, 10, 15 and 30 min**, hidden at first

  **Reset** (under the readings) starts Max A Slow and Peak again from that moment; anyone at the desk can press it, no sign-in needed. Hover over a number to see when it happened. Reset before each service. Leq 1 min, Max 1 min and the Leq windows are rolling, so Reset doesn't change them.
- **dB(A), dB(C) or dB(Z)?** All three are sound pressure level (SPL); the letter says how much the very low and very high frequencies count. **A** follows how loud it sounds to the ear at moderate levels and is what most venue and hearing-safety limits use, so it's the default. **C** counts the low end almost fully (the Spectrum's "Low end" is C − A). **Z** is flat, unweighted SPL. **Peak** follows the same choice and runs well above the meter: that's normal for music. It needs Room Analyzer 1.2; an older app only sends the unweighted peak, which is labelled **Peak Z** and jumps on every low-end thump. Recalibrating starts Leq, Max and Peak again. Open Sound Meter doesn't send a peak, so it shows "—" with OSM as the source.
- **Spectrum (RTA)**: the live room spectrum from the Room Analyzer
- **Spectrogram**: the last 30 seconds of the room spectrum, scrolling down from the top. Brighter means louder. It's good for spotting a note that keeps ringing (a bright stripe that stays) or a boomy low end. It draws every frame the Room Analyzer sends (about 10 a second), blending smoothly between bands and between frames, so a dark band across it means the analyzer really stopped sending for over a second and a half. It starts empty when the page opens and fills in as the Room Analyzer sends levels.
- **Spotify**: the card takes its colour from the album cover. The song, artist and playlist sit beside the play controls; volume and the device it plays on are underneath, then the playlist menu, styled like the device picker: choosing a playlist plays it. Only the playlists chosen in Admin → Spotify are listed. Backstage checks what's playing every 10 seconds while a song plays (and just after it ends), every 20 seconds while paused and every minute when nothing is open; the bar moves on its own in between. If Spotify says Backstage is asking too often, the card says so and when it tries again, and Backstage waits that long.
- **ProPresenter timers**
- **Recording & stream** (HyperDeck and OBS)
- **Order of service**
- **Mic & IEM assignments**

Three columns: the level, Spotify, spectrum and spectrogram on the left, the order of service in the middle, and Now, Next, chat, timers, recording, announcements and the mic list on the right. HyperDeck, stream and OBS record show along the bottom, as on Backstage.

### Arranging the cards

Click **Arrange cards** near the bottom of the sidebar (the four-squares button). Every card gets a dashed outline:
- **Drag** a card to move it, within a column or to another one (an empty column still takes a card while arranging).
- **Hide** takes a card off Front of House; **Add** in the bar along the top puts a hidden one back.
- **Reset layout** puts every card back in its usual place.
- **Done** (or Esc) goes back to normal.

Changes save as you go and apply to every Front of House, like the tick boxes in Admin. Arranging needs the admin password; if this computer isn't signed in, the bar asks for it. A computer opened with a `?tools=` link can still move its cards but not hide or add them.

### The sidebar

**Admin → Front of House → Sidebar** chooses the screens down the left: Backstage TV, Production chat, the Production Monitor, the phone app and Admin. Under it you can add your own links, like Companion or a mixer's web page: a name and a full web address (starting with http:// or https://). Each shows as its first letter in a rounded square, and hovering shows the name. Everything in the sidebar opens in its own window. The sidebar is hidden on screens narrower than 1000 px. A column with nothing chosen is left out. On screens narrower than 1500 px the order of service moves to the right and the other two share the left.

To give one computer a different set, use a link such as `/sound/?tools=level,rta,spectrogram,order`. The names are `now`, `next`, `level`, `rta`, `spectrogram`, `spotify`, `timers`, `recording`, `announcements`, `order` and `roster`.

The header can show the same countdown to the next service time as Backstage (Admin → Front of House → *Show countdown to the next service time*). One computer can override it with `?countdown=0` or `?countdown=1`.

The red **Service starts in** bar from Backstage shows across Front of House too, for the same last minutes before each service time, with the same heading and message (Admin → Backstage TV → *Service starting alarm*; untick *Also on Front of House* to keep it off this screen). Add `?alarm=preview` to the link to see it any time.

---

## Open Sound Meter (v1.4.x)

1. In **Open Sound Meter**, open the **Remote** panel from the sidebar and tick **Server**.
2. In Backstage, go to **Admin → Sound meters and mixer**:
   - Tick **Listen for Open Sound Meter**.
   - Optionally set the **measurement** name to show, e.g. `Measurement 1`. If you leave it blank, Backstage uses the first one it finds.
   - Choose the weighting and speed: **A / Slow** for overall level, **C** if you care about low end.
   - Set **Amber at** and **Red at** (default 95 and 100 dB).
   - Click **Save**. Within a few seconds, the status line says *Receiving "…" from …*.

**How it works:** Open Sound Meter announces itself and sends its levels over the local network on **UDP port 49007**, multicast group `239.255.42.42`. Backstage listens for these, so it needs no IP address. The number matches Open Sound Meter's own SPL readout (dBFS + 140, plus any offset you set). Leq is calculated by Backstage from one reading per second.

**Requirements:**
- The Mac running Open Sound Meter and the NAS must be on the **same network/VLAN**. Multicast doesn't cross routers.
- On the NAS, Backstage must use **host networking**. That's the `network_mode: host` line in `deploy/synology/docker-compose.yml`.
- If **"Waiting for Open Sound Meter…"** never changes:
  - Check that **Server** is ticked in Open Sound Meter.
  - Check the DSM firewall (allow UDP 49007).
  - Check whether your UniFi network blocks multicast between devices. Look at *IGMP snooping* and *Multicast Enhancement* in the UniFi network settings for that VLAN.

---

## Sound levels in History

Backstage keeps the sound level of every service, from whichever source feeds the Level meter (Open Sound Meter or the Room Analyzer). It counts from the Planning Center service time's start to its end, and keeps going if the service runs long while ProPresenter is still on one of its items. Walk-in, walk-out, rehearsals and production tests aren't counted.

In **Admin → History**, each service shows its **Leq** next to its time. Open a week to see one service time at a time (switch with the times at the top): a **Sound** tile with its Leq, peak and minutes over amber and red (at the Level meter's marks), and a **Peak** and **Avg dB** for every item. **Trends** shows the average over recent weeks, and **Export (CSV)** includes the same numbers on each service's TOTAL row.

### Per item and per section

Each item's level is recorded too, while that item is live in ProPresenter. When you open a week, each service time gets two columns: **Time** and **Avg dB**. Avg dB is the average level (Leq) while that item was on screen.

Headings in the Planning Center plan (Worship, Message and so on) show as shaded rows. A heading's row gives the total time of the items under it, up to the next heading, and their average level. That average is weighted by how long each item ran, so a 6-minute song counts for more than a 1-minute prayer. It's an energy average, the way a sound meter works, so loud items pull it up more than a simple average of the numbers would. Hover over a number to see the peak and how long was measured.

An item needs at least 10 seconds of levels to get an average. Items recorded before this was added show times only. **Export (CSV)** has each item's Leq and peak, plus a `SECTION:` row for each heading.

Nothing to set up: if the Level meter is receiving during a service, it's recorded. Services shorter than a minute of levels aren't shown.

## Room Analyzer

The Room Analyzer is GrowPoint's own sound level meter and spectrum. A small app runs on the FOH Mac with a calibrated measurement mic plugged into the audio interface. It sends Backstage the level about 10 times a second, so you get:

- the **Level meter** (if you choose it as the level source), and
- the **Spectrum** tool: one bar per ⅓ octave from 25 Hz to 20 kHz.

Open Sound Meter keeps working. You choose which one feeds the Level meter.

### Setting it up

1. In Backstage, go to **Admin → Sound meters and mixer**.
2. On the FOH Mac, click **Download Room Analyzer for Mac** (or type `<backstage address>/download/room-analyzer`, for example `192.168.1.100:8080/download/room-analyzer`). Unzip it and drag **Room Analyzer** into **Applications**.
   - The first time you open it, macOS may say it can't check the app. Open **System Settings → Privacy & Security**, scroll down, click **Open Anyway** and confirm.
   - When it asks to use the microphone, click **Allow**.
   - The button always gets the newest version. To update, download it again and replace the old one. macOS asks about the microphone once more after an update.
3. Back in Backstage, tick **Accept the Room Analyzer** and click **Save**. Backstage makes a key.
4. Click **Copy key**.
5. In the Room Analyzer app on the FOH Mac, open **Settings** (⌘,), enter the Backstage address (for example `192.168.1.100:8080`) and paste the key.
6. Back in Backstage, the status line changes to *Receiving from FOH Mac — … — calibrated 3 days ago* within a few seconds.
7. To use it for the big level number too, set **Level meter source** to **Room Analyzer** and save.
8. Add **Spectrum (RTA)** under **Admin → Front of House**, or add `rta` to a link, for example `/sound/?tools=level,rta,order`.

**New key** makes a fresh key and disconnects the app until you paste the new one in. Use it if the key ever ends up somewhere it shouldn't be.

### Reading the Spectrum

- **Bars**: how loud each band is right now, in dB SPL.
- **White ticks above the bars**: the recent peak in each band. They hold for a moment, then fall.
- **Dashed line** (optional): your target curve. Enter it in settings as "frequency dB" pairs, one per line, for example `63 6`, `1000 0`, `10000 -4`. It's drawn lined up with the measured level between 500 Hz and 2 kHz, so it shows the shape, not an absolute level.
- **Low end**: C-weighted level minus A-weighted level. A bigger number means more low-frequency energy (kick, bass, subs). It turns **amber** above the **Low end warning** in settings (8 dB by default).
- **CLIP** next to the resolution means the measurement input is overloaded. Turn down the mic preamp on the interface. Then **recalibrate**, because changing the gain changes the calibration.

### Calibration

**Not calibrated** on the Level meter means the app is running and hearing the mic, but hasn't been calibrated, so it can't give a dB number yet. Until then the Spectrum and Spectrogram still show the sound's shape in dBFS (labelled "not calibrated"; this needs Room Analyzer 1.1 or later), which is enough to check the mic is working.

Calibration happens in the Room Analyzer app, with a sound level calibrator on the mic. Backstage only shows when it was last done. A calibration only holds for the same mic, interface input and gain. If any of those change, calibrate again.

### Trying it without the app

Backstage comes with a stand-in sender that behaves like the app:

```bash
node Tools/fake-analyzer.js --url ws://localhost:8080/ws/analyzer --key YOUR-KEY
```

It sends a believable worship spectrum with a slow level drift and the occasional clip. `npm run demo` also shows a built-in demo spectrum without any key.

### Troubleshooting

- **"Waiting for Room Analyzer…"**: the app isn't running, or it has the wrong Backstage address. The Mac and the NAS must be on the same network.
- **The app says the key was refused**: copy the key again from Backstage. Did someone press **New key**?
- **"Dropping bad frames"**: the app and Backstage disagree about the message format. Update both.
- **Spectrum frozen, then blank**: Backstage shows the analyzer as offline 3 seconds after the last reading.

---

## Spotify

**Playback control needs Spotify Premium.** Spotify blocks remote control on free accounts. Without Premium, now-playing still shows, but the buttons won't work.

One-time setup, about 5 minutes, in **Admin → Spotify**:
1. Go to <https://developer.spotify.com/dashboard>, sign in with the church's Spotify account, and click **Create app**:
   - **Name:** anything, e.g. "Backstage".
   - **APIs:** tick **Web API**.
   - **Redirect URI:** `http://127.0.0.1:8888/callback`, typed exactly.
   - Save.
2. Copy the app's **Client ID** into Backstage and click **Connect Spotify**. Sign in and click **Agree**.
3. Your browser lands on a page that **won't load**. That's expected. Spotify only allows `http` return addresses on 127.0.0.1, and nothing runs there. Copy the **whole address** from the address bar, paste it into Backstage, and click **Finish**.

Backstage keeps itself signed in from then on.

**Using the controls:**
- To use ⏮ ⏯ ⏭, volume, playlists and devices, sign in with the admin password in the Spotify box on Front of House. It's the same sign-in as Admin and lasts 30 days on that browser or app. Anyone else can watch the page, but only signed-in users can control playback.
- Spotify controls whichever device is **active**: the Spotify app on the sound desk Mac, a speaker, and so on. If it says "No Spotify device is active", open Spotify on the sound desk Mac, or pick a device in **Play on…**.
- To start the pre-service music, choose your **Pre-Service** playlist in the playlist menu under the volume. It starts playing straight away on the device shown beside the volume. The menu shows the playlist that's playing.
- **Which playlists show:** in **Admin → Spotify → Playlists on Front of House**, choose **All my playlists** or **Only the playlists I tick**, tick the ones you want (there's a search box) and click **Save playlists**. Front of House can then only start those; the server refuses any other. Spotify doesn't share playlist folders with other apps, so you tick the playlists themselves rather than a folder.
