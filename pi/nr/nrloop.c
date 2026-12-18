/* Live noise-reduction loop for the 788T (experiment), low-delay C version of nrloop.py.
 *
 * USB audio interface (48 kHz; first tried with a Zoom F3) -> RNNoise -> its outputs. Stereo or mono:
 * a 2-in/2-out interface is cleaned channel by channel (in 1 -> out 1, in 2 -> out 2); a mono input (a cheap
 * USB dongle) is cleaned once and sent to every output; with a mono output both channels are summed into it.
 * Any class-compliant interface: -d auto (the default) picks the first USB audio card, and the sample
 * format is whichever it offers of 32-bit float, 32-bit, 24-bit (3-byte) or 16-bit.
 * Capture runs in small periods (2 ms); every 480 frames (10 ms, RNNoise's frame) the block is
 * cleaned and written to the output, which keeps only a few ms of audio queued.
 *
 * Settings file (checked 10 times a second): nr=1 on/off, atten=12 most dB taken off in any band
 * (100 = no cap; needs RNNoise patched with patch-rnnoise.py), mix=1.0 cleaned share (blend with the
 * original), gain=0 dB. Those are also the defaults when the file is missing.
 * Capture (for checking noise): create <status-file dir>/capture.req and the next 10 s of input and
 * output are written to capture.f32 there (float, 4 channels: in1 in2 out1 out2, 48 kHz), then .req is removed.
 * Status file (-t, written 5 times a second, for the Pi bridge's /nr page): settings, peak levels, dropouts.
 * As a service (788t-nr.service) it exits if the interface goes away; systemd starts it again when it's back.
 *
 * Build on the Pi (no ALSA dev headers needed: the few ALSA calls used are declared below):
 *   gcc -O2 -o /opt/788t-nr/nrloop nrloop.c -L/opt/788t-nr -lrnnoise \
 *       /usr/lib/aarch64-linux-gnu/libasound.so.2 -lm -Wl,-rpath,/opt/788t-nr     (install-nr.sh does this)
 * Run: /opt/788t-nr/nrloop [-c ctl-file] [-t status-file] [-s seconds] [-q prefill-frames] [-d device] [-m]
 *
 * -m  measure: needs a lead from an F3 output to an F3 input. Sends a click every half-second instead
 *     of the processed audio, finds it coming back on the inputs, and prints the delay a sample would
 *     take through the loop in normal use (input socket to output socket), not counting RNNoise's own
 *     look-ahead (add that separately).
 */
#include <errno.h>
#include <math.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

/* ---- the ALSA API we use (from <alsa/asoundlib.h>) ---- */
typedef struct _snd_pcm snd_pcm_t;
typedef struct _snd_pcm_hw_params snd_pcm_hw_params_t;
typedef struct _snd_pcm_sw_params snd_pcm_sw_params_t;
typedef unsigned long snd_pcm_uframes_t;
typedef long snd_pcm_sframes_t;
enum { SND_PCM_STREAM_PLAYBACK = 0, SND_PCM_STREAM_CAPTURE = 1 };
enum { SND_PCM_ACCESS_RW_INTERLEAVED = 3 };
enum { SND_PCM_FORMAT_S16_LE = 2, SND_PCM_FORMAT_S32_LE = 10, SND_PCM_FORMAT_FLOAT_LE = 14, SND_PCM_FORMAT_S24_3LE = 32 };
int snd_pcm_open(snd_pcm_t **pcm, const char *name, int stream, int mode);
int snd_pcm_close(snd_pcm_t *pcm);
int snd_pcm_hw_params_malloc(snd_pcm_hw_params_t **ptr);
void snd_pcm_hw_params_free(snd_pcm_hw_params_t *obj);
int snd_pcm_hw_params_any(snd_pcm_t *pcm, snd_pcm_hw_params_t *params);
int snd_pcm_hw_params_set_access(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, int access);
int snd_pcm_hw_params_set_format(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, int val);
int snd_pcm_hw_params_set_channels(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, unsigned int val);
int snd_pcm_hw_params_set_rate_near(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, unsigned int *val, int *dir);
int snd_pcm_hw_params_set_period_size_near(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, snd_pcm_uframes_t *val, int *dir);
int snd_pcm_hw_params_set_buffer_size_near(snd_pcm_t *pcm, snd_pcm_hw_params_t *params, snd_pcm_uframes_t *val);
int snd_pcm_hw_params(snd_pcm_t *pcm, snd_pcm_hw_params_t *params);
int snd_pcm_sw_params_malloc(snd_pcm_sw_params_t **ptr);
void snd_pcm_sw_params_free(snd_pcm_sw_params_t *obj);
int snd_pcm_sw_params_current(snd_pcm_t *pcm, snd_pcm_sw_params_t *params);
int snd_pcm_sw_params_set_start_threshold(snd_pcm_t *pcm, snd_pcm_sw_params_t *params, snd_pcm_uframes_t val);
int snd_pcm_sw_params_set_avail_min(snd_pcm_t *pcm, snd_pcm_sw_params_t *params, snd_pcm_uframes_t val);
int snd_pcm_sw_params(snd_pcm_t *pcm, snd_pcm_sw_params_t *params);
int snd_pcm_prepare(snd_pcm_t *pcm);
int snd_pcm_start(snd_pcm_t *pcm);
int snd_pcm_link(snd_pcm_t *pcm1, snd_pcm_t *pcm2);
int snd_pcm_drop(snd_pcm_t *pcm);
int snd_pcm_delay(snd_pcm_t *pcm, snd_pcm_sframes_t *delayp);
int snd_pcm_recover(snd_pcm_t *pcm, int err, int silent);
snd_pcm_sframes_t snd_pcm_readi(snd_pcm_t *pcm, void *buffer, snd_pcm_uframes_t size);
snd_pcm_sframes_t snd_pcm_writei(snd_pcm_t *pcm, const void *buffer, snd_pcm_uframes_t size);
const char *snd_strerror(int errnum);

/* ---- RNNoise ---- */
typedef struct DenoiseState DenoiseState;
DenoiseState *rnnoise_create(void *model);
void rnnoise_destroy(DenoiseState *st);
float rnnoise_process_frame(DenoiseState *st, float *out, const float *in);
void rnnoise_set_max_attenuation(float db);  /* our patch */
#define DRY_DELAY 960  /* RNNoise's own delay in samples (measured with rn_delay.py: 20 ms) */

#define RATE 48000
#define CH 2
#define FRAME 480    /* RNNoise frame, 10 ms */
#define PERIOD 96    /* 2 ms */

static volatile sig_atomic_t stop_flag = 0;
static void on_signal(int s) { (void)s; stop_flag = 1; }

static void die(const char *what, int err) {
  fprintf(stderr, "%s: %s\n", what, snd_strerror(err));
  exit(1);
}

/* sample formats we can convert, best first */
static const struct { int id; int bytes; const char *name; } FORMATS[] = {
  { SND_PCM_FORMAT_FLOAT_LE, 4, "32-bit float" }, { SND_PCM_FORMAT_S32_LE, 4, "32-bit" },
  { SND_PCM_FORMAT_S24_3LE, 3, "24-bit" }, { SND_PCM_FORMAT_S16_LE, 2, "16-bit" },
};
static void to_float(int fmt, const unsigned char *raw, float *dst, long n) {
  for (long i = 0; i < n; i++) {
    switch (fmt) {
      case SND_PCM_FORMAT_FLOAT_LE: memcpy(&dst[i], raw + i * 4, 4); break;
      case SND_PCM_FORMAT_S32_LE: { int v; memcpy(&v, raw + i * 4, 4); dst[i] = v / 2147483648.0f; break; }
      case SND_PCM_FORMAT_S24_3LE: { const unsigned char *b = raw + i * 3;
        int v = (int)((unsigned)b[0] << 8 | (unsigned)b[1] << 16 | (unsigned)b[2] << 24); dst[i] = v / 2147483648.0f; break; }
      default: { short v; memcpy(&v, raw + i * 2, 2); dst[i] = v / 32768.0f; break; }
    }
  }
}
static void from_float(int fmt, const float *src, unsigned char *raw, long n) {
  for (long i = 0; i < n; i++) {
    float x = src[i] > 1.0f ? 1.0f : src[i] < -1.0f ? -1.0f : src[i];
    switch (fmt) {
      case SND_PCM_FORMAT_FLOAT_LE: memcpy(raw + i * 4, &src[i], 4); break;
      case SND_PCM_FORMAT_S32_LE: { int v = (int)lrintf(x * 2147483520.0f); memcpy(raw + i * 4, &v, 4); break; }
      case SND_PCM_FORMAT_S24_3LE: { int v = (int)lrintf(x * 8388607.0f);
        raw[i * 3] = v & 255; raw[i * 3 + 1] = (v >> 8) & 255; raw[i * 3 + 2] = (v >> 16) & 255; break; }
      default: { short v = (short)lrintf(x * 32767.0f); memcpy(raw + i * 2, &v, 2); break; }
    }
  }
}

/* -d auto: the first USB audio card in /proc/asound/cards (the 788T's USB serial chip isn't one) */
static char auto_dev[96], card_name[64] = "?";
static const char *find_usb_audio(void) {
  FILE *f = fopen("/proc/asound/cards", "r");
  char line[256];
  while (f && fgets(line, sizeof line, f)) {
    char id[64];
    if (strstr(line, "USB-Audio") && sscanf(line, " %*d [%63[^] ]", id) == 1) {
      snprintf(auto_dev, sizeof auto_dev, "hw:CARD=%s,DEV=0", id);
      const char *dash = strstr(line, "USB-Audio - ");
      if (dash) { snprintf(card_name, sizeof card_name, "%s", dash + 12); card_name[strcspn(card_name, "\n")] = 0; }
      fclose(f);
      return auto_dev;
    }
  }
  if (f) fclose(f);
  return NULL;
}

static snd_pcm_t *open_pcm(const char *dev, int stream, snd_pcm_uframes_t period, snd_pcm_uframes_t buffer, int *fmt_out, int *ch_out) {
  snd_pcm_t *pcm;
  snd_pcm_hw_params_t *hw;
  unsigned int rate = RATE;
  int err, dir = 0;
  if ((err = snd_pcm_open(&pcm, dev, stream, 0)) < 0) die("open", err);
  snd_pcm_hw_params_malloc(&hw);
  snd_pcm_hw_params_any(pcm, hw);
  if ((err = snd_pcm_hw_params_set_access(pcm, hw, SND_PCM_ACCESS_RW_INTERLEAVED)) < 0) die("access", err);
  int fi = 0, nf = (int)(sizeof FORMATS / sizeof FORMATS[0]);
  while (fi < nf && snd_pcm_hw_params_set_format(pcm, hw, FORMATS[fi].id) < 0) fi++;
  if (fi == nf) die("no supported sample format (float, 32, 24 or 16-bit)", -22);
  *fmt_out = fi;
  /* 2 channels if it has them, else 1 (a mono dongle) */
  int ch = CH;
  if (snd_pcm_hw_params_set_channels(pcm, hw, ch) < 0) {
    ch = 1;
    if ((err = snd_pcm_hw_params_set_channels(pcm, hw, ch)) < 0) die("channels (needs 1 or 2)", err);
  }
  *ch_out = ch;
  if ((err = snd_pcm_hw_params_set_rate_near(pcm, hw, &rate, &dir)) < 0) die("rate", err);
  if ((err = snd_pcm_hw_params_set_period_size_near(pcm, hw, &period, &dir)) < 0) die("period", err);
  if ((err = snd_pcm_hw_params_set_buffer_size_near(pcm, hw, &buffer)) < 0) die("buffer", err);
  if ((err = snd_pcm_hw_params(pcm, hw)) < 0) die("hw params", err);
  snd_pcm_hw_params_free(hw);
  fprintf(stderr, "%s: %s, %s, rate %u, period %lu, buffer %lu frames\n",
          stream == SND_PCM_STREAM_CAPTURE ? "capture" : "playback", FORMATS[fi].name, ch == 1 ? "mono" : "stereo",
          rate, period, buffer);
  if (rate != RATE) die("the interface won't run at 48 kHz", -22);
  return pcm;
}

/* settings */
static float cfg_nr = 1, cfg_mix = 1, cfg_gain = 0, cfg_atten = 12;
/* test tone: tone=<dBFS> (below 0) sends a steady 1 kHz sine out of both outputs instead of the treated
   sound, for setting the 788T's return input gain; tone=0 is off. It stops by itself after 2 minutes. */
static float cfg_tone = 0;
static double tone_started = -1;
static double now_s(void);
static struct timespec ctl_mtime;
static void read_ctl(const char *path) {
  struct stat st;
  if (stat(path, &st) != 0) return;
  if (st.st_mtim.tv_sec == ctl_mtime.tv_sec && st.st_mtim.tv_nsec == ctl_mtime.tv_nsec) return;
  ctl_mtime = st.st_mtim;
  FILE *f = fopen(path, "r");
  if (!f) return;
  char line[128];
  while (fgets(line, sizeof line, f)) {
    float v;
    if (sscanf(line, "nr=%f", &v) == 1) cfg_nr = v;
    else if (sscanf(line, "mix=%f", &v) == 1) cfg_mix = v;
    else if (sscanf(line, "atten=%f", &v) == 1) cfg_atten = v;
    else if (sscanf(line, "gain=%f", &v) == 1) cfg_gain = v;
    else if (sscanf(line, "tone=%f", &v) == 1) {
      float t = (v < 0 && v >= -60) ? v : 0;
      if (t != 0 && (cfg_tone == 0 || t != cfg_tone)) tone_started = now_s();
      cfg_tone = t;
    }
  }
  fclose(f);
  if (cfg_mix < 0) cfg_mix = 0;
  if (cfg_mix > 1) cfg_mix = 1;
  if (cfg_atten < 0) cfg_atten = 0;
  rnnoise_set_max_attenuation(cfg_atten);
  if (cfg_gain < -40) cfg_gain = -40;
  if (cfg_gain > 30) cfg_gain = 30;
  fprintf(stderr, "settings: nr=%g atten=%g mix=%g gain=%g tone=%g\n", cfg_nr, cfg_atten, cfg_mix, cfg_gain, cfg_tone);
}

static int tone_on(void) { return cfg_tone < 0 && tone_started >= 0 && now_s() - tone_started < 120; }

/* status for the bridge: written to a temporary file and renamed, so a reader never sees half of it */
static void write_status(const char *path, const float *pin, const float *pout, long xruns, int running) {
  if (!path) return;
  char tmp[512];
  snprintf(tmp, sizeof tmp, "%s.tmp", path);
  FILE *f = fopen(tmp, "w");
  if (!f) return;
  fprintf(f, "{\"running\":%s,\"nr\":%d,\"atten\":%.1f,\"mix\":%.3f,\"gain\":%.1f,\"in\":[%.5f,%.5f],\"out\":[%.5f,%.5f],"
             "\"dropouts\":%ld,\"device\":\"%s\",\"tone\":%.1f}\n", running ? "true" : "false", cfg_nr >= 0.5f, cfg_atten, cfg_mix, cfg_gain,
          pin[0], pin[1], pout[0], pout[1], xruns, card_name, tone_on() ? cfg_tone : 0.0);
  fclose(f);
  rename(tmp, path);
}

static double now_s(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}

int main(int argc, char **argv) {
  const char *dev = "auto", *ctl = "/var/lib/788t-bridge/nr.ctl", *status = NULL;
  double seconds = 0;
  /* Output queued ahead at start: one RNNoise frame (the first block isn't ready for 10 ms) plus
     2 periods of margin. With both streams started together this fixes the delay for every run. */
  snd_pcm_uframes_t prefill = FRAME + 2 * PERIOD;
  int opt, measure = 0;
  while ((opt = getopt(argc, argv, "d:c:t:s:q:m")) != -1) {
    if (opt == 'm') measure = 1;
    if (opt == 'd') dev = optarg;
    else if (opt == 'c') ctl = optarg;
    else if (opt == 't') status = optarg;
    else if (opt == 's') seconds = atof(optarg);
    else if (opt == 'q') prefill = (snd_pcm_uframes_t)atol(optarg);
  }
  signal(SIGINT, on_signal);
  signal(SIGTERM, on_signal);

  /* real-time priority if allowed (run with sudo for it); keeps the loop on time under load */
  struct sched_param sp = { .sched_priority = 70 };
  if (sched_setscheduler(0, SCHED_FIFO, &sp) == 0) fprintf(stderr, "real-time priority on\n");
  else fprintf(stderr, "real-time priority not available (%s); running normally\n", strerror(errno));
  mlockall(MCL_CURRENT | MCL_FUTURE);

  if (strcmp(dev, "auto") == 0) {
    dev = find_usb_audio();
    if (!dev) { fprintf(stderr, "no USB audio interface found\n"); return 1; }
  } else {
    snprintf(card_name, sizeof card_name, "%s", dev);
  }
  fprintf(stderr, "interface: %s (%s)\n", card_name, dev);
  int cfmt, pfmt, cch, pch;
  snd_pcm_t *cap = open_pcm(dev, SND_PCM_STREAM_CAPTURE, PERIOD, 8 * PERIOD, &cfmt, &cch);
  snd_pcm_t *play = open_pcm(dev, SND_PCM_STREAM_PLAYBACK, PERIOD, 2 * FRAME + 4 * PERIOD, &pfmt, &pch);
  if (cch == 1 || pch == 1) {  /* shown in the app next to the interface's name */
    size_t n = strlen(card_name);
    snprintf(card_name + n, sizeof card_name - n, "%s", cch == 1 && pch == 1 ? " (mono)" : cch == 1 ? " (mono in)" : " (mono out)");
  }
  const int cbytes = FORMATS[cfmt].bytes, pbytes = FORMATS[pfmt].bytes;
  cfmt = FORMATS[cfmt].id;
  pfmt = FORMATS[pfmt].id;
  static unsigned char craw[FRAME * CH * 4], praw[FRAME * CH * 4];
  /* playback starts only when told (after the prefill), and wakes us per period */
  snd_pcm_sw_params_t *sw;
  snd_pcm_sw_params_malloc(&sw);
  snd_pcm_sw_params_current(play, sw);
  snd_pcm_sw_params_set_start_threshold(play, sw, (snd_pcm_uframes_t)-1 >> 1);
  snd_pcm_sw_params_set_avail_min(play, sw, PERIOD);
  snd_pcm_sw_params(play, sw);
  snd_pcm_sw_params_free(sw);

  DenoiseState *st[CH];
  for (int c = 0; c < CH; c++) st[c] = rnnoise_create(NULL);

  static float in[FRAME * CH], out[FRAME * CH], chin[FRAME], chout[FRAME];
  read_ctl(ctl);
  rnnoise_set_max_attenuation(cfg_atten);  /* also when there's no settings file */

  /* start: queue the prefill of silence on the output, then start both streams at the same instant
     (linked), so the delay through the loop is the same every run */
  snd_pcm_prepare(cap);
  snd_pcm_prepare(play);
  int linked = snd_pcm_link(cap, play) == 0;
  static float pre[(FRAME + 8 * PERIOD) * CH];
  if (prefill > FRAME + 8 * PERIOD) prefill = FRAME + 8 * PERIOD;
  snd_pcm_writei(play, pre, prefill);
  if (linked) snd_pcm_start(cap);
  else { snd_pcm_start(play); snd_pcm_start(cap); }
  fprintf(stderr, "streams %s, prefill %lu frames (%.1f ms)\n", linked ? "linked" : "NOT linked",
          prefill, prefill * 1000.0 / RATE);

  double t0 = now_s(), last_ctl = t0, last_report = t0;
  long xruns = 0, blocks = 0;
  /* stream positions (frames), for measuring: in_pos counts captured frames, out_pos written frames */
  long long in_pos = 0, out_pos = (long long)prefill, click_at = -1, map = 0;
  int clicks = 0;
  double sum_ms = 0, min_ms = 1e9, max_ms = 0;
  float pk_in[CH] = {0}, pk_out[CH] = {0};  /* peak levels since the last report */
  float sp_in[CH] = {0}, sp_out[CH] = {0};  /* peak levels since the last status write */
  double last_status = t0, report_every = status ? 60 : 2;  /* the service logs once a minute */
  int failed = 0;
  /* capture: next 10 s of in + out, on request */
  char cap_req[600] = "", cap_out[600] = "";
  FILE *capf = NULL;
  long cap_left = 0;
  if (status) {
    const char *slash = strrchr(status, '/');
    int dl = slash ? (int)(slash - status) : 0;
    snprintf(cap_req, sizeof cap_req, "%.*s/capture.req", dl, status);
    snprintf(cap_out, sizeof cap_out, "%.*s/capture.f32", dl, status);
  }
  while (!stop_flag) {
    /* collect one RNNoise frame */
    snd_pcm_uframes_t got = 0;
    while (got < FRAME && !stop_flag) {
      snd_pcm_sframes_t n = snd_pcm_readi(cap, craw + got * cch * cbytes, FRAME - got);
      if (n < 0) {
        xruns++;
        if (snd_pcm_recover(cap, (int)n, 1) < 0 || ++failed > 20) {  /* F3 unplugged or switched off */
          fprintf(stderr, "capture lost (%s): stopping\n", strerror((int)-n));
          stop_flag = 2;
          break;
        }
        snd_pcm_start(cap);
        continue;
      }
      got += (snd_pcm_uframes_t)n;
      failed = 0;
      if (got == FRAME) {
        to_float(cfmt, craw, in, FRAME * cch);
        if (cch == 1)  /* mono: spread to both channels, from the end so nothing is overwritten first */
          for (int i = FRAME - 1; i >= 0; i--) in[i * CH] = in[i * CH + 1] = in[i];
      }
    }
    if (stop_flag) break;
    long long block_in = in_pos;
    in_pos += FRAME;

    if (measure) {
      /* look for the click coming back (either input) */
      if (click_at >= 0) {
        for (int i = 0; i < FRAME; i++) {
          if (fabsf(in[i * CH]) > 0.05f || fabsf(in[i * CH + 1]) > 0.05f) {
            long long loop = block_in + i - click_at;           /* output socket -> input socket, frames */
            double chain_ms = (loop + map) * 1000.0 / RATE;      /* input socket -> output socket in normal use */
            clicks++;
            sum_ms += chain_ms;
            if (chain_ms < min_ms) min_ms = chain_ms;
            if (chain_ms > max_ms) max_ms = chain_ms;
            fprintf(stderr, "click %2d: round trip %5.2f ms, loop mapping %5.2f ms -> through the loop %5.2f ms (peak %.2f)\n",
                    clicks, loop * 1000.0 / RATE, map * 1000.0 / RATE, chain_ms,
                    fmaxf(fabsf(in[i * CH]), fabsf(in[i * CH + 1])));
            click_at = -1;
            break;
          }
        }
        if (click_at >= 0 && block_in - click_at > RATE / 4) {
          fprintf(stderr, "click not heard back (check the lead and the output volume)\n");
          click_at = -1;
        }
      }
      memset(out, 0, sizeof out);
      if (click_at < 0 && blocks > 300 && blocks % 50 == 0) {  /* after 3 s settling, every 0.5 s */
        for (int k = 0; k < 4; k++) { out[(100 + k) * CH] = 0.5f; out[(100 + k) * CH + 1] = 0.5f; }
        click_at = out_pos + 100;
      }
      map = out_pos - block_in;  /* where an input frame lands in the output stream */
      if (clicks >= 20) stop_flag = 1;
      goto write_block;
    }

    float g = powf(10.0f, cfg_gain / 20.0f);
    /* RNNoise's output is DRY_DELAY samples late, so the original is delayed by the same amount before
       it is blended in (otherwise the two copies 20 ms apart comb-filter and the clap appears twice).
       The original is delayed when noise reduction is off too, so the delay on the track never changes. */
    static float dry[CH][DRY_DELAY + FRAME];
    for (int c = 0; c < CH; c++) {
      for (int i = 0; i < FRAME; i++) dry[c][DRY_DELAY + i] = in[i * CH + c];
      if (cfg_nr >= 0.5f) {
        for (int i = 0; i < FRAME; i++) chin[i] = in[i * CH + c] * 32768.0f;  /* RNNoise uses 16-bit scale */
        if (c == 0 || cch > 1) rnnoise_process_frame(st[c], chout, chin);  /* mono in: channel 2 is a copy of 1 */
        for (int i = 0; i < FRAME; i++)
          out[i * CH + c] = cfg_mix * (chout[i] / 32768.0f) + (1.0f - cfg_mix) * dry[c][i];
      } else {
        for (int i = 0; i < FRAME; i++) out[i * CH + c] = dry[c][i];
      }
      memmove(dry[c], dry[c] + FRAME, DRY_DELAY * sizeof(float));
    }
    for (int i = 0; i < FRAME * CH; i++) {  /* gain + soft limit above 0.8 */
      float y = out[i] * g, a = fabsf(y);
      if (a > 0.8f) y = copysignf(0.8f + 0.2f * tanhf((a - 0.8f) / 0.2f), y);
      out[i] = y;
    }
    if (tone_on()) {  /* test tone replaces the treated sound on both outputs */
      static double ph = 0;
      const float amp = powf(10.0f, cfg_tone / 20.0f);
      for (int i = 0; i < FRAME; i++) {
        const float v = amp * (float)sin(ph);
        ph += 2 * M_PI * 1000.0 / RATE;
        if (ph > 2 * M_PI) ph -= 2 * M_PI;
        for (int c = 0; c < CH; c++) out[i * CH + c] = v;
      }
    }

    for (int i = 0; i < FRAME; i++)
      for (int c = 0; c < CH; c++) {
        float a = fabsf(in[i * CH + c]), b = fabsf(out[i * CH + c]);
        if (a > pk_in[c]) pk_in[c] = a;
        if (b > pk_out[c]) pk_out[c] = b;
        if (a > sp_in[c]) sp_in[c] = a;
        if (b > sp_out[c]) sp_out[c] = b;
      }
    if (capf) {
      float q[FRAME * 4];
      for (int i = 0; i < FRAME; i++) {
        q[i * 4] = in[i * CH]; q[i * 4 + 1] = in[i * CH + 1];
        q[i * 4 + 2] = out[i * CH]; q[i * 4 + 3] = out[i * CH + 1];
      }
      fwrite(q, sizeof(float), FRAME * 4, capf);
      if (--cap_left <= 0) { fclose(capf); capf = NULL; unlink(cap_req); fprintf(stderr, "capture written: %s\n", cap_out); }
    }

  write_block:;
    if (pch == 1) {  /* mono output: the cleaned channel (mono in), else both summed (an unused input adds nothing) */
      static float mono[FRAME];
      for (int i = 0; i < FRAME; i++) {
        float y = cch == 1 ? out[i * CH] : out[i * CH] + out[i * CH + 1];
        mono[i] = fmaxf(-1.0f, fminf(1.0f, y));
      }
      from_float(pfmt, mono, praw, FRAME);
    } else from_float(pfmt, out, praw, FRAME * CH);
    snd_pcm_uframes_t done = 0;
    while (done < FRAME && !stop_flag) {
      snd_pcm_sframes_t w = snd_pcm_writei(play, praw + done * pch * pbytes, FRAME - done);
      if (w < 0) {  /* underrun: refill the prefill and carry on (the delay may shift: reported) */
        xruns++;
        fprintf(stderr, "output dropout at %.1fs: delay through the loop may have changed\n", now_s() - t0);
        if (snd_pcm_recover(play, (int)w, 1) < 0 || ++failed > 20) {
          fprintf(stderr, "playback lost (%s): stopping\n", strerror((int)-w));
          stop_flag = 2;
          break;
        }
        snd_pcm_writei(play, pre, prefill);  /* silence (all-zero bytes in every format) */
        snd_pcm_start(play);
        out_pos += (long long)prefill;
        continue;
      }
      done += (snd_pcm_uframes_t)w;
    }
    out_pos += FRAME;
    blocks++;

    double t = now_s();
    if (t - last_ctl > 0.1) { last_ctl = t; read_ctl(ctl); }
    if (status && !capf && t - last_status > 0.2 && access(cap_req, F_OK) == 0) {
      capf = fopen(cap_out, "wb");
      cap_left = 10 * RATE / FRAME;
      if (!capf) unlink(cap_req);
      else fprintf(stderr, "capturing 10 s\n");
    }
    if (status && t - last_status > 0.2) {
      last_status = t;
      write_status(status, sp_in, sp_out, xruns, 1);
      for (int c = 0; c < CH; c++) sp_in[c] = sp_out[c] = 0;
    }
    if (t - last_report > report_every) {
      last_report = t;
      snd_pcm_sframes_t dc = 0, dp = 0;
      snd_pcm_delay(cap, &dc);
      snd_pcm_delay(play, &dp);
#define DB(x) ((x) > 1e-6f ? 20.0f * log10f(x) : -120.0f)
      fprintf(stderr, "%6.0fs  in %6.1f %6.1f dBFS  out %6.1f %6.1f dBFS  queue %4.1f+%4.1f ms  dropouts %ld\n",
              t - t0, DB(pk_in[0]), DB(pk_in[1]), DB(pk_out[0]), DB(pk_out[1]),
              dc * 1000.0 / RATE, dp * 1000.0 / RATE, xruns);
      for (int c = 0; c < CH; c++) pk_in[c] = pk_out[c] = 0;
    }
    if (seconds > 0 && t - t0 > seconds) break;
  }
  if (measure && clicks)
    fprintf(stderr, "\nTHROUGH THE LOOP (excluding RNNoise look-ahead): average %.2f ms, range %.2f-%.2f ms over %d clicks\n",
            sum_ms / clicks, min_ms, max_ms, clicks);
  float z[CH] = {0};
  write_status(status, z, z, xruns, 0);
  snd_pcm_drop(play);
  snd_pcm_drop(cap);
  snd_pcm_close(play);
  snd_pcm_close(cap);
  for (int c = 0; c < CH; c++) rnnoise_destroy(st[c]);
  return stop_flag == 2 ? 1 : 0;
}
