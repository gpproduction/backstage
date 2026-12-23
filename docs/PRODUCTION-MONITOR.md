# Production Monitor

Backstage watches every production device on the network from the NAS and logs each drop. Nothing has to run on the
production Macs. The page is at **`http://192.168.1.100:8080/monitor/`**, with a **Monitor** button in the admin top bar.

## Turning it on

1. Open **Admin → Production → Production Monitor**.
2. Tick **Monitor the production network** and press **Save Production Monitor settings**.
3. Press **Test ping**. It should say "Ping works here (fping)".

The device list starts with the 39 devices from the handoff (Video, Control, Audio, Computers, Smart Plugs). Click a row
to change it, use **Add a device** for new gear, then save.

## What it checks

- Every 2 seconds, each device is pinged once, with a 1-second timeout. One `fping` process covers all devices in a round.
- Only four services ever get a TCP connection, on their own port:

  | Service | Port |
  |---|---|
  | PTZOptics camera | 80 |
  | Companion | 8000 |
  | ProPresenter | 1025 |
  | Camera Control | 8080 |

  Everything else is pinged only. That includes the Stream Deck Network Docks, the ATEM, the HyperDeck, the Videohub
  and the Kasa plugs. This rule is in the code (`server/monitor.js`, `tcpAllowed`) and covered by a test. A port typed
  for any other device is ignored, and the device list says "Ping (port ignored)".
- **Missed check:** one check fails, then the next one answers.
- **Outage:** 2 or more checks in a row fail (you can change the number). The outage starts at the **first** missed
  check.
- **Network event:** 3 or more devices start failing within 6 seconds of each other. The note says which switch they
  connect through (the part of "Where it connects" before " · "). Devices that were already down don't count.
- What each failure note means:
  - "Answers ping but its service on port N is not answering": the device is on the network but its service isn't.
  - "Service answers but ping does not": the service works but ping doesn't get an answer.
  - "Not answering on the network": neither one answers.

Events are kept for 30 days in `monitor-events.jsonl` in the NAS data folder, next to `db.json`. If Backstage restarts
during an outage, that outage is closed at its start time with "(monitor stopped before it recovered)".

## New on the network (UniFi)

Backstage can list devices that connect to the network but aren't monitored yet, from the UniFi
console's list of connected clients. It only talks to the UniFi console (HTTPS, an API key), never
to the devices it finds, so the rule about the ATEM, HyperDeck, Videohub, Stream Deck docks and
Kasa plugs still holds.

1. Either way below needs the console's **Owner or Super Admin** once:
   - **An API key** (simplest): in UniFi Network, **Settings → Integrations** (on some versions
     **Control Plane → Integrations**), create an API key. It's shown once, so copy it straight
     away. The page doesn't appear for other roles.
   - **Or a local account**: in **Admins & Users**, create an account with **Restrict to local
     access only** and a view-only role for UniFi Network, without two-step sign-in. Backstage
     signs in with it (a UI.com account won't work). This always gives switch ports.
2. In Admin → Production Monitor → **New on the network**: tick **Find new devices with UniFi**,
   enter the console's local address (like `192.168.1.1`, not unifi.ui.com) and paste the key, or
   leave the key empty and enter the local account's username and password. Leave
   Site as `default` unless the console has more than one. Click **Save UniFi settings**.
3. The list shows wired devices that aren't monitored, with the switch and port they're on when the
   console says so, and when Backstage first saw them. **Add** puts one in Other, not critical;
   click it under Devices to rename it, choose its group or mark it critical. **Ignore** hides one
   for good (**Show the ignored again** brings them back). **Show Wi-Fi devices too** adds the rest.

**Add new wired devices by themselves** adds wired devices that first connect after you turn it on,
in Other and not critical, so they only notify phones that chose them. Wi-Fi devices are never
added by themselves, and a device you remove isn't added back. Admin lists what was added recently.

Backstage checks every 5 minutes. It also keeps addresses right: it learns each monitored device's
MAC address from UniFi, and if that device later gets a new IP address, the monitor follows it.
DHCP reservations in UniFi are still the best way to keep production gear on fixed addresses.

Backstage first tries the console's classic API, which says which switch port each device is on.
If the console doesn't accept the API key there, it uses the official Integration API, which gives
the switch but not the port; Admin says which one it's using.

## Alerts

- A **critical** device going down or coming back shows as a banner across the top of Front of House. Down is a
  square and Back a dot, each with its word. Network events (several devices dropping at once) are left off Front of
  House by default; to show them too, or to turn the banner off, use **Show on Front of House** under Alerts in
  Admin → Production Monitor. The Production Monitor page and the webhook always get every alert.
- To get alerts on a phone, paste a webhook address in the settings, for example an ntfy topic, Slack, Pushover or
  Home Assistant. Each alert is POSTed as JSON: `title`, `message`, `level`, `kind`, `device`, `at` and `text`.

## The page

- At the top: the overall status, how often it checks, when it started, and when it last updated. If the NAS stops
  answering, a banner says so and the last data stays on screen.
- Today's totals: down now, outages, missed checks and network events.
- Devices are grouped Video, Control, Audio, Computers, Smart Plugs. Within each group, devices that are down come
  first, then critical devices, then the rest by name. Each row shows:
  - the device's status;
  - its IP address and where it connects;
  - its latency;
  - its loss over the last hour and its uptime over 24 hours;
  - a 60-minute strip;
  - its last problem.
- Strip colours: green when every check answered, amber when some were missed, red when half or more were missed,
  grey when there's no data. Hover a block to see "x/y checks answered, average and maximum ms".
- **Critical only** and **Hide smart plugs** (on by default) are remembered on each computer.
- The event log can be filtered by type and by range (24 hours or 7 days). **Export log (CSV)** downloads
  `start,end,duration_seconds,kind,device,ip,location,note`.

## Moving off the standalone monitor on the Mac mini

The older standalone monitor (LaunchAgent `org.growpoint.productionmonitor`, port 8090 on the Southbooth Mac mini at
192.168.1.39) should not run at the same time as this one. Otherwise every device gets pinged twice and you get every
alert twice.

1. Turn Backstage's monitor on and save.
2. Under **Bring in the old monitor's history**, leave `http://192.168.1.39:8090` and press **Copy its history**.
   Backstage fetches the last 30 days over the network. You can press it again safely: events already copied are
   skipped.
3. Once Backstage's monitor looks right, remove the standalone one. This is the only step on the Mac, and it is
   optional if the standalone monitor was never installed there:

   ```bash
   bash ~/ProductionMonitor/uninstall.sh
   ```

## The container

The Docker image includes `fping`. Ping needs raw sockets. Backstage's container runs as root with Docker's default
`NET_RAW` capability, on the host network, so the Synology compose file needs no changes. If ping ever stops working
(for example, a compose file drops capabilities), **Test ping** says so. The four TCP-checked services keep being
monitored, and every other device shows "not monitored" instead of looking healthy.

## Trying it without the network

With `DEMO=1` and the monitor turned off, the page replays an hour of sample data (marked "Sample data") with missed
checks, a dock outage and a network event. Nothing from demo mode is written to disk.
