# Production chat

Short messages between the people running a service: Front of House, the
camera and switcher operator in Camera Control, the ProPresenter operator, and anyone else
you add as a station. Each message can be answered with **Got it**, so the sender knows it
landed without anyone needing to type back.

Turn it on and set it up in **Admin → Production → Production chat**.

## Where it shows up

| Who | Where | How they sign in |
|---|---|---|
| Front of House | The **Production chat** card on `/foh` (it's a Front of House tool, so it can be hidden in Admin → Front of House) | The admin password, shared with the Spotify controls |
| ProPresenter operator | `http://<backstage>:8080/chat`. In Safari choose **File → Add to Dock** to make it a Dock app. It asks which station it is the first time and remembers. | The admin password |
| Camera Control | A **Chat** button in the top bar. A new message pops up under it for a few seconds, then fades away, leaving the count on the button until the chat is opened (no need to press Got it) | The chat key, kept in that Mac's Keychain |
| Production director | The **Chat** tab of the phone app (`/phone`), as **Director** (the name is set in Admin → Phone app) | The admin password |
| Anyone else | `/chat?station=Stage` (any station name from the list) | The admin password |

Nothing is installed on the production Macs for this: the ProPresenter operator uses Safari,
and Camera Control is an update to the app that already runs on that Mac.

## How it looks

Front of House, the `/chat` page and the phone show the chat the same way, like Messages on an
iPhone: the oldest message at the top and the newest at the bottom, with the message box under them.
Your station's messages are blue bubbles on the right (with **To Cameras** above one sent to a
single station, and **Got it: FOH, Stage** under it once they've answered). Everyone else's are on
the left with the sender's name above; one for you that you haven't answered has a small
**✓ Got it** button beside the bubble (beside it, so it can't pass for another message). A time
shows between messages more than 10 minutes apart. A new message scrolls into view when you're
already at the bottom; if you've scrolled up to read, the list stays put until you click into
the box or send. The new-message count clears once the chat has been on screen (the page in
front, or the phone's Chat tab open); Got it isn't needed for that. Camera Control's chat works
the same way. The @ list opens above the box. On the
phone the box sits just above the tab bar, and on the keyboard while you type.

## Stations and @

- **Stations** are who can send and receive: FOH, Cameras, ProPresenter and Stage to start with.
  Up to 20. The phone app's station (**Director** unless renamed) is always added, so anyone can
  write `@Director` to reach the production director's phone.
- A message goes to everyone unless it starts with **@** and a station, like
  `@FOH drums up?`. Typing `@` opens a list of the stations; keep typing to narrow it, then press
  Return or Tab (or click) to pick one. The line under the box says who it will go to.
- An `@` name that isn't a station is refused with the list of stations, so nothing goes to the
  wrong place.
- Messages are up to 280 characters.

A message for your station that hasn't had **Got it** is marked **New**, and the count shows on
the card (Front of House), in the window title (the `/chat` page, for example "(2) Production
chat") and on the Chat button (Camera Control). Messages between two other stations are shown
dimmed so everyone can follow along.

## Camera Control

1. In Backstage, open Admin → Production chat and **Copy** the Camera Control key.
2. In Camera Control, open Setup → **Backstage chat**. Type Backstage's address (for example
   `192.168.1.100:8080`), choose which station the Mac is (normally Cameras), paste the key and
   **Save**.

Camera Control listens on `ws://<backstage>/ws?topics=chat`, so it's only sent chat updates,
and sends with `POST /api/chat` and `POST /api/chat/<id>/ack` with the key in an `x-chat-key`
header. It can't control anything in Backstage, and Backstage can't control the switcher or
cameras through it.

While the chat box is open, Space, Return and the number keys type in it instead of cutting
and fading. The box closes after each message is sent, and the keys work the switcher again.

**New key** in Admin cuts off the old one; paste the new key into Camera Control.

## History and clearing

Every message is saved with the service that was live when it was sent, and the item that was
on screen. **Admin → History** shows them under each service's details. The screens show the
last 12 hours (up to 60 messages). **Clear the screens** in Admin empties them for everyone
without deleting anything from History.

## API

| | |
|---|---|
| `GET /api/chat` | `{ enabled, stations, messages }`, newest first. Open, like the dashboard. |
| `POST /api/chat` | `{ from, text }`, with an optional `to` (`"all"` or a station). Without `to`, a leading `@Station` picks who it's for. Needs an admin session or `x-chat-key`. |
| `POST /api/chat/<id>/ack` | `{ from }`: that station says Got it. Same sign-in. |
| WebSocket `/ws` | A `chat` message with the same shape as `GET /api/chat`, whenever anything changes. Add `?topics=chat` (comma-separated) to receive only those message types. |
