/*
 * 788T Remote bridge for ESP32-S3: the same job as pi/bridge.py.
 *
 *   http://<esp32>/        the controller page (gzipped in flash, with window.CL788_BRIDGE=true)
 *   ws://<esp32>/ws        serial bridge
 *
 * WebSocket protocol (same as the Pi, used by web/transport-shim.js):
 *   binary frames          raw serial bytes, both directions
 *   text JSON from client  {"id":n,"op":"open","baudRate":112500} / {"id":n,"op":"close"} /
 *                          {"id":n,"op":"break","on":true|false}
 *   text JSON to client    {"id":n,"ok":true} / {"id":n,"ok":false,"error":"..."}
 *                          {"event":"serial_lost","error":"..."} / {"event":"kicked"}
 *
 * One controller at a time (C.Link is request/response): a new connection takes over and the
 * previous one is told it was "kicked".
 *
 * All WebSocket sends happen in the HTTP server task (httpd_queue_work), so bytes from the 788T
 * and control replies never interleave on the socket.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/stream_buffer.h"
#include "esp_log.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "nvs_flash.h"
#include "esp_http_server.h"
#include "driver/gpio.h"
#include "lwip/sockets.h"
#include "usb_serial.h"

static const char *TAG = "788t-bridge";

static httpd_handle_t s_server;
static volatile int s_active_fd = -1;
static StreamBufferHandle_t s_rx_stream;

#define EMBED(name) \
    extern const uint8_t name##_start[] asm("_binary_" #name "_start"); \
    extern const uint8_t name##_end[] asm("_binary_" #name "_end");
EMBED(index_html_gz)
EMBED(sw_js)
EMBED(manifest_webmanifest)
EMBED(icon_192_png)
EMBED(icon_512_png)

/* ---------------------------------------------------------------- WebSocket sends */

typedef struct {
    int fd;
    httpd_ws_type_t type;
    size_t len;
    uint8_t data[];
} ws_job_t;

static void ws_send_job(void *arg)
{
    ws_job_t *job = arg;
    httpd_ws_frame_t f = { .final = true, .type = job->type, .payload = job->data, .len = job->len };
    if (job->fd >= 0) httpd_ws_send_frame_async(s_server, job->fd, &f);
    free(job);
}

/* Queue a frame for the HTTP server task. Safe from any task. */
static void ws_queue(int fd, httpd_ws_type_t type, const void *data, size_t len)
{
    if (fd < 0 || !s_server) return;
    ws_job_t *job = malloc(sizeof(ws_job_t) + len);
    if (!job) return;
    job->fd = fd;
    job->type = type;
    job->len = len;
    memcpy(job->data, data, len);
    if (httpd_queue_work(s_server, ws_send_job, job) != ESP_OK) free(job);
}

static void ws_queue_text(int fd, const char *text)
{
    ws_queue(fd, HTTPD_WS_TYPE_TEXT, text, strlen(text));
}

/* ---------------------------------------------------------------- USB -> WebSocket */

static void on_serial_rx(const uint8_t *data, size_t len)
{
    xStreamBufferSend(s_rx_stream, data, len, 0);  /* drop if full rather than block the USB task */
}

static void on_serial_lost(const char *why)
{
    char msg[160];
    snprintf(msg, sizeof msg, "{\"event\":\"serial_lost\",\"error\":\"%s\"}", why);
    ws_queue_text(s_active_fd, msg);
}

static void rx_pump_task(void *arg)
{
    uint8_t buf[1024];
    while (1) {
        size_t n = xStreamBufferReceive(s_rx_stream, buf, sizeof buf, portMAX_DELAY);
        int fd = s_active_fd;
        if (n && fd >= 0) ws_queue(fd, HTTPD_WS_TYPE_BINARY, buf, n);
    }
}

/* ---------------------------------------------------------------- tiny JSON helpers */

/* Pointer to the value of "key" in a flat JSON object, or NULL. */
static const char *json_val(const char *s, const char *key)
{
    char pat[32];
    snprintf(pat, sizeof pat, "\"%s\"", key);
    const char *p = strstr(s, pat);
    if (!p) return NULL;
    p = strchr(p + strlen(pat), ':');
    if (!p) return NULL;
    p++;
    while (*p == ' ' || *p == '\t') p++;
    return p;
}

/* Copy the raw id token (number or null) so replies echo it exactly. */
static void json_id(const char *s, char *out, size_t n)
{
    const char *v = json_val(s, "id");
    size_t i = 0;
    if (v) {
        while (v[i] && v[i] != ',' && v[i] != '}' && v[i] != ' ' && i + 1 < n) { out[i] = v[i]; i++; }
    }
    if (i == 0) { strncpy(out, "null", n); return; }
    out[i] = 0;
}

static bool json_str_eq(const char *s, const char *key, const char *want)
{
    const char *v = json_val(s, key);
    if (!v || *v != '"') return false;
    size_t L = strlen(want);
    return strncmp(v + 1, want, L) == 0 && v[1 + L] == '"';
}

/* ---------------------------------------------------------------- control messages */

static void handle_control(int fd, const char *text)
{
    char id[24], reply[256];
    json_id(text, id, sizeof id);
    const char *err = NULL;
    esp_err_t r = ESP_OK;

    if (json_str_eq(text, "op", "open")) {
        const char *b = json_val(text, "baudRate");
        long baud = b ? strtol(b, NULL, 10) : 112500;
        if (baud <= 0) baud = 112500;
        r = usb_serial_open((uint32_t)baud, &err);
    } else if (json_str_eq(text, "op", "close")) {
        usb_serial_close();
    } else if (json_str_eq(text, "op", "break")) {
        const char *on = json_val(text, "on");
        r = usb_serial_set_break(on && strncmp(on, "true", 4) == 0);
        if (r != ESP_OK) err = "Serial not open";
    } else {
        r = ESP_FAIL;
        err = "unknown op";
    }

    if (r == ESP_OK) {
        snprintf(reply, sizeof reply, "{\"id\":%s,\"ok\":true}", id);
    } else {
        ESP_LOGW(TAG, "control failed: %s (%s)", err ? err : "?", esp_err_to_name(r));
        snprintf(reply, sizeof reply, "{\"id\":%s,\"ok\":false,\"error\":\"%s\"}", id, err ? err : esp_err_to_name(r));
    }
    ws_queue_text(fd, reply);
}

/* ---------------------------------------------------------------- HTTP handlers */

/* Handshake done: this device takes over. ESP-IDF 5.x does not call the URI handler for the
 * handshake itself, so this runs from the post-handshake callback. */
static esp_err_t ws_on_handshake(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    int old = s_active_fd;
    if (old >= 0 && old != fd) {
        ESP_LOGI(TAG, "new client taking over from fd %d", old);
        ws_queue_text(old, "{\"event\":\"kicked\"}");
        httpd_sess_trigger_close(s_server, old);
        usb_serial_close();
    }
    s_active_fd = fd;
    ESP_LOGI(TAG, "client connected (fd %d)", fd);
    return ESP_OK;
}

static esp_err_t ws_handler(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    if (req->method == HTTP_GET) return ws_on_handshake(req);  /* older ESP-IDF calls the handler here */

    httpd_ws_frame_t f = { 0 };
    esp_err_t r = httpd_ws_recv_frame(req, &f, 0);  /* length only */
    if (r != ESP_OK) return r;
    if (f.len > 8192) return ESP_FAIL;
    uint8_t *buf = calloc(1, f.len + 1);
    if (!buf) return ESP_ERR_NO_MEM;
    if (f.len) {
        f.payload = buf;
        if ((r = httpd_ws_recv_frame(req, &f, f.len)) != ESP_OK) { free(buf); return r; }
    }
    if (fd == s_active_fd) {
        if (f.type == HTTPD_WS_TYPE_BINARY) {
            if (usb_serial_write(buf, f.len) != ESP_OK)
                ws_queue_text(fd, "{\"event\":\"serial_lost\",\"error\":\"Serial not open\"}");
        } else if (f.type == HTTPD_WS_TYPE_TEXT) {
            handle_control(fd, (const char *)buf);
        }
    }
    free(buf);
    return ESP_OK;
}

static void on_sock_close(httpd_handle_t hd, int fd)
{
    if (fd == s_active_fd) {
        s_active_fd = -1;
        usb_serial_close();
        ESP_LOGI(TAG, "client gone (fd %d)", fd);
    }
    close(fd);
}

static esp_err_t send_blob(httpd_req_t *req, const uint8_t *start, const uint8_t *end,
                           const char *type, bool gz, const char *cache)
{
    httpd_resp_set_type(req, type);
    if (gz) httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
    if (cache) httpd_resp_set_hdr(req, "Cache-Control", cache);
    return httpd_resp_send(req, (const char *)start, end - start);
}

static esp_err_t index_handler(httpd_req_t *req)
{
    return send_blob(req, index_html_gz_start, index_html_gz_end, "text/html", true, "no-store");
}
static esp_err_t sw_handler(httpd_req_t *req)
{
    return send_blob(req, sw_js_start, sw_js_end, "application/javascript", false, "no-cache");
}
static esp_err_t manifest_handler(httpd_req_t *req)
{
    return send_blob(req, manifest_webmanifest_start, manifest_webmanifest_end, "application/manifest+json", false, NULL);
}
static esp_err_t icon192_handler(httpd_req_t *req)
{
    return send_blob(req, icon_192_png_start, icon_192_png_end, "image/png", false, NULL);
}
static esp_err_t icon512_handler(httpd_req_t *req)
{
    return send_blob(req, icon_512_png_start, icon_512_png_end, "image/png", false, NULL);
}

static esp_err_t status_handler(httpd_req_t *req)
{
    char body[160];
    bool open = usb_serial_is_open();
    snprintf(body, sizeof body,
             "{\"device\":%s,\"serial_open\":%s,\"client_connected\":%s,\"bridge\":\"esp32-s3\"}",
             open ? "\"CP210x\"" : "null", open ? "true" : "false", s_active_fd >= 0 ? "true" : "false");
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

/* The page's console messages (sent by tablet.js in bridge mode), shown on the ESP32's serial log. */
static esp_err_t clientlog_handler(httpd_req_t *req)
{
    char buf[512];
    int left = req->content_len < 20000 ? req->content_len : 20000;
    while (left > 0) {
        int n = httpd_req_recv(req, buf, left < (int)sizeof buf - 1 ? left : (int)sizeof buf - 1);
        if (n <= 0) break;
        buf[n] = 0;
        ESP_LOGI(TAG, "page: %s", buf);
        left -= n;
    }
    return httpd_resp_sendstr(req, "ok");
}

static void start_http(void)
{
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.server_port = 80;
    cfg.max_uri_handlers = 12;
    cfg.lru_purge_enable = true;
    cfg.close_fn = on_sock_close;
    cfg.stack_size = 6144;
    /* Notice a phone that walked away (the Pi uses a 5 s WebSocket heartbeat). */
    cfg.keep_alive_enable = true;
    cfg.keep_alive_idle = 5;
    cfg.keep_alive_interval = 5;
    cfg.keep_alive_count = 3;
    ESP_ERROR_CHECK(httpd_start(&s_server, &cfg));

    const httpd_uri_t uris[] = {
        { .uri = "/", .method = HTTP_GET, .handler = index_handler },
        { .uri = "/index.html", .method = HTTP_GET, .handler = index_handler },
        { .uri = "/sw.js", .method = HTTP_GET, .handler = sw_handler },
        { .uri = "/manifest.webmanifest", .method = HTTP_GET, .handler = manifest_handler },
        { .uri = "/icon-192.png", .method = HTTP_GET, .handler = icon192_handler },
        { .uri = "/icon-512.png", .method = HTTP_GET, .handler = icon512_handler },
        { .uri = "/status", .method = HTTP_GET, .handler = status_handler },
        { .uri = "/clientlog", .method = HTTP_POST, .handler = clientlog_handler },
        { .uri = "/ws", .method = HTTP_GET, .handler = ws_handler, .is_websocket = true,
          .ws_post_handshake_cb = ws_on_handshake },
    };
    for (size_t i = 0; i < sizeof uris / sizeof uris[0]; i++) httpd_register_uri_handler(s_server, &uris[i]);
    ESP_LOGI(TAG, "web server on port 80");
}

/* ---------------------------------------------------------------- Wi-Fi hotspot */

static void start_wifi_ap(void)
{
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_t *ap = esp_netif_create_default_wifi_ap();

    /* Same address as the FreqOut Pi by default (10.42.0.1). */
    esp_netif_ip_info_t ip = { 0 };
    ESP_ERROR_CHECK(esp_netif_str_to_ip4(CONFIG_BRIDGE_AP_IP, &ip.ip));
    ip.gw = ip.ip;
    esp_netif_set_ip4_addr(&ip.netmask, 255, 255, 255, 0);
    esp_netif_dhcps_stop(ap);
    ESP_ERROR_CHECK(esp_netif_set_ip_info(ap, &ip));
    esp_netif_dhcps_start(ap);

    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    wifi_config_t wc = { 0 };
    strncpy((char *)wc.ap.ssid, CONFIG_BRIDGE_AP_SSID, sizeof wc.ap.ssid);
    wc.ap.ssid_len = strlen(CONFIG_BRIDGE_AP_SSID);
    strncpy((char *)wc.ap.password, CONFIG_BRIDGE_AP_PASSWORD, sizeof wc.ap.password);
    wc.ap.channel = CONFIG_BRIDGE_AP_CHANNEL;
    wc.ap.max_connection = 4;
    wc.ap.authmode = strlen(CONFIG_BRIDGE_AP_PASSWORD) >= 8 ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
    wc.ap.pmf_cfg.required = false;
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &wc));
    ESP_ERROR_CHECK(esp_wifi_start());
    esp_wifi_set_ps(WIFI_PS_NONE);  /* lower latency for C.Link round trips */
    ESP_LOGI(TAG, "hotspot \"%s\" on channel %d, http://%s/", CONFIG_BRIDGE_AP_SSID, CONFIG_BRIDGE_AP_CHANNEL,
             CONFIG_BRIDGE_AP_IP);
}

/* ---------------------------------------------------------------- start-up */

void app_main(void)
{
    esp_err_t r = nvs_flash_init();
    if (r == ESP_ERR_NVS_NO_FREE_PAGES || r == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        r = nvs_flash_init();
    }
    ESP_ERROR_CHECK(r);

#if CONFIG_BRIDGE_VBUS_EN_GPIO >= 0
    gpio_reset_pin(CONFIG_BRIDGE_VBUS_EN_GPIO);
    gpio_set_direction(CONFIG_BRIDGE_VBUS_EN_GPIO, GPIO_MODE_OUTPUT);
    gpio_set_level(CONFIG_BRIDGE_VBUS_EN_GPIO, 1);
#endif

    s_rx_stream = xStreamBufferCreate(8192, 1);
    xTaskCreate(rx_pump_task, "rx_pump", 4096, NULL, 9, NULL);
    usb_serial_init(on_serial_rx, on_serial_lost);
    start_wifi_ap();
    start_http();
}
