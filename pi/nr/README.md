# Noise reduction (Raspberry Pi + a USB audio interface)

An optional add-on for the Pi bridge: a mic goes out of the 788T, through a USB audio interface into the Pi, is
cleaned with [RNNoise](https://github.com/xiph/rnnoise), and comes back into a spare 788T input. You record the
cleaned version on its own track, next to the untouched original. It is controlled from the app.

```
788T output ─→ interface input ──USB──→ Pi (RNNoise) ──USB──→ interface output ─→ 788T input 8 → track H
```

- **Delay:** fixed, just under one frame at 25 fps (measured with a clap through a Focusrite Scarlett Solo),
  the same at every setting and with noise reduction off. Slip the cleaned track by that in post.
- **What it does well:** steady background (traffic, air conditioning, generators, hiss) under speech. Use
  **Max reduction** 10–15 dB for natural speech; more removes more but can sound thin ("radio").
- **CPU:** about a fifth of one core on a Pi 4.

## What you need
- The Pi bridge already installed (see the main README).
- A **class-compliant USB audio interface** that runs at 48 kHz, stereo or mono. Tested: **Focusrite Scarlett
  Solo (3rd gen)** and **Zoom F3**. The loop uses the first USB audio interface it finds. You only cable one
  channel each way; with a 2-in/2-out interface each channel is cleaned separately (input 2 comes out of output 2),
  and with a mono input the cleaned sound goes to every output.
- **Will my interface work?** Most current USB audio interfaces will, as long as it:
  1. is **class-compliant**: it works on a Mac or iPhone without installing a driver (most do; some older or budget
     models need a Windows driver);
  2. runs at **48 kHz** (nearly all do);
  3. has a **line-level input**, or one whose gain goes low enough for the 788T's line output. An instrument (Hi-Z)
     input with the gain right down usually works too (that's the Scarlett Solo's jack input); a mic-only input
     needs a pad, as for a dongle;
  4. has an **output you can cable to a 788T input** (line or headphone).

  Stereo or mono doesn't matter. To check one, plug it into the Pi in place of the other interface and run
  `journalctl -u 788t-nr -n 8`: it names the interface and says whether it opened at 48 kHz, in mono or stereo.
- **Cheapest:** a line-level interface such as the **Behringer UCA202/UCA222** (RCA line in and out). A £5–10 USB
  "sound card" dongle also works (see [Using a cheap USB dongle](#using-a-cheap-usb-dongle)), but its input is a
  mic input, so it needs a pad, and the sound is noisier.
- Leads from a 788T output to the interface's input, and from the interface's output to a 788T input.

## Wiring and levels
1. **Send:** a 788T output carrying **just the mic** you want cleaned (an output sourced from that input on its own)
   → the interface's **line** input. On a Scarlett Solo use the **1/4" jack input 2 with INST off**: the XLR input
   is a mic preamp and clips on the 788T's line level even at minimum gain.
2. **Return:** the interface output for that channel (on the Solo, input 2 comes out of **output 2 / R**) → a spare
   788T input (input 8 by default) set to **Line**, 48V off. Route it to its own track (input 8 → H).
3. Turn **Direct Monitor** off on the interface (and **Loop Back** off on a Zoom F3).
4. In the app, open the **NR** button (bottom bar) → the return input's fat channel:
   - set **Return input** and **Send output** (the 788T output cabled to the interface);
   - tap **1 kHz −18 dB** (test tone) and set the return input's gain so its track reads **−18**, then stop the tone;
   - talk into the mic and set the interface's input gain so **Into the Pi** peaks around **−12**, never **CLIP**;
   - **Output level** 0 dB, **Max reduction** 12 dB to start.

**Never let the cleaned signal back into the send output.** If the return input reaches the output that feeds the
interface (directly, through a track such as L/R, or through the headphone mix), it goes round again and howls.
With **Send output** set, the app checks for this and the NR button turns red ("NR ⚠") with an explanation.

For an IFB or a mix that should carry the cleaned sound, route the return input into L/R **instead of** the raw mic
(not as well: the two copies are a frame apart and sound phasey), and feed the IFB from L/R.

## Using a cheap USB dongle
The loop runs with a mono input (most dongles: one 3.5 mm mic socket and a 3.5 mm headphone socket); the app shows
the interface as "(mono)". Its 48 kHz support and quality vary by model, so it's worth checking before relying on it.
- **Send:** the mic socket expects a few millivolts, and the 788T's output is line level, so put a **pad** in the
  lead: an inline attenuator of about **−30 dB** (or −40 dB), plus a **DC-blocking capacitor** if the attenuator lacks
  one, because many dongle mic inputs supply plug-in power on the socket. Then turn the 788T's send down until
  **Into the Pi** peaks around −12 on speech. If it still shows CLIP with the output well down, use a bigger pad.
- **Turn the dongle's own input gain (AGC, "mic boost") down or off** if it has any, with `alsamixer` on the Pi
  (press F4 for capture, pick the card with F6). Automatic gain makes the noise rise and fall.
- **Return:** the headphone socket → the 788T input set to **Line**. Either side of the stereo plug carries the
  same cleaned sound.
- Run the test tone and gain setup as above, and do a clap test: the delay can differ from the Scarlett's.

## Install on the Pi
The Pi needs a C compiler (`sudo apt install gcc` if `gcc --version` fails).

1. Copy the `pi/` folder to the Pi as for the bridge (it includes this `nr/` folder).
2. Get RNNoise 0.2 (it includes the trained model):
   https://github.com/xiph/rnnoise/releases/download/v0.2/rnnoise-0.2.tar.gz. Download it on any computer and copy
   it into `~/788t-bridge/nr/` (the Pi's hotspot has no internet), or `wget` it on the Pi if it's online.
3. Build RNNoise with the reduction cap (the app's **Max reduction**):
   ```
   cd ~/788t-bridge/nr
   tar xzf rnnoise-0.2.tar.gz
   cp os_support.h rnnoise-0.2/src/          # missing from the release tarball
   cd rnnoise-0.2 && python3 ../patch-rnnoise.py
   gcc -O3 -fPIC -shared -Iinclude -Isrc src/denoise.c src/rnn.c src/pitch.c src/kiss_fft.c \
     src/celt_lpc.c src/nnet.c src/nnet_default.c src/parse_lpcnet_weights.c src/rnnoise_data.c \
     src/rnnoise_tables.c -lm -o ../librnnoise.so
   cd ..
   ```
4. Install and start the service: `sudo ./install-nr.sh`. Check it with `systemctl status 788t-nr`: with the
   interface plugged in it says `streams linked`.

The loop starts at boot, waits for the interface, and starts again if the interface is unplugged and plugged back
in. Settings made in the app are kept on the Pi.

## Files
- `nrloop.c`: the loop (low delay: 2 ms periods, 10 ms RNNoise frames, real-time priority). Reads its settings
  from the bridge (`/var/lib/788t-bridge/nr.ctl`) and writes levels for the app's meters.
- `patch-rnnoise.py`: adds the per-band reduction cap to RNNoise 0.2.
- `os_support.h`: a header missing from the RNNoise 0.2 tarball.
- `install-nr.sh`, `788t-nr.service`: builds the loop into `/opt/788t-nr` and runs it as a service.

RNNoise is © Xiph.Org, Jean-Marc Valin and others, under a BSD licence; it is downloaded from its own release,
not included here.
