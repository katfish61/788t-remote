#!/bin/bash
# Install the noise-reduction loop as a service (run on the Pi with sudo, from the folder holding
# nrloop.c and the built librnnoise.so; see README.md for building RNNoise).
set -e
cd "$(dirname "$0")"
install -d /opt/788t-nr
install -m 644 librnnoise.so /opt/788t-nr/
gcc -O2 -Wall -o /opt/788t-nr/nrloop nrloop.c -L/opt/788t-nr -lrnnoise \
    /usr/lib/aarch64-linux-gnu/libasound.so.2 -lm -Wl,-rpath,/opt/788t-nr
install -m 644 788t-nr.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable 788t-nr
# stop, then give the F3 a moment to be released (a straight restart can find it still busy)
systemctl stop 788t-nr
sleep 1.5
systemctl start 788t-nr
sleep 2
systemctl --no-pager --lines=5 status 788t-nr || true
