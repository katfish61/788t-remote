# 788T Remote on an ESP32-S3

The ESP32-S3 does the same job as the Raspberry Pi bridge on a small, cheap board. It makes its own Wi-Fi hotspot,
serves the 788T Remote app, and passes data between the app and the 788T's USB port. Any phone or tablet works,
including iPhone and iPad.

**Status:** tested on a 788T with an iPhone. Timecode, transport and headphone changes all work.

## What you need
- An **ESP32-S3** board with two USB-C ports, marked **COM** (or UART) and **USB**. For example an
  "ESP32-S3 DevKitC-1 N16R8" or a "YD-ESP32-S3". It must be an **S3**: a plain ESP32, C3 or C6 can't do USB host.
- A small USB hub or adapter (USB-C to USB-A) and a USB-A to USB-B cable (printer type).
- A soldering iron for one joint (or ask a phone repair shop).

## 1. Bridge the USB-OTG pads
On the back of the board, next to the **USB** port, there are two small pads marked **USB-OTG**. Join them with a
blob of solder. Without this, the board's USB port gives no 5 V, and the 788T's USB chip stays off.

Check it: power the board from its COM port and plug a phone into its **USB** port. If the phone charges, it's done.

## 2. Put the firmware on the board
No software to install; you need Chrome or Edge on a computer.

1. Download [`firmware/788t-bridge-esp32.bin`](firmware/788t-bridge-esp32.bin).
2. Plug the board's **COM** port into the computer.
3. Open Espressif's web flasher: https://espressif.github.io/esptool-js/
4. Leave **Show debug log** and **WebUSB** unticked (WebUSB is only for flashing from an Android phone).
5. Set the baud rate to 460800 and click **Connect**, then pick the board's serial port.
6. A section with a **Flash Address** box and a **Choose File** button appears below. Change the address to `0x0`
   (it usually shows `0x1000`, which is wrong for this file), choose the downloaded file, and click **Program**.
7. When it reaches 100 %, unplug the board and plug it back in. The Wi-Fi **788T Remote** appears a few seconds later.

You don't need the Arduino IDE: the firmware is a ready-made file, not an Arduino sketch.

If Connect doesn't find the board, hold the board's **BOOT** button while plugging it in, then try again.

## 3. Connect it to the 788T
```
788T  [KEYBD, flat USB-A] ─────────────── [COM]  ESP32-S3   (power)
788T  [square USB-B] ── cable ── hub ──── [USB]  ESP32-S3   (data)
```
- The 788T powers the board from its **KEYBD** port, so nothing else needs plugging in. A CL-8 still works alongside;
  only an external keyboard is given up, and the app replaces it. A phone charger or power bank on COM works too.
- On the 788T, set **Connection Mode** to **USB/WaveAgent**.
- Don't connect the board's COM and USB ports to computers at the same time: with the pads bridged, that joins two
  5 V supplies. The 788T on USB plus a computer or charger on COM is fine.

## 4. Use it
1. On the phone or tablet, join the Wi-Fi **788T Remote** (password `788tremote`).
2. Open **http://10.42.0.1/** and tap **Connect**.
3. Add it to the home screen (Safari: Share → Add to Home Screen; Chrome: ⋮ → Install app).

Only one device controls the 788T at a time; a new connection takes over.
`http://10.42.0.1/status` shows whether the board sees the 788T.

**iPhone keeps switching back to your home Wi-Fi?** The hotspot has no internet, so iOS prefers a known network
that does. While you're near it, turn off **Auto-Join** for that network (Settings → Wi-Fi → (i)).

**Android: the page won't open on the hotspot?** Android says "No internet" and may send traffic over mobile data
instead. Tap **Stay connected** / **Keep Wi-Fi connection** if asked, and turn off **mobile data** while you use the
remote (on Samsung also turn off Settings → Connections → Wi-Fi → ⋮ → **Intelligent Wi-Fi** → *Switch to mobile
data*). Type the address in full, `http://10.42.0.1/`, in Chrome.

## Compared with the Pi
- Cheaper and smaller, boots in about a second, and can be powered by the 788T.
- Its own 2.4 GHz hotspot (up to 4 devices).
- App updates mean flashing a new firmware file.

## Building from source
Needs ESP-IDF 5.1–5.x (https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/get-started/). Run
`python3 build.py` at the top of the repo first: it builds the app into `pi/app/`, which the firmware embeds.
```
cd esp32
idf.py set-target esp32s3      # first time
idf.py menuconfig              # optional: 788T bridge → hotspot name, password, channel
idf.py build flash monitor
```
The firmware uses the same WebSocket protocol as `pi/bridge.py`, so the app is unchanged. The log in
`idf.py monitor` lists every USB device the board sees, which quickly shows a missing 5 V or a wrong cable.
