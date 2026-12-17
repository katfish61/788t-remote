#!/usr/bin/env bash
# Install the 788T Wi-Fi bridge on Raspberry Pi OS (Bookworm/Trixie, NetworkManager).
#
#   sudo ./install.sh                   install/update the bridge only (safe over SSH)
#   sudo ./install.sh --hotspot PASS    also bring up a Wi-Fi hotspot (drops SSH over home Wi-Fi)
#
# Hotspot: NetworkManager connection "788T-AP", SSID "788T" (set HOTSPOT_SSID=... to
# change it), address 10.42.0.1 (NetworkManager's shared default). Band: 5 GHz channel 36
# when the Wi-Fi can do it (Pi 4/5), otherwise 2.4 GHz channel 6 (Pi Zero 2 W, Pi 3B).
# Force one with HOTSPOT_BAND=a (5 GHz) or HOTSPOT_BAND=bg (2.4 GHz).
# Set the Pi's Wi-Fi country first (sudo raspi-config > Localisation > WLAN Country).
# If the Pi already has a FreqOut hotspot ("FreqOutAP"), that one is reused as-is and
# shared, so nothing about FreqOut changes.
#   788T controller:  http://10.42.0.1/
set -euo pipefail
cd "$(dirname "$0")"

apt-get update
apt-get install -y python3-aiohttp python3-serial iw

install -d /opt/788t-bridge/app
install -m 755 bridge.py /opt/788t-bridge/
install -m 755 offload.py /opt/788t-bridge/
rm -f /opt/788t-bridge/app/*
install -m 644 app/* /opt/788t-bridge/app/
install -m 644 788t-bridge.service /etc/systemd/system/
install -m 644 788t-offload.service /etc/systemd/system/
# Let the bridge (group dialout) set the 788T's exact 112,500 baud on its CP2102 chip; Linux's driver
# alone would use 115,200, which makes the 788T stop answering now and then.
cat > /etc/udev/rules.d/99-788t-cp210x.rules <<'RULE'
SUBSYSTEM=="usb", ATTR{idVendor}=="10c4", ATTR{idProduct}=="ea60", MODE="0660", GROUP="dialout"
RULE
udevadm control --reload-rules
udevadm trigger --subsystem-match=usb --attr-match=idVendor=10c4 || true
systemctl daemon-reload
systemctl enable 788t-bridge 788t-offload
systemctl restart 788t-bridge 788t-offload
sleep 1
systemctl --no-pager --lines=3 status 788t-bridge || true
echo "Bridge installed. On the home network: http://$(hostname -I | awk '{print $1}')/"

if [[ "${1:-}" == "--hotspot" ]]; then
  SSID="${HOTSPOT_SSID:-788T}"
  CON="788T-AP"
  if nmcli -t -f NAME con show | grep -qx FreqOutAP; then
    CON="FreqOutAP"; SSID="FreqOut"
    echo "FreqOut hotspot (FreqOutAP) found; sharing it."
  elif nmcli -t -f NAME con show | grep -qx "$CON"; then
    echo "Hotspot $CON already exists; reusing it."
  else
    PSK="${2:?give a Wi-Fi password, at least 8 characters}"
    BAND="${HOTSPOT_BAND:-}"
    if [[ -z "$BAND" ]]; then
      # 5 GHz only if the radio lists channel 36 (5180 MHz) as usable (needs the Wi-Fi country set).
      if iw list 2>/dev/null | awk '/5180(\.0)? MHz/ && !/disabled|no IR/ {ok=1} END {exit !ok}'; then BAND=a; else BAND=bg; fi
    fi
    if [[ "$BAND" == "a" ]]; then CHAN=36; BAND_TXT="5 GHz"; else BAND=bg; CHAN=6; BAND_TXT="2.4 GHz"; fi
    echo "Creating hotspot $CON (SSID $SSID, $BAND_TXT, channel $CHAN)."
    nmcli con add type wifi ifname wlan0 con-name "$CON" autoconnect yes ssid "$SSID" mode ap
    nmcli con modify "$CON" \
      802-11-wireless-security.key-mgmt wpa-psk \
      802-11-wireless-security.psk "$PSK" \
      ipv4.method shared \
      802-11-wireless.band "$BAND" 802-11-wireless.channel "$CHAN" \
      connection.autoconnect-priority 100
  fi
  echo "Bringing the hotspot up. SSH over home Wi-Fi will drop now."
  echo "Join Wi-Fi '$SSID', then open http://10.42.0.1/"
  nmcli con up "$CON"
fi
