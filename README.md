# Numbers Station Simulator

A shortwave numbers-station simulator, schedule and logbook that runs entirely in your browser. You are the listener at the desk: turn the big knob of a 1958 valve receiver, hear real broadcasters and real recordings of numbers stations through the static, copy them onto your pad, and run your own station with one-time pads that work across browsers and computers.

**Live site:** https://nicholaslegit-sys.github.io/numbers-station-simulator/

## What it does

- **The room.** When the page opens, a man walks in out of the dark, sits down at the desk, and you are looking through his eyes: the radio in front of the window, the cat asleep on top of it, a pad under your right hand. Turn the big knob round and round to tune (a few kilohertz a turn, more the faster you spin it), use the small one for 10 Hz steps, click the dial to jump, or type into the counter. Your left hand takes the knob, your right hand writes the groups down as they are read. **Sit back** shows the whole room.
- **Everything is an object.** The copy pad, the logbook, the notice board with the schedule, the box of station cards, your networks, the aerial switch and the manual lie around the room or on the label strip at the top, and open as that object beside the radio. The room follows the sun where you listen: daylight and dark flats across the street by day, the desk lamp and lit windows after dusk. The set takes a few seconds to warm up, as valves do. Numbers stations are never printed on the dial: you find those yourself.
- **Flat view.** The same receiver as a picture, with ordinary buttons and menus. It is used by itself without WebGL. With reduced motion the walk-in is skipped, and you can turn the walk-in or the room off in the manual. Everything works from the keyboard, and on a phone.
- **Real stations between the static.** About twenty shortwave broadcasters (BBC World Service, China Radio International, Radio Exterior de España, RNZ Pacific, NHK World, Radio Habana Cuba and others) sit on their real frequencies during their real hours. The receiver plays each broadcaster's own official internet stream, filtered and faded like a shortwave signal. Time stations (WWV, WWVH, CHU) are listed too. Five **closed stations** sit on frequencies they used: Swiss Radio International, Radio Netherlands, Radio Moscow, Radio Tirana and the 1920s Dutch pioneer PHOHI. Each loops a freely licensed archive recording from Wikimedia Commons (an interval signal, a 1985 news bulletin, a 1980s pop show, a 1927 station announcement) and is labelled as an archive, not a live signal. They don't appear when you're on a real KiwiSDR.
- **Numbers stations.** 44 stations from Priyom's database (E11, S06, V02a, M12, V13, XPA and others) appear on their scheduled frequencies. Stations, schedule and upcoming transmissions come from Priyom.org and Wikipedia. 18 of them are historical, from the Lincolnshire Poacher and Cherry Ripe to Magnetic Fields, the East German gong station and Romania's Ciocârlia. What you hear is a **real off-air recording** of each station (39 of the 44), from Priyom.org and Wikimedia Commons: the Buzzer, the Pip and the Squeaky Wheel loop their real channel markers, and the others play their recording during each scheduled slot, synced to the slot so retuning lands part-way through. The groups are that recording's, not today's traffic, so you copy them by ear. Five long-gone stations (E05, E10, G01, S02, M40) have no free recording and are imitated.
- **No synthetic voices or tones.** Everything a station sends is cut from real off-air recordings: spoken digits from E11 (the lady) and E06 (the man), Morse from M01, tones from XPA, teleprinter from F06, and the opening tunes of E03, G02, G03 and XPA. That goes for the imitated stations and for your own networks. Only the static, the fading and the receiver's own tuning whistle are generated.
- **Tuning like a real receiver.** Nothing tunes itself: there's no seek and no station markers on the dial. Take a frequency and mode from the schedule and tune there, in steps of 10 Hz to 5 kHz. The demodulator is real (a Hilbert-transform frequency shifter in an AudioWorklet): a USB station only sounds right in USB within a few tens of hertz and growls or squeaks when you're off, comes out mirrored on the wrong sideband, and is a garbled mess on AM; Morse needs CW or USB, and an AM carrier whistles in SSB until you zero-beat it. Groups only reach the copy sheet when you could actually make them out.
- **Propagation.** Signals depend on the time of day along the path between the transmitter and you (a simple day/night ionosphere: low bands open after dark, high bands by day, absorption of low frequencies at noon). Your location is guessed from your time zone; set it in the manual for better results.
- **Pocket watch.** Set the simulator's time and run it 10, 60 or 600 times faster to learn when stations come up and when bands open. Your own networks, reminders and the KiwiSDR keep real time.
- **Cold War mode.** Turn the watch's dial back to the 1980s: only stations documented as active then (E11, the Lincolnshire Poacher, G02, G03, S06, V01, M01, the Buzzer and the Pip) and the four closed broadcasters of the era, on frequencies they used. Their slots are illustrative, since the real schedules weren't kept.
- **Schedule.** Upcoming transmissions for the next days, with countdowns in UTC and local time, reminders, and a watch list. Switch the range to the past 24 hours or 7 days to see what was scheduled, with the ones in your logbook marked; you can log any of them after the fact.
- **Logbook, automatic and manual.** What you listen to is logged automatically (station, frequency, mode, time and copied groups). Your own networks' traffic is logged in the background, and watched real stations can be added as "unconfirmed" entries. You can add and edit entries by hand with SINPO, call-up and notes. Exports to CSV, JSON or text.
- **Real receivers (KiwiSDR and WebSDR).** Connect a KiwiSDR and the radio plays it instead of the simulator. The dial tunes it, the mode follows what is scheduled there, and the meter shows its real signal level. Anything scheduled that you listen to for 30 s or more is logged with its signal level and a WAV recording you can play back or download, and the **Record** button keeps up to three minutes of whatever is on the dial. The KiwiSDR uses the receiver's mode buttons. The **KiwiSDR monitor** records watched stations when they are due, as long as the page is open. **Real receivers** also opens a WebSDR (University of Twente by default) in its own window that follows the dial.
- **Your own station with one-time pads.** Create a network (call-up, schedule, frequency, and a voice, Morse, tone or teleprinter format), press **Preview the sound** to hear on the radio what others will hear, write a message, and it is encrypted with a straddling checkerboard and a one-time pad and sent on air at the next slot. Give the network to another browser or computer and they hear the same broadcast at the same time and can decrypt it.

## One-time pads between browsers

Every browser computes the schedule and the broadcast from the network's settings and the clock, so two browsers with the same settings hear exactly the same transmission. The only things to share are the settings and the pad.

1. **Your networks** → **Create a network**. Pick a format, schedule and pad type:
   - *Seeded* pads are derived from a secret key with HMAC-SHA-256 (1000 pages, small to share).
   - *Random* pads use the browser's secure random generator (larger to share).
2. Open the network and choose **Share key**. You get a link, a key text (`NSS1.…`) or a key file. Add a passphrase to seal it with AES-GCM (key from PBKDF2, 310,000 iterations); the other side enters the passphrase when they join.
3. On the other computer, open the link (or **Your networks** → **Join with a station key** and paste the key). They become a receiving station with the same pad.
4. Write a message and choose **Encrypt and schedule**. On the next slot both browsers broadcast it. The receiver copies the groups and decrypts them under **Traffic**, or by hand with **Decode by hand**.

Messages themselves aren't shared. Both sides compute the slot and its groups. For a message sent outside the schedule, share a **traffic slip** (`NSST1.…`), or turn on the network's **relay**, which posts encrypted groups through an ntfy-compatible server (ntfy.sh by default). Pages are used once: the first group of every message is the page number, and the sender never reuses a page.

The pad is the key. Anyone with the share link (and passphrase) can read the traffic. This is a simulator and a teaching tool, not a secure messaging system.

## KiwiSDR and WebSDR limits

- **KiwiSDR.** This site is served over https, and browsers don't let an https page open a plain `ws://` connection. Most KiwiSDRs only speak plain http, so they can only stream here if their owner put them behind an https address (for example `https://sdr.shortwave.am/`). For the others, connecting opens the receiver's own page tuned to your frequency, and you log by hand. Some operators also allow only their own web page; those disconnect third-party apps after about 10 s, and the site tells you so. Each connection uses one of the receiver's few channels, so please disconnect when you're done, and keep the monitor to the stations you actually want. Find receivers at [rx.kiwisdr.com](http://rx.kiwisdr.com/).
- **WebSDR.** WebSDR's audio can't be used inside other sites (its licence forbids that), so WebSDRs open in their own window. On WebSDRs that support it (Twente does), that window follows the dial. Logging from a WebSDR is manual.

## Running it locally

No build step and no dependencies. Serve the folder with any static server:

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080. Plain-http KiwiSDRs work locally, because the page isn't https.

```bash
npm test
```

runs the unit tests (one-time pad, checkerboard, sharing tokens, schedules, broadcaster hours, demodulator, recorded voices, lettering, KiwiSDR frames) with Node 22's built-in test runner.

### Layout

| Path | What |
| --- | --- |
| `index.html`, `css/style.css` | The page |
| `js/app.js` | Start-up, routing, background jobs |
| `js/scene3d.js`, `js/man.js` | The 3D room, the camera, and the man and his hands (three.js from jsDelivr) |
| `js/panel.js`, `js/panel-layout.js`, `js/flat.js`, `js/controls.js` | The radio's face, shared by the room and the flat view, and its knobs |
| `js/receiver.js`, `js/audio.js` | Tuning, what is on the air, the Web Audio radio |
| `js/audition.js` | Hearing your own network before it goes on the air |
| `js/kiwi.js`, `js/live.js` | KiwiSDR client, live listening, recordings, monitor, WebSDR window |
| `js/core/` | Pads, checkerboard, sharing, station formats, schedules, where each real digit, Morse sign and tone sits in the recordings (`voices.js`), and the handwriting and label lettering |
| `js/views/` | Copy sheet, stations, schedule, logbook, your networks, manual |
| `assets/`, `tools/` | The room, the people and the textures, and the Blender scripts that make them (`blender -b --factory-startup -P tools/bake.py`) |
| `data/` | Stations, schedule, upcoming transmissions, broadcasters |
| `scripts/fetch-upcoming.mjs` | Mirrors Priyom's public event feed into `data/upcoming.json` (daily GitHub Action) |

## Data and credits

- Station profiles, schedules and upcoming transmissions are summarised from **[Priyom.org](https://priyom.org)**, licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), and from Wikipedia's [numbers station](https://en.wikipedia.org/wiki/Numbers_station) articles. Priyom's work makes this possible. If you hear something new, report it to them, not here.
- Broadcaster frequencies and hours come from the broadcasters' own schedules and [EiBi](http://www.eibispace.de/). The audio streams belong to the broadcasters and are played from their official URLs.
- Closed broadcasters' archive recordings come from [Wikimedia Commons](https://commons.wikimedia.org) under the licences shown with each one (public domain, CC0, CC BY, CC BY-SA), and are played from Commons.
- Numbers-station recordings in `audio/stations/` come from [Priyom.org](https://priyom.org) (CC BY-NC-SA 4.0) and Wikimedia Commons (public domain, CC0), credited on each station's page and where they play. They were converted to mono MP3 at matched loudness; the longest were shortened to five minutes and V13's seven format clips were joined into one.
- Recordings and logs stay in your browser. The site sends nothing anywhere except: the stream you tune to, a KiwiSDR you connect, a relay you turn on, and three.js and hls.js from jsDelivr.

## Licence

Code: [MIT](LICENSE). The data in `data/` keeps its source licences (see [data/LICENSE.md](data/LICENSE.md)): Priyom-derived data is CC BY-NC-SA 4.0, non-commercial.
