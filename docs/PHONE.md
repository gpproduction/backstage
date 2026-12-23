# Phone app

The production director's view of the service on an iPhone, for when you're not running sound or
a camera. It's a web page Backstage serves at `/phone`, in the same navy look as Front of House,
Backstage TV and Admin (Figtree type, sentence-case labels). It follows the phone's Light or Dark Mode.

## Putting it on the phone

1. On the church Wi-Fi, open `http://192.168.1.100:8080/phone` in Safari.
2. Tap **Share → Add to Home Screen**. It opens full screen like an app, with the Backstage icon.

It follows the phone's Light or Dark Mode. It only reads from Backstage: nothing on the phone talks
to the production gear.

## Tabs

The tab bar floats at the bottom and always has the same three tabs, so they never move around.

| Tab | What it shows |
|---|---|
| **Now** | The cards chosen in Admin, top to bottom (below) |
| **Chat** | Production chat, sent as **Director**. Sending needs the admin password once; it lasts 30 days. A red count on the tab shows messages for Director that haven't had **Got it**. **Clear messages** (top right) takes the messages off every screen, Front of House and Camera Control included; History still keeps them. |
| **Monitor** | The Production Monitor's devices by group, with how long a device has been down and when it was last seen. A red count on the tab shows how many are down. Updates every 3 seconds while open. |

### Now cards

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

## Settings

Tap the gear next to the clock to change these on the phone itself. Each change saves as soon as
you make it: switch a card on or off, or drag it by the handle on its left to a new place (a
finger or a mouse both work; with a keyboard, the up and down arrow keys move it). It needs the
admin password once, the same sign-in as chat. The same settings are in **Admin → Phone app**:

- **Chat as**: the phone's chat station, Director unless you change it. It's always one of the chat
  stations, so your team can write `@Director` to reach only you.
- **Now tab**: tick the cards to show and use ↑ ↓ to order them.
- **Monitor tab**: show every device, or only ones with problems.

Settings reach open phones straight away.

## Not yet

Notifications when someone messages you need the phone to reach Backstage over HTTPS (for example
over Tailscale) for web push, or a service like Pushover. That's a later step.
