# Which layout each screen uses

Every screen was checked against the eight named layouts in the dashboard-design skill
(`.claude/skills/dashboard-design/references/layout-ideas.md`). This page records what each screen is, what changed,
and what was considered and turned down, so the next change starts from the same reasoning.

| Screen | Its question | Layout | Runner-up |
|---|---|---|---|
| Backstage TV (`/backstage`) | What is the room looking at? Who is on what, what is live, what is next? | **Wall** | Status board |
| Front of House (`/foh`) | What is the level, what is next, are we recording? | **Wall**, with controls for the sound desk | Classic strip |
| Production Monitor (`/monitor/`) | Is anything on the production network broken right now, and since when? | **Status board** | Wall |
| Admin: Settings | Show me every setting, then one in depth. | **List and detail** | none |
| Admin: Devices, monitor device list | Show me everything, then change one thing. | **List and detail**, with the detail opening inside the row | none |
| Admin: History trends | Which items run long, and is that a habit or one bad week? | **Monitor grid** | List and detail |

## What changed

- **Production Monitor** is built as a Status board: one state banner (shape, word and count), the open incidents,
  then one row per device with a 60-minute strip, latency, loss and uptime. Only bad minutes are coloured.
- **Backstage TV** follows the Wall rules:
  - no instruction text;
  - an unconfirmed person stays full strength with an "Unconfirmed" chip, instead of being greyed out;
  - names never truncate, because the device chips wrap instead;
  - the ProPresenter timers are one line each, smaller than the live item.
- **Front of House** gets the Status board's alert banner: a critical device down or back, and network events. Each
  line has a shape and a word (square "Down", triangle "Network", dot "Back"), never colour alone.
- **Shared footer** (both screens): a service that isn't connected shows a red square plus the word "offline". Before,
  it was only a red dot where a green one had been.
- **Admin** settings pages open with one short line; the rest of the explanation sits behind "More".
- **Admin device lists** (mics and IEMs, monitor devices) read as text. Click a row, or press Enter on it, to edit
  that row. Delete and Remove only appear in the open row.
- **A service in History** (Dec 31, the user asked for the layout of another recap screen they liked) shows one service time at a time: tiles for the service's length against plan, the item that ran longest, the one that finished earliest, and the sound, then one row per item with its part (Pre, During, Post), a bar of planned against actual (blue for the planned time used, red for time past plan, green for time left over), planned, actual, difference, peak and average dB. Headings group the rows. Only the layout was borrowed; the colours and type are Backstage's own.
- **History trends** became a grid of items by weeks. Cells that ran long are tinted, so "the Message runs four Each cell and the average have the same planned-against-actual bar as a service's recap (Dec 31).
  minutes over every week" looks different from "one long Sunday".

## Considered and turned down

- **Classic strip**: no screen has one headline metric over time. The Front of House level is a live reading,
  not a trend to drive a chart.
- **Control center**: no group of four to six equally important business metrics.
- **Leaderboard**: nothing here is ranked. History sorts items by how long they run over, but that is a grid, not
  a race.
- **Map hero**: place is not the question. Where a device plugs in is listed in the text ("Amp Room USW · Port 13"),
  and network events already name the switch.
- **A Wall version of the Production Monitor**: not built. At 3440 px wide its state banner and device rows already
  read from across the control room, and a second view would split "one number everywhere".
- **Removing the green "Arrived" ring on Backstage**: kept. The ring is the signal you can see from across the room,
  and the pill next to the name gives the time. Both say the same thing, at two sizes.
