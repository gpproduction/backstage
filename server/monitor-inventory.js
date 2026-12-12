// Production Monitor: the starting device inventory and settings, from the handoff
// (built Dec 8, 2026 from the UniFi client list and the Companion connection config).
// Edit the list in Admin → Settings → Production Monitor; this is only the first-run default.
export const DEFAULT_MONITOR_DEVICES = [
  {
    "name": "ATEM 1 M/E Production Studio 4K",
    "ip": "192.168.1.15",
    "group": "Video",
    "location": "Amp Room USW · Port 13",
    "critical": true
  },
  {
    "name": "HyperDeck",
    "ip": "192.168.1.10",
    "group": "Video",
    "location": "Amp Room USW · Port 12",
    "critical": true
  },
  {
    "name": "Videohub",
    "ip": "192.168.1.25",
    "group": "Video",
    "location": "Amp Room USW · Port 14",
    "critical": true
  },
  {
    "name": "PTZOptics Camera 1",
    "ip": "192.168.1.190",
    "group": "Video",
    "location": "Sound Booth USW · Port 16",
    "critical": true,
    "port": 80
  },
  {
    "name": "Stream Deck Dock · Control Room",
    "ip": "192.168.1.175",
    "group": "Control",
    "location": "Video Control Room USW · Port 16 (unmanaged switch)",
    "critical": true
  },
  {
    "name": "Stream Deck Dock · Wall Switch",
    "ip": "192.168.1.156",
    "group": "Control",
    "location": "Amp Room USW · Port 5",
    "critical": true
  },
  {
    "name": "TouchOSC Mini",
    "ip": "192.168.1.151",
    "group": "Control",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "StudioLive 64S",
    "ip": "192.168.1.33",
    "group": "Audio",
    "location": "Sound Booth USW · Port 2",
    "critical": true
  },
  {
    "name": "StudioLive 32R",
    "ip": "192.168.1.19",
    "group": "Audio",
    "location": "Sound Booth USW · Port 3",
    "critical": true
  },
  {
    "name": "Dante device (Amp Room)",
    "ip": "192.168.1.61",
    "group": "Audio",
    "location": "Amp Room USW · Port 2",
    "critical": true
  },
  {
    "name": "Dante device (The Point)",
    "ip": "192.168.1.62",
    "group": "Audio",
    "location": "The Point USW · Port 2",
    "critical": false
  },
  {
    "name": "Ableton Drum Cage Mac",
    "ip": "192.168.1.195",
    "group": "Audio",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Southbooth Mac mini (Companion, QLab)",
    "ip": "192.168.1.39",
    "group": "Computers",
    "location": "Sound Booth USW · Port 4",
    "critical": true,
    "port": 8000
  },
  {
    "name": "ProPresenter Mac Studio",
    "ip": "192.168.1.5",
    "group": "Computers",
    "location": "Sanctuary Projection USW · Port 1",
    "critical": true,
    "port": 1025
  },
  {
    "name": "Lightkey iMac",
    "ip": "192.168.1.36",
    "group": "Computers",
    "location": "Sanctuary Projection USW · Port 2",
    "critical": true
  },
  {
    "name": "Video Control iMac (Camera Control, OBS)",
    "ip": "192.168.1.27",
    "group": "Computers",
    "location": "Video Control Room USW · Port 3",
    "critical": true,
    "port": 8080
  },
  {
    "name": "ATEM OSC iMac",
    "ip": "192.168.1.67",
    "group": "Computers",
    "location": "Video Control Room USW · Port 16 (unmanaged switch)",
    "critical": false
  },
  {
    "name": "Creatives iMac",
    "ip": "192.168.1.172",
    "group": "Computers",
    "location": "Video Control Room USW · Port 16 (unmanaged switch)",
    "critical": false
  },
  {
    "name": "Synology NAS",
    "ip": "192.168.1.100",
    "group": "Computers",
    "location": "Video Control Room USW · Port 14",
    "critical": false
  },
  {
    "name": "Plug 1 · Foyer Lamp 1",
    "ip": "192.168.1.201",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 2 · Foyer Lamp 2",
    "ip": "192.168.1.202",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 3 · Lobby Lamp",
    "ip": "192.168.1.203",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 4 · Lobby Lamp",
    "ip": "192.168.1.204",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 5 · Cafe String",
    "ip": "192.168.1.205",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 6 · Family Space",
    "ip": "192.168.1.206",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 7 · Family Space",
    "ip": "192.168.1.207",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 8 · Green Room",
    "ip": "192.168.1.208",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 9 · Control Rm Desk",
    "ip": "192.168.1.209",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 10 · Control Rm Shelf",
    "ip": "192.168.1.210",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 11 · Point Cafe",
    "ip": "192.168.1.211",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 12 · Kids Check-In",
    "ip": "192.168.1.212",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 13 · Lobby Tree 3",
    "ip": "192.168.1.213",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 14 · Lobby Tree 2",
    "ip": "192.168.1.214",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 15 · Lobby Tree 1",
    "ip": "192.168.1.215",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 16 · Catwalk 1",
    "ip": "192.168.1.216",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 17 · Catwalk 2",
    "ip": "192.168.1.217",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 18 · Catwalk 3",
    "ip": "192.168.1.218",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 19 · Balcony 1",
    "ip": "192.168.1.219",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  },
  {
    "name": "Plug 20 · Balcony 2",
    "ip": "192.168.1.220",
    "group": "Smart Plugs",
    "location": "Wi-Fi",
    "critical": false
  }
];
