# 788T Remote

A touch-screen remote for the **Sound Devices 788T**, in the style of SD Remote. It runs in a browser, so there's
nothing to install from an app store:

- **Android tablet over USB:** plug the tablet into the 788T and use it as a wired remote (Chrome, WebUSB).
- **Mac (or Windows / Linux PC) over USB:** plug the 788T into the computer and use Chrome or Edge (Web Serial).
- **Any phone or tablet over Wi-Fi** (iPad, iPhone, Android) through a **Raspberry Pi** plugged into the 788T,
  which makes its own Wi-Fi hotspot, or through an **ESP32-S3** board (cheaper, smaller, and powered by the 788T).

Built on **Joe Origlieri's 788T Web Controller v18** (posted as jawharp on JWSoundGroup), whose page talks to the
788T over C.Link. Joe's page is included unchanged in `original/`; `build.py` adds the tablet layout, the USB and
Wi-Fi links, and the features below on top of it.

[![Donate with PayPal](https://img.shields.io/badge/Donate-PayPal-0070ba?logo=paypal&logoColor=white)](https://paypal.me/keithtunney)

If it saves you time on set and you'd like to say thanks, contributions are welcome through
[PayPal](https://paypal.me/keithtunney).

> Not a Sound Devices product, and not affiliated with them. Free to use. Use it between takes with care, and
> keep the 788T's own controls in reach.

![788T Remote home screen on an iPad](images/home.jpg)

## Screenshots

| | |
|---|---|
| ![Fat channel: source, 48V, low cut, phase, limiter, delay, iso and EQ](images/fat-channel.jpg) | ![Routing grid: inputs to tracks, pre/post](images/routing.jpg) |
| **Fat channel** (tap a channel letter) | **Routing** |
| ![Outputs page with strips, meters, level and sources](images/outputs.jpg) | ![Reports page: read the card, report](images/sound-report.jpg) |
| **Outputs** | **Reports:** read the card, then the report |
| ![Reports page: deliver the roll, email the report, finish](images/report-deliver.jpg) | ![Take List: the 788T's takes with metadata](images/files.jpg) |
| **Reports:** deliver the roll, email to a saved list, finish | **Take List** (tap a take to edit it, **i** for its info) |
| ![Noise reduction in input 8's fat channel](images/noise-reduction.jpg) | |
| **Noise reduction** in the return input's fat channel | |

All screenshots are iPad-sized (v107), over Wi-Fi through the Pi bridge, connected to a real 788T.

## Features
- **SD Remote-style layout:** an icon tab bar (1-8, TC, Routing, OP, REC, Take List, Reports, Monitoring, System)
  that fits across a phone; top bar with Current / Next take (scene, take and notes edited in place), timecode with
  the record media (INT / CF / EXT) on one side and sample rate / bit depth / fps on the other, and A. Time; horizontal L/R meters; a transport column (Record, Play,
  Stop, then Slate up and False take) that stays on screen on every tab.
- **Channel strips:** name (edit in place), meter, ARM, MUTE, and tap the letter box for the **fat channel**.
- **Fat channel** per track, following your input routing: source Mic / Line / AES, 48V, low cut (40–320 Hz,
  6/12 dB), phase, limiter, delay, iso pre/post, mute, pan, and the 788T's parametric EQ with a live response
  curve. (Pan and the parametric EQ only act with a CL-9 attached; the low cut works without one.)
  The limiter settings are there too: threshold (−2 to −12 dBFS), recovery (50–2000 ms) and knee (hard, soft and
  both with a 20:1 slope), which apply to all inputs; L, R, X1 and X2 show the L/R and X1/X2 mix limiters and their
  link. Changes made on the 788T's own menu show up in the app within a few seconds.
- **Routing** grid: inputs 1–8 to tracks L, R, A–H, X1, X2, pre/post per route.
- **Outputs:** six output strips with meters, level, source and mute; a **fat output** to pick sources (any mix of
  inputs, or of tracks, or of headphone L/R, as the 788T allows).
- **Front-panel changes show up by themselves** (the 788T's change report: take edits, arming, routing).
- **Playback timecode** shows the playing file's TC (correct for older takes too).
- **Take List** like SD Remote's: the Next take on top (editable), then the takes newest first. Tap a take to edit
  its scene, take, notes and track names; tap its **i** for a read-only info page (start TC, Circled, Wild, and the
  file's length, date and format once its card has been read on the Reports page).
- **Reports**, one page for the end of a roll:
  1. **Read the card:** the 788T's own CF card or internal drive (Pi bridge, 788T in Mass Storage), a card reader,
     or the 788T's take list.
  2. **Report (optional):** **share a PDF, a CSV or both** (A4 landscape PDF made in the app; episode/scene/slate
     columns; daily-folder blocks).
  3. **Deliver the roll:** put the report on the card, or send the takes plus the report to the phone (for AirDrop
     or upload). With the Pi bridge, **copy takes between drives**: the 788T's internal drive and CF card, and USB
     drives on the Pi, with quick picks (today, last 24 / 48 hours), every copy read back and checked, and nothing
     ever overwritten. Writing to the 788T's own drives always asks first.
  4. **Email the report** through the share sheet to a saved list (production, assistant editor, line producer...).
  5. **Finish:** eject backup drives and release the 788T back to remote control.
- Recording settings (Record Media fixed: it's setting 74), timecode, headphone modes, system.
- One app for USB and Wi-Fi (switch next to Connect); it works offline once installed.
- **Noise reduction (Pi + a USB audio interface, optional):** a loop through a USB audio interface on the Pi
  (788T output → interface → RNNoise on the Pi → interface → a 788T input), controlled from that input's fat channel:
  on/off, max reduction, output level, peak meters with CLIP, and a 1 kHz −18 dBFS test tone for setting the return
  gain, and a warning if the treated sound could feed back. It adds a fixed delay of just under one frame at
  25 fps. The app shows it only when the loop is running. Setup: [`pi/nr/README.md`](pi/nr/README.md).
- Several 788Ts on C.Link: **Display Units** and **Settings Unit** are at the bottom of the System tab.
- **Phones:** a dedicated portrait layout (big timecode, transport row at the bottom, swipeable channel strips) and
  larger text in landscape.

## Install: Android tablet, USB
1. Open **https://katfish61.github.io/788t-remote/** in **Chrome** on the tablet, then ⋮ → **Install app**.
2. On the 788T, set **Connection Mode** to **USB/WaveAgent**.
3. Connect the tablet to the 788T's square **USB-B** port (USB-C to USB-B cable).
4. Open the app, set the switch next to Connect to **USB**, tap **Connect**, and allow the USB device.

It's served over https, so no Chrome flags are needed.

## Install: Mac (or PC), USB
1. On the 788T, set **Connection Mode** to **USB/WaveAgent**, and connect its square **USB-B** port to the computer.
2. The 788T's USB chip is a **Silicon Labs CP2102**. Recent macOS (and Windows / Linux) includes a driver; if the
   port doesn't show up, install Silicon Labs' free *CP210x VCP* driver.
3. Open **https://katfish61.github.io/788t-remote/** in **Chrome** or **Edge** (Safari has no Web Serial), then
   install it as an app: ⋮ → **Cast, save and share → Install page as app…** (or the install icon in the address
   bar). It opens in its own window and works offline.
4. **CONNECT** → pick **CP2102 USB to UART Bridge Controller** (on a Mac it may be listed twice; either works,
   e.g. the *SLAB_USBtoUART* one).

Checked on a MacBook Pro: the 788T's USB serial link answers at its 112,500 baud with either macOS driver. You can
also open `docs/index.html` from a downloaded copy straight in Chrome, without installing.

## Install: Raspberry Pi Wi-Fi bridge (any phone or tablet)
You need a Raspberry Pi 4 (or 5) with Raspberry Pi OS (Bookworm or later) and a USB-A to USB-B cable to the 788T.
A **Pi Zero 2 W** should also work (not yet tested): see *Pi Zero 2 W* below.

1. Copy the `pi/` folder to the Pi, e.g. `scp -r pi pi@raspberrypi.local:~/788t-bridge`.
2. On the Pi:
   ```
   sudo raspi-config        # Localisation > WLAN Country (needed for 5 GHz)
   cd ~/788t-bridge
   sudo ./install.sh --hotspot <wifi-password>
   ```
   This installs the bridge (starts at boot) and creates a hotspot **"788T"** (set `HOTSPOT_SSID=...` to
   rename it): 5 GHz if the Pi's Wi-Fi can, otherwise 2.4 GHz (force with `HOTSPOT_BAND=a` or `HOTSPOT_BAND=bg`). Over SSH on home Wi-Fi, the connection drops when the hotspot comes up; that's expected.
3. Plug the Pi into the 788T's **USB-B** port; on the 788T set **Connection Mode** to **USB/WaveAgent**.
4. On the phone or tablet, join the **788T** Wi-Fi and open **http://10.42.0.1/**, then **Connect**.
   Add it to the home screen (Safari: Share → Add to Home Screen; Chrome: ⋮ → Install app).

Only one device controls the 788T at a time; a new connection takes over. iPad and iPhone need iOS 14.5 or later.
On Android, add `http://10.42.0.1` to `chrome://flags` → *Insecure origins treated as secure* if you also want
USB and offline use from the Pi-installed app.

**Trouble Shooting**

**iPhone or iPad keeps switching back to your home Wi-Fi?** The hotspot has no internet, so iOS marks it
"No Internet Connection" and rejoins a known network that has internet when one is in range. While you're using the
remote near that network, go to Settings → Wi-Fi, tap **(i)** next to it and turn off **Auto-Join** (turn it back on
afterwards). Away from known networks it stays connected, and mobile data keeps working while you're on the hotspot.

**Android: the page won't open on the hotspot?** Android says "No internet" and may send traffic over mobile data
instead. Tap **Stay connected** / **Keep Wi-Fi connection** if asked, and turn off **mobile data** while you use the
remote (on Samsung also turn off Settings → Connections → Wi-Fi → ⋮ → **Intelligent Wi-Fi** → *Switch to mobile
data*). Type the address in full, `http://10.42.0.1/`, in Chrome.

**Pi Zero 2 W** (untested; should work, the bridge is light):
- Cable: plug into the Zero's micro-USB port marked **USB**, not **PWR**. Use a micro-USB OTG to USB-B cable, or
  an OTG adapter plus a USB-A to USB-B cable. Power the Zero from its **PWR** port.
- Its Wi-Fi is 2.4 GHz only. `install.sh` notices and makes a 2.4 GHz hotspot (channel 6).
- The original single-core Pi Zero W will probably work but slowly; the plain Pi Zero (no Wi-Fi) can't.

**Reading the 788T's drives** (Reports page, Pi bridge only): on the 788T set **Connection Mode** to **Connect as
Mass Storage**; the Pi then sees its internal drive and CF card (the card must be seated fully). The drives are
read-only except for copies you confirm. When done, tap **Release 788T**, set Connection Mode back to
**USB/WaveAgent** and replug the USB cable to use the remote again.

Updating the Pi later: copy the new `pi/` folder over and run `bash ~/788t-bridge/deploy.sh` (app files need no
restart; the bridge restarts only when `bridge.py` changed).

**Pi installed before v81? Run `sudo ./install.sh --hotspot <wifi-password>` once more** (in the copied `pi/` folder).
Linux's USB serial driver runs the 788T's CP2102 at 115,200 baud instead of 112,500, which now and then made the
788T stop answering (arm/disarm failing, the remote freezing until reconnecting). The bridge now sets the exact
rate on the chip, and `install.sh` adds the permission it needs (a udev rule). The ESP32 and Android tablets were
never affected.

## Install: ESP32-S3 Wi-Fi bridge (any phone or tablet)
A cheaper alternative to the Pi: an ESP32-S3 board (about £10–20) makes the **788T Remote** hotspot and serves the
app at **http://10.42.0.1/**. It needs one solder joint, and the firmware is a single file you flash from Chrome
with nothing to install. The 788T can power it from its KEYBD port. Steps: [`esp32/README.md`](esp32/README.md).

## Building from source
```
python3 build.py      # -> dist/tablet-app/ (the app), dist/788T_Controller_tablet.html, pi/app/
```
`web/` holds the additions (transport shim, tablet layout, sound report, service worker); `pi/` the bridge
(Python, aiohttp + pyserial). `build.py` patches Joe's page in place (a list of small, checked text patches), so
it fails loudly if a future version of the original changes.

## What the 788T doesn't allow over C.Link
Found by testing on a real 788T and by listening to Sound Devices' own CL-WiFi app (see
`notes/clwifi-findings.md`):
- No fader or trim levels, no rewind / fast-forward, no "cue this take", no battery / voltage or drive space.
- Every meter request returns the **track** meters, so input and output levels are shown through the tracks
  they feed.
- Pan, the parametric EQ and output mute only take effect with a CL-9.
- Output names, rec/stop/play auto-mute and linking don't exist on the 788T; output delay (outputs 1–2) is in its
  menu only.

## Credits and licence
- **Joe Origlieri**: the 788T Web Controller (`original/`), the C.Link library and protocol work it's all built
  on. His note in the page: *"Feel free to modify this and use it however you want, I have no rights to any of
  it."* His credit stays on the app's System page.
- **Keith Tunney**: tablet / WebUSB layer, Raspberry Pi Wi-Fi bridge, SD Remote-style layout, fat channel and
  outputs, Sound Report. These additions are under the MIT licence (`LICENSE`).
- C.Link, the 788T, CL-8, CL-9, CL-WIFI and SD Remote are Sound Devices products and names.
