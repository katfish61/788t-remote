#!/usr/bin/env python3
"""Add a per-band reduction cap to RNNoise 0.2 (788T Remote). Run inside the unpacked rnnoise-0.2
folder; keeps the originals as *.orig so it can be run again."""
import os, shutil

def patch(path, edits):
    if not os.path.exists(path + ".orig"):
        shutil.copy(path, path + ".orig")
    s = open(path + ".orig").read()
    for old, new in edits:
        assert s.count(old) == 1, (path, old[:50])
        s = s.replace(old, new)
    open(path, "w").write(s)

frame = "float rnnoise_process_frame(DenoiseState *st, float *out, const float *in) {"
patch("src/denoise.c", [
    (frame, """/* 788T Remote: cap the reduction in every band (a floor on the gain), so heavy noise reduction
   doesn't leave a thin, band-limited "radio" sound. 100 dB or more = no cap (RNNoise as released). */
static float rnn_min_gain = 0;
RNNOISE_EXPORT void rnnoise_set_max_attenuation(float db) {
  rnn_min_gain = db <= 0 ? 1.f : db >= 100 ? 0.f : powf(10.f, -db / 20.f);
}

""" + frame),
    ("    interp_band_gain(gf, g);",
     "    for (i=0;i<NB_BANDS;i++) if (g[i] < rnn_min_gain) g[i] = rnn_min_gain;\n    interp_band_gain(gf, g);"),
])
proto = "RNNOISE_EXPORT float rnnoise_process_frame("
patch("include/rnnoise.h", [
    (proto, "/** 788T Remote addition: cap each band's reduction at db (>= 100: no cap). Applies to all states. */\n"
            "RNNOISE_EXPORT void rnnoise_set_max_attenuation(float db);\n\n" + proto),
])
print("patched")
