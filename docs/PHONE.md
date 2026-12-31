# Phone app

The production director's view of the service on an iPhone, for when you're not running sound or
a camera. It's a web page Backstage serves at `/phone`, in the same navy look as Front of House,
Backstage TV and Admin (Apple's system font, sentence-case labels). It follows the phone's Light or Dark Mode.

## Putting it on the phone

1. On the church Wi-Fi, open `http://192.168.1.100:8080/phone` in Safari.
2. Tap **Share → Add to Home Screen**. It opens full screen like an app, with the Backstage icon.

It follows the phone's Light or Dark Mode. It only reads from Backstage: nothing on the phone talks
to the production gear.

## Tabs

The tab bar floats at the bottom and always has the same four tabs, so they never move around.

| Tab | What it shows |
|---|---|
| **Service** | The cards chosen in Admin, top to bottom (below) |
| **Team** | The same people as Backstage TV, by team: photo or initials, positions, their mic, IEM and anything else assigned, **Arrived** with the time they badged in (UniFi Access), and **Unconfirmed**. A mic and IEM that aren't a pair are yellow, with a note at the top. |
| **Chat** | Production chat, sent as **Director**. Sending needs the admin password once; it lasts 30 days. A red count on the tab shows new messages for Director; opening the Chat tab clears it. **✓ Got it** beside a message tells the sender you've seen it. **Clear messages** (top right) takes the messages off every screen, Front of House and Camera Control included; History still keeps them. |
| **Monitor** | The Production Monitor's devices by group, with how long a device has been down and when it was last seen. A red count on the tab shows how many critical devices are down; a small orange dot means only other devices are down. Updates every 3 seconds while open. |

### Service cards

| Card | Shows |
|---|---|
| Problems | Every device the Production Monitor says is down, across the top |
| Current item | The live item with its leader and key. During a service (or a production test) it counts how long you've been on it against its planned length, amber when over, the same as Backstage, and the total for its section. Outside a service it shows the item ProPresenter is on, or when the next service starts. |
| Next item | What comes next, who leads it and its planned length |
| Sound level | Leq and the live reading from the Level meter, green, amber or red at the Level meter's marks |
| Service so far | Time recorded in the service against the plan |
| Stream | OBS stream: live, reconnecting or off, with its time |
| HyperDeck | HyperDeck recording status and timecode |
| OBS record | OBS recording: recording, paused or off, with its time |
| Order of service | The whole order, with each item's actual time once it has run (off to start with) |
| Service times | When this service ends and when the next one starts |

Sound level, Service so far, Stream, HyperDeck and OBS record sit two across when they're next to
each other; an odd one out takes the full width.

### History

**History** (top right of the Service tab) shows what Admin, History shows, sized for the phone.
It opens on this service once it has been recorded (or while it's being recorded), otherwise the
latest one; the list at the top picks an earlier service, and the buttons under it pick the
service time. It's laid out like Admin's recap: tiles for the service's length against the plan,
the item that ran longest, the one that finished earliest, and the sound (Leq, peak, minutes over
amber and red). Then each item, under its heading, with its part (Pre, During, Post), how long it
was live in ProPresenter, a bar of planned against actual (blue for planned time used, red past
plan, green left over), the difference, and its peak and average level (amber or red at the limits).
Under that, **Trends over the last 4 weeks**: the average service against its plan, then
each recurring item (not songs), longest over plan first, with a bar and the difference for
each week and its average. It needs the admin password, the same sign-in as chat.

## Settings

Tap the gear next to the clock to change these on the phone itself. Each change saves as soon as
you make it: switch a card on or off, or drag it by the handle on its left to a new place (a
finger or a mouse both work; with a keyboard, the up and down arrow keys move it). It needs the
admin password once, the same sign-in as chat. The same settings are in **Admin → Phone app**:

- **Chat as**: the phone's chat station, Director unless you change it. It's always one of the chat
  stations, so your team can write `@Director` to reach only you.
- **Service tab**: tick the cards to show and use ↑ ↓ to order them.
- **Monitor tab**: show every device, or only ones with problems.

Settings reach open phones straight away.

## Notifications

The phone can show notifications, and each phone chooses its own in Settings (the gear by the
clock):

- **Chat messages**: to the phone's station (Director) or to everyone. Not the ones you send.
- **A device goes down** and **A device comes back**: from the Production Monitor. "Back" replaces
  the "down" notification for that device.
- **Network problems**: several devices dropping at the same time.
- **Which devices**: the ones marked critical in Admin → Production Monitor (the default), or
  **Devices I choose**: a searchable list of every monitored device, grouped like the Monitor tab,
  with a switch for each. Choosing starts from the critical ones.

They come through Apple's push service, so they arrive even when Tailscale is off on the phone;
tapping one opens the app on Chat or Monitor, which needs Tailscale on.

An iPhone (iOS 16.4 or later) only allows them for the Home Screen app opened from a secure
(https) address. Tailscale gives the NAS one, once:

1. **Tailscale admin console** (login.tailscale.com) → **DNS**: make sure **MagicDNS** is on, then
   **Enable HTTPS**. Note the network name it shows, like `tail1234.ts.net`. (Tailscale's
   certificates are publicly logged, so the name `growpointmedia` becomes visible there; nobody
   can connect without being on your Tailscale network.)
2. **DSM** → Control Panel → **Task Scheduler** → Create → Triggered Task → User-defined script.
   User **root**, event **Boot-up**, and in Task Settings:
   ```
   /var/packages/Tailscale/target/bin/tailscale serve --bg 8080
   ```
   Save, select the task and click **Run** once.
3. **On the phone**, with Tailscale on: open `https://growpointmedia.tail1234.ts.net/phone` (your
   network name from step 1), choose Share → Add to Home Screen, and open it from there. Then
   Settings → **Notifications on this phone**, allow them when iOS asks, and **Send a test
   notification**.

Backstage signs its notifications with a key pair it makes once and keeps in its data folder. Up to
20 phones can sign up; one that turns notifications off is forgotten the next time Backstage sends.
